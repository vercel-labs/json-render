import {
  defineCatalog,
  defineDirective,
  defineSchema,
} from "@json-render/core";
import { describe, expect, it } from "vitest";
import { z, ZodError } from "zod";
import { schema } from "./schema";

const catalogData = {
  components: {
    Text: {
      props: z.object({
        text: z.union([z.string(), z.object({ $state: z.string() })]),
      }),
      description: "Show a value",
    },
  },
  actions: {},
};

const spec = {
  root: "text",
  elements: {
    text: { type: "Text", props: { text: { $state: "/name" } }, children: [] },
  },
};

type Expect<T extends true> = T;
type IsAssignable<A, B> = [A] extends [B] ? true : false;

describe("React catalog runtime state", () => {
  it("preserves initial state through validation and the public Zod schema", () => {
    const catalog = defineCatalog(schema, catalogData);
    const state = { name: "Ada", rows: [{ count: 1 }], selection: null };
    const input = { ...spec, state, extra: "outside the schema" };
    const expected = { ...spec, state };

    expect(catalog.validate(input)).toEqual({ success: true, data: expected });
    expect(catalog.zodSchema().parse(input)).toEqual(expected);
    expect(catalog.zodSchema()).toBe(catalog.zodSchema());
    expect(catalog.validate(spec)).toEqual({ success: true, data: spec });
  });

  it("rejects a non-object state", () => {
    const catalog = defineCatalog(schema, catalogData);
    const error = { success: false, error: { issues: [{ path: ["state"] }] } };

    for (const state of [null, []]) {
      const input = { ...spec, state };
      expect(catalog.validate(input)).toMatchObject(error);
      expect(catalog.zodSchema().safeParse(input)).toMatchObject(error);
    }
  });

  it("uses the component definitions from catalog creation for runtime validation", () => {
    const components: Record<string, typeof catalogData.components.Text> = {
      Text: { ...catalogData.components.Text },
    };
    const catalog = defineCatalog(schema, { ...catalogData, components });
    components.Text!.props = components.Text!.props.refine(() => false);
    components.Extra = catalogData.components.Text;
    const input = {
      ...spec,
      elements: { text: { ...spec.elements.text, type: "Extra" } },
      state: { name: "Ada" },
    };

    expect(catalog.validate(input).success).toBe(false);
    expect(catalog.zodSchema().safeParse(input).success).toBe(false);
    expect(catalog.validate({ ...spec, state: input.state }).success).toBe(
      true,
    );
  });

  it("reads prop schemas once and leaves metadata getters for the prompt", () => {
    const reads = { props: 0, description: 0, example: 0, extra: 0 };
    const data = {
      components: {
        Text: {
          get props() {
            reads.props += 1;
            return catalogData.components.Text.props;
          },
          get description() {
            reads.description += 1;
            return "Component description";
          },
          get example() {
            reads.example += 1;
            return { text: "Example text" };
          },
          get extra() {
            reads.extra += 1;
            return "component metadata";
          },
        },
      },
      actions: {},
      get extra() {
        reads.extra += 1;
        return "catalog metadata";
      },
    };
    const catalog = defineCatalog(schema, data);
    expect(catalog.schema).toBe(schema);
    expect(catalog.data).toBe(data);
    expect(reads).toEqual({ props: 1, description: 0, example: 0, extra: 0 });

    const input = { ...spec, state: { name: "Ada" } };
    expect(catalog.validate(input).success).toBe(true);
    expect(catalog.zodSchema().parse(input)).toEqual(input);
    expect(reads).toEqual({ props: 1, description: 0, example: 0, extra: 0 });

    const prompt = catalog.prompt();
    expect(prompt).toContain("Component description");
    expect(prompt).toContain("Example text");
    expect(reads.description).toBeGreaterThan(0);
    expect(reads.example).toBeGreaterThan(0);
    expect(reads.extra).toBe(0);
  });

  it("preserves the catalog's generation schemas and prompt", () => {
    const baseline = defineCatalog(
      defineSchema(() => schema.definition, schema),
      catalogData,
    );
    const catalog = defineCatalog(schema, catalogData);
    expect(catalog.validate({ ...spec, state: { name: "Ada" } }).success).toBe(
      true,
    );

    for (const strict of [false, true]) {
      expect(catalog.jsonSchema({ strict })).toEqual(
        baseline.jsonSchema({ strict }),
      );
      expect(catalog.jsonSchema({ strict })).not.toHaveProperty(
        "properties.state",
      );
    }
    expect(catalog.prompt()).toBe(baseline.prompt());
  });

  it("respects a custom schema's state field", () => {
    const custom = defineSchema((s) => ({
      ...schema.definition,
      spec: s.object({ ...schema.definition.spec.inner!, state: s.string() }),
    }));
    const derived = { ...schema, definition: custom.definition };
    const catalog = defineCatalog(custom, catalogData);
    const derivedCatalog = derived.createCatalog(catalogData);
    const input = { ...spec, state: "custom" };

    expect(catalog.validate(input)).toEqual({
      success: true,
      data: input,
    });
    expect(derivedCatalog.schema).toBe(derived);
    expect(derivedCatalog.validate(input)).toEqual(catalog.validate(input));
    expect(derivedCatalog.zodSchema().parse(input)).toEqual(input);
  });

  it("types the optional state on validate and zodSchema output", () => {
    const catalog = defineCatalog(schema, { components: {}, actions: {} });
    const input = { root: "root", elements: {}, state: { count: 1 } };

    const validated = catalog.validate(input);
    const parsed = catalog.zodSchema().parse(input);

    // Compile-time assertion: both outputs expose the optional state record.
    // These index accesses stop compiling (TS2339) if `state` is missing.
    type RuntimeSpec = NonNullable<ReturnType<typeof catalog.validate>["data"]>;
    type _StateIsOptionalRecord = Expect<
      IsAssignable<RuntimeSpec["state"], Record<string, unknown> | undefined>
    >;
    const stateIsOptionalRecord: _StateIsOptionalRecord = true;

    const validatedState: Record<string, unknown> | undefined =
      validated.data?.state;
    const parsedState: Record<string, unknown> | undefined = parsed.state;

    expect(stateIsOptionalRecord).toBe(true);
    expect(validatedState).toEqual({ count: 1 });
    expect(parsedState).toEqual({ count: 1 });
  });

  it("reports state errors alongside root errors", () => {
    const catalog = defineCatalog(schema, catalogData);
    const input = { ...spec, root: 42, state: null };

    const validated = catalog.validate(input);
    const parsed = catalog.zodSchema().safeParse(input);
    const issuePaths = (issues: readonly { path: PropertyKey[] }[]) =>
      issues.map((issue) => issue.path);

    expect(validated.success).toBe(false);
    expect(parsed.success).toBe(false);
    expect(validated.error).toBeDefined();
    expect(parsed.error).toBeDefined();
    expect(validated.error).toBeInstanceOf(ZodError);
    expect(issuePaths(validated.error!.issues)).toEqual(
      issuePaths(parsed.error!.issues),
    );
    expect(issuePaths(validated.error!.issues)).toEqual([["root"], ["state"]]);

    // Non-object input fails once at the root, so the `state` pass must not
    // duplicate that issue.
    for (const raw of [null, 42, "spec", []]) {
      const rawValidated = catalog.validate(raw);
      const rawParsed = catalog.zodSchema().safeParse(raw);
      expect(issuePaths(rawValidated.error!.issues)).toEqual(
        issuePaths(rawParsed.error!.issues),
      );
    }
  });

  it("keeps custom directives valid when state and another field fail", () => {
    const format = defineDirective({
      name: "$format",
      schema: z.object({ $format: z.string(), value: z.unknown() }),
      resolve: (value) => String(value.value ?? ""),
    });
    const catalog = defineCatalog(schema, {
      components: {
        Text: {
          props: z.object({
            text: z.string(),
            tone: z.enum(["plain", "loud"]),
          }),
          description: "Show a value",
        },
        Label: {
          props: z.object({ text: z.string() }),
          description: "Show a label",
        },
      },
      actions: {},
    });
    const input = {
      root: 42,
      elements: {
        text: {
          type: "Text",
          props: {
            text: { $format: "date", value: { $state: "/createdAt" } },
            tone: "plain",
          },
          children: [],
        },
      },
      state: null,
    };
    const issuePaths = (issues: readonly { path: PropertyKey[] }[]) =>
      issues.map((issue) => issue.path);
    const propPath = ["elements", "text", "props", "text"];

    // Without the directive the prop is genuinely invalid, so the checks below
    // are about `options` being kept, not about the prop schema being open.
    const withoutDirectives = catalog.validate(input);
    expect(withoutDirectives.success).toBe(false);
    expect(issuePaths(withoutDirectives.error!.issues)).toContainEqual(
      propPath,
    );

    const validated = catalog.validate(input, { directives: [format] });
    expect(validated.success).toBe(false);
    // Only the real `root` and `state` issues remain: the registered `$format`
    // directive prop is not re-parsed as a plain prop.
    expect(issuePaths(validated.error!.issues)).toEqual([["root"], ["state"]]);
  });
});
