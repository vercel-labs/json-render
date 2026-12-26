// =============================================================================
// Expanded text budget
// =============================================================================

/**
 * Largest string a single interpolation or directive result may produce.
 */
export const DEFAULT_MAX_EXPANDED_STRING = 1_048_576;

/**
 * Most characters one resolution scope may expand in total.
 *
 * One scope is a prop object, a static spec evaluation, or a chain of actions,
 * depending on the host that owns the budget.
 */
export const DEFAULT_MAX_EXPANDED_TEXT = 8_388_608;

/**
 * Most entries the resolved values of one scope may contain.
 *
 * Resolving a prop or an action parameter can copy a subtree out of the state
 * model, so the entry count bounds the graph a host clones. One budget covers a
 * whole resolution scope, such as a chain of actions, so the count is the total
 * across every value validated through that budget rather than a per-value cap.
 */
export const DEFAULT_MAX_RESOLVED_ENTRIES = 10_000;

/**
 * Deepest nesting a reference value may have when it is converted to text or
 * walked as a resolved graph.
 */
const MAX_REFERENCE_DEPTH = 32;

/** Options for a {@link TextBudget}. */
export interface TextBudgetOptions {
  /** Largest single expanded string. Default: {@link DEFAULT_MAX_EXPANDED_STRING}. */
  maxStringLength?: number;
  /** Most characters expanded in one scope. Default: {@link DEFAULT_MAX_EXPANDED_TEXT}. */
  maxTotalChars?: number;
  /**
   * Most resolved-value entries one scope may validate. Default:
   * {@link DEFAULT_MAX_RESOLVED_ENTRIES}.
   */
  maxResolvedEntries?: number;
}

/** Options for {@link chargeResolvedValue}. */
export interface ResolvedValueOptions {
  /**
   * Most entries one walk may visit. Default:
   * {@link DEFAULT_MAX_RESOLVED_ENTRIES}. The entries the budget has left cap
   * the walk as well, so a shared budget also bounds a single value.
   */
  maxEntries?: number;
  /** Deepest nesting the walk may follow. Default: 32. */
  maxDepth?: number;
}

/** Raised when a template or directive would expand past its text budget. */
export class TextBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TextBudgetError";
  }
}

function clampBudget(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

/**
 * A shared budget for the text produced while resolving one prop object,
 * static spec, or action chain.
 *
 * Every expanded string is charged as it is appended, so an oversized result is
 * rejected before it is materialized. Sharing one budget across a resolution
 * scope bounds the total text it can produce, not only each individual string.
 */
export class TextBudget {
  /** Largest single expanded string this budget accepts. */
  readonly maxStringLength: number;
  /** Most characters this budget accepts in total. */
  readonly maxTotalChars: number;
  /** Characters this budget may still spend. */
  remainingChars: number;
  /** Most resolved-value entries this budget accepts in total. */
  readonly maxResolvedEntries: number;
  /** Resolved-value entries this budget may still visit. */
  remainingEntries: number;

  constructor(options: TextBudgetOptions = {}) {
    this.maxStringLength = clampBudget(
      options.maxStringLength,
      DEFAULT_MAX_EXPANDED_STRING,
    );
    this.maxTotalChars = clampBudget(
      options.maxTotalChars,
      DEFAULT_MAX_EXPANDED_TEXT,
    );
    this.maxResolvedEntries = clampBudget(
      options.maxResolvedEntries,
      DEFAULT_MAX_RESOLVED_ENTRIES,
    );
    this.remainingChars = this.maxTotalChars;
    this.remainingEntries = this.maxResolvedEntries;
  }

  /**
   * Spend one entry of the resolved-value budget.
   *
   * Every value {@link chargeResolvedValue} visits draws one entry, so a scope
   * that validates the same records over and over stops at the scope limit
   * instead of walking them again.
   *
   * @throws {TextBudgetError} when the scope has visited all its entries.
   */
  chargeEntry(): void {
    this.chargeEntries(1);
  }

  /**
   * Spend `count` entries of the resolved-value budget.
   *
   * @throws {TextBudgetError} when the scope would visit more entries than remain.
   */
  chargeEntries(count: number): void {
    if (count <= 0) return;
    if (count > this.remainingEntries) {
      throw new TextBudgetError(
        `Resolved values exceed the ${this.maxResolvedEntries} entry budget`,
      );
    }
    this.remainingEntries -= count;
  }

  /**
   * Spend `length` characters of the budget.
   *
   * @throws {TextBudgetError} when one string or the whole scope is over budget.
   */
  charge(length: number): void {
    if (!Number.isFinite(length) || length <= 0) return;
    if (length > this.maxStringLength) {
      throw new TextBudgetError(
        `Expanded text exceeds ${this.maxStringLength} characters`,
      );
    }
    if (length > this.remainingChars) {
      throw new TextBudgetError(
        `Expanded text exceeds the ${this.maxTotalChars} character budget`,
      );
    }
    this.remainingChars -= length;
  }
}

/** Resolves one `${name}` reference inside a template. */
export type TemplateReferenceResolver = (name: string) => unknown;

/**
 * The pieces of one expansion, appended in order.
 *
 * Pieces are kept apart until the end so the result is only joined once every
 * segment has been charged, and so no intermediate result exceeds the per
 * string limit.
 */
interface TextAssembly {
  readonly budget: TextBudget;
  readonly maxLength: number;
  readonly parts: string[];
  length: number;
}

function appendPiece(assembly: TextAssembly, piece: string): void {
  if (piece.length === 0) return;
  const next = assembly.length + piece.length;
  if (next > assembly.maxLength) {
    throw new TextBudgetError(
      `Expanded text exceeds ${assembly.maxLength} characters`,
    );
  }
  assembly.budget.charge(piece.length);
  assembly.parts.push(piece);
  assembly.length = next;
}

/**
 * Append the text of one reference value.
 *
 * Arrays are converted element by element, so nested arrays, element text, and
 * the separator are charged before they are appended instead of being joined
 * into one string first. Values without a meaningful text form (objects,
 * functions, symbols) are rejected instead of being stringified.
 */
function appendReferenceText(
  assembly: TextAssembly,
  value: unknown,
  depth: number,
): void {
  // A reference costs at least one character of budget even when it resolves to
  // no text, so a template built from empty references is still bounded.
  assembly.budget.charge(1);
  if (value === null || value === undefined) return;
  switch (typeof value) {
    case "string":
      appendPiece(assembly, value);
      return;
    case "number":
    case "boolean":
    case "bigint":
      appendPiece(assembly, String(value));
      return;
    case "object":
      break;
    default:
      throw new TextBudgetError(
        `Cannot expand a ${typeof value} value as text`,
      );
  }
  if (!Array.isArray(value)) {
    throw new TextBudgetError("Cannot expand a non-array object as text");
  }
  if (depth >= MAX_REFERENCE_DEPTH) {
    throw new TextBudgetError(
      `Expanded text exceeds ${MAX_REFERENCE_DEPTH} levels of nesting`,
    );
  }
  // Every element costs at least one character, so an array that is longer than
  // the per-string limit or the remaining budget cannot fit. Reject it without
  // walking it.
  if (value.length > assembly.maxLength) {
    throw new TextBudgetError(
      `Expanded text exceeds ${assembly.maxLength} characters`,
    );
  }
  if (value.length > assembly.budget.remainingChars) {
    throw new TextBudgetError(
      `Expanded text exceeds the ${assembly.budget.maxTotalChars} character budget`,
    );
  }
  for (let index = 0; index < value.length; index += 1) {
    if (index > 0) appendPiece(assembly, ",");
    appendReferenceText(assembly, value[index], depth + 1);
  }
}

/**
 * Interpolate `${name}` references in `template`.
 *
 * The template is scanned once from left to right, and every literal segment and
 * expanded reference is charged to `budget` before it is appended, so a
 * template that would expand past the budget throws {@link TextBudgetError}
 * instead of allocating the string. A template without references is charged in
 * full before it is returned, an unterminated `${` is left as literal text, and
 * an empty `${}` stays literal text instead of resolving an empty path.
 */
export function expandTemplate(
  template: string,
  resolve: TemplateReferenceResolver,
  budget: TextBudget,
): string {
  if (!template.includes("${")) {
    budget.charge(template.length);
    return template;
  }
  const assembly: TextAssembly = {
    budget,
    maxLength: budget.maxStringLength,
    parts: [],
    length: 0,
  };
  let index = 0;
  while (index < template.length) {
    const open = template.indexOf("${", index);
    if (open === -1) {
      appendPiece(assembly, template.slice(index));
      break;
    }
    if (open > index) appendPiece(assembly, template.slice(index, open));
    const close = template.indexOf("}", open + 2);
    if (close === -1) {
      // No closing brace, so the rest of the template is literal text. The scan
      // stops here instead of retrying at every later position.
      appendPiece(assembly, template.slice(open));
      break;
    }
    const name = template.slice(open + 2, close);
    if (name.length === 0) {
      // `${}` names no reference, so it is preserved as literal text. Charging
      // its three characters keeps a template made of empty references bounded,
      // and the resolver never sees an empty path.
      appendPiece(assembly, template.slice(open, close + 1));
      index = close + 1;
      continue;
    }
    appendReferenceText(assembly, resolve(name), 0);
    index = close + 1;
  }
  return assembly.parts.join("");
}

/**
 * Charge every string in an already resolved value graph to `budget`.
 *
 * Resolving a prop or an action parameter can bring a string or a subtree out of
 * the state model without expanding a template, so a host that is about to copy
 * the graph charges it first. Only plain data is accepted: own data properties of
 * plain records, arrays, and the primitives `structuredClone` can copy. A record
 * with a custom prototype and built-ins with internal state (`Map`, `Set`,
 * `Date`, `RegExp`, `ArrayBuffer`, typed arrays, `DataView`, `Blob`, and so on)
 * are rejected instead of being walked as if they were data, because their
 * contents are not visible through their own enumerable properties.
 *
 * The walk itself is bounded by its entry and depth counts, visits every own
 * enumerable key of an array (named properties are charged like record keys
 * rather than skipped), and rejects cycles. Every visited value also draws one
 * entry from `budget`, so callers that share one budget across an action chain
 * bound the total graph the chain validates rather than each value separately.
 *
 * Plain records are recognized without an exception on Node.js: the built-in
 * checks come from `node:util`'s `types` when the runtime provides it. The
 * portable throwing probes remain only as the fallback for other runtimes.
 *
 * Every property is read from its own data descriptor, so an accessor is
 * rejected instead of being invoked and the walk charges exactly the values a
 * structured clone copies. A built-in whose prototype was replaced is still
 * detected, so hiding the prototype does not turn it into data.
 *
 * @throws {TextBudgetError} when the graph exceeds the text, entry, or depth
 * limit, or contains a value that is not plain data.
 */
export function chargeResolvedValue(
  value: unknown,
  budget: TextBudget,
  options: ResolvedValueOptions = {},
): void {
  const maxEntries = clampBudget(
    options.maxEntries,
    DEFAULT_MAX_RESOLVED_ENTRIES,
  );
  const maxDepth = clampBudget(options.maxDepth, MAX_REFERENCE_DEPTH);
  const ancestors = new Set<object>();
  let entries = 0;
  const walk = (current: unknown, depth: number): void => {
    entries += 1;
    if (entries > maxEntries) {
      throw new TextBudgetError(`Resolved value exceeds ${maxEntries} entries`);
    }
    // The same entry is drawn from the scope budget, so a caller that shares one
    // budget across an action chain bounds the total graph it validates.
    budget.chargeEntry();
    if (typeof current === "string") {
      budget.charge(current.length);
      return;
    }
    if (current === null) return;
    if (
      typeof current === "number" ||
      typeof current === "boolean" ||
      typeof current === "undefined" ||
      typeof current === "bigint"
    ) {
      return;
    }
    if (typeof current !== "object") {
      throw new TextBudgetError(
        `Resolved value contains a ${typeof current} that is not plain data`,
      );
    }
    if (depth >= maxDepth) {
      throw new TextBudgetError(
        `Resolved value exceeds ${maxDepth} levels of nesting`,
      );
    }
    if (ancestors.has(current)) {
      throw new TextBudgetError("Resolved value contains a cycle");
    }
    ancestors.add(current);
    try {
      const isList = Array.isArray(current);
      if (isList) {
        // The array itself is copied, so its length bounds the copy before any
        // keys are enumerated.
        if (entries + current.length > maxEntries) {
          throw new TextBudgetError(
            `Resolved value exceeds ${maxEntries} entries`,
          );
        }
        if (current.length > budget.remainingEntries) {
          throw new TextBudgetError(
            `Resolved values exceed the ${budget.maxResolvedEntries} entry budget`,
          );
        }
      } else if (!isPlainDataRecord(current)) {
        throw new TextBudgetError(
          `Resolved value contains ${describeValueType(current)}, which is not plain data`,
        );
      }
      const record = current as Record<string, unknown>;
      let visitedIndexKeys = 0;
      // `Object.keys` and a structured clone visit the same properties: own
      // enumerable string keys. Each value comes from its data descriptor, so a
      // getter can neither run during the walk nor supply a different value to
      // the clone.
      for (const key of Object.keys(record)) {
        const descriptor = Object.getOwnPropertyDescriptor(record, key);
        if (descriptor === undefined || !("value" in descriptor)) {
          throw new TextBudgetError(
            "Resolved value contains an accessor property, which is not plain data",
          );
        }
        if (isList && isArrayIndexKey(key)) {
          visitedIndexKeys += 1;
        } else {
          // A named property on an array is copied with it, so its key is
          // charged like a record key instead of being skipped by an
          // index-only walk.
          budget.charge(key.length);
        }
        walk(descriptor.value, depth + 1);
      }
      if (isList) {
        // Sparse-array holes are still allocated by structuredClone, so charge
        // unvisited slots against both the single-walk and shared entry budgets.
        const holes = current.length - visitedIndexKeys;
        if (holes > 0) {
          if (entries + holes > maxEntries) {
            throw new TextBudgetError(
              `Resolved value exceeds ${maxEntries} entries`,
            );
          }
          entries += holes;
          budget.chargeEntries(holes);
        }
      }
    } finally {
      ancestors.delete(current);
    }
  };
  walk(value, 0);
}

/** A property name that is a canonical array index. */
function isArrayIndexKey(key: string): boolean {
  const index = Number(key);
  return (
    Number.isInteger(index) &&
    index >= 0 &&
    index < 4_294_967_295 &&
    String(index) === key
  );
}

/**
 * The subset of `node:util`'s `types` used to recognize built-ins.
 *
 * Each function reads an internal slot and returns a boolean. None of them
 * invokes a method lookup, a getter, or a proxy trap on the value, so checking a
 * plain record costs no exceptions.
 */
interface NodeUtilTypes {
  isMap(value: unknown): boolean;
  isSet(value: unknown): boolean;
  isWeakMap(value: unknown): boolean;
  isWeakSet(value: unknown): boolean;
  isArrayBuffer(value: unknown): boolean;
  isSharedArrayBuffer(value: unknown): boolean;
  isDate(value: unknown): boolean;
  isRegExp(value: unknown): boolean;
  isPromise(value: unknown): boolean;
  isNumberObject(value: unknown): boolean;
  isStringObject(value: unknown): boolean;
  isBooleanObject(value: unknown): boolean;
  isBigIntObject(value: unknown): boolean;
  isSymbolObject(value: unknown): boolean;
}

/**
 * `node:util`'s internal-slot checks, when the runtime provides them.
 *
 * The portable probes below can only report a missing internal slot by
 * throwing, so validating a graph of ordinary records would run every probe for
 * every record. `util.types` exposes the same checks as boolean predicates,
 * which makes the plain-record path exception free on Node.js 22.3 and later.
 *
 * The module is read through `process.getBuiltinModule` instead of an import, so
 * a browser or edge bundle never resolves `node:util` and keeps the probes.
 */
function loadNodeUtilTypes(): NodeUtilTypes | null {
  const runtime = (
    globalThis as {
      process?: { getBuiltinModule?: (id: string) => unknown };
    }
  ).process;
  if (typeof runtime?.getBuiltinModule !== "function") return null;
  try {
    const util = runtime.getBuiltinModule("node:util") as
      | { types?: NodeUtilTypes }
      | undefined;
    return util?.types ?? null;
  } catch {
    // A runtime that exposes the accessor but refuses the module keeps the
    // portable probes instead of failing to load this module.
    return null;
  }
}

const nodeUtilTypes = loadNodeUtilTypes();

/**
 * Brand probes for built-ins that carry hidden state.
 *
 * A probe calls a method or accessor that requires one specific internal slot,
 * or reads an own descriptor, and reports a missing slot by throwing. None of
 * the probes reads a property or runs a getter on the value. This matters
 * because `Object.prototype.toString` derives its tag from
 * `Symbol.toStringTag`, which an own data property or an inherited accessor can
 * override.
 *
 * `RegExp.prototype.source` is used instead of `flags`: the `source` getter
 * throws when the receiver lacks `[[OriginalSource]]`, while the `flags` getter
 * is generic and reads properties such as `global` off the receiver.
 *
 * `Blob` is checked without its `size` getter. Node.js implements that getter's
 * brand check as `object?.[kHandle]`, a property read on the receiver, so
 * applying the getter to a record runs the record's accessor before the check
 * throws.
 */
const dateGetTime = Date.prototype.getTime as (this: unknown) => number;
const regExpSource = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "source",
)!.get as (this: unknown) => string;
const numberValueOf = Number.prototype.valueOf as (this: unknown) => number;
const stringValueOf = String.prototype.valueOf as (this: unknown) => string;
const booleanValueOf = Boolean.prototype.valueOf as (this: unknown) => boolean;
const bigIntValueOf = BigInt.prototype.valueOf as (this: unknown) => bigint;
const symbolValueOf = Symbol.prototype.valueOf as (this: unknown) => symbol;

const arrayBufferByteLength = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
)?.get as ((this: unknown) => number) | undefined;

const sharedArrayBufferByteLength =
  typeof SharedArrayBuffer === "function"
    ? (Object.getOwnPropertyDescriptor(
        SharedArrayBuffer.prototype,
        "byteLength",
      )?.get as ((this: unknown) => number) | undefined)
    : undefined;

const blobPrototype = typeof Blob === "function" ? Blob.prototype : undefined;

/**
 * The symbol this runtime stores a Blob's internal state under, read once from a
 * throwaway instance. Node.js and jsdom keep a handle in an own, object-valued
 * symbol property; browsers keep Blob state in internal slots only and expose no
 * such symbol.
 */
const blobStateSymbol: symbol | undefined = (() => {
  if (blobPrototype === undefined) return undefined;
  const sample = new Blob([]);
  for (const symbol of Object.getOwnPropertySymbols(sample)) {
    const descriptor = Object.getOwnPropertyDescriptor(sample, symbol);
    if (
      descriptor !== undefined &&
      "value" in descriptor &&
      typeof descriptor.value === "object" &&
      descriptor.value !== null
    ) {
      return symbol;
    }
  }
  return undefined;
})();

/**
 * Whether `value` is a Blob, checked without invoking a getter on the receiver.
 *
 * `Blob.prototype.size` cannot be the probe: Node.js implements the brand check
 * inside that getter as `object?.[kHandle]`, a property read on the receiver, so
 * applying the getter to a record runs the record's accessor for that symbol
 * before the check throws. jsdom reads its own wrapper symbol the same way.
 * `instanceof` walks the prototype chain and `getOwnPropertyDescriptor` reads a
 * descriptor without invoking it, so neither runs value code.
 *
 * `instanceof` covers a Blob that kept its prototype. A Blob whose prototype was
 * replaced in Node.js or jsdom still owns its state symbol, which the descriptor
 * check finds; a browser Blob has no own symbol, so only the prototype check
 * applies there.
 */
function isBlobValue(value: object): boolean {
  if (blobPrototype === undefined) return false;
  if (value instanceof Blob) return true;
  if (blobStateSymbol === undefined) return false;
  const descriptor = Object.getOwnPropertyDescriptor(value, blobStateSymbol);
  return (
    descriptor !== undefined &&
    "value" in descriptor &&
    descriptor.value !== undefined
  );
}

const errorIsError = (
  Error as unknown as { isError?: (value: unknown) => boolean }
).isError;

/**
 * The own `stack` and `message` descriptors of a native error in this runtime,
 * read from a throwaway instance. They are the only uniform marker a native
 * error exposes when `Error.isError` is unavailable.
 */
const nativeErrorShape = (() => {
  const sample = new Error("");
  const stack = Object.getOwnPropertyDescriptor(sample, "stack");
  const message = Object.getOwnPropertyDescriptor(sample, "message");
  if (stack === undefined || message === undefined || !("value" in message)) {
    return undefined;
  }
  return {
    stackIsAccessor: !("value" in stack),
    stackEnumerable: stack.enumerable,
    messageEnumerable: message.enumerable,
  };
})();

/**
 * Whether `value` is a native error, using the `[[ErrorData]]` internal slot.
 *
 * `Error.isError` reads that slot directly and never touches a property. It is
 * available on Node.js >= 24 and current browsers, but not in every browser the
 * package can run in (Safari before 18.4). The fallback first accepts an error
 * that kept `Error.prototype` in its chain, then compares the own `stack` and
 * `message` descriptors with a native instance to catch an error whose prototype
 * was replaced. Both are descriptor reads, so no accessor runs.
 */
function isNativeError(value: object): boolean {
  if (errorIsError !== undefined) return errorIsError(value);
  if (Error.prototype.isPrototypeOf(value)) return true;
  if (nativeErrorShape === undefined) return false;
  const stack = Object.getOwnPropertyDescriptor(value, "stack");
  if (
    stack === undefined ||
    "value" in stack !== !nativeErrorShape.stackIsAccessor ||
    stack.enumerable !== nativeErrorShape.stackEnumerable
  ) {
    return false;
  }
  const message = Object.getOwnPropertyDescriptor(value, "message");
  if (message === undefined) return true;
  return (
    "value" in message &&
    message.enumerable === nativeErrorShape.messageEnumerable
  );
}

/** A built-in that must be rejected, with a label used in error messages. */
interface BuiltinBrand {
  readonly label: string;
  /** Whether `value` owns the built-in's internal slot. */
  readonly matches: (value: object) => boolean;
}

/** Turn a throwing brand probe into a boolean predicate. */
function throwingProbe(
  probe: (value: object) => unknown,
): (value: object) => boolean {
  // A probe reports a missing internal slot only by throwing, so this wrapper is
  // the portable fallback when `util.types` is unavailable.
  return (value) => {
    try {
      probe(value);
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * Pair an internal-slot predicate from `util.types` with the portable probe.
 *
 * On Node.js the predicate decides without throwing, so an ordinary record never
 * pays for an exception. Elsewhere the portable probe runs, and a brand that has
 * no exception-free probe is left undetected with `probe` omitted.
 */
function brandMatches(
  typesCheck: (types: NodeUtilTypes, value: object) => boolean,
  probe?: (value: object) => unknown,
): (value: object) => boolean {
  const types = nodeUtilTypes;
  if (types !== null) return (value) => typesCheck(types, value);
  if (probe === undefined) return () => false;
  return throwingProbe(probe);
}

/**
 * Built-ins with hidden state that own enumerable properties do not reveal.
 *
 * A value matched here is rejected, so a built-in whose prototype was replaced
 * is still caught even when an own `Symbol.toStringTag` data property overrides
 * `Object.prototype.toString`. On Node.js every check below is an internal-slot
 * predicate that returns a boolean, so validating a plain record runs no
 * exception-throwing probe.
 */
const BUILTIN_BRANDS: readonly BuiltinBrand[] = [
  {
    label: "a Map",
    matches: brandMatches(
      (types, value) => types.isMap(value),
      (value) =>
        Reflect.apply(
          Map.prototype.has as (this: unknown, key: unknown) => boolean,
          value,
          [value],
        ),
    ),
  },
  {
    label: "a Set",
    matches: brandMatches(
      (types, value) => types.isSet(value),
      (value) =>
        Reflect.apply(
          Set.prototype.has as (this: unknown, key: unknown) => boolean,
          value,
          [value],
        ),
    ),
  },
  {
    label: "a WeakMap",
    matches: brandMatches(
      (types, value) => types.isWeakMap(value),
      (value) =>
        Reflect.apply(
          WeakMap.prototype.has as (this: unknown, key: unknown) => boolean,
          value,
          [value],
        ),
    ),
  },
  {
    label: "a WeakSet",
    matches: brandMatches(
      (types, value) => types.isWeakSet(value),
      (value) =>
        Reflect.apply(
          WeakSet.prototype.has as (this: unknown, key: unknown) => boolean,
          value,
          [value],
        ),
    ),
  },
  ...(arrayBufferByteLength === undefined
    ? []
    : [
        {
          label: "an ArrayBuffer",
          matches: brandMatches(
            (types, value) => types.isArrayBuffer(value),
            (value: object) => Reflect.apply(arrayBufferByteLength, value, []),
          ),
        },
      ]),
  ...(sharedArrayBufferByteLength === undefined
    ? []
    : [
        {
          label: "a SharedArrayBuffer",
          matches: brandMatches(
            (types, value) => types.isSharedArrayBuffer(value),
            (value: object) =>
              Reflect.apply(sharedArrayBufferByteLength, value, []),
          ),
        },
      ]),
  ...(blobPrototype === undefined
    ? []
    : [
        {
          label: "a Blob",
          // `isBlobValue` reads a prototype or an own descriptor and never
          // throws, so it needs no runtime-specific predicate.
          matches: (value: object) => isBlobValue(value),
        },
      ]),
  {
    label: "a Date",
    matches: brandMatches(
      (types, value) => types.isDate(value),
      (value) => Reflect.apply(dateGetTime, value, []),
    ),
  },
  {
    label: "a RegExp",
    matches: brandMatches(
      (types, value) => types.isRegExp(value),
      (value) => Reflect.apply(regExpSource, value, []),
    ),
  },
  {
    label: "an Error",
    matches: (value) => isNativeError(value),
  },
  {
    label: "a boxed Number",
    matches: brandMatches(
      (types, value) => types.isNumberObject(value),
      (value) => Reflect.apply(numberValueOf, value, []),
    ),
  },
  {
    label: "a boxed String",
    matches: brandMatches(
      (types, value) => types.isStringObject(value),
      (value) => Reflect.apply(stringValueOf, value, []),
    ),
  },
  {
    label: "a boxed Boolean",
    matches: brandMatches(
      (types, value) => types.isBooleanObject(value),
      (value) => Reflect.apply(booleanValueOf, value, []),
    ),
  },
  {
    label: "a boxed BigInt",
    matches: brandMatches(
      (types, value) => types.isBigIntObject(value),
      (value) => Reflect.apply(bigIntValueOf, value, []),
    ),
  },
  {
    label: "a boxed Symbol",
    matches: brandMatches(
      (types, value) => types.isSymbolObject(value),
      (value) => Reflect.apply(symbolValueOf, value, []),
    ),
  },
  {
    // A Promise keeps its state in an internal slot that no portable probe can
    // read without running value code, so only `util.types` recognizes one whose
    // prototype was replaced.
    label: "a Promise",
    matches: brandMatches((types, value) => types.isPromise(value)),
  },
];

/**
 * A record is plain data when its prototype is `Object.prototype` or nothing and
 * it has no hidden built-in state. The brand probes only run for values that
 * still look plain, so a `Map` with a null prototype is rejected rather than
 * walked as an empty record while its entries stay hidden from the budget.
 */
function isPlainDataRecord(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  // `Object.prototype.toString` reads `Symbol.toStringTag`, so an own accessor
  // there would run caller code during the check. It is not copied data either,
  // so it is rejected like any other accessor.
  const ownTag = Object.getOwnPropertyDescriptor(value, Symbol.toStringTag);
  if (ownTag !== undefined && !("value" in ownTag)) return false;
  if (ArrayBuffer.isView(value)) return false;
  // A built-in that lost its prototype still owns its internal slot, so neither
  // the prototype nor the tag can rule one out. On Node.js each check below
  // returns a boolean instead of throwing, so the ordinary record path is
  // exception free.
  for (const { matches } of BUILTIN_BRANDS) {
    if (matches(value)) return false;
  }
  return true;
}

/** Name the kind of object that failed the plain-data check. */
function describeValueType(value: object): string {
  // Reading an own descriptor does not run an accessor, so this stays safe even
  // when the tag is a getter that throws.
  const ownTag = Object.getOwnPropertyDescriptor(value, Symbol.toStringTag);
  if (ownTag !== undefined && !("value" in ownTag)) {
    return "an accessor property";
  }
  // Brand checks read internal slots and descriptors, never accessors.
  // `Object.prototype.toString` is not used here because it reads
  // `Symbol.toStringTag` and could run a getter.
  for (const { label, matches } of BUILTIN_BRANDS) {
    if (matches(value)) return label;
  }
  if (ArrayBuffer.isView(value)) return "a typed array or DataView";
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    return "a class instance";
  }
  return "a built-in value";
}
