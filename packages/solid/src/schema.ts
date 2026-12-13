import { defineSchema } from "@json-render/core";

/**
 * The schema for @json-render/solid
 *
 * Defines:
 * - Spec: A flat tree of elements with keys, types, props, and children references
 * - Catalog: Components with props schemas, and optional actions
 */
export const schema = defineSchema(
  (s) => ({
    // What the AI-generated SPEC looks like
    spec: s.object({
      /** Root element key */
      root: s.string(),
      /** Flat map of elements by key */
      elements: s.record(
        s.object({
          /** Component type from catalog */
          type: s.ref("catalog.components"),
          /** Component props */
          props: s.propsOf("catalog.components"),
          /** Child element keys (flat reference) */
          children: s.array(s.string()),
          on: { ...s.any(), ...s.optional() },
          /** Visibility condition */
          visible: { ...s.any(), ...s.optional() },
          /** Repeat children from a state array */
          repeat: { ...s.any(), ...s.optional() },
          watch: { ...s.any(), ...s.optional() },
        }),
      ),
      state: { ...s.record(s.any()), ...s.optional() },
    }),

    // What the CATALOG must provide
    catalog: s.object({
      /** Component definitions */
      components: s.map({
        /** Zod schema for component props */
        props: s.zod(),
        /** Slots for this component. Use ['default'] for children, or named slots like ['header', 'footer'] */
        slots: s.array(s.string()),
        /** Description for AI generation hints */
        description: s.string(),
        /** Example prop values used in prompt examples (auto-generated from Zod schema if omitted) */
        example: s.any(),
      }),
      /** Action definitions (optional) */
      actions: s.map({
        /** Zod schema for action params */
        params: s.zod(),
        /** Description for AI generation hints */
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
        name: "validateForm",
        description:
          "Validate form fields into statePath (default /formValidation). Params: { statePath? }",
      },
    ],
    defaultRules: [
      "Design with clear visual hierarchy using containers, headings, spacing, and status indicators.",
      "Use multi-column layouts for dashboards and comparisons, and vertical layouts for forms and single-column flows.",
      "Use realistic, specific content and never leave sections or sample arrays empty.",
    ],
  },
);

/**
 * Type for the Solid schema
 */
export type SolidSchema = typeof schema;

/**
 * Infer the spec type from a catalog
 */
export type SolidSpec<TCatalog> = typeof schema extends {
  createCatalog: (catalog: TCatalog) => { _specType: infer S };
}
  ? S
  : never;

// Backward compatibility aliases
/** @deprecated Use `schema` instead */
export const elementTreeSchema = schema;
/** @deprecated Use `SolidSchema` instead */
export type ElementTreeSchema = SolidSchema;
/** @deprecated Use `SolidSpec` instead */
export type ElementTreeSpec<T> = SolidSpec<T>;
