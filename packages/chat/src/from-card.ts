import { sanitizeUrl } from "@json-render/core";
import type { Spec } from "@json-render/core";
import type {
  ActionsElement,
  CardChild,
  CardElement,
  ChartElement,
  ChartDataPoint,
  FieldElement,
  LinkElement,
  SelectOptionElement,
  TableElement,
  TextElement,
} from "chat";
import { DEFAULT_MAX_ELEMENTS, isElementBudget } from "./materialize";
import { CardSpecError } from "./render";

/**
 * Options for {@link cardToSpec}.
 */
export interface CardToSpecOptions {
  /**
   * Maximum number of elements the spec may hold. A card an adapter posted is
   * untrusted input, so conversion stops at this budget instead of walking a
   * pathologically nested tree. Defaults to 1000, the same budget `toCard`
   * applies to a spec.
   */
  maxElements?: number;
}

// Deepest card a conversion follows, counted from the root card. Chat cards
// nest at most through sections, so anything deeper is a loop or an attack.
const MAX_DEPTH = 32;

// The work budget grows with the element budget, because a card can carry far
// more table cells, options and chart points than elements.
const WORK_PER_ELEMENT = 4;
const MIN_WORK = 4000;

// Slack caps an option value at 150 characters and truncates past that, which
// would collapse distinct values, so the spec takes the same cap.
const OPTION_VALUE_MAX = 150;

type SpecNode = {
  type: string;
  props: Record<string, unknown>;
  children: string[];
};

// Optional props stay out of the element until they have a value, so the spec
// never carries a key that is present but undefined.
const provided = (value: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  );

const asRecord = (value: unknown): Record<string, any> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : undefined;

const asChildren = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

// Scalar-only coercion so a malformed array or object cannot expand via
// `toString()` outside the work budget.
const asText = (value: unknown): string =>
  typeof value === "string"
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : "";

const asFiniteNumber = (value: unknown): number => {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  return Number.NaN;
};

/**
 * A URL for a prop that the chat catalog accepts as http or https. Relative
 * URLs pass `sanitizeUrl` but have no host for a card image, so they are
 * dropped rather than producing a spec that `toCard` rejects.
 */
function imageUrl(value: unknown): string | undefined {
  const safe = sanitizeUrl(value);
  if (!safe) return undefined;
  try {
    const { protocol } = new URL(safe);
    return protocol === "http:" || protocol === "https:" ? safe : undefined;
  } catch {
    return undefined;
  }
}

/** A URL for a link button: http, https or mailto. */
function navUrl(value: unknown): string | undefined {
  const safe = sanitizeUrl(value);
  if (!safe) return undefined;
  try {
    const { protocol } = new URL(safe);
    return ["http:", "https:", "mailto:"].includes(protocol) ? safe : undefined;
  } catch {
    return undefined;
  }
}

function fieldProps(value: unknown): Record<string, unknown> | null {
  const field = asRecord(value) as FieldElement | undefined;
  if (!field) return null;
  const label = asText(field.label);
  if (!label) return null;
  return { label, value: asText(field.value) };
}

function textProps(text: TextElement): Record<string, unknown> | null {
  const content = asText(text.content);
  if (!content) return null;
  return provided({ content, style: text.style || undefined });
}

// Characters that change how the surrounding markdown parses.
const escapeMarkdown = (value: string) =>
  value.replace(/([\\`*_[\]~])/g, "\\$1");

// Parentheses and whitespace end a markdown link target early.
// `encodeURIComponent` leaves parentheses alone, so encode them explicitly.
const escapeLinkTarget = (value: string) =>
  value.replace(/[()\s]/g, (char) =>
    char === "(" ? "%28" : char === ")" ? "%29" : "%20",
  );

/**
 * A link has no element of its own in the card catalog, so it becomes a
 * markdown link. An unsafe URL keeps the label as literal text.
 */
function linkText(link: LinkElement) {
  const label = escapeMarkdown(asText(link.label));
  const url = sanitizeUrl(link.url);
  return url ? `[${label}](${escapeLinkTarget(url)})` : label;
}

/**
 * Line a series up with the category axis. Points are consumed once each, so a
 * repeated category keeps its own values, and a point without a label fills the
 * next slot by position.
 */
function seriesValues(
  categories: string[],
  data: readonly ChartDataPoint[] | undefined,
) {
  const queues = new Map<string, number[]>();
  const unlabeled: number[] = [];
  for (const entry of data ?? []) {
    const point = asRecord(entry) as ChartDataPoint | undefined;
    if (!point) continue;
    const label = asText(point.label);
    const value = asFiniteNumber(point.value);
    if (!label) {
      unlabeled.push(value);
      continue;
    }
    const queue = queues.get(label);
    if (queue) queue.push(value);
    else queues.set(label, [value]);
  }
  let nextUnlabeled = 0;
  return categories.map((category) => {
    const queue = queues.get(category);
    const value = queue?.length
      ? queue.shift()
      : nextUnlabeled < unlabeled.length
        ? unlabeled[nextUnlabeled++]
        : undefined;
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  });
}

type Convert = (value: unknown, depth: number) => string | null;

/**
 * Convert a Chat SDK `CardElement` into a json-render `Spec` that renders the
 * same card through `toCard`.
 *
 * Cards reach an app from platforms and browsers, for example as the
 * `data-card` part of a message from `@chat-adapter/web`, so the result is
 * normalized the way the chat catalog expects: URLs are sanitized, empty
 * containers are dropped, malformed elements are skipped, and element keys are
 * deterministic (`card`, `el_1`, `el_2`, ...).
 */
export function cardToSpec(
  card: CardElement,
  options: CardToSpecOptions = {},
): Spec {
  const maxElements = options.maxElements ?? DEFAULT_MAX_ELEMENTS;
  if (!isElementBudget(maxElements))
    throw new CardSpecError(["maxElements must be a positive safe integer"]);
  const source = asRecord(card);
  if (!source || (source.type !== undefined && source.type !== "card"))
    throw new CardSpecError(["card must be a card element"]);

  const elements: Record<string, SpecNode> = {};
  // A card is plain JSON, but a caller can hand over a graph with a cycle, so
  // an object stays out of its own subtree. Shared subtrees are fine: the
  // marker is dropped as soon as the walk returns.
  const ancestors = new WeakSet<object>();
  // The root card takes one of the output slots.
  let slots = maxElements - 1;
  let work = Math.max(maxElements * WORK_PER_ELEMENT, MIN_WORK);
  let sequence = 0;

  const exhausted = () => slots <= 0 || work <= 0;

  const spend = (cost: number) => {
    if (cost > work) {
      work = 0;
      return false;
    }
    work -= cost;
    return true;
  };

  const open = (type: string, props: Record<string, unknown>) => {
    if (slots <= 0) return null;
    slots -= 1;
    const key = `el_${++sequence}`;
    elements[key] = { type, props: props, children: [] };
    return key;
  };

  // A group that ends up empty gives its slot back, so a repeated empty Fields
  // cannot starve the siblings that follow it.
  const close = (key: string) => {
    delete elements[key];
    slots += 1;
  };

  const group = (type: string, children: () => string[]) => {
    const key = open(type, {});
    if (!key) return null;
    const keys = children();
    if (!keys.length) {
      close(key);
      return null;
    }
    elements[key]!.children = keys;
    return key;
  };

  // An empty array means "everyone can see it" in Chat SDK, while the catalog
  // rejects an empty `visibleTo`, so the spec leaves the prop out instead.
  // If `visibleTo` is present and non-empty but cannot be read completely
  // within the work budget (or holds no valid string ids), return `ok: false`
  // so the caller omits the control rather than dropping its audience list.
  const readVisibleTo = (
    value: unknown,
  ): { ok: true; ids: string[] | undefined } | { ok: false } => {
    if (value === undefined || value === null)
      return { ok: true, ids: undefined };
    if (!Array.isArray(value)) return { ok: false };
    if (value.length === 0) return { ok: true, ids: undefined };
    const ids = new Set<string>();
    for (const id of value) {
      if (!spend(1)) return { ok: false };
      if (typeof id === "string" && id.length > 0) ids.add(id);
    }
    return ids.size ? { ok: true, ids: [...ids] } : { ok: false };
  };

  const normalizeOptions = (list: unknown): Record<string, unknown>[] => {
    const seen = new Set<string>();
    const out: Record<string, unknown>[] = [];
    for (const raw of asChildren(list)) {
      if (!spend(1)) break;
      const option = asRecord(raw) as SelectOptionElement | undefined;
      if (!option) continue;
      const value = asText(option.value).slice(0, OPTION_VALUE_MAX);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push(
        provided({
          label: asText(option.label) || value,
          value,
          description:
            typeof option.description === "string" && option.description
              ? option.description
              : undefined,
        }),
      );
    }
    return out;
  };

  const tableProps = (table: TableElement): Record<string, unknown> | null => {
    const rawHeaders = asChildren(table.headers);
    if (!rawHeaders.length || !spend(rawHeaders.length)) return null;
    const headers = rawHeaders.map((header) => asText(header));
    // `toCard` rejects a row whose cell count differs from the header count, so
    // the spec pads short rows and drops extra cells.
    const rows: string[][] = [];
    for (const row of asChildren(table.rows)) {
      if (!spend(headers.length)) break;
      const cells: any = Array.isArray(row) ? row : asRecord(row);
      rows.push(headers.map((_, index) => asText(cells?.[index])));
    }
    return provided({
      headers,
      rows,
      align:
        Array.isArray(table.align) && table.align.length
          ? table.align.slice(0, headers.length)
          : undefined,
      caption: table.caption || undefined,
    });
  };

  const chartProps = (chart: ChartElement): Record<string, unknown> | null => {
    const title = asText(chart.title);
    const definition = asRecord(chart.chart);
    if (!title || !definition) return null;
    if (definition.type === "pie") {
      const segments: { label: string; value: number }[] = [];
      for (const raw of asChildren(definition.segments)) {
        if (!spend(1)) break;
        const segment = asRecord(raw);
        if (!segment) continue;
        const label = asText(segment.label);
        const value = asFiniteNumber(segment.value);
        // A pie segment needs a label and a share above zero.
        if (!label || !Number.isFinite(value) || value <= 0) continue;
        segments.push({ label, value });
      }
      return segments.length
        ? { title, chart: { type: "pie", segments } }
        : null;
    }
    const rawCategories = asChildren(definition.categories);
    if (!rawCategories.length || !spend(rawCategories.length)) return null;
    const categories = rawCategories.map((category) => asText(category));
    const series: { name: string; values: number[] }[] = [];
    for (const [index, raw] of asChildren(definition.series).entries()) {
      if (!spend(1)) break;
      const item = asRecord(raw);
      if (!item) continue;
      const name = asText(item.name) || `Series ${index + 1}`;
      const points = asChildren(item.data) as ChartDataPoint[];
      // Charge both scanned input points and the emitted value slot per category
      // so sparse or empty series cannot amplify memory past the work budget.
      if (!spend(points.length + categories.length)) break;
      series.push({ name, values: seriesValues(categories, points) });
    }
    if (!series.length) return null;
    return {
      title,
      chart: provided({
        type: definition.type,
        categories,
        series,
        xLabel: definition.xLabel || undefined,
        yLabel: definition.yLabel || undefined,
      }),
    };
  };

  const convertControl = (value: unknown) => {
    if (!spend(1)) return null;
    const control = asRecord(value);
    if (!control) return null;
    switch (control.type) {
      case "button": {
        const audience = readVisibleTo(control.visibleTo);
        if (!audience.ok || !control.id || !control.label) return null;
        return open(
          "Button",
          provided({
            id: control.id,
            label: control.label,
            style: control.style || undefined,
            value: control.value ?? undefined,
            actionType: control.actionType || undefined,
            disabled: control.disabled ?? undefined,
            tooltip: control.tooltip || undefined,
            visibleTo: audience.ids,
          }),
        );
      }
      case "link-button": {
        const audience = readVisibleTo(control.visibleTo);
        const url = navUrl(control.url);
        if (!audience.ok || !url || !control.label) return null;
        return open(
          "LinkButton",
          provided({
            label: control.label,
            url,
            style: control.style || undefined,
            tooltip: control.tooltip || undefined,
            visibleTo: audience.ids,
          }),
        );
      }
      case "select": {
        const list = normalizeOptions(control.options);
        if (!control.id || !control.label || !list.length) return null;
        return open(
          "Select",
          provided({
            id: control.id,
            label: control.label,
            options: list,
            // Every adapter drops an initial option that is not in the list,
            // so the spec keeps it only when it survived normalization.
            initialOption:
              control.initialOption === undefined
                ? undefined
                : list.find((option) => option.value === control.initialOption)
                    ?.value,
            placeholder: control.placeholder || undefined,
            optional: control.optional ?? undefined,
            dispatchAction: control.dispatchAction ?? undefined,
          }),
        );
      }
      case "radio_select": {
        const list = normalizeOptions(control.options);
        if (!control.id || !control.label || !list.length) return null;
        return open(
          "RadioSelect",
          provided({
            id: control.id,
            label: control.label,
            options: list,
            initialOption:
              control.initialOption === undefined
                ? undefined
                : list.find((option) => option.value === control.initialOption)
                    ?.value,
            optional: control.optional ?? undefined,
            dispatchAction: control.dispatchAction ?? undefined,
          }),
        );
      }
      // Card inputs such as `text_input` have no place in a posted card spec.
      default:
        return null;
    }
  };

  const convertChildren = (value: unknown, depth: number): string[] => {
    const keys: string[] = [];
    for (const child of asChildren(value)) {
      const key = convert(child, depth);
      if (key) keys.push(key);
      if (exhausted()) break;
    }
    return keys;
  };

  const convert: Convert = (value, depth) => {
    if (!spend(1)) return null;
    const child = asRecord(value) as CardChild | undefined;
    if (!child || depth > MAX_DEPTH) return null;
    if (ancestors.has(child)) return null;
    ancestors.add(child);
    try {
      switch (child.type) {
        case "text": {
          const props = textProps(child);
          return props ? open("Text", props) : null;
        }
        case "link":
          return open("Text", { content: linkText(child) });
        case "divider":
          return open("Divider", {});
        case "image": {
          const url = imageUrl(child.url);
          if (!url) return null;
          return open("Image", { url, alt: child.alt || "Image" });
        }
        case "fields":
          return group("Fields", () => {
            const keys: string[] = [];
            for (const field of asChildren(child.children)) {
              if (!spend(1)) break;
              const props = fieldProps(field);
              if (!props) continue;
              const key = open("Field", props);
              if (!key) break;
              keys.push(key);
              if (exhausted()) break;
            }
            return keys;
          });
        case "table": {
          const props = tableProps(child);
          return props ? open("Table", props) : null;
        }
        case "chart": {
          const props = chartProps(child);
          return props ? open("Chart", props) : null;
        }
        case "actions":
          return group("Actions", () => {
            const keys: string[] = [];
            for (const control of asChildren(child.children)) {
              const key = convertControl(control);
              if (key) keys.push(key);
              if (exhausted()) break;
            }
            return keys;
          });
        case "section":
          return group("Section", () =>
            convertChildren(child.children, depth + 1),
          );
        default:
          return null;
      }
    } finally {
      ancestors.delete(child);
    }
  };

  const root: SpecNode = {
    type: "Card",
    props: provided({
      title: source.title || undefined,
      subtitle: source.subtitle || undefined,
      imageUrl: imageUrl(source.imageUrl),
    }),
    children: [],
  };
  ancestors.add(source);
  try {
    root.children = convertChildren(source.children, 1);
  } finally {
    ancestors.delete(source);
  }
  return { root: "card", elements: renumber(root, elements) };
}

/**
 * Number the reachable elements in document order, so a card that dropped
 * containers still produces a contiguous `el_1..el_n` key set.
 */
function renumber(
  root: SpecNode,
  elements: Record<string, SpecNode>,
): Record<string, SpecNode> {
  const out: Record<string, SpecNode> = { card: root };
  let sequence = 0;
  const visit = (node: SpecNode) => {
    const children: string[] = [];
    for (const key of node.children) {
      const child = elements[key];
      if (!child) continue;
      const next = `el_${++sequence}`;
      out[next] = child;
      visit(child);
      children.push(next);
    }
    node.children = children;
  };
  visit(root);
  return out;
}
