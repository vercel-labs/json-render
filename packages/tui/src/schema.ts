import { defineSchema, type Spec } from "@json-render/core";

/**
 * TUI schema definition for generated specs and author catalogs.
 */
export const schema = defineSchema(
  (s) => ({
    spec: s.object({
      root: s.string(),
      state: { ...s.record(s.any()), ...s.optional() },
      elements: s.record(
        s.object({
          type: s.ref("catalog.components"),
          props: s.propsOf("catalog.components"),
          children: s.array(s.string()),
          on: { ...s.eventsOf("catalog.components"), ...s.optional() },
          visible: { ...s.any(), ...s.optional() },
          repeat: { ...s.any(), ...s.optional() },
          watch: { ...s.record(s.any()), ...s.optional() },
        }),
      ),
    }),
    catalog: s.object({
      components: s.map({
        props: s.zod(),
        slots: s.array(s.string()),
        events: s.array(s.string()),
        description: s.string(),
        example: s.any(),
      }),
      actions: s.map({
        params: s.zod(),
        description: s.string(),
      }),
    }),
  }),
  {
    builtInActions: [
      {
        name: "setState",
        description:
          "Update a value in state at the given path. Params: { statePath: string, value: any }",
      },
      {
        name: "pushState",
        description:
          'Append a value to an array in state. Params: { statePath: string, value: any, clearStatePath?: string }. Value can contain {"$state":"/path"} refs and "$id" tokens.',
      },
      {
        name: "removeState",
        description:
          "Remove an item from an array in state by index. Params: { statePath: string, index: number }",
      },
      {
        name: "exit",
        description:
          "Exit the TUI session and return an optional structured result. Params: { code?: number, result?: any }",
      },
    ],
    defaultRules: [
      "Keep element trees intact: every child key must exist, and every element includes children (use [] for leaves).",
      "Put visible, on, repeat, and watch on the element object, not inside props.",
      "Use Stack for layout, borders, padding, and gap; render content in children.",
      "Use semantic tones for emphasis: primary, success, destructive, muted, code, heading, link.",
      "Use Dialog for modals, Button for approval triggers, and Table for tabular inspection.",
      "Use exit when the TUI should return a decision or result to the caller.",
    ],
  },
);

/**
 * TUI schema type.
 */
export type TuiSchema = typeof schema;

/**
 * TUI spec type.
 */
export type TuiSpec = Spec;
