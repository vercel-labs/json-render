import {
  defineSchema,
  type Catalog,
  type InferSpec,
  type Schema,
  type SchemaType,
} from "@json-render/core";
import type { ZodObject } from "zod";

/**
 * The schema for @json-render/react
 *
 * Defines:
 * - Spec: A flat tree of elements with keys, types, props, and children references
 * - Catalog: Components with props schemas, and optional actions
 */
const generationSchema = defineSchema(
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
          slots: { ...s.record(s.array(s.string())), ...s.optional() },
          /** Bind declared component events to catalog actions */
          on: { ...s.eventsOf("catalog.components"), ...s.optional() },
          /** Visibility condition */
          visible: { ...s.any(), ...s.optional() },
          /** Repeat children from a state array */
          repeat: { ...s.any(), ...s.optional() },
          watch: { ...s.any(), ...s.optional() },
        }),
      ),
    }),

    // What the CATALOG must provide
    catalog: s.object({
      /** Component definitions */
      components: s.map({
        /** Zod schema for component props */
        props: s.zod(),
        /** Slots for this component. Use ['default'] for children, or named slots like ['header', 'footer'] */
        slots: s.array(s.string()),
        /** Events this component can emit, for element-level `on` bindings */
        events: s.array(s.string()),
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
        description:
          "Update a value in the state model at the given statePath. Params: { statePath: string, value: any }",
      },
      {
        name: "pushState",
        description:
          'Append an item to an array in state. Params: { statePath: string, value: any, clearStatePath?: string }. Value can contain {"$state":"/path"} refs and "$id" for auto IDs.',
      },
      {
        name: "removeState",
        description:
          "Remove an item from an array in state by index. Params: { statePath: string, index: number }",
      },
      {
        name: "validateForm",
        description:
          "Validate all registered form fields and write the result to state. Params: { statePath?: string }. Defaults to /formValidation. Result: { valid: boolean, errors: Record<string, string[]> }.",
      },
      {
        name: "push",
        description:
          "Navigate to a screen. Pushes the current screen onto /navStack and sets /currentScreen. Params: { screen: string }",
      },
      {
        name: "pop",
        description:
          "Navigate back to the previous screen. Pops the last entry from /navStack and restores /currentScreen. No params.",
      },
    ],
    defaultRules: [
      // Element integrity
      "CRITICAL INTEGRITY CHECK: Before outputting ANY element that references children, you MUST have already output (or will output) each child as its own element. If an element has children: ['a', 'b'], then elements 'a' and 'b' MUST exist. A missing child element causes that entire branch of the UI to be invisible.",
      "SELF-CHECK: After generating all elements, mentally walk the tree from root. Every key in every children array must resolve to a defined element. If you find a gap, output the missing element immediately.",
      'REQUIRED FIELDS: Every element MUST include a "children" array. Leaf elements (text, badges, inputs, images) use an empty array: "children": []. Omitting "children" fails validation.',
      'NAMED SLOTS: Use "children" for the default slot. For other slots declared by the component, use a top-level "slots" object that maps each slot name to child element keys, for example {"slots":{"header":["heading"],"footer":["actions"]}}. Never use "slots.default". Every referenced key must exist.',
      'FILTERED LISTS: To render only the items matching a field value (kanban columns, tabbed lists, status sections), put "repeat" and a "visible" condition with $item on the same container element: {"repeat": {"statePath": "/tasks", "key": "id"}, "visible": {"$item": "status", "eq": "todo"}} renders one child per matching item. A visible condition object must use exactly one of $state, $item, $index, or $value — never combine them in one object.',

      // Field placement
      'CRITICAL: The "visible" field goes on the ELEMENT object, NOT inside "props". Correct: {"type":"<ComponentName>","props":{},"visible":{"$state":"/tab","eq":"home"},"children":[...]}.',
      'CRITICAL: The "on" field goes on the ELEMENT object, NOT inside "props". Use on.press, on.change, on.submit etc. NEVER put action/actionParams inside props.',

      // State and data
      "When the user asks for a UI that displays data (e.g. blog posts, products, users), ALWAYS include a state field with realistic sample data. The state field is a top-level field on the spec (sibling of root/elements).",
      'When building repeating content backed by a state array (e.g. posts, products, items), use the "repeat" field on a container element. Example: { "type": "<ContainerComponent>", "props": {}, "repeat": { "statePath": "/posts", "key": "id" }, "children": ["post-card"] }. For a nested list stored on the enclosing item, use "repeat": { "statePath": { "$item": "comments" }, "key": "id" }. The $item statePath form is valid only inside another repeat. Replace <ContainerComponent> with an appropriate component from the AVAILABLE COMPONENTS list. Inside repeated children, use { "$item": "field" } to read a field from the current item, and { "$index": true } for the current array index. For two-way binding to an item field use { "$bindItem": "completed" }. Do NOT hardcode individual elements for each array item.',

      // Design quality
      "Design with visual hierarchy: use container components to group content, heading components for section titles, proper spacing, and status indicators. ONLY use components from the AVAILABLE COMPONENTS list.",
      "For data-rich UIs, use multi-column layout components if available. For forms and single-column content, use vertical layout components. ONLY use components from the AVAILABLE COMPONENTS list.",
      "Always include realistic, professional-looking sample data. For blogs include 3-4 posts with varied titles, authors, dates, categories. For products include names, prices, images. Never leave data empty.",
    ],
  },
);

/**
 * Type-level marker for the optional runtime `state` object. It never appears
 * in the generation definition; inference maps it to `Record<string, unknown>`.
 */
type ReactRuntimeStateType = {
  kind: "record";
  inner: { kind: "runtimeState" };
  optional: true;
};

type ReactSpecShape = NonNullable<
  (typeof generationSchema)["definition"]["spec"]["inner"]
>;

/**
 * Definition type for the React runtime catalog: the generation spec plus the
 * optional `state` object the runtime preserves. Only the inferred output
 * types gain `state`; `jsonSchema()` and `prompt()` keep describing the
 * generation spec.
 */
type ReactSchemaDefinition = Omit<
  (typeof generationSchema)["definition"],
  "spec"
> & {
  spec: SchemaType<"object", ReactSpecShape & { state: ReactRuntimeStateType }>;
};

export const schema =
  generationSchema as unknown as Schema<ReactSchemaDefinition>;

// The runtime spec accepts optional initial state. Structured generation keeps
// the original definition, so `jsonSchema()` and `prompt()` are unchanged;
// only validation learns about the optional `state` object.
const stateShape = defineSchema((s) => ({
  spec: s.object({
    state: { ...s.record(s.any()), ...s.optional() },
  }),
  catalog: s.object({}),
}))
  .createCatalog({})
  .zodSchema() as ZodObject;

const createGenerationCatalog = schema.createCatalog;

schema.createCatalog = function createRuntimeCatalog<
  TCatalog extends Parameters<typeof createGenerationCatalog>[0],
>(this: ReactSchema, data: TCatalog) {
  const catalog = createGenerationCatalog.call(
    this,
    data,
  ) as unknown as Catalog<typeof schema.definition, TCatalog>;
  // A schema built from a custom definition owns its own state handling.
  if (this.definition !== schema.definition) return catalog;

  const runtimeGenerationSchema = catalog.zodSchema() as unknown as ZodObject;
  let runtimeSchema: ZodObject | undefined;
  const getRuntimeSchema = () =>
    (runtimeSchema ??= runtimeGenerationSchema.extend(stateShape.shape));
  const validateGeneration = catalog.validate;

  catalog.validate = (input, options) => {
    const result = validateGeneration(input, options);
    const state = stateShape.safeParse(input);
    if (!result.success) {
      if (state.success) return result;
      // A non-object input already fails once at the root, so parsing it for
      // `state` would only duplicate that issue.
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return result;
      }
      // Keep the issues from the directive-aware parse and append the `state`
      // issues; re-parsing without `options` would flag valid custom
      // directive expressions as prop errors. Appending to the error from that
      // parse keeps `zod` a type-only import instead of a runtime dependency.
      const error = result.error;
      if (!error) return result;
      error.addIssues(state.error.issues);
      return result;
    }
    if (!state.success) return { success: false, error: state.error };
    const data = result.data;
    if (!data) return result;
    if (!("state" in state.data)) return result;
    return {
      success: true,
      data: {
        ...data,
        state: state.data.state as Record<string, unknown> | undefined,
      },
    };
  };

  catalog.zodSchema = getRuntimeSchema as unknown as typeof catalog.zodSchema;
  return catalog;
};

/**
 * Type for the React schema
 */
export type ReactSchema = typeof schema;

/**
 * Infer the spec type from a catalog
 */
export type ReactSpec<TCatalog> = typeof schema extends {
  createCatalog: (catalog: TCatalog) => { _specType: unknown };
}
  ? InferSpec<typeof schema.definition, TCatalog>
  : never;

// Backward compatibility aliases
/** @deprecated Use `schema` instead */
export const elementTreeSchema = schema;
/** @deprecated Use `ReactSchema` instead */
export type ElementTreeSchema = ReactSchema;
/** @deprecated Use `ReactSpec` instead */
export type ElementTreeSpec<T> = ReactSpec<T>;
