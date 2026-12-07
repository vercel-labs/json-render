import {
  CheckboxGroup,
  Dialog,
  Input,
  Listbox,
  ScrollArea,
  Table,
  Tabs,
  Textarea,
  clusterAt,
  clusterEnd,
  clusterWidth,
  createCanvas,
  createChart,
  definePrimitive,
  drawBox,
  drawCanvas,
  drawLines,
  drawMeter,
  drawSparkline,
  inset,
  mergeStyles,
  paint,
  split,
  text,
  widthOf,
  type CanvasMode,
  type ChangeDetails,
  type Frame,
  type Key,
  type Part,
  type PartFunction,
  type Rect,
  type RootFunction,
  type RootProps,
  type StyleInput,
  type TableColumn,
  type TableRow,
} from "tui";
import {
  getByPath,
  resolvePropValue,
  type PropResolutionContext,
  type Spec,
} from "@json-render/core";
import type { TuiSession } from "./machine";
import {
  allocateRects,
  flowChildren,
  getMarkdownLines,
  parseHexColor,
  resolveDialogRect,
  resolveScrollContent,
  resolveStackBox,
  resolveStyle,
  wrapTextLines,
  type ResolvedNode,
} from "./layout";
/** Context passed to each component renderer. */
export interface ComponentRenderContext {
  readonly frame: Frame;
  readonly rect: Rect;
  readonly node: ResolvedNode;
  readonly session: TuiSession;
  readonly components: ComponentRegistry;
  readonly renderNode: (node: ResolvedNode, rect: Rect) => void;
  readonly readBinding: (name: string) => unknown;
  readonly writeBinding: (name: string, value: unknown) => void;
  readonly emit: (event: string) => void;
  readonly registerDialog: (node: ResolvedNode) => void;
}
/** Function that draws one resolved node into a target rect. */
export type ComponentRenderer = (ctx: ComponentRenderContext) => void;
/** Map of catalog component names to TUI renderers. */
export type ComponentRegistry = Record<string, ComponentRenderer>;
/** Props for the custom focusable and agent-accessible Button primitive. */
export interface ButtonProps extends RootProps {
  label: string;
  tone?: string;
  disabled?: boolean;
  onPress?: (key: Key | null) => void;
}
type ButtonState = Record<string, never>;
type ButtonApi = Record<string, never>;
interface ButtonParts {
  readonly Root: RootFunction<ButtonState, ButtonApi, ButtonProps>;
  readonly Face: PartFunction<ButtonState, ButtonApi, ButtonProps>;
  readonly DisabledFace: PartFunction<ButtonState, ButtonApi, ButtonProps>;
}
/** Focusable button primitive with a non-focusable face for disabled buttons. */
const buttonPrimitive = definePrimitive<
  ButtonState,
  ButtonApi,
  ButtonProps,
  ButtonParts
>({
  name: "button",
  state: () => ({}),
  api: () => ({}),
  agent: (root) => ({
    state: {
      label: root.props.label ?? "",
      disabled: Boolean(root.props.disabled),
    },
    items: [],
    actions: {
      activate: () => {
        if (root.props.disabled) return "button is disabled";
        root.props.onPress?.(null);
        return "";
      },
    },
  }),
  slots: (slot, Root) => {
    const draw = (face: Part<ButtonState, ButtonApi, ButtonProps>) => {
      const theme = face.frame.theme;
      const content = `[ ${face.props.label} ]`;
      const base = resolveStyle(face.frame, { tone: face.props.tone });
      const style = face.props.disabled
        ? mergeStyles(base, theme.muted)
        : face.focused
          ? mergeStyles(base, theme.highlight)
          : base;
      const { x, y, columns } = face.rect;
      const width = widthOf(content);
      const start = columns > width ? x + Math.floor((columns - width) / 2) : x;
      text(face.frame, start, y, content, style, face.rect);
    };
    const press = (
      key: Key,
      face: Part<ButtonState, ButtonApi, ButtonProps>,
    ) => {
      if (face.props.disabled || !key.alone) return false;
      if (key.name !== "enter" && !(key.name === "char" && key.text === " "))
        return false;
      face.props.onPress?.(key);
      return true;
    };
    const click = (
      key: Key,
      face: Part<ButtonState, ButtonApi, ButtonProps>,
    ) => {
      const mouse = key.mouse;
      if (
        face.props.disabled ||
        mouse?.action !== "press" ||
        mouse.button !== "left"
      )
        return false;
      face.props.onPress?.(key);
      return true;
    };
    const Face = slot("face", {
      focusable: true,
      keys: press,
      mouse: click,
      draw,
    });
    const DisabledFace = slot("face-disabled", { focusable: false, draw });
    return { Root, Face, DisabledFace };
  },
});
/** Focusable button primitive with a non-focusable face for disabled buttons. */
export const Button: ButtonParts = {
  Root: buttonPrimitive.Root,
  DisabledFace: buttonPrimitive.DisabledFace,
  Face: (root, rect, body, item) =>
    root.props.disabled
      ? buttonPrimitive.DisabledFace(root, rect, body, item)
      : buttonPrimitive.Face(root, rect, body, item),
};
const ZERO_RECT: Rect = { x: 0, y: 0, columns: 0, rows: 0 };
const asString = (value: unknown): string =>
  typeof value === "string" ? value : "";
const asOptional = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const asBoolean = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;
const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const MAX_PROP_ARRAY = 10_000;
function boundedArray(
  value: unknown,
  max = MAX_PROP_ARRAY,
): readonly unknown[] | undefined {
  if (!Array.isArray(value) || value.length > max) return undefined;
  if (Object.keys(value).length !== value.length) return undefined;
  return value;
}
const asStrings = (value: unknown): readonly string[] | undefined => {
  const arr = boundedArray(value);
  return arr && arr.every((item) => typeof item === "string")
    ? (arr as readonly string[])
    : undefined;
};
function rootProps(node: ResolvedNode): RootProps {
  return {
    id: node.id,
    label: typeof node.props.label === "string" ? node.props.label : undefined,
    agent:
      node.props.agent === "secret" || node.props.agent === "hidden"
        ? node.props.agent
        : undefined,
  };
}
function asItems(
  value: unknown,
): readonly { value: string; label: string }[] | undefined {
  const arr = boundedArray(value);
  if (!arr) return undefined;
  const items = arr.filter(
    (item): item is { value: string; label: string } =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as Record<string, unknown>).value === "string" &&
      typeof (item as Record<string, unknown>).label === "string",
  );
  return items.length === arr.length ? items : undefined;
}
function asScalarText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return "";
}
function asTableColumns(value: unknown): readonly TableColumn[] | undefined {
  const arr = boundedArray(value);
  if (!arr) return undefined;
  const columns: TableColumn[] = [];
  for (const item of arr) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const label = asScalarText(record.label);
    const width = asNumber(record.width);
    const align =
      record.align === "left" || record.align === "right"
        ? record.align
        : undefined;
    columns.push({
      label,
      ...(width !== undefined ? { width } : {}),
      ...(align ? { align } : {}),
    });
  }
  return columns.length > 0 ? columns : undefined;
}
function asTableRows(value: unknown): readonly TableRow[] | undefined {
  const arr = boundedArray(value);
  if (!arr) return undefined;
  const rows: TableRow[] = [];
  for (const item of arr) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const rawCells = boundedArray(record.cells);
    const cells = rawCells ? rawCells.map(asScalarText) : [];
    rows.push({ value: asScalarText(record.value), cells });
  }
  return rows;
}
function toneStyle(frame: Frame, value: unknown): StyleInput | undefined {
  return typeof value === "string"
    ? resolveStyle(frame, { tone: value })
    : undefined;
}
interface DialogTracking {
  lastSourceOpen: boolean;
  dismissed: boolean;
  elementKey: string;
  repeatBasePath?: string;
  repeatIndex?: number;
}
const dialogTracking = new WeakMap<TuiSession, Map<string, DialogTracking>>();
const uncontrolledDialogs = new WeakMap<TuiSession, Map<string, boolean>>();
const activeTabValues = new WeakMap<TuiSession, Map<string, string>>();
const pendingSecretChanges = new WeakMap<TuiSession, Map<string, number>>();
/** Track secret component agent edits whose target may disappear before redaction. */
export function secretChangesFor(session: TuiSession): Map<string, number> {
  let map = pendingSecretChanges.get(session);
  if (!map) {
    map = new Map<string, number>();
    pendingSecretChanges.set(session, map);
  }
  return map;
}
function noteSecretAgentChange(
  ctx: ComponentRenderContext,
  details: ChangeDetails,
): void {
  if (details.source !== "agent" || ctx.node.props.agent !== "secret") return;
  const map = secretChangesFor(ctx.session);
  map.set(ctx.node.id, (map.get(ctx.node.id) ?? 0) + 1);
}
function tabValuesFor(session: TuiSession): Map<string, string> {
  let map = activeTabValues.get(session);
  if (!map) {
    map = new Map<string, string>();
    activeTabValues.set(session, map);
  }
  return map;
}
/** Resolve the currently active child node of a Tabs element. */
export function resolveActiveTabChild(
  session: TuiSession,
  node: ResolvedNode,
  overrideValue?: string,
): ResolvedNode | undefined {
  const items = asItems(node.props.items) ?? [];
  if (items.length === 0) return undefined;
  const boundPath = node.bindings?.value;
  const rawActive =
    overrideValue ??
    (boundPath
      ? asOptional(session.getValue(boundPath))
      : node.dynamicProps?.has("value")
        ? asOptional(node.props.value)
        : (tabValuesFor(session).get(node.id) ?? asOptional(node.props.value)));
  const active =
    rawActive && items.some((item) => item.value === rawActive)
      ? rawActive
      : (items[0]?.value ?? "");
  const matched = node.children.find(
    (child) => child.key === active || asString(child.props.tab) === active,
  );
  if (matched) return matched;
  const index = items.findIndex((item) => item.value === active);
  if (index < 0) return undefined;
  const rawChildren = session.spec?.elements[node.key]?.children;
  const declaredKey = Array.isArray(rawChildren)
    ? rawChildren[index]
    : undefined;
  if (typeof declaredKey !== "string") return undefined;
  const candidate = node.children.find((child) => child.key === declaredKey);
  if (!candidate) return undefined;
  const explicitTab = asString(candidate.props.tab);
  if (explicitTab && explicitTab !== active) return undefined;
  if (
    items.some((item) => item.value === candidate.key && item.value !== active)
  ) {
    return undefined;
  }
  return candidate;
}
function trackingFor(session: TuiSession): Map<string, DialogTracking> {
  let map = dialogTracking.get(session);
  if (!map) {
    map = new Map<string, DialogTracking>();
    dialogTracking.set(session, map);
  }
  return map;
}
function uncontrolledFor(session: TuiSession): Map<string, boolean> {
  let map = uncontrolledDialogs.get(session);
  if (!map) {
    map = new Map<string, boolean>();
    uncontrolledDialogs.set(session, map);
  }
  return map;
}
const MAX_PROP_DEPTH = 32;

export interface ValueWorkBudget {
  work: number;
  exceeded: boolean;
}

/** Validate a prop or condition value graph against shared work, depth, cycle, and sparse-array limits. */
export function inspectValueGraph(
  value: unknown,
  budget: ValueWorkBudget,
  depth = 0,
  ancestors = new Set<object>(),
): boolean {
  if (budget.exceeded || budget.work <= 0 || depth > MAX_PROP_DEPTH) {
    budget.exceeded = true;
    return false;
  }
  budget.work -= 1;
  if (value === null || typeof value !== "object") return true;
  if (ancestors.has(value)) {
    budget.exceeded = true;
    return false;
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (
        value.length > MAX_PROP_ARRAY ||
        Object.keys(value).length !== value.length
      ) {
        budget.exceeded = true;
        return false;
      }
      for (let index = 0; index < value.length; index += 1) {
        if (!inspectValueGraph(value[index], budget, depth + 1, ancestors)) {
          return false;
        }
      }
      return true;
    }
    for (const child of Object.values(value as Record<string, unknown>)) {
      if (!inspectValueGraph(child, budget, depth + 1, ancestors)) {
        return false;
      }
    }
    return true;
  } finally {
    ancestors.delete(value);
  }
}

export function hasDynamicExpression(
  value: unknown,
  budget: ValueWorkBudget,
  depth = 0,
  ancestors = new Set<object>(),
): boolean {
  if (budget.exceeded || budget.work <= 0 || depth > MAX_PROP_DEPTH) {
    budget.exceeded = true;
    return false;
  }
  budget.work -= 1;
  if (typeof value !== "object" || value === null) return false;
  if (ancestors.has(value)) {
    budget.exceeded = true;
    return false;
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (
        value.length > MAX_PROP_ARRAY ||
        Object.keys(value).length !== value.length
      ) {
        budget.exceeded = true;
        return false;
      }
      for (let index = 0; index < value.length; index += 1) {
        if (hasDynamicExpression(value[index], budget, depth + 1, ancestors)) {
          return true;
        }
        if (budget.exceeded) return false;
      }
      return false;
    }
    for (const [key, child] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (key.startsWith("$")) return true;
      if (hasDynamicExpression(child, budget, depth + 1, ancestors)) {
        return true;
      }
      if (budget.exceeded) return false;
    }
    return false;
  } finally {
    ancestors.delete(value);
  }
}
function isBindExpression(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    ("$bindState" in value || "$bindItem" in value)
  );
}
function isReadOnlyDialog(node: ResolvedNode): boolean {
  return (
    Boolean(node.dynamicProps?.has("open")) && node.bindings?.open === undefined
  );
}
function isUncontrolledDialog(node: ResolvedNode): boolean {
  return !node.bindings?.open && !node.dynamicProps?.has("open");
}
/** Resolve a single prop expression, failing closed on malformed conditions. */
export function safeResolveProp(
  value: unknown,
  ctx: PropResolutionContext,
): unknown {
  try {
    return resolvePropValue(value, ctx);
  } catch {
    return undefined;
  }
}
/** Track read-only dynamic dialog transitions even while the dialog is hidden. */
export function syncReadOnlyDialogs(
  session: TuiSession,
  spec: Spec,
  budget: ValueWorkBudget,
): void {
  const map = trackingFor(session);
  for (const [id, entry] of map) {
    if (budget.exceeded) return;
    const element = spec.elements[entry.elementKey];
    if (
      !element ||
      typeof element !== "object" ||
      element.type !== "Dialog" ||
      !element.props ||
      typeof element.props !== "object" ||
      isBindExpression(element.props.open)
    ) {
      map.delete(id);
      continue;
    }
    if (!inspectValueGraph(element.props.open, budget)) return;
    if (!hasDynamicExpression(element.props.open, budget) || budget.exceeded) {
      map.delete(id);
      continue;
    }
    const sourceOpen =
      safeResolveProp(element.props.open, {
        stateModel: session.state,
        ...(entry.repeatBasePath !== undefined
          ? {
              repeatItem: getByPath(session.state, entry.repeatBasePath),
              repeatIndex: entry.repeatIndex,
              repeatBasePath: entry.repeatBasePath,
            }
          : {}),
      }) === true;
    if (entry.lastSourceOpen !== sourceOpen) {
      entry.lastSourceOpen = sourceOpen;
      entry.dismissed = false;
    }
  }
}
/** Whether a resolved dialog is logically open, accounting for local or read-only dismissal. */
function isDialogOpen(session: TuiSession, node: ResolvedNode): boolean {
  if (isUncontrolledDialog(node)) {
    const map = uncontrolledFor(session);
    const local = map.get(node.id);
    return local !== undefined ? local : node.props.open === true;
  }
  const sourceOpen = node.props.open === true;
  if (!isReadOnlyDialog(node)) return sourceOpen;
  const entry = trackingFor(session).get(node.id);
  if (entry) {
    entry.elementKey = node.key;
    entry.repeatBasePath = node.repeatContext?.basePath;
    entry.repeatIndex = node.repeatContext?.index;
    if (entry.lastSourceOpen !== sourceOpen) {
      entry.lastSourceOpen = sourceOpen;
      entry.dismissed = false;
    }
  }
  return sourceOpen && !(entry?.dismissed ?? false);
}
function controlledProp<T>(
  ctx: ComponentRenderContext,
  name: string,
  coerce: (value: unknown) => T | undefined,
): { readonly controlled: T | undefined; readonly initial: T | undefined } {
  if (ctx.node.bindings?.[name])
    return { controlled: coerce(ctx.readBinding(name)), initial: undefined };
  if (ctx.node.dynamicProps?.has(name))
    return { controlled: coerce(ctx.node.props[name]), initial: undefined };
  return { controlled: undefined, initial: coerce(ctx.node.props[name]) };
}
function renderChildList(
  ctx: ComponentRenderContext,
  nodes: readonly ResolvedNode[],
  rect: Rect,
  direction: "vertical" | "horizontal",
  gap: number,
): void {
  const flow = flowChildren(nodes);
  const rects = allocateRects(ctx.frame, rect, flow, direction, gap);
  flow.forEach((child, index) => {
    const childRect = rects[index];
    if (childRect) ctx.renderNode(child, childRect);
  });
  for (const child of nodes)
    if (child.type === "Dialog") ctx.renderNode(child, ZERO_RECT);
}
function renderLabelledBody(
  ctx: ComponentRenderContext,
  label: string,
  body: (rect: Rect) => void,
): void {
  const { frame, rect } = ctx;
  if (rect.columns <= 0 || rect.rows <= 0) return;
  if (!label || rect.rows < 2) return body(rect);
  text(frame, rect.x, rect.y, label, frame.theme.muted, rect);
  body({
    x: rect.x,
    y: rect.y + 1,
    columns: rect.columns,
    rows: rect.rows - 1,
  });
}
const MAX_HIGHLIGHT_QUERY = 256;
function asciiLowerCode(code: number): number {
  return code >= 0x41 && code <= 0x5a ? code + 0x20 : code;
}
function buildKmpTable(query: string, caseSensitive: boolean): Int32Array {
  const lps = new Int32Array(query.length);
  let length = 0;
  for (let index = 1; index < query.length; index += 1) {
    const cur = caseSensitive
      ? query.charCodeAt(index)
      : asciiLowerCode(query.charCodeAt(index));
    while (
      length > 0 &&
      (caseSensitive
        ? query.charCodeAt(length)
        : asciiLowerCode(query.charCodeAt(length))) !== cur
    ) {
      length = lps[length - 1]!;
    }
    if (
      (caseSensitive
        ? query.charCodeAt(length)
        : asciiLowerCode(query.charCodeAt(length))) === cur
    ) {
      length += 1;
      lps[index] = length;
    }
  }
  return lps;
}
function findLinearMatch(
  haystack: string,
  query: string,
  caseSensitive: boolean,
  lps: Int32Array,
  from: number,
): number {
  const m = query.length;
  let j = 0;
  for (let i = Math.max(0, from); i < haystack.length; i += 1) {
    const ch = caseSensitive
      ? haystack.charCodeAt(i)
      : asciiLowerCode(haystack.charCodeAt(i));
    while (
      j > 0 &&
      (caseSensitive
        ? query.charCodeAt(j)
        : asciiLowerCode(query.charCodeAt(j))) !== ch
    ) {
      j = lps[j - 1]!;
    }
    if (
      (caseSensitive
        ? query.charCodeAt(j)
        : asciiLowerCode(query.charCodeAt(j))) === ch
    ) {
      j += 1;
      if (j === m) return i - m + 1;
    }
  }
  return -1;
}
function renderTextLine(
  frame: Frame,
  x: number,
  y: number,
  value: string,
  style: StyleInput | number | undefined,
  clip: Rect,
  query: string,
): void {
  text(frame, x, y, value, style, clip);
  if (!query || query.length > MAX_HIGHLIGHT_QUERY) return;
  const cells = frame.cells;
  if (y < clip.y || y >= clip.y + clip.rows || y < 0 || y >= cells.rows) return;
  const end = Math.min(cells.columns, clip.x + clip.columns);
  const left = Math.max(x, clip.x);
  if (left >= end) return;
  const spans: Array<{ index: number; column: number; width: number }> = [];
  let column = left;
  let visibleEnd = 0;
  while (visibleEnd < value.length && column < end) {
    const packed = clusterAt(value, visibleEnd);
    const next = clusterEnd(packed);
    const width = clusterWidth(packed);
    spans.push({ index: visibleEnd, column, width });
    column += width;
    visibleEnd = next;
  }
  if (visibleEnd === 0) return;
  const haystack = value.slice(
    0,
    Math.min(value.length, visibleEnd + query.length - 1),
  );
  const caseSensitive = /[A-Z]/.test(query);
  const lps = buildKmpTable(query, caseSensitive);
  let start = findLinearMatch(haystack, query, caseSensitive, lps, 0);
  if (start < 0) return;
  const matchId = frame.styles.style(frame.theme.match);
  const rowStart = y * cells.columns;
  for (const span of spans) {
    while (start >= 0 && span.index >= start + query.length) {
      start = findLinearMatch(haystack, query, caseSensitive, lps, span.index);
    }
    if (start < 0) break;
    if (span.index >= start) {
      for (
        let cell = span.column;
        cell < span.column + span.width && cell < end;
        cell += 1
      ) {
        if (cell >= 0) cells.styles[rowStart + cell] = matchId;
      }
    }
  }
}
function selectionRootProps<T extends string | readonly string[]>(
  ctx: ComponentRenderContext,
  props: Record<string, unknown>,
  coerce: (value: unknown) => T | undefined,
) {
  const value = controlledProp(ctx, "value", coerce);
  const highlighted = controlledProp(ctx, "highlighted", asOptional);
  return {
    ...rootProps(ctx.node),
    value: value.controlled,
    defaultValue: value.initial,
    highlighted: highlighted.controlled,
    defaultHighlighted: highlighted.initial,
    loop: asBoolean(props.loop),
    onValueChange: (next: T, details: ChangeDetails) => {
      ctx.writeBinding("value", next);
      ctx.emit("change");
      ctx.emit("select");
      noteSecretAgentChange(ctx, details);
    },
    onHighlight: (next: string, details: ChangeDetails) => {
      ctx.writeBinding("highlighted", next);
      ctx.emit("highlight");
      noteSecretAgentChange(ctx, details);
    },
  };
}
/** Standard component renderers covering all `tui` widgets and JSON-representable draw primitives. */
export const standardComponents = {
  Stack: (ctx) => {
    const props = ctx.node.props;
    const style = resolveStyle(ctx.frame, props);
    if (Object.keys(style).length > 0) paint(ctx.frame, ctx.rect, style);
    const box = resolveStackBox(props);
    const inner = box.hasBorder
      ? drawBox(ctx.frame.cells, ctx.rect, {
          border: box.border,
          style: ctx.frame.styles.style(ctx.frame.theme.border),
          title: box.title || undefined,
          titleStyle: ctx.frame.styles.style(ctx.frame.theme.heading),
        })
      : ctx.rect;
    renderChildList(
      ctx,
      ctx.node.children,
      inset(inner, box.padding),
      box.direction,
      box.gap,
    );
  },
  Text: (ctx) => {
    const props = ctx.node.props;
    const style = resolveStyle(ctx.frame, props);
    const query = asString(props.highlightQuery);
    wrapTextLines(
      asString(props.content),
      props.wrap !== false,
      ctx.rect.columns,
    )
      .slice(0, Math.max(0, ctx.rect.rows))
      .forEach((line, row) =>
        renderTextLine(
          ctx.frame,
          ctx.rect.x,
          ctx.rect.y + row,
          line,
          style,
          ctx.rect,
          query,
        ),
      );
  },
  Markdown: (ctx) =>
    drawLines(
      ctx.frame,
      ctx.rect,
      getMarkdownLines(
        ctx.frame,
        asString(ctx.node.props.content),
        ctx.rect.columns,
      ),
      0,
    ),
  Listbox: (ctx) => {
    const props = ctx.node.props;
    Listbox.Root(
      ctx.frame,
      {
        ...selectionRootProps(ctx, props, asOptional),
        items: asItems(props.items),
        activation:
          props.activation === "automatic" || props.activation === "manual"
            ? props.activation
            : undefined,
      },
      (root) =>
        renderLabelledBody(ctx, asString(props.label), (rect) =>
          Listbox.Content(root, rect),
        ),
    );
  },
  Table: (ctx) => {
    const props = ctx.node.props;
    Table.Root(
      ctx.frame,
      {
        ...selectionRootProps(ctx, props, asOptional),
        columns: asTableColumns(props.columns),
        rows: asTableRows(props.rows),
      },
      (root) =>
        renderLabelledBody(ctx, asString(props.label), (rect) =>
          Table.Content(root, rect),
        ),
    );
  },
  Dialog: (ctx) => ctx.registerDialog(ctx.node),
  Input: (ctx) => {
    const props = ctx.node.props;
    const value = controlledProp(ctx, "value", asOptional);
    Input.Root(
      ctx.frame,
      {
        ...rootProps(ctx.node),
        value: value.controlled,
        defaultValue: value.initial,
        placeholder: asString(props.placeholder),
        onValueChange: (next, details) => {
          ctx.writeBinding("value", next);
          ctx.emit("change");
          noteSecretAgentChange(ctx, details);
        },
        onSubmit: () => ctx.emit("submit"),
      },
      (root) =>
        renderLabelledBody(ctx, asString(props.label), (rect) =>
          Input.Field(root, rect),
        ),
    );
  },
  Textarea: (ctx) => {
    const props = ctx.node.props;
    const value = controlledProp(ctx, "value", asOptional);
    Textarea.Root(
      ctx.frame,
      {
        ...rootProps(ctx.node),
        value: value.controlled,
        defaultValue: value.initial,
        placeholder: asString(props.placeholder),
        submitShortcut:
          props.submitShortcut === "mod+enter" ||
          props.submitShortcut === "enter"
            ? props.submitShortcut
            : undefined,
        onValueChange: (next, details) => {
          ctx.writeBinding("value", next);
          ctx.emit("change");
          noteSecretAgentChange(ctx, details);
        },
        onSubmit: () => ctx.emit("submit"),
      },
      (root) =>
        renderLabelledBody(ctx, asString(props.label), (rect) =>
          Textarea.Field(root, rect),
        ),
    );
  },
  CheckboxGroup: (ctx) => {
    const props = ctx.node.props;
    CheckboxGroup.Root(
      ctx.frame,
      {
        ...selectionRootProps(ctx, props, asStrings),
        items: asItems(props.items),
        onSubmit: () => ctx.emit("submit"),
      },
      (root) =>
        renderLabelledBody(ctx, asString(props.label), (rect) =>
          CheckboxGroup.Content(root, rect),
        ),
    );
  },
  Tabs: (ctx) => {
    const props = ctx.node.props;
    const items = asItems(props.items) ?? [];
    const value = controlledProp(ctx, "value", asOptional);
    Tabs.Root(
      ctx.frame,
      {
        ...rootProps(ctx.node),
        items,
        value: value.controlled,
        defaultValue: value.initial,
        loop: asBoolean(props.loop),
        onValueChange: (next, details) => {
          ctx.writeBinding("value", next);
          ctx.emit("change");
          noteSecretAgentChange(ctx, details);
        },
      },
      (root) => {
        const [bar, panel] = split(ctx.rect, "rows", [1, -1], 0);
        if (bar && bar.columns > 0 && bar.rows > 0) Tabs.List(root, bar);
        if (items.length === 0 || !panel) return;
        const active = root.api.value();
        tabValuesFor(ctx.session).set(ctx.node.id, active);
        const child = resolveActiveTabChild(ctx.session, ctx.node, active);
        if (child) ctx.renderNode(child, panel);
      },
    );
  },
  ScrollArea: (ctx) => {
    const props = ctx.node.props;
    const content = resolveScrollContent(
      ctx.frame,
      props,
      Math.max(1, ctx.rect.columns - 1),
    );
    const offset = controlledProp(ctx, "offset", asNumber);
    ScrollArea.Root(
      ctx.frame,
      {
        ...rootProps(ctx.node),
        lines: content.kind === "plain" ? content.lines : undefined,
        total: content.lines.length,
        offset: offset.controlled,
        defaultOffset: offset.initial,
        stickToEnd:
          props.stickToEnd === undefined
            ? undefined
            : Boolean(props.stickToEnd),
        onOffsetChange: (next, details) => {
          ctx.writeBinding("offset", next);
          noteSecretAgentChange(ctx, details);
        },
      },
      (root) =>
        ScrollArea.Viewport(root, ctx.rect, (viewport) => {
          if (content.kind === "styled") {
            drawLines(
              viewport.frame,
              viewport.rect,
              content.lines,
              viewport.api.offset(),
            );
            return;
          }
          const start = viewport.api.offset();
          const query = asString(props.highlightQuery);
          const { x, y, rows } = viewport.rect;
          for (
            let row = 0;
            row < rows && start + row < content.lines.length;
            row += 1
          ) {
            renderTextLine(
              viewport.frame,
              x,
              y + row,
              content.lines[start + row] ?? "",
              viewport.style,
              viewport.rect,
              query,
            );
          }
        }),
    );
  },
  Button: (ctx) => {
    const props = ctx.node.props;
    const disabled = props.disabled === true;
    Button.Root(
      ctx.frame,
      {
        ...rootProps(ctx.node),
        label: asString(props.label),
        tone: asString(props.tone) || undefined,
        disabled,
        onPress: () => ctx.emit("press"),
      },
      (root) =>
        disabled
          ? Button.DisabledFace(root, ctx.rect)
          : Button.Face(root, ctx.rect),
    );
  },
  Meter: (ctx) => {
    const props = ctx.node.props;
    const style = toneStyle(ctx.frame, props.tone);
    const track = toneStyle(ctx.frame, props.trackTone);
    const size = asNumber(props.size);
    renderLabelledBody(ctx, asString(props.label), (rect) =>
      drawMeter(
        ctx.frame,
        size !== undefined && size > 1
          ? rect
          : { ...rect, rows: Math.min(1, rect.rows) },
        asNumber(props.value) ?? 0,
        { ...(style ? { style } : {}), ...(track ? { track } : {}) },
      ),
    );
  },
  Sparkline: (ctx) => {
    const props = ctx.node.props;
    const rawValues = boundedArray(props.values);
    const values = rawValues
      ? rawValues.filter((value): value is number => typeof value === "number")
      : [];
    const min = asNumber(props.min);
    const max = asNumber(props.max);
    const style = toneStyle(ctx.frame, props.tone);
    const size = asNumber(props.size);
    renderLabelledBody(ctx, asString(props.label), (rect) =>
      drawSparkline(
        ctx.frame,
        size !== undefined && size > 3
          ? rect
          : { ...rect, rows: Math.min(3, rect.rows) },
        values,
        {
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(style ? { style } : {}),
        },
      ),
    );
  },
  Chart: (ctx) => {
    const props = ctx.node.props;
    const rawSeries = boundedArray(props.series);
    const series = rawSeries
      ? rawSeries.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const record = item as Record<string, unknown>;
          const rawValues = boundedArray(record.values);
          const values = rawValues
            ? rawValues.filter(
                (value): value is number => typeof value === "number",
              )
            : [];
          if (values.length === 0) return [];
          const style = toneStyle(ctx.frame, record.tone);
          return [style ? { values, style } : { values }];
        })
      : [];
    const min = asNumber(props.min);
    const max = asNumber(props.max);
    createChart().draw(ctx.frame, ctx.rect, {
      series,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
    });
  },
  Canvas: (ctx) => {
    const props = ctx.node.props;
    const canvas = createCanvas(
      props.mode === "braille" ? "braille" : ("blocks" as CanvasMode),
    );
    canvas.resize(ctx.rect.columns, ctx.rect.rows);
    for (const shape of boundedArray(props.shapes) ?? []) {
      if (!shape || typeof shape !== "object") continue;
      const record = shape as Record<string, unknown>;
      const color = parseHexColor(
        typeof record.color === "string" || typeof record.color === "number"
          ? record.color
          : 0,
      );
      const x = asNumber(record.x) ?? 0;
      const y = asNumber(record.y) ?? 0;
      switch (record.kind) {
        case "point":
          canvas.set(x, y, color);
          break;
        case "line":
          canvas.line(
            asNumber(record.x0) ?? 0,
            asNumber(record.y0) ?? 0,
            asNumber(record.x1) ?? 0,
            asNumber(record.y1) ?? 0,
            color,
          );
          break;
        case "rect":
          canvas.rect(
            x,
            y,
            asNumber(record.width) ?? 0,
            asNumber(record.height) ?? 0,
            color,
          );
          break;
        case "circle":
          canvas.circle(x, y, asNumber(record.radius) ?? 0, color);
          break;
      }
    }
    drawCanvas(ctx.frame, ctx.rect, canvas);
  },
} satisfies ComponentRegistry;
/** Return the centered dialog rect if the dialog is open and has room to draw. */
export function resolveOpenDialogRect(
  frame: Rect,
  session: TuiSession,
  node: ResolvedNode,
): Rect | undefined {
  if (!isDialogOpen(session, node)) return;
  const rect = resolveDialogRect(
    frame,
    asNumber(node.props.width),
    asNumber(node.props.height),
  );
  const hasFlow = flowChildren(node.children).length > 0;
  const minColumns = hasFlow ? 5 : 2;
  const minRows = hasFlow ? 3 : 2;
  if (rect.columns >= minColumns && rect.rows >= minRows) return rect;
}
/** Mount a dialog for state and agents, trapping only when it is the top-most modal. */
export function renderDialogOverlay(
  ctx: ComponentRenderContext,
  rect?: Rect,
): void {
  const { frame, node, session } = ctx;
  const props = node.props;
  const readOnly = isReadOnlyDialog(node);
  Dialog.Root(
    frame,
    {
      ...rootProps(node),
      open: rect !== undefined,
      title: asString(props.title),
      dismissible:
        props.dismissible === undefined
          ? undefined
          : Boolean(props.dismissible),
      onOpenChange: (next, details) => {
        if (isUncontrolledDialog(node)) {
          uncontrolledFor(session).set(node.id, next);
          frame.redraw();
        } else if (readOnly) {
          const map = trackingFor(session);
          map.set(node.id, {
            lastSourceOpen: props.open === true,
            dismissed: !next,
            elementKey: node.key,
            repeatBasePath: node.repeatContext?.basePath,
            repeatIndex: node.repeatContext?.index,
          });
          frame.redraw();
        }
        ctx.writeBinding("open", next);
        ctx.emit(next ? "open" : "close");
        noteSecretAgentChange(ctx, details);
      },
    },
    (root) => {
      if (!rect) return;
      Dialog.Content(root, rect, (content) =>
        renderChildList(
          ctx,
          node.children,
          inset(content.rect, [0, 1]),
          "vertical",
          1,
        ),
      );
    },
  );
}
