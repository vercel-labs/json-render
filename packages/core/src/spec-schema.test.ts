import { describe, it, expect } from "vitest";
import { z } from "zod";
import { defineCatalog, defineSchema } from "./schema";
import {
  buildSpecZodSchema,
  classifyCatalogSchema,
  type BuiltCatalogSpecSchema,
} from "./spec-schema";

const flatSchema = defineSchema((s) => ({
  spec: s.object({
    root: s.string(),
    elements: s.record(
      s.object({
        type: s.ref("catalog.components"),
        props: s.propsOf("catalog.components"),
        children: s.array(s.string()),
        slots: { ...s.record(s.array(s.string())), ...s.optional() },
        on: { ...s.eventsOf("catalog.components"), ...s.optional() },
        visible: { ...s.any(), ...s.optional() },
        watch: { ...s.any(), ...s.optional() },
        repeat: { ...s.any(), ...s.optional() },
      }),
    ),
  }),
  catalog: s.object({
    components: s.map({
      props: s.zod(),
      slots: s.array(s.string()),
      events: s.array(s.string()),
      description: s.string(),
    }),
    actions: s.map({
      params: s.zod(),
      description: s.string(),
    }),
  }),
}));

function built(
  catalog: Parameters<typeof buildSpecZodSchema>[0],
  options?: { namedDefs?: boolean },
): Extract<BuiltCatalogSpecSchema, { kind: "flat-tree" }> {
  const result = buildSpecZodSchema(catalog, options);
  expect(result.kind).toBe("flat-tree");
  return result as Extract<BuiltCatalogSpecSchema, { kind: "flat-tree" }>;
}

function definitions(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: "draft-7", io: "input" }) as {
    definitions?: Record<string, unknown>;
  };
  return json.definitions ?? {};
}

function baseCatalog() {
  return defineCatalog(flatSchema, {
    components: {
      Text: {
        props: z.object({ content: z.string() }),
        slots: [],
        description: "Display text",
      },
      Button: {
        props: z.object({ label: z.string() }),
        slots: [],
        events: ["press"],
        description: "Push a button",
      },
    },
    actions: {
      submit: { description: "Submit the form" },
    },
  });
}

function specWith(element: Record<string, unknown>) {
  return {
    root: "root",
    elements: {
      root: {
        type: "Text",
        props: { content: "Hello" },
        ...element,
      },
    },
  };
}

describe("classifyCatalogSchema", () => {
  it("classifies the flat element tree", () => {
    expect(classifyCatalogSchema(baseCatalog())).toEqual({
      kind: "flat-tree",
      supportsSlots: true,
      supportsActions: true,
      hasFunctions: false,
    });
  });

  it("classifies a non-flat spec as custom", () => {
    const customSchema = defineSchema((s) => ({
      spec: s.object({ component: s.string() }),
      catalog: s.object({ components: s.map({ props: s.zod() }) }),
    }));
    const catalog = defineCatalog(customSchema, {
      components: { Text: { props: z.object({ content: z.string() }) } },
    });
    expect(classifyCatalogSchema(catalog)).toEqual({ kind: "custom" });
  });
});

describe("buildSpecZodSchema", () => {
  it("emits clean named definitions with no generated schema keys", () => {
    const result = built(baseCatalog(), { namedDefs: true });
    const json = z.toJSONSchema(result.schema, {
      target: "draft-7",
      io: "input",
    });
    expect(JSON.stringify(json)).not.toMatch(/__schema\d+/);
    expect(Object.keys(definitions(result.schema))).toEqual(
      expect.arrayContaining([
        "JsonValue",
        "VisibilityCondition",
        "PropExpression",
        "RepeatConfig",
        "ActionConfirm",
        "ActionOnSuccess",
        "ActionOnError",
        "ActionBinding",
        "ActionBindingList",
        "ActionBindings",
      ]),
    );
    expect(result.actionNames).toEqual(["submit"]);
  });

  it("accepts $value conditions and $state comparison operands", () => {
    const result = built(baseCatalog(), { namedDefs: true });
    expect(
      result.schema.safeParse(
        specWith({
          visible: {
            $value: { $state: "/selected" },
            gt: { $state: "/minimum" },
            not: true,
          },
        }),
      ).success,
    ).toBe(true);
  });

  it("rejects invalid visibility shapes", () => {
    const result = built(baseCatalog(), { namedDefs: true });
    expect(
      result.schema.safeParse(
        specWith({ visible: { $state: "/a", $item: "b" } }),
      ).success,
    ).toBe(false);
    expect(
      result.schema.safeParse(specWith({ visible: { $unknown: true } }))
        .success,
    ).toBe(false);
  });

  it("accepts array onSuccess and onError steps", () => {
    const result = built(baseCatalog(), { namedDefs: true });
    const catalog = baseCatalog();
    const button = catalog.data.components.Button!;
    const spec = {
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Go" },
          on: {
            press: {
              action: "submit",
              onSuccess: [
                { set: { "/saved": true } },
                { navigate: "/next" },
                { action: "submit" },
              ],
              onError: [
                { set: { "/error": "$error.message" } },
                { action: "submit" },
              ],
            },
          },
        },
      },
    };
    expect(button.events).toEqual(["press"]);
    expect(result.schema.safeParse(spec).success).toBe(true);
  });

  it("rejects undeclared events on a component that declares events", () => {
    const result = built(baseCatalog(), { namedDefs: true });
    expect(
      result.schema.safeParse(
        specWith({
          type: "Button",
          props: { label: "Go" },
          on: { click: { action: "submit" } },
        }),
      ).success,
    ).toBe(false);
  });

  it("allows any event key when a component omits events", () => {
    const catalog = defineCatalog(flatSchema, {
      components: {
        Open: {
          props: z.object({ label: z.string() }),
          slots: [],
          description: "Open events",
        },
      },
      actions: { submit: { description: "Submit" } },
    });
    const result = built(catalog, { namedDefs: true });
    expect(
      result.schema.safeParse({
        root: "open",
        elements: {
          open: {
            type: "Open",
            props: { label: "Go" },
            on: { anything: { action: "submit" } },
          },
        },
      }).success,
    ).toBe(true);
  });

  it("rejects on when a component explicitly declares no events", () => {
    const catalog = defineCatalog(flatSchema, {
      components: {
        Locked: {
          props: z.object({ label: z.string() }),
          slots: [],
          events: [],
          description: "No events",
        },
      },
      actions: { submit: { description: "Submit" } },
    });
    const result = built(catalog, { namedDefs: true });
    expect(
      result.schema.safeParse({
        root: "locked",
        elements: {
          locked: {
            type: "Locked",
            props: { label: "Go" },
            on: { press: { action: "submit" } },
          },
        },
      }).success,
    ).toBe(false);
  });

  it("avoids ids already registered by component props and action params", () => {
    const catalog = defineCatalog(flatSchema, {
      components: {
        Tagged: {
          props: z
            .object({
              value: z.string().meta({ id: "PropExpression" }),
            })
            .meta({ id: "JsonValue" }),
          slots: [],
          description: "Tagged",
        },
      },
      actions: {
        tagged: {
          description: "Tagged action",
          params: z.object({ value: z.string() }).meta({ id: "ActionBinding" }),
        },
      },
    });
    const result = built(catalog, { namedDefs: true });
    const defs = Object.keys(definitions(result.schema));
    expect(defs).toEqual(
      expect.arrayContaining([
        "JsonValue_jr",
        "PropExpression_jr",
        "ActionBinding_jr",
      ]),
    );
    expect(JSON.stringify(result.schema)).not.toMatch(/__schema\d+/);
  });

  it("builds an open binding when no action names are declared", () => {
    const schema = defineSchema((s) => ({
      spec: s.object({
        root: s.string(),
        elements: s.record(
          s.object({
            type: s.ref("catalog.components"),
            props: s.propsOf("catalog.components"),
            on: { ...s.eventsOf("catalog.components"), ...s.optional() },
          }),
        ),
      }),
      catalog: s.object({
        components: s.map({
          props: s.zod(),
          events: s.array(s.string()),
          description: s.string(),
        }),
      }),
    }));
    const catalog = defineCatalog(schema, {
      components: {
        Button: {
          props: z.object({ label: z.string() }),
          events: ["press"],
          description: "Button",
        },
      },
    });
    const result = built(catalog, { namedDefs: true });
    expect(result.actionNames).toEqual([]);
    expect(
      result.schema.safeParse({
        root: "button",
        elements: {
          button: {
            type: "Button",
            props: { label: "Go" },
            on: { press: { action: "anything" } },
          },
        },
      }).success,
    ).toBe(true);
    const json = z.toJSONSchema(result.schema, {
      target: "draft-7",
      io: "input",
    });
    expect(JSON.stringify(json)).not.toMatch(/__schema\d+/);
  });

  it("rejects on and watch when the catalog has no actions", () => {
    const staticSchema = defineSchema((s) => ({
      spec: s.object({
        root: s.string(),
        elements: s.record(
          s.object({
            type: s.ref("catalog.components"),
            props: s.propsOf("catalog.components"),
            children: s.array(s.string()),
          }),
        ),
      }),
      catalog: s.object({
        components: s.map({ props: s.zod(), description: s.string() }),
      }),
    }));
    const catalog = defineCatalog(staticSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "Static text",
        },
      },
    });
    const result = built(catalog, { namedDefs: true });
    expect(result.structure.supportsActions).toBe(false);
    expect(
      result.schema.safeParse(specWith({ on: { press: { action: "submit" } } }))
        .success,
    ).toBe(false);
    expect(
      result.schema.safeParse(
        specWith({ watch: { "/value": { action: "submit" } } }),
      ).success,
    ).toBe(false);
  });

  it("accepts declared named slots and rejects default or unknown slots", () => {
    const catalog = defineCatalog(flatSchema, {
      components: {
        Card: {
          props: z.object({ title: z.string() }),
          slots: ["default", "header", "footer"],
          description: "A card",
        },
      },
      actions: { submit: { description: "Submit" } },
    });
    const result = built(catalog, { namedDefs: true });
    const card = (slots: Record<string, string[]>) => ({
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Hello" },
          slots,
        },
      },
    });
    expect(
      result.schema.safeParse(card({ header: ["title"], footer: ["actions"] }))
        .success,
    ).toBe(true);
    expect(result.schema.safeParse(card({ default: ["title"] })).success).toBe(
      false,
    );
    expect(result.schema.safeParse(card({ body: ["title"] })).success).toBe(
      false,
    );
  });

  it("guards custom prop refinements from prop expressions", () => {
    const catalog = defineCatalog(flatSchema, {
      components: {
        Status: {
          props: z.object({
            value: z.string().refine((value) => value === "ok", "must be ok"),
          }),
          slots: [],
          description: "Status",
        },
      },
      actions: { submit: { description: "Submit" } },
    });
    const result = built(catalog, { namedDefs: true });
    const withValue = (value: unknown) => ({
      root: "status",
      elements: {
        status: {
          type: "Status",
          props: { value },
        },
      },
    });
    expect(result.schema.safeParse(withValue("nope")).success).toBe(false);
    expect(
      result.schema.safeParse(withValue({ $state: "/status" })).success,
    ).toBe(true);
    const json = z.toJSONSchema(result.schema, {
      target: "draft-7",
      io: "input",
    });
    expect(JSON.stringify(json)).not.toMatch(/__schema\d+/);
  });

  it("is representable without named definitions", () => {
    const result = built(baseCatalog());
    expect(() =>
      z.toJSONSchema(result.schema, { target: "draft-7", io: "input" }),
    ).not.toThrow();
  });

  it("preserves object-level refinements while allowing expressions", () => {
    const catalog = defineCatalog(flatSchema, {
      components: {
        Positive: {
          props: z
            .object({ value: z.number() })
            .refine((props) => props.value > 0, "must be positive"),
          slots: [],
          description: "Positive number",
        },
      },
      actions: { submit: { description: "Submit" } },
    });
    const result = built(catalog, { namedDefs: true });
    const withProps = (props: unknown) => ({
      root: "positive",
      elements: {
        positive: { type: "Positive", props },
      },
    });
    expect(result.schema.safeParse(withProps({ value: -1 })).success).toBe(
      false,
    );
    expect(
      result.schema.safeParse(withProps({ value: { $state: "/value" } }))
        .success,
    ).toBe(true);
    const json = z.toJSONSchema(result.schema, {
      target: "draft-7",
      io: "input",
    });
    expect(JSON.stringify(json)).not.toMatch(/__schema\d+/);
  });

  it("reports catalog functions", () => {
    const catalog = defineCatalog(flatSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          slots: [],
          description: "Text",
        },
      },
      actions: {},
      functions: { upper: () => "X" },
    });
    expect(classifyCatalogSchema(catalog)).toMatchObject({
      kind: "flat-tree",
      hasFunctions: true,
    });
  });

  it("supports discriminated union prop schemas", () => {
    const catalog = defineCatalog(flatSchema, {
      components: {
        Value: {
          props: z.object({
            option: z.discriminatedUnion("kind", [
              z.object({ kind: z.literal("text"), value: z.string() }),
              z.object({ kind: z.literal("number"), value: z.number() }),
            ]),
          }),
          slots: [],
          description: "Discriminated props",
        },
      },
      actions: {},
    });
    const result = built(catalog, { namedDefs: true });
    const withOption = (option: unknown) => ({
      root: "value",
      elements: {
        value: { type: "Value", props: { option } },
      },
    });
    expect(
      result.schema.safeParse(withOption({ kind: "text", value: "hello" }))
        .success,
    ).toBe(true);
    expect(
      result.schema.safeParse(
        withOption({ kind: "text", value: { $state: "/hello" } }),
      ).success,
    ).toBe(true);
    expect(
      result.schema.safeParse(withOption({ kind: "text", value: 1 })).success,
    ).toBe(false);
  });

  it("attaches action descriptions to bindings", () => {
    const result = built(baseCatalog(), { namedDefs: true });
    const json = z.toJSONSchema(result.schema, {
      target: "draft-7",
      io: "input",
    });
    expect(JSON.stringify(json)).toContain("Submit the form");
  });

  it("describes action variants and enforces built-in params", () => {
    const schema = defineSchema(
      (s) => ({
        spec: s.object({
          root: s.string(),
          elements: s.record(
            s.object({
              type: s.ref("catalog.components"),
              props: s.propsOf("catalog.components"),
              children: s.array(s.string()),
              on: { ...s.eventsOf("catalog.components"), ...s.optional() },
            }),
          ),
        }),
        catalog: s.object({
          components: s.map({
            props: s.zod(),
            events: s.array(s.string()),
            description: s.string(),
          }),
          actions: s.map({ params: s.zod(), description: s.string() }),
        }),
      }),
      {
        builtInActions: [
          { name: "setState", description: "Update state" },
          { name: "validateForm", description: "Validate form" },
        ],
      },
    );
    const catalog = defineCatalog(schema, {
      components: {
        Button: {
          props: z.object({ label: z.string() }),
          events: ["press"],
          description: "Button",
        },
      },
      actions: {
        submit: { description: "Submit the form" },
        cancel: { description: "Cancel the form" },
      },
    });
    const result = built(catalog, { namedDefs: true });
    const json = JSON.stringify(
      z.toJSONSchema(result.schema, { target: "draft-7", io: "input" }),
    );
    expect(json).toContain("Update state");
    expect(json).toContain("Validate form");
    expect(json).toContain("Submit the form");
    expect(json).toContain("Cancel the form");
    expect(json).not.toMatch(/__schema\d+/);

    const withAction = (action: string, params?: Record<string, unknown>) => ({
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Go" },
          on: { press: params ? { action, params } : { action } },
        },
      },
    });
    expect(
      result.schema.safeParse(
        withAction("setState", { statePath: "/x", value: 1 }),
      ).success,
    ).toBe(true);
    expect(result.schema.safeParse(withAction("setState")).success).toBe(false);
    expect(result.schema.safeParse(withAction("validateForm")).success).toBe(
      true,
    );
    expect(
      result.schema.safeParse(
        withAction("validateForm", { statePath: "/form" }),
      ).success,
    ).toBe(true);
  });

  it("deduplicates a catalog action that overrides a built-in name", () => {
    const schema = defineSchema(
      (s) => ({
        spec: s.object({
          root: s.string(),
          elements: s.record(
            s.object({
              type: s.ref("catalog.components"),
              props: s.propsOf("catalog.components"),
              children: s.array(s.string()),
              on: { ...s.eventsOf("catalog.components"), ...s.optional() },
            }),
          ),
        }),
        catalog: s.object({
          components: s.map({
            props: s.zod(),
            events: s.array(s.string()),
            description: s.string(),
          }),
          actions: s.map({ params: s.zod(), description: s.string() }),
        }),
      }),
      {
        builtInActions: [
          { name: "setState", description: "Built-in setState" },
        ],
      },
    );
    const catalog = defineCatalog(schema, {
      components: {
        Button: {
          props: z.object({ label: z.string() }),
          events: ["press"],
          description: "Button",
        },
      },
      actions: {
        setState: {
          description: "Custom setState",
          params: z.object({ count: z.number() }),
        },
      },
    });
    const result = built(catalog, { namedDefs: true });
    expect(result.actionNames).toEqual(["setState"]);
    const withParams = (params: Record<string, unknown>) => ({
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Go" },
          on: { press: { action: "setState", params } },
        },
      },
    });
    expect(result.schema.safeParse(withParams({ count: 1 })).success).toBe(
      true,
    );
    expect(
      result.schema.safeParse(withParams({ statePath: "/x", value: 1 }))
        .success,
    ).toBe(false);
  });
});
