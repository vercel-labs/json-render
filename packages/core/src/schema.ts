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
import {
  createSpecStreamCompiler,
  createSpecStreamTransform,
  getComponentPropOrder,
  type SpecStreamCompiler,
} from "./spec-stream";
import type { Spec } from "./types";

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
  ref(path: string): SchemaType<"ref", string>;
  /** Props from referenced catalog entry */
  propsOf(path: string): SchemaType<"propsOf", string>;
  /** Event bindings for the events declared by referenced catalog entries */
  eventsOf(path: string): SchemaType<"eventsOf", string>;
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
 * Catalog instance with methods
 */
export interface Catalog<
  TDef extends SchemaDefinition = SchemaDefinition,
  TCatalog = unknown,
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
  /** Create a compiler that turns call-tree text into spec patches */
  createStreamCompiler(
    initial?: Partial<InferSpec<TDef, TCatalog>>,
  ): SpecStreamCompiler<InferSpec<TDef, TCatalog>>;
  /** Create a Web Streams transform that turns call-tree text into spec patches */
  createStreamTransform(
    initial?: Partial<InferSpec<TDef, TCatalog>>,
  ): TransformStream<string, string>;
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
 * Prompt generation options
 */
export interface PromptOptions {
  /** Custom system message intro. Default: `"You are a UI generator."` */
  system?: string;
  /** Additional rules to append */
  customRules?: string[];
  /**
   * Output mode for the generated prompt.
   *
   * - `"standalone"` (default): The LLM outputs only component call-tree
   *   statements and `$` state lines, with no prose.
   * - `"inline"`: The LLM responds conversationally first, then wraps the call
   *   tree and `$` state lines in a ```spec code fence.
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
                : T extends SchemaType<"propsOf", infer Path>
                  ? InferPropsOfType<Path, TCatalog>
                  : T extends SchemaType<"eventsOf">
                    ? Record<string, ActionBinding | ActionBinding[]>
                    : T extends SchemaType<"any">
                      ? any
                      : unknown;

type InferRefType<Path, TCatalog> = Path extends "catalog.components"
  ? TCatalog extends { components: infer C }
    ? keyof C
    : string
  : Path extends "catalog.actions"
    ? TCatalog extends { actions: infer A }
      ? keyof A
      : string
    : string;

type InferPropsOfType<Path, TCatalog> = Path extends "catalog.components"
  ? TCatalog extends { components: infer C }
    ? C extends Record<string, { props: z.ZodType<infer P> }>
      ? P
      : Record<string, unknown>
    : Record<string, unknown>
  : Record<string, unknown>;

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

    createStreamCompiler(
      initial?: Partial<InferSpec<TDef, TCatalog>>,
    ): SpecStreamCompiler<InferSpec<TDef, TCatalog>> {
      return createSpecStreamCompiler(initial, this);
    },

    createStreamTransform(
      initial?: Partial<InferSpec<TDef, TCatalog>>,
    ): TransformStream<string, string> {
      return createSpecStreamTransform(
        this,
        initial as Partial<Spec> | undefined,
      );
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

/**
 * Generate system prompt from catalog
 */
function generatePrompt<TDef extends SchemaDefinition, TCatalog>(
  catalog: Catalog<TDef, TCatalog>,
  options: PromptOptions,
): string {
  if (catalog.schema.promptTemplate) {
    const context: PromptContext<TCatalog> = {
      catalog: catalog.data,
      componentNames: catalog.componentNames,
      actionNames: catalog.actionNames,
      options,
      formatZodType,
    };
    return catalog.schema.promptTemplate(context);
  }

  const {
    system = "You are a UI generator.",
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

  const data = catalog.data as Record<string, unknown>;
  const components = data.components as
    | Record<string, CatalogComponentDef>
    | undefined;
  const actions = data.actions as
    | Record<string, { params?: z.ZodType; description?: string }>
    | undefined;
  const functions = data.functions as Record<string, unknown> | undefined;
  const builtInActions = catalog.schema.builtInActions ?? [];
  const hasCustomActions = Boolean(actions && catalog.actionNames.length > 0);
  const hasActions = hasCustomActions || builtInActions.length > 0;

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
  const supportsEvents = elementShape?.on !== undefined;
  const supportsWatch = elementShape?.watch !== undefined;

  const componentNames = catalog.componentNames;
  const componentDefs = Object.values(components ?? {});
  const hasNamedSlots = componentDefs.some((def) =>
    (def.slots ?? []).some((slot) => slot !== "default"),
  );
  const hasEvents = componentDefs.some((def) => (def.events ?? []).length > 0);
  const hasTuples = componentDefs.some((def) =>
    def.props ? /\w\[\d+\]/.test(formatZodType(def.props)) : false,
  );

  const calls = formatExampleTree(components);
  const exampleLines = mode === "inline" ? ["```spec", ...calls, "```"] : calls;

  const lines: string[] = [
    system,
    "",
    "OUTPUT FORMAT (indented call tree):",
    mode === "inline"
      ? "Reply conversationally in 1-3 sentences, then wrap indented component lines (and optional `$` state lines at column 0) in a ```spec fence. Reply with text only if no UI is needed."
      : "Output ONLY indented component lines (and optional `$` state lines at column 0). No markdown, prose, code fences, or `{}` child braces.",
    "Syntax: `Type(name:value, ...)` — one component per line. Do NOT wrap children in `{` or `}`; indent child components by 2 spaces under their parent. Omit `()` when passing no props (`Type`).",
    'Write every argument as `name:value`, in any order; always double-quote string values (`"..."`, including hex colors like `"#4488ff"` and enums); skip optional `?` props you do not use and never pass `undefined`.',
    'Put element options (`$visible`, `$repeat`, `$on`, `$watch`) INSIDE `(...)` as named options, never after `)`; bind state/item props as named prop values (`value:{$bindState:"/p"}`, `checked:{$bindItem:"f"}`), never as bare `$bindState:"/p"`. Child lines are component calls only, never bare expressions. Never use JS ternaries (`a?b:c`); use `{$cond:{$state:"/a"},$then:b,$else:c}`.',
    "Start with one single root component at column 0 on line 1; indent every other component beneath it (never emit sibling column-0 calls). Pass static read-only data (metrics, tables, charts, fixed lists) directly inline; only use `$` state at column 0 after the tree for interactive inputs, actions, `$visible`, or `$repeat`.",
    ...(hasTuples
      ? [
          "A type written `number[3]` is a fixed 3-item tuple; pass an array such as `[0,1,0]`.",
        ]
      : []),
    ...(supportsNamedSlots && hasNamedSlots
      ? [
          "Named slots: put `@slotName` indented under the parent, then indent that slot's children 2 more spaces under `@slotName`.",
        ]
      : []),
    "",
    "Example:",
    ...exampleLines,
    "",
  ];

  if (components) {
    lines.push(`AVAILABLE COMPONENTS (${componentNames.length}):`);
    for (const [name, def] of Object.entries(components)) {
      lines.push(
        `- ${name}${formatPropSignature(def)}${formatComponentNotes(def, supportsNamedSlots)}`,
      );
    }
    lines.push("");
  }

  if (hasActions) {
    lines.push(
      "AVAILABLE ACTIONS:",
      ...builtInActions.map(
        (action) => `- ${action.name}: ${action.description}`,
      ),
      ...Object.entries(actions ?? {}).map(
        ([name, def]) =>
          `- ${name}${def.description ? `: ${def.description}` : ""}`,
      ),
      "",
    );
  }

  const exprParts = [
    '`{$state:"/p"}` read',
    '`{$bindState:"/p"}` two-way input bind',
    '`{$item:"f"}`/`{$bindItem:"f"}`/`{$index:true}` in repeats',
    '`{$template:"Hi ${/name}"}` template',
    '`{$cond:{$state:"/p"},$then:a,$else:b}` conditional value',
  ];
  if (functions && Object.keys(functions).length > 0) {
    exprParts.push(
      `\`{$computed:"fn",args:{k:v}}\` (${Object.keys(functions).join(", ")})`,
    );
  }
  lines.push("DYNAMIC PROPS & EXPRESSIONS:", exprParts.join("; ") + ".", "");

  const directives = options.directives;
  if (directives && directives.length > 0) {
    const sample = directives[0]?.name ?? "$directive";
    lines.push(
      "CUSTOM DYNAMIC VALUES:",
      ...directives.map((directive) => {
        const desc = directive.description ? ` (${directive.description})` : "";
        return `- ${directive.name}${desc}: ${formatZodType(directive.schema)}`;
      }),
      `Directives work as props, condition sources (\`{$value:{${sample}: ...}}\`), and comparison operands.`,
      "",
    );
  }

  lines.push(
    "VISIBILITY ($visible):",
    'Put `$visible` inside `(...)`: `Type($visible:{$state:"/tab",eq:"a"})`, then indent its children under it. Supports `{$state:"/p",eq:"v"}` (`eq|neq|gt|gte|lt|lte`, `not:true`), `{$value: expr, ...}` (comparison operands accept expressions), `{$item:"f",...}` (filters repeats), `[a,b]` (AND), `{$and:[...]}`, `{$or:[...]}`, `true|false`. A visible condition object must use exactly one of $state, $item, $index, or $value.',
    "",
    "DYNAMIC LISTS ($repeat) & STATE:",
    'Put `$repeat` on the parent call and bind props as named prop values (`value:{$bindState:"/p"}`, `checked:{$bindItem:"f"}`), then indent the repeated child under it: `Parent($repeat:["/items","id"])` with an indented `Child(label:{$item:"title"}, checked:{$bindItem:"done"})`. Nested repeat: `{statePath:{$item:"sub"},key:"id"}`. Emit `$` state AFTER the tree at column 0 only when needed: `$ = {a:{b:v}}` replaces all state, while `$ /a/b = v` sets one nested path (`state.a.b`) — never write a literal slash key such as `$ = {"/a/b": v}`. Lists: `$ /items = []` then `$ /items/0 = {...}` per item. Paths are JSON Pointers (`/a/0/b`).',
  );

  const listHints = [
    ...(hasAction(builtInActions, actions, "pushState")
      ? [
          '`pushState` appends (`{statePath,value:{id:"$id",...},clearStatePath?}`)',
        ]
      : []),
    ...(hasAction(builtInActions, actions, "removeState")
      ? ["`removeState` deletes (`{statePath,index:{$index:true}}`)"]
      : []),
  ];
  if (listHints.length > 0) {
    lines.push(`Editable lists: ${listHints.join("; ")}.`);
  }
  lines.push("");

  if (supportsEvents && (hasEvents || hasActions)) {
    lines.push(
      "EVENTS ($on):",
      'Always wire interactive buttons/controls with `$on` inside `(...)`: `Type(label:"Submit",$on:{press:"submit"})` or `Type(label:"General",$on:{press:{action:"setState",params:{statePath:"/tab",value:"general"}}})`.',
      "",
    );
  }

  if (supportsWatch && hasActions) {
    lines.push(
      "STATE WATCHERS ($watch):",
      '`$watch:{"/a":{action:"fn",params:{...}}}` fires on changes.',
      "",
    );
  }

  const hasChecks = componentDefs.some((def) =>
    def.props ? formatZodType(def.props).includes("checks") : false,
  );
  if (hasChecks) {
    lines.push(
      "VALIDATION (checks):",
      '`checks:[{type:"required",message:"..."}]` (required|email|url|numeric|minLength|maxLength|pattern|min|max|matches|equalTo|lessThan|greaterThan|requiredIf; optional `args`), paired with `$bindState`/`$bindItem`.',
      "",
    );
  }

  if (options.editModes?.length) {
    lines.push(buildEditInstructions({ modes: options.editModes }, "json"));
  }

  const baseRules = [
    mode === "inline"
      ? "Wrap the indented call tree in a ```spec fence after a short conversational reply; the root starts at column 0"
      : "Output ONLY indented component lines (and optional `$` state lines at column 0), with no markdown, prose, fences, or `{}` child braces",
    "Start with the single root component at column 0 on line 1 and indent every child 2 spaces under its parent; pass static data inline and emit `$` state at column 0 after the tree only when interactive or repeated",
    "ONLY use listed components; write every argument as `name:value` and omit the optional props you do not use",
    ...(catalog.schema.defaultRules ?? []),
    ...customRules,
  ];
  lines.push("RULES:", ...baseRules.map((rule, i) => `${i + 1}. ${rule}`));

  return lines.join("\n");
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
    if (
      innerTypeName === "ZodOptional" ||
      innerTypeName === "optional" ||
      innerTypeName === "ZodNullable" ||
      innerTypeName === "nullable" ||
      innerTypeName === "ZodDefault" ||
      innerTypeName === "default"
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
    case "literal":
      return def.value;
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
    case "ZodTuple":
    case "tuple": {
      const items = Array.isArray(def.items) ? (def.items as z.ZodType[]) : [];
      return items.map((item) => generateExampleValue(item));
    }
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

function getZodObjectShape(
  schema: z.ZodType,
): Record<string, z.ZodType> | undefined {
  if (!schema || !schema._def) return undefined;
  const def = schema._def as unknown as Record<string, unknown>;
  const typeName = getZodTypeName(schema);
  if (typeName !== "ZodObject" && typeName !== "object") return undefined;
  return typeof def.shape === "function"
    ? (def.shape as () => Record<string, z.ZodType>)()
    : (def.shape as Record<string, z.ZodType> | undefined);
}

/**
 * Format a component's props as a call signature, required props first.
 */
function formatPropSignature(def: CatalogComponentDef): string {
  if (!def.props) return "()";
  const shape = getZodObjectShape(def.props);
  if (!shape) return `(${formatZodType(def.props)})`;
  const order = getComponentPropOrder(def.props);
  const args = order.ordered.map((name) => {
    const field = shape[name];
    const typeText = field ? formatZodType(field) : "unknown";
    return `${name}${order.required.has(name) ? "" : "?"}: ${typeText}`;
  });
  return `(${args.join(", ")})`;
}

/**
 * Format the description, slot, and event notes that follow a component signature.
 */
function formatComponentNotes(
  def: CatalogComponentDef,
  supportsNamedSlots: boolean,
): string {
  const slots = def.slots ?? [];
  const namedSlots = slots.filter((slot) => slot !== "default");
  const acceptsChildren = slots.includes("default");
  const slotsStr = supportsNamedSlots
    ? [
        acceptsChildren ? "accepts children" : "",
        namedSlots.length > 0 ? `slots: ${namedSlots.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("; ")
    : slots.length > 0
      ? "accepts children"
      : "";
  return [
    def.description ? ` - ${def.description}` : "",
    slotsStr ? ` [${slotsStr}]` : "",
    def.events && def.events.length > 0
      ? ` [events: ${def.events.join(", ")}]`
      : "",
  ].join("");
}

/**
 * Build the example call tree for a catalog using only its declared slot metadata.
 *
 * When a catalog declares `slots` on its components, children nest only inside a
 * component with a `"default"` slot; when a catalog omits `slots` everywhere, any
 * component accepts children so the first component wraps the next two.
 */
function formatExampleTree(
  components: Record<string, CatalogComponentDef> | undefined,
): string[] {
  const entries = Object.entries(components ?? {});
  if (entries.length === 0) return ["Type"];
  const hasSlotMeta = entries.some(([, def]) => Array.isArray(def.slots));
  const acceptsChildren = (def: CatalogComponentDef) =>
    hasSlotMeta ? (def.slots ?? []).includes("default") : true;
  const root = entries.find(([, def]) => acceptsChildren(def));
  if (!root) {
    const [name, def] = entries[0]!;
    return [formatExampleCall(name, def)];
  }
  const children = entries.filter(([name]) => name !== root[0]).slice(0, 2);
  if (children.length === 0) {
    return [formatExampleCall(root[0], root[1])];
  }
  return [
    formatExampleCall(root[0], root[1]),
    ...children.map(([name, def]) => `  ${formatExampleCall(name, def)}`),
  ];
}

/**
 * Format an example call for a catalog component, filled with example props.
 */
function formatExampleCall(
  name: string,
  def: CatalogComponentDef | undefined,
): string {
  const propArgs = formatExampleArgs(def);
  return propArgs ? `${name}(${propArgs})` : name;
}

/**
 * Format the example named arguments for a component.
 */
function formatExampleArgs(def: CatalogComponentDef | undefined): string {
  if (!def?.props) return "";
  const values = getExampleProps(def);
  const { ordered } = getComponentPropOrder(def.props);
  const parts: string[] = [];
  for (const name of ordered) {
    if (name in values) {
      parts.push(`${name}:${JSON.stringify(values[name])}`);
    }
  }
  return parts.join(", ");
}

/**
 * Check whether an action is available as a built-in or catalog action.
 */
function hasAction(
  builtInActions: BuiltInAction[],
  actions: Record<string, unknown> | undefined,
  name: string,
): boolean {
  return (
    builtInActions.some((action) => action.name === name) ||
    Boolean(actions?.[name])
  );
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
function formatZodType(schema: z.ZodType, depth = 0): string {
  if (!schema || !schema._def || depth >= 10) return "unknown";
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
      return inner
        ? `Array<${formatZodType(inner, depth + 1)}>`
        : "Array<unknown>";
    }
    case "ZodTuple":
    case "tuple": {
      const items = Array.isArray(def.items) ? (def.items as z.ZodType[]) : [];
      if (items.length === 0) return "[]";
      const formatted = items.map((item) => formatZodType(item, depth + 1));
      const uniform = formatted.every((type) => type === formatted[0]);
      return uniform
        ? `${formatted[0]}[${items.length}]`
        : `[${formatted.join(", ")}]`;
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
          return `${key}${isOptional ? "?" : ""}: ${formatZodType(value, depth + 1)}`;
        })
        .join(", ");
      return `{ ${props} }`;
    }
    case "ZodOptional":
    case "optional":
    case "ZodNullable":
    case "nullable": {
      const inner = (def.innerType as z.ZodType) ?? (def.wrapped as z.ZodType);
      return inner ? formatZodType(inner, depth + 1) : "unknown";
    }
    case "ZodUnion":
    case "union": {
      const options = def.options as z.ZodType[] | undefined;
      return options
        ? options.map((opt) => formatZodType(opt, depth + 1)).join(" | ")
        : "unknown";
    }
    case "ZodRecord":
    case "record": {
      const keyType = (def.keyType as z.ZodType) ?? undefined;
      const valueType =
        (def.valueType as z.ZodType) ?? (def.element as z.ZodType) ?? undefined;
      const keyStr = keyType ? formatZodType(keyType, depth + 1) : "string";
      const valueStr = valueType
        ? formatZodType(valueType, depth + 1)
        : "unknown";
      return `Record<${keyStr}, ${valueStr}>`;
    }
    case "ZodDefault":
    case "default": {
      const inner = (def.innerType as z.ZodType) ?? (def.wrapped as z.ZodType);
      return inner ? formatZodType(inner, depth + 1) : "unknown";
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
