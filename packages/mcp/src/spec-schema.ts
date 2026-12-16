import { z } from "zod";
import {
  ActionConfirmSchema,
  type Catalog,
  type SchemaType,
} from "@json-render/core";

/** Named `$defs` ids assigned by the flat-tree schema builder. */
export interface FlatTreeDefIds {
  jsonValue: string;
  expression: string;
  visibility: string;
  actionBinding?: string;
  actionConfirm?: string;
  actionOnSuccess?: string;
  actionOnError?: string;
  actionBindings?: string;
}

/** Compiled catalog spec schema and capability flags for MCP tool registration. */
export type BuiltCatalogSpecSchema =
  | {
      kind: "flat-tree";
      schema: z.ZodType;
      supportsSlots: boolean;
      supportsActions: boolean;
      hasFunctions: boolean;
      actionNames: string[];
      componentNames: string[];
      defIds: FlatTreeDefIds;
    }
  | { kind: "custom"; schema: z.ZodType };

interface ComponentEntry {
  props?: z.ZodType;
  slots?: string[];
  events?: string[];
  description?: string;
}

interface CatalogData {
  components?: Record<string, ComponentEntry | undefined>;
  actions?: Record<
    string,
    { params?: z.ZodType; description?: string } | undefined
  >;
  functions?: Record<string, unknown>;
}

const FLAT_SPEC_KEYS = new Set(["root", "elements", "state"]);
const FLAT_ELEMENT_KEYS = new Set([
  "type",
  "props",
  "children",
  "slots",
  "visible",
  "on",
  "watch",
  "repeat",
]);

const OPAQUE_ACTION_VALUE_KEYS = new Set(["params", "set"]);

function stripNullPlaceholders(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNullPlaceholders);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (field === null) continue;
    out[key] = OPAQUE_ACTION_VALUE_KEYS.has(key)
      ? field
      : stripNullPlaceholders(field);
  }
  return out;
}

function stripOptionalNulls(value: unknown): unknown {
  return value == null ? undefined : stripNullPlaceholders(value);
}

const SKIP_WRAP = new Set([
  "optional",
  "nullable",
  "lazy",
  "union",
  "intersection",
  "any",
  "unknown",
]);

const CHILD_FIELDS = [
  "element",
  "valueType",
  "innerType",
  "rest",
  "left",
  "right",
  "catchall",
] as const;

type SchemaCheck = Parameters<z.ZodType["check"]>[number];

function collectIds(roots: z.ZodType[]): Set<string> {
  const ids = new Set<string>();
  const seen = new Set<z.ZodType>();
  const walk = (node: unknown) => {
    if (!(node instanceof z.ZodType) || seen.has(node)) return;
    seen.add(node);
    const id = z.globalRegistry.get(node)?.id;
    if (typeof id === "string") ids.add(id);
    const def = node.def as unknown as Record<string, unknown>;
    for (const key of CHILD_FIELDS) walk(def[key]);
    if (def.shape && typeof def.shape === "object") {
      Object.values(def.shape as Record<string, unknown>).forEach(walk);
    }
    for (const key of ["options", "items"]) {
      if (Array.isArray(def[key])) (def[key] as unknown[]).forEach(walk);
    }
    if (typeof def.getter === "function") {
      try {
        walk((def.getter as () => unknown)());
      } catch {}
    }
  };
  roots.forEach(walk);
  return ids;
}

function guardChecks(
  checks: unknown,
  hasExpression: (value: unknown) => boolean,
): SchemaCheck[] | undefined {
  if (!Array.isArray(checks) || checks.length === 0) return undefined;
  return checks.map((check) => {
    const def = check?._zod?.def;
    if (def?.check !== "custom") return check;
    const prev = def.when as ((p: { value: unknown }) => boolean) | undefined;
    const when = (p: { value: unknown }) =>
      !hasExpression(p.value) && (prev?.(p) ?? true);
    return { ...check, _zod: { ...check._zod, def: { ...def, when } } };
  });
}

function unionOf<T extends z.ZodObject>(variants: T[], key: string): z.ZodType {
  return variants.length === 1
    ? variants[0]!
    : z.discriminatedUnion(key, [variants[0]!, ...variants.slice(1)]);
}

function makeTagger(taken: Set<string>) {
  return <T extends z.ZodType>(schema: T, base: string): T => {
    let id = base;
    for (let n = 1; taken.has(id); n++) {
      id = n === 1 ? `${base}_jr` : `${base}_jr${n}`;
    }
    taken.add(id);
    const meta = z.globalRegistry.get(schema);
    z.globalRegistry.add(schema, meta ? { ...meta, id } : { id });
    return schema;
  };
}

function idOf(schema: z.ZodType): string {
  const id = z.globalRegistry.get(schema)?.id;
  if (typeof id !== "string") throw new Error("Schema is not tagged");
  return id;
}

function cloneSchemaWithDef(
  schema: z.ZodType,
  updates: Record<string, unknown>,
): z.ZodType {
  const def = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(schema.def),
  ) as Record<string, unknown>;
  for (const [key, value] of Object.entries(updates)) {
    Object.defineProperty(def, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return schema.clone(def as never);
}

function optionalizeShapeField(
  original: z.ZodType,
  transformed: z.ZodType,
): z.ZodType {
  return original.def.type === "nullable" && !original._zod.optin
    ? transformed.prefault(null)
    : transformed;
}

function unwrapPipeInput(schema: z.ZodType): z.ZodType {
  let current = schema;
  while ((current.def as unknown as Record<string, unknown>).type === "pipe") {
    const input = (current.def as unknown as Record<string, unknown>).in;
    if (!(input instanceof z.ZodType)) break;
    current = input;
  }
  return current;
}

/**
 * Recursively make nullable object fields optional by prefaulting them with
 * `null`, matching MCP admission while preserving refinements and transforms.
 */
export function optionalizeNullableProps(schema: z.ZodType): z.ZodType {
  const cache = new Map<z.ZodType, z.ZodType>();
  const transform = (value: z.ZodType): z.ZodType => {
    const cached = cache.get(value);
    if (cached) return cached;
    let result: z.ZodType;
    cache.set(
      value,
      z.lazy(() => result),
    );
    const def = value.def as unknown as Record<string, unknown>;
    const type = def.type as string;
    if (type === "object") {
      const shape = def.shape as Record<string, z.ZodType>;
      const nextShape: Record<string, z.ZodType> = {};
      let changed = false;
      for (const [key, field] of Object.entries(shape)) {
        const next = optionalizeShapeField(field, transform(field));
        nextShape[key] = next;
        if (next !== field) changed = true;
      }
      const catchall = def.catchall;
      const nextCatchall =
        catchall instanceof z.ZodType ? transform(catchall) : catchall;
      if (nextCatchall !== catchall) changed = true;
      result = changed
        ? cloneSchemaWithDef(value, {
            shape: nextShape,
            ...(nextCatchall !== catchall ? { catchall: nextCatchall } : {}),
          })
        : value;
    } else if (type === "array") {
      const element = def.element as z.ZodType;
      const next = transform(element);
      result =
        next === element ? value : cloneSchemaWithDef(value, { element: next });
    } else if (type === "union") {
      const options = def.options as z.ZodType[];
      const nextOptions = options.map(transform);
      result = nextOptions.every((option, index) => option === options[index])
        ? value
        : cloneSchemaWithDef(value, { options: nextOptions });
    } else if (
      type === "optional" ||
      type === "nullable" ||
      type === "default" ||
      type === "prefault"
    ) {
      const inner = def.innerType as z.ZodType;
      const next = transform(inner);
      result =
        next === inner ? value : cloneSchemaWithDef(value, { innerType: next });
    } else if (type === "lazy") {
      const getter = def.getter as () => z.ZodType;
      result = cloneSchemaWithDef(value, {
        getter: () => transform(getter()),
      });
    } else if (type === "pipe") {
      const input = def.in as z.ZodType;
      const next = transform(input);
      result = next === input ? value : cloneSchemaWithDef(value, { in: next });
    } else {
      result = value;
    }
    cache.set(value, result);
    return result;
  };
  return transform(schema);
}

/**
 * Build a catalog-driven Zod schema for a flat-tree spec with shared named
 * JSON Schema definitions, or fall back to `catalog.zodSchema()` for custom
 * schema shapes.
 */
export function buildMcpSpecSchema(
  catalog: Catalog,
  options?: { deferTransforms?: boolean },
): BuiltCatalogSpecSchema {
  const spec = catalog.schema.definition.spec;
  const specShape =
    spec.kind === "object"
      ? (spec.inner as Record<string, SchemaType>)
      : undefined;
  const elDef =
    specShape?.elements?.kind === "record"
      ? (specShape.elements.inner as SchemaType)
      : undefined;
  const elShape =
    elDef?.kind === "object"
      ? (elDef.inner as Record<string, SchemaType>)
      : undefined;
  const data = (catalog.data ?? {}) as CatalogData;
  const components = Object.entries(data.components ?? {}).filter(
    (entry): entry is [string, ComponentEntry] => Boolean(entry[1]),
  );

  const isFlatTree =
    specShape !== undefined &&
    elShape !== undefined &&
    specShape.root?.kind === "string" &&
    elShape.type?.kind === "ref" &&
    elShape.type.inner === "catalog.components" &&
    elShape.props?.kind === "propsOf" &&
    elShape.props.inner === "catalog.components" &&
    Object.keys(specShape).every((k) => FLAT_SPEC_KEYS.has(k)) &&
    Object.keys(elShape).every((k) => FLAT_ELEMENT_KEYS.has(k)) &&
    components.length > 0;
  if (!isFlatTree) return { kind: "custom", schema: catalog.zodSchema() };

  const catDef = catalog.schema.definition.catalog;
  const catShape =
    catDef.kind === "object"
      ? (catDef.inner as Record<string, SchemaType>)
      : undefined;
  const supportsSlots = elShape.slots !== undefined;
  const supportsActions =
    (catalog.schema.builtInActions?.length ?? 0) > 0 ||
    catalog.actionNames.length > 0 ||
    elShape.on !== undefined ||
    catShape?.actions !== undefined;
  const hasFunctions = Boolean(
    data.functions && Object.keys(data.functions).length > 0,
  );

  const tag = makeTagger(
    collectIds([
      ...components.flatMap(([, c]) => (c.props ? [c.props] : [])),
      ...Object.values(data.actions ?? {}).flatMap((a) =>
        a?.params ? [a.params] : [],
      ),
    ]),
  );

  const jsonValue = tag(z.json(), "JsonValue");
  let expression: z.ZodType;
  const hasExpression = (value: unknown): boolean =>
    Boolean(
      value &&
      typeof value === "object" &&
      (expression.safeParse(value).success ||
        Object.values(value).some(hasExpression)),
    );

  const visibility: z.ZodType = tag(
    z.lazy(() => {
      const op = z.union([z.number(), expression]).optional();
      const ops = {
        eq: z.unknown().optional(),
        neq: z.unknown().optional(),
        gt: op,
        gte: op,
        lt: op,
        lte: op,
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
    }),
    "VisibilityCondition",
  );

  expression = tag(
    z.union([
      ...["$state", "$item", "$bindState", "$bindItem", "$template"].map(
        (key) => z.strictObject({ [key]: z.string() }),
      ),
      z.strictObject({ $index: z.literal(true) }),
      z.strictObject({ $cond: visibility, $then: jsonValue, $else: jsonValue }),
      z.strictObject({
        $computed: z.string(),
        args: z.record(z.string(), jsonValue).optional(),
      }),
    ]),
    "PropExpression",
  );

  const repeat = tag(
    z.strictObject({
      statePath: z.union([z.string(), z.strictObject({ $item: z.string() })]),
      key: z.string().optional(),
    }),
    "RepeatConfig",
  );

  const defIds: FlatTreeDefIds = {
    jsonValue: idOf(jsonValue),
    expression: idOf(expression),
    visibility: idOf(visibility),
  };

  const deferTransforms = options?.deferTransforms === true;
  const cache = new Map<z.ZodType, z.ZodType>();
  const transformShape = (shape: Record<string, z.ZodType>) =>
    Object.fromEntries(
      Object.entries(shape).map(([k, f]) => [
        k,
        optionalizeShapeField(f, dynamic(f)),
      ]),
    );

  const dynamic = (value: z.ZodType): z.ZodType => {
    const cached = cache.get(value);
    if (cached) return cached;
    let result: z.ZodType;
    cache.set(
      value,
      z.lazy(() => result),
    );
    const orig = value.def as unknown as Record<string, unknown>;
    if (deferTransforms && orig.type === "pipe") {
      const input = unwrapPipeInput(value);
      let unwrapped =
        (input.def as unknown as Record<string, unknown>).type === "transform"
          ? z.unknown()
          : dynamic(input);
      if (value.description) unwrapped = unwrapped.describe(value.description);
      result = unwrapped;
      cache.set(value, result);
      return result;
    }
    const source = orig.discriminator
      ? z.union(orig.options as [z.ZodType, z.ZodType])
      : value;
    const def: Record<string, unknown> = {
      ...(source.def as unknown as Record<string, unknown>),
    };
    for (const key of CHILD_FIELDS) {
      const child = def[key];
      if (child instanceof z.ZodType && child.def.type !== "never") {
        def[key] = dynamic(child);
      }
    }
    if (def.shape) {
      def.shape = transformShape(def.shape as Record<string, z.ZodType>);
    }
    for (const key of ["options", "items"]) {
      if (Array.isArray(def[key])) {
        def[key] = (def[key] as z.ZodType[]).map(dynamic);
      }
    }
    if (typeof def.getter === "function") {
      const getter = def.getter as () => z.ZodType;
      def.getter = () => dynamic(getter());
    }
    const checks = guardChecks(orig.checks ?? def.checks, hasExpression);
    if (checks) def.checks = checks;
    let literal = source.clone(def as never);
    if (value.description) literal = literal.describe(value.description);
    result = SKIP_WRAP.has(def.type as string)
      ? literal
      : z.union([expression, literal]);
    cache.set(value, result);
    return result;
  };

  const strictProps = (schema: z.ZodType): z.ZodType => {
    const target =
      deferTransforms &&
      (schema.def as unknown as Record<string, unknown>).type === "pipe"
        ? unwrapPipeInput(schema)
        : schema;
    if (
      deferTransforms &&
      (target.def as unknown as Record<string, unknown>).type === "transform"
    ) {
      return z.unknown();
    }
    if (
      !(target instanceof z.ZodObject) ||
      (target.def.catchall && target.def.catchall._zod.def.type !== "never")
    ) {
      return dynamic(target);
    }
    const base = z.strictObject(
      transformShape(target.shape as Record<string, z.ZodType>),
    );
    const checks = guardChecks(target.def.checks, hasExpression);
    return checks ? base.check(...checks) : base;
  };

  const actionNames: string[] = [];
  let actionBindingList: z.ZodType | undefined;
  let actionBindings: z.ZodType | undefined;

  if (supportsActions) {
    const merged = new Map<
      string,
      { params?: z.ZodType; description?: string; builtIn: boolean }
    >();
    for (const a of catalog.schema.builtInActions ?? []) {
      merged.set(a.name, { description: a.description, builtIn: true });
    }
    for (const [name, a] of Object.entries(data.actions ?? {})) {
      if (a) merged.set(name, { ...a, builtIn: false });
    }
    actionNames.push(...merged.keys());
    const actionName = actionNames.length
      ? z.enum(actionNames as [string, ...string[]])
      : z.string();
    const dynStr = dynamic(z.string());
    const openParams = z.record(z.string(), jsonValue);
    const invoke = z.strictObject({
      action: actionName,
      params: openParams.nullish(),
    });
    const setStep = z.strictObject({ set: openParams });
    const confirm = tag(
      ActionConfirmSchema.extend({
        confirmLabel: z.string().nullish(),
        cancelLabel: z.string().nullish(),
        variant: z.enum(["default", "danger"]).nullish(),
      }).strict(),
      "ActionConfirm",
    );
    const onSuccess = tag(
      z.union([
        z.union([z.strictObject({ navigate: z.string() }), setStep, invoke]),
        z.array(
          z.union([z.strictObject({ navigate: z.string() }), setStep, invoke]),
        ),
      ]),
      "ActionOnSuccess",
    );
    const onError = tag(
      z.union([
        z.union([setStep, invoke]),
        z.array(z.union([setStep, invoke])),
      ]),
      "ActionOnError",
    );
    const extras = {
      confirm: confirm.nullish(),
      onSuccess: onSuccess.nullish(),
      onError: onError.nullish(),
      preventDefault: z.boolean().nullish(),
    };
    const builtIns: Record<string, [z.ZodType, boolean]> = {
      setState: [z.strictObject({ statePath: dynStr, value: jsonValue }), true],
      pushState: [
        z.strictObject({
          statePath: dynStr,
          value: jsonValue,
          clearStatePath: dynStr.optional(),
        }),
        true,
      ],
      removeState: [
        z.strictObject({ statePath: dynStr, index: dynamic(z.number()) }),
        true,
      ],
      validateForm: [z.strictObject({ statePath: dynStr.optional() }), false],
      navigate: [z.strictObject({ href: dynStr }), true],
      push: [z.strictObject({ screen: dynStr }), true],
      pop: [z.strictObject({}), false],
    };

    const variants = [...merged.entries()].map(([name, entry]) => {
      const [params, required]: [z.ZodType, boolean] = entry.builtIn
        ? (builtIns[name] ?? [openParams, false])
        : entry.params
          ? (() => {
              const p = strictProps(entry.params);
              const opt =
                p instanceof z.ZodObject &&
                Object.values(p.shape as Record<string, z.ZodType>).every(
                  (f) => f.def.type === "optional",
                );
              return [p, !opt];
            })()
          : [openParams, false];
      const obj = z.strictObject({
        action: z.literal(name),
        params: required ? params : params.nullish(),
        ...extras,
      });
      return entry.description ? obj.describe(entry.description) : obj;
    });

    const binding = tag(
      variants.length
        ? unionOf(variants, "action")
        : z.strictObject({
            action: z.string(),
            params: openParams.nullish(),
            ...extras,
          }),
      "ActionBinding",
    );
    actionBindingList = tag(
      z.union([binding, z.array(binding)]),
      "ActionBindingList",
    );
    actionBindings = tag(
      z.record(z.string(), actionBindingList.nullish()),
      "ActionBindings",
    );
    defIds.actionBinding = idOf(binding);
    defIds.actionConfirm = idOf(confirm);
    defIds.actionOnSuccess = idOf(onSuccess);
    defIds.actionOnError = idOf(onError);
    defIds.actionBindings = idOf(actionBindings);
  }

  const childrenSchema = elShape.children?.optional
    ? z.array(z.string()).optional()
    : z.array(z.string());

  const elements = components.map(([type, component]) => {
    const namedSlots = (component.slots ?? []).filter((s) => s !== "default");
    const shape: Record<string, z.ZodType> = {
      type: z.literal(type),
      props: component.props
        ? strictProps(component.props)
        : z.strictObject({}),
      children: childrenSchema,
      visible: visibility.optional(),
      repeat: repeat.optional(),
    };
    if (supportsSlots && namedSlots.length) {
      shape.slots = z
        .strictObject(
          Object.fromEntries(
            namedSlots.map((s) => [s, z.array(z.string()).optional()]),
          ),
        )
        .optional();
    }
    if (supportsActions) {
      if (component.events === undefined) {
        shape.on = actionBindings!.nullish().transform(stripOptionalNulls);
      } else if (component.events.length) {
        shape.on = z
          .strictObject(
            Object.fromEntries(
              component.events.map((e) => [e, actionBindingList!.nullish()]),
            ),
          )
          .nullish()
          .transform(stripOptionalNulls);
      }
      shape.watch = actionBindings!.nullish().transform(stripOptionalNulls);
    }
    const desc = [
      component.description,
      namedSlots.length ? `[slots: ${namedSlots.join(", ")}]` : "",
      component.events?.length
        ? `[events: ${component.events.join(", ")}]`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    const el = z.strictObject(shape);
    return desc ? el.describe(desc) : el;
  });

  return {
    kind: "flat-tree",
    supportsSlots,
    supportsActions,
    hasFunctions,
    actionNames,
    componentNames: components.map(([type]) => type),
    defIds,
    schema: z.strictObject({
      root: z.string(),
      elements: z.record(z.string(), unionOf(elements, "type")),
      state: z.record(z.string(), jsonValue).optional(),
    }),
  };
}
