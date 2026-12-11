import {
  defineSchema,
  type Catalog,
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
      {
        name: "push",
        description:
          "Push screen onto /navStack and set /currentScreen. Params: { screen }",
      },
      {
        name: "pop",
        description: "Pop /navStack and restore /currentScreen.",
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
  createCatalog: (catalog: TCatalog) => { _specType: infer S };
}
  ? S
  : never;

// Backward compatibility aliases
/** @deprecated Use `schema` instead */
export const elementTreeSchema = schema;
/** @deprecated Use `ReactSchema` instead */
export type ElementTreeSchema = ReactSchema;
/** @deprecated Use `ReactSpec` instead */
export type ElementTreeSpec<T> = ReactSpec<T>;
