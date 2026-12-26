import { sanitizeUrl } from "@json-render/core";
import type { Spec } from "@json-render/core";
import type { ActionsElement, CardChild, CardElement } from "chat";
import * as build from "./elements";
import { standardComponentDefinitions } from "./catalog";
import {
  ACTION_ID_MAX,
  DEFAULT_MAX_ELEMENTS,
  componentDef,
  isElementBudget,
  materialize,
  normalizeTableRows,
  validateProps,
  type ComponentDefs,
  type Element,
} from "./materialize";
import type { CardMessage } from "./stream";

/**
 * Per-message limits a platform enforces. Chat SDK adapters degrade content
 * past these limits (Slack turns a second table into a code block), so
 * passing them makes toCard reject the spec instead.
 */
export interface CardLimits {
  tables?: number;
  charts?: number;
  fields?: number;
  tableRows?: number;
  tableColumns?: number;
  chartLabel?: number;
  chartTitle?: number;
  chartSeries?: number;
  chartPoints?: number;
  selectOptions?: number;
  radioOptions?: number;
}

export interface ToCardOptions {
  /** Component definitions. Defaults to the standard components. */
  components?: ComponentDefs;
  /** Platform limits to enforce before posting. */
  limits?: CardLimits;
  /**
   * Maximum number of elements and table rows a spec may expand to after
   * `repeat`. Expansion stops at this budget, so nested repeats cannot grow
   * without bound. Defaults to 1000, well above what a chat message can hold
   * (Slack caps a message at 50 blocks and a table at 100 rows).
   */
  maxElements?: number;
}

export class CardSpecError extends Error {
  constructor(
    public readonly issues: string[],
    /** The message showing the partial card, when streamCard posted one. */
    public readonly postedMessage?: CardMessage,
  ) {
    super(issues.join("\n"));
    this.name = "CardSpecError";
  }
}

// Children of Actions that carry an action id, which Slack must see once.
const CONTROL_TYPES = new Set(["Button", "Select", "RadioSelect"]);

// Chat cards only accept these child types. A misplaced Field, Button or
// control is dropped while streaming instead of turning into a broken element
// and taking its valid siblings with it.
const CARD_CHILDREN = [
  "Card",
  "Section",
  "Text",
  "Image",
  "Divider",
  "Fields",
  "Table",
  "Chart",
  "Actions",
  "Columns",
  "Carousel",
  "TaskList",
  "Task",
  "Feedback",
  "Link",
];

// Teams reads card inputs into one submission object, so these ids would
// overwrite its own routing fields.
const RESERVED_INPUT_IDS = new Set(["actionId", "msteams", "value"]);

const controlLabel = (type: string) =>
  type === "Button" ? "button" : type === "Select" ? "select" : "radio select";

function validateChoiceIds(elements: Record<string, Element>): string[] {
  const issues: string[] = [];
  const seen = new Map<string, string>();
  for (const [key, el] of Object.entries(elements)) {
    if (el.type !== "Select" && el.type !== "RadioSelect") continue;
    const id = String(el.props.id);
    if (RESERVED_INPUT_IDS.has(id))
      issues.push(
        `${key}: ${controlLabel(el.type)} id ${JSON.stringify(id)} is reserved by Teams; choose another id`,
      );
    const first = seen.get(id);
    if (first !== undefined)
      issues.push(
        `${key}: ${controlLabel(el.type)} id ${JSON.stringify(id)} is also used by "${first}"; Teams merges every card input into one payload, so each Select and RadioSelect needs a distinct id across the card`,
      );
    else seen.set(id, key);
  }
  return issues;
}

function validateStructure(
  spec: Spec,
  elements: Record<string, Element>,
  defs: ComponentDefs,
): string[] {
  const issues: string[] = [];
  const root = elements[spec.root];
  if (!root) issues.push(`root "${spec.root}" is not an element`);
  else if (root.type !== "Card") issues.push("root must be a Card");

  for (const [key, el] of Object.entries(elements)) {
    if (el.children.length && !componentDef(defs, el.type)?.slots?.length)
      issues.push(`${key}: ${el.type} cannot have children`);
    for (const childKey of el.children) {
      const child = elements[childKey];
      if (!child) {
        issues.push(`${key}: missing child "${childKey}"`);
        continue;
      }
      if (el.type === "Fields" && child.type !== "Field")
        issues.push(`${key}: Fields only holds Field elements`);
      if (
        (el.type === "Card" || el.type === "Section") &&
        !CARD_CHILDREN.includes(child.type)
      )
        issues.push(`${key}: ${el.type} cannot hold ${child.type}`);
      if (
        el.type === "Actions" &&
        !["Button", "LinkButton", "Select", "RadioSelect"].includes(child.type)
      )
        issues.push(
          `${key}: Actions only holds Button, LinkButton, Select and RadioSelect elements`,
        );
      if (
        ["Columns", "Carousel"].includes(el.type) &&
        !["Section", "Card"].includes(child.type)
      )
        issues.push(`${key}: ${el.type} only holds Section and Card elements`);
      if (el.type === "TaskList" && child.type !== "Task")
        issues.push(`${key}: TaskList only holds Task elements`);
    }
    if (el.type === "Actions") {
      // Slack rejects a block whose controls repeat an action_id, and the
      // whole message with it, so one Actions must use each id once. It also
      // truncates an action_id to 255 characters, which would merge two
      // longer ids that differ past the cap, so reject those as well.
      const counts = new Map<string, string[]>();
      for (const childKey of el.children) {
        const child = elements[childKey];
        if (!child || !CONTROL_TYPES.has(child.type)) continue;
        const id = String(child.props.id);
        const types = counts.get(id) ?? [];
        types.push(child.type);
        counts.set(id, types);
        if (id.length > ACTION_ID_MAX)
          issues.push(
            `${key}: ${controlLabel(child.type)} id is ${id.length} characters; an action_id allows at most ${ACTION_ID_MAX}`,
          );
      }
      for (const [id, types] of counts)
        if (types.length > 1) {
          const label =
            new Set(types).size === 1 ? controlLabel(types[0]!) : "control";
          issues.push(
            `${key}: ${label} id ${JSON.stringify(id)} is used ${types.length} times in one Actions; give each control a distinct id`,
          );
        }
    }
    if (el.type === "Table") {
      const width = el.props.headers.length;
      el.props.rows.forEach((row: string[], i: number) => {
        if (row.length !== width)
          issues.push(
            `${key}: row ${i} has ${row.length} cells, expected ${width}`,
          );
      });
    }
    if (el.type === "Chart" && el.props.chart.type !== "pie") {
      const count = el.props.chart.categories.length;
      for (const series of el.props.chart.series)
        if (series.values.length !== count)
          issues.push(
            `${key}: series "${series.name}" has ${series.values.length} values, expected ${count}`,
          );
    }
  }
  return issues;
}

function validateLimits(
  elements: Record<string, Element>,
  limits: CardLimits,
): string[] {
  const issues: string[] = [];
  const all = Object.entries(elements);
  const count = (type: string) =>
    all.filter(([, el]) => el.type === type).length;
  const over = (value: number, max: number | undefined) =>
    max !== undefined && value > max;

  if (over(count("Table"), limits.tables))
    issues.push(`at most ${limits.tables} Table per message`);
  if (over(count("Chart"), limits.charts))
    issues.push(`at most ${limits.charts} Chart per message`);

  for (const [key, el] of all) {
    const p = el.props;
    if (el.type === "Fields" && over(el.children.length, limits.fields))
      issues.push(`${key}: at most ${limits.fields} fields`);
    if (el.type === "Select" && over(p.options.length, limits.selectOptions))
      issues.push(`${key}: at most ${limits.selectOptions} options`);
    if (
      el.type === "RadioSelect" &&
      over(p.options.length, limits.radioOptions)
    )
      issues.push(`${key}: at most ${limits.radioOptions} options`);
    if (el.type === "Table") {
      if (over(p.rows.length + 1, limits.tableRows))
        issues.push(
          `${key}: at most ${limits.tableRows} rows including the header`,
        );
      if (over(p.headers.length, limits.tableColumns))
        issues.push(`${key}: at most ${limits.tableColumns} columns`);
    }
    if (el.type === "Chart") {
      const c = p.chart;
      if (over(p.title.length, limits.chartTitle))
        issues.push(
          `${key}: title longer than ${limits.chartTitle} characters`,
        );
      const labels: string[] =
        c.type === "pie"
          ? c.segments.map((s: { label: string }) => s.label)
          : [...c.categories, ...c.series.map((s: { name: string }) => s.name)];
      for (const label of labels)
        if (over(label.length, limits.chartLabel))
          issues.push(
            `${key}: label "${label}" longer than ${limits.chartLabel} characters`,
          );
      const groups = c.type === "pie" ? c.segments.length : c.series.length;
      if (over(groups, limits.chartSeries))
        issues.push(`${key}: at most ${limits.chartSeries} series or segments`);
      if (c.type !== "pie" && over(c.categories.length, limits.chartPoints))
        issues.push(`${key}: at most ${limits.chartPoints} categories`);
    }
  }
  return issues;
}

/**
 * Pick the action id for a button that has none of its own. Slack derives
 * `link-<url>` for such a button, so two links to the same URL would repeat
 * an action_id, and a Button already declaring that literal id would collide
 * with them. Derive the same readable id, then fit it to Slack's limit and
 * add a suffix until it is distinct from `used`. The result only depends on
 * the group's buttons and their order, so a rerender reproduces it.
 */
function derivedActionId(base: string, used: Set<string>): string {
  const fit = (suffix: string) =>
    base.slice(0, ACTION_ID_MAX - suffix.length) + suffix;
  let id = fit("");
  for (let n = 2; used.has(id); n++) id = fit(`-${n}`);
  return id;
}

function toChild(key: string, elements: Record<string, Element>): CardChild {
  const el = elements[key]!;
  const p = el.props;
  const children = () => el.children.map((k) => elements[k]!);
  switch (el.type) {
    case "Section":
      return build.section(el.children.map((k) => toChild(k, elements)));
    case "Columns":
    case "Carousel":
      return build.section(
        el.children.map((k) => toChild(k, elements)),
        el.type === "Columns" ? "columns" : "carousel",
      );
    case "TaskList":
      return build.section([
        ...(p.title ? [build.text(p.title, "bold")] : []),
        ...el.children.map((k) => toChild(k, elements)),
      ]);
    case "Task":
      return build.section([
        build.text(p.title, "bold"),
        build.text(
          (
            {
              pending: "Pending",
              in_progress: "In progress",
              complete: "Complete",
              error: "Error",
            } as Record<string, string>
          )[p.status]!,
          "muted",
        ),
        ...(p.details ? [build.text(p.details)] : []),
        ...(p.output ? [build.text(p.output)] : []),
      ]);
    case "Feedback":
      return build.section([
        ...(p.label ? [build.text(p.label)] : []),
        build.actions([
          build.button({
            id: `${p.id}:positive`,
            label: p.positiveLabel ?? "Helpful",
            value: "positive",
          }),
          build.button({
            id: `${p.id}:negative`,
            label: p.negativeLabel ?? "Not helpful",
            value: "negative",
          }),
        ]),
      ]);
    case "Link":
      return build.link(p.label, sanitizeUrl(p.url)!);
    case "Card":
      // Chat cards cannot nest, so an inner Card becomes a titled Section.
      return build.section([
        ...(p.title ? [build.text(p.title, "bold")] : []),
        ...(p.subtitle ? [build.text(p.subtitle, "muted")] : []),
        ...(sanitizeUrl(p.imageUrl)
          ? [build.image(sanitizeUrl(p.imageUrl)!, p.title || "Card image")]
          : []),
        ...el.children.map((k) => toChild(k, elements)),
      ]);
    case "Text":
      return build.text(p.content, p.style ?? undefined);
    case "Divider":
      return build.divider();
    case "Image":
      return build.image(sanitizeUrl(p.url)!, p.alt);
    case "Fields":
      return build.fields(
        children().map((f) => build.field(f.props.label, f.props.value)),
      );
    case "Table":
      return build.table({
        headers: p.headers,
        rows: p.rows,
        align: p.align ?? undefined,
        caption: p.caption ?? undefined,
      });
    case "Chart": {
      const c = p.chart;
      return build.chart({
        title: p.title,
        chart:
          c.type === "pie"
            ? { type: "pie", segments: c.segments }
            : {
                type: c.type,
                categories: c.categories,
                xLabel: c.xLabel ?? undefined,
                yLabel: c.yLabel ?? undefined,
                series: c.series.map(
                  (s: { name: string; values: number[] }) => ({
                    name: s.name,
                    data: s.values.map((value, i) => ({
                      label: c.categories[i],
                      value,
                    })),
                  }),
                ),
              },
      });
    }
    case "Actions": {
      const controls = children();
      // Reserve every declared control id before deriving link ids, so a link
      // never depends on coming early in the group to keep its own id.
      const used = new Set(
        controls
          .filter((c) => c.type !== "LinkButton")
          .map((c) => String(c.props.id)),
      );
      const toControl = (c: Element): ActionsElement["children"][number] => {
        const p = c.props;
        switch (c.type) {
          case "Button":
            return build.button({
              id: p.id,
              label: p.label,
              style: p.style ?? undefined,
              value: p.value ?? undefined,
              actionType: p.actionType ?? undefined,
              disabled: p.disabled ?? undefined,
              tooltip: p.tooltip ?? undefined,
              visibleTo: p.visibleTo ?? undefined,
            });
          case "Select":
            return build.select({
              id: p.id,
              label: p.label,
              options: p.options,
              initialOption: p.initialOption ?? undefined,
              placeholder: p.placeholder ?? undefined,
              optional: p.optional ?? undefined,
              dispatchAction: p.dispatchAction ?? undefined,
            });
          case "RadioSelect":
            return build.radioSelect({
              id: p.id,
              label: p.label,
              options: p.options,
              initialOption: p.initialOption ?? undefined,
              optional: p.optional ?? undefined,
              dispatchAction: p.dispatchAction ?? undefined,
            });
          case "LinkButton": {
            const url = sanitizeUrl(p.url)!;
            const id = derivedActionId(`link-${url}`, used);
            used.add(id);
            return build.linkButton({
              id,
              label: p.label,
              url,
              style: p.style ?? undefined,
              tooltip: p.tooltip ?? undefined,
              visibleTo: p.visibleTo ?? undefined,
            });
          }
          default:
            throw new CardSpecError([
              `${key}: ${c.type} cannot be nested here`,
            ]);
        }
      };
      return build.actions(controls.map(toControl));
    }
    default:
      throw new CardSpecError([`${key}: ${el.type} cannot be nested here`]);
  }
}

const ACCEPTS: Record<string, string[]> = {
  Card: CARD_CHILDREN,
  Section: CARD_CHILDREN,
  Fields: ["Field"],
  Actions: ["Button", "LinkButton", "Select", "RadioSelect"],
  Columns: ["Section", "Card"],
  Carousel: ["Section", "Card"],
  TaskList: ["Task"],
};
const GROUPS = new Set([
  "Fields",
  "Actions",
  "Section",
  "Columns",
  "Carousel",
  "TaskList",
]);

const hasContent = (el: Element) =>
  Boolean(
    el.props.title ||
    el.props.subtitle ||
    sanitizeUrl(el.props.imageUrl) ||
    el.children.length,
  );

/**
 * Drop children a group cannot hold and omit groups left empty, for example
 * a Fields repeated over an empty array. Platforms reject an empty fields or
 * actions block, and the whole message with it. Works bottom-up from the root.
 */
function prune(elements: Record<string, Element>, rootKey: string) {
  const kept = new Map<string, boolean>();
  // Teams merges every card input into one payload, so keep only the first
  // Select or RadioSelect per id anywhere in the card and skip the ids Teams
  // reserves. toCard rejects those before it gets here.
  const choiceIds = new Set<string>();
  const visit = (key: string): boolean => {
    const cached = kept.get(key);
    if (cached !== undefined) return cached;
    kept.set(key, false);
    const el = elements[key];
    if (!el) return false;
    const accepts = Object.hasOwn(ACCEPTS, el.type)
      ? ACCEPTS[el.type]
      : undefined;
    // A streaming card keeps the first control of each id in an Actions
    // group, because a repeated group would otherwise post duplicate
    // action_ids and Slack would reject the whole edit. toCard rejects the
    // duplicates before it gets here, so only the partial card drops them.
    const ids = new Set<string>();
    el.children = el.children.filter((child) => {
      const target = elements[child];
      if (
        target === undefined ||
        (accepts && !accepts.includes(target.type)) ||
        !visit(child)
      )
        return false;
      if (
        ["Image", "Link", "LinkButton"].includes(target.type) &&
        !sanitizeUrl(target.props.url)
      )
        return false;
      if (target.type === "Select" || target.type === "RadioSelect") {
        const choiceId = String(target.props.id);
        if (RESERVED_INPUT_IDS.has(choiceId) || choiceIds.has(choiceId))
          return false;
        choiceIds.add(choiceId);
      }
      if (el.type !== "Actions" || !CONTROL_TYPES.has(target.type)) return true;
      const id = String(target.props.id);
      // Slack truncates an action_id to 255 characters, so a longer id can
      // collide with another control; toCard rejects it before this point and
      // the partial card leaves the control out.
      if (id.length > ACTION_ID_MAX) return false;
      if (ids.has(id)) return false;
      ids.add(id);
      return true;
    });
    const keep =
      key === rootKey ||
      (GROUPS.has(el.type)
        ? el.children.length > 0 ||
          (el.type === "TaskList" && Boolean(el.props.title))
        : el.type !== "Card" || hasContent(el));
    kept.set(key, keep);
    return keep;
  };
  visit(rootKey);
}

function buildCard(
  root: Element,
  elements: Record<string, Element>,
  keys: string[],
): CardElement {
  return build.card({
    title: root.props.title ?? undefined,
    subtitle: root.props.subtitle ?? undefined,
    imageUrl: sanitizeUrl(root.props.imageUrl) ?? undefined,
    children: keys.map((k) => toChild(k, elements)),
  });
}

/**
 * Validate a spec and convert it to a Chat SDK CardElement that any adapter
 * can post with thread.post(card).
 *
 * Throws CardSpecError with one readable issue per problem, which is meant to
 * go back to the model so it can correct the spec.
 */
export function toCard(spec: Spec, options: ToCardOptions = {}): CardElement {
  const defs = (options.components ??
    standardComponentDefinitions) as ComponentDefs;
  if (!spec || typeof spec.root !== "string" || !spec.elements)
    throw new CardSpecError(["spec needs a root and elements"]);
  const maxElements = options.maxElements ?? DEFAULT_MAX_ELEMENTS;
  if (!isElementBudget(maxElements))
    throw new CardSpecError(["maxElements must be a positive safe integer"]);
  const {
    elements,
    missing,
    issues: shapeIssues,
    overflowReason,
  } = materialize(spec, maxElements);
  if (overflowReason === "elements")
    throw new CardSpecError([
      `the spec expands to more than ${maxElements} elements and table rows`,
    ]);
  if (overflowReason === "work")
    throw new CardSpecError([
      "the spec expands past the work budget; reduce child references or repeat sizes",
    ]);
  let issues = [...shapeIssues, ...validateProps(elements, defs)];
  if (!issues.length)
    issues = [
      ...missing.map((key) => `missing element "${key}"`),
      ...validateStructure(spec, elements, defs),
      ...validateChoiceIds(elements),
    ];
  if (!issues.length) {
    prune(elements, spec.root);
    if (!hasContent(elements[spec.root]!))
      issues.push("the Card needs a title, an image or at least one child");
  }
  if (!issues.length && options.limits)
    issues = validateLimits(elements, options.limits);
  if (issues.length) throw new CardSpecError(issues);
  const root = elements[spec.root]!;
  return buildCard(root, elements, root.children);
}

/**
 * Best-effort card for a spec that is still streaming. Keeps the elements
 * whose props already validate and whose children have arrived, and returns
 * null until the root Card exists.
 */
export function toPartialCard(
  spec: Partial<Spec>,
  options: Pick<ToCardOptions, "components" | "maxElements"> = {},
): CardElement | null {
  const defs = (options.components ??
    standardComponentDefinitions) as ComponentDefs;
  const maxElements = options.maxElements ?? DEFAULT_MAX_ELEMENTS;
  if (!isElementBudget(maxElements))
    throw new CardSpecError(["maxElements must be a positive safe integer"]);
  // Past the budget the partial card keeps what was expanded so far.
  const all = materialize(spec, maxElements, { partial: true }).elements;
  const ok: Record<string, Element> = Object.create(null);
  for (const [key, el] of Object.entries(all)) {
    const def = componentDef(defs, el.type);
    if (typeof def?.props?.safeParse !== "function") continue;
    const parsed = def.props.safeParse(
      el.type === "Table" ? normalizeTableRows(el.props) : el.props,
    );
    if (parsed.success)
      ok[key] = { ...el, props: parsed.data as Record<string, any> };
  }
  const root = spec.root ? ok[spec.root] : undefined;
  if (!root || root.type !== "Card") return null;
  prune(ok, spec.root!);
  const keys: string[] = [];
  for (const key of root.children) {
    try {
      toChild(key, ok);
      keys.push(key);
    } catch {
      // Skip children that are not complete yet.
    }
  }
  return buildCard(root, ok, keys);
}
