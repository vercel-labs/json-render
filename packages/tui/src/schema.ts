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
        description: "Set state at statePath. Params: { statePath, value }",
      },
      {
        name: "pushState",
        description:
          'Append to state array. Params: { statePath, value, clearStatePath? } (supports $state and "$id")',
      },
      {
        name: "removeState",
        description:
          "Remove from state array by index. Params: { statePath, index }",
      },
      {
        name: "exit",
        description:
          "Exit the TUI session and return an optional structured result. Params: { code?: number, result?: any }",
      },
    ],
    defaultRules: [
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
