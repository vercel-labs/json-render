import {
  DEFAULT_MAX_ACTION_STEPS,
  TextBudget,
  applySpecPatch,
  chargeResolvedValue,
  createSpecStreamCompiler,
  createStateStore,
  executeAction,
  getByPath,
  resolveAction,
  resolveActionParam,
  resolvePropValue,
  type ActionBinding,
  type JsonPatch,
  type PropResolutionContext,
  type ResolvedAction,
  type Spec,
  type SpecStreamCompiler,
  type SpecStreamLine,
  type StateModel,
  type StateStore,
  type StreamCatalogLike,
  type UIElement,
} from "@json-render/core";
/** Explicit session lifecycle state. */
export type SessionStatus =
  | { readonly phase: "idle" }
  | { readonly phase: "streaming"; readonly patchCount: number }
  | { readonly phase: "ready"; readonly patchCount: number }
  | {
      readonly phase: "error";
      readonly message: string;
      readonly patchCount: number;
    }
  | {
      readonly phase: "closed";
      readonly exitCode: number;
      readonly result: unknown;
    };
/** Pending confirmation dialog state produced by an action with `confirm`. */
export interface PendingConfirmation {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly variant: "default" | "danger";
}
/** Discrete events handled by the session state machine. */
export type SessionEvent =
  | { readonly type: "spec.set"; readonly spec: Spec }
  | { readonly type: "stream.start" }
  | { readonly type: "stream.chunk"; readonly chunk: string }
  | { readonly type: "stream.patch"; readonly patch: JsonPatch }
  | { readonly type: "stream.end" }
  | { readonly type: "stream.error"; readonly error: unknown }
  | { readonly type: "confirm.accept" }
  | { readonly type: "confirm.cancel" }
  | {
      readonly type: "exit";
      readonly exitCode?: number;
      readonly result?: unknown;
    };
/** Final outcome returned when a session closes. */
export interface SessionOutcome {
  readonly exitCode: number;
  readonly result: unknown;
  readonly state: StateModel;
}
/** Custom action handler registered on a TUI session. */
export type TuiActionHandler = (
  params: Record<string, unknown>,
  context: {
    readonly state: StateModel;
    readonly setState: (path: string, value: unknown) => void;
    readonly exit: (result?: unknown, exitCode?: number) => void;
  },
) => unknown | Promise<unknown>;
/** Options for creating a TUI session. */
export interface SessionOptions {
  readonly spec?: Spec | null;
  readonly state?: StateModel;
  readonly store?: StateStore;
  readonly actions?: Record<string, TuiActionHandler>;
  readonly catalog?: StreamCatalogLike;
  readonly onError?: (error: Error) => void;
}
/** Optional repeat context passed when triggering an action. */
export interface TriggerContext {
  readonly item?: unknown;
  readonly index?: number;
  readonly basePath?: string;
}
/** Reactive TUI session owning spec streaming, state, watches, and actions. */
export interface TuiSession {
  readonly status: SessionStatus;
  readonly spec: Spec | null;
  readonly state: StateModel;
  readonly pendingConfirmation: PendingConfirmation | null;
  readonly outcome: SessionOutcome | null;
  dispatch(event: SessionEvent): SessionStatus;
  getValue(path: string): unknown;
  setValue(path: string, value: unknown): void;
  trigger(
    binding: ActionBinding | readonly ActionBinding[],
    context?: TriggerContext,
  ): Promise<void>;
  consumeStream(
    stream: AsyncIterable<string> | ReadableStream<string>,
  ): Promise<void>;
  subscribe(listener: () => void): () => void;
}
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}
function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}
function emptySpec(): Spec {
  return { root: "", elements: {} };
}
function cloneSpec(spec: Spec): Spec {
  return structuredClone(spec);
}
function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
function generateId(): string {
  return typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
const MAX_STATE_PATH_DEPTH = 64;
const MAX_VALUE_DEPTH = 32;
const MAX_ARRAY_INDEX = 10_000;
const MAX_DIFF_NODES = 10_000;
/** Largest string one state value may hold. */
const MAX_STATE_STRING_CHARS = 1_048_576;
/** Most string content one value check may walk. */
const MAX_STATE_TEXT_CHARS = 8_388_608;
const UNSAFE_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

interface ValueBudget {
  remaining: number;
  characters: number;
}

function createValueBudget(): ValueBudget {
  return { remaining: MAX_DIFF_NODES, characters: MAX_STATE_TEXT_CHARS };
}

/**
 * Charge one string against a value budget.
 *
 * Node counting alone would accept a single string of any size, so a value is
 * only safe when its strings fit both the per-string and cumulative caps.
 */
function chargeStateString(value: string, budget: ValueBudget): boolean {
  if (value.length > MAX_STATE_STRING_CHARS) return false;
  budget.characters -= value.length;
  return budget.characters >= 0;
}

function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

function isDenseArray(value: readonly unknown[]): boolean {
  return (
    value.length <= MAX_ARRAY_INDEX &&
    Object.keys(value).length === value.length
  );
}

function boundedClone(
  value: unknown,
  budget: { remaining: number } = { remaining: MAX_DIFF_NODES },
  depth = 0,
  ancestors = new Set<object>(),
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  if (budget.remaining <= 0 || depth > MAX_VALUE_DEPTH) return { ok: false };
  budget.remaining -= 1;
  if (value === null || typeof value !== "object") {
    return { ok: true, value };
  }
  if (ancestors.has(value)) return { ok: false };
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (!isDenseArray(value)) return { ok: false };
      const out: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const cloned = boundedClone(value[index], budget, depth + 1, ancestors);
        if (!cloned.ok) return { ok: false };
        out.push(cloned.value);
      }
      return { ok: true, value: out };
    }
    if (!isPlainObject(value)) return { ok: true, value };
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (UNSAFE_SEGMENTS.has(key)) return { ok: false };
      const cloned = boundedClone(child, budget, depth + 1, ancestors);
      if (!cloned.ok) return { ok: false };
      out[key] = cloned.value;
    }
    return { ok: true, value: out };
  } finally {
    ancestors.delete(value);
  }
}

function resolvePushTemplate(
  value: unknown,
  ctx: PropResolutionContext,
  depth = 0,
  budget: { remaining: number } = { remaining: MAX_DIFF_NODES },
  ancestors = new Set<object>(),
): unknown {
  if (value === "$id") return generateId();
  if (
    budget.remaining <= 0 ||
    depth > MAX_VALUE_DEPTH ||
    value === null ||
    typeof value !== "object"
  ) {
    return value;
  }
  if (ancestors.has(value)) return undefined;
  budget.remaining -= 1;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (!isDenseArray(value)) return [];
      return value.map((item) =>
        resolvePushTemplate(item, ctx, depth + 1, budget, ancestors),
      );
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && record.$id === true) return generateId();
    if (keys.some((key) => key.startsWith("$")))
      return resolvePropValue(record, ctx);
    const resolved: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(record)) {
      if (UNSAFE_SEGMENTS.has(key)) continue;
      resolved[key] = resolvePushTemplate(
        child,
        ctx,
        depth + 1,
        budget,
        ancestors,
      );
    }
    return resolved;
  } finally {
    ancestors.delete(value);
  }
}

function isSafeStateValue(
  value: unknown,
  budget: ValueBudget = createValueBudget(),
  depth = 0,
  ancestors = new Set<object>(),
): boolean {
  if (budget.remaining <= 0 || depth > MAX_VALUE_DEPTH) return false;
  budget.remaining -= 1;
  if (typeof value === "string") return chargeStateString(value, budget);
  if (value === null || typeof value !== "object") return true;
  if (ancestors.has(value)) return false;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (!isDenseArray(value)) return false;
      for (let index = 0; index < value.length; index += 1) {
        if (!isSafeStateValue(value[index], budget, depth + 1, ancestors)) {
          return false;
        }
      }
      return true;
    }
    if (!isPlainObject(value)) return true;
    for (const [key, child] of Object.entries(value)) {
      if (UNSAFE_SEGMENTS.has(key)) return false;
      if (!isSafeStateValue(child, budget, depth + 1, ancestors)) return false;
    }
    return true;
  } finally {
    ancestors.delete(value);
  }
}

function isSafeStatePath(state: StateModel, path: string): boolean {
  if (!path || path === "/") return false;
  const raw = path.startsWith("/") ? path.slice(1).split("/") : path.split("/");
  if (raw.length === 0 || raw.length > MAX_STATE_PATH_DEPTH) return false;
  const segments = raw.map(unescapePointerToken);
  for (const seg of segments) {
    if (UNSAFE_SEGMENTS.has(seg)) return false;
  }
  let current: unknown = state;
  for (let index = 0; index < segments.length; index += 1) {
    const seg = segments[index]!;
    const isLast = index === segments.length - 1;
    const next = segments[index + 1];
    if (Array.isArray(current)) {
      if (seg === "-") {
        return isLast && current.length < MAX_ARRAY_INDEX;
      }
      if (!/^(0|[1-9]\d*)$/.test(seg)) return false;
      const numeric = Number(seg);
      if (
        !Number.isSafeInteger(numeric) ||
        numeric < 0 ||
        numeric > MAX_ARRAY_INDEX ||
        numeric > current.length
      ) {
        return false;
      }
      const child = current[numeric];
      if (
        !isLast &&
        (child === null || typeof child !== "object") &&
        next !== undefined &&
        /^\d+$/.test(next) &&
        next !== "0"
      ) {
        return false;
      }
      current = child;
      continue;
    }
    if (isPlainObject(current)) {
      const child = current[seg];
      if (
        !isLast &&
        (child === null || typeof child !== "object") &&
        next !== undefined &&
        /^\d+$/.test(next) &&
        next !== "0"
      ) {
        return false;
      }
      current = child;
      continue;
    }
    if (/^\d+$/.test(seg) && seg !== "0") return false;
    if (seg === "-" && !isLast) return false;
    if (!isLast && next !== undefined && /^\d+$/.test(next) && next !== "0") {
      return false;
    }
    current = undefined;
  }
  return true;
}

function isSafePatchPointer(path: unknown): path is string {
  if (typeof path !== "string" || !path.startsWith("/")) return false;
  const segments = path.slice(1).split("/").map(unescapePointerToken);
  if (segments.length === 0 || segments.length > MAX_STATE_PATH_DEPTH) {
    return false;
  }
  for (const seg of segments) {
    if (UNSAFE_SEGMENTS.has(seg)) return false;
    if (/^\d+$/.test(seg)) {
      const numeric = Number(seg);
      if (
        !Number.isSafeInteger(numeric) ||
        numeric < 0 ||
        numeric > MAX_ARRAY_INDEX
      ) {
        return false;
      }
    }
  }
  return true;
}

function safeApplyPatch(base: Spec, patch: JsonPatch): Spec | null {
  if (!isSafePatchPointer(patch.path)) return null;
  if (patch.op === "copy") {
    if (!isSafePatchPointer(patch.from)) return null;
    const source = getByPath(base, patch.from);
    if (source === undefined) return null;
    const cloned = boundedClone(source);
    if (!cloned.ok) return null;
    return applySpecPatch(base, {
      op: "add",
      path: patch.path,
      value: cloned.value,
    });
  }
  if (patch.op === "move") {
    if (!isSafePatchPointer(patch.from)) return null;
    if (patch.path === patch.from || patch.path.startsWith(`${patch.from}/`)) {
      return null;
    }
    return applySpecPatch(base, patch);
  }
  if ("value" in patch) {
    const cloned = boundedClone(patch.value);
    if (!cloned.ok) return null;
    return applySpecPatch(base, { ...patch, value: cloned.value });
  }
  return applySpecPatch(base, patch);
}

function collectLeafStateEntries(
  value: unknown,
  path: string,
  entries: Array<[string, unknown]>,
  budget: { remaining: number },
  depth = 0,
  ancestors = new Set<object>(),
): void {
  if (budget.remaining <= 0 || depth > MAX_VALUE_DEPTH) return;
  budget.remaining -= 1;
  if (!isPlainObject(value)) {
    entries.push([path, value]);
    return;
  }
  if (ancestors.has(value)) return;
  ancestors.add(value);
  try {
    const keys = Object.keys(value);
    if (keys.length === 0) {
      entries.push([path, {}]);
      return;
    }
    for (const key of keys) {
      if (budget.remaining <= 0) return;
      collectLeafStateEntries(
        value[key],
        `${path}/${escapePointerToken(key)}`,
        entries,
        budget,
        depth + 1,
        ancestors,
      );
    }
  } finally {
    ancestors.delete(value);
  }
}

function isDirty(path: string, dirtyPaths: ReadonlySet<string>): boolean {
  for (const dirty of dirtyPaths) {
    if (
      dirty === "/" ||
      dirty === path ||
      dirty.startsWith(`${path}/`) ||
      path.startsWith(`${dirty}/`)
    )
      return true;
  }
  return false;
}

function diffState(
  prev: unknown,
  next: unknown,
  path: string,
  out: string[],
  budget: { remaining: number },
): void {
  if (prev === next || budget.remaining <= 0) return;
  budget.remaining -= 1;
  if (isPlainObject(prev) && isPlainObject(next)) {
    for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
      if (budget.remaining <= 0) return;
      diffState(
        prev[key],
        next[key],
        `${path}/${escapePointerToken(key)}`,
        out,
        budget,
      );
    }
    return;
  }
  if (Array.isArray(prev) && Array.isArray(next)) {
    const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
    for (const key of keys) {
      if (budget.remaining <= 0) return;
      if (!/^\d+$/.test(key)) continue;
      const idx = Number(key);
      diffState(prev[idx], next[idx], `${path}/${key}`, out, budget);
    }
    if (prev.length !== next.length && out.length === 0) {
      out.push(path || "/");
    }
    return;
  }
  out.push(path || "/");
}
function valuesEqual(
  a: unknown,
  b: unknown,
  budget: { remaining: number } = { remaining: MAX_DIFF_NODES },
): boolean {
  if (Object.is(a, b)) return true;
  if (budget.remaining <= 0) return false;
  budget.remaining -= 1;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  )
    return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.hasOwn(b, key)) return false;
      const idx = Number(key);
      if (!valuesEqual(a[idx], b[idx], budget)) return false;
    }
    return true;
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) =>
      Object.hasOwn(b, key) &&
      valuesEqual(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        budget,
      ),
  );
}
function watchedPathsOf(spec: Spec | null): string[] {
  const paths = new Set<string>();
  for (const element of Object.values(spec?.elements ?? {}) as UIElement[]) {
    if (!element || typeof element !== "object") continue;
    for (const watchPath of Object.keys(element.watch ?? {}))
      paths.add(watchPath);
  }
  return [...paths];
}
function watchBindingsForPath(
  spec: Spec | null,
  path: string,
): ActionBinding[] {
  const matches: ActionBinding[] = [];
  for (const element of Object.values(spec?.elements ?? {}) as UIElement[]) {
    if (!element || typeof element !== "object") continue;
    const watch = element.watch?.[path];
    if (!watch) continue;
    if (Array.isArray(watch)) matches.push(...watch);
    else matches.push(watch);
  }
  return matches;
}
interface ReadableLike {
  getReader(): {
    read(): Promise<{ done: boolean; value?: string }>;
    cancel(): Promise<void>;
    releaseLock(): void;
  };
}
function patchCountOf(status: SessionStatus): number {
  return status.phase === "idle" || status.phase === "closed"
    ? 0
    : status.patchCount;
}
/** Pure transition function for the explicit session lifecycle state machine. */
export function reduceStatus(
  current: SessionStatus,
  event: SessionEvent,
  appliedPatches = 0,
): SessionStatus {
  if (current.phase === "closed") return current;
  const patches = patchCountOf(current);
  const count = patches + Math.max(appliedPatches, 0);
  switch (event.type) {
    case "exit":
      return {
        phase: "closed",
        exitCode: event.exitCode ?? 0,
        result: event.result,
      };
    case "stream.error":
      return {
        phase: "error",
        message: toError(event.error).message,
        patchCount: patches,
      };
    case "spec.set":
      return { phase: "ready", patchCount: patches };
    case "stream.start":
      return current.phase === "streaming"
        ? current
        : { phase: "streaming", patchCount: patches };
    case "stream.chunk":
    case "stream.patch":
      return current.phase === "streaming"
        ? { phase: "streaming", patchCount: count }
        : { phase: "ready", patchCount: count };
    case "stream.end":
      return current.phase === "streaming"
        ? { phase: "ready", patchCount: count }
        : current;
    case "confirm.accept":
    case "confirm.cancel":
      return current;
  }
}
/** Create a TUI session owning spec streaming, reactive state, watches, and actions. */
export function createSession(options: SessionOptions = {}): TuiSession {
  const store = options.store ?? createStateStore(options.state ?? {});
  const dirtyPaths = new Set<string>();
  const listeners = new Set<() => void>();
  const watchQueue: string[] = [];
  let currentSpec: Spec | null = options.spec ? cloneSpec(options.spec) : null;
  let currentStatus: SessionStatus = currentSpec
    ? { phase: "ready", patchCount: 0 }
    : { phase: "idle" };
  let currentConfirmation: PendingConfirmation | null = null;
  let currentOutcome: SessionOutcome | null = null;
  let pendingDecision: {
    readonly run: () => Promise<void>;
    readonly settle: (outcome: "accepted" | "canceled") => void;
    readonly reject: (error: unknown) => void;
  } | null = null;
  let prevSnapshot = store.getSnapshot();
  let isSeeding = false;
  let streamGen = 0;
  let streamCompiler: SpecStreamCompiler<Spec> | null = null;
  let processingWatches = false;
  let cancelActiveStream: (() => void) | null = null;
  function notify(): void {
    for (const listener of listeners) listener();
  }
  function isClosed(): boolean {
    return currentStatus.phase === "closed";
  }
  function reportError(error: unknown): void {
    options.onError?.(toError(error));
  }
  function cancelStream(): void {
    const cancel = cancelActiveStream;
    cancelActiveStream = null;
    cancel?.();
  }
  function clearPending(outcome: "canceled" | null): void {
    const decision = pendingDecision;
    pendingDecision = null;
    currentConfirmation = null;
    if (decision && outcome) decision.settle(outcome);
  }
  function commitStatus(
    next: SessionStatus,
    forceNotify = false,
  ): SessionStatus {
    const changed = next !== currentStatus;
    currentStatus = next;
    if (next.phase === "closed") {
      clearPending("canceled");
      cancelStream();
      unsubscribe();
    }
    if (changed || forceNotify) notify();
    return currentStatus;
  }
  function seedState(state: Record<string, unknown> | undefined): void {
    if (!state) return;
    const entries: Array<[string, unknown]> = [];
    const budget = { remaining: MAX_DIFF_NODES };
    for (const [key, value] of Object.entries(state)) {
      if (budget.remaining <= 0) break;
      collectLeafStateEntries(
        value,
        `/${escapePointerToken(key)}`,
        entries,
        budget,
      );
    }
    let wrote = false;
    isSeeding = true;
    try {
      for (const [path, value] of entries) {
        if (isDirty(path, dirtyPaths)) continue;
        if (!isSafeStatePath(store.getSnapshot(), path)) continue;
        if (!isSafeStateValue(value)) continue;
        store.set(path, value);
        wrote = true;
      }
    } finally {
      isSeeding = false;
    }
    if (wrote) notify();
  }
  function ensureCompiler(): SpecStreamCompiler<Spec> {
    streamCompiler =
      streamCompiler ?? createSpecStreamCompiler<Spec>({}, options.catalog);
    return streamCompiler;
  }
  function applyPatches(patches: readonly SpecStreamLine[]): number {
    let applied = 0;
    for (const patch of patches) {
      const nextSpec = safeApplyPatch(currentSpec ?? emptySpec(), patch);
      if (!nextSpec) continue;
      currentSpec = nextSpec;
      applied += 1;
    }
    if (applied > 0) seedState(currentSpec?.state);
    return applied;
  }
  function pushChunk(chunk: string): number {
    return applyPatches(ensureCompiler().push(chunk).newPatches);
  }
  function flushStream(): number {
    if (!streamCompiler) return 0;
    return applyPatches(streamCompiler.flush().newPatches);
  }
  function handleStoreChange(): void {
    const next = store.getSnapshot();
    const prev = prevSnapshot;
    prevSnapshot = next;
    if (isSeeding) return;
    const changed: string[] = [];
    diffState(prev, next, "", changed, { remaining: MAX_DIFF_NODES });
    for (const path of changed) dirtyPaths.add(path);
    let queuedWatch = false;
    for (const watchPath of watchedPathsOf(currentSpec)) {
      if (
        !valuesEqual(getByPath(prev, watchPath), getByPath(next, watchPath), {
          remaining: MAX_DIFF_NODES,
        })
      ) {
        watchQueue.push(watchPath);
        queuedWatch = true;
      }
    }
    if (queuedWatch) void processWatches();
    notify();
  }
  const unsubscribe = store.subscribe(handleStoreChange);
  seedState(currentSpec?.state);
  function writeValue(path: string, value: unknown): boolean {
    if (isClosed()) return false;
    if (!isSafeStatePath(store.getSnapshot(), path)) return false;
    if (!isSafeStateValue(value)) return false;
    store.set(path, value);
    return true;
  }
  function setValue(path: string, value: unknown): void {
    writeValue(path, value);
  }
  function exit(result?: unknown, exitCode = 0): void {
    dispatch({ type: "exit", exitCode, result });
  }
  function resolveBinding(
    binding: ActionBinding,
    context: TriggerContext,
    textBudget: TextBudget,
  ): ResolvedAction {
    if (binding.params && !isSafeStateValue(binding.params)) {
      throw new Error("Action parameters exceed maximum complexity.");
    }
    const snapshot = store.getSnapshot();
    const resolved = resolveAction(binding, snapshot, { textBudget });
    const props: PropResolutionContext = {
      stateModel: snapshot,
      repeatItem: context.item,
      repeatIndex: context.index,
      repeatBasePath: context.basePath,
      functions: {},
      textBudget,
    };
    const params: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(binding.params ?? {})) {
      params[key] =
        binding.action === "pushState" && key === "value"
          ? resolvePushTemplate(value, props)
          : resolveActionParam(value, props);
    }
    // Templating only charges the text it expands, so a direct $state or $item
    // read can still bring a string or a whole subtree into the resolved params
    // without spending any of that budget. The resolved graph, including the
    // values those reads returned, is charged to the same budget and bounded by
    // its entry and depth counts before it is cloned.
    chargeResolvedValue(params, textBudget);
    resolved.params = structuredClone(params);
    return resolved;
  }
  async function runAction(
    resolved: ResolvedAction,
    context: TriggerContext,
    nested: boolean,
    textBudget: TextBudget,
    expectedRemove?: { readonly exists: boolean; readonly item: unknown },
  ): Promise<void> {
    if (isClosed()) return;
    const custom = options.actions?.[resolved.action];
    const handler = async (params: Record<string, unknown>): Promise<void> => {
      switch (resolved.action) {
        case "setState":
          if (typeof params.statePath === "string")
            setValue(params.statePath, params.value);
          return;
        case "pushState": {
          if (typeof params.statePath !== "string") return;
          const current = store.get(params.statePath);
          if (
            Array.isArray(current) &&
            (!isDenseArray(current) || current.length >= MAX_ARRAY_INDEX)
          ) {
            return;
          }
          const next = Array.isArray(current) ? [...current] : [];
          next.push(params.value);
          if (
            writeValue(params.statePath, next) &&
            typeof params.clearStatePath === "string"
          ) {
            writeValue(params.clearStatePath, "");
          }
          return;
        }
        case "removeState": {
          if (
            typeof params.statePath !== "string" ||
            typeof params.index !== "number"
          )
            return;
          const current = store.get(params.statePath);
          if (!Array.isArray(current) || !isDenseArray(current)) return;
          if (expectedRemove) {
            const existsNow =
              params.index >= 0 && params.index < current.length;
            if (!expectedRemove.exists) {
              if (existsNow) {
                throw new Error(
                  `State at "${params.statePath}[${params.index}]" changed before confirmation.`,
                );
              }
              return;
            }
            if (
              !existsNow ||
              !valuesEqual(current[params.index], expectedRemove.item)
            ) {
              throw new Error(
                `State at "${params.statePath}[${params.index}]" changed before confirmation.`,
              );
            }
          }
          setValue(
            params.statePath,
            current.filter((_, index) => index !== params.index),
          );
          return;
        }
        case "exit":
          exit(
            params.result,
            typeof params.code === "number" ? params.code : 0,
          );
          return;
        default:
          if (!custom)
            throw new Error(
              `No TUI action handler registered for "${resolved.action}".`,
            );
          await custom(params, {
            state: store.getSnapshot(),
            setState: setValue,
            exit: (result, exitCode) => exit(result, exitCode),
          });
      }
    };
    try {
      await executeAction({
        action: resolved,
        handler,
        setState: setValue,
        executeAction: (next) => trigger(next, context, true, textBudget),
      });
    } catch (error) {
      if (!nested) reportError(error);
      throw error;
    }
  }
  async function triggerOne(
    binding: ActionBinding,
    context: TriggerContext,
    nested: boolean,
    textBudget: TextBudget,
  ): Promise<"accepted" | "canceled"> {
    if (isClosed()) return "canceled";
    const resolved = resolveBinding(binding, context, textBudget);
    const confirm = resolved.confirm;
    if (!confirm) {
      await runAction(resolved, context, nested, textBudget);
      return "accepted";
    }
    let expectedRemove:
      | { readonly exists: boolean; readonly item: unknown }
      | undefined;
    if (
      resolved.action === "removeState" &&
      typeof resolved.params.statePath === "string" &&
      typeof resolved.params.index === "number"
    ) {
      const list = store.get(resolved.params.statePath);
      const exists =
        Array.isArray(list) &&
        resolved.params.index >= 0 &&
        resolved.params.index < list.length;
      // The snapshot is cloned so the accepted confirmation can compare against
      // the value that was shown. Charge it to the execution's budget first, so
      // a large subtree cannot be copied just because it lives in state.
      let item: unknown;
      if (exists && Array.isArray(list)) {
        const current = list[resolved.params.index];
        chargeResolvedValue(current, textBudget);
        item = structuredClone(current);
      }
      expectedRemove = { exists, item };
    }
    clearPending("canceled");
    return new Promise<"accepted" | "canceled">((settle, reject) => {
      pendingDecision = {
        run: () =>
          runAction(resolved, context, nested, textBudget, expectedRemove),
        settle,
        reject,
      };
      currentConfirmation = {
        title: confirm.title,
        message: confirm.message,
        confirmLabel: confirm.confirmLabel ?? "Confirm",
        cancelLabel: confirm.cancelLabel ?? "Cancel",
        variant: confirm.variant ?? "default",
      };
      notify();
    });
  }
  async function trigger(
    binding: ActionBinding | readonly ActionBinding[],
    context: TriggerContext = {},
    nested = false,
    textBudget: TextBudget = new TextBudget(),
  ): Promise<void> {
    if (isClosed()) return;
    if (Array.isArray(binding)) {
      for (const item of binding) {
        if (isClosed()) return;
        if (
          (await triggerOne(
            item as ActionBinding,
            context,
            nested,
            textBudget,
          )) === "canceled"
        )
          return;
      }
      return;
    }
    await triggerOne(binding as ActionBinding, context, nested, textBudget);
  }
  async function processWatches(): Promise<void> {
    if (processingWatches) return;
    processingWatches = true;
    let remaining = DEFAULT_MAX_ACTION_STEPS;
    try {
      while (watchQueue.length > 0 && !isClosed()) {
        const path = watchQueue.shift();
        if (path === undefined) break;
        for (const binding of watchBindingsForPath(currentSpec, path)) {
          if (remaining <= 0 || isClosed()) {
            watchQueue.length = 0;
            return;
          }
          remaining -= 1;
          try {
            await trigger(binding);
          } catch {}
        }
      }
    } finally {
      processingWatches = false;
    }
  }
  function dispatch(event: SessionEvent): SessionStatus {
    if (isClosed()) return currentStatus;
    switch (event.type) {
      case "confirm.accept": {
        const decision = pendingDecision;
        pendingDecision = null;
        currentConfirmation = null;
        notify();
        if (decision)
          void decision
            .run()
            .then(() => decision.settle("accepted"), decision.reject);
        return currentStatus;
      }
      case "confirm.cancel":
        clearPending("canceled");
        notify();
        return currentStatus;
      case "spec.set":
        cancelStream();
        streamGen += 1;
        streamCompiler = null;
        currentSpec = cloneSpec(event.spec);
        seedState(currentSpec.state);
        return commitStatus(reduceStatus(currentStatus, event), true);
      case "stream.start":
        cancelStream();
        streamGen += 1;
        streamCompiler = null;
        currentSpec = null;
        return commitStatus(reduceStatus(currentStatus, event), true);
      case "stream.chunk":
        return commitStatus(
          reduceStatus(currentStatus, event, pushChunk(event.chunk)),
        );
      case "stream.patch": {
        const nextSpec = safeApplyPatch(
          cloneSpec(currentSpec ?? emptySpec()),
          event.patch,
        );
        if (!nextSpec) {
          return commitStatus(reduceStatus(currentStatus, event, 0));
        }
        currentSpec = nextSpec;
        seedState(currentSpec.state);
        return commitStatus(reduceStatus(currentStatus, event, 1));
      }
      case "stream.end":
        return currentStatus.phase === "streaming"
          ? commitStatus(reduceStatus(currentStatus, event, flushStream()))
          : currentStatus;
      case "stream.error":
        reportError(event.error);
        return commitStatus(reduceStatus(currentStatus, event));
      case "exit":
        currentOutcome = {
          exitCode: event.exitCode ?? 0,
          result: event.result,
          state: store.getSnapshot(),
        };
        return commitStatus(reduceStatus(currentStatus, event));
    }
  }
  async function consumeStream(
    stream: AsyncIterable<string> | ReadableStream<string>,
  ): Promise<void> {
    if (isClosed()) return;
    cancelStream();
    streamGen += 1;
    const myGen = streamGen;
    streamCompiler = null;
    currentSpec = null;
    commitStatus(reduceStatus(currentStatus, { type: "stream.start" }), true);
    const stale = (): boolean => myGen !== streamGen || isClosed();
    if (stale()) return;
    const maybeReadable = stream as Partial<ReadableLike>;
    if (typeof maybeReadable.getReader === "function") {
      const reader = maybeReadable.getReader();
      const cancel = (): void => {
        void reader.cancel().catch(() => {});
      };
      cancelActiveStream = cancel;
      try {
        while (!stale()) {
          const { done, value } = await reader.read();
          if (done || stale()) break;
          if (typeof value === "string")
            dispatch({ type: "stream.chunk", chunk: value });
        }
        if (!stale()) dispatch({ type: "stream.end" });
      } catch (error) {
        if (!stale()) dispatch({ type: "stream.error", error });
      } finally {
        if (cancelActiveStream === cancel) cancelActiveStream = null;
        reader.releaseLock();
      }
      return;
    }
    const iterator = (stream as AsyncIterable<string>)[Symbol.asyncIterator]();
    let resolveCancel!: () => void;
    const canceled = new Promise<IteratorResult<string, undefined>>(
      (resolve) => {
        resolveCancel = () => resolve({ done: true, value: undefined });
      },
    );
    const cancel = (): void => {
      resolveCancel();
      void iterator.return?.().catch(() => {});
    };
    cancelActiveStream = cancel;
    try {
      while (!stale()) {
        const result = await Promise.race([iterator.next(), canceled]);
        if (result.done || stale()) break;
        dispatch({ type: "stream.chunk", chunk: result.value });
      }
      if (!stale()) dispatch({ type: "stream.end" });
    } catch (error) {
      if (!stale()) dispatch({ type: "stream.error", error });
    } finally {
      if (cancelActiveStream === cancel) cancelActiveStream = null;
    }
  }
  return {
    get status() {
      return currentStatus;
    },
    get spec() {
      return currentSpec;
    },
    get state() {
      return store.getSnapshot();
    },
    get pendingConfirmation() {
      return currentConfirmation;
    },
    get outcome() {
      return currentOutcome;
    },
    dispatch,
    getValue: (path) => store.get(path),
    setValue,
    trigger,
    consumeStream,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
