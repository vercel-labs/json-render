import type { JsonPatch, Spec, UIElement } from "./types";
import {
  addByPath,
  getByPath,
  parseJsonPointer,
  removeByPath,
  setByPath,
} from "./types";

/** A single patch operation in the SpecStream. */
export type SpecStreamLine = JsonPatch;

/**
 * Parse one line of a SpecStream into a patch operation. Returns null when the line is empty or is not a patch.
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
 * Apply a single RFC 6902 operation to an object in place.
 *
 * @throws {Error} If a "test" operation fails.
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

/** Apply a single RFC 6902 operation to a spec in place and return it. */
export function applySpecPatch(spec: Spec, patch: SpecStreamLine): Spec {
  applySpecStreamPatch(spec as unknown as Record<string, unknown>, patch);
  return spec;
}

/**
 * Convert a nested tree, where children are inline node objects, into the flat spec format.
 */
export function nestedToFlat(nested: Record<string, unknown>): Spec {
  const elements: Record<string, UIElement> = {};
  let counter = 0;

  function childKey(child: unknown): string | null {
    return child && typeof child === "object" && "type" in child
      ? walk(child as Record<string, unknown>)
      : null;
  }

  function childKeys(list: unknown): string[] {
    if (!Array.isArray(list)) return [];
    return list.map(childKey).filter((key): key is string => key !== null);
  }

  function walk(node: Record<string, unknown>): string {
    const key = `el-${counter++}`;
    const {
      type,
      props,
      children: rawChildren,
      slots: rawSlots,
      ...rest
    } = node;
    const children = childKeys(rawChildren);
    const slots: Record<string, string[]> = {};
    if (rawSlots && typeof rawSlots === "object") {
      for (const [slotName, slotChildren] of Object.entries(rawSlots)) {
        if (Array.isArray(slotChildren)) {
          slots[slotName] = childKeys(slotChildren);
        }
      }
    }
    const element: UIElement = {
      type: (type as string) ?? "unknown",
      props: (props as Record<string, unknown>) ?? {},
      children,
      ...(Object.keys(slots).length > 0 ? { slots } : {}),
    };
    for (const [k, v] of Object.entries(rest)) {
      if (k !== "state" && v !== undefined) {
        (element as unknown as Record<string, unknown>)[k] = v;
      }
    }
    elements[key] = element;
    return key;
  }

  const spec: Spec = { root: walk(nested), elements };
  const { state } = nested;
  if (state && typeof state === "object" && !Array.isArray(state)) {
    spec.state = state as Record<string, unknown>;
  }
  return spec;
}

/**
 * Compile a complete SpecStream string into an object, applying each patch line in order.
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

/** The order a component's props are offered in, required props first. */
export interface ComponentPropOrder {
  readonly ordered: string[];
  readonly required: ReadonlySet<string>;
  readonly nullable: ReadonlySet<string>;
}

/** The parts of a catalog that the streaming compiler reads. */
export interface StreamCatalogLike {
  readonly data?: unknown;
  readonly components?: Record<string, { props?: unknown; slots?: string[] }>;
}

const EMPTY_PROP_ORDER: ComponentPropOrder = {
  ordered: [],
  required: new Set<string>(),
  nullable: new Set<string>(),
};

type PropCoercion =
  | { kind: "enum"; values: ReadonlySet<string> }
  | { kind: "string" }
  | { kind: "number" }
  | { kind: "boolean" }
  | {
      kind: "object";
      nullable: ReadonlySet<string>;
      fields: ReadonlyMap<string, PropCoercion>;
    }
  | { kind: "array"; element: PropCoercion };

const propOrderCache = new WeakMap<object, ComponentPropOrder>();
const nullableMaterialize = new WeakMap<
  ComponentPropOrder,
  ReadonlySet<string>
>();
const propCoercions = new WeakMap<
  ComponentPropOrder,
  ReadonlyMap<string, PropCoercion>
>();

/**
 * Read the prop order of a props schema: required props first, then optional, nullable and defaulted ones, each in declaration order.
 */
export function getComponentPropOrder(
  propsSchema: unknown,
): ComponentPropOrder {
  if (!propsSchema || typeof propsSchema !== "object") {
    return EMPTY_PROP_ORDER;
  }
  const cached = propOrderCache.get(propsSchema);
  if (cached) return cached;
  const order = buildPropOrder(propsSchema as Record<string, unknown>);
  propOrderCache.set(propsSchema, order);
  return order;
}

function buildPropOrder(schema: Record<string, unknown>): ComponentPropOrder {
  if (Array.isArray(schema.props)) {
    const names = schema.props.filter(
      (name): name is string => typeof name === "string",
    );
    const declared = Array.isArray(schema.required)
      ? schema.required.filter(
          (name): name is string => typeof name === "string",
        )
      : names;
    const required = new Set(declared.filter((name) => names.includes(name)));
    return {
      ordered: [
        ...names.filter((name) => required.has(name)),
        ...names.filter((name) => !required.has(name)),
      ],
      required,
      nullable: new Set(),
    };
  }

  const def = zodDefinition(schema);
  if (!def) return EMPTY_PROP_ORDER;
  const shape =
    typeof def.shape === "function"
      ? (def.shape as () => unknown)()
      : def.shape;
  if (!shape || typeof shape !== "object") return EMPTY_PROP_ORDER;

  const required: string[] = [];
  const optional: string[] = [];
  const nullable = new Set<string>();
  const materialize = new Set<string>();
  const coercions = new Map<string, PropCoercion>();
  for (const [name, field] of Object.entries(
    shape as Record<string, unknown>,
  )) {
    const flags = fieldFlags(field);
    if (flags.nullable) nullable.add(name);
    if (flags.nullable && !flags.acceptsUndefined) materialize.add(name);
    if (flags.coercion) coercions.set(name, flags.coercion);
    if (flags.optional) optional.push(name);
    else required.push(name);
  }
  const order: ComponentPropOrder = {
    ordered: [...required, ...optional],
    required: new Set(required),
    nullable,
  };
  if (materialize.size > 0) nullableMaterialize.set(order, materialize);
  if (coercions.size > 0) propCoercions.set(order, coercions);
  return order;
}

function zodDefinition(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  const def =
    (node as { _zod?: { def?: unknown } })._zod?.def ??
    (node as { _def?: unknown })._def;
  return def && typeof def === "object"
    ? (def as Record<string, unknown>)
    : null;
}

function zodKind(def: Record<string, unknown>): string {
  const type = typeof def.type === "string" ? def.type : def.typeName;
  return typeof type === "string" ? type.replace(/^Zod/, "").toLowerCase() : "";
}

function inferPropCoercion(
  def: Record<string, unknown>,
  depth = 0,
): PropCoercion | null {
  if (depth >= 8) return null;
  const kind = zodKind(def);
  if (kind === "string") return { kind: "string" };
  if (kind === "number") return { kind: "number" };
  if (kind === "boolean") return { kind: "boolean" };
  if (kind === "enum") {
    const raw =
      def.entries && typeof def.entries === "object"
        ? Object.values(def.entries as Record<string, unknown>)
        : Array.isArray(def.values)
          ? def.values
          : [];
    const strings = raw.filter((v): v is string => typeof v === "string");
    if (strings.length > 0 && strings.length === raw.length) {
      return { kind: "enum", values: new Set(strings) };
    }
  }
  if (kind === "literal") {
    const raw = Array.isArray(def.values)
      ? def.values
      : def.value !== undefined
        ? [def.value]
        : [];
    const strings = raw.filter((v): v is string => typeof v === "string");
    if (strings.length > 0 && strings.length === raw.length) {
      return { kind: "enum", values: new Set(strings) };
    }
  }
  if (
    kind === "union" &&
    Array.isArray(def.options) &&
    def.options.length > 0
  ) {
    const values = new Set<string>();
    for (const option of def.options) {
      const optDef = zodDefinition(option);
      if (!optDef) return null;
      const sub = inferPropCoercion(optDef, depth + 1);
      if (!sub || sub.kind !== "enum") return null;
      for (const value of sub.values) values.add(value);
    }
    if (values.size > 0) return { kind: "enum", values };
  }
  if (kind === "object") {
    const shape =
      typeof def.shape === "function"
        ? (def.shape as () => unknown)()
        : def.shape;
    if (!shape || typeof shape !== "object") return null;
    const nullable = new Set<string>();
    const fields = new Map<string, PropCoercion>();
    for (const [name, field] of Object.entries(
      shape as Record<string, unknown>,
    )) {
      const flags = fieldFlags(field, depth + 1);
      if (flags.nullable && !flags.acceptsUndefined) nullable.add(name);
      if (flags.coercion) fields.set(name, flags.coercion);
    }
    if (nullable.size > 0 || fields.size > 0) {
      return { kind: "object", nullable, fields };
    }
  }
  if (kind === "array") {
    const itemSchema =
      def.element ?? (typeof def.type === "object" ? def.type : null);
    if (itemSchema) {
      const flags = fieldFlags(itemSchema, depth + 1);
      if (flags.coercion) return { kind: "array", element: flags.coercion };
    }
  }
  return null;
}

function isExpressionObject(value: Record<string, unknown>): boolean {
  for (const key of Object.keys(value)) {
    if (key.startsWith("$")) return true;
  }
  return false;
}

function coercePropValue(
  value: unknown,
  coercion: PropCoercion | undefined,
): unknown {
  if (!coercion || value === null || value === undefined) return value;
  if (coercion.kind === "array") {
    if (!Array.isArray(value)) return value;
    return value.map((item) => coercePropValue(item, coercion.element));
  }
  if (coercion.kind === "object") {
    if (!isPlainObject(value) || isExpressionObject(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (!FORBIDDEN_KEYS.has(key)) {
        out[key] = coercePropValue(item, coercion.fields.get(key));
      }
    }
    for (const key of coercion.nullable) {
      if (!Object.hasOwn(out, key) && !FORBIDDEN_KEYS.has(key)) {
        out[key] = null;
      }
    }
    return out;
  }
  if (typeof value === "object") return value;
  if (coercion.kind === "string") {
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    return value;
  }
  if (coercion.kind === "enum") {
    if (typeof value === "number" || typeof value === "boolean") {
      const asString = String(value);
      if (coercion.values.has(asString)) return asString;
    }
    return value;
  }
  if (coercion.kind === "number") {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed !== "" && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return value;
  }
  if (coercion.kind === "boolean") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return value;
}

function fieldFlags(
  field: unknown,
  depth = 0,
): {
  optional: boolean;
  nullable: boolean;
  acceptsUndefined: boolean;
  coercion: PropCoercion | null;
} {
  let optional = false;
  let nullable = false;
  let acceptsUndefined = false;
  let coercion: PropCoercion | null = null;
  let node: unknown = field;

  for (let step = 0; step < 8; step += 1) {
    const def = zodDefinition(node);
    if (!def) break;
    const kind = zodKind(def);
    const wrapped =
      kind === "optional" ||
      kind === "default" ||
      kind === "nullable" ||
      kind === "pipe";
    const optin = (node as { _zod?: { optin?: unknown } })._zod?.optin;
    if (kind === "optional" || kind === "default" || optin === "optional") {
      optional = true;
      acceptsUndefined = true;
    }
    if (kind === "nullable") {
      optional = true;
      nullable = true;
    }
    if (!wrapped) {
      coercion = inferPropCoercion(def, depth);
      break;
    }
    node = def.innerType ?? def.in ?? def.wrapped ?? def.schema;
  }

  return { optional, nullable, acceptsUndefined, coercion };
}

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

const NEED_MORE = Symbol("need-more");

const CH_TAB = 9;
const CH_LF = 10;
const CH_CR = 13;
const CH_SPACE = 32;
const CH_QUOTE_D = 34;
const CH_QUOTE_S = 39;
const CH_LPAREN = 40;
const CH_RPAREN = 41;
const CH_PLUS = 43;
const CH_COMMA = 44;
const CH_MINUS = 45;
const CH_COLON = 58;
const CH_SEMI = 59;
const CH_AT = 64;
const CH_BACKTICK = 96;
const CH_LBRACKET = 91;
const CH_BACKSLASH = 92;
const CH_RBRACKET = 93;
const CH_LBRACE = 123;
const CH_RBRACE = 125;
const CH_DOLLAR = 36;
const CH_EQUALS = 61;

const NAME_STICKY = /[A-Za-z_$][A-Za-z0-9_$./-]*/y;
const IDENT_STICKY = /[A-Za-z_$][A-Za-z0-9_$]*/y;
const BARE_STICKY = /[A-Za-z_][A-Za-z0-9_./$-]*/y;
const NUMBER_STICKY = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const DOLLAR_STICKY = /\$[^\s,()[\]{}]*/y;
const KEYWORD_STICKY = /[A-Za-z_$][A-Za-z0-9_$.-]*/y;
const ANCHOR_STICKY = /[A-Za-z0-9_$./~-]+/y;
const STATEMENT_TRIGGER = /[){}\n\r;`]/;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SUGAR_KEYS: Record<string, string> = {
  state: "$state",
  item: "$item",
  bind: "$bindState",
  bindState: "$bindState",
  bindItem: "$bindItem",
  t: "$template",
  template: "$template",
};

const OBJECT_KEY_ALIASES: Record<string, string> = {
  $bind: "$bindState",
  $t: "$template",
};

const ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
};

interface CallArgs {
  readonly positional: unknown[];
  readonly keywords: [string, unknown][];
}

interface ElementMeta {
  visible?: unknown;
  on?: unknown;
  watch?: unknown;
  repeat?: unknown;
}

interface IndentedOwner {
  owner: string;
  indent: number;
}

/**
 * An open container. A frame without `indent` is braced and closes on `}`; a
 * frame with `indent` closes when a later line is indented no deeper.
 */
type Frame =
  | { kind: "body"; owner: string; indent?: number }
  | { kind: "slot"; owner: string; slot: string; indent?: number };

interface ScanState {
  start: number;
  i: number;
  depth: number;
  quote: number;
  escaped: boolean;
}

type HoldKind = "args" | "top" | "line";

interface TopLevelScanState {
  start: number;
  i: number;
  depth: number;
  quote: number;
  escaped: boolean;
  stop: number;
  stopAlt: number;
}

const EMPTY_ARGS: CallArgs = { positional: [], keywords: [] };

const OMITTED_ARG = Symbol("omitted-arg");

const DISCARDED_OWNER = "";

const MULTIPLE_ROOTS_ERROR =
  "Multiple top-level roots are not allowed; wrap children in a single root component";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function escapeToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

function pointerOf(segments: ReadonlyArray<string | number>): string {
  return segments.map((segment) => `/${escapeToken(String(segment))}`).join("");
}

const MAX_CLONE_DEPTH = 64;
const MAX_CLONE_NODES = 100_000;

function cloneValue(
  value: unknown,
  seen = new Map<object, unknown>(),
  active = new Set<object>(),
  budget = { nodes: 0 },
  depth = 0,
): unknown {
  budget.nodes += 1;
  if (budget.nodes > MAX_CLONE_NODES) {
    throw new Error("Clone node budget exceeded");
  }
  if (value === null || typeof value !== "object") return value;
  if (active.has(value)) {
    throw new Error("Circular reference is not supported");
  }
  const cached = seen.get(value);
  if (cached !== undefined) return cached;
  if (depth >= MAX_CLONE_DEPTH) {
    throw new Error("Clone nesting depth exceeded");
  }
  active.add(value);
  try {
    if (Array.isArray(value)) {
      if (budget.nodes + value.length > MAX_CLONE_NODES) {
        throw new Error("Clone node budget exceeded");
      }
      const out: unknown[] = [];
      seen.set(value, out);
      for (let i = 0; i < value.length; i += 1) {
        out[i] = cloneValue(value[i], seen, active, budget, depth + 1);
      }
      return out;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (budget.nodes + entries.length > MAX_CLONE_NODES) {
      throw new Error("Clone node budget exceeded");
    }
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [key, item] of entries) {
      if (!FORBIDDEN_KEYS.has(key)) {
        out[key] = cloneValue(item, seen, active, budget, depth + 1);
      }
    }
    return out;
  } finally {
    active.delete(value);
  }
}

function clonePatch(patch: SpecStreamLine): SpecStreamLine {
  const copy: SpecStreamLine = { op: patch.op, path: patch.path };
  if (Object.hasOwn(patch, "value")) copy.value = cloneValue(patch.value);
  if (patch.from !== undefined) copy.from = patch.from;
  return copy;
}

function stickyMatch(
  regex: RegExp,
  text: string,
  position: number,
): RegExpExecArray | null {
  regex.lastIndex = position;
  const match = regex.exec(text);
  return match && match.index === position ? match : null;
}

class CallReader {
  constructor(
    readonly text: string,
    public pos: number,
    readonly final: boolean,
    readonly charge?: (count: number) => void,
  ) {}

  skipWhitespace(): void {
    this.pos = skipWhitespaceAt(this.text, this.pos);
  }

  skipHorizontal(): void {
    const text = this.text;
    let index = this.pos;
    while (index < text.length) {
      const code = text.charCodeAt(index);
      if (code !== CH_SPACE && code !== CH_TAB) break;
      index += 1;
    }
    this.pos = index;
  }

  needMore(message = "Unexpected end of input"): never {
    if (this.final) throw new Error(message);
    throw NEED_MORE;
  }
}

function skipWhitespaceAt(text: string, position: number): number {
  let index = position;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (
      code !== CH_SPACE &&
      code !== CH_TAB &&
      code !== CH_LF &&
      code !== CH_CR
    ) {
      break;
    }
    index += 1;
  }
  return index;
}

function decodeEscapes(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) {
      out += "\\";
      break;
    }
    i += 1;
    const simple = ESCAPES[next];
    if (simple !== undefined) {
      out += simple;
    } else if (next !== "u") {
      out += next;
    } else {
      const hex = body.slice(i + 1, i + 5);
      if (hex.length < 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += `\\u${hex}`;
        i += hex.length;
      } else {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      }
    }
  }
  return out;
}

function scanStringEnd(
  text: string,
  position: number,
  final: boolean,
  charge?: (count: number) => void,
): number {
  const quote = text[position]!;
  let index = position + 1;
  for (;;) {
    const close = text.indexOf(quote, index);
    if (close < 0) {
      charge?.(text.length - position);
      if (final) throw new Error("Unterminated string");
      throw NEED_MORE;
    }
    let escapes = 0;
    for (
      let i = close - 1;
      i > position && text.charCodeAt(i) === CH_BACKSLASH;
      i -= 1
    ) {
      escapes += 1;
    }
    if ((escapes & 1) === 1) {
      index = close + 1;
      continue;
    }
    charge?.(close - position + 1);
    return close;
  }
}

function stringBody(text: string, start: number, close: number): string {
  const body = text.slice(start + 1, close);
  return body.indexOf("\\") < 0 ? body : decodeEscapes(body);
}

function readStringValue(reader: CallReader): string {
  const close = scanStringEnd(
    reader.text,
    reader.pos,
    reader.final,
    reader.charge,
  );
  const value = stringBody(reader.text, reader.pos, close);
  reader.pos = close + 1;
  return value;
}

function readCallKey(reader: CallReader): string {
  const text = reader.text;
  reader.skipWhitespace();
  const start = reader.pos;
  if (start >= text.length) reader.needMore("Unterminated object");
  const code = text.charCodeAt(start);
  if (code === CH_QUOTE_D || code === CH_QUOTE_S)
    return readStringValue(reader);
  let index = start;
  while (index < text.length) {
    const ch = text.charCodeAt(index);
    if (
      ch <= 32 ||
      ch === CH_COLON ||
      ch === CH_LBRACE ||
      ch === CH_RBRACE ||
      ch === CH_LBRACKET ||
      ch === CH_RBRACKET ||
      ch === CH_COMMA
    ) {
      break;
    }
    index += 1;
  }
  if (index === start) throw new Error("Unexpected character in a key");
  if (index >= text.length && !reader.final) throw NEED_MORE;
  reader.pos = index;
  return text.slice(start, index);
}

function finalizeCallObject(
  out: Record<string, unknown>,
): Record<string, unknown> {
  const keys = Object.keys(out);
  if (keys.length === 1) {
    const alias = OBJECT_KEY_ALIASES[keys[0]!];
    if (alias) return { [alias]: out[keys[0]!] };
  }
  return out;
}

function readCallObject(reader: CallReader): Record<string, unknown> {
  const text = reader.text;
  reader.pos += 1;
  const out: Record<string, unknown> = {};
  for (;;) {
    reader.skipWhitespace();
    if (reader.pos >= text.length) reader.needMore("Unterminated object");
    if (text.charCodeAt(reader.pos) === CH_RBRACE) {
      reader.pos += 1;
      return finalizeCallObject(out);
    }
    const key = readCallKey(reader);
    reader.skipWhitespace();
    if (reader.pos >= text.length) reader.needMore("Unterminated object");
    if (text.charCodeAt(reader.pos) !== CH_COLON) {
      throw new Error("Expected ':' in an object");
    }
    reader.pos += 1;
    const value = readCallValue(reader);
    if (!FORBIDDEN_KEYS.has(key)) out[key] = value;
    reader.skipWhitespace();
    if (reader.pos >= text.length) reader.needMore("Unterminated object");
    const code = text.charCodeAt(reader.pos);
    if (code !== CH_COMMA && code !== CH_RBRACE) {
      throw new Error("Expected ',' or '}' in an object");
    }
    reader.pos += 1;
    if (code === CH_RBRACE) {
      return finalizeCallObject(out);
    }
  }
}

function readCallArray(reader: CallReader): unknown[] {
  const text = reader.text;
  reader.pos += 1;
  const out: unknown[] = [];
  for (;;) {
    reader.skipWhitespace();
    if (reader.pos >= text.length) reader.needMore("Unterminated array");
    if (text.charCodeAt(reader.pos) === CH_RBRACKET) {
      reader.pos += 1;
      return out;
    }
    out.push(readCallValue(reader));
    reader.skipWhitespace();
    if (reader.pos >= text.length) reader.needMore("Unterminated array");
    const code = text.charCodeAt(reader.pos);
    if (code !== CH_COMMA && code !== CH_RBRACKET) {
      throw new Error("Expected ',' or ']' in an array");
    }
    reader.pos += 1;
    if (code === CH_RBRACKET) return out;
  }
}

function readCallSugar(reader: CallReader): unknown {
  const text = reader.text;
  const start = reader.pos;
  const ident = stickyMatch(IDENT_STICKY, text, start + 1);
  if (!ident) {
    const bare = stickyMatch(DOLLAR_STICKY, text, start);
    if (!bare) {
      reader.pos = start + 1;
      return "$";
    }
    const next = start + bare[0].length;
    if (next >= text.length && !reader.final) throw NEED_MORE;
    reader.pos = next;
    return bare[0];
  }
  const name = ident[0]!;
  const after = start + 1 + name.length;
  if (after >= text.length && !reader.final) throw NEED_MORE;
  const sugarKey = SUGAR_KEYS[name];
  if (sugarKey && text.charCodeAt(after) === CH_COLON) {
    reader.pos = after + 1;
    reader.skipWhitespace();
    const argument = readCallValue(reader);
    return { [sugarKey]: argument };
  }
  if (text.charCodeAt(after) !== CH_LPAREN) {
    reader.pos = after;
    return name === "index" ? { $index: true } : `$${name}`;
  }
  if (name === "index") {
    const end = text.indexOf(")", after + 1);
    if (end < 0) reader.needMore("Unterminated expression");
    reader.pos = end + 1;
    return { $index: true };
  }
  reader.pos = after + 1;
  reader.skipWhitespace();
  let argument: unknown;
  if (reader.pos >= text.length) reader.needMore("Unterminated expression");
  if (text.charCodeAt(reader.pos) !== CH_RPAREN) {
    argument = readCallValue(reader);
    reader.skipWhitespace();
    if (reader.pos >= text.length) reader.needMore("Unterminated expression");
    if (text.charCodeAt(reader.pos) !== CH_RPAREN) {
      throw new Error("Expected ')' in an expression");
    }
  }
  reader.pos += 1;
  return { [SUGAR_KEYS[name] ?? `$${name}`]: argument };
}

function readCallValue(reader: CallReader): unknown {
  reader.skipWhitespace();
  const text = reader.text;
  const start = reader.pos;
  if (start >= text.length) reader.needMore("Unexpected end of a value");
  const code = text.charCodeAt(start);
  if (code === CH_QUOTE_D || code === CH_QUOTE_S)
    return readStringValue(reader);
  if (code === CH_LBRACKET) return readCallArray(reader);
  if (code === CH_LBRACE) return readCallObject(reader);
  if (code === CH_DOLLAR) return readCallSugar(reader);
  if (code === CH_MINUS || (code >= 48 && code <= 57)) {
    const match = stickyMatch(NUMBER_STICKY, text, start);
    if (!match) throw new Error("Invalid number");
    reader.pos = start + match[0].length;
    if (!reader.final) {
      if (reader.pos >= text.length) throw NEED_MORE;
      const tail = text.charCodeAt(reader.pos);
      if (
        tail === 46 ||
        tail === 101 ||
        tail === 69 ||
        tail === CH_PLUS ||
        tail === CH_MINUS
      ) {
        throw NEED_MORE;
      }
    }
    return Number(match[0]);
  }
  const match = stickyMatch(BARE_STICKY, text, start);
  if (!match) throw new Error("Unexpected character");
  reader.pos = start + match[0].length;
  if (reader.pos >= text.length && !reader.final) throw NEED_MORE;
  const word = match[0];
  if (word === "true") return true;
  if (word === "false") return false;
  if (word === "null") return null;
  return word;
}

function tryReadKeyword(reader: CallReader): string | null {
  const text = reader.text;
  const start = reader.pos;
  if (start >= text.length) return null;
  const code = text.charCodeAt(start);
  let key: string;
  let index: number;
  if (code === CH_QUOTE_D || code === CH_QUOTE_S) {
    const close = scanStringEnd(text, start, reader.final);
    key = stringBody(text, start, close);
    index = skipWhitespaceAt(text, close + 1);
  } else {
    const match = stickyMatch(KEYWORD_STICKY, text, start);
    if (!match) return null;
    key = match[0];
    index = skipWhitespaceAt(text, start + match[0].length);
  }
  if (index >= text.length) reader.needMore("Unterminated argument");
  if (text.charCodeAt(index) !== CH_COLON) return null;
  if (text.charCodeAt(index + 1) === CH_COLON) return null;
  if (key.startsWith("$") && SUGAR_KEYS[key.slice(1)]) return null;
  reader.pos = index + 1;
  return key;
}

/**
 * Read one argument value, marking a bare `undefined` as passed so the catalog
 * plan can decide whether to drop it. A quoted `"undefined"` stays a string.
 */
function readArgValue(reader: CallReader): unknown {
  reader.skipWhitespace();
  const match = stickyMatch(BARE_STICKY, reader.text, reader.pos);
  if (match && match[0] === "undefined") {
    const next = reader.pos + match[0].length;
    if (next >= reader.text.length && !reader.final) {
      reader.needMore("Unterminated argument list");
    }
    reader.pos = next;
    return OMITTED_ARG;
  }
  return readCallValue(reader);
}

function readCallArgs(reader: CallReader): CallArgs {
  const text = reader.text;
  reader.skipWhitespace();
  if (reader.pos >= text.length) reader.needMore("Unterminated argument list");
  if (text.charCodeAt(reader.pos) !== CH_LPAREN) {
    throw new Error("Expected '(' before arguments");
  }
  reader.pos += 1;
  const positional: unknown[] = [];
  const keywords: [string, unknown][] = [];
  for (;;) {
    reader.skipWhitespace();
    if (reader.pos >= text.length)
      reader.needMore("Unterminated argument list");
    if (text.charCodeAt(reader.pos) === CH_RPAREN) {
      reader.pos += 1;
      break;
    }
    const save = reader.pos;
    const key = tryReadKeyword(reader);
    if (key !== null) {
      keywords.push([key, readArgValue(reader)]);
    } else {
      reader.pos = save;
      positional.push(readArgValue(reader));
    }
    reader.skipWhitespace();
    if (reader.pos >= text.length)
      reader.needMore("Unterminated argument list");
    const code = text.charCodeAt(reader.pos);
    if (code === CH_COMMA) {
      reader.pos += 1;
      continue;
    }
    if (code === CH_RPAREN) {
      reader.pos += 1;
      break;
    }
    throw new Error("Expected ',' or ')' in an argument list");
  }
  return { positional, keywords };
}

function readName(reader: CallReader, token: RegExp, message: string): string {
  const text = reader.text;
  reader.skipWhitespace();
  const start = reader.pos;
  if (start >= text.length) reader.needMore(message);
  const code = text.charCodeAt(start);
  if (code === CH_QUOTE_D || code === CH_QUOTE_S)
    return readStringValue(reader);
  const match = stickyMatch(token, text, start);
  if (!match) throw new Error("Unexpected character");
  reader.pos = start + match[0].length;
  if (reader.pos >= text.length && !reader.final) throw NEED_MORE;
  return match[0];
}

function scanArgClose(
  text: string,
  base: number,
  start: number,
  final: boolean,
  state: ScanState | null,
  charge: (count: number) => void,
): { end: number; state: ScanState | null } {
  const resume = state !== null && state.i >= base && state.i >= start;
  let index = resume ? state.i - base : start - base;
  let depth = resume ? state.depth : 0;
  let quote = resume ? state.quote : 0;
  let escaped = resume ? state.escaped : false;
  const from = index;
  for (; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote !== 0) {
      if (code === CH_BACKSLASH) escaped = true;
      else if (code === quote) quote = 0;
      continue;
    }
    if (code === CH_QUOTE_D || code === CH_QUOTE_S) {
      quote = code;
      continue;
    }
    if (code === CH_LPAREN || code === CH_LBRACKET || code === CH_LBRACE) {
      depth += 1;
    } else if (
      code === CH_RPAREN ||
      code === CH_RBRACKET ||
      code === CH_RBRACE
    ) {
      depth -= 1;
      if (depth === 0) {
        charge(index + 1 - from);
        return { end: base + index, state: null };
      }
    }
  }
  charge(index - from);
  if (final) throw new Error("Unterminated argument list");
  return { end: -1, state: { start, i: base + index, depth, quote, escaped } };
}

function scanTopLevel(
  text: string,
  start: number,
  stop: number,
  stopAlt = -1,
): number {
  let depth = 0;
  let quote = 0;
  for (let i = start; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (quote !== 0) {
      if (code === CH_BACKSLASH) i += 1;
      else if (code === quote) quote = 0;
    } else if (code === CH_QUOTE_D || code === CH_QUOTE_S) {
      quote = code;
    } else if (depth === 0 && (code === stop || code === stopAlt)) {
      return i;
    } else if (
      code === CH_LPAREN ||
      code === CH_LBRACKET ||
      code === CH_LBRACE
    ) {
      depth += 1;
    } else if (
      code === CH_RPAREN ||
      code === CH_RBRACKET ||
      code === CH_RBRACE
    ) {
      depth -= 1;
    }
  }
  return -1;
}

function scanTopLevelResumable(
  text: string,
  base: number,
  start: number,
  stop: number,
  stopAlt: number,
  state: TopLevelScanState | null,
  charge: (count: number) => void,
): { end: number; state: TopLevelScanState | null } {
  const resume = state !== null && state.i >= base && state.i >= start;
  let i = resume ? state.i - base : start - base;
  let depth = resume ? state.depth : 0;
  let quote = resume ? state.quote : 0;
  let escaped = resume ? state.escaped : false;
  const from = i;
  for (; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote !== 0) {
      if (code === CH_BACKSLASH) escaped = true;
      else if (code === quote) quote = 0;
      continue;
    }
    if (code === CH_QUOTE_D || code === CH_QUOTE_S) {
      quote = code;
      continue;
    }
    if (depth === 0 && (code === stop || code === stopAlt)) {
      charge(i + 1 - from);
      return { end: base + i, state: null };
    }
    if (code === CH_LPAREN || code === CH_LBRACKET || code === CH_LBRACE) {
      depth += 1;
    } else if (
      code === CH_RPAREN ||
      code === CH_RBRACKET ||
      code === CH_RBRACE
    ) {
      depth -= 1;
    }
  }
  charge(i - from);
  return {
    end: -1,
    state: {
      start,
      i: base + i,
      depth,
      quote,
      escaped,
      stop,
      stopAlt,
    },
  };
}

function parseCallText(text: string): unknown {
  const reader = new CallReader(text, 0, true);
  const value = readCallValue(reader);
  reader.skipWhitespace();
  if (reader.pos < text.length) throw new Error("Trailing input in a value");
  return value;
}

function parseDollarStateLine(
  text: string,
): { batch: unknown } | { path: string; value: unknown } {
  const rest = text.slice(1).trim();
  if (rest.startsWith("=")) {
    return { batch: parseCallText(rest.slice(1).trim()) };
  }
  const equals = scanTopLevel(rest, 0, CH_EQUALS);
  if (equals < 0) throw new Error("Invalid state line");
  return {
    path: rest.slice(0, equals).trim(),
    value: parseCallText(rest.slice(equals + 1).trim()),
  };
}

function expandBindingMap(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, binding] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = expandBindingValue(binding);
  }
  return out;
}

function expandBindingValue(value: unknown): unknown {
  if (typeof value === "string") return { action: value };
  if (Array.isArray(value)) return value.map(expandBindingValue);
  return value;
}

function expandRepeat(value: unknown): unknown {
  if (typeof value === "string") return { statePath: value };
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    typeof value[1] === "string"
  ) {
    return { statePath: value[0], key: value[1] };
  }
  return value;
}

function mapCallArgs(
  type: string,
  args: CallArgs,
  plan: ComponentPropOrder | undefined,
): {
  props: Record<string, unknown>;
  meta: ElementMeta | null;
  errors: string[];
} {
  const ordered = plan ? plan.ordered : EMPTY_PROP_ORDER.ordered;
  const coercions = plan ? propCoercions.get(plan) : undefined;
  const props: Record<string, unknown> = {};
  const errors: string[] = [];
  for (let i = 0; i < args.positional.length; i += 1) {
    const key = i < ordered.length ? ordered[i]! : `_${i}`;
    if (FORBIDDEN_KEYS.has(key)) continue;
    const value = args.positional[i];
    if (value === OMITTED_ARG) {
      if (!plan) {
        errors.push(
          `${type}: bare undefined passed for positional argument ${i}`,
        );
      } else if (plan.required.has(key)) {
        errors.push(
          `${type}: bare undefined passed for required prop "${key}"`,
        );
      }
      continue;
    }
    props[key] = coercePropValue(value, coercions?.get(key));
  }
  let meta: ElementMeta | null = null;
  for (const [key, value] of args.keywords) {
    if (value === OMITTED_ARG) {
      if (plan?.required.has(key)) {
        errors.push(
          `${type}: bare undefined passed for required prop "${key}"`,
        );
      }
      continue;
    }
    if (key === "$visible") {
      meta = meta ?? {};
      meta.visible = value;
    } else if (key === "$on") {
      meta = meta ?? {};
      meta.on = expandBindingMap(value);
    } else if (key === "$watch") {
      meta = meta ?? {};
      meta.watch = expandBindingMap(value);
    } else if (key === "$repeat") {
      meta = meta ?? {};
      meta.repeat = expandRepeat(value);
    } else if (!FORBIDDEN_KEYS.has(key)) {
      props[key] = coercePropValue(value, coercions?.get(key));
    }
  }
  const materialize = plan ? nullableMaterialize.get(plan) : undefined;
  if (materialize) {
    for (const key of materialize) {
      if (!Object.hasOwn(props, key) && !FORBIDDEN_KEYS.has(key)) {
        props[key] = null;
      }
    }
  }
  return { props, meta, errors };
}

function createCatalogPlans(
  catalog: StreamCatalogLike | undefined,
): Map<string, ComponentPropOrder> {
  const declared = catalog?.components;
  const data = catalog?.data;
  const components = isPlainObject(declared)
    ? declared
    : isPlainObject(data) && isPlainObject(data.components)
      ? data.components
      : {};
  const plans = new Map<string, ComponentPropOrder>();
  for (const [type, def] of Object.entries(components)) {
    if (!isPlainObject(def) || def.props === undefined) continue;
    plans.set(type, getComponentPropOrder(def.props));
  }
  return plans;
}

const MAX_ELEMENT_ID_SEED = 1_000_000;
const MAX_ID_PROBES = 128;
const MAX_STATE_PATH_DEPTH = 32;
const MAX_STATE_PATH_BYTES = 1024;
const MAX_STREAM_DEPTH = 64;
const MAX_STREAM_PATCHES = 20_000;
const MAX_STREAM_STATEMENTS = 50_000;
const MAX_STREAM_PATH_BYTES = 2 * 1024 * 1024;
const MAX_STREAM_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_STREAM_ERRORS = 1_000;
const MAX_STREAM_SCANNED_CHARS = 8 * 1024 * 1024;

function initIdCounters(value: unknown): {
  counter: number;
  prefixIndex: number;
} {
  const elements = getByPath(value, "/elements");
  if (!isPlainObject(elements)) return { counter: 0, prefixIndex: 0 };
  let highest = 0;
  let highestPrefix = 0;
  for (const key of Object.keys(elements)) {
    const plain = /^e(\d+)$/.exec(key);
    if (plain) {
      const parsed = Number(plain[1]);
      if (
        Number.isSafeInteger(parsed) &&
        parsed > highest &&
        parsed <= MAX_ELEMENT_ID_SEED
      ) {
        highest = parsed;
      }
      continue;
    }
    const prefixed = /^e_(\d+)_/.exec(key);
    if (prefixed) {
      const parsed = Number(prefixed[1]);
      if (
        Number.isSafeInteger(parsed) &&
        parsed > highestPrefix &&
        parsed <= MAX_ELEMENT_ID_SEED
      ) {
        highestPrefix = parsed;
      }
    }
  }
  return { counter: highest, prefixIndex: highestPrefix };
}

function buildStateSubtree(
  segments: string[],
  from: number,
  leaf: unknown,
): unknown {
  let node: unknown = leaf;
  for (let i = segments.length - 1; i >= from; i -= 1) {
    const segment = segments[i]!;
    if (segment === "0" || segment === "-") {
      node = [node];
    } else if (/^\d+$/.test(segment)) {
      throw new Error("Sparse state array index is not allowed");
    } else {
      const obj: Record<string, unknown> = {};
      obj[segment] = node;
      node = obj;
    }
  }
  return node;
}

const compilerDiagnostics = new WeakMap<
  object,
  { errorCount(): number; isExhausted(): boolean }
>();

function createCompiledStream<T>(
  initial: Partial<T> = {},
  catalog?: StreamCatalogLike,
  snapshotOnChange = true,
): SpecStreamCompiler<T> {
  const plans = createCatalogPlans(catalog);
  let result = cloneValue(initial) as T;
  let applied: SpecStreamLine[] = [];
  let errors: string[] = [];
  let buffer = "";
  let position = 0;
  let frames: Frame[] = [];
  let pending: string | null = null;
  let scanState: ScanState | null = null;
  const initialIds = initIdCounters(result);
  let idPrefix = "e";
  let prefixIndex = initialIds.prefixIndex;
  let counter = initialIds.counter;
  let recordedPathBytes = 0;
  let statementCount = 0;
  let exhausted = false;
  let errorCount = 0;
  let scannedChars = 0;
  let topScanState: TopLevelScanState | null = null;
  let holdKind: HoldKind | null = null;
  let skippingToLineEnd = false;
  let callRootEmitted = false;
  let lineStart = true;
  let lineIndent = 0;
  let stmtOnNewLine = false;
  let stmtIndent = 0;
  let lastIndented: IndentedOwner | null = null;

  function resetLineState(): void {
    lineStart = true;
    lineIndent = 0;
    stmtOnNewLine = false;
    stmtIndent = 0;
    lastIndented = null;
  }

  function exhaust(message: string): never {
    exhausted = true;
    buffer = "";
    position = 0;
    scanState = null;
    topScanState = null;
    holdKind = null;
    skippingToLineEnd = false;
    resetLineState();
    throw new Error(message);
  }

  function recordError(message: string): void {
    errorCount += 1;
    if (errors.length < MAX_STREAM_ERRORS) errors.push(message);
  }

  function chargeScan(count: number): void {
    if (count <= 0) return;
    scannedChars += count;
    if (scannedChars > MAX_STREAM_SCANNED_CHARS) {
      exhaust("Stream scan budget exceeded");
    }
  }

  function record(patch: SpecStreamLine): void {
    if (applied.length >= MAX_STREAM_PATCHES) {
      exhaust("Stream patch limit exceeded");
    }
    const nextPathBytes = recordedPathBytes + patch.path.length;
    if (nextPathBytes > MAX_STREAM_PATH_BYTES) {
      exhaust("Stream path budget exceeded");
    }
    const cloned = clonePatch(patch);
    applySpecStreamPatch(result as unknown as Record<string, unknown>, patch);
    recordedPathBytes = nextPathBytes;
    applied.push(cloned);
  }

  function hasElement(id: string): boolean {
    const elements = getByPath(result, "/elements");
    return isPlainObject(elements) && Object.hasOwn(elements, id);
  }

  function nextId(): string {
    for (let step = 0; step < MAX_ID_PROBES; step += 1) {
      if (counter >= Number.MAX_SAFE_INTEGER - 1) {
        prefixIndex += 1;
        idPrefix = `e_${prefixIndex}_`;
        counter = 0;
      }
      counter += 1;
      const id = `${idPrefix}${counter}`;
      if (!hasElement(id)) return id;
    }
    for (let step = 0; step < MAX_ID_PROBES; step += 1) {
      prefixIndex += 1;
      idPrefix = `e_${prefixIndex}_`;
      counter = 1;
      const id = `${idPrefix}1`;
      if (!hasElement(id)) return id;
    }
    exhaust("Element ID allocation limit exceeded");
  }

  function pushFrame(frame: Frame): void {
    if (frames.length >= MAX_STREAM_DEPTH) {
      throw new Error("Stream nesting depth exceeded");
    }
    frames.push(frame);
  }

  function addElement(
    type: string,
    props: Record<string, unknown>,
    meta: ElementMeta | null,
  ): string {
    if (applied.length >= MAX_STREAM_PATCHES) {
      exhaust("Stream patch limit exceeded");
    }
    const id = nextId();
    const base = `/elements/${escapeToken(id)}`;
    const element: Record<string, unknown> = { type, props, children: [] };
    if (meta) {
      if (meta.visible !== undefined) element.visible = meta.visible;
      if (meta.on !== undefined) element.on = meta.on;
      if (meta.watch !== undefined) element.watch = meta.watch;
      if (meta.repeat !== undefined) element.repeat = meta.repeat;
    }
    record({ op: "add", path: base, value: element });
    return id;
  }

  function appendChild(parentId: string, childId: string): void {
    if (!hasElement(parentId)) throw new Error(`Unknown parent ${parentId}`);
    const base = `/elements/${escapeToken(parentId)}/children`;
    const children = getByPath(result, base);
    if (Array.isArray(children)) {
      record({ op: "add", path: `${base}/-`, value: childId });
    } else {
      record({ op: "add", path: base, value: [childId] });
    }
  }

  function appendSlot(parentId: string, slot: string, childId: string): void {
    if (!hasElement(parentId)) throw new Error(`Unknown parent ${parentId}`);
    const base = `/elements/${escapeToken(parentId)}`;
    if (!isPlainObject(getByPath(result, `${base}/slots`))) {
      record({ op: "add", path: `${base}/slots`, value: {} });
    }
    const path = `${base}/slots/${escapeToken(slot)}`;
    if (Array.isArray(getByPath(result, path))) {
      record({ op: "add", path: `${path}/-`, value: childId });
    } else {
      record({ op: "add", path, value: [childId] });
    }
  }

  function replaceState(value: unknown): void {
    record({ op: "add", path: "/state", value });
  }

  function setStatePath(path: string, value: unknown): void {
    if (path.length > MAX_STATE_PATH_BYTES) {
      throw new Error("State path exceeds maximum byte length");
    }
    const segments = parseJsonPointer(path);
    if (segments.length === 0) {
      replaceState(value);
      return;
    }
    if (segments.length > MAX_STATE_PATH_DEPTH) {
      throw new Error("State path exceeds maximum depth");
    }
    if (segments.some((segment) => FORBIDDEN_KEYS.has(segment))) {
      throw new Error("Invalid state path");
    }
    if (!isPlainObject(getByPath(result, "/state"))) {
      record({ op: "add", path: "/state", value: {} });
    }
    let container = getByPath(result, "/state") as
      | Record<string, unknown>
      | unknown[];
    const pointer: string[] = ["state"];

    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i]!;
      const array = Array.isArray(container) ? container : null;
      const object = array ? null : (container as Record<string, unknown>);
      let index = -1;
      if (array !== null) {
        if (segment === "-") {
          index = array.length;
        } else if (/^\d+$/.test(segment)) {
          index = Number(segment);
          if (!Number.isSafeInteger(index) || index > array.length) {
            throw new Error("Sparse state array index is not allowed");
          }
        } else {
          throw new Error("Invalid state array index");
        }
      }
      const present = array
        ? index < array.length
        : Object.hasOwn(object!, segment);
      const at = array ? String(present ? index : array.length) : segment;

      if (i === segments.length - 1) {
        record({
          op: present ? "replace" : "add",
          path: pointerOf([...pointer, at]),
          value,
        });
        return;
      }

      const child: unknown = array ? array[index] : object![segment];
      if (!isPlainObject(child) && !Array.isArray(child)) {
        const subtree = buildStateSubtree(segments, i + 1, value);
        record({
          op: present ? "replace" : "add",
          path: pointerOf([...pointer, at]),
          value: subtree,
        });
        return;
      }
      container = child as Record<string, unknown> | unknown[];
      pointer.push(at);
    }
  }

  function applyJsonStatement(text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("Invalid JSON statement");
    }
    if (
      !isPlainObject(parsed) ||
      typeof parsed.op !== "string" ||
      typeof parsed.path !== "string"
    ) {
      throw new Error("Unrecognized JSON statement");
    }
    const patch: SpecStreamLine = {
      op: parsed.op as SpecStreamLine["op"],
      path: parsed.path,
    };
    if (Object.hasOwn(parsed, "value")) patch.value = parsed.value;
    if (Object.hasOwn(parsed, "from")) patch.from = parsed.from as string;
    record(patch);
  }

  function emitNode(name: string, args: CallArgs): string {
    const frame = frames[frames.length - 1];
    if (frame?.owner === DISCARDED_OWNER) return DISCARDED_OWNER;
    if (!frame && callRootEmitted) {
      recordError(MULTIPLE_ROOTS_ERROR);
      return DISCARDED_OWNER;
    }
    const mapped = mapCallArgs(name, args, plans.get(name));
    for (const message of mapped.errors) recordError(message);
    const id = addElement(name, mapped.props, mapped.meta);
    if (!frame) {
      callRootEmitted = true;
      record({ op: "add", path: "/root", value: id });
    } else if (frame.kind === "slot") {
      appendSlot(frame.owner, frame.slot, id);
    } else {
      appendChild(frame.owner, id);
    }
    return id;
  }

  /**
   * Advance `position` past separators, recording whether the next statement
   * starts a new line and which column it starts at.
   */
  function consumeSeparators(): void {
    stmtOnNewLine = lineStart;
    stmtIndent = lineIndent;
    while (position < buffer.length) {
      const code = buffer.charCodeAt(position);
      if (code === CH_SPACE || code === CH_TAB) {
        if (lineStart) lineIndent += code === CH_TAB ? 2 : 1;
      } else if (code === CH_LF || code === CH_CR) {
        lineStart = true;
        lineIndent = 0;
        stmtOnNewLine = true;
        stmtIndent = 0;
      } else if (code !== CH_SEMI && code !== CH_COMMA) {
        break;
      }
      position += 1;
    }
    if (position < buffer.length) {
      lineStart = false;
      stmtIndent = lineIndent;
    }
  }

  function indentedScope(): boolean {
    const frame = frames[frames.length - 1];
    return frame === undefined || frame.indent !== undefined;
  }

  function popIndentedFrames(): void {
    while (
      frames.length > 0 &&
      frames[frames.length - 1]!.indent !== undefined
    ) {
      frames.pop();
    }
  }

  /**
   * Open the indented body under the previous statement, or close the bodies
   * that this line is no longer nested in.
   */
  function openIndentedParent(indent: number): void {
    if (lastIndented !== null && indent > lastIndented.indent) {
      pushFrame({
        kind: "body",
        owner: lastIndented.owner,
        indent: lastIndented.indent,
      });
    } else {
      while (
        frames.length > 0 &&
        frames[frames.length - 1]!.indent !== undefined &&
        indent <= frames[frames.length - 1]!.indent!
      ) {
        frames.pop();
      }
    }
    lastIndented = null;
  }

  /**
   * Frame a statement that starts its own line. `$`, `{`, and `}` end the tree;
   * component lines nest by column, while comments and `@` statements frame
   * themselves.
   */
  function frameStatement(code: number, states: boolean): void {
    if (!stmtOnNewLine || !indentedScope()) return;
    if (code === CH_AT || code === CH_BACKTICK || code === 47) return;
    if (code === CH_RBRACE || code === CH_LBRACE || states) {
      popIndentedFrames();
      lastIndented = null;
      return;
    }
    openIndentedParent(stmtIndent);
  }

  function recover(start: number): number {
    for (let i = start; i < buffer.length; i += 1) {
      const code = buffer.charCodeAt(i);
      if (code === CH_LF || code === CH_SEMI) {
        chargeScan(i + 1 - start);
        if (code === CH_LF) {
          lineStart = true;
          lineIndent = 0;
        }
        return i + 1;
      }
    }
    chargeScan(buffer.length - start);
    return -1;
  }

  function recoverGuarded(start: number): number {
    try {
      return recover(start);
    } catch (error) {
      recordError(error instanceof Error ? error.message : String(error));
      return -1;
    }
  }

  function parseNode(final: boolean, start = position, indent = -1): number {
    const reader = new CallReader(buffer, start, final, chargeScan);
    const name = readName(reader, NAME_STICKY, "Expected a component name");
    let index = reader.pos;
    while (index < buffer.length) {
      const code = buffer.charCodeAt(index);
      if (code !== CH_SPACE && code !== CH_TAB) break;
      index += 1;
    }
    let args: CallArgs = EMPTY_ARGS;
    let end = index;
    if (index < buffer.length) {
      const code = buffer.charCodeAt(index);
      if (code === CH_LPAREN) {
        const scan = scanArgClose(
          buffer,
          0,
          index,
          final,
          scanState,
          chargeScan,
        );
        if (scan.end < 0) {
          scanState = scan.state;
          throw NEED_MORE;
        }
        scanState = null;
        const argsReader = new CallReader(buffer, index, true);
        args = readCallArgs(argsReader);
        end = argsReader.pos;
      } else if (
        code !== CH_LBRACE &&
        code !== CH_LF &&
        code !== CH_CR &&
        code !== CH_SEMI &&
        code !== CH_COMMA &&
        code !== CH_RBRACE &&
        code !== CH_AT &&
        code !== CH_DOLLAR &&
        !final
      ) {
        throw new Error("Unexpected character after a component name");
      }
    } else if (!final) {
      throw NEED_MORE;
    }
    pending = emitNode(name, args);
    if (indent >= 0) lastIndented = { owner: pending, indent };
    return end;
  }

  /**
   * Read a `@slot` body opener or an `@anchor +` edit. Slots opened without a
   * brace take the lines indented under them when not inside a braced frame.
   */
  function parseAt(final: boolean): number {
    const reader = new CallReader(buffer, position + 1, final, chargeScan);
    const name = readName(reader, ANCHOR_STICKY, "Expected a name");
    reader.skipHorizontal();
    let slot: string | null = null;
    if (
      reader.pos < buffer.length &&
      buffer.charCodeAt(reader.pos) === CH_COLON
    ) {
      reader.pos += 1;
      slot = readName(reader, ANCHOR_STICKY, "Expected a name");
      reader.skipHorizontal();
    }
    const atEnd = reader.pos >= buffer.length;
    const code = atEnd ? -1 : buffer.charCodeAt(reader.pos);
    if (code === CH_PLUS) {
      reader.pos += 1;
      reader.skipWhitespace();
      if (reader.pos >= buffer.length) {
        reader.needMore("Anchored edit needs a body");
      }
      if (!hasElement(name)) throw new Error(`Unknown anchor ${name}`);
      if (stmtOnNewLine) lastIndented = null;
      pushFrame(
        slot
          ? { kind: "slot", owner: name, slot }
          : { kind: "body", owner: name },
      );
      if (buffer.charCodeAt(reader.pos) === CH_LBRACE) return reader.pos + 1;
      try {
        return parseNode(final, reader.pos);
      } finally {
        frames.pop();
      }
    }
    if (atEnd && !final) reader.needMore("Incomplete anchored edit");
    if (stmtOnNewLine && indentedScope()) openIndentedParent(stmtIndent);
    const frame = frames[frames.length - 1];
    if (!frame) throw new Error("Slot outside a container");
    if (code === CH_LBRACE) {
      pushFrame({ kind: "slot", owner: frame.owner, slot: name });
      return reader.pos + 1;
    }
    if (
      (atEnd || code === CH_LF || code === CH_CR) &&
      frame.indent !== undefined
    ) {
      pushFrame({
        kind: "slot",
        owner: frame.owner,
        slot: name,
        indent: stmtIndent,
      });
      return reader.pos;
    }
    if (!final) throw NEED_MORE;
    throw new Error("Slot needs a body");
  }

  function parseDollar(final: boolean): number {
    const scan = scanTopLevelResumable(
      buffer,
      0,
      position + 1,
      CH_LF,
      CH_SEMI,
      topScanState,
      chargeScan,
    );
    const end = scan.end;
    if (end < 0 && !final) {
      topScanState = scan.state;
      throw NEED_MORE;
    }
    topScanState = null;
    const statement = parseDollarStateLine(
      (end < 0 ? buffer.slice(position) : buffer.slice(position, end)).trim(),
    );
    if ("batch" in statement) replaceState(statement.batch);
    else setStatePath(statement.path, statement.value);
    if (end >= 0 && buffer.charCodeAt(end) === CH_LF) {
      lineStart = true;
      lineIndent = 0;
    }
    return end < 0 ? buffer.length : end + 1;
  }

  function parseJsonStatement(final: boolean): number {
    const scan = scanTopLevelResumable(
      buffer,
      0,
      position + 1,
      CH_RBRACE,
      -1,
      topScanState,
      chargeScan,
    );
    const close = scan.end;
    if (close < 0) {
      if (!final) {
        topScanState = scan.state;
        throw NEED_MORE;
      }
      topScanState = null;
      throw new Error("Unterminated JSON statement");
    }
    topScanState = null;
    applyJsonStatement(buffer.slice(position, close + 1));
    return close + 1;
  }

  function pump(final: boolean): void {
    if (exhausted) return;
    let nextHold: HoldKind | null = null;
    for (;;) {
      if (exhausted) break;
      if (skippingToLineEnd) {
        const next = recoverGuarded(position);
        if (next < 0) {
          position = buffer.length;
          break;
        }
        position = next;
        skippingToLineEnd = false;
        lastIndented = null;
        continue;
      }
      const start = position;
      let recovery = position;
      let awaitingLine = false;
      const savedFrames = frames.slice();
      const savedLastIndented = lastIndented;
      const savedLineStart = lineStart;
      const savedLineIndent = lineIndent;
      try {
        let index = position;
        while (index < buffer.length) {
          const code = buffer.charCodeAt(index);
          if (code !== CH_SPACE && code !== CH_TAB) break;
          index += 1;
        }
        if (index >= buffer.length) break;
        if (pending !== null) {
          if (buffer.charCodeAt(index) === CH_LBRACE) {
            pushFrame({ kind: "body", owner: pending });
            pending = null;
            lastIndented = null;
            position = index + 1;
            continue;
          }
          pending = null;
        }
        consumeSeparators();
        recovery = position;
        if (position >= buffer.length) break;
        statementCount += 1;
        if (statementCount > MAX_STREAM_STATEMENTS) {
          exhaust("Stream statement limit exceeded");
        }
        const code = buffer.charCodeAt(position);
        const stateLine =
          code === CH_DOLLAR &&
          (position + 1 >= buffer.length ||
            /[\s=]/.test(buffer[position + 1]!));
        frameStatement(code, stateLine);
        if (code === CH_RBRACE) {
          position += 1;
          if (!frames.length) throw new Error("Unbalanced '}'");
          frames.pop();
          lastIndented = null;
          continue;
        }
        if (stateLine) {
          position = parseDollar(final);
          continue;
        }
        if (code === CH_LBRACE) {
          position = parseJsonStatement(final);
          continue;
        }
        if (code === CH_AT) {
          position = parseAt(final);
          continue;
        }
        if (code === CH_BACKTICK) {
          awaitingLine = true;
          const end = buffer.indexOf("\n", position);
          if (end < 0) {
            if (!final) throw NEED_MORE;
            position = buffer.length;
          } else {
            position = end + 1;
            lineStart = true;
            lineIndent = 0;
          }
          continue;
        }
        if (code === 47) {
          if (position + 1 >= buffer.length && !final) throw NEED_MORE;
          if (buffer.charCodeAt(position + 1) === 47) {
            awaitingLine = true;
            const end = buffer.indexOf("\n", position);
            if (end < 0) {
              if (!final) throw NEED_MORE;
              position = buffer.length;
            } else {
              position = end + 1;
              lineStart = true;
              lineIndent = 0;
            }
            continue;
          }
        }
        position = parseNode(
          final,
          position,
          stmtOnNewLine && indentedScope() ? stmtIndent : -1,
        );
      } catch (error) {
        frames = savedFrames;
        lastIndented = savedLastIndented;
        lineStart = savedLineStart;
        lineIndent = savedLineIndent;
        if (error === NEED_MORE) {
          nextHold =
            scanState !== null
              ? "args"
              : topScanState !== null
                ? "top"
                : awaitingLine
                  ? "line"
                  : null;
          position = start;
          break;
        }
        recordError(error instanceof Error ? error.message : String(error));
        scanState = null;
        topScanState = null;
        if (exhausted) break;
        const next = recoverGuarded(recovery);
        if (next < 0) {
          if (!exhausted) skippingToLineEnd = !final;
          position = buffer.length;
          break;
        }
        position = next;
        lastIndented = null;
      }
    }

    if (position >= buffer.length) {
      buffer = "";
      position = 0;
      scanState = null;
      topScanState = null;
    } else if (position > 0) {
      if (scanState !== null) {
        scanState.start -= position;
        scanState.i -= position;
      }
      if (topScanState !== null) {
        topScanState.start -= position;
        topScanState.i -= position;
      }
      buffer = buffer.slice(position);
      position = 0;
    }
    holdKind = nextHold;
  }

  function holdReady(chunk: string): boolean {
    if (holdKind === "args" && scanState !== null) {
      const scan = scanArgClose(
        chunk,
        scanState.i,
        scanState.start,
        false,
        scanState,
        chargeScan,
      );
      if (scan.end >= 0) return true;
      scanState = scan.state;
      return false;
    }
    if (holdKind === "top" && topScanState !== null) {
      const scan = scanTopLevelResumable(
        chunk,
        topScanState.i,
        topScanState.start,
        topScanState.stop,
        topScanState.stopAlt,
        topScanState,
        chargeScan,
      );
      if (scan.end >= 0) return true;
      topScanState = scan.state;
      return false;
    }
    if (holdKind === "line") return chunk.indexOf("\n") >= 0;
    return true;
  }

  function collect(before: number): {
    result: T;
    newPatches: SpecStreamLine[];
  } {
    if (applied.length === before) {
      return { result, newPatches: [] };
    }
    if (snapshotOnChange) result = { ...result } as T;
    return { result, newPatches: applied.slice(before) };
  }

  const compiler: SpecStreamCompiler<T> = {
    push(chunk: string) {
      const before = applied.length;
      if (exhausted) return collect(before);
      if (buffer.length + chunk.length > MAX_STREAM_BUFFER_BYTES) {
        exhausted = true;
        recordError("Stream buffer limit exceeded");
        buffer = "";
        position = 0;
        scanState = null;
        topScanState = null;
        holdKind = null;
        skippingToLineEnd = false;
        resetLineState();
        return collect(before);
      }
      buffer += chunk;
      if (holdKind === null) {
        if (STATEMENT_TRIGGER.test(chunk)) pump(false);
        return collect(before);
      }
      let ready: boolean;
      try {
        ready = holdReady(chunk);
      } catch (error) {
        recordError(error instanceof Error ? error.message : String(error));
        return collect(before);
      }
      if (ready) pump(false);
      return collect(before);
    },

    flush() {
      const before = applied.length;
      if (!exhausted) {
        pump(true);
        if (frames.length > 0) {
          frames = [];
          pending = null;
          lastIndented = null;
        }
      }
      return collect(before);
    },

    getResult() {
      if (!exhausted) pump(true);
      return result;
    },

    getPatches() {
      return [...applied];
    },

    getErrors() {
      return [...errors];
    },

    reset(newInitial: Partial<T> = {}) {
      result = cloneValue(newInitial) as T;
      applied = [];
      errors = [];
      buffer = "";
      position = 0;
      frames = [];
      pending = null;
      scanState = null;
      topScanState = null;
      holdKind = null;
      skippingToLineEnd = false;
      resetLineState();
      errorCount = 0;
      scannedChars = 0;
      const ids = initIdCounters(result);
      idPrefix = "e";
      prefixIndex = ids.prefixIndex;
      counter = ids.counter;
      recordedPathBytes = 0;
      statementCount = 0;
      exhausted = false;
      callRootEmitted = false;
    },
  };

  compilerDiagnostics.set(compiler, {
    errorCount: () => errorCount,
    isExhausted: () => exhausted,
  });
  return compiler;
}

/**
 * A streaming compiler that turns SpecStream text into the object it builds.
 */
export interface SpecStreamCompiler<T> {
  /** Push a chunk of text and return the current result with the patches it applied. */
  push(chunk: string): { result: T; newPatches: SpecStreamLine[] };
  /** Finish the buffered text and return any patches it produced. */
  flush(): { result: T; newPatches: SpecStreamLine[] };
  /** Return the current result, finishing any buffered text first. */
  getResult(): T;
  /** Return every patch applied so far. */
  getPatches(): SpecStreamLine[];
  /** Return the messages of statements that could not be parsed. */
  getErrors(): string[];
  /** Reset the compiler to the given initial state. */
  reset(initial?: Partial<T>): void;
}

/**
 * Create a streaming compiler that accepts RFC 6902 patch lines and call-tree statements.
 */
export function createSpecStreamCompiler<T = Record<string, unknown>>(
  initial: Partial<T> = {},
  catalog?: StreamCatalogLike,
): SpecStreamCompiler<T> {
  return createCompiledStream<T>(initial, catalog);
}

const SPEC_FENCE_OPEN = "```spec";
const SPEC_FENCE_CLOSE = "```";

interface StreamScannerHandlers {
  onText: (text: string) => void;
  onPatch: (patch: SpecStreamLine) => void;
  onInvalidLine?: (line: string) => void;
}

interface StreamScanner {
  write(text: string): void;
  finish(): void;
  reset(): void;
}

type ClassifiedEvent =
  | { type: "text"; text: string }
  | { type: "patch"; patch: SpecStreamLine };

function createStreamScanner(
  handlers: StreamScannerHandlers,
  catalog?: StreamCatalogLike,
): StreamScanner {
  let inSpecFence = false;
  let line = "";
  let lineKind: "undecided" | "candidate" | "prose" = "undecided";
  let pending = "";
  let fence: SpecStreamCompiler<Spec> | null = null;
  let lastFenceLine: string | null = null;

  function emitPending(): void {
    if (!pending) return;
    const text = pending;
    pending = "";
    handlers.onText(text);
  }

  function ensureFence(): SpecStreamCompiler<Spec> {
    fence = fence ?? createCompiledStream<Spec>({}, catalog, false);
    return fence;
  }

  function emitPatches(patches: SpecStreamLine[]): void {
    if (!patches.length) return;
    emitPending();
    for (const patch of patches) handlers.onPatch(patch);
  }

  function flushFence(): void {
    const compiler = fence;
    const raw = lastFenceLine;
    fence = null;
    lastFenceLine = null;
    if (!compiler) return;
    const diag = compilerDiagnostics.get(compiler);
    if (diag?.isExhausted()) return;
    const before = handlers.onInvalidLine
      ? diag
        ? diag.errorCount()
        : compiler.getErrors().length
      : 0;
    emitPatches(compiler.flush().newPatches);
    if (
      handlers.onInvalidLine &&
      raw !== null &&
      (diag ? diag.errorCount() : compiler.getErrors().length) > before
    ) {
      handlers.onInvalidLine(raw);
    }
  }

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
      flushFence();
      return;
    }
    if (trimmed) {
      if (inSpecFence) {
        const compiler = ensureFence();
        const diag = compilerDiagnostics.get(compiler);
        if (diag?.isExhausted()) return;
        const before = handlers.onInvalidLine
          ? diag
            ? diag.errorCount()
            : compiler.getErrors().length
          : 0;
        const patches = compiler.push(`${raw}\n`).newPatches;
        lastFenceLine = patches.length ? null : raw;
        emitPatches(patches);
        if (
          handlers.onInvalidLine &&
          (diag ? diag.errorCount() : compiler.getErrors().length) > before
        ) {
          handlers.onInvalidLine(raw);
        }
        return;
      }
      const patch = parseSpecStreamLine(trimmed);
      if (patch) {
        emitPatches([patch]);
        return;
      }
    }
    if (inSpecFence) return;
    pending += raw + lineBreak;
  }

  function finish(): void {
    if (lineKind !== "prose") classifyLine(false);
    lineKind = "undecided";
    flushFence();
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

/** Callbacks for the mixed stream parser. */
export interface MixedStreamCallbacks {
  /** Called when a patch line is parsed. */
  onPatch: (patch: SpecStreamLine) => void;
  /** Called for prose, including its line breaks. */
  onText: (text: string) => void;
}

/**
 * A stateful parser for mixed streams that interleave prose with patch lines.
 */
export interface MixedStreamParser {
  /** Push a chunk of streamed data. */
  push(chunk: string): void;
  /** Flush any remaining buffered content. */
  flush(): void;
}

/**
 * Create a parser for streams that mix prose with patch lines and call-tree statements.
 */
export function createMixedStreamParser(
  callbacks: MixedStreamCallbacks,
  catalog?: StreamCatalogLike,
): MixedStreamParser {
  let pendingText = "";

  function emitCompleteLines(): void {
    let lineBreak = pendingText.indexOf("\n");
    while (lineBreak !== -1) {
      callbacks.onText(pendingText.slice(0, lineBreak + 1));
      pendingText = pendingText.slice(lineBreak + 1);
      lineBreak = pendingText.indexOf("\n");
    }
  }

  const scanner = createStreamScanner(
    {
      onText(text) {
        pendingText += text;
        emitCompleteLines();
      },
      onPatch: (patch) => callbacks.onPatch(patch),
    },
    catalog,
  );

  return {
    push: (chunk: string): void => scanner.write(chunk),
    flush(): void {
      scanner.finish();
      if (!pendingText) return;
      callbacks.onText(pendingText);
      pendingText = "";
    },
  };
}

/** A prose segment produced by {@link splitSpecText}. */
export interface SpecTextSegment {
  type: "text";
  /** The prose exactly as the transform would stream it. */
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
 * The result of {@link splitSpecText}, where `invalid` holds the fenced lines that did not parse.
 */
export interface SplitSpecTextResult {
  segments: SpecSegment[];
  invalid: string[];
}

/**
 * Split a complete text into the prose and patch segments the transform would stream for it.
 */
export function splitSpecText(
  text: string | readonly string[],
  catalog?: StreamCatalogLike,
): SplitSpecTextResult {
  const segments: SpecSegment[] = [];
  const invalid: string[] = [];
  const scanner = createStreamScanner(
    {
      onText(chunk) {
        const last = segments[segments.length - 1];
        if (last?.type === "text") last.text += chunk;
        else segments.push({ type: "text", text: chunk });
      },
      onPatch(patch) {
        segments.push({ type: "patch", patch });
      },
      onInvalidLine(line) {
        invalid.push(line);
      },
    },
    catalog,
  );
  for (const block of typeof text === "string" ? [text] : text) {
    scanner.write(block);
    scanner.reset();
  }
  return { segments, invalid };
}

/** A minimal chunk shape compatible with the AI SDK's UI message chunks. */
export type StreamChunk =
  | { type: "text-start"; id: string; [k: string]: unknown }
  | { type: "text-delta"; id: string; delta: string; [k: string]: unknown }
  | { type: "text-end"; id: string; [k: string]: unknown }
  | { type: string; [k: string]: unknown };

/**
 * Create a transform that splits AI SDK text chunks into prose and spec data chunks.
 */
export function createJsonRenderTransform(
  catalog?: StreamCatalogLike,
): TransformStream<StreamChunk, StreamChunk> {
  type Controller = TransformStreamDefaultController<StreamChunk>;

  let currentTextId = "";
  let inTextBlock = false;
  let textIdCounter = 0;
  let proseBuffer = "";
  let classified: ClassifiedEvent[] = [];

  const scanner = createStreamScanner(
    {
      onText(text) {
        classified.push({ type: "text", text });
      },
      onPatch(patch) {
        classified.push({ type: "patch", patch });
      },
    },
    catalog,
  );

  function closeTextBlock(controller: Controller): void {
    if (!inTextBlock) return;
    controller.enqueue({ type: "text-end", id: currentTextId });
    inTextBlock = false;
  }

  function flushProse(controller: Controller): void {
    if (!proseBuffer) return;
    const delta = proseBuffer;
    proseBuffer = "";
    if (!inTextBlock) {
      textIdCounter += 1;
      currentTextId = String(textIdCounter);
      controller.enqueue({ type: "text-start", id: currentTextId });
      inTextBlock = true;
    }
    controller.enqueue({ type: "text-delta", id: currentTextId, delta });
  }

  function emitPatch(patch: SpecStreamLine, controller: Controller): void {
    closeTextBlock(controller);
    controller.enqueue({
      type: SPEC_DATA_PART_TYPE,
      data: { type: "patch", patch },
    });
  }

  function emitClassified(controller: Controller): void {
    for (const event of classified) {
      if (event.type === "text") {
        proseBuffer += event.text;
        continue;
      }
      flushProse(controller);
      emitPatch(event.patch, controller);
    }
    classified = [];
    flushProse(controller);
  }

  function endTextBlock(controller: Controller): void {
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

/** The key registered in `AppDataParts` for json-render specs. */
export const SPEC_DATA_PART = "spec" as const;

/** The wire-format type string for spec chunks, which is `"data-spec"`. */
export const SPEC_DATA_PART_TYPE = `data-${SPEC_DATA_PART}` as const;

/** The payload of a {@link SPEC_DATA_PART_TYPE} chunk. */
export type SpecDataPart =
  | { type: "patch"; patch: JsonPatch }
  | { type: "flat"; spec: Spec }
  | { type: "nested"; spec: Record<string, unknown> };

/** Pipe a stream through {@link createJsonRenderTransform}. */
export function pipeJsonRender<T = StreamChunk>(
  stream: ReadableStream<T>,
  catalog?: StreamCatalogLike,
): ReadableStream<T> {
  return stream.pipeThrough(
    createJsonRenderTransform(catalog) as unknown as TransformStream<T, T>,
  );
}

function readJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sanitizeTransformInitial(initial: unknown): Partial<Spec> {
  if (!isPlainObject(initial)) return {};
  if (typeof initial.root !== "string" || !isPlainObject(initial.elements)) {
    return {};
  }
  const normalized: Partial<Spec> = {
    root: initial.root,
    elements: initial.elements as Spec["elements"],
  };
  if (isPlainObject(initial.state)) {
    normalized.state = initial.state;
  }
  return normalized;
}

/**
 * Create a transform that turns streamed call-tree text into RFC 6902 patch lines.
 */
export function createSpecStreamTransform(
  catalog?: StreamCatalogLike,
  initial?: Partial<Spec>,
): TransformStream<string, string> {
  type Controller = TransformStreamDefaultController<string>;

  const compiler = createCompiledStream<Spec>(
    sanitizeTransformInitial(initial),
    catalog,
    false,
  );
  let buffer = "";
  let inDiff = false;

  function passthrough(trimmed: string): boolean {
    if (!trimmed.startsWith("{")) return false;
    const object = readJsonObject(trimmed);
    return (
      object !== null &&
      (Object.hasOwn(object, "__json_edit") || Object.hasOwn(object, "__meta"))
    );
  }

  function writeLine(line: string, controller: Controller): void {
    const trimmed = line.trim();
    if (inDiff) {
      controller.enqueue(`${line}\n`);
      if (trimmed === SPEC_FENCE_CLOSE) inDiff = false;
      return;
    }
    if (trimmed.startsWith("```diff")) {
      inDiff = true;
      controller.enqueue(`${line}\n`);
      return;
    }
    if (!trimmed || trimmed.startsWith("```")) return;
    if (passthrough(trimmed)) {
      controller.enqueue(`${line}\n`);
      return;
    }
    enqueuePatches(controller, compiler.push(`${line}\n`).newPatches);
  }

  function enqueuePatches(
    controller: Controller,
    patches: SpecStreamLine[],
  ): void {
    for (const patch of patches) {
      controller.enqueue(`${JSON.stringify(patch)}\n`);
    }
  }

  return new TransformStream<string, string>({
    transform(chunk, controller) {
      buffer += chunk;
      let breakIndex = buffer.indexOf("\n");
      while (breakIndex >= 0) {
        const line = buffer.slice(0, breakIndex);
        buffer = buffer.slice(breakIndex + 1);
        writeLine(line, controller);
        breakIndex = buffer.indexOf("\n");
      }
    },

    flush(controller) {
      if (buffer) {
        writeLine(buffer, controller);
        buffer = "";
      }
      enqueuePatches(controller, compiler.flush().newPatches);
    },
  });
}
