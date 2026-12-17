import {
  evaluateVisibility,
  getByPath,
  resolveElementProps,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
  splitRepeatVisibility,
  type PropResolutionContext,
  type Spec,
  type UIElement,
} from "@json-render/core";
import type { ZodType } from "zod";

export type Element = {
  type: string;
  props: Record<string, any>;
  children: string[];
};

export type ComponentDefs = Record<
  string,
  { props: ZodType; slots?: readonly string[] }
>;

export const DEFAULT_MAX_ELEMENTS = 1000;

// Slack caps an action_id at 255 characters and truncates past that, so two
// longer ids that differ only after the cap would arrive as the same id.
export const ACTION_ID_MAX = 255;

/** Whether `maxElements` is a usable budget. */
export const isElementBudget = (value: number) =>
  Number.isSafeInteger(value) && value >= 1;

const normalizeKey = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]/g, "");

const ID_KEYS = new Set(["id", "key", "uuid"]);

const isRecord = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A malformed element is a model mistake, not a crash: describe what is wrong
 * so it lands in the issue list like every other validation error.
 */
function elementShapeProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "must be an object";
  if (typeof value.type !== "string" || !value.type)
    return 'needs a string "type"';
  if (value.props !== undefined && !isRecord(value.props))
    return '"props" must be an object';
  if (value.children !== undefined && !Array.isArray(value.children))
    return '"children" must be an array of element keys';
  if (value.repeat !== undefined && !isRecord(value.repeat))
    return '"repeat" must be an object';
  return undefined;
}

type ElementShape = {
  type: string;
  props?: Record<string, any>;
  children?: string[];
  repeat?: Record<string, any>;
  visible?: unknown;
};

/**
 * Look up a component definition without walking the prototype chain, so a
 * type such as "constructor" or "toString" stays unknown instead of resolving
 * to an Object method.
 */
export function componentDef(
  defs: ComponentDefs,
  type: string,
): ComponentDefs[string] | undefined {
  return Object.hasOwn(defs, type) ? defs[type] : undefined;
}

// Rows bound from state often arrive as objects. Each header takes the key
// with the same name, and the remaining headers take the remaining keys in
// order, with id-like keys last.
export function normalizeTableRows(props: Record<string, any>) {
  if (!Array.isArray(props.rows) || !Array.isArray(props.headers)) return props;
  const headers = (props.headers as unknown[]).map((h) =>
    normalizeKey(String(h)),
  );
  const rows = props.rows.map((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return row;
    const entries = Object.entries(row as Record<string, unknown>).map(
      ([k, v]) => [normalizeKey(k), v] as const,
    );
    const byKey = new Map(entries);
    const unmatched = entries.filter(([k]) => !headers.includes(k));
    const rest = [
      ...unmatched.filter(([k]) => !ID_KEYS.has(k)),
      ...unmatched.filter(([k]) => ID_KEYS.has(k)),
    ];
    return headers.map((h) =>
      byKey.has(h) ? byKey.get(h) : rest.shift()?.[1],
    );
  });
  return { ...props, rows };
}

export function validateProps(
  elements: Record<string, Element>,
  defs: ComponentDefs,
): string[] {
  const issues: string[] = [];
  for (const [key, el] of Object.entries(elements)) {
    const def = componentDef(defs, el.type);
    if (!def || typeof def.props?.safeParse !== "function") {
      issues.push(`${key}: unknown component "${el.type}"`);
      continue;
    }
    const props =
      el.type === "Table"
        ? normalizeTableRows(el.props ?? {})
        : (el.props ?? {});
    const parsed = def.props.safeParse(props);
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        issues.push(`${key}.props.${issue.path.join(".")}: ${issue.message}`);
    } else {
      el.props = parsed.data as Record<string, any>;
    }
  }
  return issues;
}

/**
 * Turn a spec into literal elements reachable from the root. Prop
 * expressions ($state, $item, $index, $template and so on) resolve against
 * spec.state, `visible` conditions drop elements, and `repeat` renders the
 * element's children once per item, with keys suffixed by the item index.
 */
export interface Materialized {
  elements: Record<string, Element>;
  missing: string[];
  /** Malformed element shapes, reported like any other validation issue. */
  issues: string[];
  overflow: boolean;
  overflowReason: "elements" | "work" | null;
}

export function materialize(
  spec: Partial<Spec>,
  maxElements: number,
  options?: { partial?: boolean },
): Materialized {
  const partial = options?.partial ?? false;
  const source = isRecord(spec.elements)
    ? (spec.elements as Record<string, Partial<UIElement>>)
    : {};
  const stateModel = isRecord(spec.state) ? spec.state : {};
  // A null prototype keeps a spec key such as "__proto__" from reaching
  // Object.prototype when the key becomes an output key.
  const out: Record<string, Element> = Object.create(null);
  const missing = new Set<string>();
  const issues: string[] = [];
  const seen = new Set<string>();
  const hidden = new WeakMap<PropResolutionContext, Set<string>>();
  const validated = new Map<
    string,
    (Partial<UIElement> & ElementShape) | null
  >();
  let budget = maxElements;
  let overflowReason: "elements" | "work" | null = null;
  let work = Math.min(Number.MAX_SAFE_INTEGER, Math.max(maxElements * 4, 4000));
  const consume = (kind: "elements" | "work", amount = 1): boolean => {
    if (overflowReason !== null) return false;
    if (kind === "elements") {
      if (budget < amount) {
        overflowReason = kind;
        return false;
      }
      budget -= amount;
      return true;
    }
    if (work < amount) {
      overflowReason = kind;
      return false;
    }
    work -= amount;
    return true;
  };

  const itemsAt = (
    repeat: NonNullable<UIElement["repeat"]>,
    ctx: PropResolutionContext,
  ) => {
    const path = resolveRepeatStatePath(repeat.statePath, ctx.repeatBasePath);
    const items = path ? getByPath(stateModel, path) : undefined;
    return { path: path ?? "", items: Array.isArray(items) ? items : [] };
  };

  const itemContext = (
    path: string,
    item: unknown,
    index: number,
  ): PropResolutionContext => ({
    stateModel,
    repeatItem: item,
    repeatIndex: index,
    repeatBasePath: resolveRepeatItemStatePath(path, index),
  });

  const visit = (
    key: string,
    outKey: string,
    ctx: PropResolutionContext,
  ): boolean => {
    if (overflowReason !== null || seen.has(outKey)) return false;
    if (!Object.hasOwn(source, key)) {
      missing.add(key);
      return false;
    }
    let el = validated.get(key);
    if (el === undefined) {
      const candidate = source[key];
      const problem = elementShapeProblem(candidate);
      if (problem) {
        issues.push(`${key}: ${problem}`);
        el = null;
      } else {
        const validCandidate = candidate as Partial<UIElement> & ElementShape;
        if (!partial) {
          const childKeys = validCandidate.children ?? [];
          if (!consume("work", childKeys.length)) return false;
          if (childKeys.some((child) => typeof child !== "string")) {
            issues.push(`${key}: "children" must be an array of element keys`);
            el = null;
          } else {
            el = validCandidate;
          }
        } else {
          el = validCandidate;
        }
      }
      validated.set(key, el);
    }
    if (!el) return false;
    const hiddenInScope = hidden.get(ctx);
    if (hiddenInScope?.has(key)) return false;
    // Outside a repeat scope, the $item and $index parts of a repeat
    // container's visible condition filter its items, as in the React renderer.
    const { container, itemFilter } =
      el.repeat && ctx.repeatIndex === undefined
        ? splitRepeatVisibility(el.visible)
        : { container: el.visible, itemFilter: undefined };
    if (container !== undefined && !evaluateVisibility(container, ctx)) {
      if (hiddenInScope) {
        hiddenInScope.add(key);
      } else {
        hidden.set(ctx, new Set([key]));
      }
      return false;
    }
    if (!consume("elements")) return false;
    seen.add(outKey);

    const props = el.props ?? {};
    const childKeys = el.children ?? [];
    const children: string[] = [];
    const repeat = el.repeat;
    const keep = (path: string, item: unknown, index: number) =>
      itemFilter === undefined ||
      evaluateVisibility(itemFilter, itemContext(path, item, index));

    if (repeat && el.type === "Table" && Array.isArray(props.rows)) {
      // A repeated Table treats its rows as a template, one copy per item.
      const { path, items } = itemsAt(repeat, ctx);
      const rows: unknown[] = [];
      const templates = props.rows as unknown[];
      for (let index = 0; index < items.length; index++) {
        if (!consume("work")) break;
        const item = items[index];
        if (!keep(path, item, index)) continue;
        const itemCtx = itemContext(path, item, index);
        for (let rowIndex = 0; rowIndex < templates.length; rowIndex++) {
          if (!consume("work")) break;
          if (!consume("elements")) break;
          rows.push(
            resolveElementProps({ row: templates[rowIndex] }, itemCtx).row,
          );
        }
      }
      if (!partial && overflowReason !== null) return false;
      out[outKey] = {
        type: el.type,
        props: { ...resolveElementProps(props, ctx), rows },
        children: [],
      };
      return true;
    }

    if (repeat) {
      const { path, items } = itemsAt(repeat, ctx);
      const scope = outKey === key ? "" : `${outKey}.`;
      for (let index = 0; index < items.length; index++) {
        if (!consume("work")) break;
        const item = items[index];
        if (!keep(path, item, index)) continue;
        const itemCtx = itemContext(path, item, index);
        for (let i = 0; i < childKeys.length; i++) {
          if (!consume("work")) break;
          const child: unknown = childKeys[i];
          if (typeof child !== "string") continue;
          const childOut = `${child}#${scope}${index}`;
          if (visit(child, childOut, itemCtx)) children.push(childOut);
        }
      }
    } else {
      const suffix = outKey.slice(key.length);
      for (let i = 0; i < childKeys.length; i++) {
        if (!consume("work")) break;
        const child: unknown = childKeys[i];
        if (typeof child !== "string") continue;
        if (visit(child, child + suffix, ctx)) children.push(child + suffix);
      }
    }
    if (!partial && overflowReason !== null) return false;
    const resolved = resolveElementProps(props, ctx);
    if (el.type === "Table" && Array.isArray(resolved.rows)) {
      // Literal and state-bound rows cost the same as repeated ones, so a
      // large table cannot slip past the budget.
      const rows = resolved.rows as unknown[];
      let kept = 0;
      for (; kept < rows.length; kept++) if (!consume("elements")) break;
      if (kept < rows.length) resolved.rows = rows.slice(0, kept);
    }
    if (!partial && overflowReason !== null) return false;
    out[outKey] = {
      type: el.type,
      props: resolved,
      children,
    };
    return true;
  };

  if (typeof spec.root === "string")
    visit(spec.root, spec.root, { stateModel });
  return {
    elements: out,
    missing: [...missing],
    issues,
    overflow: overflowReason !== null,
    overflowReason,
  };
}
