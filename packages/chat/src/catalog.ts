import { z } from "zod";

// Models often emit numbers for display values. Accept them and show them as text.
const displayText = z.union([z.string(), z.number()]).transform(String);

const pieChart = z.object({
  type: z.literal("pie"),
  segments: z
    .array(z.object({ label: z.string().min(1), value: z.number().positive() }))
    .min(1),
});

const seriesChart = z.object({
  type: z.enum(["bar", "line", "area"]),
  categories: z.array(z.string().min(1)).min(1),
  series: z
    .array(z.object({ name: z.string().min(1), values: z.array(z.number()) }))
    .min(1),
  xLabel: z.string().nullish(),
  yLabel: z.string().nullish(),
});

const protocolOf = (value: string) => {
  try {
    return new URL(value).protocol;
  } catch {
    return undefined;
  }
};

/**
 * A URL that points at a web resource. Message content only needs http and
 * https, so anything a browser would treat specially (`javascript:`, `data:`
 * and so on) is rejected.
 */
export const httpUrl = z
  .string()
  .url()
  .refine(
    (value) => ["http:", "https:"].includes(protocolOf(value) ?? ""),
    "must be an http or https URL",
  );

/** A URL that opens a page or starts an email from a link button. */
export const navUrl = z
  .string()
  .url()
  .refine(
    (value) => ["http:", "https:", "mailto:"].includes(protocolOf(value) ?? ""),
    "must be an http, https or mailto URL",
  );

/** `YYYY-MM-DD` with a real calendar day behind it. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be a YYYY-MM-DD date")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
    );
  }, "must be a valid calendar date");

const OPTION_VALUE_MAX = 150;
const BUTTON_VALUE_MAX = 2000;
const CALLBACK_ID_MAX = 255;
const FEEDBACK_ID_MAX = 255 - ":positive".length;

// Chat SDK adapters treat a null option description as present, so drop it
// instead of passing it through. Slack truncates option values past 150
// characters, which would collapse distinct values and break initialOption.
const selectOption = z
  .object({
    label: z.string().min(1),
    value: z
      .string()
      .min(1)
      .max(
        OPTION_VALUE_MAX,
        `option value allows at most ${OPTION_VALUE_MAX} characters`,
      ),
    description: z.string().min(1).nullish(),
  })
  .transform(({ label, value, description }) => ({
    label,
    value,
    ...(description == null ? {} : { description }),
  }));

type SelectShape = {
  options: { value: string }[];
  initialOption?: string | null;
};

// A repeated or missing option value would make the selected value ambiguous,
// and an initial option that is not in the list is dropped by every adapter.
const refineSelect = (value: SelectShape, ctx: z.RefinementCtx) => {
  const seen = new Set<string>();
  for (const [index, option] of value.options.entries()) {
    if (seen.has(option.value))
      ctx.addIssue({
        code: "custom",
        message: `duplicates option value "${option.value}"`,
        path: ["options", index, "value"],
      });
    seen.add(option.value);
  }
  if (value.initialOption != null && !seen.has(value.initialOption))
    ctx.addIssue({
      code: "custom",
      message: "must match one of the option values",
      path: ["initialOption"],
    });
};

const selectProps = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    options: z.array(selectOption).min(1),
    initialOption: z.string().min(1).max(OPTION_VALUE_MAX).nullish(),
    placeholder: z.string().min(1).nullish(),
    optional: z.boolean().nullish(),
    dispatchAction: z.boolean().nullish(),
  })
  .superRefine(refineSelect);

const radioSelectProps = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    options: z.array(selectOption).min(1),
    initialOption: z.string().min(1).max(OPTION_VALUE_MAX).nullish(),
    optional: z.boolean().nullish(),
    dispatchAction: z.boolean().nullish(),
  })
  .superRefine(refineSelect);

const numberInputProps = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    placeholder: z.string().min(1).nullish(),
    initialValue: z.number().finite().nullish(),
    min: z.number().finite().nullish(),
    max: z.number().finite().nullish(),
    decimal: z.boolean().nullish(),
    optional: z.boolean().nullish(),
  })
  .superRefine((value, ctx) => {
    const { initialValue, min, max, decimal } = value;
    if (min != null && max != null && min > max)
      ctx.addIssue({
        code: "custom",
        message: "must be less than or equal to max",
        path: ["min"],
      });
    if (
      !decimal &&
      min != null &&
      max != null &&
      Math.ceil(min) > Math.floor(max)
    )
      ctx.addIssue({
        code: "custom",
        message: "leaves no integer between min and max",
        path: ["min"],
      });
    if (initialValue != null && min != null && initialValue < min)
      ctx.addIssue({
        code: "custom",
        message: `must be at least ${min}`,
        path: ["initialValue"],
      });
    if (initialValue != null && max != null && initialValue > max)
      ctx.addIssue({
        code: "custom",
        message: `must be at most ${max}`,
        path: ["initialValue"],
      });
    if (initialValue != null && !decimal && !Number.isInteger(initialValue))
      ctx.addIssue({
        code: "custom",
        message: "must be an integer unless decimal is true",
        path: ["initialValue"],
      });
  });

/**
 * Standard component definitions for Chat SDK catalogs.
 *
 * Each component maps to a Chat SDK card element, and each adapter converts
 * that element to its platform format (Block Kit, Adaptive Cards, Discord
 * embeds, Google Chat cards and so on).
 */
export const standardComponentDefinitions = {
  Card: {
    props: z.object({
      title: z.string().nullish(),
      subtitle: z.string().nullish(),
      imageUrl: httpUrl.nullish(),
    }),
    slots: ["default"],
    description:
      "Root of a message. Title renders as the card header, subtitle as secondary text.",
    example: { title: "Weekly deploys", subtitle: "Oct 27 to Nov 2" },
  },
  Section: {
    props: z.object({}),
    slots: ["default"],
    description: "Groups related elements.",
    example: {},
  },
  Columns: {
    props: z.object({}),
    slots: ["default"],
    description:
      "Related Section or Card children arranged as columns when the adapter supports layout hints; otherwise stacked in order.",
    example: {},
  },
  Carousel: {
    props: z.object({}),
    slots: ["default"],
    description:
      "Section or Card items presented as a carousel when supported; otherwise stacked with their content and controls.",
    example: {},
  },
  TaskList: {
    props: z.object({ title: z.string().nullish() }),
    slots: ["default"],
    description:
      "A snapshot of related Task children, optionally headed by a title. Not a live Chat SDK Plan.",
    example: { title: "Deploy" },
  },
  Task: {
    props: z.object({
      title: z.string().min(1),
      status: z.enum(["pending", "in_progress", "complete", "error"]),
      details: z.string().nullish(),
      output: z.string().nullish(),
    }),
    slots: [],
    description:
      "Task title, status, optional details and output, rendered as portable text. Use inside TaskList.",
    example: { title: "Build", status: "complete", output: "Build passed" },
  },
  Feedback: {
    props: z.object({
      // The button ids add ":positive" and ":negative", so leave room for the
      // suffix within the 255 characters Slack allows in an action_id.
      id: z
        .string()
        .min(1)
        .max(
          FEEDBACK_ID_MAX,
          `feedback id allows at most ${FEEDBACK_ID_MAX} characters`,
        ),
      label: z.string().nullish(),
      positiveLabel: z.string().min(1).nullish(),
      negativeLabel: z.string().min(1).nullish(),
    }),
    slots: [],
    description:
      "Two ordinary action buttons using id:positive and id:negative action IDs, with positive and negative values. Supports the adapter's normal button behavior.",
    example: { id: "answer-feedback", label: "Was this helpful?" },
  },
  Link: {
    props: z.object({ label: z.string().min(1), url: navUrl }),
    slots: [],
    description: "An inline link rendered in each platform's text format.",
    example: { label: "Build log", url: "https://example.com/build" },
  },
  Text: {
    props: z.object({
      content: z.string().min(1),
      style: z.enum(["plain", "bold", "muted"]).nullish(),
    }),
    slots: [],
    description: "A paragraph of markdown text. Use muted for footnotes.",
    example: { content: "Deploys are **up 12%** week over week." },
  },
  Fields: {
    props: z.object({}),
    slots: ["default"],
    description: "Grid of label and value pairs. Children are Field elements.",
    example: {},
  },
  Field: {
    props: z.object({ label: z.string().min(1), value: displayText }),
    slots: [],
    description: "One label and value pair inside Fields. Good for KPIs.",
    example: { label: "Deploys", value: "1,284" },
  },
  Table: {
    props: z.object({
      headers: z.array(z.string()).min(1),
      rows: z.array(z.array(displayText)),
      align: z.array(z.enum(["left", "center", "right"])).nullish(),
      caption: z.string().nullish(),
    }),
    slots: [],
    description:
      "Table for row data. Every row has one cell per header. Right-align numeric columns.",
    example: {
      headers: ["Project", "Deploys"],
      rows: [
        ["web", "412"],
        ["api", "203"],
      ],
      align: ["left", "right"],
    },
  },
  Chart: {
    props: z.object({
      title: z.string().min(1),
      chart: z.union([pieChart, seriesChart]),
    }),
    slots: [],
    description:
      "Chart. pie for shares of a whole, bar, line or area for series over categories.",
    example: {
      title: "Deploys per day",
      chart: {
        type: "bar",
        categories: ["Mon", "Tue", "Wed"],
        series: [{ name: "Deploys", values: [180, 210, 195] }],
      },
    },
  },
  Divider: {
    props: z.object({}),
    slots: [],
    description: "Separator between groups.",
    example: {},
  },
  Image: {
    props: z.object({ url: httpUrl, alt: z.string().min(1) }),
    slots: [],
    description: "Image from a public https URL.",
    example: { url: "https://picsum.photos/600/300", alt: "Preview" },
  },
  Actions: {
    props: z.object({}),
    slots: ["default"],
    description: "Row of Button, LinkButton, Select and RadioSelect elements.",
    example: {},
  },
  Button: {
    props: z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      style: z.enum(["primary", "danger", "default"]).nullish(),
      value: z
        .string()
        .max(
          BUTTON_VALUE_MAX,
          `button value allows at most ${BUTTON_VALUE_MAX} characters`,
        )
        .nullish(),
      actionType: z.enum(["action", "modal"]).nullish(),
      disabled: z.boolean().nullish(),
      tooltip: z.string().min(1).nullish(),
      visibleTo: z.array(z.string().min(1)).min(1).nullish(),
    }),
    slots: [],
    description:
      'Interactive button. id is the action id the bot handles with onAction. Set actionType to "modal" when the app opens a modal after the click. visibleTo hides the button from other people on Slack, and the Web adapter strips it from the card it serves to them and rejects their action; it is not authorization, so check permissions on the server.',
    example: { id: "approve", label: "Approve", style: "primary" },
  },
  LinkButton: {
    props: z.object({
      label: z.string().min(1),
      url: navUrl,
      style: z.enum(["primary", "danger", "default"]).nullish(),
      tooltip: z.string().min(1).nullish(),
      visibleTo: z.array(z.string().min(1)).min(1).nullish(),
    }),
    slots: [],
    description:
      "Button that opens a URL. visibleTo hides the button from other people on Slack, and the Web adapter strips it from the card it serves to them; it is not authorization, so check permissions on the server.",
    example: { label: "Open dashboard", url: "https://vercel.com" },
  },
  Select: {
    props: selectProps,
    slots: [],
    description:
      "Dropdown inside Actions. id is the input id and the selected option value arrives as a form value. dispatchAction makes Slack report each change; other adapters ignore it.",
    example: {
      id: "environment",
      label: "Environment",
      options: [
        { label: "Production", value: "production" },
        { label: "Preview", value: "preview", description: "Branch deploy" },
      ],
      initialOption: "production",
    },
  },
  RadioSelect: {
    props: radioSelectProps,
    slots: [],
    description:
      "Radio group inside Actions. Best for two to five visible choices. dispatchAction makes Slack report each change; other adapters ignore it.",
    example: {
      id: "priority",
      label: "Priority",
      options: [
        { label: "Normal", value: "normal" },
        { label: "Urgent", value: "urgent" },
      ],
    },
  },
};

export type StandardComponentDefinitions = typeof standardComponentDefinitions;

/**
 * Component definitions for modal specs.
 *
 * A modal is a form dialog: the root is a Modal, and its children are inputs,
 * text and fields. Slack, Teams and the other adapters convert the same
 * elements to their own dialog format.
 */
export const modalComponentDefinitions = {
  Modal: {
    props: z.object({
      callbackId: z
        .string()
        .min(1)
        .max(
          CALLBACK_ID_MAX,
          `callbackId allows at most ${CALLBACK_ID_MAX} characters`,
        ),
      title: z.string().min(1),
      submitLabel: z.string().min(1).nullish(),
      closeLabel: z.string().min(1).nullish(),
      notifyOnClose: z.boolean().nullish(),
      privateMetadata: z.string().nullish(),
    }),
    slots: ["default"],
    description:
      "Root of a modal. callbackId identifies the submit, and title shows in the dialog header. Webhook URLs are attached by the app, not the spec.",
    example: {
      callbackId: "edit_deploy",
      title: "Edit deploy",
      submitLabel: "Save",
    },
  },
  TextInput: {
    props: z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      placeholder: z.string().min(1).nullish(),
      initialValue: z.string().nullish(),
      multiline: z.boolean().nullish(),
      maxLength: z.number().int().positive().nullish(),
      optional: z.boolean().nullish(),
    }),
    slots: [],
    description: "Single-line or multiline text field.",
    example: { id: "note", label: "Note", multiline: true, optional: true },
  },
  DateInput: {
    props: z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      placeholder: z.string().min(1).nullish(),
      initialValue: isoDate.nullish(),
      optional: z.boolean().nullish(),
    }),
    slots: [],
    description: "Date picker. initialValue uses YYYY-MM-DD.",
    example: {
      id: "ship_date",
      label: "Ship date",
      initialValue: "2026-01-15",
    },
  },
  NumberInput: {
    props: numberInputProps,
    slots: [],
    description:
      "Number field. Integers unless decimal is true. min and max bound the value.",
    example: {
      id: "replicas",
      label: "Replicas",
      min: 1,
      max: 10,
      initialValue: 2,
    },
  },
  Select: standardComponentDefinitions.Select,
  RadioSelect: standardComponentDefinitions.RadioSelect,
  Text: standardComponentDefinitions.Text,
  Fields: standardComponentDefinitions.Fields,
  Field: standardComponentDefinitions.Field,
};

export type ModalComponentDefinitions = typeof modalComponentDefinitions;
