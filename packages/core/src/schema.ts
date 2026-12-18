import { z } from "zod";
import {
  ActionBindingSchema,
  ActionConfirmSchema,
  type ActionBinding,
} from "./actions";
import type { EditMode } from "./edit-modes";
import { buildEditInstructions } from "./edit-modes";
import {
  createDirectiveRegistry,
  type DirectiveDefinition,
  type DirectiveRegistry,
} from "./directives";
import { isPropExpression } from "./props";

/**
 * Schema builder primitives
 */
export interface SchemaBuilder {
  /** String type */
  string(): SchemaType<"string">;
  /** Number type */
  number(): SchemaType<"number">;
  /** Boolean type */
  boolean(): SchemaType<"boolean">;
  /** Array of type */
  array<T extends SchemaType>(item: T): SchemaType<"array", T>;
  /** Object with shape */
  object<T extends Record<string, SchemaType>>(
    shape: T,
  ): SchemaType<"object", T>;
  /** Record/map with value type */
  record<T extends SchemaType>(value: T): SchemaType<"record", T>;
  /** Any type */
  any(): SchemaType<"any">;
  /** Placeholder for user-provided Zod schema */
  zod(): SchemaType<"zod">;
  /** Reference to catalog key (e.g., 'catalog.components') */
  ref<Path extends string>(path: Path): SchemaType<"ref", Path>;
  /** Props from referenced catalog entry */
  propsOf<Path extends string>(path: Path): SchemaType<"propsOf", Path>;
  /** Event bindings for the events declared by referenced catalog entries */
  eventsOf<Path extends string>(path: Path): SchemaType<"eventsOf", Path>;
  /** Map of named entries with shared shape */
  map<T extends Record<string, SchemaType>>(
    entryShape: T,
  ): SchemaType<"map", T>;
  /** Optional modifier */
  optional(): { optional: true };
}

/**
 * Schema type representation
 */
export interface SchemaType<TKind extends string = string, TInner = unknown> {
  kind: TKind;
  inner?: TInner;
  optional?: boolean;
}

/**
 * Schema definition shape
 */
export interface SchemaDefinition<
  TSpec extends SchemaType = SchemaType,
  TCatalog extends SchemaType = SchemaType,
> {
  /** What the AI-generated spec looks like */
  spec: TSpec;
  /** What the catalog must provide */
  catalog: TCatalog;
}

/**
 * Schema instance with methods
 */
export interface Schema<TDef extends SchemaDefinition = SchemaDefinition> {
  /** The schema definition */
  readonly definition: TDef;
  /** Custom prompt template for this schema */
  readonly promptTemplate?: PromptTemplate;
  /** Default rules baked into the schema (injected before customRules) */
  readonly defaultRules?: string[];
  /** Built-in actions always available at runtime (injected into prompts automatically) */
  readonly builtInActions?: BuiltInAction[];
  /** Create a catalog from this schema */
  createCatalog<TCatalog extends InferCatalogInput<TDef["catalog"]>>(
    catalog: TCatalog,
  ): Catalog<TDef, TCatalog>;
}

/**
 * Catalog instance with methods. `TCatalog` defaults to `any` because the
 * inferred spec type is invariant in it, so a bare `Catalog` accepts any
 * concrete catalog.
 */
export interface Catalog<
  TDef extends SchemaDefinition = SchemaDefinition,
  TCatalog = any,
> {
  /** The schema this catalog is based on */
  readonly schema: Schema<TDef>;
  /** The catalog data */
  readonly data: TCatalog;
  /** Component names */
  readonly componentNames: string[];
  /** Action names */
  readonly actionNames: string[];
  /** Generate system prompt for AI */
  prompt(options?: PromptOptions): string;
  /** Export as JSON Schema for structured outputs */
  jsonSchema(options?: JsonSchemaOptions): object;
  /** Validate a spec against this catalog */
  validate(
    spec: unknown,
    options?: ValidateOptions,
  ): SpecValidationResult<InferSpec<TDef, TCatalog>>;
  /** Get the Zod schema for the spec */
  zodSchema(): z.ZodType<InferSpec<TDef, TCatalog>>;
  /** Type helper for the spec type */
  readonly _specType: InferSpec<TDef, TCatalog>;
}

/**
 * Options for spec validation
 */
export interface ValidateOptions {
  /** Custom directives registered for runtime resolution */
  directives?: DirectiveDefinition[];
}

/**
 * Options for JSON Schema export
 */
export interface JsonSchemaOptions {
  /**
   * When true, produces a strict JSON Schema subset compatible with
   * LLM structured output APIs (OpenAI, Google Gemini, Anthropic, etc.).
   * This ensures:
   * - `additionalProperties: false` on every object
   * - All object properties listed in `required` (optionals use nullable types)
   * - Record/map types converted to fixed-key objects
   *
   * **Limitation:** Record types (dynamic-key maps) cannot be represented in
   * strict JSON Schema because `additionalProperties` must be `false`. They
   * are emitted as `{ type: "object", properties: {}, additionalProperties: false }`.
   * The LLM prompt (via `catalog.prompt()`) still describes the full structure,
   * so the model can produce valid output even though the JSON Schema for
   * record entries is opaque.
   */
  strict?: boolean;
}

/**
 * Named regions of the generated system prompt
 */
export type PromptSection =
  | "format"
  | "examples"
  | "state"
  | "components"
  | "actions"
  | "rules";

/**
 * Selects which prompt sections are generated. `include` wins over `exclude`.
 */
export interface PromptSectionFilter {
  include?: PromptSection[];
  exclude?: PromptSection[];
}

/**
 * Selects which catalog components are described in the prompt. `include` wins over `exclude`.
 */
export interface PromptComponentFilter {
  include?: string[];
  exclude?: string[];
}

/**
 * Prompt generation options
 */
export interface PromptOptions {
  /** Custom system message intro */
  system?: string;
  /** Additional rules to append */
  customRules?: string[];
  /**
   * Output mode for the generated prompt.
   *
   * - `"standalone"` (default): The LLM should output only JSONL patches (no prose).
   * - `"inline"`: The LLM should respond conversationally first, then output JSONL patches.
   *   Includes rules about interleaving text with JSONL and not wrapping in code fences.
   *
   * @deprecated `"generate"` — use `"standalone"` instead.
   * @deprecated `"chat"` — use `"inline"` instead.
   */
  mode?: "standalone" | "inline" | "generate" | "chat";
  /** Edit modes to document in the system prompt. Default: `["patch"]`. */
  editModes?: EditMode[];
  /**
   * Custom directives to include in the system prompt.
   * Each directive's schema is auto-described; the optional `description`
   * field adds behavioral context. Pass the same array used at runtime.
   */
  directives?: DirectiveDefinition[];
  /**
   * Restrict the components described in the prompt. Unknown names are reported
   * on the console. Filtered catalogs are passed to `promptTemplate` as well.
   */
  components?: PromptComponentFilter;
  /**
   * Restrict the prompt sections to generate. Unknown names are reported on the
   * console. Defaults to every section, in canonical order. Applies to the
   * default JSONL prompt generator; custom `promptTemplate` functions (including
   * bundled app/timeline schemas) receive `options.sections` via
   * {@link PromptContext} and control their own layout.
   */
  sections?: PromptSectionFilter;
}

/**
 * Context provided to prompt templates
 */
export interface PromptContext<TCatalog = unknown> {
  /** The catalog data */
  catalog: TCatalog;
  /** Component names from the catalog */
  componentNames: string[];
  /** Action names from the catalog (if any) */
  actionNames: string[];
  /** Prompt options provided by the user */
  options: PromptOptions;
  /** Helper to format a Zod type as a human-readable string */
  formatZodType: (schema: z.ZodType) => string;
}

/**
 * Prompt template function type
 */
export type PromptTemplate<TCatalog = unknown> = (
  context: PromptContext<TCatalog>,
) => string;

/**
 * A built-in action that is always available regardless of catalog configuration.
 * These are handled by the runtime (e.g. ActionProvider) and injected into prompts
 * automatically so the LLM knows about them.
 */
export interface BuiltInAction {
  /** Action name (e.g. "setState") */
  name: string;
  /** Human-readable description for the LLM */
  description: string;
}

/**
 * Schema options
 */
export interface SchemaOptions<TCatalog = unknown> {
  /** Custom prompt template for this schema */
  promptTemplate?: PromptTemplate<TCatalog>;
  /** Default rules baked into the schema (injected before customRules in prompts) */
  defaultRules?: string[];
  /**
   * Built-in actions that are always available regardless of catalog configuration.
   * These are injected into prompts automatically so the LLM knows about them,
   * but they don't require handlers in defineRegistry because the runtime
   * (e.g. ActionProvider) handles them directly.
   */
  builtInActions?: BuiltInAction[];
}

/**
 * Spec validation result
 */
export interface SpecValidationResult<T> {
  success: boolean;
  data?: T;
  error?: z.ZodError;
}

// =============================================================================
// Catalog Type Inference Helpers
// =============================================================================

/**
 * Extract the components map type from a catalog
 * @example type Components = InferCatalogComponents<typeof myCatalog>;
 */
export type InferCatalogComponents<C extends Catalog> =
  C extends Catalog<SchemaDefinition, infer TCatalog>
    ? TCatalog extends { components: infer Comps }
      ? Comps
      : never
    : never;

/**
 * Extract the actions map type from a catalog
 * @example type Actions = InferCatalogActions<typeof myCatalog>;
 */
export type InferCatalogActions<C extends Catalog> =
  C extends Catalog<SchemaDefinition, infer TCatalog>
    ? TCatalog extends { actions: infer Acts }
      ? Acts
      : never
    : never;

/**
 * Infer component props from a catalog by component name
 * @example type ButtonProps = InferComponentProps<typeof myCatalog, 'Button'>;
 */
export type InferComponentProps<
  C extends Catalog,
  K extends keyof InferCatalogComponents<C>,
> = InferCatalogComponents<C>[K] extends { props: z.ZodType<infer P> }
  ? P
  : never;

/**
 * Infer action params from a catalog by action name
 * @example type ViewCustomersParams = InferActionParams<typeof myCatalog, 'viewCustomers'>;
 */
export type InferActionParams<
  C extends Catalog,
  K extends keyof InferCatalogActions<C>,
> = InferCatalogActions<C>[K] extends { params: z.ZodType<infer P> }
  ? P
  : never;

// =============================================================================
// Internal Type Inference Helpers
// =============================================================================

export type InferCatalogInput<T> =
  T extends SchemaType<"object", infer Shape>
    ? { [K in keyof Shape]: InferCatalogField<Shape[K]> }
    : never;

type InferCatalogField<T> =
  T extends SchemaType<"map", infer EntryShape>
    ? Record<
        string,
        // Only 'props' is required, rest are optional
        InferMapEntryRequired<EntryShape> &
          Partial<InferMapEntryOptional<EntryShape>>
      >
    : T extends SchemaType<"zod">
      ? z.ZodType
      : T extends SchemaType<"string">
        ? string
        : T extends SchemaType<"number">
          ? number
          : T extends SchemaType<"boolean">
            ? boolean
            : T extends SchemaType<"array", infer Item>
              ? InferCatalogField<Item>[]
              : T extends SchemaType<"object", infer Shape>
                ? { [K in keyof Shape]: InferCatalogField<Shape[K]> }
                : unknown;

// Extract required fields (props is always required)
type InferMapEntryRequired<T> = {
  [K in keyof T as K extends "props" ? K : never]: InferMapEntryField<T[K]>;
};

// Extract optional fields (everything except props)
type InferMapEntryOptional<T> = {
  [K in keyof T as K extends "props" ? never : K]: InferMapEntryField<T[K]>;
};

type InferMapEntryField<T> =
  T extends SchemaType<"zod">
    ? z.ZodType
    : T extends SchemaType<"string">
      ? string
      : T extends SchemaType<"number">
        ? number
        : T extends SchemaType<"boolean">
          ? boolean
          : T extends SchemaType<"array", infer Item>
            ? InferMapEntryField<Item>[]
            : T extends SchemaType<"object", infer Shape>
              ? { [K in keyof Shape]: InferMapEntryField<Shape[K]> }
              : unknown;

// Spec inference (simplified - will be expanded)
/**
 * Infer the spec type from a schema definition. Passing the catalog data keeps
 * the literal component and action keys in `ref` fields. `props` stays open
 * because raw specs may hold prop expressions such as `{ "$state": "/path" }`.
 */
export type InferSpec<TDef extends SchemaDefinition, TCatalog> = TDef extends {
  spec: SchemaType<"object", infer Shape>;
}
  ? InferSpecObject<Shape, TCatalog>
  : unknown;

type InferSpecObject<Shape, TCatalog> = {
  [K in keyof Shape as Shape[K] extends { optional: true }
    ? never
    : K]: InferSpecField<Shape[K], TCatalog>;
} & {
  [K in keyof Shape as Shape[K] extends { optional: true }
    ? K
    : never]?: InferSpecField<Shape[K], TCatalog>;
};

type InferSpecField<T, TCatalog> =
  T extends SchemaType<"string">
    ? string
    : T extends SchemaType<"number">
      ? number
      : T extends SchemaType<"boolean">
        ? boolean
        : T extends SchemaType<"array", infer Item>
          ? InferSpecField<Item, TCatalog>[]
          : T extends SchemaType<"object", infer Shape>
            ? InferSpecObject<Shape, TCatalog>
            : T extends SchemaType<"record", infer Value>
              ? Record<string, InferSpecField<Value, TCatalog>>
              : T extends SchemaType<"ref", infer Path>
                ? InferRefType<Path, TCatalog>
                : T extends SchemaType<"propsOf">
                  ? Record<string, unknown>
                  : T extends SchemaType<"eventsOf">
                    ? Record<string, ActionBinding | ActionBinding[]>
                    : T extends SchemaType<"any">
                      ? any
                      : unknown;

type StringCatalogKeys<T> = Extract<keyof T, string | number>;

/**
 * Keys a catalog reference accepts: the literal catalog keys, or `string` when
 * the referenced section is empty, optional, or keyed by an index signature.
 */
export type CatalogReferenceKeys<T> = [StringCatalogKeys<T>] extends [never]
  ? string
  : {} extends Pick<T, StringCatalogKeys<T>>
    ? string
    : `${StringCatalogKeys<T>}`;

type InferRefType<Path, TCatalog> = Path extends `catalog.${infer Key}`
  ? Key extends keyof TCatalog
    ? CatalogReferenceKeys<TCatalog[Key]>
    : string
  : string;

/**
 * Create the schema builder
 */
function createBuilder(): SchemaBuilder {
  return {
    string: () => ({ kind: "string" }),
    number: () => ({ kind: "number" }),
    boolean: () => ({ kind: "boolean" }),
    array: (item) => ({ kind: "array", inner: item }),
    object: (shape) => ({ kind: "object", inner: shape }),
    record: (value) => ({ kind: "record", inner: value }),
    any: () => ({ kind: "any" }),
    zod: () => ({ kind: "zod" }),
    ref: (path) => ({ kind: "ref", inner: path }),
    propsOf: (path) => ({ kind: "propsOf", inner: path }),
    eventsOf: (path) => ({ kind: "eventsOf", inner: path }),
    map: (entryShape) => ({ kind: "map", inner: entryShape }),
    optional: () => ({ optional: true }),
  };
}

/**
 * Define a schema using the builder pattern
 */
export function defineSchema<TDef extends SchemaDefinition>(
  builder: (s: SchemaBuilder) => TDef,
  options?: SchemaOptions,
): Schema<TDef> {
  const s = createBuilder();
  const definition = builder(s);

  return {
    definition,
    promptTemplate: options?.promptTemplate,
    defaultRules: options?.defaultRules,
    builtInActions: options?.builtInActions,
    createCatalog<TCatalog extends InferCatalogInput<TDef["catalog"]>>(
      catalog: TCatalog,
    ): Catalog<TDef, TCatalog> {
      return createCatalogFromSchema(this as Schema<TDef>, catalog);
    },
  };
}

/**
 * Create a catalog from a schema (internal)
 */
function createCatalogFromSchema<TDef extends SchemaDefinition, TCatalog>(
  schema: Schema<TDef>,
  catalogData: TCatalog,
): Catalog<TDef, TCatalog> {
  // Extract component and action names
  const components = (catalogData as Record<string, unknown>).components as
    | Record<string, unknown>
    | undefined;
  const actions = (catalogData as Record<string, unknown>).actions as
    | Record<string, unknown>
    | undefined;

  const componentNames = components ? Object.keys(components) : [];
  const actionNames = actions ? Object.keys(actions) : [];

  // Build the Zod schema for validation
  const zodSchema = buildZodSchemaFromDefinition(
    schema.definition,
    catalogData,
    undefined,
    schema.builtInActions ?? [],
  );

  return {
    schema,
    data: catalogData,
    componentNames,
    actionNames,

    prompt(options: PromptOptions = {}): string {
      return generatePrompt(this, options);
    },

    jsonSchema(options: JsonSchemaOptions = {}): object {
      return zodToJsonSchema(zodSchema, options.strict ?? false);
    },

    validate(
      spec: unknown,
      options?: ValidateOptions,
    ): SpecValidationResult<InferSpec<TDef, TCatalog>> {
      const activeSchema = options?.directives?.length
        ? buildZodSchemaFromDefinition(
            schema.definition,
            catalogData,
            createDirectiveRegistry(options.directives),
            schema.builtInActions ?? [],
          )
        : zodSchema;
      const result = activeSchema.safeParse(spec);
      if (result.success) {
        return {
          success: true,
          data: result.data as InferSpec<TDef, TCatalog>,
        };
      }
      return { success: false, error: result.error };
    },

    zodSchema(): z.ZodType<InferSpec<TDef, TCatalog>> {
      return zodSchema as z.ZodType<InferSpec<TDef, TCatalog>>;
    },

    get _specType(): InferSpec<TDef, TCatalog> {
      throw new Error("_specType is only for type inference");
    },
  };
}

/**
 * Build Zod schema from schema definition
 */
function buildZodSchemaFromDefinition(
  definition: SchemaDefinition,
  catalogData: unknown,
  directives?: DirectiveRegistry,
  builtInActions: BuiltInAction[] = [],
): z.ZodType {
  return buildZodType(definition.spec, {
    catalogData,
    directives,
    builtInActions,
  });
}

interface BuildContext {
  catalogData: unknown;
  directives?: DirectiveRegistry;
  builtInActions: BuiltInAction[];
}

function buildZodType(
  schemaType: SchemaType,
  context: BuildContext,
): z.ZodType {
  switch (schemaType.kind) {
    case "string":
      return z.string();
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "any":
      return z.any();
    case "array": {
      const inner = buildZodType(schemaType.inner as SchemaType, context);
      return z.array(inner);
    }
    case "object": {
      const shape = schemaType.inner as Record<string, SchemaType>;
      const propsPairs = findPropsPairs(shape, context.catalogData);
      const pairedPropsKeys = new Set(propsPairs.map((pair) => pair.propsKey));
      const zodShape: Record<string, z.ZodType> = {};
      for (const [key, value] of Object.entries(shape)) {
        // Props paired with a sibling ref are checked against the entry it
        // selects; the field itself stays open here.
        let zodType = pairedPropsKeys.has(key)
          ? z.record(z.string(), z.unknown())
          : buildZodType(value, context);
        if (value.optional) {
          zodType = zodType.optional();
        }
        zodShape[key] = zodType;
      }
      const objectType = z.object(zodShape);
      if (propsPairs.length === 0) {
        return objectType;
      }
      return objectType.superRefine((value, ctx) => {
        const fields = value as Record<string, unknown>;
        for (const { refKey, propsKey, entries } of propsPairs) {
          const selected = fields[refKey];
          const props = fields[propsKey];
          if (typeof selected !== "string" || props === undefined) continue;
          if (!Object.prototype.hasOwnProperty.call(entries, selected)) {
            continue;
          }
          const propsSchema = entries[selected]?.props;
          if (!propsSchema) continue;
          for (const issue of validatePropsAllowingExpressions(
            propsSchema,
            props,
            context.directives,
          )) {
            ctx.addIssue({ ...issue, path: [propsKey, ...issue.path] });
          }
        }
      });
    }
    case "record": {
      const inner = buildZodType(schemaType.inner as SchemaType, context);
      return z.record(z.string(), inner);
    }
    case "ref": {
      // Reference to catalog key - create enum of valid keys
      const path = schemaType.inner as string;
      const keys = getKeysFromPath(path, context.catalogData);
      if (keys.length === 0) {
        return z.string();
      }
      if (keys.length === 1) {
        return z.literal(keys[0]!);
      }
      return z.enum(keys as [string, ...string[]]);
    }
    case "propsOf": {
      // Props from catalog entry - create union of all props schemas
      const path = schemaType.inner as string;
      const propsSchemas = getPropsFromPath(path, context.catalogData);
      if (propsSchemas.length === 0) {
        return z.record(z.string(), z.unknown());
      }
      if (propsSchemas.length === 1) {
        return propsSchemas[0]!;
      }
      // Unpaired props stay open here; the object case checks a props field
      // against the entry its sibling ref selects.
      return z.record(z.string(), z.unknown());
    }
    case "eventsOf": {
      const path = schemaType.inner as string;
      return buildEventsSchema(
        getEventsFromPath(path, context.catalogData),
        getKeysFromPath("catalog.actions", context.catalogData),
        context.builtInActions,
      );
    }
    default:
      return z.unknown();
  }
}

/**
 * Zod schema for an element-level `on` field.
 *
 * Each key is an event name declared by the catalog entries at the referenced
 * path (collected across the catalog, since the element's component type is
 * not known while the schema is built). Each value is one action binding or an
 * array of them, and action names are limited to the catalog's actions and the
 * schema's built-in actions.
 */
function buildEventsSchema(
  events: string[],
  catalogActionNames: string[],
  builtInActions: BuiltInAction[],
): z.ZodType {
  const actionNames = [
    ...new Set([
      ...catalogActionNames,
      ...builtInActions.map((action) => action.name),
    ]),
  ];
  const action =
    actionNames.length > 0
      ? z.enum(actionNames as [string, ...string[]])
      : z.string();
  // Params resolve at runtime, so they may hold nested JSON and expressions.
  // Optional fields accept null because strict JSON Schema renders optional
  // properties as required nullable placeholders.
  const params = z.record(z.string(), z.unknown()).nullish();
  const invocation = z.object({ action, params });
  const successStep = z.union([
    z.object({ navigate: z.string() }),
    z.object({ set: z.record(z.string(), z.unknown()) }),
    invocation,
  ]);
  const errorStep = z.union([
    z.object({ set: z.record(z.string(), z.unknown()) }),
    invocation,
  ]);
  // The dialog's optional labels are required nullable placeholders in strict
  // JSON Schema, so accept null for them and drop it before validation.
  const confirm = ActionConfirmSchema.extend({
    confirmLabel: z.string().nullish(),
    cancelLabel: z.string().nullish(),
    variant: z.enum(["default", "danger"]).nullish(),
  })
    .transform(stripNullPlaceholders)
    .nullish();
  const binding = ActionBindingSchema.extend({
    action,
    params,
    confirm,
    onSuccess: z.union([successStep, z.array(successStep)]).nullish(),
    onError: z.union([errorStep, z.array(errorStep)]).nullish(),
    preventDefault: z.boolean().nullish(),
  }).transform(stripNullPlaceholders);
  const eventBinding = z.union([binding, z.array(binding)]);
  if (events.length === 0) {
    // No declared events: keep the field open so event names declared outside
    // the catalog still validate.
    return z
      .record(z.string(), eventBinding.nullish())
      .transform(stripNullPlaceholders)
      .nullish();
  }
  return z
    .strictObject(
      Object.fromEntries(
        events.map((event) => [event, eventBinding.nullish()]),
      ),
    )
    .transform(stripNullPlaceholders)
    .nullish();
}

/** Fields whose values hold user data, where `null` is a meaningful value. */
const OPAQUE_VALUE_KEYS = new Set(["params", "set"]);

/**
 * Drop null placeholders that strict JSON Schema emits for optional fields.
 *
 * Nulls nested under `params` or `set` are user data and are kept as-is.
 */
function stripNullPlaceholders(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNullPlaceholders);
  if (value === null || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (field === null) continue;
    result[key] = OPAQUE_VALUE_KEYS.has(key)
      ? field
      : stripNullPlaceholders(field);
  }
  return result;
}

function getEventsFromPath(path: string, catalogData: unknown): string[] {
  const entries = getEntriesFromPath(path, catalogData);
  if (!entries) return [];
  const events = Object.values(
    entries as Record<string, { events?: string[] } | undefined>,
  ).flatMap((entry) => entry?.events ?? []);
  return [...new Set(events)];
}

type CatalogEntries = Record<string, { props?: z.ZodType } | undefined>;

interface PropsPair {
  /** Field holding the catalog entry name, for example `type`. */
  refKey: string;
  /** Field holding the props object, for example `props`. */
  propsKey: string;
  /** Entries the paired ref path resolves to. */
  entries: CatalogEntries;
}

function getEntriesFromPath(
  path: string,
  catalogData: unknown,
): CatalogEntries | undefined {
  const parts = path.split(".");
  let current: unknown = { catalog: catalogData };
  for (const part of parts) {
    if (current && typeof current === "object") {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  if (current && typeof current === "object") {
    return current as CatalogEntries;
  }
  return undefined;
}

function getKeysFromPath(path: string, catalogData: unknown): string[] {
  const entries = getEntriesFromPath(path, catalogData);
  return entries ? Object.keys(entries) : [];
}

function getPropsFromPath(path: string, catalogData: unknown): z.ZodType[] {
  const entries = getEntriesFromPath(path, catalogData);
  if (!entries) {
    return [];
  }
  return Object.values(entries)
    .map((entry) => entry?.props)
    .filter((props): props is z.ZodType => props !== undefined);
}

/**
 * Pair each `propsOf` field with the single `ref` field in the same object
 * that points at the same catalog path (for example `props` with `type`), so
 * the props can be checked against the entry the ref selects. A single-entry
 * catalog needs no pairing because `propsOf` already uses its schema.
 */
function findPropsPairs(
  shape: Record<string, SchemaType>,
  catalogData: unknown,
): PropsPair[] {
  const pairs: PropsPair[] = [];
  const fields = Object.entries(shape);
  for (const [propsKey, value] of fields) {
    if (value.kind !== "propsOf") continue;
    const path = value.inner as string;
    const refKeys = fields
      .filter(([, other]) => other.kind === "ref" && other.inner === path)
      .map(([key]) => key);
    if (refKeys.length !== 1) continue;
    const entries = getEntriesFromPath(path, catalogData);
    if (!entries || Object.keys(entries).length < 2) continue;
    pairs.push({ refKey: refKeys[0]!, propsKey, entries });
  }
  return pairs;
}

/**
 * Validate a props object against its component's Zod schema while accepting
 * dynamic prop expressions.
 *
 * Expressions such as `{ $state: "/title" }` only resolve at runtime, so the
 * concrete prop schema cannot check them. Every expression leaf is treated as
 * valid, while everything else (missing required props, invalid literals,
 * malformed expressions) is still reported at its usual path.
 */
function validatePropsAllowingExpressions(
  propsSchema: z.ZodType,
  props: unknown,
  directives?: DirectiveRegistry,
): z.ZodError["issues"][number][] {
  const parsed = propsSchema.safeParse(props);
  if (parsed.success) {
    return [];
  }
  const expressionPaths = findExpressionPaths(props, directives);
  if (expressionPaths.length === 0) {
    return parsed.error.issues;
  }
  return parsed.error.issues.filter(
    (issue) => !isExpressionIssue(issue, expressionPaths),
  );
}

/**
 * Paths of every dynamic expression inside a props object, so the issues they
 * cause can be told apart from issues about concrete values. Stops at the
 * outermost expression of a branch.
 *
 * The root itself is never treated as an expression: element props resolve
 * key by key, so a whole props object holding an expression is not a value
 * the runtime can resolve.
 */
function findExpressionPaths(
  value: unknown,
  directives?: DirectiveRegistry,
  path: PropertyKey[] = [],
  found: PropertyKey[][] = [],
): PropertyKey[][] {
  if (isPropExpression(value, directives)) {
    if (path.length > 0) {
      found.push(path);
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) =>
      findExpressionPaths(item, directives, [...path, index], found),
    );
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      findExpressionPaths(item, directives, [...path, key], found);
    }
  }
  return found;
}

/** Whether `prefix` is `path` or one of its ancestors. */
function isPathPrefix(prefix: PropertyKey[], path: PropertyKey[]): boolean {
  return (
    prefix.length <= path.length &&
    prefix.every((segment, index) => segment === path[index])
  );
}

/**
 * Whether a schema issue is caused by a dynamic expression rather than a
 * concrete value. Issues pointing at or inside an expression are ignored.
 * For unions, the union issue is ignored only when at least one branch fails
 * exclusively on dynamic expressions (so invalid or missing concrete sibling
 * props on every branch are still reported).
 */
function isExpressionIssue(
  issue: z.ZodError["issues"][number],
  expressionPaths: PropertyKey[][],
  basePath: PropertyKey[] = [],
): boolean {
  const fullPath =
    basePath.length === 0 ? issue.path : [...basePath, ...issue.path];
  if (
    expressionPaths.some((expressionPath) =>
      isPathPrefix(expressionPath, fullPath),
    )
  ) {
    return true;
  }
  if (issue.code === "invalid_union" && "errors" in issue) {
    const branches = issue.errors as z.ZodError["issues"][];
    return (
      branches.length > 0 &&
      branches.some(
        (branchIssues) =>
          branchIssues.length > 0 &&
          branchIssues.every((sub) =>
            isExpressionIssue(sub, expressionPaths, fullPath),
          ),
      )
    );
  }
  return false;
}

const PROMPT_SECTION_ORDER: PromptSection[] = [
  "format",
  "examples",
  "state",
  "components",
  "actions",
  "rules",
];

interface ResolvedComponents<TCatalog> {
  componentNames: string[];
  components?: Record<string, CatalogComponentDef>;
  catalogData: TCatalog;
}

interface PromptActionDef {
  params?: z.ZodType;
  description?: string;
}

interface PromptBuildInput {
  options: PromptOptions;
  mode: "standalone" | "inline";
  componentNames: string[];
  components?: Record<string, CatalogComponentDef>;
  supportsNamedSlots: boolean;
  comp1: string;
  comp2: string;
  comp1Props: Record<string, unknown>;
  comp2Props: Record<string, unknown>;
  dynamicProps: Record<string, unknown>;
  exampleOutput: string;
  actions?: Record<string, PromptActionDef>;
  builtInActions: BuiltInAction[];
  hasActions: boolean;
  hasChecksComponents: boolean;
  functions?: Record<string, unknown>;
  directives?: DirectiveDefinition[];
  defaultRules: string[];
}

interface PromptBlock {
  section: PromptSection;
  build: (input: PromptBuildInput) => string[];
}

/**
 * Resolve the enabled prompt sections. `include` wins over `exclude`, and unknown
 * section names are reported on the console.
 */
function resolveSections(filter?: PromptSectionFilter): Set<PromptSection> {
  const include = filter?.include;
  const exclude = filter?.exclude;
  if (!include && !exclude) return new Set(PROMPT_SECTION_ORDER);
  for (const section of [...(include ?? []), ...(exclude ?? [])]) {
    if (!PROMPT_SECTION_ORDER.includes(section)) {
      console.warn(`[json-render] Unknown prompt section "${section}"`);
    }
  }
  if (include) {
    return new Set(PROMPT_SECTION_ORDER.filter((s) => include.includes(s)));
  }
  const excluded = new Set(exclude ?? []);
  return new Set(PROMPT_SECTION_ORDER.filter((s) => !excluded.has(s)));
}

/**
 * Resolve the components described in the prompt. `include` wins over `exclude`
 * and unknown component names are reported on the console. A filtered result
 * carries a shallow catalog copy so prompt templates stay consistent.
 */
function resolveFilteredComponents<TCatalog>(
  catalogData: TCatalog,
  componentNames: string[],
  filter?: PromptComponentFilter,
): ResolvedComponents<TCatalog> {
  const allComponents = (catalogData as Record<string, unknown>).components as
    | Record<string, CatalogComponentDef>
    | undefined;
  const include = filter?.include;
  const exclude = filter?.exclude;
  if (!include && !exclude) {
    return { componentNames, components: allComponents, catalogData };
  }
  for (const name of [...(include ?? []), ...(exclude ?? [])]) {
    if (!componentNames.includes(name)) {
      console.warn(`[json-render] Unknown component "${name}" in prompt`);
    }
  }
  const selected = include
    ? componentNames.filter((name) => include.includes(name))
    : componentNames.filter((name) => !(exclude ?? []).includes(name));
  const components: Record<string, CatalogComponentDef> = {};
  for (const name of selected) {
    const def = allComponents?.[name];
    if (def) components[name] = def;
  }
  return {
    componentNames: selected,
    components,
    catalogData: {
      ...(catalogData as Record<string, unknown>),
      components,
    } as TCatalog,
  };
}

/**
 * Build the shared values every prompt block reads.
 */
function createPromptBuildInput<TDef extends SchemaDefinition, TCatalog>(
  catalog: Catalog<TDef, TCatalog>,
  options: PromptOptions,
  mode: "standalone" | "inline",
  resolved: ResolvedComponents<TCatalog>,
): PromptBuildInput {
  const { componentNames, components } = resolved;
  const specDefinition = catalog.schema.definition.spec;
  const specShape =
    specDefinition.kind === "object"
      ? (specDefinition.inner as Record<string, SchemaType>)
      : undefined;
  const elementsDefinition = specShape?.elements;
  const elementDefinition =
    elementsDefinition?.kind === "record"
      ? (elementsDefinition.inner as SchemaType)
      : undefined;
  const elementShape =
    elementDefinition?.kind === "object"
      ? (elementDefinition.inner as Record<string, SchemaType>)
      : undefined;
  const supportsNamedSlots = elementShape?.slots !== undefined;
  const comp1 = componentNames[0] || "Component";
  const comp2 = componentNames.length > 1 ? componentNames[1]! : comp1;
  const comp1Def = components?.[comp1];
  const comp2Def = components?.[comp2];
  const comp1Props = comp1Def ? getExampleProps(comp1Def) : {};
  const comp2Props = comp2Def ? getExampleProps(comp2Def) : {};
  const dynamicPropName = comp2Def?.props
    ? findFirstStringProp(comp2Def.props)
    : null;
  const dynamicProps = dynamicPropName
    ? { ...comp2Props, [dynamicPropName]: { $item: "title" } }
    : comp2Props;

  const exampleOutput = [
    JSON.stringify({ op: "add", path: "/root", value: "main" }),
    JSON.stringify({
      op: "add",
      path: "/elements/main",
      value: {
        type: comp1,
        props: comp1Props,
        children: ["child-1", "list"],
      },
    }),
    JSON.stringify({
      op: "add",
      path: "/elements/child-1",
      value: { type: comp2, props: comp2Props, children: [] },
    }),
    JSON.stringify({
      op: "add",
      path: "/elements/list",
      value: {
        type: comp1,
        props: comp1Props,
        repeat: { statePath: "/items", key: "id" },
        children: ["item"],
      },
    }),
    JSON.stringify({
      op: "add",
      path: "/elements/item",
      value: { type: comp2, props: dynamicProps, children: [] },
    }),
    JSON.stringify({ op: "add", path: "/state/items", value: [] }),
    JSON.stringify({
      op: "add",
      path: "/state/items/0",
      value: { id: "1", title: "First Item" },
    }),
    JSON.stringify({
      op: "add",
      path: "/state/items/1",
      value: { id: "2", title: "Second Item" },
    }),
  ].join("\n");

  const catalogData = catalog.data as Record<string, unknown>;
  const actions = catalogData.actions as
    | Record<string, PromptActionDef>
    | undefined;
  const builtInActions = catalog.schema.builtInActions ?? [];
  const hasCustomActions = Boolean(actions && catalog.actionNames.length > 0);
  const hasBuiltInActions = builtInActions.length > 0;
  const functions = catalogData.functions as
    | Record<string, unknown>
    | undefined;
  const hasChecksComponents = components
    ? Object.entries(components).some(([, def]) => {
        if (!def.props) return false;
        return formatZodType(def.props).includes("checks");
      })
    : false;

  return {
    options,
    mode,
    componentNames,
    components,
    supportsNamedSlots,
    comp1,
    comp2,
    comp1Props,
    comp2Props,
    dynamicProps,
    exampleOutput,
    actions,
    builtInActions,
    hasActions: hasCustomActions || hasBuiltInActions,
    hasChecksComponents,
    functions,
    directives: options.directives,
    defaultRules: catalog.schema.defaultRules ?? [],
  };
}

/**
 * Generate system prompt from catalog
 */
function generatePrompt<TDef extends SchemaDefinition, TCatalog>(
  catalog: Catalog<TDef, TCatalog>,
  options: PromptOptions,
): string {
  // Check if schema has a custom prompt template
  const resolved = resolveFilteredComponents(
    catalog.data,
    catalog.componentNames,
    options.components,
  );

  if (catalog.schema.promptTemplate) {
    const context: PromptContext<TCatalog> = {
      catalog: resolved.catalogData,
      componentNames: resolved.componentNames,
      actionNames: catalog.actionNames,
      options,
      formatZodType,
    };
    return catalog.schema.promptTemplate(context);
  }

  // Default JSONL element-tree format (for @json-render/react and similar)
  const {
    system = "You are a UI generator that outputs JSON.",
    customRules = [],
    mode: rawMode = "standalone",
  } = options;

  const mode: "standalone" | "inline" =
    rawMode === "chat"
      ? (console.warn(
          '[json-render] mode "chat" is deprecated, use "inline" instead',
        ),
        "inline")
      : rawMode === "generate"
        ? (console.warn(
            '[json-render] mode "generate" is deprecated, use "standalone" instead',
          ),
          "standalone")
        : rawMode;

  const input = createPromptBuildInput(catalog, options, mode, resolved);
  const enabledSections = resolveSections(options.sections);
  const lines: string[] = [system, ""];

  for (const block of PROMPT_BLOCKS) {
    if (enabledSections.has(block.section)) {
      lines.push(...block.build(input));
    }
  }

  return lines.join("\n");
}

/**
 * Ordered registry of prompt blocks. Each block belongs to one named section and
 * runs in the order the blocks appear here.
 */
const PROMPT_BLOCKS: PromptBlock[] = [
  { section: "format", build: buildFormatSection },
  { section: "examples", build: buildExamplesSection },
  { section: "state", build: buildStateSection },
  { section: "components", build: buildComponentsSection },
  { section: "actions", build: buildActionsSection },
  { section: "actions", build: buildEventsSection },
  { section: "state", build: buildVisibilitySection },
  { section: "state", build: buildDynamicPropsSection },
  { section: "state", build: buildCustomDirectivesSection },
  { section: "state", build: buildValidationSection },
  { section: "state", build: buildStateWatchersSection },
  { section: "rules", build: buildEditModesSection },
  { section: "rules", build: buildRulesSection },
];

function buildFormatSection({
  mode,
  componentNames,
  comp1,
  comp1Props,
}: PromptBuildInput): string[] {
  const lines: string[] = [];
  if (mode === "inline") {
    lines.push("OUTPUT FORMAT (text + JSONL, RFC 6902 JSON Patch):");
    lines.push(
      "You respond conversationally. When generating UI, first write a brief explanation (1-3 sentences), then output JSONL patch lines wrapped in a ```spec code fence.",
    );
    lines.push(
      "The JSONL lines use RFC 6902 JSON Patch operations to build a UI tree. Always wrap them in a ```spec fence block:",
    );
    lines.push("  ```spec");
    lines.push('  {"op":"add","path":"/root","value":"main"}');
    if (componentNames.length > 0) {
      lines.push(
        `  ${JSON.stringify({
          op: "add",
          path: "/elements/main",
          value: { type: comp1, props: comp1Props, children: [] },
        })}`,
      );
    }
    lines.push("  ```");
    lines.push(
      "If the user's message does not require a UI (e.g. a greeting or clarifying question), respond with text only — no JSONL.",
    );
  } else {
    lines.push("OUTPUT FORMAT (JSONL, RFC 6902 JSON Patch):");
    lines.push(
      "Output JSONL (one JSON object per line) using RFC 6902 JSON Patch operations to build a UI tree.",
    );
  }
  lines.push(
    "Each line is a JSON patch operation (add, remove, replace). Start with /root, then stream /elements and /state patches interleaved so the UI fills in progressively as it streams.",
  );
  lines.push("");
  return lines;
}

function buildExamplesSection({
  componentNames,
  exampleOutput,
}: PromptBuildInput): string[] {
  if (componentNames.length === 0) return [];
  const lines: string[] = [];
  lines.push("Example output (each line is a separate JSON object):");
  lines.push("");

  lines.push(`${exampleOutput}

Note: state patches appear right after the elements that use them, so the UI fills in as it streams. ONLY use component types from the AVAILABLE COMPONENTS list below.`);
  lines.push("");
  return lines;
}

function buildStateSection({
  componentNames,
  comp1,
  comp1Props,
}: PromptBuildInput): string[] {
  const lines: string[] = [];
  lines.push("INITIAL STATE:");
  lines.push(
    "Specs include a /state field to seed the state model. Components with { $bindState } or { $bindItem } read from and write to this state, and $state expressions read from it.",
  );
  lines.push(
    "CRITICAL: You MUST include state patches whenever your UI displays data via $state, $bindState, $bindItem, $item, or $index expressions, or uses repeat to iterate over arrays. Without state, these references resolve to nothing and repeat lists render zero items.",
  );
  lines.push(
    "Output state patches right after the elements that reference them, so the UI fills in progressively as it streams.",
  );
  lines.push(
    "Stream state progressively - output one patch per array item instead of one giant blob:",
  );
  lines.push(
    '  For arrays: {"op":"add","path":"/state/posts/0","value":{"id":"1","title":"First Post",...}} then /state/posts/1, /state/posts/2, etc.',
  );
  lines.push(
    '  For scalars: {"op":"add","path":"/state/newTodoText","value":""}',
  );
  lines.push(
    '  Initialize the array first if needed: {"op":"add","path":"/state/posts","value":[]}',
  );
  lines.push(
    'When content comes from the state model, use { "$state": "/some/path" } dynamic props to display it instead of hardcoding the same value in both state and props. The state model is the single source of truth.',
  );
  lines.push("");
  lines.push("DYNAMIC LISTS (repeat field):");
  lines.push(
    'Any element can have a top-level "repeat" field to render its children once per item in a state array: { "repeat": { "statePath": "/arrayPath", "key": "id" } }.',
  );
  lines.push(
    'The element itself renders once (as the container), and its children are expanded once per array item. "statePath" is the state array path. "key" is an optional field name on each item for stable React keys.',
  );
  lines.push(
    'For nested lists, an inner repeat can read an array from the enclosing item with { "statePath": { "$item": "field" } }. This form is valid only inside another repeat. Use an empty field to repeat over the enclosing item itself.',
  );
  if (componentNames.length > 0) {
    lines.push(
      `Example: ${JSON.stringify({ type: comp1, props: comp1Props, repeat: { statePath: "/todos", key: "id" }, children: ["todo-item"] })}`,
    );
  }
  lines.push(
    'Inside children of a repeated element, use { "$item": "field" } to read a field from the current item, and { "$index": true } to get the current array index. For two-way binding to an item field use { "$bindItem": "completed" } on the appropriate prop.',
  );
  lines.push(
    "ALWAYS use the repeat field for lists backed by state arrays. NEVER hardcode individual elements for each array item.",
  );
  lines.push(
    'IMPORTANT: "repeat" is a top-level field on the element (sibling of type/props/children), NOT inside props.',
  );
  lines.push("");
  lines.push("ARRAY STATE ACTIONS:");
  lines.push(
    'Use action "pushState" to append items to arrays. Params: { statePath: "/arrayPath", value: { ...item }, clearStatePath: "/inputPath" }.',
  );
  lines.push(
    'Values inside pushState can contain { "$state": "/statePath" } references to read current state (e.g. the text from an input field).',
  );
  lines.push(
    'Use "$id" inside a pushState value to auto-generate a unique ID.',
  );
  lines.push(
    'Example: on: { "press": { "action": "pushState", "params": { "statePath": "/todos", "value": { "id": "$id", "title": { "$state": "/newTodoText" }, "completed": false }, "clearStatePath": "/newTodoText" } } }',
  );
  lines.push(
    'Use action "removeState" to remove items from arrays by index. Params: { statePath: "/arrayPath", index: N }. Inside a repeated element\'s children, use { "$index": true } for the current item index. Action params support the same expressions as props: { "$item": "field" } resolves to the absolute state path, { "$index": true } resolves to the index number, and { "$state": "/path" } reads a value from state.',
  );
  lines.push(
    "For lists where users can add/remove items (todos, carts, etc.), use pushState and removeState instead of hardcoding with setState.",
  );
  lines.push("");
  lines.push(
    'IMPORTANT: State paths use RFC 6901 JSON Pointer syntax (e.g. "/todos/0/title"). Do NOT use JavaScript-style dot notation (e.g. "/todos.length" is WRONG). To generate unique IDs for new items, use "$id" instead of trying to read array length.',
  );
  lines.push("");
  return lines;
}

function buildComponentsSection({
  componentNames,
  components,
  supportsNamedSlots,
}: PromptBuildInput): string[] {
  const lines: string[] = [];

  if (components) {
    lines.push(`AVAILABLE COMPONENTS (${componentNames.length}):`);
    lines.push("");

    for (const [name, def] of Object.entries(components)) {
      const propsStr = def.props ? formatZodType(def.props) : "{}";
      const slotNames = def.slots ?? [];
      const namedSlotNames = slotNames.filter((slot) => slot !== "default");
      const acceptsChildren = slotNames.includes("default");
      const slotsStr = supportsNamedSlots
        ? [
            acceptsChildren ? "accepts children" : "",
            namedSlotNames.length > 0
              ? `slots: ${namedSlotNames.join(", ")}`
              : "",
          ]
            .filter(Boolean)
            .join("; ")
        : slotNames.length > 0
          ? "accepts children"
          : "";
      const slotsSuffix = slotsStr ? ` [${slotsStr}]` : "";
      const eventsStr =
        def.events && def.events.length > 0
          ? ` [events: ${def.events.join(", ")}]`
          : "";
      const descStr = def.description ? ` - ${def.description}` : "";
      lines.push(`- ${name}: ${propsStr}${descStr}${slotsSuffix}${eventsStr}`);
    }
    lines.push("");
  }
  return lines;
}

function buildActionsSection({
  actions,
  builtInActions,
  hasActions,
}: PromptBuildInput): string[] {
  const lines: string[] = [];

  if (hasActions) {
    lines.push("AVAILABLE ACTIONS:");
    lines.push("");

    // Built-in actions (handled by runtime, always available)
    for (const action of builtInActions) {
      lines.push(`- ${action.name}: ${action.description} [built-in]`);
    }

    // Custom actions (declared in catalog, require handlers)
    if (actions) {
      for (const [name, def] of Object.entries(actions)) {
        lines.push(`- ${name}${def.description ? `: ${def.description}` : ""}`);
      }
    }

    lines.push("");
  }
  return lines;
}

function buildEventsSection({
  componentNames,
  comp1,
  comp1Props,
}: PromptBuildInput): string[] {
  const lines: string[] = [];
  lines.push("EVENTS (the `on` field):");
  lines.push(
    "Elements can have an optional `on` field to bind events to actions. The `on` field is a top-level field on the element (sibling of type/props/children), NOT inside props.",
  );
  lines.push(
    'Each key in `on` is an event name (from the component\'s supported events), and the value is an action binding: `{ "action": "<actionName>", "params": { ... } }`.',
  );
  lines.push("");
  if (componentNames.length > 0) {
    lines.push("Example:");
    lines.push(
      `  ${JSON.stringify({ type: comp1, props: comp1Props, on: { press: { action: "setState", params: { statePath: "/saved", value: true } } }, children: [] })}`,
    );
    lines.push("");
  }
  lines.push(
    'Action params can use dynamic references to read from state: { "$state": "/statePath" }.',
  );
  lines.push(
    "IMPORTANT: Do NOT put action/actionParams inside props. Always use the `on` field for event bindings.",
  );
  lines.push("");
  return lines;
}

function buildVisibilitySection({
  componentNames,
  comp1,
  comp1Props,
}: PromptBuildInput): string[] {
  const lines: string[] = [];
  lines.push("VISIBILITY CONDITIONS:");
  lines.push(
    "Elements can have an optional `visible` field to conditionally show/hide based on state. IMPORTANT: `visible` is a top-level field on the element object (sibling of type/props/children), NOT inside props.",
  );
  if (componentNames.length > 0) {
    lines.push(
      `Correct: ${JSON.stringify({ type: comp1, props: comp1Props, visible: { $state: "/activeTab", eq: "home" }, children: ["..."] })}`,
    );
  }
  lines.push(
    '- `{ "$state": "/path" }` - visible when state at path is truthy',
  );
  lines.push(
    '- `{ "$state": "/path", "not": true }` - visible when state at path is falsy',
  );
  lines.push(
    '- `{ "$state": "/path", "eq": "value" }` - visible when state equals value',
  );
  lines.push(
    '- `{ "$state": "/path", "neq": "value" }` - visible when state does not equal value',
  );
  lines.push(
    '- `{ "$value": <expression>, "eq": ... }` - compares the result of any prop expression, for example `{ "$value": { "$item": "qty" }, "gte": 1 }` or `{ "$value": { "$state": "/total" }, "gt": 0 }`',
  );
  lines.push(
    '- `{ "$item": "<field>", ... }` and `{ "$index": true, ... }` - per-item conditions inside a repeat scope; on a repeat container they filter the list',
  );
  lines.push(
    '- `{ "$state": "/path", "gt": N }` / `gte` / `lt` / `lte` - numeric comparisons',
  );
  lines.push(
    '- Comparison operands after `eq`, `neq`, `gt`, `gte`, `lt`, or `lte` may be prop expressions such as `{ "$item": "qty" }`, `{ "$state": "/limit" }`, `{ "$template": "${qty}" }`, or `{ "$computed": "fn" }`',
  );
  lines.push(
    "- Use ONE operator per condition (eq, neq, gt, gte, lt, lte). Do not combine multiple operators.",
  );
  lines.push('- Any condition can add `"not": true` to invert its result');
  lines.push(
    "- `[condition, condition]` - all conditions must be true (implicit AND)",
  );
  lines.push(
    '- `{ "$and": [condition, condition] }` - explicit AND (use when nesting inside $or)',
  );
  lines.push(
    '- `{ "$or": [condition, condition] }` - at least one must be true (OR)',
  );
  lines.push("- `true` / `false` - always visible/hidden");
  lines.push("");
  lines.push(
    "Use a component with on.press bound to setState to update state and drive visibility.",
  );
  if (componentNames.length > 0) {
    lines.push(
      `Example: A ${comp1} with on: { "press": { "action": "setState", "params": { "statePath": "/activeTab", "value": "home" } } } sets state, then a container with visible: { "$state": "/activeTab", "eq": "home" } shows only when that tab is active.`,
    );
  }
  lines.push("");
  lines.push(
    'For tab patterns where the first/default tab should be visible when no tab is selected yet, use $or to handle both cases: visible: { "$or": [{ "$state": "/activeTab", "eq": "home" }, { "$state": "/activeTab", "not": true }] }. This ensures the first tab is visible both when explicitly selected AND when /activeTab is not yet set.',
  );
  lines.push("");
  return lines;
}

function buildDynamicPropsSection({ functions }: PromptBuildInput): string[] {
  const lines: string[] = [];
  lines.push("DYNAMIC PROPS:");
  lines.push(
    "Any prop value can be a dynamic expression that resolves based on state. Three forms are supported:",
  );
  lines.push("");
  lines.push(
    '1. Read-only state: `{ "$state": "/statePath" }` - resolves to the value at that state path (one-way read).',
  );
  lines.push(
    '   Example: `"color": { "$state": "/theme/primary" }` reads the color from state.',
  );
  lines.push("");
  lines.push(
    '2. Two-way binding: `{ "$bindState": "/statePath" }` - resolves to the value at the state path AND enables write-back. Use on form input props (value, checked, pressed, etc.).',
  );
  lines.push(
    '   Example: `"value": { "$bindState": "/form/email" }` binds the input value to /form/email.',
  );
  lines.push(
    '   Inside repeat scopes: `"checked": { "$bindItem": "completed" }` binds to the current item\'s completed field.',
  );
  lines.push("");
  lines.push(
    '3. Conditional: `{ "$cond": <condition>, "$then": <value>, "$else": <value> }` - evaluates the condition (same syntax as visibility conditions) and picks the matching value.',
  );
  lines.push(
    '   Example: `"color": { "$cond": { "$state": "/activeTab", "eq": "home" }, "$then": "#007AFF", "$else": "#8E8E93" }`',
  );
  lines.push("");
  lines.push(
    "Use $bindState for form inputs (text fields, checkboxes, selects, sliders, etc.) and $state for read-only data display. Inside repeat scopes, use $bindItem for form inputs bound to the current item. Use dynamic props instead of duplicating elements with opposing visible conditions when only prop values differ.",
  );
  lines.push("");
  lines.push(
    '4. Template: `{ "$template": "Hello, ${/name}!" }` - interpolates references in the string. Absolute paths like `${/path}` resolve against the state model. Bare names like `${field}` resolve against the current repeat item first, then fall back to the state model at `/<field>`.',
  );
  lines.push(
    '   Example: `"label": { "$template": "Items: ${/cart/count} | Total: ${/cart/total}" }` renders "Items: 3 | Total: 42.00" when /cart/count is 3 and /cart/total is 42.00. Inside a repeat, `{ "$template": "${name} - ${email}" }` reads name and email from each item.',
  );
  lines.push("");

  if (functions && Object.keys(functions).length > 0) {
    lines.push(
      '5. Computed: `{ "$computed": "<functionName>", "args": { "key": <expression> } }` - calls a registered function with resolved args and returns the result.',
    );
    lines.push(
      '   Example: `"value": { "$computed": "fullName", "args": { "first": { "$state": "/form/firstName" }, "last": { "$state": "/form/lastName" } } }`',
    );
    lines.push("   Available functions:");
    for (const name of Object.keys(functions)) {
      lines.push(`   - ${name}`);
    }
    lines.push("");
  }
  return lines;
}

function buildCustomDirectivesSection({
  directives,
}: PromptBuildInput): string[] {
  const lines: string[] = [];
  if (directives && directives.length > 0) {
    lines.push("CUSTOM DYNAMIC VALUES:");
    lines.push("");
    for (const d of directives) {
      const desc = d.description ? ` (${d.description})` : "";
      lines.push(`- ${d.name}${desc}: ${formatZodType(d.schema)}`);
    }
    lines.push("");
    lines.push(
      "Directives compose: any value field can contain another directive or a $state expression, resolved inside-out.",
    );
    const sampleDirective = directives[0]?.name ?? "$directive";
    lines.push(
      `Directives can be condition sources and comparison operands: { "$value": { "${sampleDirective}": ... }, "eq": ... } or { "$state": "/total", "gt": { "${sampleDirective}": ... } }.`,
    );
    lines.push("");
  }
  return lines;
}

function buildValidationSection({
  hasChecksComponents,
}: PromptBuildInput): string[] {
  const lines: string[] = [];

  if (hasChecksComponents) {
    lines.push("VALIDATION:");
    lines.push(
      "Form components that accept a `checks` prop support client-side validation.",
    );
    lines.push(
      'Each check is an object: { "type": "<name>", "message": "...", "args": { ... } }',
    );
    lines.push("");
    lines.push("Built-in validation types:");
    lines.push("  - required — value must be non-empty");
    lines.push("  - email — valid email format");
    lines.push('  - minLength — minimum string length (args: { "min": N })');
    lines.push('  - maxLength — maximum string length (args: { "max": N })');
    lines.push('  - pattern — match a regex (args: { "pattern": "regex" })');
    lines.push('  - min — minimum numeric value (args: { "min": N })');
    lines.push('  - max — maximum numeric value (args: { "max": N })');
    lines.push("  - numeric — value must be a number");
    lines.push("  - url — valid URL format");
    lines.push(
      '  - matches — must equal another field (args: { "other": { "$state": "/path" } })',
    );
    lines.push(
      '  - equalTo — alias for matches (args: { "other": { "$state": "/path" } })',
    );
    lines.push(
      '  - lessThan — value must be less than another field (args: { "other": { "$state": "/path" } })',
    );
    lines.push(
      '  - greaterThan — value must be greater than another field (args: { "other": { "$state": "/path" } })',
    );
    lines.push(
      '  - requiredIf — required only when another field is truthy (args: { "field": { "$state": "/path" } })',
    );
    lines.push("");
    lines.push("Example:");
    lines.push(
      '  "checks": [{ "type": "required", "message": "Email is required" }, { "type": "email", "message": "Invalid email" }]',
    );
    lines.push("");
    lines.push(
      "IMPORTANT: When using checks, the component must also have a { $bindState } or { $bindItem } on its value/checked prop for two-way binding.",
    );
    lines.push(
      "Always include validation checks on form inputs for a good user experience (e.g. required, email, minLength).",
    );
    lines.push("");
  }
  return lines;
}

const BUILT_IN_WATCHER_PARAMS: Record<string, Record<string, unknown>> = {
  setState: { statePath: "/selected", value: "example" },
  pushState: { statePath: "/items", value: "example" },
  removeState: { statePath: "/items", index: 0 },
  validateForm: {},
  push: { screen: "details" },
  pop: {},
};

function buildWatcherBinding(
  actions: PromptBuildInput["actions"],
  builtInActions: BuiltInAction[],
): Record<string, unknown> | null {
  const customName = Object.keys(actions ?? {})[0];
  if (customName) {
    const binding: Record<string, unknown> = { action: customName };
    const actionParams = actions?.[customName]?.params;
    if (actionParams) {
      const exampleParams = generateExamplePropsFromZod(actionParams);
      if (Object.keys(exampleParams).length > 0) binding.params = exampleParams;
    }
    return binding;
  }

  for (const builtIn of builtInActions) {
    if (!Object.hasOwn(BUILT_IN_WATCHER_PARAMS, builtIn.name)) continue;
    const params = BUILT_IN_WATCHER_PARAMS[builtIn.name]!;
    return Object.keys(params).length > 0
      ? { action: builtIn.name, params }
      : { action: builtIn.name };
  }

  return null;
}

function buildStateWatchersSection({
  componentNames,
  comp1,
  comp1Props,
  actions,
  builtInActions,
  hasActions,
}: PromptBuildInput): string[] {
  if (!hasActions || componentNames.length === 0) return [];
  const binding = buildWatcherBinding(actions, builtInActions);

  const lines: string[] = [];
  lines.push("STATE WATCHERS:");
  lines.push(
    "Elements can have an optional `watch` field to react to state changes and trigger actions. The `watch` field is a top-level field on the element (sibling of type/props/children), NOT inside props.",
  );
  lines.push(
    "Maps state paths (JSON Pointers) to action bindings. When the value at a watched path changes, the bound actions fire automatically.",
  );
  lines.push("");
  if (binding) {
    lines.push("Example (a change at /filter triggers an action):");
    lines.push(
      `  ${JSON.stringify({ type: comp1, props: comp1Props, watch: { "/filter": binding }, children: [] })}`,
    );
    lines.push("");
  }
  lines.push(
    "Use `watch` for cascading dependencies where changing one field should trigger side effects (loading data, resetting dependent fields, computing derived values).",
  );
  lines.push(
    "IMPORTANT: `watch` is a top-level field on the element (sibling of type/props/children), NOT inside props. Watchers only fire when the value changes, not on initial render.",
  );
  lines.push("");
  return lines;
}

function buildEditModesSection({ options }: PromptBuildInput): string[] {
  const editModes = options.editModes;
  if (!editModes || editModes.length === 0) return [];
  return [buildEditInstructions({ modes: editModes }, "json")];
}

function buildRulesSection({
  mode,
  options,
  defaultRules,
}: PromptBuildInput): string[] {
  const customRules = options.customRules ?? [];
  const lines: string[] = [];
  lines.push("RULES:");
  const baseRules =
    mode === "inline"
      ? [
          "When generating UI, wrap all JSONL patches in a ```spec code fence - one JSON object per line inside the fence",
          "Write a brief conversational response before any JSONL output",
          'First set root: {"op":"add","path":"/root","value":"<root-key>"}',
          'Then add each element: {"op":"add","path":"/elements/<key>","value":{...}}',
          "Output /state patches right after the elements that use them, one per array item for progressive loading. REQUIRED whenever using $state, $bindState, $bindItem, $item, $index, or repeat.",
          "ONLY use components listed above",
          "Each element value needs: type, props, children (array of child keys)",
          "Use unique keys for the element map entries (e.g., 'header', 'metric-1', 'chart-revenue')",
        ]
      : [
          "Output ONLY JSONL patches - one JSON object per line, no markdown, no code fences",
          'First set root: {"op":"add","path":"/root","value":"<root-key>"}',
          'Then add each element: {"op":"add","path":"/elements/<key>","value":{...}}',
          "Output /state patches right after the elements that use them, one per array item for progressive loading. REQUIRED whenever using $state, $bindState, $bindItem, $item, $index, or repeat.",
          "ONLY use components listed above",
          "Each element value needs: type, props, children (array of child keys)",
          "Use unique keys for the element map entries (e.g., 'header', 'metric-1', 'chart-revenue')",
        ];
  const allRules = [...baseRules, ...defaultRules, ...customRules];
  allRules.forEach((rule, i) => {
    lines.push(`${i + 1}. ${rule}`);
  });
  return lines;
}

// =============================================================================
// Example Value Generation from Zod Schemas
// =============================================================================

/**
 * Component definition shape as it appears in catalog data
 */
interface CatalogComponentDef {
  props?: z.ZodType;
  description?: string;
  slots?: string[];
  events?: string[];
  example?: Record<string, unknown>;
}

/**
 * Get example props for a catalog component.
 * Uses the explicit `example` field if provided, otherwise generates from Zod schema.
 */
function getExampleProps(def: CatalogComponentDef): Record<string, unknown> {
  if (def.example && Object.keys(def.example).length > 0) {
    return def.example;
  }
  if (def.props) {
    return generateExamplePropsFromZod(def.props);
  }
  return {};
}

/**
 * Generate example prop values from a Zod object schema.
 * Only includes required fields to keep examples concise.
 */
function generateExamplePropsFromZod(
  schema: z.ZodType,
): Record<string, unknown> {
  if (!schema || !schema._def) return {};
  const def = schema._def as unknown as Record<string, unknown>;
  const typeName = getZodTypeName(schema);

  if (typeName !== "ZodObject" && typeName !== "object") return {};

  const shape =
    typeof def.shape === "function"
      ? (def.shape as () => Record<string, z.ZodType>)()
      : (def.shape as Record<string, z.ZodType>);
  if (!shape) return {};

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(shape)) {
    const innerTypeName = getZodTypeName(value);
    // Skip optional props to keep examples concise
    if (
      innerTypeName === "ZodOptional" ||
      innerTypeName === "optional" ||
      innerTypeName === "ZodNullable" ||
      innerTypeName === "nullable"
    ) {
      continue;
    }
    result[key] = generateExampleValue(value);
  }
  return result;
}

/**
 * Generate a single example value from a Zod type.
 */
function generateExampleValue(schema: z.ZodType): unknown {
  if (!schema || !schema._def) return "...";
  const def = schema._def as unknown as Record<string, unknown>;
  const typeName = getZodTypeName(schema);

  switch (typeName) {
    case "ZodString":
    case "string":
      return "example";
    case "ZodNumber":
    case "number":
      return 0;
    case "ZodBoolean":
    case "boolean":
      return true;
    case "ZodLiteral":
    case "literal": {
      const litValues = def.values as unknown[] | undefined;
      return litValues && litValues.length > 0 ? litValues[0] : def.value;
    }
    case "ZodEnum":
    case "enum": {
      if (Array.isArray(def.values) && def.values.length > 0)
        return def.values[0];
      if (def.entries && typeof def.entries === "object") {
        const values = Object.values(def.entries as Record<string, string>);
        return values.length > 0 ? values[0] : "example";
      }
      return "example";
    }
    case "ZodOptional":
    case "optional":
    case "ZodNullable":
    case "nullable":
    case "ZodDefault":
    case "default": {
      const inner = (def.innerType as z.ZodType) ?? (def.wrapped as z.ZodType);
      return inner ? generateExampleValue(inner) : null;
    }
    case "ZodArray":
    case "array":
      return [];
    case "ZodObject":
    case "object":
      return generateExamplePropsFromZod(schema);
    case "ZodUnion":
    case "union": {
      const options = def.options as z.ZodType[] | undefined;
      return options && options.length > 0
        ? generateExampleValue(options[0]!)
        : "...";
    }
    default:
      return "...";
  }
}

/**
 * Find the name of the first required string prop in a Zod object schema.
 * Used to demonstrate $state dynamic bindings in examples.
 */
function findFirstStringProp(schema?: z.ZodType): string | null {
  if (!schema || !schema._def) return null;
  const def = schema._def as unknown as Record<string, unknown>;
  const typeName = getZodTypeName(schema);

  if (typeName !== "ZodObject" && typeName !== "object") return null;

  const shape =
    typeof def.shape === "function"
      ? (def.shape as () => Record<string, z.ZodType>)()
      : (def.shape as Record<string, z.ZodType>);
  if (!shape) return null;

  for (const [key, value] of Object.entries(shape)) {
    const innerTypeName = getZodTypeName(value);
    // Skip optional props
    if (
      innerTypeName === "ZodOptional" ||
      innerTypeName === "optional" ||
      innerTypeName === "ZodNullable" ||
      innerTypeName === "nullable"
    ) {
      continue;
    }
    // Unwrap to check the actual type
    if (innerTypeName === "ZodString" || innerTypeName === "string") {
      return key;
    }
  }
  return null;
}

// =============================================================================
// Zod Introspection Helpers
// =============================================================================

/**
 * Get Zod type name from schema (handles different Zod versions)
 */
function getZodTypeName(schema: z.ZodType): string {
  if (!schema || !schema._def) return "";
  const def = schema._def as unknown as Record<string, unknown>;
  // Zod 4+ uses _def.type, older versions use _def.typeName
  return (def.typeName as string) ?? (def.type as string) ?? "";
}

/**
 * Format a Zod type into a human-readable string
 */
function formatZodType(schema: z.ZodType): string {
  if (!schema || !schema._def) return "unknown";
  const def = schema._def as unknown as Record<string, unknown>;
  const typeName = getZodTypeName(schema);

  switch (typeName) {
    case "ZodString":
    case "string":
      return "string";
    case "ZodNumber":
    case "number":
      return "number";
    case "ZodBoolean":
    case "boolean":
      return "boolean";
    case "ZodLiteral":
    case "literal": {
      // Zod 4 uses def.values (array), Zod 3 uses def.value
      const litValues = def.values as unknown[] | undefined;
      const litValue = litValues?.[0] ?? def.value;
      return JSON.stringify(litValue);
    }
    case "ZodEnum":
    case "enum": {
      // Zod 3 uses values array, Zod 4 uses entries object
      let values: string[];
      if (Array.isArray(def.values)) {
        values = def.values as string[];
      } else if (def.entries && typeof def.entries === "object") {
        values = Object.values(def.entries as Record<string, string>);
      } else {
        return "enum";
      }
      return values.map((v) => `"${v}"`).join(" | ");
    }
    case "ZodArray":
    case "array": {
      // safely resolve inner type for Zod arrays
      const inner = (
        typeof def.element === "object"
          ? def.element
          : typeof def.type === "object"
            ? def.type
            : undefined
      ) as z.ZodType | undefined;
      return inner ? `Array<${formatZodType(inner)}>` : "Array<unknown>";
    }
    case "ZodObject":
    case "object": {
      // Shape can be a function (Zod 3) or direct object (Zod 4)
      const shape =
        typeof def.shape === "function"
          ? (def.shape as () => Record<string, z.ZodType>)()
          : (def.shape as Record<string, z.ZodType>);
      if (!shape) return "object";
      const props = Object.entries(shape)
        .map(([key, value]) => {
          const innerTypeName = getZodTypeName(value);
          const isOptional =
            innerTypeName === "ZodOptional" ||
            innerTypeName === "ZodNullable" ||
            innerTypeName === "optional" ||
            innerTypeName === "nullable";
          return `${key}${isOptional ? "?" : ""}: ${formatZodType(value)}`;
        })
        .join(", ");
      return `{ ${props} }`;
    }
    case "ZodOptional":
    case "optional":
    case "ZodNullable":
    case "nullable": {
      const inner = (def.innerType as z.ZodType) ?? (def.wrapped as z.ZodType);
      return inner ? formatZodType(inner) : "unknown";
    }
    case "ZodUnion":
    case "union": {
      const options = def.options as z.ZodType[] | undefined;
      return options
        ? options.map((opt) => formatZodType(opt)).join(" | ")
        : "unknown";
    }
    case "ZodRecord":
    case "record": {
      const keyType = (def.keyType as z.ZodType) ?? undefined;
      const valueType =
        (def.valueType as z.ZodType) ?? (def.element as z.ZodType) ?? undefined;
      const keyStr = keyType ? formatZodType(keyType) : "string";
      const valueStr = valueType ? formatZodType(valueType) : "unknown";
      return `Record<${keyStr}, ${valueStr}>`;
    }
    case "ZodDefault":
    case "default": {
      const inner = (def.innerType as z.ZodType) ?? (def.wrapped as z.ZodType);
      return inner ? formatZodType(inner) : "unknown";
    }
    default:
      return "unknown";
  }
}

/**
 * Resolve the Zod type name from a schema's internal definition.
 * Supports both Zod 3 (`_def.typeName`) and Zod 4 (`_def.type`).
 */
function zodTypeName(def: Record<string, unknown>): string {
  // Zod 4 uses _def.type as a plain string (e.g. "string", "object")
  if (typeof def.type === "string") return def.type;
  // Zod 3 uses _def.typeName (e.g. "ZodString", "ZodObject")
  if (typeof def.typeName === "string") return def.typeName;
  return "";
}

/**
 * Normalise a Zod type name to a canonical lowercase form.
 * Handles both Zod 3 ("ZodString") and Zod 4 ("string") conventions.
 */
function normalizeTypeName(raw: string): string {
  // Zod 3 names start with "Zod", e.g. "ZodString" → "string"
  if (raw.startsWith("Zod")) {
    return raw.slice(3).toLowerCase();
  }
  return raw.toLowerCase();
}

/**
 * Convert Zod schema to JSON Schema.
 *
 * When `strict` is true the output conforms to the JSON Schema subset required
 * by LLM structured output APIs (no `propertyNames`, `additionalProperties: false`
 * everywhere, all properties listed in `required`).
 */
function zodToJsonSchema(schema: z.ZodType, strict = false): object {
  const def = schema._def as unknown as Record<string, unknown>;
  const kind = normalizeTypeName(zodTypeName(def));

  switch (kind) {
    case "string":
      return { type: "string" };
    case "number":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "literal": {
      // Zod 4: _def.values (array), Zod 3: _def.value (single)
      const values = def.values as unknown[] | undefined;
      const value = values ? values[0] : def.value;
      return { const: value };
    }
    case "enum": {
      // Zod 4: _def.entries (object { a:"a", b:"b" }), Zod 3: _def.values (string[])
      const entries = def.entries as Record<string, string> | undefined;
      const values = entries
        ? Object.values(entries)
        : (def.values as string[] | undefined);
      return { enum: values ?? [] };
    }
    case "array": {
      // Zod 4: _def.element, Zod 3: _def.type
      const inner = (def.element ?? def.type) as z.ZodType | undefined;
      return {
        type: "array",
        items: inner ? zodToJsonSchema(inner, strict) : {},
      };
    }
    case "object": {
      // Zod 4: _def.shape is an object, Zod 3: _def.shape is a function
      const rawShape = def.shape;
      const shape: Record<string, z.ZodType> | undefined =
        typeof rawShape === "function"
          ? (rawShape as () => Record<string, z.ZodType>)()
          : (rawShape as Record<string, z.ZodType> | undefined);

      if (!shape) {
        if (strict) {
          return {
            type: "object",
            properties: {},
            required: [],
            additionalProperties: false,
          };
        }
        return { type: "object" };
      }

      const properties: Record<string, object> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        const innerDef = value._def as unknown as Record<string, unknown>;
        const innerKind = normalizeTypeName(zodTypeName(innerDef));
        const isOptional = innerKind === "optional" || innerKind === "nullable";

        if (strict) {
          // In strict mode, all properties must be in required.
          // Optional properties are represented as nullable types.
          required.push(key);
          if (isOptional) {
            const unwrapped = zodToJsonSchema(value, strict);
            properties[key] = { anyOf: [unwrapped, { type: "null" }] };
          } else {
            properties[key] = zodToJsonSchema(value, strict);
          }
        } else {
          properties[key] = zodToJsonSchema(value);
          if (!isOptional) {
            required.push(key);
          }
        }
      }
      return {
        type: "object",
        properties,
        required: required.length > 0 ? required : undefined,
        additionalProperties: false,
      };
    }
    case "record": {
      const valueType = def.valueType as z.ZodType | undefined;
      if (strict) {
        // LLM strict schemas require `additionalProperties: false` and do not
        // permit a schema value for `additionalProperties`. Since record types
        // have dynamic keys that cannot be enumerated at schema-generation time,
        // we emit an opaque object. The LLM prompt still describes the expected
        // structure so the model can produce valid output.
        return {
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
        };
      }
      return {
        type: "object",
        additionalProperties: valueType ? zodToJsonSchema(valueType) : true,
      };
    }
    case "pipe": {
      // Zod 4 pipes (for example after `.transform()`) keep the input shape.
      const inner = (def.in ?? def.innerType) as z.ZodType | undefined;
      return inner ? zodToJsonSchema(inner, strict) : {};
    }
    case "optional":
    case "nullable": {
      const inner = def.innerType as z.ZodType | undefined;
      return inner ? zodToJsonSchema(inner, strict) : {};
    }
    case "union": {
      const options = def.options as z.ZodType[] | undefined;
      return options
        ? { anyOf: options.map((o) => zodToJsonSchema(o, strict)) }
        : {};
    }
    case "any":
    case "unknown":
      if (strict) {
        return {
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
        };
      }
      return {};
    default:
      return {};
  }
}

/**
 * Shorthand: Define a catalog directly from a schema
 */
export function defineCatalog<
  TDef extends SchemaDefinition,
  TCatalog extends InferCatalogInput<TDef["catalog"]>,
>(schema: Schema<TDef>, catalog: TCatalog): Catalog<TDef, TCatalog> {
  return schema.createCatalog(catalog);
}
