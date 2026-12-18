import type { VisibilityCondition, StateModel } from "./types";
import { getByPath } from "./types";
import { evaluateVisibility, type VisibilityContext } from "./visibility";
import { findDirective, type DirectiveRegistry } from "./directives";
import { TextBudget, expandTemplate } from "./text-budget";

// =============================================================================
// Prop Expression Types
// =============================================================================

/**
 * A prop expression that resolves to a value based on state.
 *
 * - `{ $state: string }` reads a value from the global state model
 * - `{ $item: string }` reads a field from the current repeat item
 *    (relative path into the item object; use `""` for the whole item)
 * - `{ $index: true }` returns the current repeat array index. Uses `true`
 *    as a sentinel flag because the index is a scalar with no sub-path to
 *    navigate — unlike `$item` which needs a path into the item object.
 * - `{ $bindState: string }` two-way binding to a global state path —
 *    resolves to the value at the path (like `$state`) AND exposes the
 *    resolved path so the component can write back.
 * - `{ $bindItem: string }` two-way binding to a field on the current
 *    repeat item — resolves via `repeatBasePath + path` and exposes the
 *    absolute state path for write-back.
 * - `{ $cond, $then, $else }` conditionally picks a value
 * - `{ $computed: string, args?: Record<string, PropExpression> }` calls a
 *    registered function with resolved args and returns the result
 * - `{ $template: string }` interpolates `${/path}` and `${field}`
 *    references. Absolute paths (`${/path}`) resolve against the state
 *    model. Bare names (`${field}`) resolve against the current repeat
 *    item first, then fall back to the state model at `/<field>`.
 * - Any other value is a literal (passthrough)
 */
export type PropExpression<T = unknown> =
  | T
  | { $state: string }
  | { $item: string }
  | { $index: true }
  | { $bindState: string }
  | { $bindItem: string }
  | {
      $cond: VisibilityCondition;
      $then: PropExpression<T>;
      $else: PropExpression<T>;
    }
  | { $computed: string; args?: Record<string, unknown> }
  | { $template: string };

/**
 * Function signature for `$computed` expressions.
 * Receives a record of resolved argument values and returns a computed result.
 */
export type ComputedFunction = (args: Record<string, unknown>) => unknown;

/**
 * Context for resolving prop expressions.
 * Extends {@link VisibilityContext} with an optional `repeatBasePath` used
 * to resolve `$bindItem` paths to absolute state paths.
 */
export interface PropResolutionContext extends VisibilityContext {
  /** Absolute state path to the current repeat item (e.g. "/todos/0"). Set inside repeat scopes. */
  repeatBasePath?: string;
}

// =============================================================================
// Type Guards
// =============================================================================

function isStateExpression(value: unknown): value is { $state: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$state" in value &&
    typeof (value as Record<string, unknown>).$state === "string"
  );
}

function isItemExpression(value: unknown): value is { $item: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$item" in value &&
    typeof (value as Record<string, unknown>).$item === "string"
  );
}

function isIndexExpression(value: unknown): value is { $index: true } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$index" in value &&
    (value as Record<string, unknown>).$index === true
  );
}

function isBindStateExpression(
  value: unknown,
): value is { $bindState: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$bindState" in value &&
    typeof (value as Record<string, unknown>).$bindState === "string"
  );
}

function isBindItemExpression(value: unknown): value is { $bindItem: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$bindItem" in value &&
    typeof (value as Record<string, unknown>).$bindItem === "string"
  );
}

function isCondExpression(
  value: unknown,
): value is { $cond: VisibilityCondition; $then: unknown; $else: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$cond" in value &&
    "$then" in value &&
    "$else" in value
  );
}

function isComputedExpression(
  value: unknown,
): value is { $computed: string; args?: Record<string, unknown> } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$computed" in value &&
    typeof (value as Record<string, unknown>).$computed === "string"
  );
}

function isTemplateExpression(value: unknown): value is { $template: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "$template" in value &&
    typeof (value as Record<string, unknown>).$template === "string"
  );
}

/**
 * Whether a prop value is a dynamic expression that resolves at runtime
 * instead of a concrete value.
 *
 * Recognizes the built-in expressions above plus custom directives registered
 * in `directives`. Arbitrary unregistered `$`-prefixed keys are NOT treated as
 * expressions (runtime resolution leaves them as plain objects), and malformed
 * built-ins such as `{ $state: 42 }` still fail validation as concrete values.
 */
export function isPropExpression(
  value: unknown,
  directives?: DirectiveRegistry,
): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  if (
    isStateExpression(value) ||
    isItemExpression(value) ||
    isIndexExpression(value) ||
    isBindStateExpression(value) ||
    isBindItemExpression(value) ||
    isCondExpression(value) ||
    isComputedExpression(value) ||
    isTemplateExpression(value)
  ) {
    return true;
  }
  if (!directives || directives.size === 0) {
    return false;
  }
  try {
    return (
      findDirective(value as Record<string, unknown>, directives) !== undefined
    );
  } catch {
    return false;
  }
}

// Module-level set to avoid spamming console.warn on every render for the same
// unknown $computed function name. Once the set reaches WARNED_COMPUTED_MAX,
// new names are no longer deduplicated (warnings still fire) but the set stops
// growing, preventing unbounded memory use in long-lived processes (e.g. SSR).
const WARNED_COMPUTED_MAX = 100;
const warnedComputedFns = new Set<string>();

function warnPropOnce(prefix: string, raw: string): void {
  const label = raw.length > 64 ? `${raw.slice(0, 64)}...` : raw;
  const key = `${prefix}${label}`;
  if (warnedComputedFns.has(key) || warnedComputedFns.size >= WARNED_COMPUTED_MAX) {
    return;
  }
  warnedComputedFns.add(key);
  console.warn(`${prefix}"${label}"`);
}

/** @internal Test-only: clear the deduplication set for $computed warnings. */
export function _resetWarnedComputedFns(): void {
  warnedComputedFns.clear();
}

// =============================================================================
// Prop Expression Resolution
// =============================================================================

// =============================================================================
// $bindItem path resolution helper
// =============================================================================

/**
 * Resolve a `$bindItem` path into an absolute state path using the repeat
 * scope's base path.
 *
 * `""` resolves to `repeatBasePath` (the whole item).
 * `"field"` resolves to `repeatBasePath + "/field"`.
 *
 * Returns `undefined` when no `repeatBasePath` is available (i.e. `$bindItem`
 * is used outside a repeat scope).
 */
function resolveBindItemPath(
  itemPath: string,
  ctx: PropResolutionContext,
): string | undefined {
  if (ctx.repeatBasePath == null) {
    warnPropOnce("$bindItem used outside repeat scope: ", itemPath);
    return undefined;
  }
  if (itemPath === "") return ctx.repeatBasePath;
  return ctx.repeatBasePath + "/" + itemPath;
}

// =============================================================================
// Prop Expression Resolution
// =============================================================================

/**
 * Read one `${name}` reference from the resolution context.
 *
 * Absolute paths (`${/path}`) resolve against the state model. Bare names
 * resolve against the current repeat item first, then fall back to the state
 * model at `/<name>`.
 */
function resolveTemplateReference(
  rawPath: string,
  ctx: PropResolutionContext,
): unknown {
  if (rawPath.startsWith("/")) {
    return getByPath(ctx.stateModel, rawPath);
  }
  if (ctx.repeatItem !== undefined) {
    const fromItem = getByPath(ctx.repeatItem, rawPath);
    if (fromItem != null) return fromItem;
  }
  return getByPath(ctx.stateModel, "/" + rawPath);
}

/**
 * Charge a string produced by a `$computed` function or a custom directive.
 *
 * Plain `$state` reads return the stored string without copying it, so only
 * values that were just built are charged here. The budget also bounds the
 * total produced while resolving one prop object or static spec.
 */
function chargeProducedText(value: unknown, ctx: PropResolutionContext): void {
  if (typeof value !== "string") return;
  const budget = ctx.textBudget ?? new TextBudget();
  budget.charge(value.length);
}

/**
 * Resolve a single prop value that may contain expressions.
 * Handles $state, $item, $index, $bindState, $bindItem, and $cond/$then/$else in a single pass.
 */
export function resolvePropValue(
  value: unknown,
  ctx: PropResolutionContext,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  // $state: read from global state model
  if (isStateExpression(value)) {
    return getByPath(ctx.stateModel, value.$state);
  }

  // $item: read from current repeat item
  if (isItemExpression(value)) {
    if (ctx.repeatItem === undefined) return undefined;
    // "" means the whole item, "field" means a field on the item
    return value.$item === ""
      ? ctx.repeatItem
      : getByPath(ctx.repeatItem, value.$item);
  }

  // $index: return current repeat array index
  if (isIndexExpression(value)) {
    return ctx.repeatIndex;
  }

  // $bindState: two-way binding to global state path
  if (isBindStateExpression(value)) {
    return getByPath(ctx.stateModel, value.$bindState);
  }

  // $bindItem: two-way binding to repeat item field
  if (isBindItemExpression(value)) {
    const resolvedPath = resolveBindItemPath(value.$bindItem, ctx);
    if (resolvedPath === undefined) return undefined;
    return getByPath(ctx.stateModel, resolvedPath);
  }

  // $cond/$then/$else: evaluate condition and pick branch
  if (isCondExpression(value)) {
    const result = evaluateVisibility(value.$cond, ctx);
    return resolvePropValue(result ? value.$then : value.$else, ctx);
  }

  // $computed: call a registered function with resolved args
  if (isComputedExpression(value)) {
    const rawFn = ctx.functions?.[value.$computed];
    const fn =
      typeof rawFn === "function" &&
      ctx.functions &&
      Object.prototype.hasOwnProperty.call(ctx.functions, value.$computed)
        ? rawFn
        : undefined;
    if (!fn) {
      warnPropOnce("Unknown $computed function: ", value.$computed);
      return undefined;
    }
    const resolvedArgs: Record<string, unknown> = {};
    if (value.args) {
      for (const [key, arg] of Object.entries(value.args)) {
        resolvedArgs[key] = resolvePropValue(arg, ctx);
      }
    }
    const result = fn(resolvedArgs);
    chargeProducedText(result, ctx);
    return result;
  }

  // $template: interpolate ${/path} and ${field} references.
  // Absolute paths (starting with "/") resolve against the state model.
  // Bare names resolve against the current repeat item first, then fall
  // back to the state model at "/<name>". Segments are charged to the shared
  // text budget as they are appended, so an oversized result is rejected
  // before it is built.
  if (isTemplateExpression(value)) {
    return expandTemplate(
      value.$template,
      (rawPath) => resolveTemplateReference(rawPath, ctx),
      ctx.textBudget ?? new TextBudget(),
    );
  }

  // Arrays: resolve each element
  if (Array.isArray(value)) {
    return value.map((item) => resolvePropValue(item, ctx));
  }

  // Custom directives: check registry before generic object recursion
  if (typeof value === "object") {
    const directive = findDirective(
      value as Record<string, unknown>,
      ctx.directives,
    );
    if (directive) {
      const produced = directive.resolve(value, ctx);
      chargeProducedText(produced, ctx);
      return produced;
    }

    // Plain objects (not expressions): resolve each value recursively
    const resolved: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      resolved[key] = resolvePropValue(val, ctx);
    }
    return resolved;
  }

  // Primitive literal: passthrough
  return value;
}

/**
 * Resolve all prop values in an element's props object.
 * Returns a new props object with all expressions resolved.
 *
 * One text budget covers the whole props object, so the cumulative size of its
 * expanded strings is bounded even when no budget is supplied by the caller.
 */
export function resolveElementProps(
  props: Record<string, unknown>,
  ctx: PropResolutionContext,
): Record<string, unknown> {
  const scoped: PropResolutionContext =
    ctx.textBudget !== undefined
      ? ctx
      : { ...ctx, textBudget: new TextBudget() };
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    resolved[key] = resolvePropValue(value, scoped);
  }
  return resolved;
}

/**
 * Scan an element's raw props for `$bindState` / `$bindItem` expressions
 * and return a map of prop name → resolved absolute state path.
 *
 * This is called **before** `resolveElementProps` so the component can
 * receive both the resolved value (in `props`) and the write-back path
 * (in `bindings`).
 *
 * @example
 * ```ts
 * const rawProps = { value: { $bindState: "/form/email" }, label: "Email" };
 * const bindings = resolveBindings(rawProps, ctx);
 * // bindings = { value: "/form/email" }
 * ```
 */
export function resolveBindings(
  props: Record<string, unknown>,
  ctx: PropResolutionContext,
): Record<string, string> | undefined {
  let bindings: Record<string, string> | undefined;
  for (const [key, value] of Object.entries(props)) {
    if (isBindStateExpression(value)) {
      if (!bindings) bindings = {};
      bindings[key] = value.$bindState;
    } else if (isBindItemExpression(value)) {
      const resolved = resolveBindItemPath(value.$bindItem, ctx);
      if (resolved !== undefined) {
        if (!bindings) bindings = {};
        bindings[key] = resolved;
      }
    }
  }
  return bindings;
}

/**
 * Resolve a single action parameter value.
 *
 * Like {@link resolvePropValue} but with special handling for path-valued
 * params: `{ $item: "field" }` resolves to an **absolute state path**
 * (e.g. `/todos/0/field`) instead of the field's value, so the path can
 * be passed to `setState` / `pushState` / `removeState`.
 *
 * - `{ $item: "field" }` → absolute state path via `repeatBasePath`
 * - `{ $index: true }` → current repeat index (number)
 * - Everything else delegates to `resolvePropValue` ($state, $cond, literals).
 */
export function resolveActionParam(
  value: unknown,
  ctx: PropResolutionContext,
): unknown {
  if (isItemExpression(value)) {
    return resolveBindItemPath(value.$item, ctx);
  }
  if (isIndexExpression(value)) {
    return ctx.repeatIndex;
  }
  return resolvePropValue(value, ctx);
}
