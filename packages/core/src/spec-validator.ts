import type { ParsedRepeatConfig, Spec, UIElement } from "./types";
import {
  getByPath,
  parseRepeatConfig,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
} from "./types";
import { VisibilityConditionStrictSchema } from "./visibility";

// =============================================================================
// Spec Structural Validation
// =============================================================================

/**
 * Severity level for validation issues.
 */
export type SpecIssueSeverity = "error" | "warning";

/**
 * A single validation issue found in a spec.
 */
export interface SpecIssue {
  /** Severity: errors should be fixed, warnings are informational */
  severity: SpecIssueSeverity;
  /** Human-readable description of the issue */
  message: string;
  /** The element key where the issue was found (if applicable) */
  elementKey?: string;
  /** Machine-readable issue code for programmatic handling */
  code:
    | "missing_root"
    | "root_not_found"
    | "missing_child"
    | "invalid_visible"
    | "invalid_repeat"
    | "repeat_without_children"
    | "repeat_item_outside_scope"
    | "repeat_state_mismatch"
    | "repeat_limit_exceeded"
    | "visible_in_props"
    | "orphaned_element"
    | "empty_spec"
    | "on_in_props"
    | "repeat_in_props"
    | "watch_in_props"
    | "children_in_props"
    | "action_in_props"
    | "actionParams_in_props"
    | "state_in_props";
}

/**
 * Result of spec structural validation.
 */
export interface SpecValidationIssues {
  /** Whether the spec passed validation (no errors; warnings are OK) */
  valid: boolean;
  /** List of issues found */
  issues: SpecIssue[];
}

/**
 * Options for validateSpec.
 */
export interface ValidateSpecOptions {
  /**
   * Whether to check for orphaned elements (elements not reachable from root).
   * Defaults to false since orphans are harmless (just unused).
   */
  checkOrphans?: boolean;
}

/**
 * Element fields that belong on the element, not inside `props`, along with
 * how `autoFixSpec` relocates them.
 */
type MisplacedElementField =
  | {
      repair: "element";
      prop: "visible" | "on" | "repeat" | "watch";
      code: SpecIssue["code"];
      severity: "error";
    }
  | {
      repair: "report";
      prop: "children" | "action" | "actionParams" | "state";
      code: SpecIssue["code"];
      severity: "warning";
    };

const MISPLACED_ELEMENT_FIELDS: MisplacedElementField[] = [
  {
    repair: "element",
    prop: "visible",
    code: "visible_in_props",
    severity: "error",
  },
  { repair: "element", prop: "on", code: "on_in_props", severity: "error" },
  {
    repair: "element",
    prop: "repeat",
    code: "repeat_in_props",
    severity: "error",
  },
  {
    repair: "element",
    prop: "watch",
    code: "watch_in_props",
    severity: "error",
  },
  {
    repair: "report",
    prop: "children",
    code: "children_in_props",
    severity: "warning",
  },
  {
    repair: "report",
    prop: "action",
    code: "action_in_props",
    severity: "warning",
  },
  {
    repair: "report",
    prop: "actionParams",
    code: "actionParams_in_props",
    severity: "warning",
  },
  {
    repair: "report",
    prop: "state",
    code: "state_in_props",
    severity: "warning",
  },
];

const misplacedFieldHint = (field: MisplacedElementField) => {
  if (field.prop === "action" || field.prop === "actionParams")
    return 'If this is an event handler rather than a component prop, use the "on" field instead: { "on": { "press": { "action": "...", "params": {...} } } }';
  if (field.prop === "state")
    return 'If this is spec state rather than a component prop, put it at spec.state or reference it with { "$state": "/path" } or { "$bindState": "/path" }.';
  if (field.prop === "children")
    return 'If these are child element keys rather than a component prop, put "children" at the top level of the element.';
  return "It should be a top-level field on the element (sibling of type/props/children).";
};

const isElementKeyList = (
  value: unknown,
  elements: Record<string, UIElement>,
): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((child) => typeof child === "string" && child in elements);

const moveToElementField = (
  element: UIElement,
  prop: "visible" | "on" | "repeat" | "watch",
  value: unknown,
): UIElement => {
  switch (prop) {
    case "visible":
      return { ...element, visible: value as UIElement["visible"] };
    case "on":
      return { ...element, on: value as UIElement["on"] };
    case "repeat":
      return { ...element, repeat: value as UIElement["repeat"] };
    case "watch":
      return { ...element, watch: value as UIElement["watch"] };
  }
};

/**
 * Validate a spec for structural integrity.
 *
 * Checks for common AI-generation errors:
 * - Missing or empty root
 * - Root element not found in elements map
 * - Children referencing non-existent elements
 * - Element fields (`visible`, `on`, `repeat`, `watch`, `children`) placed
 *   inside `props` instead of on the element
 * - Orphaned elements (optional)
 *
 * @example
 * ```ts
 * const result = validateSpec(spec);
 * if (!result.valid) {
 *   console.log("Spec errors:", result.issues);
 * }
 * ```
 */
export function validateSpec(
  spec: Spec,
  options: ValidateSpecOptions = {},
): SpecValidationIssues {
  const { checkOrphans = false } = options;
  const issues: SpecIssue[] = [];

  // 1. Check root
  if (!spec.root) {
    issues.push({
      severity: "error",
      message: "Spec has no root element defined.",
      code: "missing_root",
    });
    return { valid: false, issues };
  }

  if (!spec.elements[spec.root]) {
    issues.push({
      severity: "error",
      message: `Root element "${spec.root}" not found in elements map.`,
      code: "root_not_found",
    });
  }

  // 2. Check for empty spec
  if (Object.keys(spec.elements).length === 0) {
    issues.push({
      severity: "error",
      message: "Spec has no elements.",
      code: "empty_spec",
    });
    return { valid: false, issues };
  }

  // 3. Check each element
  const parsedRepeats = new Map<string, ParsedRepeatConfig>();
  for (const [key, element] of Object.entries(spec.elements)) {
    const repeat = parseRepeatConfig(element.repeat);
    parsedRepeats.set(key, repeat);

    // 3a. Missing children
    if (element.children) {
      for (const childKey of element.children) {
        if (!spec.elements[childKey]) {
          issues.push({
            severity: "error",
            message: `Element "${key}" references child "${childKey}" which does not exist in the elements map.`,
            elementKey: key,
            code: "missing_child",
          });
        }
      }
    }
    if (element.slots) {
      for (const [slotName, childKeys] of Object.entries(element.slots)) {
        for (const childKey of childKeys) {
          if (!spec.elements[childKey]) {
            issues.push({
              severity: "error",
              message: `Element "${key}" references child "${childKey}" in slot "${slotName}" which does not exist in the elements map.`,
              elementKey: key,
              code: "missing_child",
            });
          }
        }
      }
    }

    // 3b. Repeat containers that can never render anything, and repeats whose
    // shape no renderer can use. Both pass schema validation but produce
    // silently empty regions at runtime.
    if (repeat.status === "invalid") {
      issues.push({
        severity: "error",
        message: `Element "${key}" has an invalid "repeat" (${repeat.reason}). Valid forms: {"statePath":"/path/to/array"}, or {"statePath":{"$item":"field"}} inside another repeat.`,
        elementKey: key,
        code: "invalid_repeat",
      });
    }
    if (
      repeat.status === "valid" &&
      (!element.children || element.children.length === 0)
    ) {
      issues.push({
        severity: "error",
        message: `Element "${key}" has "repeat" but no children. The repeated template must be a child element: add a child that renders one item (it may read fields with {"$item": "field"}).`,
        elementKey: key,
        code: "repeat_without_children",
      });
    }

    // 3b. Malformed visible condition. Unrecognized shapes silently evaluate
    // to hidden at runtime, so catch them here with a repairable message.
    if (
      element.visible !== undefined &&
      !VisibilityConditionStrictSchema.safeParse(element.visible).success
    ) {
      issues.push({
        severity: "error",
        message: `Element "${key}" has an invalid "visible" condition: ${JSON.stringify(element.visible)}. Valid forms: true, false, {"$state":"/path","eq":value}, {"$item":"field","eq":value}, {"$index":true,"eq":n}, {"$value":<expression>,"eq":value}, an array of those (AND), or {"$and":[...]} / {"$or":[...]}. Use exactly one of $state, $item, $index, or $value per condition object.`,
        elementKey: key,
        code: "invalid_visible",
      });
    }

    const props = element.props as Record<string, unknown> | undefined;
    if (props) {
      for (const field of MISPLACED_ELEMENT_FIELDS) {
        const value = props[field.prop];
        if (value === undefined) continue;
        if (
          field.prop === "children" &&
          !isElementKeyList(value, spec.elements)
        ) {
          continue;
        }
        issues.push({
          severity: field.severity,
          message: `Element "${key}" has "${field.prop}" inside "props". ${misplacedFieldHint(field)}`,
          elementKey: key,
          code: field.code,
        });
      }
    }
  }

  const MAX_REPEAT_DEPTH = 32;
  const MAX_REPEAT_VALIDATION_CONTEXTS = 4096;
  const repeatValidatedKeys = new Set<string>();
  const repeatValidatedContexts = new Set<string>();
  const ancestors = new Set<string>();
  let extraRepeatContexts = 0;
  let repeatLimitExceeded = false;
  const validateRepeatPaths = (
    key: string,
    repeatBasePath: string | undefined,
    sampleAvailable: boolean,
    repeatDepth: number,
  ) => {
    if (repeatLimitExceeded || ancestors.has(key)) return;
    const element = spec.elements[key];
    if (!element) return;
    const contextKey = `${key}\u0000${repeatBasePath ?? ""}\u0000${sampleAvailable}`;
    if (repeatValidatedContexts.has(contextKey)) return;
    if (repeatValidatedKeys.has(key)) {
      if (extraRepeatContexts >= MAX_REPEAT_VALIDATION_CONTEXTS) {
        repeatLimitExceeded = true;
        issues.push({
          severity: "error",
          message: `Repeat validation exceeded maximum of ${MAX_REPEAT_VALIDATION_CONTEXTS} traversal contexts.`,
          elementKey: key,
          code: "repeat_limit_exceeded",
        });
        return;
      }
      extraRepeatContexts += 1;
    }
    repeatValidatedKeys.add(key);
    repeatValidatedContexts.add(contextKey);

    let childRepeatBasePath = repeatBasePath;
    let childSampleAvailable = sampleAvailable;
    let childRepeatDepth = repeatDepth;

    const parsedRepeat = parsedRepeats.get(key);
    if (parsedRepeat?.status === "valid") {
      childRepeatDepth = repeatDepth + 1;
      if (childRepeatDepth > MAX_REPEAT_DEPTH) {
        repeatLimitExceeded = true;
        issues.push({
          severity: "error",
          message: `Element "${key}" exceeds maximum repeat nesting depth of ${MAX_REPEAT_DEPTH}.`,
          elementKey: key,
          code: "repeat_limit_exceeded",
        });
        return;
      }

      const { statePath: repeatStatePath } = parsedRepeat;
      const statePath = resolveRepeatStatePath(repeatStatePath, repeatBasePath);
      const displayPath =
        typeof repeatStatePath === "string"
          ? repeatStatePath
          : JSON.stringify(repeatStatePath);

      if (statePath === undefined) {
        issues.push({
          severity: "error",
          message: `Element "${key}" uses relative repeat statePath ${displayPath} outside a repeat scope.`,
          elementKey: key,
          code: "repeat_item_outside_scope",
        });
        childRepeatBasePath = undefined;
        childSampleAvailable = false;
      } else {
        const canCheckSample =
          spec.state !== undefined &&
          (typeof repeatStatePath === "string" || sampleAvailable);
        const value = canCheckSample
          ? getByPath(spec.state, statePath)
          : undefined;

        if (canCheckSample && !Array.isArray(value)) {
          issues.push({
            severity: "error",
            message: `Element "${key}" repeats over "${statePath}" but state${value === undefined ? " has no value there" : ` has a ${typeof value} there`}. Repeat statePath must reference an array in state; add sample items to state at that path.`,
            elementKey: key,
            code: "repeat_state_mismatch",
          });
        }

        childRepeatBasePath = resolveRepeatItemStatePath(statePath, 0);
        childSampleAvailable =
          canCheckSample && Array.isArray(value) && value.length > 0;
      }
    }

    ancestors.add(key);
    try {
      for (const childKey of element.children ?? []) {
        if (repeatLimitExceeded) return;
        validateRepeatPaths(
          childKey,
          childRepeatBasePath,
          childSampleAvailable,
          childRepeatDepth,
        );
      }
      for (const childKeys of Object.values(element.slots ?? {})) {
        for (const childKey of childKeys) {
          if (repeatLimitExceeded) return;
          validateRepeatPaths(
            childKey,
            repeatBasePath,
            sampleAvailable,
            repeatDepth,
          );
        }
      }
    } finally {
      ancestors.delete(key);
    }
  };

  if (spec.elements[spec.root]) {
    validateRepeatPaths(spec.root, undefined, true, 0);
  }
  for (const key of Object.keys(spec.elements)) {
    if (repeatLimitExceeded) break;
    if (!repeatValidatedKeys.has(key)) {
      validateRepeatPaths(key, undefined, true, 0);
    }
  }

  // 4. Orphaned elements (optional)
  if (checkOrphans) {
    const reachable = new Set<string>();
    const walk = (key: string) => {
      if (reachable.has(key)) return;
      reachable.add(key);
      const el = spec.elements[key];
      if (el?.children) {
        for (const childKey of el.children) {
          if (spec.elements[childKey]) {
            walk(childKey);
          }
        }
      }
      if (el?.slots) {
        for (const childKeys of Object.values(el.slots)) {
          for (const childKey of childKeys) {
            if (spec.elements[childKey]) {
              walk(childKey);
            }
          }
        }
      }
    };
    if (spec.elements[spec.root]) {
      walk(spec.root);
    }

    for (const key of Object.keys(spec.elements)) {
      if (!reachable.has(key)) {
        issues.push({
          severity: "warning",
          message: `Element "${key}" is not reachable from root "${spec.root}".`,
          elementKey: key,
          code: "orphaned_element",
        });
      }
    }
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  return { valid: !hasErrors, issues };
}

/**
 * Auto-fix common spec issues in-place and return a corrected copy.
 *
 * Currently fixes:
 * - Element fields (`visible`, `on`, `repeat`, `watch`, `children`) inside
 *   `props` → moved to the element when the element field is free
 * - Legacy `action`/`actionParams` in `props` → `on.press`
 *
 * Returns the fixed spec and a list of fixes applied.
 */
export interface SpecFix {
  message: string;
  /**
   * Lossy fixes change what renders (e.g. pruning a dangling child
   * reference); lossless fixes only relocate misplaced fields. Callers with a
   * repair loop should prefer re-prompting over accepting lossy fixes, and
   * use the lossy-fixed spec as a last resort.
   */
  lossy: boolean;
}

export interface AutoFixOptions {
  /**
   * Apply lossy fixes (content pruning). Default true. Callers with a repair
   * loop should pass false while retries remain so the model regenerates the
   * missing content, then true as a last resort.
   */
  lossy?: boolean;
}

export function autoFixSpec(
  spec: Spec,
  options: AutoFixOptions = {},
): {
  spec: Spec;
  fixes: string[];
  /** Structured fix records; fixes is the plain-message projection. */
  fixDetails: SpecFix[];
} {
  const applyLossy = options.lossy !== false;
  const fixDetails: SpecFix[] = [];
  const fixes = {
    push(message: string, lossy = false) {
      fixDetails.push({ message, lossy });
    },
  };
  const fixedElements: Record<string, UIElement> = {};

  for (const [key, element] of Object.entries(spec.elements)) {
    let fixed = element;
    for (const field of MISPLACED_ELEMENT_FIELDS) {
      if (field.repair !== "element") continue;
      const props = fixed.props as Record<string, unknown> | undefined;
      const value = props?.[field.prop];
      if (!props || value === undefined) continue;
      if (fixed[field.prop] !== undefined) continue;
      const rest = { ...props };
      delete rest[field.prop];
      fixed = moveToElementField({ ...fixed, props: rest }, field.prop, value);
      fixes.push(
        `Moved "${field.prop}" from props to element level on "${key}".`,
      );
    }
    fixedElements[key] = fixed;
  }

  // Drop references to elements that were never defined. The renderer skips
  // missing children at runtime, so pruning produces the same rendered output
  // while letting the spec pass validation instead of hard-failing.
  if (applyLossy)
    for (const [key, element] of Object.entries(fixedElements)) {
      if (!element.children || element.children.length === 0) continue;
      const present = element.children.filter(
        (child) => child in fixedElements,
      );
      if (present.length === element.children.length) continue;
      if (element.repeat !== undefined && present.length === 0) {
        // Pruning every child of a repeat container would only trade the
        // missing_child error for repeat_without_children; keep the dangling
        // reference so repair targets the real problem (the missing template).
        continue;
      }
      for (const child of element.children) {
        if (!(child in fixedElements)) {
          fixes.push(
            `Removed reference to undefined element "${child}" from children of "${key}".`,
            true,
          );
        }
      }
      fixedElements[key] = { ...element, children: present };
    }

  if (applyLossy)
    for (const [key, element] of Object.entries(fixedElements)) {
      if (!element.slots) continue;
      let changed = false;
      const slots = Object.fromEntries(
        Object.entries(element.slots).map(([slotName, childKeys]) => {
          const present = childKeys.filter((child) => child in fixedElements);
          if (present.length !== childKeys.length) {
            changed = true;
            for (const child of childKeys) {
              if (!(child in fixedElements)) {
                fixes.push(
                  `Removed reference to undefined element "${child}" from slot "${slotName}" of "${key}".`,
                  true,
                );
              }
            }
          }
          return [slotName, present];
        }),
      );
      if (changed) {
        fixedElements[key] = { ...element, slots };
      }
    }

  return {
    spec: { root: spec.root, elements: fixedElements, state: spec.state },
    fixes: fixDetails.map((fix) => fix.message),
    fixDetails,
  };
}

/**
 * Format validation issues into a human-readable string suitable for
 * inclusion in a repair prompt sent back to the AI.
 */
export function formatSpecIssues(issues: SpecIssue[]): string {
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length === 0) return "";

  const lines = ["The generated UI spec has the following errors:"];
  for (const issue of errors) {
    lines.push(`- ${issue.message}`);
  }
  return lines.join("\n");
}
