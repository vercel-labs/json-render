import { z } from "zod";
import type {
  VisibilityCondition,
  StateCondition,
  ItemCondition,
  IndexCondition,
  ValueCondition,
  SingleCondition,
  AndCondition,
  OrCondition,
  StateModel,
} from "./types";
import { getByPath } from "./types";
import {
  BUILT_IN_PROP_EXPRESSION_KEYS,
  type DirectiveRegistry,
} from "./directives";
import { toFiniteNumber } from "./numeric";
import {
  isPropExpression,
  resolvePropValue,
  type ComputedFunction,
} from "./props";
import type { TextBudget } from "./text-budget";

// =============================================================================
// Schemas
// =============================================================================

/**
 * Operand of a comparison operator: a number, a prop expression such as
 * `{ $state }`, `{ $item }`, `{ $template }`, or a custom directive such as
 * `{ "$count": ... }`. Custom directives may carry ordinary, non-`$` sibling
 * arguments (`{ "$scale": 2, arg: 2 }`) as long as at least one key is a
 * directive name. Objects that only contain built-in keys must match that
 * built-in's shape, so malformed reserved shapes such as `{ "$index": false }`
 * are still rejected.
 */
const comparisonOperandSchema = z.union([
  z.number(),
  z.object({ $state: z.string() }),
  z.custom<Record<string, unknown>>(
    (value) =>
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      (isPropExpression(value) ||
        Object.keys(value).some(
          (key) =>
            key.startsWith("$") && !BUILT_IN_PROP_EXPRESSION_KEYS.has(key),
        )),
    {
      message:
        "Expected a number, a prop expression, or an object with a custom directive key",
    },
  ),
]);

const comparisonOps = {
  eq: z.unknown().optional(),
  neq: z.unknown().optional(),
  gt: comparisonOperandSchema.optional(),
  gte: comparisonOperandSchema.optional(),
  lt: comparisonOperandSchema.optional(),
  lte: comparisonOperandSchema.optional(),
  not: z.literal(true).optional(),
};

const StateConditionSchema = z.object({
  $state: z.string(),
  ...comparisonOps,
});

const ItemConditionSchema = z.object({
  $item: z.string(),
  ...comparisonOps,
});

const IndexConditionSchema = z.object({
  $index: z.literal(true),
  ...comparisonOps,
});

/**
 * `$value` accepts any prop expression. Presence is checked explicitly here:
 * `z.unknown()` on its own would also match objects without a `$value` key.
 */
const valueSource = z.custom<unknown>((value) => value !== undefined);

const ValueConditionSchema = z.object({
  $value: valueSource,
  ...comparisonOps,
});

const SingleConditionSchema = z.union([
  StateConditionSchema,
  ItemConditionSchema,
  IndexConditionSchema,
  ValueConditionSchema,
]);

const MAX_VISIBILITY_DEPTH = 64;
const MAX_VISIBILITY_NODES = 10_000;

/**
 * Shared traversal budget so parent schemas (such as `DynamicValueSchema`) can
 * enforce combined depth and node limits across nested `$cond` conditions.
 */
export interface VisibilityValidationBudget {
  depth: number;
  maxDepth: number;
  visited: number;
  maxNodes: number;
}

/**
 * Strict variant for spec validation: rejects unknown keys, so malformed
 * conditions (e.g. mixing $state and $item in one object) are caught at
 * validation time instead of silently evaluating to hidden at runtime.
 */
const StrictSingleConditionSchema = z.union([
  z.strictObject({ $state: z.string(), ...comparisonOps }),
  z.strictObject({ $item: z.string(), ...comparisonOps }),
  z.strictObject({ $index: z.literal(true), ...comparisonOps }),
  z.strictObject({ $value: valueSource, ...comparisonOps }),
]);

const INVALID_VISIBILITY_CONDITION = Symbol("INVALID_VISIBILITY_CONDITION");

const SINGLE_CONDITION_SOURCE_KEYS = [
  "$state",
  "$item",
  "$index",
  "$value",
] as const;

/**
 * Parse and normalize a visibility condition iteratively with explicit depth
 * and node budgets so deeply nested, cyclic, DAG-shaped, or mixed
 * single-condition/`$and`/`$or` inputs fail cleanly instead of overflowing the
 * call stack or leaking unchecked branches to `evaluateVisibility`.
 */
export function parseVisibilityCondition(
  root: unknown,
  ctx: z.RefinementCtx,
  strict: boolean,
  basePath: PropertyKey[] = [],
  budget?: VisibilityValidationBudget,
): VisibilityCondition | typeof INVALID_VISIBILITY_CONDITION {
  const maxDepth = budget?.maxDepth ?? MAX_VISIBILITY_DEPTH;
  const maxNodes = budget?.maxNodes ?? MAX_VISIBILITY_NODES;
  const singleSchema = strict
    ? StrictSingleConditionSchema
    : SingleConditionSchema;

  let result: VisibilityCondition | typeof INVALID_VISIBILITY_CONDITION =
    INVALID_VISIBILITY_CONDITION;
  const stack: Array<{
    value: unknown;
    depth: number;
    path: PropertyKey[];
    assign: (parsed: VisibilityCondition) => void;
  }> = [
    {
      value: root,
      depth: budget?.depth ?? 0,
      path: basePath,
      assign: (parsed) => {
        result = parsed;
      },
    },
  ];
  let visited = budget?.visited ?? 0;

  while (stack.length > 0) {
    const { value, depth, path, assign } = stack.pop()!;

    if (depth > maxDepth) {
      ctx.addIssue({
        code: "custom",
        path,
        message: `Visibility condition exceeds maximum nesting depth of ${maxDepth}`,
      });
      if (budget) budget.visited = visited;
      return INVALID_VISIBILITY_CONDITION;
    }

    visited += 1;
    if (visited > maxNodes) {
      ctx.addIssue({
        code: "custom",
        path,
        message: `Visibility condition exceeds maximum node count of ${maxNodes}`,
      });
      if (budget) budget.visited = visited;
      return INVALID_VISIBILITY_CONDITION;
    }

    if (typeof value === "boolean") {
      assign(value);
      continue;
    }

    if (Array.isArray(value)) {
      if (value.length > 0 && depth + 1 > maxDepth) {
        ctx.addIssue({
          code: "custom",
          path: [...path, 0],
          message: `Visibility condition exceeds maximum nesting depth of ${maxDepth}`,
        });
        if (budget) budget.visited = visited;
        return INVALID_VISIBILITY_CONDITION;
      }
      if (visited + stack.length + value.length > maxNodes) {
        ctx.addIssue({
          code: "custom",
          path,
          message: `Visibility condition exceeds maximum node count of ${maxNodes}`,
        });
        if (budget) budget.visited = visited;
        return INVALID_VISIBILITY_CONDITION;
      }
      const parsedItems: SingleCondition[] = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        visited += 1;
        const item = value[i];
        if (
          typeof item === "object" &&
          item !== null &&
          (Object.hasOwn(item, "$and") || Object.hasOwn(item, "$or"))
        ) {
          ctx.addIssue({
            code: "custom",
            path: [...path, i],
            message:
              "Single visibility condition cannot mix logical operators ($and/$or)",
          });
          if (budget) budget.visited = visited;
          return INVALID_VISIBILITY_CONDITION;
        }
        const res = singleSchema.safeParse(item);
        if (!res.success) {
          for (const issue of res.error.issues) {
            ctx.addIssue({
              code: "custom",
              path: [...path, i, ...issue.path],
              message: issue.message,
            });
          }
          if (budget) budget.visited = visited;
          return INVALID_VISIBILITY_CONDITION;
        }
        parsedItems[i] = res.data;
      }
      assign(parsedItems);
      continue;
    }

    if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;
      const hasAnd = Object.hasOwn(record, "$and");
      const hasOr = Object.hasOwn(record, "$or");

      if (hasAnd || hasOr) {
        const hasSingleSource = SINGLE_CONDITION_SOURCE_KEYS.some((key) =>
          Object.hasOwn(record, key),
        );
        if (hasAnd && hasOr) {
          ctx.addIssue({
            code: "custom",
            path,
            message: "Visibility condition cannot combine $and and $or",
          });
          if (budget) budget.visited = visited;
          return INVALID_VISIBILITY_CONDITION;
        }
        if (hasSingleSource) {
          ctx.addIssue({
            code: "custom",
            path,
            message:
              "Visibility condition cannot mix single-condition keys with $and/$or",
          });
          if (budget) budget.visited = visited;
          return INVALID_VISIBILITY_CONDITION;
        }
        if (strict && Object.keys(record).length !== 1) {
          ctx.addIssue({
            code: "custom",
            path,
            message: "Unexpected keys in logical visibility condition",
          });
          if (budget) budget.visited = visited;
          return INVALID_VISIBILITY_CONDITION;
        }
        const op = hasAnd ? "$and" : "$or";
        const list = record[op];
        if (!Array.isArray(list)) {
          ctx.addIssue({
            code: "custom",
            path: [...path, op],
            message: `${op} must be an array of visibility conditions`,
          });
          if (budget) budget.visited = visited;
          return INVALID_VISIBILITY_CONDITION;
        }
        if (visited + stack.length + list.length > maxNodes) {
          ctx.addIssue({
            code: "custom",
            path: [...path, op],
            message: `Visibility condition exceeds maximum node count of ${maxNodes}`,
          });
          if (budget) budget.visited = visited;
          return INVALID_VISIBILITY_CONDITION;
        }
        const parsedList: VisibilityCondition[] = new Array(list.length);
        assign(op === "$and" ? { $and: parsedList } : { $or: parsedList });
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const index = i;
          stack.push({
            value: list[index],
            depth: depth + 1,
            path: [...path, op, index],
            assign: (child) => {
              parsedList[index] = child;
            },
          });
        }
        continue;
      }

      const res = singleSchema.safeParse(record);
      if (!res.success) {
        for (const issue of res.error.issues) {
          ctx.addIssue({
            code: "custom",
            path: [...path, ...issue.path],
            message: issue.message,
          });
        }
        if (budget) budget.visited = visited;
        return INVALID_VISIBILITY_CONDITION;
      }
      assign(res.data);
      continue;
    }

    ctx.addIssue({
      code: "custom",
      path,
      message: "Invalid visibility condition",
    });
    if (budget) budget.visited = visited;
    return INVALID_VISIBILITY_CONDITION;
  }

  if (budget) budget.visited = visited;
  return result;
}

/**
 * Validate a visibility condition within an optional shared traversal budget.
 */
export function validateVisibilityCondition(
  root: unknown,
  ctx: z.RefinementCtx,
  strict: boolean,
  basePath: PropertyKey[] = [],
  budget?: VisibilityValidationBudget,
): boolean {
  return (
    parseVisibilityCondition(root, ctx, strict, basePath, budget) !==
    INVALID_VISIBILITY_CONDITION
  );
}

/**
 * Visibility condition schema.
 */
export const VisibilityConditionSchema: z.ZodType<
  VisibilityCondition,
  VisibilityCondition
> = z.custom<VisibilityCondition>().transform((value, ctx) => {
  const parsed = parseVisibilityCondition(value, ctx, false);
  return parsed === INVALID_VISIBILITY_CONDITION ? z.NEVER : parsed;
});

/** Comparison operator keys whose operand can carry a prop expression. */
const COMPARISON_OPERAND_KEYS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
] as const;

/**
 * True when a `${name}` reference reads the repeat-item scope: a bare name
 * resolves against the current item first, while `${/path}` is absolute.
 */
function templateUsesItemScope(template: string): boolean {
  const pattern = /\$\{([^}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(template)) !== null) {
    const path = match[1] ?? "";
    if (path !== "" && !path.startsWith("/")) return true;
  }
  return false;
}

/**
 * True when a prop expression reads the repeat-item scope (`$item`, `$index`,
 * `$bindItem`, or an item-relative `${field}` template) where resolution
 * actually evaluates it.
 *
 * Only the parts resolution visits are walked, in the same order
 * `resolvePropValue` dispatches on them: `$state` and `$bindState` return
 * before their other keys are read, `$computed` resolves `args`, `$cond`
 * evaluates its condition and one branch, and `$template` interpolates only
 * when no earlier shape matched. A plain object is resolved member by member,
 * so its values are walked.
 */
function expressionUsesItemScope(
  value: unknown,
  directives?: DirectiveRegistry,
): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => expressionUsesItemScope(item, directives));
  }
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  // The checks below follow `resolvePropValue`'s dispatch order: the first
  // shape it recognizes decides the expression, so keys it never reads
  // cannot make the expression item-scoped. `{ $cond, $then, $else,
  // $template }` resolves the condition and ignores `$template`, while
  // `{ $template, $state }` reads state and never interpolates.
  if (typeof record.$state === "string") return false;
  if (typeof record.$item === "string") return true;
  if (record.$index === true) return true;
  if (typeof record.$bindState === "string") return false;
  if (typeof record.$bindItem === "string") return true;
  if ("$cond" in record && "$then" in record && "$else" in record) {
    return (
      conditionUsesItemScope(record.$cond as VisibilityCondition, directives) ||
      expressionUsesItemScope(record.$then, directives) ||
      expressionUsesItemScope(record.$else, directives)
    );
  }
  if (typeof record.$computed === "string") {
    const args = record.args;
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      return false;
    }
    return Object.values(args).some((arg) =>
      expressionUsesItemScope(arg, directives),
    );
  }
  if (typeof record.$template === "string") {
    return templateUsesItemScope(record.$template);
  }
  return Object.values(record).some((child) =>
    expressionUsesItemScope(child, directives),
  );
}

/**
 * True when an `eq` / `neq` operand is a prop expression that reads the item
 * scope. A literal operand is returned unchanged by evaluation, so it is
 * never item-scoped even when a nested value uses a `$` key.
 */
function operandUsesItemScope(
  value: unknown,
  directives?: DirectiveRegistry,
): boolean {
  return (
    isPropExpression(value, directives) &&
    expressionUsesItemScope(value, directives)
  );
}

/** True when any comparison operand of a single condition reads the item scope. */
function operandsUseItemScope(
  condition: Record<string, unknown>,
  directives?: DirectiveRegistry,
): boolean {
  return COMPARISON_OPERAND_KEYS.some(
    (key) =>
      condition[key] !== undefined &&
      operandUsesItemScope(condition[key], directives),
  );
}

/**
 * True when a condition references the repeat-item scope ($item or $index)
 * anywhere in its tree, including inside a `$value` expression or a comparison
 * operand. Renderers use this to apply a repeat container's own visible
 * condition as a per-item filter instead of evaluating it (and failing)
 * outside the repeat scope.
 */
export function conditionUsesItemScope(
  condition: VisibilityCondition | undefined,
  directives?: DirectiveRegistry,
): boolean {
  if (condition === undefined || typeof condition === "boolean") return false;
  if (Array.isArray(condition)) {
    return condition.some((child) => conditionUsesItemScope(child, directives));
  }
  if (typeof condition !== "object" || condition === null) return false;
  if ("$item" in condition || "$index" in condition) return true;
  if (
    "$value" in condition &&
    expressionUsesItemScope(condition.$value, directives)
  ) {
    return true;
  }
  if ("$and" in condition)
    return (condition as { $and: VisibilityCondition[] }).$and.some((child) =>
      conditionUsesItemScope(child, directives),
    );
  if ("$or" in condition)
    return (condition as { $or: VisibilityCondition[] }).$or.some((child) =>
      conditionUsesItemScope(child, directives),
    );
  return operandsUseItemScope(condition as Record<string, unknown>, directives);
}

/**
 * Splits a repeat container's visible condition into a container-level gate
 * and a per-item filter. Top-level AND structures (arrays, $and) partition
 * cleanly: conjuncts that reference $item/$index filter items, the rest gate
 * the container. An $or that mixes scopes cannot be partitioned soundly and
 * is applied entirely per item (state parts still evaluate correctly there;
 * the container shell just cannot be hidden by it).
 */
export function splitRepeatVisibility(
  condition: VisibilityCondition | undefined,
  directives?: DirectiveRegistry,
): {
  container: VisibilityCondition | undefined;
  itemFilter: VisibilityCondition | undefined;
} {
  if (
    condition === undefined ||
    !conditionUsesItemScope(condition, directives)
  ) {
    return { container: condition, itemFilter: undefined };
  }
  const partition = (parts: VisibilityCondition[]) => {
    const container = parts.filter(
      (part) => !conditionUsesItemScope(part, directives),
    );
    const item = parts.filter((part) =>
      conditionUsesItemScope(part, directives),
    );
    return {
      container: container.length > 0 ? { $and: container } : undefined,
      itemFilter: item.length > 0 ? { $and: item } : undefined,
    };
  };
  if (Array.isArray(condition)) return partition(condition);
  if (
    typeof condition === "object" &&
    condition !== null &&
    "$and" in condition
  ) {
    return partition((condition as { $and: VisibilityCondition[] }).$and);
  }
  // Single item-scoped condition or an $or that mixes scopes.
  return { container: undefined, itemFilter: condition };
}

export const VisibilityConditionStrictSchema: z.ZodType<
  VisibilityCondition,
  VisibilityCondition
> = z.custom<VisibilityCondition>().transform((value, ctx) => {
  const parsed = parseVisibilityCondition(value, ctx, true);
  return parsed === INVALID_VISIBILITY_CONDITION ? z.NEVER : parsed;
});

// =============================================================================
// Context
// =============================================================================

/**
 * Context for evaluating visibility conditions.
 *
 * `repeatItem` and `repeatIndex` are only present inside a `repeat` scope
 * and enable `$item` / `$index` conditions.
 *
 * Conditions may compare prop expressions on either side — a `$value` source,
 * or an operator operand such as `{ "$count": ... }` — so the same
 * `functions` and `directives` used for props belong in this context too.
 */
export interface VisibilityContext {
  stateModel: StateModel;
  /** The current repeat item (set inside a repeat scope). */
  repeatItem?: unknown;
  /** The current repeat array index (set inside a repeat scope). */
  repeatIndex?: number;
  /**
   * Absolute state path to the current repeat item (e.g. `/todos/0`). Set
   * inside repeat scopes so `$bindItem` operands can resolve.
   */
  repeatBasePath?: string;
  /** Named functions available for `$computed` expressions. */
  functions?: Record<string, ComputedFunction>;
  /** Custom directive registry for user-defined `$`-prefixed dynamic values. */
  directives?: DirectiveRegistry;
  /**
   * Shared budget for text expanded while resolving this context, so repeated
   * or chained interpolation stays bounded across visibility and prop
   * resolution.
   */
  textBudget?: TextBudget;
}

// =============================================================================
// Evaluation
// =============================================================================

/**
 * Resolve a comparison operand. Prop expressions — `$state`, `$item`,
 * `$index`, `$computed`, `$template`, or a custom directive — resolve against
 * the context. Everything else is returned unchanged, so a plain object
 * operand keeps its identity for `eq`/`neq`.
 */
function resolveOperand(value: unknown, ctx: VisibilityContext): unknown {
  return isPropExpression(value, ctx.directives)
    ? resolvePropValue(value, ctx)
    : value;
}

/**
 * Type guards for condition sources.
 */
function isItemCondition(cond: SingleCondition): cond is ItemCondition {
  return "$item" in cond;
}

function isIndexCondition(cond: SingleCondition): cond is IndexCondition {
  return "$index" in cond;
}

function isValueCondition(cond: SingleCondition): cond is ValueCondition {
  return "$value" in cond;
}

/**
 * Resolve the left-hand-side value of a condition based on its source.
 */
function resolveConditionValue(
  cond: SingleCondition,
  ctx: VisibilityContext,
): unknown {
  if (isIndexCondition(cond)) {
    return ctx.repeatIndex;
  }
  if (isItemCondition(cond)) {
    if (ctx.repeatItem === undefined) return undefined;
    return cond.$item === ""
      ? ctx.repeatItem
      : getByPath(ctx.repeatItem, cond.$item);
  }
  // `$value` resolves any prop expression: literals, `$state`, `$item`,
  // `$index`, `$computed`, `$template`, and custom directives.
  if (isValueCondition(cond)) {
    return resolvePropValue(cond.$value, ctx);
  }
  // StateCondition
  return getByPath(ctx.stateModel, (cond as StateCondition).$state);
}

type OrderedOperator = "gt" | "gte" | "lt" | "lte";

const ORDERED_OPERATORS: readonly OrderedOperator[] = [
  "gt",
  "gte",
  "lt",
  "lte",
];

const orderedComparisons: Record<
  OrderedOperator,
  (left: number, right: number) => boolean
> = {
  gt: (left, right) => left > right,
  gte: (left, right) => left >= right,
  lt: (left, right) => left < right,
  lte: (left, right) => left <= right,
};

/**
 * Compare `value` against the first ordering operator present on `cond`, or
 * return `undefined` when the condition has none. Both sides go through
 * {@link toFiniteNumber}, so anything that is not a finite number compares
 * `false` instead of falling back to a lexicographic string comparison.
 */
function compareOrdered(
  cond: SingleCondition,
  value: unknown,
  ctx: VisibilityContext,
): boolean | undefined {
  for (const operator of ORDERED_OPERATORS) {
    const operand = cond[operator];
    if (operand === undefined) continue;
    const left = toFiniteNumber(value);
    const right = toFiniteNumber(resolveOperand(operand, ctx));
    return (
      left !== undefined &&
      right !== undefined &&
      orderedComparisons[operator](left, right)
    );
  }
  return undefined;
}

/**
 * Evaluate a single condition against the context.
 *
 * When `not` is `true`, the final result is inverted — this applies to
 * whichever operator is present (or to the truthiness check if no operator
 * is given).  For example:
 * - `{ $state: "/x", not: true }` → `!Boolean(value)`
 * - `{ $state: "/x", gt: 5, not: true }` → `!(value > 5)`
 */
function evaluateCondition(
  cond: SingleCondition,
  ctx: VisibilityContext,
): boolean {
  const value = resolveConditionValue(cond, ctx);
  let result: boolean;

  // Equality
  if (cond.eq !== undefined) {
    result = value === resolveOperand(cond.eq, ctx);
  }
  // Inequality
  else if (cond.neq !== undefined) {
    result = value !== resolveOperand(cond.neq, ctx);
  } else {
    result = compareOrdered(cond, value, ctx) ?? Boolean(value);
  }

  // `not` inverts the result of any condition
  return cond.not === true ? !result : result;
}

/**
 * Type guard for AndCondition
 */
function isAndCondition(
  condition: VisibilityCondition,
): condition is AndCondition {
  return (
    typeof condition === "object" &&
    condition !== null &&
    !Array.isArray(condition) &&
    "$and" in condition
  );
}

/**
 * Type guard for OrCondition
 */
function isOrCondition(
  condition: VisibilityCondition,
): condition is OrCondition {
  return (
    typeof condition === "object" &&
    condition !== null &&
    !Array.isArray(condition) &&
    "$or" in condition
  );
}

/**
 * Evaluate a visibility condition.
 *
 * - `undefined` → visible
 * - `boolean` → that value
 * - `SingleCondition` → evaluate single condition
 * - `SingleCondition[]` → implicit AND (all must be true)
 * - `AndCondition` → `{ $and: [...] }`, explicit AND
 * - `OrCondition` → `{ $or: [...] }`, at least one must be true
 */
export function evaluateVisibility(
  condition: VisibilityCondition | undefined,
  ctx: VisibilityContext,
): boolean {
  // No condition = visible
  if (condition === undefined) {
    return true;
  }

  // Boolean literal
  if (typeof condition === "boolean") {
    return condition;
  }

  // Array = implicit AND
  if (Array.isArray(condition)) {
    return condition.every((c) => evaluateCondition(c, ctx));
  }

  // Explicit AND condition
  if (isAndCondition(condition)) {
    return condition.$and.every((child) => evaluateVisibility(child, ctx));
  }

  // OR condition
  if (isOrCondition(condition)) {
    return condition.$or.some((child) => evaluateVisibility(child, ctx));
  }

  // Single condition
  return evaluateCondition(condition, ctx);
}

// =============================================================================
// Helpers
// =============================================================================

/**
 * Helper to create visibility conditions.
 */
export const visibility = {
  /** Always visible */
  always: true as const,

  /** Never visible */
  never: false as const,

  /** Visible when state path is truthy */
  when: (path: string): StateCondition => ({ $state: path }),

  /** Visible when state path is falsy */
  unless: (path: string): StateCondition => ({ $state: path, not: true }),

  /** Equality check */
  eq: (path: string, value: unknown): StateCondition => ({
    $state: path,
    eq: value,
  }),

  /** Not equal check */
  neq: (path: string, value: unknown): StateCondition => ({
    $state: path,
    neq: value,
  }),

  /** Greater than */
  gt: (path: string, value: number | { $state: string }): StateCondition => ({
    $state: path,
    gt: value,
  }),

  /** Greater than or equal */
  gte: (path: string, value: number | { $state: string }): StateCondition => ({
    $state: path,
    gte: value,
  }),

  /** Less than */
  lt: (path: string, value: number | { $state: string }): StateCondition => ({
    $state: path,
    lt: value,
  }),

  /** Less than or equal */
  lte: (path: string, value: number | { $state: string }): StateCondition => ({
    $state: path,
    lte: value,
  }),

  /** AND multiple conditions */
  and: (...conditions: VisibilityCondition[]): AndCondition => ({
    $and: conditions,
  }),

  /** OR multiple conditions */
  or: (...conditions: VisibilityCondition[]): OrCondition => ({
    $or: conditions,
  }),
};
