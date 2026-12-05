/**
 * Builds a strict Zod schema for a catalog's spec, with optional named
 * definitions for the shared expression, visibility, and action shapes.
 */
import { z } from "zod";
import type { Catalog } from "./schema";

/** Named definition ids assigned to the spec schema's shared pieces. */
export interface SpecDefIds {
  jsonValue: string;
  visibility: string;
  expression: string;
  repeat: string;
  actionConfirm: string;
  actionOnSuccess: string;
  actionOnError: string;
  actionBinding: string;
  actionBindingList: string;
  actionBindings: string;
}

/** How a catalog's spec is structured for schema generation. */
export type CatalogSpecKind =
  | {
      kind: "flat-tree";
      supportsSlots: boolean;
      supportsActions: boolean;
      hasFunctions: boolean;
    }
  | { kind: "custom" };

/** The schema produced for a catalog spec, plus the flat-tree metadata. */
export type BuiltCatalogSpecSchema =
  | {
      kind: "flat-tree";
      structure: Extract<CatalogSpecKind, { kind: "flat-tree" }>;
      schema: z.ZodType;
      actionNames: string[];
    }
  | { kind: "custom"; schema: z.ZodType };

interface CatalogComponentEntry {
  props?: z.ZodType;
  slots?: string[];
  events?: string[];
  description?: string;
  example?: unknown;
}

interface CatalogActionEntry {
  params?: z.ZodType;
  description?: string;
}

interface CatalogData {
  components?: Record<string, CatalogComponentEntry | undefined>;
  actions?: Record<string, CatalogActionEntry | undefined>;
  functions?: Record<string, unknown>;
}

interface ActionEntry {
  params?: z.ZodType;
  description?: string;
  builtIn: boolean;
}

const DEFAULT_DEF_IDS: SpecDefIds = {
  jsonValue: "JsonValue",
  visibility: "VisibilityCondition",
  expression: "PropExpression",
  repeat: "RepeatConfig",
  actionConfirm: "ActionConfirm",
  actionOnSuccess: "ActionOnSuccess",
  actionOnError: "ActionOnError",
  actionBinding: "ActionBinding",
  actionBindingList: "ActionBindingList",
  actionBindings: "ActionBindings",
};

const CHILD_SCHEMA_KEYS = [
  "element",
  "valueType",
  "innerType",
  "rest",
  "left",
  "right",
  "catchall",
  "getter",
  "keyType",
  "in",
  "out",
] as const;

const SKIP_EXPRESSION_WRAP = new Set([
  "optional",
  "nullable",
  "lazy",
  "union",
  "intersection",
  "any",
  "unknown",
]);

function asSchemaType(
  value: unknown,
): { kind?: string; inner?: unknown } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return value as { kind?: string; inner?: unknown };
}

function isSchema(value: unknown): value is z.ZodType {
  return value instanceof z.ZodType;
}

function pushChildSchemas(node: z.ZodType, out: z.ZodType[]): void {
  const def = node.def as unknown as Record<string, unknown>;
  for (const key of CHILD_SCHEMA_KEYS) {
    const child = def[key];
    if (isSchema(child) && child.def.type !== "never") out.push(child);
  }
  const shape = def.shape;
  if (typeof shape === "object" && shape !== null) {
    for (const child of Object.values(shape as Record<string, unknown>)) {
      if (isSchema(child)) out.push(child);
    }
  }
  const options = def.options;
  if (Array.isArray(options)) {
    for (const child of options) if (isSchema(child)) out.push(child);
  }
  const items = def.items;
  if (Array.isArray(items)) {
    for (const child of items) if (isSchema(child)) out.push(child);
  }
  if (def.type === "lazy" && typeof def.getter === "function") {
    try {
      const inner = (def.getter as () => unknown)();
      if (isSchema(inner)) out.push(inner);
    } catch {
      return;
    }
  }
}

function collectRegisteredIds(data: CatalogData): Set<string> {
  const ids = new Set<string>();
  const seen = new Set<z.ZodType>();
  const stack: z.ZodType[] = [];
  for (const component of Object.values(data.components ?? {})) {
    if (component?.props) stack.push(component.props);
  }
  for (const action of Object.values(data.actions ?? {})) {
    if (action?.params) stack.push(action.params);
  }
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const id = z.globalRegistry.get(node)?.id;
    if (typeof id === "string") ids.add(id);
    pushChildSchemas(node, stack);
  }
  return ids;
}

function allocateIds(data: CatalogData): SpecDefIds {
  const taken = collectRegisteredIds(data);
  const allocate = (base: string): string => {
    if (!taken.has(base)) {
      taken.add(base);
      return base;
    }
    let candidate = `${base}_jr`;
    let suffix = 2;
    while (taken.has(candidate)) {
      candidate = `${base}_jr${suffix}`;
      suffix += 1;
    }
    taken.add(candidate);
    return candidate;
  };
  return {
    jsonValue: allocate(DEFAULT_DEF_IDS.jsonValue),
    visibility: allocate(DEFAULT_DEF_IDS.visibility),
    expression: allocate(DEFAULT_DEF_IDS.expression),
    repeat: allocate(DEFAULT_DEF_IDS.repeat),
    actionConfirm: allocate(DEFAULT_DEF_IDS.actionConfirm),
    actionOnSuccess: allocate(DEFAULT_DEF_IDS.actionOnSuccess),
    actionOnError: allocate(DEFAULT_DEF_IDS.actionOnError),
    actionBinding: allocate(DEFAULT_DEF_IDS.actionBinding),
    actionBindingList: allocate(DEFAULT_DEF_IDS.actionBindingList),
    actionBindings: allocate(DEFAULT_DEF_IDS.actionBindings),
  };
}

function tagWithId(schema: z.ZodType, id: string): void {
  const existing = z.globalRegistry.get(schema);
  z.globalRegistry.add(schema, existing ? { ...existing, id } : { id });
}

type SchemaCheck = Parameters<z.ZodType["check"]>[number];

function guardCustomCheck(
  check: SchemaCheck,
  hasExpression: (value: unknown) => boolean,
): SchemaCheck {
  const zodCheck = check as unknown as {
    _zod?: {
      def?: { check?: string; when?: (payload: { value: unknown }) => boolean };
    };
  };
  const def = zodCheck._zod?.def;
  if (!def || def.check !== "custom") return check;
  const existingWhen = def.when;
  const when = (payload: { value: unknown }): boolean =>
    !hasExpression(payload.value) && (existingWhen?.(payload) ?? true);
  return {
    ...check,
    _zod: { ...zodCheck._zod, def: { ...def, when } },
  } as unknown as SchemaCheck;
}

/**
 * Detects whether a catalog uses the flat element tree that this module can
 * compile into a strict, expression-aware spec schema.
 */
export function classifyCatalogSchema(catalog: Catalog): CatalogSpecKind {
  const definition = catalog.schema.definition as {
    spec?: unknown;
    catalog?: unknown;
  };
  const spec = asSchemaType(definition.spec);
  if (spec?.kind !== "object") return { kind: "custom" };
  const specShape = spec.inner as Record<string, unknown> | undefined;
  if (!specShape) return { kind: "custom" };
  if (asSchemaType(specShape.root)?.kind !== "string") {
    return { kind: "custom" };
  }
  const elements = asSchemaType(specShape.elements);
  if (elements?.kind !== "record") return { kind: "custom" };
  const element = asSchemaType(elements.inner);
  if (element?.kind !== "object") return { kind: "custom" };
  const elementShape = element.inner as Record<string, unknown> | undefined;
  if (!elementShape) return { kind: "custom" };
  const type = asSchemaType(elementShape.type);
  const props = asSchemaType(elementShape.props);
  if (type?.kind !== "ref" || type.inner !== "catalog.components") {
    return { kind: "custom" };
  }
  if (props?.kind !== "propsOf" || props.inner !== "catalog.components") {
    return { kind: "custom" };
  }
  const catalogDef = asSchemaType(definition.catalog);
  const catalogShape =
    catalogDef?.kind === "object"
      ? (catalogDef.inner as Record<string, unknown>)
      : undefined;
  const functions = (catalog.data as CatalogData | undefined)?.functions;
  return {
    kind: "flat-tree",
    supportsSlots: elementShape.slots !== undefined,
    supportsActions:
      (catalog.schema.builtInActions?.length ?? 0) > 0 ||
      catalog.actionNames.length > 0 ||
      elementShape.on !== undefined ||
      catalogShape?.actions !== undefined,
    hasFunctions: Boolean(functions && Object.keys(functions).length > 0),
  };
}

function optionalParams(schema: z.ZodType): boolean {
  if (schema.def.type !== "object") return false;
  const shape = (schema.def as { shape?: Record<string, z.ZodType> }).shape;
  if (!shape) return true;
  const fields = Object.values(shape);
  return (
    fields.length === 0 ||
    fields.every((field) => field.safeParse(undefined).success)
  );
}

/**
 * Builds a strict Zod schema for a catalog's spec, or returns the catalog's
 * own schema when the spec is not a flat element tree.
 */
export function buildSpecZodSchema(
  catalog: Catalog,
  options?: { namedDefs?: boolean },
): BuiltCatalogSpecSchema {
  const structure = classifyCatalogSchema(catalog);
  const data = (catalog.data ?? {}) as CatalogData;
  const componentEntries = Object.entries(data.components ?? {}).filter(
    (entry): entry is [string, CatalogComponentEntry] => Boolean(entry[1]),
  );
  if (structure.kind === "custom" || componentEntries.length === 0) {
    return { kind: "custom", schema: catalog.zodSchema() };
  }

  const ids = options?.namedDefs ? allocateIds(data) : undefined;

  const jsonValue = z.json();
  if (ids) tagWithId(jsonValue, ids.jsonValue);

  let expression: z.ZodType;
  const hasExpression = (value: unknown): boolean => {
    if (expression.safeParse(value).success) return true;
    if (Array.isArray(value)) return value.some(hasExpression);
    if (typeof value === "object" && value !== null) {
      return Object.values(value as Record<string, unknown>).some(
        hasExpression,
      );
    }
    return false;
  };

  const visibility: z.ZodType = z.lazy(() => {
    const operand = z.union([z.number(), expression]);
    const ops = {
      eq: z.unknown().optional(),
      neq: z.unknown().optional(),
      gt: operand.optional(),
      gte: operand.optional(),
      lt: operand.optional(),
      lte: operand.optional(),
      not: z.literal(true).optional(),
    };
    const single = z.union([
      z.strictObject({ $state: z.string(), ...ops }),
      z.strictObject({ $item: z.string(), ...ops }),
      z.strictObject({ $index: z.literal(true), ...ops }),
      z.strictObject({ $value: jsonValue, ...ops }),
    ]);
    return z.union([
      z.boolean(),
      single,
      z.array(single),
      z.strictObject({ $and: z.array(visibility) }),
      z.strictObject({ $or: z.array(visibility) }),
    ]);
  });
  if (ids) tagWithId(visibility, ids.visibility);

  expression = z.union([
    ...["$state", "$item", "$bindState", "$bindItem", "$template"].map((key) =>
      z.strictObject({ [key]: z.string() }),
    ),
    z.strictObject({ $index: z.literal(true) }),
    z.strictObject({ $cond: visibility, $then: jsonValue, $else: jsonValue }),
    z.strictObject({
      $computed: z.string(),
      args: z.record(z.string(), jsonValue).optional(),
    }),
  ]);
  if (ids) tagWithId(expression, ids.expression);

  const repeat = z.strictObject({
    statePath: z.union([z.string(), z.strictObject({ $item: z.string() })]),
    key: z.string().optional(),
  });
  if (ids) tagWithId(repeat, ids.repeat);

  const dynamicCache = new Map<z.ZodType, z.ZodType>();

  const transformDynamic = (value: z.ZodType): z.ZodType => {
    const originalDef = value.def as unknown as Record<string, unknown>;
    let source = value;
    let convertedOptions: z.ZodType[] | undefined;
    if (originalDef.discriminator) {
      const options = originalDef.options as z.ZodType[];
      convertedOptions = options.map((option) => dynamic(option));
      source = z.union(convertedOptions);
    }
    const def = source.def as unknown as Record<string, unknown>;
    const nextDef: Record<string, unknown> = { ...def };
    if (convertedOptions) {
      nextDef.options = convertedOptions;
      if (Array.isArray(originalDef.checks) && originalDef.checks.length > 0) {
        nextDef.checks = (originalDef.checks as SchemaCheck[]).map((check) =>
          guardCustomCheck(check, hasExpression),
        );
      }
    }

    if (def.type === "array" && isSchema(def.element)) {
      nextDef.element = dynamic(def.element);
    }
    if (isSchema(def.valueType)) {
      nextDef.valueType = dynamic(def.valueType);
    }
    if (isSchema(def.innerType)) {
      nextDef.innerType = dynamic(def.innerType);
    }
    if (def.type === "tuple" && Array.isArray(def.items)) {
      nextDef.items = (def.items as z.ZodType[]).map((item) => dynamic(item));
      if (isSchema(def.rest)) nextDef.rest = dynamic(def.rest);
    }
    if (def.type === "intersection") {
      if (isSchema(def.left)) nextDef.left = dynamic(def.left);
      if (isSchema(def.right)) nextDef.right = dynamic(def.right);
    }
    if (def.type === "object") {
      if (isSchema(def.catchall) && def.catchall.def.type !== "never") {
        nextDef.catchall = dynamic(def.catchall);
      }
      const shape: Record<string, z.ZodType> = {};
      for (const [key, field] of Object.entries(
        def.shape as Record<string, z.ZodType>,
      )) {
        let transformed = dynamic(field);
        if (field.def.type === "nullable") transformed = transformed.optional();
        shape[key] = transformed;
      }
      nextDef.shape = shape;
    }
    if (
      !convertedOptions &&
      def.type === "union" &&
      Array.isArray(def.options)
    ) {
      nextDef.options = (def.options as z.ZodType[]).map((option) =>
        dynamic(option),
      );
    }
    if (def.type === "lazy" && typeof def.getter === "function") {
      nextDef.getter = () => dynamic((def.getter as () => z.ZodType)());
    }
    if (Array.isArray(def.checks) && def.checks.length > 0) {
      nextDef.checks = (def.checks as SchemaCheck[]).map((check) =>
        guardCustomCheck(check, hasExpression),
      );
    }

    let result = source.clone(nextDef as never);
    if (value.description) result = result.describe(value.description);
    if (SKIP_EXPRESSION_WRAP.has(def.type as string)) return result;
    return z.union([result, expression]);
  };

  const dynamic = (value: z.ZodType): z.ZodType => {
    const cached = dynamicCache.get(value);
    if (cached) return cached;
    let result: z.ZodType;
    const placeholder = z.lazy(() => result);
    dynamicCache.set(value, placeholder);
    result = transformDynamic(value);
    dynamicCache.set(value, result);
    return result;
  };

  const toStrictDynamicObject = (schema: z.ZodType): z.ZodType => {
    if (!(schema instanceof z.ZodObject)) return dynamic(schema);
    const def = schema.def as {
      shape: Record<string, z.ZodType>;
      catchall?: z.ZodType;
      checks?: SchemaCheck[];
    };
    if (def.catchall && def.catchall.def.type !== "never") {
      return dynamic(schema);
    }
    const shape: Record<string, z.ZodType> = {};
    for (const [key, field] of Object.entries(def.shape)) {
      let transformed = dynamic(field);
      if (field.def.type === "nullable") transformed = transformed.optional();
      shape[key] = transformed;
    }
    let result: z.ZodType = z.strictObject(shape);
    if (def.checks?.length) {
      result = result.check(
        ...def.checks.map((check) => guardCustomCheck(check, hasExpression)),
      );
    }
    return result;
  };

  const actionEntries = new Map<string, ActionEntry>();
  for (const builtIn of catalog.schema.builtInActions ?? []) {
    actionEntries.set(builtIn.name, {
      description: builtIn.description,
      builtIn: true,
    });
  }
  for (const [name, action] of Object.entries(data.actions ?? {})) {
    actionEntries.set(name, {
      params: action?.params,
      description: action?.description,
      builtIn: false,
    });
  }
  const actionNames = [...actionEntries.keys()];
  const actionNameSchema: z.ZodType =
    actionNames.length > 0
      ? z.enum(actionNames as [string, ...string[]])
      : z.string();

  const builtInParams = (name: string): z.ZodType => {
    switch (name) {
      case "setState":
        return z.strictObject({
          statePath: dynamic(z.string()),
          value: jsonValue,
        });
      case "pushState":
        return z.strictObject({
          statePath: dynamic(z.string()),
          value: jsonValue,
          clearStatePath: dynamic(z.string()).optional(),
        });
      case "removeState":
        return z.strictObject({
          statePath: dynamic(z.string()),
          index: dynamic(z.number()),
        });
      case "validateForm":
        return z.strictObject({ statePath: dynamic(z.string()).optional() });
      case "navigate":
        return z.strictObject({ href: dynamic(z.string()) });
      case "push":
        return z.strictObject({ screen: dynamic(z.string()) });
      case "pop":
        return z.strictObject({});
      default:
        return z.record(z.string(), jsonValue);
    }
  };

  const builtInParamsRequired = (name: string): boolean =>
    name === "setState" ||
    name === "pushState" ||
    name === "removeState" ||
    name === "navigate" ||
    name === "push";

  let actionBindingList: z.ZodType | undefined;
  let actionBindings: z.ZodType | undefined;

  if (structure.supportsActions) {
    const confirm = z.strictObject({
      title: z.string(),
      message: z.string(),
      confirmLabel: z.string().optional(),
      cancelLabel: z.string().optional(),
      variant: z.enum(["default", "danger"]).optional(),
    });
    if (ids) tagWithId(confirm, ids.actionConfirm);

    const successStep = z.union([
      z.strictObject({ navigate: z.string() }),
      z.strictObject({ set: z.record(z.string(), jsonValue) }),
      z.strictObject({
        action: actionNameSchema,
        params: z.record(z.string(), jsonValue).optional(),
      }),
    ]);
    const onSuccess = z.union([successStep, z.array(successStep)]);
    if (ids) tagWithId(onSuccess, ids.actionOnSuccess);

    const errorStep = z.union([
      z.strictObject({ set: z.record(z.string(), jsonValue) }),
      z.strictObject({
        action: actionNameSchema,
        params: z.record(z.string(), jsonValue).optional(),
      }),
    ]);
    const onError = z.union([errorStep, z.array(errorStep)]);
    if (ids) tagWithId(onError, ids.actionOnError);

    const buildActionVariant = (
      name: string,
      entry: ActionEntry,
    ): z.ZodType => {
      const params = entry.builtIn
        ? builtInParams(name)
        : entry.params
          ? toStrictDynamicObject(entry.params)
          : z.record(z.string(), jsonValue);
      const required = entry.builtIn
        ? builtInParamsRequired(name)
        : entry.params
          ? !optionalParams(entry.params)
          : false;
      let variant: z.ZodType = z.strictObject({
        action: z.literal(name),
        params: required ? params : params.optional(),
        confirm: confirm.optional(),
        onSuccess: onSuccess.optional(),
        onError: onError.optional(),
        preventDefault: z.boolean().optional(),
      });
      if (entry.description) variant = variant.describe(entry.description);
      return variant;
    };

    const variants = [...actionEntries.entries()].map(([name, entry]) =>
      buildActionVariant(name, entry),
    );
    const binding =
      variants.length === 0
        ? z.strictObject({
            action: z.string(),
            params: z.record(z.string(), jsonValue).optional(),
            confirm: confirm.optional(),
            onSuccess: onSuccess.optional(),
            onError: onError.optional(),
            preventDefault: z.boolean().optional(),
          })
        : variants.length === 1
          ? variants[0]!
          : z.discriminatedUnion(
              "action",
              variants as [z.ZodObject, ...z.ZodObject[]],
            );
    if (ids) tagWithId(binding, ids.actionBinding);

    const bindingList = z.union([binding, z.array(binding)]);
    if (ids) tagWithId(bindingList, ids.actionBindingList);
    actionBindingList = bindingList;

    const bindings = z.record(z.string(), bindingList);
    if (ids) tagWithId(bindings, ids.actionBindings);
    actionBindings = bindings;
  }

  const elementVariants: z.ZodType[] = [];
  for (const [type, component] of componentEntries) {
    const elementShape: Record<string, z.ZodType> = {
      type: z.literal(type),
      props: component.props
        ? toStrictDynamicObject(component.props)
        : z.strictObject({}),
      children: z.array(z.string()).optional(),
    };
    const namedSlots =
      component.slots?.filter((slot) => slot !== "default") ?? [];
    if (structure.supportsSlots && namedSlots.length > 0) {
      elementShape.slots = z
        .strictObject(
          Object.fromEntries(
            namedSlots.map((slot) => [slot, z.array(z.string()).optional()]),
          ),
        )
        .optional();
    }
    elementShape.visible = visibility.optional();
    if (structure.supportsActions) {
      if (component.events !== undefined) {
        if (component.events.length > 0) {
          elementShape.on = z
            .strictObject(
              Object.fromEntries(
                component.events.map((event) => [
                  event,
                  actionBindingList!.optional(),
                ]),
              ),
            )
            .optional();
        }
      } else {
        elementShape.on = actionBindings!.optional();
      }
      elementShape.watch = actionBindings!.optional();
    }
    elementShape.repeat = repeat.optional();

    const annotations: string[] = [];
    if (component.description) annotations.push(component.description);
    if (namedSlots.length > 0) {
      annotations.push(`[slots: ${namedSlots.join(", ")}]`);
    }
    if (component.events && component.events.length > 0) {
      annotations.push(`[events: ${component.events.join(", ")}]`);
    }
    let element: z.ZodType = z.strictObject(elementShape);
    if (annotations.length > 0)
      element = element.describe(annotations.join(" "));
    elementVariants.push(element);
  }

  const elementSchema =
    elementVariants.length === 1
      ? elementVariants[0]!
      : z.discriminatedUnion(
          "type",
          elementVariants as [z.ZodObject, ...z.ZodObject[]],
        );

  return {
    kind: "flat-tree",
    structure,
    schema: z.strictObject({
      root: z.string(),
      elements: z.record(z.string(), elementSchema),
      state: z.record(z.string(), jsonValue).optional(),
    }),
    actionNames,
  };
}
