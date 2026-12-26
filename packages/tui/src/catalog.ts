import { z } from "zod";

/** Component definition shape for TUI catalogs. */
export interface ComponentDefinition {
  props: z.ZodType;
  slots: string[];
  events: string[];
  description: string;
  example?: Record<string, unknown>;
}

/** Action definition shape for TUI catalogs. */
export interface ActionDefinition {
  params: z.ZodType;
  description: string;
}

/** Shared tone schema for TUI components. */
export const TuiToneSchema = z.enum([
  "default",
  "primary",
  "success",
  "destructive",
  "muted",
  "highlight",
  "selected",
  "code",
  "link",
  "heading",
  "border",
  "match",
]);

/** Shared color schema for TUI components. */
export const TuiColorSchema = z.union([
  z.literal("default"),
  z.number().int().min(0).max(255),
  z.string().regex(/^#[0-9a-fA-F]{6}$/),
]);

/** Shared border schema for TUI components. */
export const TuiBorderSchema = z.enum(["rounded", "single", "double", "heavy"]);

/** Shared agent visibility schema for TUI components. */
export const TuiAgentModeSchema = z.enum(["secret", "hidden"]);

/** Shared item schema for list-style widgets. */
export const TuiItemSchema = z.object({ value: z.string(), label: z.string() });

const hexColor = z.union([
  z.string().regex(/^#[0-9a-fA-F]{6}$/),
  z.number().int().min(0).max(0xffffff),
]);

/** Shared canvas shape schema for draw primitives. */
export const CanvasShapeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("point"),
    x: z.number(),
    y: z.number(),
    color: hexColor,
  }),
  z.object({
    kind: z.literal("line"),
    x0: z.number(),
    y0: z.number(),
    x1: z.number(),
    y1: z.number(),
    color: hexColor,
  }),
  z.object({
    kind: z.literal("rect"),
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
    color: hexColor,
  }),
  z.object({
    kind: z.literal("circle"),
    x: z.number(),
    y: z.number(),
    radius: z.number(),
    color: hexColor,
  }),
]);

function component(
  props: z.ZodType,
  slots: string[],
  events: string[],
  description: string,
  example?: Record<string, unknown>,
): ComponentDefinition {
  return { props, slots, events, description, ...(example ? { example } : {}) };
}

/** Standard TUI component definitions. */
export const standardComponentDefinitions = {
  Stack: component(
    z.object({
      direction: z.enum(["vertical", "horizontal"]).optional(),
      gap: z.number().optional(),
      padding: z
        .union([z.number(), z.tuple([z.number(), z.number()])])
        .optional(),
      border: TuiBorderSchema.optional(),
      title: z.string().optional(),
      tone: TuiToneSchema.optional(),
      bg: TuiColorSchema.optional(),
      size: z.number().optional(),
    }),
    ["default"],
    [],
    "Layout container for stacking content vertically or horizontally.",
    { direction: "vertical", gap: 1, padding: 1, border: "rounded" },
  ),
  Text: component(
    z.object({
      content: z.string(),
      tone: TuiToneSchema.optional(),
      bold: z.boolean().optional(),
      dim: z.boolean().optional(),
      italic: z.boolean().optional(),
      underline: z.boolean().optional(),
      strikethrough: z.boolean().optional(),
      fg: TuiColorSchema.optional(),
      bg: TuiColorSchema.optional(),
      link: z.string().optional(),
      wrap: z.boolean().optional(),
      highlightQuery: z.string().optional(),
      size: z.number().optional(),
    }),
    [],
    [],
    "Render styled text.",
    { content: "Hello, world!", tone: "primary" },
  ),
  Markdown: component(
    z.object({ content: z.string(), size: z.number().optional() }),
    [],
    [],
    "Render markdown-formatted content.",
    { content: "## Title\n\nSome text." },
  ),
  Listbox: component(
    z.object({
      items: z.array(TuiItemSchema),
      value: z.string().optional(),
      highlighted: z.string().optional(),
      loop: z.boolean().optional(),
      activation: z.enum(["manual", "automatic"]).optional(),
      label: z.string().optional(),
      agent: TuiAgentModeSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    ["change", "select", "highlight"],
    "Select one item from a list.",
    {
      items: [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
    },
  ),
  Table: component(
    z.object({
      columns: z.array(
        z.object({
          label: z.string(),
          width: z.number().optional(),
          align: z.enum(["left", "right"]).optional(),
        }),
      ),
      rows: z.array(
        z.object({ value: z.string(), cells: z.array(z.string()) }),
      ),
      value: z.string().optional(),
      highlighted: z.string().optional(),
      loop: z.boolean().optional(),
      label: z.string().optional(),
      agent: TuiAgentModeSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    ["change", "select", "highlight"],
    "Inspect tabular data.",
    {
      columns: [
        { label: "Name", width: 24, align: "left" },
        { label: "Status", width: 12, align: "right" },
      ],
      rows: [{ value: "api", cells: ["api", "running"] }],
    },
  ),
  Dialog: component(
    z.object({
      open: z.boolean().optional(),
      title: z.string().optional(),
      dismissible: z.boolean().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      label: z.string().optional(),
      agent: TuiAgentModeSchema.optional(),
    }),
    ["default"],
    ["open", "close"],
    "Render a floating modal dialog.",
    { open: true, title: "Confirm" },
  ),
  Input: component(
    z.object({
      value: z.string().optional(),
      placeholder: z.string().optional(),
      label: z.string().optional(),
      agent: TuiAgentModeSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    ["change", "submit"],
    "Single-line text input.",
    { placeholder: "Type here" },
  ),
  Textarea: component(
    z.object({
      value: z.string().optional(),
      placeholder: z.string().optional(),
      submitShortcut: z.enum(["enter", "mod+enter"]).optional(),
      label: z.string().optional(),
      agent: TuiAgentModeSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    ["change", "submit"],
    "Multi-line text input.",
    { submitShortcut: "mod+enter" },
  ),
  CheckboxGroup: component(
    z.object({
      items: z.array(TuiItemSchema),
      value: z.array(z.string()).optional(),
      highlighted: z.string().optional(),
      loop: z.boolean().optional(),
      label: z.string().optional(),
      agent: TuiAgentModeSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    ["change", "highlight", "submit"],
    "Select one or more options.",
    {
      items: [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
      value: ["a"],
    },
  ),
  Tabs: component(
    z.object({
      items: z.array(TuiItemSchema),
      value: z.string().optional(),
      loop: z.boolean().optional(),
      label: z.string().optional(),
      agent: TuiAgentModeSchema.optional(),
      size: z.number().optional(),
    }),
    ["default"],
    ["change"],
    "Switch between tabbed panels.",
    { items: [{ value: "overview", label: "Overview" }] },
  ),
  ScrollArea: component(
    z.object({
      lines: z.array(z.string()).optional(),
      content: z.string().optional(),
      mode: z.enum(["plain", "markdown", "diff"]).optional(),
      offset: z.number().optional(),
      stickToEnd: z.boolean().optional(),
      highlightQuery: z.string().optional(),
      label: z.string().optional(),
      agent: TuiAgentModeSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    [],
    "Scrollable text or diff viewer.",
    { mode: "diff", lines: ["+ added", "- removed"] },
  ),
  Button: component(
    z.object({
      label: z.string(),
      tone: TuiToneSchema.optional(),
      disabled: z.boolean().optional(),
      agent: TuiAgentModeSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    ["press"],
    "Trigger a confirm or approval action.",
    { label: "Confirm", tone: "primary" },
  ),
  Meter: component(
    z.object({
      value: z.number(),
      label: z.string().optional(),
      tone: TuiToneSchema.optional(),
      trackTone: TuiToneSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    [],
    "Display a progress meter.",
    { value: 0.5, label: "Progress" },
  ),
  Sparkline: component(
    z.object({
      values: z.array(z.number()),
      label: z.string().optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      tone: TuiToneSchema.optional(),
      size: z.number().optional(),
    }),
    [],
    [],
    "Display a compact trend chart.",
    { values: [1, 3, 2, 5, 4] },
  ),
  Chart: component(
    z.object({
      series: z.array(
        z.object({
          values: z.array(z.number()),
          tone: TuiToneSchema.optional(),
        }),
      ),
      min: z.number().optional(),
      max: z.number().optional(),
      size: z.number().optional(),
    }),
    [],
    [],
    "Display one or more numeric series.",
    { series: [{ values: [1, 2, 3], tone: "success" }] },
  ),
  Canvas: component(
    z.object({
      mode: z.enum(["blocks", "braille"]).optional(),
      shapes: z.array(CanvasShapeSchema),
      size: z.number().optional(),
    }),
    [],
    [],
    "Render JSON-described drawing primitives.",
    {
      mode: "blocks",
      shapes: [{ kind: "point", x: 1, y: 1, color: 0x00ff00 }],
    },
  ),
} satisfies Record<string, ComponentDefinition>;
