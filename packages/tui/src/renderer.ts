import {
  Dialog,
  center,
  createTestApp,
  drawBox,
  inset,
  runApp,
  split,
  text,
  widthOf,
  type AppOptions,
  type Frame,
  type Rect,
} from "tui";
import { createAgent } from "tui/agent";
import {
  TextBudget,
  evaluateVisibility,
  getByPath,
  resolveBindings,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
  splitRepeatVisibility,
  type PropResolutionContext,
  type Spec,
  type StateModel,
  type UIElement,
  type VisibilityContext,
} from "@json-render/core";
import {
  allocateRects,
  resolveDialogRect,
  wrapTextLines,
  type ResolvedNode,
} from "./layout";
import {
  Button,
  hasDynamicExpression,
  inspectValueGraph,
  renderDialogOverlay,
  resolveActiveTabChild,
  resolveOpenDialogRect,
  safeResolveProp,
  secretChangesFor,
  standardComponents,
  syncReadOnlyDialogs,
  type ComponentRegistry,
  type ComponentRenderContext,
  type ValueWorkBudget,
} from "./components";
import {
  createSession,
  type SessionOptions,
  type SessionOutcome,
  type TriggerContext,
  type TuiSession,
} from "./machine";
/** Options for running a live interactive TUI session. */
export interface RunTuiOptions
  extends SessionOptions, Omit<AppOptions, "view"> {
  readonly components?: ComponentRegistry;
}
/** Options for running an in-memory headless TUI session for tests and agents. */
export interface TestTuiOptions
  extends SessionOptions, Omit<AppOptions, "view"> {
  readonly components?: ComponentRegistry;
  readonly columns?: number;
  readonly rows?: number;
  readonly graphics?: boolean;
}
/** Handle to a running live TUI session. */
export interface RunningTui {
  readonly session: TuiSession;
  readonly tui: ReturnType<typeof runApp>;
  consumeStream(
    stream: AsyncIterable<string> | ReadableStream<string>,
  ): Promise<void>;
  stop(result?: unknown, exitCode?: number): void;
  done(): Promise<SessionOutcome>;
}
/** Handle to a headless TUI session with built-in `tui/agent` access. */
export interface TestTui {
  readonly session: TuiSession;
  readonly tui: ReturnType<typeof createTestApp>;
  agent(
    options?: Parameters<typeof createAgent>[1],
  ): ReturnType<typeof createAgent>;
  press(shortcut: string): void;
  type(text: string): void;
  click(x: number, y: number): void;
  screen(): string[];
  find(text: string): { x: number; y: number } | null;
  focused(): string;
  resize(columns: number, rows: number): void;
  settle(): void;
  consumeStream(
    stream: AsyncIterable<string> | ReadableStream<string>,
  ): Promise<void>;
}
interface RepeatFrame {
  readonly repeatItem?: unknown;
  readonly repeatIndex?: number;
  readonly repeatBasePath?: string;
  readonly repeatSuffix: string;
}
interface RenderTracker {
  hadTrap: boolean;
  savedFocus: string;
  activeModalRefs: ReadonlySet<string> | null;
  readonly secretRefs: Set<string>;
}
const ZERO_RECT: Rect = { x: 0, y: 0, columns: 0, rows: 0 };
const REDACTED = "[redacted]";
const trackers = new WeakMap<TuiSession, RenderTracker>();
const patchedAgentLists = new WeakSet<object>();
function trackerFor(session: TuiSession): RenderTracker {
  const existing = trackers.get(session);
  if (existing) return existing;
  const created: RenderTracker = {
    hadTrap: false,
    savedFocus: "",
    activeModalRefs: null,
    secretRefs: new Set<string>(),
  };
  trackers.set(session, created);
  return created;
}
function installSecretAgentRedaction(frame: Frame, session: TuiSession): void {
  const agents = frame.agents;
  if (patchedAgentLists.has(agents)) return;
  patchedAgentLists.add(agents);
  type Entry = Frame["agents"][number];
  const pending = secretChangesFor(session);
  const nativeFind = Array.prototype.find;
  Object.defineProperty(agents, "find", {
    configurable: true,
    value(
      this: Entry[],
      predicate: (value: Entry, index: number, obj: Entry[]) => unknown,
      thisArg?: unknown,
    ): Entry | undefined {
      const found = nativeFind.call(this, predicate, thisArg) as
        | Entry
        | undefined;
      if (found) {
        if (found.secret) {
          const remaining = pending.get(found.ref) ?? 0;
          if (remaining > 1) pending.set(found.ref, remaining - 1);
          else pending.delete(found.ref);
        }
        return found;
      }
      for (const [ref, count] of pending) {
        if (count <= 0) continue;
        const stub: Entry = {
          ref,
          component: "",
          label: "",
          secret: true,
          describe: () => ({ state: {}, items: [], actions: {} }),
        };
        if (predicate.call(thisArg, stub, -1, this)) {
          if (count > 1) pending.set(ref, count - 1);
          else pending.delete(ref);
          return stub;
        }
      }
      return undefined;
    },
  });
}
function collectDynamicProps(
  rawProps: Record<string, unknown> | undefined,
  budget: ValueWorkBudget,
): ReadonlySet<string> | undefined {
  if (!rawProps) return undefined;
  const dynamic: string[] = [];
  for (const key of Object.keys(rawProps)) {
    if (hasDynamicExpression(rawProps[key], budget)) dynamic.push(key);
    if (budget.exceeded) return undefined;
  }
  return dynamic.length > 0 ? new Set(dynamic) : undefined;
}
function mergeComponents(components?: ComponentRegistry): ComponentRegistry {
  return components
    ? { ...standardComponents, ...components }
    : standardComponents;
}
function encodeRepeatKey(raw: string): string {
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index);
    if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x5f ||
      code === 0x2e
    ) {
      out += raw[index];
    } else {
      out += `%${code.toString(16).toUpperCase().padStart(4, "0")}`;
    }
  }
  return out;
}
function repeatKeyOf(
  item: unknown,
  key: string | undefined,
  index: number,
  used: Set<string>,
): string {
  if (key && typeof item === "object" && item !== null) {
    const value = (item as Record<string, unknown>)[key];
    if (
      (typeof value === "string" && value.length > 0) ||
      typeof value === "number"
    ) {
      const id = encodeRepeatKey(String(value));
      if (!used.has(id)) {
        used.add(id);
        return id;
      }
    }
  }
  let id = `~${index}`;
  while (used.has(id)) id = `${id}~`;
  used.add(id);
  return id;
}
const MAX_RENDER_NODES = 2_000;
const MAX_RENDER_DEPTH = 64;
const MAX_PROP_WORK = 20_000;

interface ExpansionBudget extends ValueWorkBudget {
  remaining: number;
}

function safeEvaluateVisibility(
  condition: UIElement["visible"],
  ctx: VisibilityContext,
): boolean {
  if (condition === undefined) return true;
  try {
    return evaluateVisibility(condition, ctx);
  } catch {
    return false;
  }
}
function safeSplitRepeatVisibility(condition: UIElement["visible"]): {
  readonly container?: UIElement["visible"];
  readonly itemFilter?: UIElement["visible"];
} {
  if (condition === undefined) return {};
  try {
    return splitRepeatVisibility(condition);
  } catch {
    return { container: false };
  }
}
function safeResolveProps(
  rawProps: Record<string, unknown>,
  ctx: PropResolutionContext,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawProps)) {
    resolved[key] = safeResolveProp(value, ctx);
  }
  return resolved;
}
function safeResolveBindings(
  rawProps: Record<string, unknown>,
  ctx: PropResolutionContext,
): Record<string, string> | undefined {
  try {
    return resolveBindings(rawProps, ctx);
  } catch {
    return undefined;
  }
}
function buildNode(
  spec: Spec,
  state: StateModel,
  key: string,
  raw: UIElement,
  trail: readonly string[],
  context: RepeatFrame,
  budget: ExpansionBudget,
): ResolvedNode | null {
  if (budget.exceeded || budget.remaining <= 0) {
    budget.exceeded = true;
    return null;
  }
  budget.remaining -= 1;
  const rawProps =
    raw.props && typeof raw.props === "object" && !Array.isArray(raw.props)
      ? raw.props
      : {};
  if (!inspectValueGraph(rawProps, budget)) return null;
  const dynamicProps = collectDynamicProps(rawProps, budget);
  if (budget.exceeded) return null;
  const props: PropResolutionContext = {
    stateModel: state,
    repeatItem: context.repeatItem,
    repeatIndex: context.repeatIndex,
    repeatBasePath: context.repeatBasePath,
    textBudget: new TextBudget(),
  };
  const resolvedProps = safeResolveProps(rawProps, props);
  const bindings = safeResolveBindings(rawProps, props);
  const children: ResolvedNode[] = [];
  const nextTrail = [...trail, key];
  for (const childKey of Array.isArray(raw.children) ? raw.children : []) {
    if (budget.exceeded) return null;
    if (typeof childKey !== "string") continue;
    children.push(
      ...resolveNodeList(spec, state, childKey, nextTrail, context, budget),
    );
  }
  if (budget.exceeded) return null;
  return {
    key,
    id: context.repeatSuffix ? `${key}-${context.repeatSuffix}` : key,
    type: raw.type,
    props: resolvedProps,
    bindings,
    dynamicProps,
    on: raw.on,
    children,
    ...(context.repeatBasePath !== undefined &&
    context.repeatIndex !== undefined
      ? {
          repeatContext: {
            item: context.repeatItem,
            index: context.repeatIndex,
            basePath: context.repeatBasePath,
          },
        }
      : {}),
  };
}
function resolveNodeList(
  spec: Spec,
  state: StateModel,
  key: string,
  trail: readonly string[],
  context: RepeatFrame,
  budget: ExpansionBudget,
): ResolvedNode[] {
  if (budget.exceeded) return [];
  if (trail.length >= MAX_RENDER_DEPTH) {
    budget.exceeded = true;
    return [];
  }
  const raw = spec.elements[key];
  if (!raw || typeof raw !== "object" || trail.includes(key)) return [];
  if (raw.visible !== undefined && !inspectValueGraph(raw.visible, budget)) {
    return [];
  }
  const repeat = raw.repeat;
  const visible: VisibilityContext = {
    stateModel: state,
    repeatItem: context.repeatItem,
    repeatIndex: context.repeatIndex,
    repeatBasePath: context.repeatBasePath,
  };
  if (!repeat) {
    if (!safeEvaluateVisibility(raw.visible, visible)) return [];
    const node = buildNode(spec, state, key, raw, trail, context, budget);
    return node ? [node] : [];
  }
  if (typeof repeat !== "object" || repeat === null) return [];
  let basePath: string | undefined;
  try {
    basePath = resolveRepeatStatePath(repeat.statePath, context.repeatBasePath);
  } catch {
    return [];
  }
  if (!basePath) return [];
  const split = safeSplitRepeatVisibility(raw.visible);
  if (
    split.container !== undefined &&
    !safeEvaluateVisibility(split.container, visible)
  )
    return [];
  const items = getByPath(state, basePath);
  if (!Array.isArray(items)) return [];
  if (
    items.length > MAX_RENDER_NODES ||
    Object.keys(items).length !== items.length
  ) {
    budget.exceeded = true;
    return [];
  }
  const used = new Set<string>();
  const nodes: ResolvedNode[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (budget.exceeded || budget.remaining <= 0) {
      budget.exceeded = true;
      return [];
    }
    budget.remaining -= 1;
    const item = items[index];
    const itemBasePath = resolveRepeatItemStatePath(basePath, index);
    if (
      split.itemFilter !== undefined &&
      !safeEvaluateVisibility(split.itemFilter, {
        stateModel: state,
        repeatItem: item,
        repeatIndex: index,
        repeatBasePath: itemBasePath,
      })
    )
      continue;
    const suffix = repeatKeyOf(item, repeat.key, index, used);
    const node = buildNode(
      spec,
      state,
      key,
      raw,
      trail,
      {
        repeatItem: item,
        repeatIndex: index,
        repeatBasePath: itemBasePath,
        repeatSuffix: context.repeatSuffix
          ? `${context.repeatSuffix}-${suffix}`
          : suffix,
      },
      budget,
    );
    if (node) nodes.push(node);
  }
  return nodes;
}
function resolveTree(
  session: TuiSession,
  budget: ExpansionBudget,
): {
  readonly roots: ResolvedNode[];
  readonly exceeded: boolean;
} {
  const spec = session.spec;
  if (!spec || !spec.root || !spec.elements[spec.root]) {
    return { roots: [], exceeded: budget.exceeded };
  }
  const roots = resolveNodeList(
    spec,
    session.state,
    spec.root,
    [],
    { repeatSuffix: "" },
    budget,
  );
  return { roots: budget.exceeded ? [] : roots, exceeded: budget.exceeded };
}
function fallbackRenderer(ctx: ComponentRenderContext): void {
  const flow = ctx.node.children.filter((child) => child.type !== "Dialog");
  if (flow.length > 0) {
    const rects = split(
      ctx.rect,
      "rows",
      flow.map((child) =>
        typeof child.props.size === "number" &&
        Number.isInteger(child.props.size) &&
        child.props.size !== 0
          ? child.props.size
          : -1,
      ),
      0,
    );
    flow.forEach((child, index) => {
      const rect = rects[index];
      if (rect) ctx.renderNode(child, rect);
    });
  }
  for (const child of ctx.node.children)
    if (child.type === "Dialog") ctx.renderNode(child, ZERO_RECT);
}
function createContext(
  frame: Frame,
  session: TuiSession,
  node: ResolvedNode,
  rect: Rect,
  components: ComponentRegistry,
  registerDialog: (node: ResolvedNode) => void,
): ComponentRenderContext {
  return {
    frame,
    rect,
    node,
    session,
    components,
    renderNode: (child, childRect) =>
      renderNode(frame, session, child, childRect, components, registerDialog),
    readBinding: (name) => {
      const path = node.bindings?.[name];
      return path ? session.getValue(path) : undefined;
    },
    writeBinding: (name, value) => {
      const path = node.bindings?.[name];
      if (path) session.setValue(path, value);
    },
    emit: (event) => {
      const binding = node.on?.[event];
      if (!binding) return;
      void session
        .trigger(binding, {
          item: node.repeatContext?.item,
          index: node.repeatContext?.index,
          basePath: node.repeatContext?.basePath,
        } satisfies TriggerContext)
        .catch(() => {});
    },
    registerDialog,
  };
}
function registerZeroRectDialogs(
  node: ResolvedNode,
  registerDialog: (node: ResolvedNode) => void,
): void {
  if (node.type === "Dialog") {
    registerDialog(node);
    return;
  }
  if (node.type !== "Stack") return;
  for (const child of node.children) {
    registerZeroRectDialogs(child, registerDialog);
  }
}
function renderNode(
  frame: Frame,
  session: TuiSession,
  node: ResolvedNode,
  rect: Rect,
  components: ComponentRegistry,
  registerDialog: (node: ResolvedNode) => void,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) {
    registerZeroRectDialogs(node, registerDialog);
    return;
  }
  (components[node.type] ?? fallbackRenderer)(
    createContext(frame, session, node, rect, components, registerDialog),
  );
}
function resolveConfirmationRect(
  frameRect: Rect,
  message: string,
): Rect | undefined {
  const width = Math.min(
    Math.max(0, frameRect.columns - 2),
    Math.max(36, Math.min(64, Math.floor(frameRect.columns * 0.65))),
  );
  const lines = wrapTextLines(message, true, Math.max(1, width - 4));
  const rect = resolveDialogRect(
    frameRect,
    width,
    Math.min(Math.max(0, frameRect.rows - 2), Math.max(7, lines.length + 5)),
  );
  if (rect.columns >= 5 && rect.rows >= 4) return rect;
}
function renderPendingConfirmation(
  frame: Frame,
  session: TuiSession,
  rect: Rect,
): void {
  const pending = session.pendingConfirmation;
  if (!pending) return;
  const button =
    (id: string, label: string, tone: string, onPress: () => void) =>
    (area: Rect) =>
      Button.Root(frame, { id, label, tone, onPress }, (part) =>
        Button.Face(part, area),
      );
  Dialog.Root(
    frame,
    {
      id: "__confirm__",
      open: true,
      title: pending.title,
      dismissible: true,
      onOpenChange: (open) => {
        if (!open) session.dispatch({ type: "confirm.cancel" });
      },
    },
    (root) => {
      Dialog.Content(root, rect, (content) => {
        const [message, actions] = split(
          inset(content.rect, [0, 1]),
          "rows",
          [-1, 1],
          1,
        );
        if (message && message.columns > 0 && message.rows > 0) {
          wrapTextLines(pending.message, true, message.columns)
            .slice(0, message.rows)
            .forEach((line, row) =>
              text(frame, message.x, message.y + row, line, 0, message),
            );
        }
        if (!actions || actions.columns <= 0 || actions.rows <= 0) return;
        const [accept, cancel] = split(
          actions,
          "columns",
          [
            Math.max(4, widthOf(pending.confirmLabel) + 4),
            Math.max(4, widthOf(pending.cancelLabel) + 4),
          ],
          2,
        );
        if (accept && accept.columns > 0 && accept.rows > 0)
          button(
            "__confirm_accept__",
            pending.confirmLabel,
            pending.variant === "danger" ? "destructive" : "primary",
            () => session.dispatch({ type: "confirm.accept" }),
          )(accept);
        if (cancel && cancel.columns > 0 && cancel.rows > 0)
          button("__confirm_cancel__", pending.cancelLabel, "muted", () =>
            session.dispatch({ type: "confirm.cancel" }),
          )(cancel);
      });
    },
  );
}
function renderError(frame: Frame, message: string): void {
  const width = Math.min(
    Math.max(1, frame.rect.columns - 2),
    Math.max(24, Math.floor(frame.rect.columns * 0.75)),
  );
  const wrapped = wrapTextLines(message, true, Math.max(1, width - 4));
  const rect = center(
    frame.rect,
    Math.max(1, width),
    Math.min(Math.max(1, frame.rect.rows - 2), Math.max(5, wrapped.length + 2)),
  );
  const style = frame.styles.style(frame.theme.destructive);
  const inner = drawBox(frame.cells, rect, {
    border: "single",
    style,
    title: "Error",
    titleStyle: style,
  });
  wrapped
    .slice(0, inner.rows)
    .forEach((line, index) =>
      text(
        frame,
        inner.x + 1,
        inner.y + index,
        line,
        frame.theme.destructive,
        inner,
      ),
    );
}
function renderRoots(
  frame: Frame,
  session: TuiSession,
  roots: readonly ResolvedNode[],
  components: ComponentRegistry,
  registerDialog: (node: ResolvedNode) => void,
  streaming: boolean,
): void {
  if (roots.length === 0) {
    if (streaming)
      text(
        frame,
        frame.rect.x,
        frame.rect.y,
        "Loading...",
        frame.theme.muted,
        frame.rect,
      );
    return;
  }
  if (roots.length === 1) {
    const root = roots[0];
    if (root)
      renderNode(frame, session, root, frame.rect, components, registerDialog);
    return;
  }
  const flow = roots.filter((node) => node.type !== "Dialog");
  const rects = allocateRects(frame, frame.rect, flow, "vertical", 0);
  flow.forEach((node, index) => {
    const rect = rects[index];
    if (rect)
      renderNode(frame, session, node, rect, components, registerDialog);
  });
  for (const node of roots) {
    if (node.type === "Dialog")
      renderNode(frame, session, node, ZERO_RECT, components, registerDialog);
  }
}
function modalRefs(
  frame: Frame,
  from: number,
  extra?: string,
): ReadonlySet<string> {
  const refs = new Set(frame.agents.slice(from).map((entry) => entry.ref));
  if (extra) refs.add(extra);
  return refs;
}
function activeChildrenOf(
  session: TuiSession,
  node: ResolvedNode,
): readonly ResolvedNode[] {
  if (node.type === "Tabs") {
    const active = resolveActiveTabChild(session, node);
    return active ? [active] : [];
  }
  return node.children;
}
function collectNestedDialogs(
  session: TuiSession,
  parent: ResolvedNode,
  register: (node: ResolvedNode) => Rect | undefined,
): void {
  for (const child of activeChildrenOf(session, parent)) {
    if (child.type !== "Dialog" || register(child)) {
      collectNestedDialogs(session, child, register);
    }
  }
}
function hasVisibleModal(
  session: TuiSession,
  nodes: readonly ResolvedNode[],
  modalRect: (node: ResolvedNode) => Rect | undefined,
): boolean {
  return nodes.some((node) =>
    node.type === "Dialog"
      ? modalRect(node) !== undefined
      : hasVisibleModal(session, activeChildrenOf(session, node), modalRect),
  );
}
function guardModalFrame(frame: Frame, activeRefs: ReadonlySet<string>): void {
  frame.focusables = frame.focusables.filter((item) => item.trapped);
  for (const entry of frame.agents) {
    if (activeRefs.has(entry.ref)) continue;
    const original = entry.describe;
    entry.describe = () => {
      const desc = original();
      const blocked: Record<string, (args: readonly string[]) => string> = {};
      for (const action of Object.keys(desc.actions)) {
        blocked[action] = () => "refused: blocked by open modal";
      }
      return { ...desc, actions: blocked };
    };
  }
}
/** Render a TUI session into the current `tui` frame. */
export function renderSession(
  frame: Frame,
  session: TuiSession,
  components?: ComponentRegistry,
): void {
  const registry = mergeComponents(components);
  const tracker = trackerFor(session);
  installSecretAgentRedaction(frame, session);
  const budget: ExpansionBudget = {
    remaining: MAX_RENDER_NODES,
    work: MAX_PROP_WORK,
    exceeded: false,
  };
  if (session.spec) syncReadOnlyDialogs(session, session.spec, budget);
  if (budget.exceeded) {
    renderError(frame, "Spec exceeds maximum render complexity.");
    return;
  }
  const activeDialogs = new Map<ResolvedNode, Rect | undefined>();
  const modalRect = (node: ResolvedNode) =>
    resolveOpenDialogRect(frame.rect, session, node);
  const registerDialog = (node: ResolvedNode) => {
    if (!activeDialogs.has(node)) activeDialogs.set(node, modalRect(node));
    return activeDialogs.get(node);
  };
  const phase = session.status.phase;
  const resolved =
    phase !== "error" && phase !== "idle"
      ? resolveTree(session, budget)
      : { roots: [], exceeded: false };
  if (resolved.exceeded) {
    renderError(frame, "Spec exceeds maximum render complexity.");
    return;
  }
  const roots = resolved.roots;
  const pending = session.pendingConfirmation;
  const confirmRect = pending
    ? resolveConfirmationRect(frame.rect, pending.message)
    : undefined;
  if (
    tracker.hadTrap &&
    tracker.savedFocus &&
    !confirmRect &&
    !hasVisibleModal(session, roots, modalRect)
  ) {
    frame.focused = tracker.savedFocus;
  }
  if (phase === "error") renderError(frame, session.status.message);
  else if (phase !== "idle") {
    renderRoots(
      frame,
      session,
      roots,
      registry,
      registerDialog,
      phase === "streaming",
    );
  }
  const flowFocusables = new Set(frame.focusables.map((entry) => entry.id));
  let top: { node: ResolvedNode; rect: Rect } | undefined;
  for (const [node, rect] of activeDialogs) {
    if (!rect) continue;
    collectNestedDialogs(session, node, registerDialog);
    if (!confirmRect) top = { node, rect };
  }
  for (const dialog of activeDialogs.keys()) {
    if (dialog === top?.node) continue;
    renderDialogOverlay(
      createContext(
        frame,
        session,
        dialog,
        frame.rect,
        registry,
        registerDialog,
      ),
    );
  }
  if (top) {
    const before = frame.agents.length;
    renderDialogOverlay(
      createContext(
        frame,
        session,
        top.node,
        frame.rect,
        registry,
        registerDialog,
      ),
      top.rect,
    );
    const refs = modalRefs(frame, before, top.node.id);
    tracker.activeModalRefs = refs;
    guardModalFrame(frame, refs);
  } else if (confirmRect) {
    const before = frame.agents.length;
    renderPendingConfirmation(frame, session, confirmRect);
    const refs = modalRefs(frame, before);
    tracker.activeModalRefs = refs;
    guardModalFrame(frame, refs);
  } else tracker.activeModalRefs = null;
  for (const entry of frame.agents) {
    if (entry.secret) tracker.secretRefs.add(entry.ref);
  }
  if (frame.trapIds.length > 0) {
    if (
      !tracker.hadTrap &&
      frame.focused &&
      flowFocusables.has(frame.focused)
    ) {
      tracker.savedFocus = frame.focused;
    }
    tracker.hadTrap = true;
    return;
  }
  if (
    tracker.hadTrap &&
    tracker.savedFocus &&
    flowFocusables.has(tracker.savedFocus) &&
    frame.focused !== tracker.savedFocus
  ) {
    frame.focused = tracker.savedFocus;
    frame.redraw();
  }
  if (frame.focused && flowFocusables.has(frame.focused))
    tracker.savedFocus = frame.focused;
  tracker.hadTrap = false;
}
/** Run an interactive terminal app backed by a json-render TUI session. */
export function runTui(options: RunTuiOptions = {}): RunningTui {
  const { components, ...rest } = options;
  const session = createSession(rest);
  const tui = runApp({
    ...rest,
    view: (frame) => renderSession(frame, session, components),
  });
  const unsubscribe = session.subscribe(() => {
    if (session.status.phase === "closed") tui.stop();
    else tui.redraw();
  });
  void tui.done().then((code) => {
    unsubscribe();
    if (session.status.phase !== "closed")
      session.dispatch({ type: "exit", exitCode: code });
  });
  if (session.status.phase === "closed") tui.stop();
  return {
    session,
    tui,
    consumeStream: (stream) => session.consumeStream(stream),
    stop(result?: unknown, exitCode = 0): void {
      session.dispatch({ type: "exit", exitCode, result });
      tui.stop();
    },
    async done(): Promise<SessionOutcome> {
      const exitCode = await tui.done();
      return (
        session.outcome ?? { exitCode, result: undefined, state: session.state }
      );
    },
  };
}
/** Run an in-memory headless TUI session for deterministic testing and `tui/agent` driving. */
export function createTestTui(options: TestTuiOptions = {}): TestTui {
  const { components, columns, rows, graphics, ...rest } = options;
  const session = createSession(rest);
  const tui = createTestApp({
    ...rest,
    columns: columns ?? 80,
    rows: rows ?? 24,
    ...(graphics !== undefined ? { graphics } : {}),
    view: (frame) => renderSession(frame, session, components),
  });
  session.subscribe(() => {
    tui.frame.redraw();
    tui.settle();
  });
  return {
    session,
    tui,
    agent(agentOptions) {
      const inner = createAgent(tui, agentOptions);
      const tracker = trackerFor(session);
      return {
        snapshot: () => inner.snapshot(),
        act: (input) => {
          const before = new Set(tracker.secretRefs);
          const result = inner.act(input);
          return {
            ...result,
            changes: result.changes.map((change) =>
              before.has(change.ref) || tracker.secretRefs.has(change.ref)
                ? { ...change, value: REDACTED }
                : change,
            ),
          };
        },
      };
    },
    press: tui.press,
    type: tui.type,
    click: tui.click,
    screen: tui.screen,
    find: tui.find,
    focused: tui.focused,
    resize: tui.resize,
    settle: tui.settle,
    consumeStream: (stream) => session.consumeStream(stream),
  };
}
