import {
  center,
  createMarkdown,
  mergeStyles,
  split,
  widthOf,
  wrap,
  type Border,
  type Frame,
  type Line,
  type Rect,
  type StyleInput,
  type Styles,
  type Theme,
} from "tui";
import { sanitizeTerminalUrl, type ActionBinding } from "@json-render/core";
/** Resolved element data ready for immediate-mode TUI layout and rendering. */
export interface ResolvedNode {
  readonly key: string;
  readonly id: string;
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly bindings: Record<string, string> | undefined;
  readonly dynamicProps?: ReadonlySet<string>;
  readonly on: Record<string, ActionBinding | ActionBinding[]> | undefined;
  readonly children: readonly ResolvedNode[];
  readonly repeatContext?: {
    readonly item: unknown;
    readonly index: number;
    readonly basePath: string;
  };
}
/** Normalized scroll-area payload, either plain lines or pre-styled lines. */
export type ResolvedScrollContent =
  | { readonly kind: "plain"; readonly lines: readonly string[] }
  | { readonly kind: "styled"; readonly lines: readonly Line[] };
/** Stack layout chrome resolved once for both measurement and drawing. */
export interface StackBox {
  readonly direction: "vertical" | "horizontal";
  readonly gap: number;
  readonly padding: readonly [number, number];
  readonly border: Border | undefined;
  readonly title: string;
  readonly hasBorder: boolean;
}
const BORDERS = new Set(["rounded", "single", "double", "heavy"]);
const toCell = (value: unknown): number => {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) ? Math.max(0, number) : 0;
};
/** Resolve a Stack's direction, gap, padding, border, and title from raw props. */
export function resolveStackBox(props: Record<string, unknown>): StackBox {
  const border =
    typeof props.border === "string" && BORDERS.has(props.border)
      ? (props.border as Border)
      : undefined;
  const title = typeof props.title === "string" ? props.title : "";
  const padding = props.padding;
  return {
    direction: props.direction === "horizontal" ? "horizontal" : "vertical",
    gap: toCell(props.gap),
    padding: Array.isArray(padding)
      ? [toCell(padding[0]), toCell(padding[1])]
      : [toCell(padding), toCell(padding)],
    border,
    title,
    hasBorder: border !== undefined || title !== "",
  };
}
/** Children that take layout space; dialogs float above the flow. */
export function flowChildren(
  children: readonly ResolvedNode[],
): readonly ResolvedNode[] {
  return children.filter((child) => child.type !== "Dialog");
}
function diffStyleId(frame: Frame, line: string): number {
  const theme = frame.theme;
  if (line.startsWith("+++") || line.startsWith("---"))
    return frame.styles.style(theme.heading);
  if (line.startsWith("@@")) return frame.styles.style(theme.primary);
  if (line.startsWith("+")) return frame.styles.style(theme.success);
  if (line.startsWith("-")) return frame.styles.style(theme.destructive);
  return 0;
}
/** Split and optionally wrap text lines to a target column width. */
export function wrapTextLines(
  value: string,
  wrapText: boolean,
  columns: number,
): string[] {
  if (!wrapText) return value.split("\n");
  const width = Math.max(1, columns);
  return value.split("\n").flatMap((line) => {
    const wrapped = wrap(line, width);
    return wrapped.length > 0 ? wrapped : [""];
  });
}
/**
 * Return the theme style a tone names, or `undefined` when the tone names none.
 *
 * A switch keeps the lookup off a string index, which a native `scriptc` build cannot lower.
 */
function resolveThemeTone(theme: Theme, tone: string): StyleInput | undefined {
  switch (tone) {
    case "primary":
      return theme.primary;
    case "success":
      return theme.success;
    case "destructive":
      return theme.destructive;
    case "muted":
      return theme.muted;
    case "highlight":
      return theme.highlight;
    case "selected":
      return theme.selected;
    case "code":
      return theme.code;
    case "link":
      return theme.link;
    case "heading":
      return theme.heading;
    case "border":
      return theme.border;
    case "match":
      return theme.match;
    case "disabled":
      return theme.disabled;
    case "hover":
      return theme.hover;
    case "active":
      return theme.active;
    case "warning":
      return theme.warning;
    case "info":
      return theme.info;
    case "selection":
      return theme.selection;
    case "focusBorder":
      return theme.focusBorder;
    case "surface":
      return typeof theme.surface === "object" && theme.surface !== null
        ? theme.surface
        : undefined;
    default:
      return undefined;
  }
}
/** Resolve a style input from component props and an optional theme tone. */
export function resolveStyle(
  frame: Frame,
  props: Record<string, unknown>,
): StyleInput {
  const style: StyleInput = {};
  if (typeof props.fg === "string" || typeof props.fg === "number")
    style.fg = props.fg as StyleInput["fg"];
  if (typeof props.bg === "string" || typeof props.bg === "number")
    style.bg = props.bg as StyleInput["bg"];
  if (typeof props.bold === "boolean") style.bold = props.bold;
  if (typeof props.dim === "boolean") style.dim = props.dim;
  if (typeof props.italic === "boolean") style.italic = props.italic;
  if (typeof props.underline === "boolean") style.underline = props.underline;
  if (typeof props.strikethrough === "boolean")
    style.strikethrough = props.strikethrough;
  if (typeof props.link === "string") {
    const link = sanitizeTerminalUrl(props.link);
    if (link !== undefined) style.link = link;
  }
  const tone = typeof props.tone === "string" ? props.tone : undefined;
  const toneStyle = tone ? resolveThemeTone(frame.theme, tone) : undefined;
  return toneStyle ? mergeStyles(toneStyle, style) : style;
}
const markdownCache = new WeakMap<
  Styles,
  { theme: Theme; markdown: ReturnType<typeof createMarkdown> }
>();
/** Render and cache Markdown lines for a frame's styles and theme pair. */
export function getMarkdownLines(
  frame: Frame,
  content: string,
  columns: number,
): readonly Line[] {
  let entry = markdownCache.get(frame.styles);
  if (!entry || entry.theme !== frame.theme) {
    entry = {
      theme: frame.theme,
      markdown: createMarkdown(frame.styles, frame.theme),
    };
    markdownCache.set(frame.styles, entry);
  }
  return entry.markdown.lines(content, Math.max(1, columns));
}
/** Resolve scroll-area content into plain, Markdown, or diff-colored lines. */
export function resolveScrollContent(
  frame: Frame,
  props: Record<string, unknown>,
  columns: number,
): ResolvedScrollContent {
  const mode =
    props.mode === "markdown" || props.mode === "diff" ? props.mode : "plain";
  const lines =
    Array.isArray(props.lines) &&
    props.lines.length <= 10_000 &&
    Object.keys(props.lines).length === props.lines.length
      ? props.lines.filter((line): line is string => typeof line === "string")
      : undefined;
  const content =
    typeof props.content === "string"
      ? props.content
      : (lines ?? []).join("\n");
  if (mode === "markdown")
    return {
      kind: "styled",
      lines: getMarkdownLines(frame, content, Math.max(1, columns)),
    };
  if (mode === "diff") {
    const styled: Line[] = [];
    for (const line of lines ?? content.split("\n")) {
      const style = diffStyleId(frame, line);
      for (const chunk of wrapTextLines(line, true, columns))
        styled.push([{ text: chunk, style }]);
    }
    return { kind: "styled", lines: styled };
  }
  return { kind: "plain", lines: lines ?? content.split("\n") };
}
/** Parse a hex color string or clamp a numeric RGB value for canvas drawing. */
export function parseHexColor(color: string | number): number {
  if (typeof color === "number")
    return Number.isFinite(color)
      ? Math.max(0, Math.min(0xffffff, Math.floor(color)))
      : 0;
  const value = color.trim();
  if (!/^#?[0-9a-fA-F]{6}$/.test(value)) return 0;
  return (
    Number.parseInt(value.startsWith("#") ? value.slice(1) : value, 16) &
    0xffffff
  );
}
/** Measure a resolved node in cells (positive) or flex share (negative) along an axis. */
export function measureNode(
  frame: Frame,
  node: ResolvedNode,
  availableColumns: number,
  axis: "vertical" | "horizontal",
): number {
  const size = node.props.size;
  if (typeof size === "number" && Number.isInteger(size) && size !== 0)
    return size;
  if (node.type === "Dialog") return 0;
  if (node.type === "Stack")
    return measureStack(frame, node, availableColumns, axis);
  const content =
    typeof node.props.content === "string" ? node.props.content : "";
  const label = typeof node.props.label === "string" ? node.props.label : "";
  if (axis === "horizontal") {
    if (node.type === "Button") return Math.max(4, widthOf(label) + 4);
    if (node.type === "Text" && !content.includes("\n"))
      return Math.max(1, widthOf(content));
    return -1;
  }
  const items = Array.isArray(node.props.items) ? node.props.items.length : 0;
  const rows = Array.isArray(node.props.rows) ? node.props.rows.length : 0;
  switch (node.type) {
    case "Text":
      return Math.max(
        1,
        wrapTextLines(content, node.props.wrap !== false, availableColumns)
          .length,
      );
    case "Markdown":
      return Math.max(
        1,
        getMarkdownLines(frame, content, Math.max(1, availableColumns)).length,
      );
    case "Input":
    case "Meter":
      return label ? 2 : 1;
    case "Textarea": {
      const value =
        typeof node.props.value === "string" ? node.props.value : "";
      return Math.max(
        3,
        (label ? 1 : 0) + Math.min(8, Math.max(1, value.split("\n").length)),
      );
    }
    case "Button":
      return 1;
    case "Sparkline":
      return (label ? 1 : 0) + 3;
    case "Chart":
    case "Canvas":
      return 8;
    case "Listbox":
    case "CheckboxGroup":
      return items > 0 && items <= 8 ? (label ? 1 : 0) + items : -1;
    case "Table":
      return rows > 0 && rows <= 8 ? (label ? 1 : 0) + rows + 1 : -1;
    default:
      return -1;
  }
}
function measureStack(
  frame: Frame,
  node: ResolvedNode,
  availableColumns: number,
  axis: "vertical" | "horizontal",
): number {
  const box = resolveStackBox(node.props);
  const chromeColumns = box.padding[1] * 2 + (box.hasBorder ? 2 : 0);
  const chromeRows = box.padding[0] * 2 + (box.hasBorder ? 2 : 0);
  const chrome = axis === "vertical" ? chromeRows : chromeColumns;
  const innerColumns = Math.max(1, availableColumns - chromeColumns);
  const children = flowChildren(node.children);
  if (children.length === 0) return chrome;
  if (box.direction === "horizontal" && axis === "vertical") {
    const rects = allocateRects(
      frame,
      { x: 0, y: 0, columns: innerColumns, rows: 1 },
      children,
      "horizontal",
      box.gap,
    );
    let tallest = 0;
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      const rect = rects[index];
      if (!child || !rect) continue;
      const height = measureNode(
        frame,
        child,
        Math.max(1, rect.columns),
        "vertical",
      );
      if (height < 0) return -1;
      tallest = Math.max(tallest, height);
    }
    return tallest + chromeRows;
  }
  const measures = children.map((child) =>
    measureNode(frame, child, innerColumns, axis),
  );
  if (measures.some((measure) => measure < 0)) return -1;
  const gaps = Math.max(0, measures.length - 1) * box.gap;
  const total = measures.reduce((sum, value) => sum + value, 0);
  return axis === box.direction
    ? total + gaps + chrome
    : Math.max(...measures) + chrome;
}
function clampPositiveSizes(
  sizes: readonly number[],
  available: number,
): number[] {
  const out = [...sizes];
  const positives = out.flatMap((value, index) =>
    value > 0 ? [[value, index] as const] : [],
  );
  const flex = out.filter((value) => value < 0).length;
  const total = positives.reduce((sum, [value]) => sum + value, 0);
  const reserve =
    flex > 0 && positives.length > 0
      ? Math.min(Math.floor(available / 2), flex * 4)
      : 0;
  const budget = Math.max(0, available - reserve);
  if (positives.length === 0 || total <= budget) return out;
  if (budget < positives.length) {
    positives.forEach(([, index], position) => {
      out[index] = position < budget ? 1 : 0;
    });
    return out;
  }
  const extraRoom = budget - positives.length;
  const extraTotal = total - positives.length;
  let used = 0;
  positives.forEach(([value, index], position) => {
    const next =
      position === positives.length - 1
        ? Math.max(1, budget - used)
        : 1 + Math.floor(((value - 1) * extraRoom) / extraTotal);
    out[index] = next;
    used += next;
  });
  return out;
}
/** Allocate child rects using intrinsic measurements, flex shares, and overflow clamping. */
export function allocateRects(
  frame: Frame,
  rect: Rect,
  nodes: readonly ResolvedNode[],
  direction: "vertical" | "horizontal",
  gap: number,
): Rect[] {
  if (nodes.length === 0) return [];
  const safeGap = Math.max(0, gap);
  const sizes = nodes.map((node) =>
    measureNode(frame, node, Math.max(1, rect.columns), direction),
  );
  const space = direction === "horizontal" ? rect.columns : rect.rows;
  const available = Math.max(
    0,
    space - Math.max(0, nodes.length - 1) * safeGap,
  );
  return split(
    rect,
    direction === "horizontal" ? "columns" : "rows",
    clampPositiveSizes(sizes, available),
    safeGap,
  );
}
/** Compute a centered dialog rect clamped to the frame bounds. */
export function resolveDialogRect(
  frameRect: Rect,
  width?: number,
  height?: number,
): Rect {
  const defaultWidth = Math.min(
    Math.max(0, frameRect.columns - 2),
    Math.max(24, Math.floor(frameRect.columns * 0.75)),
  );
  const defaultHeight = Math.min(
    Math.max(0, frameRect.rows - 2),
    Math.max(7, Math.floor(frameRect.rows * 0.65)),
  );
  return center(
    frameRect,
    Math.max(0, Math.min(frameRect.columns, Math.floor(width ?? defaultWidth))),
    Math.max(0, Math.min(frameRect.rows, Math.floor(height ?? defaultHeight))),
  );
}
