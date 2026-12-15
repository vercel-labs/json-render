import { z } from "zod";
import type { ActionBinding } from "./actions";

/**
 * Dynamic value - can be a literal or a `{ $state }` reference to the state model.
 *
 * Used in action params and validation args where values can either be
 * hardcoded or resolved from state at runtime.
 */
export type DynamicValue<T = unknown> = T | { $state: string };

/**
 * Dynamic string value
 */
export type DynamicString = DynamicValue<string>;

/**
 * Dynamic number value
 */
export type DynamicNumber = DynamicValue<number>;

/**
 * Dynamic boolean value
 */
export type DynamicBoolean = DynamicValue<boolean>;

/**
 * Zod schema for dynamic values
 */
export const DynamicValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.object({ $state: z.string() }),
]);

export const DynamicStringSchema = z.union([
  z.string(),
  z.object({ $state: z.string() }),
]);

export const DynamicNumberSchema = z.union([
  z.number(),
  z.object({ $state: z.string() }),
]);

export const DynamicBooleanSchema = z.union([
  z.boolean(),
  z.object({ $state: z.string() }),
]);

export type RepeatStatePath = string | { $item: string };

/**
 * Base UI element structure for v2
 */
export interface UIElement<
  T extends string = string,
  P = Record<string, unknown>,
> {
  /** Component type from the catalog */
  type: T;
  /** Component props */
  props: P;
  /** Child element keys (flat structure) */
  children?: string[];
  slots?: Record<string, string[]>;
  /** Visibility condition */
  visible?: VisibilityCondition;
  /** Event bindings — maps event names to action bindings */
  on?: Record<string, ActionBinding | ActionBinding[]>;
  /** Repeat children once per item in a state array */
  repeat?: { statePath: RepeatStatePath; key?: string };
  /**
   * State watchers — maps JSON Pointer state paths to action bindings.
   * When the value at a watched path changes, the bound actions fire.
   * Useful for cascading dependencies (e.g. country → city option loading).
   */
  watch?: Record<string, ActionBinding | ActionBinding[]>;
}

/**
 * Element with key and parentKey for use with flatToTree.
 * When elements are in an array (not a keyed map), key and parentKey
 * are needed to establish identity and parent-child relationships.
 */
export interface FlatElement<
  T extends string = string,
  P = Record<string, unknown>,
> extends UIElement<T, P> {
  /** Unique key identifying this element */
  key: string;
  /** Parent element key (null for root) */
  parentKey?: string | null;
}

/**
 * Operand of a comparison operator: a number, a prop expression such as
 * `{ $state }`, `{ $item }`, or `{ $template }`, or a custom directive such as
 * `{ "$count": ... }`. Custom directives may carry ordinary sibling arguments
 * (`{ "$scale": 2, arg: 2 }`).
 *
 * Resolved at evaluation time against the visibility context. Spec validation
 * requires either a valid built-in expression shape or at least one
 * non-reserved `$`-prefixed key, so malformed objects such as
 * `{ "$index": false }` are rejected there.
 */
export type ComparisonValue =
  | number
  | { $state: string }
  | Record<string, unknown>;

/**
 * Shared comparison operators for visibility conditions.
 *
 * Use at most ONE comparison operator per condition. If multiple are
 * provided, only the first matching one is evaluated (precedence:
 * eq > neq > gt > gte > lt > lte). With no operator, truthiness is checked.
 *
 * `not` inverts the final result of whichever operator (or truthiness
 * check) is used.
 *
 * `eq`/`neq` accept any value or prop expression; the ordering operators take
 * a {@link ComparisonValue}.
 */
type ComparisonOperators = {
  eq?: unknown;
  neq?: unknown;
  gt?: ComparisonValue;
  gte?: ComparisonValue;
  lt?: ComparisonValue;
  lte?: ComparisonValue;
  not?: true;
};

/**
 * A single state-based condition.
 * Resolves `$state` to a value from the state model, then applies the operator.
 * Without an operator, checks truthiness.
 *
 * When `not` is `true`, the result of the entire condition is inverted.
 * For example `{ $state: "/count", gt: 5, not: true }` means "NOT greater than 5".
 */
export type StateCondition = { $state: string } & ComparisonOperators;

/**
 * A condition that resolves `$item` to a field on the current repeat item.
 * Only meaningful inside a `repeat` scope.
 *
 * Use `""` to reference the whole item, or `"field"` for a specific field.
 */
export type ItemCondition = { $item: string } & ComparisonOperators;

/**
 * A condition that resolves `$index` to the current repeat array index.
 * Only meaningful inside a `repeat` scope.
 */
export type IndexCondition = { $index: true } & ComparisonOperators;

/**
 * A condition whose left-hand side is any prop expression — a literal,
 * `$state`, `$item`, `$index`, `$computed`, or a custom directive — resolved
 * the same way props are resolved before the operator is applied.
 *
 * Use exactly one source per condition object.
 *
 * @example { $value: { $cartCount: {} }, gt: 0 }
 */
export type ValueCondition = { $value: unknown } & ComparisonOperators;

/**
 * A single visibility condition (state, item, index, or value).
 */
export type SingleCondition =
  | StateCondition
  | ItemCondition
  | IndexCondition
  | ValueCondition;

/**
 * AND wrapper — all child conditions must be true.
 * This is the explicit form of the implicit array AND (`SingleCondition[]`).
 * Unlike the implicit form, `$and` supports nested `$or` and `$and` conditions.
 */
export type AndCondition = { $and: VisibilityCondition[] };

/**
 * OR wrapper — at least one child condition must be true.
 */
export type OrCondition = { $or: VisibilityCondition[] };

/**
 * Visibility condition types.
 * - `boolean` — always/never
 * - `SingleCondition` — single condition (`$state`, `$item`, `$index`, or `$value`)
 * - `SingleCondition[]` — implicit AND (all must be true)
 * - `AndCondition` — `{ $and: [...] }`, explicit AND (all must be true)
 * - `OrCondition` — `{ $or: [...] }`, at least one must be true
 */
export type VisibilityCondition =
  | boolean
  | SingleCondition
  | SingleCondition[]
  | AndCondition
  | OrCondition;

/**
 * Flat UI tree structure (optimized for LLM generation)
 */
export interface Spec {
  /** Root element key */
  root: string;
  /** Flat map of elements by key */
  elements: Record<string, UIElement>;
  /** Optional initial state to seed the state model.
   *  Components using statePath will read from / write to this state. */
  state?: Record<string, unknown>;
}

/**
 * State model type
 */
export type StateModel = Record<string, unknown>;

/**
 * An abstract store that owns state and notifies subscribers on change.
 *
 * Consumers can supply their own implementation (backed by Redux, Zustand,
 * XState, etc.) or use the built-in {@link createStateStore} for a simple
 * in-memory store.
 */
export interface StateStore {
  /** Read a value by JSON Pointer path. */
  get: (path: string) => unknown;
  /**
   * Write a value by JSON Pointer path and notify subscribers.
   * Equality is checked by reference (`===`), not deep comparison.
   * Callers must pass a new object/array reference for changes to be detected.
   */
  set: (path: string, value: unknown) => void;
  /**
   * Write multiple values at once and notify subscribers (single notification).
   * Each value is compared by reference (`===`); only paths whose value
   * actually changed are applied.
   */
  update: (updates: Record<string, unknown>) => void;
  /** Return the full state object (used by `useSyncExternalStore`). */
  getSnapshot: () => StateModel;
  /** Optional server snapshot for SSR (passed to `useSyncExternalStore`). Falls back to `getSnapshot` when omitted. */
  getServerSnapshot?: () => StateModel;
  /** Register a listener that is called on every state change. Returns an unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
}

/**
 * Component schema definition using Zod
 */
export type ComponentSchema = z.ZodType<Record<string, unknown>>;

/**
 * Validation mode for catalog validation
 */
export type ValidationMode = "strict" | "warn" | "ignore";

/**
 * JSON patch operation types (RFC 6902)
 */
export type PatchOp = "add" | "remove" | "replace" | "move" | "copy" | "test";

/**
 * JSON patch operation (RFC 6902)
 */
export interface JsonPatch {
  op: PatchOp;
  path: string;
  /** Required for add, replace, test */
  value?: unknown;
  /** Required for move, copy (source location) */
  from?: string;
}

/**
 * Resolve a dynamic value against a state model
 */
export function resolveDynamicValue<T>(
  value: DynamicValue<T>,
  stateModel: StateModel,
): T | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }

  if (typeof value === "object" && "$state" in value) {
    return getByPath(stateModel, (value as { $state: string }).$state) as
      | T
      | undefined;
  }

  return value as T;
}

/**
 * Unescape a JSON Pointer token per RFC 6901 Section 4.
 * ~1 is decoded to / and ~0 is decoded to ~ (order matters).
 */
function unescapeJsonPointer(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/**
 * Parse a JSON Pointer path into unescaped segments.
 */
export function parseJsonPointer(path: string): string[] {
  const raw = path.startsWith("/") ? path.slice(1).split("/") : path.split("/");
  return raw.map(unescapeJsonPointer);
}

const ARRAY_INDEX_PATTERN = /^(?:0|[1-9]\d*)$/;

/**
 * Parse an RFC 6902 array index token.
 *
 * An array index is `"0"` or a non-zero digit followed by digits, and it must
 * be a safe integer. Everything else (`"01"`, `"1foo"`, `"1.5"`, `"-1"`,
 * `" 1"`, `"+1"`, values beyond `Number.MAX_SAFE_INTEGER`) is rejected.
 *
 * `"-"` is not an index. {@link addByPath} and {@link setByPath} treat it as
 * append syntax when it is the final token; reads and removes reject it.
 */
export function parseArrayIndex(segment: string): number | undefined {
  if (!ARRAY_INDEX_PATTERN.test(segment)) return undefined;
  const index = Number(segment);
  return Number.isSafeInteger(index) ? index : undefined;
}

/**
 * Get a value from an object by JSON Pointer path (RFC 6901)
 */
export function getByPath(obj: unknown, path: string): unknown {
  if (!path || path === "/") {
    return obj;
  }

  const segments = parseJsonPointer(path);

  let current: unknown = obj;

  for (const segment of segments) {
    if (current === null || current === undefined) {
      return undefined;
    }

    if (Array.isArray(current)) {
      const index = parseArrayIndex(segment);
      if (index === undefined) return undefined;
      current = current[index];
    } else if (typeof current === "object" && Object.hasOwn(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }

  return current;
}

/** Whether `value` is a plain object rather than an array or class instance. */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Normalized reading of an element's `repeat` field. */
export type ParsedRepeatConfig =
  | { status: "absent" }
  | { status: "invalid"; reason: string }
  | { status: "valid"; statePath: RepeatStatePath; key?: string };

/**
 * Read an element's `repeat` field into one of three states: absent, invalid
 * with a reason, or valid with a typed state path and optional key.
 */
export function parseRepeatConfig(repeat: unknown): ParsedRepeatConfig {
  if (repeat === undefined) return { status: "absent" };
  if (!isPlainRecord(repeat)) {
    return { status: "invalid", reason: "must be an object" };
  }
  const statePath = readRepeatStatePath(repeat.statePath);
  if (statePath === undefined) {
    return {
      status: "invalid",
      reason: 'statePath must be a string or {"$item":"field"}',
    };
  }
  const { key } = repeat;
  if (key === undefined) return { status: "valid", statePath };
  if (typeof key !== "string") {
    return { status: "invalid", reason: "key must be a string" };
  }
  return { status: "valid", statePath, key };
}

function readRepeatStatePath(statePath: unknown): RepeatStatePath | undefined {
  if (typeof statePath === "string") return statePath;
  if (!isPlainRecord(statePath)) return undefined;
  return typeof statePath.$item === "string"
    ? { $item: statePath.$item }
    : undefined;
}

export function resolveRepeatStatePath(
  statePath: unknown,
  repeatBasePath?: string | null,
): string | undefined {
  const parsed = readRepeatStatePath(statePath);
  if (parsed === undefined) return undefined;
  if (typeof parsed === "string") return parsed;
  if (repeatBasePath == null) return undefined;
  if (parsed.$item === "" || parsed.$item === "/") return repeatBasePath;
  return joinStatePath(repeatBasePath, parsed.$item);
}

export function resolveRepeatItemStatePath(
  statePath: string,
  index: number,
): string {
  return joinStatePath(statePath, String(index));
}

function joinStatePath(basePath: string, childPath: string): string {
  const child = childPath.startsWith("/") ? childPath.slice(1) : childPath;
  if (basePath === "" || basePath === "/") {
    return `/${child}`;
  }
  return `${basePath}/${child}`;
}

/** Returns the index a segment names in `arr`, or undefined unless it is a canonical safe index no larger than the length, so writes never leave holes. */
function denseIndex(arr: unknown[], segment: string): number | undefined {
  const index = parseArrayIndex(segment);
  return index !== undefined && index <= arr.length ? index : undefined;
}

/**
 * True for values a path can be walked into.
 *
 * `typeof null === "object"`, so a plain typeof test keeps walking into `null`
 * and the next property access throws. A `null` member is treated like a
 * missing one: callers replace it with the container the next segment needs, or
 * stop when the path cannot be walked.
 */
function isContainer(
  value: unknown,
): value is Record<string, unknown> | unknown[] {
  return typeof value === "object" && value !== null;
}

/**
 * True when `segments` use the append token `"-"` before the final segment
 * without addressing an existing literal member named `-`.
 *
 * RFC 6901 allows `-` as an object key, so a path may walk through a member
 * that really is named `-`. `"-"` is append syntax only as the final token of
 * an array write, so every other occurrence is a malformed path: the write
 * helpers reject it instead of inventing a `"-"` container.
 *
 * The data is walked in one pass, reading only existing members, so validating
 * a path costs the same as walking it. A spec is untrusted input, and a value
 * that resolves to nothing ends the walk: a `"-"` left in the segments after it
 * is one this path cannot address either, so it is rejected just as well
 * without descending again for every token.
 */
export function hasNonFinalAppendToken(
  obj: unknown,
  segments: string[],
): boolean {
  const lastIndex = segments.length - 1;
  let current: unknown = obj;

  for (let i = 0; i < lastIndex; i++) {
    const segment = segments[i]!;

    if (Array.isArray(current)) {
      const index = parseArrayIndex(segment);
      current =
        index === undefined || index >= current.length
          ? undefined
          : current[index];
    } else if (isContainer(current) && Object.hasOwn(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      current = undefined;
    }

    if (segment === "-" && !isContainer(current)) return true;

    if (current === undefined) {
      for (let rest = i + 1; rest < lastIndex; rest++) {
        if (segments[rest] === "-") return true;
      }
      return false;
    }
  }

  return false;
}

/**
 * Set a value in an object by JSON Pointer path (RFC 6901).
 * Automatically creates arrays when the next path segment is an array slot.
 *
 * Array segments must be canonical RFC 6902 indexes (see
 * {@link parseArrayIndex}); malformed tokens leave the target unchanged. A
 * final `"-"` token appends to the array, because the streaming renderers
 * apply `add` patches such as `/elements/main/children/-` through this
 * function. `"-"` anywhere other than the final token is rejected, unless it
 * names an object member that really is called `-`.
 */
export function setByPath(
  obj: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const segments = parseJsonPointer(path);

  if (
    segments.length === 0 ||
    segments.includes("__proto__") ||
    hasNonFinalAppendToken(obj, segments)
  ) {
    return;
  }

  let current: Record<string, unknown> | unknown[] = obj;

  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i]!;
    const nextSegment = segments[i + 1];
    // A missing container is created as an array only when the next token is a
    // valid array slot: a canonical index, or "-" as the final append token.
    const nextIsArraySlot =
      nextSegment !== undefined &&
      (parseArrayIndex(nextSegment) !== undefined ||
        (nextSegment === "-" && i + 1 === segments.length - 1));

    if (Array.isArray(current)) {
      const index = denseIndex(current, segment);
      if (index === undefined) return;
      if (current[index] === undefined || !isContainer(current[index])) {
        current[index] = nextIsArraySlot ? [] : {};
      }
      current = current[index] as Record<string, unknown> | unknown[];
    } else {
      if (!Object.hasOwn(current, segment) || !isContainer(current[segment])) {
        current[segment] = nextIsArraySlot ? [] : {};
      }
      current = current[segment] as Record<string, unknown> | unknown[];
    }
  }

  const lastSegment = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    if (lastSegment === "-") {
      current.push(value);
      return;
    }
    const index = denseIndex(current, lastSegment);
    if (index !== undefined) current[index] = value;
  } else {
    current[lastSegment] = value;
  }
}

/**
 * Add a value per RFC 6902 "add" semantics.
 * For objects: create-or-replace the member.
 * For arrays: insert before the given index, or append if "-".
 *
 * A final `"-"` token appends to the array; `"-"` anywhere earlier is rejected
 * unless it names an object member that really is called `-`.
 */
export function addByPath(
  obj: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const segments = parseJsonPointer(path);

  if (
    segments.length === 0 ||
    segments.includes("__proto__") ||
    hasNonFinalAppendToken(obj, segments)
  ) {
    return;
  }

  let current: Record<string, unknown> | unknown[] = obj;

  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i]!;
    const nextSegment = segments[i + 1];
    // A missing container is created as an array only when the next token is a
    // valid array slot: a canonical index, or "-" as the final append token.
    const nextIsArraySlot =
      nextSegment !== undefined &&
      (parseArrayIndex(nextSegment) !== undefined ||
        (nextSegment === "-" && i + 1 === segments.length - 1));

    if (Array.isArray(current)) {
      const index = denseIndex(current, segment);
      if (index === undefined) return;
      if (current[index] === undefined || !isContainer(current[index])) {
        current[index] = nextIsArraySlot ? [] : {};
      }
      current = current[index] as Record<string, unknown> | unknown[];
    } else {
      if (!Object.hasOwn(current, segment) || !isContainer(current[segment])) {
        current[segment] = nextIsArraySlot ? [] : {};
      }
      current = current[segment] as Record<string, unknown> | unknown[];
    }
  }

  const lastSegment = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    if (lastSegment === "-") {
      current.push(value);
    } else {
      const index = denseIndex(current, lastSegment);
      if (index !== undefined) current.splice(index, 0, value);
    }
  } else {
    current[lastSegment] = value;
  }
}

/**
 * Remove a value per RFC 6902 "remove" semantics.
 * For objects: delete the property.
 * For arrays: splice out the element at the given index.
 */
export function removeByPath(obj: Record<string, unknown>, path: string): void {
  const segments = parseJsonPointer(path);

  if (segments.length === 0 || segments.includes("__proto__")) return;

  let current: Record<string, unknown> | unknown[] = obj;

  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i]!;

    if (Array.isArray(current)) {
      const index = parseArrayIndex(segment);
      if (
        index === undefined ||
        current[index] === undefined ||
        !isContainer(current[index])
      ) {
        return; // path does not exist
      }
      current = current[index] as Record<string, unknown> | unknown[];
    } else {
      if (!Object.hasOwn(current, segment) || !isContainer(current[segment])) {
        return; // path does not exist
      }
      current = current[segment] as Record<string, unknown> | unknown[];
    }
  }

  const lastSegment = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    const index = parseArrayIndex(lastSegment);
    if (index !== undefined && index < current.length) {
      current.splice(index, 1);
    }
  } else {
    delete current[lastSegment];
  }
}

/**
 * Deep equality check for RFC 6902 "test" operation.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;

  if (Array.isArray(a)) {
    if (!Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }

  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(bObj);

  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => deepEqual(aObj[key], bObj[key]));
}

/**
 * Find a form value from params and/or state.
 * Useful in action handlers to locate form input values regardless of path format.
 * Params are literal values (including dynamic bindings resolved before the
 * handler runs); a dot in a parameter value does not make it a state path.
 *
 * Checks in order:
 * 1. Defined direct param key
 * 2. Param keys ending with the field name
 * 3. Matching flat state keys (direct or dot notation)
 * 4. Nested state path using getByPath (slash notation)
 *
 * @example
 * // Find "name" from params or state
 * const name = findFormValue("name", params, state);
 *
 * // Will find from: params.name, params["form.name"], or state["form.name"]
 * // Use "/form/name" for nested state, or { $state: "/form/name" } in an action binding.
 */
export function findFormValue(
  fieldName: string,
  params?: Record<string, unknown>,
  state?: Record<string, unknown>,
): unknown {
  if (params?.[fieldName] !== undefined) {
    return params[fieldName];
  }

  if (params) {
    for (const key of Object.keys(params)) {
      if (key.endsWith(`.${fieldName}`)) {
        return params[key];
      }
    }
  }

  // Check state keys that end with the field name (handles any form naming)
  if (state) {
    for (const key of Object.keys(state)) {
      if (key === fieldName || key.endsWith(`.${fieldName}`)) {
        return state[key];
      }
    }

    // Try getByPath with the raw field name
    const val = getByPath(state, fieldName);
    if (val !== undefined) {
      return val;
    }
  }

  return undefined;
}

// =============================================================================
// SpecStream - Streaming format for progressively building specs
// =============================================================================

/**
 * A SpecStream line - a single patch operation in the stream.
 */
export type SpecStreamLine = JsonPatch;

/**
 * Parse a single SpecStream line into a patch operation.
 * Returns null if the line is invalid or empty.
 *
 * SpecStream is json-render's streaming format where each line is a JSON patch
 * operation that progressively builds up the final spec.
 */
export function parseSpecStreamLine(line: string): SpecStreamLine | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;

  try {
    const patch = JSON.parse(trimmed) as SpecStreamLine;
    if (patch.op && patch.path !== undefined) {
      return patch;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Apply a single RFC 6902 JSON Patch operation to an object.
 * Mutates the object in place.
 *
 * Supports all six RFC 6902 operations: add, remove, replace, move, copy, test.
 *
 * @throws {Error} If a "test" operation fails (value mismatch).
 */
export function applySpecStreamPatch<T extends Record<string, unknown>>(
  obj: T,
  patch: SpecStreamLine,
): T {
  switch (patch.op) {
    case "add":
      addByPath(obj, patch.path, patch.value);
      break;
    case "replace":
      // RFC 6902: target must exist. For streaming tolerance we set regardless.
      setByPath(obj, patch.path, patch.value);
      break;
    case "remove":
      removeByPath(obj, patch.path);
      break;
    case "move": {
      if (!patch.from) break;
      const moveValue = getByPath(obj, patch.from);
      removeByPath(obj, patch.from);
      addByPath(obj, patch.path, moveValue);
      break;
    }
    case "copy": {
      if (!patch.from) break;
      const copyValue = getByPath(obj, patch.from);
      addByPath(obj, patch.path, copyValue);
      break;
    }
    case "test": {
      const actual = getByPath(obj, patch.path);
      if (!deepEqual(actual, patch.value)) {
        throw new Error(
          `Test operation failed: value at "${patch.path}" does not match`,
        );
      }
      break;
    }
  }
  return obj;
}

/**
 * Apply a single RFC 6902 JSON Patch operation to a Spec.
 * Mutates the spec in place and returns it.
 *
 * This is a typed convenience wrapper around `applySpecStreamPatch` that
 * accepts a `Spec` directly without requiring a cast to `Record<string, unknown>`.
 *
 * Note: This mutates the spec. For React state updates, spread the result
 * to create a new reference: `setSpec({ ...applySpecPatch(spec, patch) })`.
 *
 * @example
 * let spec: Spec = { root: "", elements: {} };
 * applySpecPatch(spec, { op: "add", path: "/root", value: "main" });
 */
export function applySpecPatch(spec: Spec, patch: SpecStreamLine): Spec {
  applySpecStreamPatch(spec as unknown as Record<string, unknown>, patch);
  return spec;
}

// =============================================================================
// Nested-to-Flat Conversion
// =============================================================================

/**
 * A nested spec node. This is the tree format that humans naturally write —
 * each node has inline `children` as an array of child node objects rather
 * than string keys.
 */
interface NestedNode {
  type: string;
  props: Record<string, unknown>;
  children?: NestedNode[];
  slots?: Record<string, NestedNode[]>;
  /** Any other top-level fields (visible, on, repeat, etc.) */
  [key: string]: unknown;
}

/**
 * Convert a nested (tree-structured) spec into the flat `Spec` format used
 * by json-render renderers.
 *
 * In the nested format each node has inline `children` as an array of child
 * objects. This function walks the tree, assigns auto-generated keys
 * (`el-0`, `el-1`, ...), and produces a flat `{ root, elements, state }` spec.
 *
 * The top-level `state` field (if present on the root node) is hoisted to
 * `spec.state`.
 *
 * @example
 * ```ts
 * const nested = {
 *   type: "Card",
 *   props: { title: "Hello" },
 *   children: [
 *     { type: "Text", props: { content: "World" } },
 *   ],
 *   state: { count: 0 },
 * };
 * const spec = nestedToFlat(nested);
 * // {
 * //   root: "el-0",
 * //   elements: {
 * //     "el-0": { type: "Card", props: { title: "Hello" }, children: ["el-1"] },
 * //     "el-1": { type: "Text", props: { content: "World" }, children: [] },
 * //   },
 * //   state: { count: 0 },
 * // }
 * ```
 */
export function nestedToFlat(nested: Record<string, unknown>): Spec {
  const elements: Record<string, UIElement> = {};
  let counter = 0;

  function walk(node: Record<string, unknown>): string {
    const key = `el-${counter++}`;
    const {
      type,
      props,
      children: rawChildren,
      slots: rawSlots,
      ...rest
    } = node as NestedNode;

    // Recursively flatten children
    const childKeys: string[] = [];
    if (Array.isArray(rawChildren)) {
      for (const child of rawChildren) {
        if (child && typeof child === "object" && "type" in child) {
          childKeys.push(walk(child as Record<string, unknown>));
        }
      }
    }

    const slots: Record<string, string[]> = {};
    if (rawSlots && typeof rawSlots === "object") {
      for (const [slotName, slotChildren] of Object.entries(rawSlots)) {
        if (!Array.isArray(slotChildren)) continue;
        slots[slotName] = slotChildren.flatMap((child) =>
          child && typeof child === "object" && "type" in child
            ? [walk(child as Record<string, unknown>)]
            : [],
        );
      }
    }

    // Build the flat element, preserving extra fields (visible, on, repeat, etc.)
    // but excluding `state` which is hoisted to spec-level.
    const element: UIElement = {
      type: type ?? "unknown",
      props: (props as Record<string, unknown>) ?? {},
      children: childKeys,
      ...(Object.keys(slots).length > 0 ? { slots } : {}),
    };

    // Copy extra fields (visible, on, repeat) but not state
    for (const [k, v] of Object.entries(rest)) {
      if (k !== "state" && v !== undefined) {
        (element as unknown as Record<string, unknown>)[k] = v;
      }
    }

    elements[key] = element;
    return key;
  }

  const root = walk(nested);

  const spec: Spec = { root, elements };

  // Hoist state from root node if present
  if (
    nested.state &&
    typeof nested.state === "object" &&
    !Array.isArray(nested.state)
  ) {
    spec.state = nested.state as Record<string, unknown>;
  }

  return spec;
}

/**
 * Compile a SpecStream string into a JSON object.
 * Each line should be a patch operation.
 *
 * @example
 * const stream = `{"op":"add","path":"/name","value":"Alice"}
 * {"op":"add","path":"/age","value":30}`;
 * const result = compileSpecStream(stream);
 * // { name: "Alice", age: 30 }
 */
export function compileSpecStream<
  T extends Record<string, unknown> = Record<string, unknown>,
>(stream: string, initial: T = {} as T): T {
  const lines = stream.split("\n");
  const result = { ...initial };

  for (const line of lines) {
    const patch = parseSpecStreamLine(line);
    if (patch) {
      applySpecStreamPatch(result, patch);
    }
  }

  return result as T;
}

/**
 * Streaming SpecStream compiler.
 * Useful for processing SpecStream data as it streams in from AI.
 *
 * @example
 * const compiler = createSpecStreamCompiler<MySpec>();
 *
 * // As chunks arrive:
 * const { result, newPatches } = compiler.push(chunk);
 * if (newPatches.length > 0) {
 *   updateUI(result);
 * }
 *
 * // When done:
 * const finalResult = compiler.getResult();
 */
export interface SpecStreamCompiler<T> {
  /** Push a chunk of text. Returns the current result and any new patches applied. */
  push(chunk: string): { result: T; newPatches: SpecStreamLine[] };
  /** Get the current compiled result */
  getResult(): T;
  /** Get all patches that have been applied */
  getPatches(): SpecStreamLine[];
  /** Reset the compiler to initial state */
  reset(initial?: Partial<T>): void;
}

/**
 * Create a streaming SpecStream compiler.
 *
 * SpecStream is json-render's streaming format. AI outputs patch operations
 * line by line, and this compiler progressively builds the final spec.
 *
 * @example
 * const compiler = createSpecStreamCompiler<TimelineSpec>();
 *
 * // Process streaming response
 * const reader = response.body.getReader();
 * while (true) {
 *   const { done, value } = await reader.read();
 *   if (done) break;
 *
 *   const { result, newPatches } = compiler.push(decoder.decode(value));
 *   if (newPatches.length > 0) {
 *     setSpec(result); // Update UI with partial result
 *   }
 * }
 */
export function createSpecStreamCompiler<T = Record<string, unknown>>(
  initial: Partial<T> = {},
): SpecStreamCompiler<T> {
  let result = { ...initial } as T;
  let buffer = "";
  const appliedPatches: SpecStreamLine[] = [];

  return {
    push(chunk: string): { result: T; newPatches: SpecStreamLine[] } {
      buffer += chunk;
      const newPatches: SpecStreamLine[] = [];

      // Process complete lines
      const lines = buffer.split("\n");
      buffer = lines.pop() || ""; // Keep incomplete line in buffer

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        const patch = parseSpecStreamLine(trimmed);
        if (patch) {
          applySpecStreamPatch(result as Record<string, unknown>, patch);
          appliedPatches.push(patch);
          newPatches.push(patch);
        }
      }

      // Return a shallow copy to trigger re-renders
      if (newPatches.length > 0) {
        result = { ...result };
      }

      return { result, newPatches };
    },

    getResult(): T {
      // Process any remaining buffer
      if (buffer.trim()) {
        const patch = parseSpecStreamLine(buffer);
        if (patch) {
          applySpecStreamPatch(result as Record<string, unknown>, patch);
          appliedPatches.push(patch);
          result = { ...result };
        }
        buffer = "";
      }
      return result;
    },

    getPatches(): SpecStreamLine[] {
      return [...appliedPatches];
    },

    reset(newInitial: Partial<T> = {}): void {
      result = { ...newInitial } as T;
      buffer = "";
      appliedPatches.length = 0;
    },
  };
}

// =============================================================================
// Mixed Stream Parser — for chat + GenUI (text interleaved with JSONL patches)
// =============================================================================

/** The opening fence for a spec block (e.g. ` ```spec `). */
const SPEC_FENCE_OPEN = "```spec";
/** The closing fence for a spec block. */
const SPEC_FENCE_CLOSE = "```";

/** Receives the lines a {@link createStreamScanner} classifies. */
interface StreamScannerHandlers {
  /** Prose that cannot turn out to be a spec line any more. */
  onText: (text: string) => void;
  /** A line that parsed as a JSON patch. */
  onPatch: (patch: SpecStreamLine) => void;
  /** A non-empty line inside a spec fence that is not a patch. */
  onInvalidLine?: (line: string) => void;
}

/**
 * A stateful line scanner, shared by {@link createMixedStreamParser},
 * {@link splitSpecText} and {@link createJsonRenderTransform} so that all three
 * read the same text the same way.
 */
interface StreamScanner {
  /** Feed text. Emits prose and patches in document order. */
  write(text: string): void;
  /** Classify the unterminated tail of the input. */
  finish(): void;
  /** `finish()`, then act as if the next character starts a fresh line. */
  reset(): void;
}

/** One classified piece of a stream, in document order. */
type ClassifiedEvent =
  | { type: "text"; text: string }
  | { type: "patch"; patch: SpecStreamLine };

/**
 * Create the line scanner behind the streaming helpers.
 *
 * A line is buffered only while it could still belong to a spec block: its
 * leading whitespace until the first other character, a line that starts with
 * `{` or a backtick, and every line inside a spec fence. Prose is emitted as
 * soon as it cannot become a patch, so indentation never leaks into the text
 * and long prose keeps flowing.
 */
function createStreamScanner(handlers: StreamScannerHandlers): StreamScanner {
  let inSpecFence = false;
  let line = "";
  let lineKind: "undecided" | "candidate" | "prose" = "undecided";
  let pending = "";

  function emitPending(): void {
    if (!pending) return;
    const text = pending;
    pending = "";
    handlers.onText(text);
  }

  /** Classify the buffered line, with or without its trailing line break. */
  function classifyLine(terminated: boolean): void {
    const raw = line;
    const trimmed = raw.trim();
    const lineBreak = terminated ? "\n" : "";
    line = "";

    if (!inSpecFence && trimmed.startsWith(SPEC_FENCE_OPEN)) {
      inSpecFence = true;
      return;
    }
    if (inSpecFence && trimmed === SPEC_FENCE_CLOSE) {
      inSpecFence = false;
      return;
    }

    if (inSpecFence) {
      if (!trimmed) return;
      const patch = parseSpecStreamLine(trimmed);
      if (patch) {
        emitPending();
        handlers.onPatch(patch);
      } else {
        handlers.onInvalidLine?.(raw);
      }
      return;
    }

    if (trimmed) {
      const patch = parseSpecStreamLine(trimmed);
      if (patch) {
        // Prose that came before the patch goes out first.
        emitPending();
        handlers.onPatch(patch);
        return;
      }
    }

    // Ordinary prose, a line that only looks like a patch, or a blank line:
    // keep its own bytes, including any indentation.
    pending += raw + lineBreak;
  }

  function finish(): void {
    if (lineKind !== "prose") classifyLine(false);
    lineKind = "undecided";
    emitPending();
  }

  return {
    write(text: string): void {
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;

        if (ch === "\n") {
          if (lineKind === "prose") {
            pending += "\n";
          } else {
            classifyLine(true);
          }
          lineKind = "undecided";
          continue;
        }

        if (inSpecFence || lineKind === "candidate") {
          line += ch;
          lineKind = "candidate";
          continue;
        }

        if (lineKind === "prose") {
          pending += ch;
          continue;
        }

        if (ch.trim() === "") {
          // Leading whitespace is held until the line is classified.
          line += ch;
          continue;
        }

        if (ch === "{" || ch === "`") {
          line += ch;
          lineKind = "candidate";
          continue;
        }

        lineKind = "prose";
        pending += line + ch;
        line = "";
      }

      emitPending();
    },

    finish,

    reset(): void {
      finish();
      inSpecFence = false;
    },
  };
}

/**
 * Callbacks for the mixed stream parser.
 */
export interface MixedStreamCallbacks {
  /** Called when a JSONL patch line is parsed */
  onPatch: (patch: SpecStreamLine) => void;
  /** Called for prose, including its line breaks */
  onText: (text: string) => void;
}

/**
 * A stateful parser for mixed streams that contain both text and JSONL patches.
 * Used in chat + GenUI scenarios where an LLM responds with conversational text
 * interleaved with json-render JSONL patch operations.
 */
export interface MixedStreamParser {
  /** Push a chunk of streamed data. Calls onPatch/onText for each complete line. */
  push(chunk: string): void;
  /** Flush any remaining buffered content. Call when the stream ends. */
  flush(): void;
}

/**
 * Create a parser for mixed text + JSONL streams.
 *
 * In chat + GenUI scenarios, an LLM streams a response that contains both
 * conversational text and json-render JSONL patch lines. This parser buffers
 * incoming chunks, splits them into lines, and classifies each line as either
 * a JSONL patch (via `parseSpecStreamLine`) or plain text.
 *
 * `onText` receives the prose exactly as {@link createJsonRenderTransform}
 * streams it, line breaks included: a prose line arrives with its trailing
 * newline, a blank line arrives as `"\n"`, and the ```spec fence lines are
 * swallowed together with their own line break. Concatenating the `onText`
 * arguments therefore reproduces the transform's prose for the same text.
 *
 * @example
 * const parser = createMixedStreamParser({
 *   onText: (text) => appendToMessage(text),
 *   onPatch: (patch) => applySpecPatch(spec, patch),
 * });
 *
 * // As chunks arrive from the stream:
 * for await (const chunk of stream) {
 *   parser.push(chunk);
 * }
 * parser.flush();
 */
export function createMixedStreamParser(
  callbacks: MixedStreamCallbacks,
): MixedStreamParser {
  let pendingText = "";

  /** Hand complete lines to `onText`, each with its own line break. */
  function emitCompleteLines(): void {
    let lineBreak = pendingText.indexOf("\n");
    while (lineBreak !== -1) {
      callbacks.onText(pendingText.slice(0, lineBreak + 1));
      pendingText = pendingText.slice(lineBreak + 1);
      lineBreak = pendingText.indexOf("\n");
    }
  }

  const scanner = createStreamScanner({
    onText(text) {
      pendingText += text;
      emitCompleteLines();
    },
    onPatch(patch) {
      callbacks.onPatch(patch);
    },
  });

  return {
    push(chunk: string): void {
      scanner.write(chunk);
    },

    flush(): void {
      scanner.finish();
      if (pendingText) {
        callbacks.onText(pendingText);
        pendingText = "";
      }
    },
  };
}

// =============================================================================
// Splitting a complete text the way the transform streams it
// =============================================================================

/** A prose segment produced by {@link splitSpecText}. */
export interface SpecTextSegment {
  type: "text";
  /** The prose exactly as `createJsonRenderTransform` would stream it. */
  text: string;
}

/** A patch segment produced by {@link splitSpecText}. */
export interface SpecPatchSegment {
  type: "patch";
  patch: SpecStreamLine;
}

/** A segment produced by {@link splitSpecText}, in document order. */
export type SpecSegment = SpecTextSegment | SpecPatchSegment;

/**
 * The result of {@link splitSpecText}.
 *
 * `invalid` holds the lines that sat inside a ```spec fence but did not parse
 * as a patch. The transform drops them, and so do `segments`.
 */
export interface SplitSpecTextResult {
  segments: SpecSegment[];
  invalid: string[];
}

/**
 * Split a complete text into the prose and patch segments that
 * {@link createJsonRenderTransform} would stream for it.
 *
 * Use this when the raw transcript is stored and later split again, for example
 * when a conversation reloads: concatenating the text segments gives exactly
 * the prose the user saw live. Adjacent prose is merged into one segment.
 *
 * Pass an array to replay several text blocks, for example the `text` parts of
 * a stored SDK transcript. Each entry is read as one block, the same way the
 * transform reads the deltas between `text-start` and `text-end`: the line in
 * progress is closed at the end of a block, an unterminated line does not join
 * the next block, and a ```spec fence left open in one block does not carry
 * over into the next one.
 *
 * @example
 * const { segments, invalid } = splitSpecText(transcript);
 * for (const segment of segments) {
 *   if (segment.type === "text") renderProse(segment.text);
 *   else applySpecPatch(spec, segment.patch);
 * }
 *
 * // A stored multi-block transcript replays like the live stream.
 * splitSpecText(textParts);
 */
export function splitSpecText(
  text: string | readonly string[],
): SplitSpecTextResult {
  const segments: SpecSegment[] = [];
  const invalid: string[] = [];

  const scanner = createStreamScanner({
    onText(chunk) {
      const last = segments[segments.length - 1];
      if (last?.type === "text") {
        last.text += chunk;
      } else {
        segments.push({ type: "text", text: chunk });
      }
    },
    onPatch(patch) {
      segments.push({ type: "patch", patch });
    },
    onInvalidLine(line) {
      invalid.push(line);
    },
  });

  const blocks = typeof text === "string" ? [text] : text;
  for (const block of blocks) {
    scanner.write(block);
    // Block boundary: classify the line in progress, as `text-end` does, and
    // start the next block on a fresh line, outside any fence.
    scanner.reset();
  }

  return { segments, invalid };
}

// =============================================================================
// AI SDK Stream Transform
// =============================================================================

/**
 * Minimal chunk shape compatible with the AI SDK's `UIMessageChunk`.
 *
 * Defined here so that `@json-render/core` has no dependency on the `ai`
 * package. The discriminated union covers the three text-related chunk types
 * the transform inspects; all other chunk types pass through via the fallback.
 */
export type StreamChunk =
  | { type: "text-start"; id: string; [k: string]: unknown }
  | { type: "text-delta"; id: string; delta: string; [k: string]: unknown }
  | { type: "text-end"; id: string; [k: string]: unknown }
  | { type: string; [k: string]: unknown };

/**
 * Creates a `TransformStream` that intercepts AI SDK UI message stream chunks
 * and classifies text content as either prose or json-render JSONL patches.
 *
 * Two classification modes:
 *
 * 1. **Fence mode** (preferred): Lines between ` ```spec ` and ` ``` ` are
 *    parsed as JSONL patches. Fence delimiters are swallowed (not emitted).
 * 2. **Heuristic mode** (backward compat): Outside of fences, lines starting
 *    with `{` are buffered and tested with `parseSpecStreamLine`. Valid patches
 *    are emitted as {@link SPEC_DATA_PART_TYPE} parts; everything else is
 *    flushed as text.
 *
 * Only text that could still become a spec line is held back: the indentation
 * at the start of a line, a line that starts with `{` or a backtick, and the
 * line in progress inside a fence. Prose is batched, so the prose carried by
 * one `text-delta` leaves as a single `text-delta` instead of one per
 * character.
 *
 * Non-text chunks (tool events, step markers, etc.) are passed through unchanged.
 *
 * @example
 * ```ts
 * import { createJsonRenderTransform } from "@json-render/core";
 * import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
 *
 * const stream = createUIMessageStream({
 *   execute: async ({ writer }) => {
 *     writer.merge(
 *       result.toUIMessageStream().pipeThrough(createJsonRenderTransform()),
 *     );
 *   },
 * });
 * return createUIMessageStreamResponse({ stream });
 * ```
 */
export function createJsonRenderTransform(): TransformStream<
  StreamChunk,
  StreamChunk
> {
  let currentTextId = "";
  // Whether we are currently inside a text block (between text-start/text-end).
  // Used to split text blocks around spec data so the AI SDK creates separate
  // text parts, preserving interleaving of prose and UI in message.parts.
  let inTextBlock = false;
  let textIdCounter = 0;
  // Prose classified during the current chunk, emitted as one text-delta.
  let proseBuffer = "";
  let classified: ClassifiedEvent[] = [];

  const scanner = createStreamScanner({
    onText(text) {
      classified.push({ type: "text", text });
    },
    onPatch(patch) {
      classified.push({ type: "patch", patch });
    },
  });

  /** Close the current text block if one is open. */
  function closeTextBlock(
    controller: TransformStreamDefaultController<StreamChunk>,
  ) {
    if (inTextBlock) {
      controller.enqueue({ type: "text-end", id: currentTextId });
      inTextBlock = false;
    }
  }

  /** Ensure a text block is open, starting a new one if needed. */
  function ensureTextBlock(
    controller: TransformStreamDefaultController<StreamChunk>,
  ) {
    if (!inTextBlock) {
      textIdCounter++;
      currentTextId = String(textIdCounter);
      controller.enqueue({ type: "text-start", id: currentTextId });
      inTextBlock = true;
    }
  }

  /** Emit the prose held so far as one text-delta. */
  function flushProse(
    controller: TransformStreamDefaultController<StreamChunk>,
  ) {
    if (!proseBuffer) return;
    const delta = proseBuffer;
    proseBuffer = "";
    ensureTextBlock(controller);
    controller.enqueue({ type: "text-delta", id: currentTextId, delta });
  }

  function emitPatch(
    patch: SpecStreamLine,
    controller: TransformStreamDefaultController<StreamChunk>,
  ) {
    closeTextBlock(controller);
    controller.enqueue({
      type: SPEC_DATA_PART_TYPE,
      data: { type: "patch", patch },
    });
  }

  /** Emit what the scanner classified during the current call, in order. */
  function emitClassified(
    controller: TransformStreamDefaultController<StreamChunk>,
  ) {
    for (const event of classified) {
      if (event.type === "text") {
        proseBuffer += event.text;
      } else {
        flushProse(controller);
        emitPatch(event.patch, controller);
      }
    }
    classified = [];
    // One incoming chunk produces at most one text-delta for its prose.
    flushProse(controller);
  }

  function endTextBlock(
    controller: TransformStreamDefaultController<StreamChunk>,
  ) {
    scanner.reset();
    emitClassified(controller);
    closeTextBlock(controller);
  }

  return new TransformStream<StreamChunk, StreamChunk>({
    transform(chunk, controller) {
      switch (chunk.type) {
        case "text-start": {
          endTextBlock(controller);
          const id = (chunk as { id: string }).id;
          const idNum = parseInt(id, 10);
          if (!isNaN(idNum) && idNum >= textIdCounter) {
            textIdCounter = idNum;
          }
          currentTextId = id;
          inTextBlock = true;
          controller.enqueue(chunk);
          break;
        }

        case "text-delta": {
          const delta = chunk as { id: string; delta: string };
          scanner.write(delta.delta);
          emitClassified(controller);
          break;
        }

        case "text-end": {
          endTextBlock(controller);
          break;
        }

        case "start-step":
        case "error":
        case "abort": {
          endTextBlock(controller);
          controller.enqueue(chunk);
          break;
        }

        default: {
          controller.enqueue(chunk);
          break;
        }
      }
    },

    flush(controller) {
      endTextBlock(controller);
    },
  });
}

/**
 * The key registered in `AppDataParts` for json-render specs.
 * The AI SDK automatically prefixes this with `"data-"` on the wire,
 * so the actual stream chunk type is `"data-spec"` (see {@link SPEC_DATA_PART_TYPE}).
 *
 * @example
 * ```ts
 * import { SPEC_DATA_PART, type SpecDataPart } from "@json-render/core";
 * type AppDataParts = { [SPEC_DATA_PART]: SpecDataPart };
 * ```
 */
export const SPEC_DATA_PART = "spec" as const;

/**
 * The wire-format type string as it appears in stream chunks and message parts.
 * This is `"data-"` + {@link SPEC_DATA_PART} — i.e. `"data-spec"`.
 *
 * Use this constant when filtering message parts or enqueuing stream chunks.
 */
export const SPEC_DATA_PART_TYPE = `data-${SPEC_DATA_PART}` as const;

/**
 * Discriminated union for the payload of a {@link SPEC_DATA_PART_TYPE} SSE part.
 *
 * - `"patch"`: A single RFC 6902 JSON Patch operation (streaming, progressive UI).
 * - `"flat"`: A complete flat spec with `root`, `elements`, and optional `state`.
 * - `"nested"`: A complete nested spec (tree structure — schema depends on catalog).
 */
export type SpecDataPart =
  | { type: "patch"; patch: JsonPatch }
  | { type: "flat"; spec: Spec }
  | { type: "nested"; spec: Record<string, unknown> };

/**
 * Convenience wrapper that pipes an AI SDK UI message stream through the
 * json-render transform, classifying text as prose or JSONL patches.
 *
 * Eliminates the need for manual `pipeThrough(createJsonRenderTransform())`
 * and the associated type cast.
 *
 * @example
 * ```ts
 * import { pipeJsonRender } from "@json-render/core";
 *
 * const stream = createUIMessageStream({
 *   execute: async ({ writer }) => {
 *     writer.merge(pipeJsonRender(result.toUIMessageStream()));
 *   },
 * });
 * return createUIMessageStreamResponse({ stream });
 * ```
 */
export function pipeJsonRender<T = StreamChunk>(
  stream: ReadableStream<T>,
): ReadableStream<T> {
  return stream.pipeThrough(
    createJsonRenderTransform() as unknown as TransformStream<T, T>,
  );
}
