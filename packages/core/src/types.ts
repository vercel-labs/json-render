import { z } from "zod";
import type { ActionBinding } from "./actions";
import { addByPath, getByPath, removeByPath, setByPath } from "./pointer";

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

export {
  addByPath,
  getByPath,
  hasNonFinalAppendToken,
  parseArrayIndex,
  parseJsonPointer,
  removeByPath,
  setByPath,
} from "./pointer";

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

export * from "./spec-stream";
