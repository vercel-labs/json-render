import { defineSchema } from "@json-render/core";

/**
 * The schema for @json-render/chat
 *
 * Specs use the same flat { root, elements } format as the other renderers.
 * The root element is a Card, and every element maps to a Chat SDK card
 * element, so one spec renders on every Chat SDK adapter.
 */
export const schema = defineSchema(
  (s) => ({
    spec: s.object({
      root: s.string(),
      elements: s.record(
        s.object({
          type: s.ref("catalog.components"),
          props: s.propsOf("catalog.components"),
          children: s.array(s.string()),
          visible: { ...s.any(), ...s.optional() },
          repeat: { ...s.any(), ...s.optional() },
        }),
      ),
      /**
       * Initial state. `toCard` and `toModal` resolve `$state`, `$item`,
       * `$index`, and `$template` expressions against it, so validation has to
       * keep it instead of stripping it.
       */
      state: { ...s.record(s.any()), ...s.optional() },
    }),
    catalog: s.object({
      components: s.map({
        props: s.zod(),
        slots: s.array(s.string()),
        description: s.string(),
        example: s.any(),
      }),
    }),
  }),
  {
    defaultRules: [
      "The root element MUST be a Card. Every other element is a descendant of it. To group items inside the message, use Section, not another Card.",
      "State expressions, repeat and visible resolve when the card is built. Select and RadioSelect route events to bot handlers; there is no client-side state binding, so do not use $bindState or $bindItem.",
      "Pick components by the shape of the data: Fields for key numbers, Table for rows, Chart for trends, TaskList for task status, Feedback for response ratings, and Actions for next steps. Columns and Carousel contain Section or Card items; adapters without their layout hints stack the items.",
      'For a Table backed by state, set rows to { "$state": "/path" } where the path holds an array of rows (arrays or objects with one value per header).',
      "Text content uses markdown: **bold**, _italic_, `code` and [label](https://url). Do not use headings inside Text.",
      "Field elements MUST be children of a Fields element. Button, LinkButton, Select and RadioSelect elements MUST be children of an Actions element. TaskList holds Task elements.",
      "Control ids MUST be unique within one Actions element and at most 255 characters. For one control per item, repeat a Section that holds the Actions and keep a fixed id.",
      "Every series in a bar, line or area Chart has exactly one value per category, in category order.",
      'Every element MUST include a "children" array. Leaf elements use "children": [].',
    ],
  },
);

export type ChatSchema = typeof schema;

/**
 * The schema for @json-render/chat modals
 *
 * Modals are form dialogs. The root element is a Modal, its children are
 * inputs, text and fields, and the submitted values arrive keyed by input id.
 */
export const modalSchema = defineSchema(
  (s) => ({
    spec: s.object({
      root: s.string(),
      elements: s.record(
        s.object({
          type: s.ref("catalog.components"),
          props: s.propsOf("catalog.components"),
          children: s.array(s.string()),
          visible: { ...s.any(), ...s.optional() },
          repeat: { ...s.any(), ...s.optional() },
        }),
      ),
      /** Initial state, resolved by `toModal` the same way as a card. */
      state: { ...s.record(s.any()), ...s.optional() },
    }),
    catalog: s.object({
      components: s.map({
        props: s.zod(),
        slots: s.array(s.string()),
        description: s.string(),
        example: s.any(),
      }),
    }),
  }),
  {
    defaultRules: [
      "The root element MUST be a Modal. Its children are TextInput, DateInput, NumberInput, Select, RadioSelect, Text and Fields elements.",
      "Field elements MUST be children of a Fields element. Inputs and Text are leaves and have no children.",
      "Input ids MUST be unique across the whole modal and at most 255 characters. The submitted form arrives keyed by id.",
      "DateInput initialValue uses YYYY-MM-DD. NumberInput holds integers unless decimal is true, and initialValue MUST stay within min and max.",
      "Select and RadioSelect option values MUST be unique, and initialOption MUST match one of them.",
      "A modal is static markup. $state, $item, $index, $template, repeat and visible are resolved when the modal is built, so do not use $bindState or $bindItem.",
      'Every element MUST include a "children" array. Leaf elements use "children": [].',
    ],
  },
);

export type ChatModalSchema = typeof modalSchema;
