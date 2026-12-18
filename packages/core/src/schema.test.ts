import { describe, it, expect, vi, expectTypeOf } from "vitest";
import { z } from "zod";
import { defineSchema, defineCatalog } from "./schema";
import type { CatalogReferenceKeys, InferSpec, PromptSection } from "./schema";
import { defineDirective } from "./directives";
import type { Spec } from "./types";

// =============================================================================
// Shared test schema (mirrors the React schema shape)
// =============================================================================

const testSchema = defineSchema((s) => ({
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
      description: s.string(),
    }),
  }),
}));

// =============================================================================
// defineSchema
// =============================================================================

describe("defineSchema", () => {
  it("creates a schema with spec and catalog definition", () => {
    const schema = defineSchema((s) => ({
      spec: s.object({ root: s.string() }),
      catalog: s.object({ components: s.map({ props: s.zod() }) }),
    }));
    expect(schema.definition).toBeDefined();
    expect(schema.definition.spec.kind).toBe("object");
    expect(schema.definition.catalog.kind).toBe("object");
  });

  it("accepts promptTemplate option", () => {
    const template = () => "custom prompt";
    const schema = defineSchema(
      (s) => ({
        spec: s.object({ root: s.string() }),
        catalog: s.object({ components: s.map({ props: s.zod() }) }),
      }),
      { promptTemplate: template },
    );
    expect(schema.promptTemplate).toBe(template);
  });

  it("accepts defaultRules option", () => {
    const schema = defineSchema(
      (s) => ({
        spec: s.object({ root: s.string() }),
        catalog: s.object({ components: s.map({ props: s.zod() }) }),
      }),
      { defaultRules: ["Rule A", "Rule B"] },
    );
    expect(schema.defaultRules).toEqual(["Rule A", "Rule B"]);
  });

  it("exposes createCatalog method", () => {
    const schema = defineSchema((s) => ({
      spec: s.object({ root: s.string() }),
      catalog: s.object({ components: s.map({ props: s.zod() }) }),
    }));
    expect(typeof schema.createCatalog).toBe("function");
  });
});

// =============================================================================
// defineCatalog / createCatalog
// =============================================================================

describe("defineCatalog", () => {
  it("creates catalog with componentNames and actionNames", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "Display text",
          slots: [],
        },
        Button: {
          props: z.object({ label: z.string() }),
          description: "A clickable button",
          slots: [],
        },
      },
      actions: {
        navigate: { description: "Navigate to URL" },
        submit: { description: "Submit form" },
      },
    });

    expect(catalog.componentNames).toEqual(["Text", "Button"]);
    expect(catalog.actionNames).toEqual(["navigate", "submit"]);
  });

  it("handles empty components and actions", () => {
    const catalog = defineCatalog(testSchema, {
      components: {},
      actions: {},
    });
    expect(catalog.componentNames).toEqual([]);
    expect(catalog.actionNames).toEqual([]);
  });

  it("is equivalent to schema.createCatalog", () => {
    const catalogData = {
      components: {
        Card: {
          props: z.object({ title: z.string() }),
          description: "A card",
          slots: ["default"],
        },
      },
      actions: {},
    };

    const a = defineCatalog(testSchema, catalogData);
    const b = testSchema.createCatalog(catalogData);

    expect(a.componentNames).toEqual(b.componentNames);
    expect(a.actionNames).toEqual(b.actionNames);
    expect(a.data).toBe(b.data);
  });

  it("exposes the schema on the catalog", () => {
    const catalog = defineCatalog(testSchema, {
      components: {},
      actions: {},
    });
    expect(catalog.schema).toBe(testSchema);
  });

  it("exposes catalog data", () => {
    const data = {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    };
    const catalog = defineCatalog(testSchema, data);
    expect(catalog.data).toBe(data);
  });
});

// =============================================================================
// catalog.prompt()
// =============================================================================

describe("catalog.prompt", () => {
  it("includes AVAILABLE COMPONENTS section", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Card: {
          props: z.object({
            title: z.string(),
            names: z.array(z.string()),
            users: z.array(z.object({ name: z.string(), age: z.number() })),
          }),
          description: "A card container",
          slots: ["default", "header"],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain("AVAILABLE COMPONENTS");
    expect(prompt).toContain("Card");
    expect(prompt).toContain("A card container");
    expect(prompt).toContain("title: string");
    expect(prompt).toContain("names: Array<string>");
    expect(prompt).toContain("users: Array<{ name: string, age: number }>");
    expect(prompt).toContain("[accepts children; slots: header]");
    expect(prompt).not.toContain("slots: default");
  });

  it("formats z.literal() as quoted value", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Config: {
          props: z.object({
            version: z.literal("3.0"),
            count: z.literal(42),
          }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain('version: "3.0"');
    expect(prompt).toContain("count: 42");
  });

  it("formats z.default() by unwrapping to inner type", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Form: {
          props: z.object({
            enabled: z.boolean().default(false),
            count: z.number().default(0),
            tags: z.array(z.string()).default([]),
          }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain("enabled: boolean");
    expect(prompt).toContain("count: number");
    expect(prompt).toContain("tags: Array<string>");
  });

  it("formats z.record() as Record<K, V>", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Store: {
          props: z.object({
            simple: z.record(z.string(), z.number()),
            nested: z.record(
              z.string(),
              z.object({ id: z.string(), score: z.number() }),
            ),
          }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain("simple: Record<string, number>");
    expect(prompt).toContain(
      "nested: Record<string, { id: string, score: number }>",
    );
  });

  it("includes AVAILABLE ACTIONS when present", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {
        navigate: { description: "Navigate to URL" },
      },
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain("AVAILABLE ACTIONS");
    expect(prompt).toContain("navigate");
    expect(prompt).toContain("Navigate to URL");
  });

  it("omits AVAILABLE ACTIONS when there are none", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).not.toContain("AVAILABLE ACTIONS");
  });

  it("uses custom system message when provided", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({}),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt({ system: "You are a dashboard builder." });
    expect(prompt).toContain("You are a dashboard builder.");
    expect(prompt).not.toContain("You are a UI generator that outputs JSON.");
  });

  it("appends customRules to prompt", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({}),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt({
      customRules: ["Always use Card as root", "Keep UIs simple"],
    });
    expect(prompt).toContain("Always use Card as root");
    expect(prompt).toContain("Keep UIs simple");
  });

  it("generates inline mode prompt when mode is inline", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({}),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt({ mode: "inline" });
    expect(prompt).toContain("```spec");
    expect(prompt).toContain("conversationally");
    expect(prompt).toContain("text + JSONL");
  });

  it("generates standalone mode prompt by default", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({}),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain("Output ONLY JSONL patches");
    expect(prompt).not.toContain("conversationally");
  });

  it("accepts deprecated 'chat' as alias for 'inline'", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({}),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const inlinePrompt = catalog.prompt({ mode: "inline" });
    const chatPrompt = catalog.prompt({ mode: "chat" });
    expect(chatPrompt).toEqual(inlinePrompt);
  });

  it("accepts deprecated 'generate' as alias for 'standalone'", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({}),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const standalonePrompt = catalog.prompt({ mode: "standalone" });
    const generatePrompt = catalog.prompt({ mode: "generate" });
    expect(generatePrompt).toEqual(standalonePrompt);
  });

  it("uses actual catalog component names in examples", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        MyBox: {
          props: z.object({ padding: z.number() }),
          description: "A box",
          slots: ["default"],
        },
        MyLabel: {
          props: z.object({ text: z.string() }),
          description: "A label",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain('"type":"MyBox"');
    expect(prompt).toContain('"type":"MyLabel"');
  });

  it("does not include hardcoded component names not in catalog", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Probe: {
          props: z.object({ label: z.string() }),
          description: "A probe",
          slots: [],
        },
      },
      actions: {
        ping: { description: "Ping the backend" },
      },
    });
    const hardcoded = [
      '"type":"Card"',
      "Select",
      "loadCities",
      "realistic sample data",
      "Never leave arrays empty",
    ];
    for (const mode of ["standalone", "inline"] as const) {
      const prompt = catalog.prompt({ mode });
      for (const text of hardcoded) {
        expect(prompt).not.toContain(text);
      }
      expect(prompt).toContain("Probe");
      expect(prompt).toContain("ping");
    }
  });

  it("does not fabricate a component when the catalog declares none", () => {
    const catalog = defineCatalog(testSchema, {
      components: {},
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).not.toContain('"Component"');
    expect(prompt).not.toContain('"type":"Card"');
  });

  it("generates example props from Zod schemas", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Widget: {
          props: z.object({
            title: z.string(),
            count: z.number(),
            active: z.boolean(),
            variant: z.enum(["primary", "secondary"]),
          }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain('"title":"example"');
    expect(prompt).toContain('"count":0');
    expect(prompt).toContain('"active":true');
    expect(prompt).toContain('"variant":"primary"');
  });

  it("generates literal example props on Zod 4", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Badge: {
          props: z.object({
            variant: z.literal("primary"),
            level: z.literal(42),
            empty: z.literal(null),
            hidden: z.literal(false),
          }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain('"variant":"primary"');
    expect(prompt).toContain('"level":42');
    expect(prompt).toContain('"empty":null');
    expect(prompt).toContain('"hidden":false');
  });

  it("uses explicit example over Zod-generated values", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Heading: {
          props: z.object({
            text: z.string(),
            level: z.enum(["h1", "h2", "h3"]),
          }),
          description: "A heading",
          slots: [],
          example: { text: "Welcome", level: "h1" },
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain('"text":"Welcome"');
    expect(prompt).toContain('"level":"h1"');
  });

  it("uses custom promptTemplate when schema has one", () => {
    const customSchema = defineSchema(
      (s) => ({
        spec: s.object({ root: s.string() }),
        catalog: s.object({
          components: s.map({ props: s.zod(), description: s.string() }),
        }),
      }),
      {
        promptTemplate: (ctx) =>
          `Custom prompt with ${ctx.componentNames.length} components: ${ctx.componentNames.join(", ")}`,
      },
    );
    const catalog = customSchema.createCatalog({
      components: {
        Alpha: { props: z.object({}), description: "A" },
        Beta: { props: z.object({}), description: "B" },
      },
    });
    const prompt = catalog.prompt();
    expect(prompt).toBe("Custom prompt with 2 components: Alpha, Beta");
  });

  it("includes defaultRules from schema in the RULES section", () => {
    const schemaWithRules = defineSchema(
      (s) => ({
        spec: s.object({
          root: s.string(),
          elements: s.record(
            s.object({
              type: s.ref("catalog.components"),
              props: s.any(),
              children: s.array(s.string()),
            }),
          ),
        }),
        catalog: s.object({
          components: s.map({ props: s.zod(), description: s.string() }),
        }),
      }),
      { defaultRules: ["Schema default rule one", "Schema default rule two"] },
    );
    const catalog = schemaWithRules.createCatalog({
      components: {
        Text: { props: z.object({}), description: "" },
      },
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain("Schema default rule one");
    expect(prompt).toContain("Schema default rule two");
  });

  it("contains sections for state, repeat, actions, visibility, and dynamic props", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const prompt = catalog.prompt();
    expect(prompt).toContain("INITIAL STATE:");
    expect(prompt).toContain("DYNAMIC LISTS (repeat field):");
    expect(prompt).toContain("EVENTS (the `on` field):");
    expect(prompt).toContain("VISIBILITY CONDITIONS:");
    expect(prompt).toContain("DYNAMIC PROPS:");
    expect(prompt).toContain("RULES:");
  });

  it("documents $value conditions and directive comparison operands", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const scale = defineDirective({
      name: "$scale",
      schema: z.object({ $scale: z.number(), arg: z.number().optional() }),
      resolve: (value) => value,
    });

    const prompt = catalog.prompt({ directives: [scale] });

    expect(prompt).toContain('"$value": <expression>');
    expect(prompt).toContain("Comparison operands");
    expect(prompt).toContain('{ "$scale": ... }');
  });

  const filterCatalog = () =>
    defineCatalog(testSchema, {
      components: {
        Alpha: {
          props: z.object({ title: z.string() }),
          description: "",
          slots: [],
        },
        Beta: {
          props: z.object({ label: z.string() }),
          description: "",
          slots: [],
        },
        Gamma: {
          props: z.object({ value: z.number() }),
          description: "",
          slots: [],
        },
      },
      actions: { submit: { description: "Submit form" } },
    });

  it("keeps catalog order and drops unlisted components", () => {
    const prompt = filterCatalog().prompt({
      components: { include: ["Gamma", "Alpha"] },
    });

    expect(prompt).toContain("AVAILABLE COMPONENTS (2):");
    expect(prompt).toContain("- Alpha:");
    expect(prompt).toContain("- Gamma:");
    expect(prompt).not.toContain("- Beta:");
    expect(prompt.indexOf("- Alpha:")).toBeLessThan(prompt.indexOf("- Gamma:"));
  });

  it("prefers component include over exclude", () => {
    const prompt = filterCatalog().prompt({
      components: { include: ["Alpha"], exclude: ["Alpha", "Beta"] },
    });

    expect(prompt).toContain("- Alpha:");
    expect(prompt).not.toContain("- Beta:");
    expect(prompt).not.toContain("- Gamma:");
  });

  it("warns about unknown component names in the filter", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const prompt = filterCatalog().prompt({
      components: { include: ["Alpha", "Missing"] },
    });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Missing"));
    expect(prompt).toContain("- Alpha:");
    warn.mockRestore();
  });

  it("does not invent a component when the include list is empty", () => {
    const prompt = filterCatalog().prompt({ components: { include: [] } });

    expect(prompt).not.toContain("Example output (each line");
    expect(prompt).not.toContain("/elements/main");
    expect(prompt).toContain("AVAILABLE COMPONENTS (0):");
  });

  it("follows the component filter for the validation section", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Field: {
          props: z.object({
            checks: z.array(z.object({ type: z.string() })).optional(),
          }),
          description: "",
          slots: [],
        },
        Label: {
          props: z.object({ text: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });

    expect(catalog.prompt()).toContain("VALIDATION:");
    expect(catalog.prompt({ components: { include: ["Field"] } })).toContain(
      "VALIDATION:",
    );
    expect(
      catalog.prompt({ components: { include: ["Label"] } }),
    ).not.toContain("VALIDATION:");
  });

  it("passes filtered components to a custom prompt template", () => {
    const customSchema = defineSchema(
      (s) => ({
        spec: s.object({ root: s.string() }),
        catalog: s.object({
          components: s.map({ props: s.zod(), description: s.string() }),
        }),
      }),
      {
        promptTemplate: (ctx) =>
          `${ctx.componentNames.join(",")}|${Object.keys(
            (ctx.catalog as { components: Record<string, unknown> }).components,
          ).join(",")}`,
      },
    );
    const catalog = customSchema.createCatalog({
      components: {
        Alpha: { props: z.object({}), description: "A" },
        Beta: { props: z.object({}), description: "B" },
      },
    });

    expect(catalog.prompt()).toBe("Alpha,Beta|Alpha,Beta");
    expect(catalog.prompt({ components: { exclude: ["Beta"] } })).toBe(
      "Alpha|Alpha",
    );
  });

  it("omits excluded prompt sections", () => {
    const catalog = filterCatalog();
    const full = catalog.prompt();
    const trimmed = catalog.prompt({
      sections: { exclude: ["examples", "state"] },
    });

    expect(trimmed.length).toBeLessThan(full.length);
    expect(trimmed).not.toContain("Example output (each line");
    expect(trimmed).not.toContain("INITIAL STATE:");
    expect(trimmed).not.toContain("VISIBILITY CONDITIONS:");
    expect(trimmed).not.toContain("STATE WATCHERS:");
    expect(trimmed).toContain("AVAILABLE COMPONENTS (3):");
    expect(trimmed).toContain("RULES:");
  });

  it("keeps only included prompt sections in canonical order", () => {
    const prompt = filterCatalog().prompt({
      sections: { include: ["rules", "components"] },
    });

    expect(prompt).not.toContain("OUTPUT FORMAT");
    expect(prompt).not.toContain("INITIAL STATE:");
    expect(prompt).toContain("AVAILABLE COMPONENTS (3):");
    expect(prompt).toContain("RULES:");
    expect(prompt.indexOf("AVAILABLE COMPONENTS")).toBeLessThan(
      prompt.indexOf("RULES:"),
    );
  });

  it("prefers section include over exclude", () => {
    const prompt = filterCatalog().prompt({
      sections: { include: ["rules"], exclude: ["rules"] },
    });

    expect(prompt).toContain("RULES:");
    expect(prompt).not.toContain("AVAILABLE COMPONENTS");
    expect(prompt).not.toContain("OUTPUT FORMAT");
  });

  it("warns about unknown section names in the filter", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const prompt = filterCatalog().prompt({
      sections: { include: ["format", "bogus" as PromptSection] },
    });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("bogus"));
    expect(prompt).toContain("OUTPUT FORMAT");
    expect(prompt).not.toContain("RULES:");
    warn.mockRestore();
  });
});

// =============================================================================
// catalog.validate()
// =============================================================================

describe("catalog.validate", () => {
  const catalog = defineCatalog(testSchema, {
    components: {
      Text: {
        props: z.object({ content: z.string() }),
        description: "",
        slots: [],
      },
      Card: {
        props: z.object({ title: z.string() }),
        description: "",
        slots: ["default"],
      },
    },
    actions: {},
  });

  it("returns data assignable to Spec", () => {
    const result = catalog.validate({
      root: "card-1",
      elements: {
        "card-1": { type: "Card", props: { title: "Hello" }, children: [] },
      },
    });
    expect(result.success).toBe(true);
    if (result.success && result.data) {
      // s.any() fields such as `visible` must not infer as unknown.
      const spec: Spec = result.data;
      expect(spec.root).toBe("card-1");
    }
  });

  it("validates a valid spec", () => {
    const spec = {
      root: "card-1",
      elements: {
        "card-1": {
          type: "Card",
          props: { title: "Hello" },
          children: ["text-1"],
        },
        "text-1": {
          type: "Text",
          props: { content: "World" },
          children: [],
        },
      },
    };
    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });

  it("accepts elements without visible regardless of zod version (z.any() keys became nonoptional in zod 4.4)", () => {
    const result = catalog.validate({
      root: "text-1",
      elements: {
        "text-1": { type: "Text", props: { content: "Hello" }, children: [] },
      },
    });
    expect(result.success).toBe(true);
  });

  it("still requires children on every element", () => {
    const result = catalog.validate({
      root: "text-1",
      elements: {
        "text-1": { type: "Text", props: { content: "Hello" } },
      },
    });
    expect(result.success).toBe(false);
  });

  it("rejects spec with wrong root type", () => {
    const result = catalog.validate({ root: 123, elements: {} });
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });

  it("rejects spec with missing root", () => {
    const result = catalog.validate({ elements: {} });
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });

  it("rejects spec with invalid component type", () => {
    const result = catalog.validate({
      root: "x",
      elements: {
        x: { type: "NonExistent", props: {}, children: [] },
      },
    });
    expect(result.success).toBe(false);
  });

  it("returns data on success", () => {
    const spec = {
      root: "t",
      elements: {
        t: { type: "Text", props: { content: "hi" }, children: [] },
      },
    };
    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toBeDefined();
    expect(result.data!.root).toBe("t");
  });

  it("checks props against the selected component when there are several", () => {
    const result = catalog.validate({
      root: "t",
      elements: {
        t: { type: "Text", props: { content: 42 }, children: [] },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues).toHaveLength(1);
    expect(result.error!.issues[0]!.code).toBe("invalid_type");
    expect(result.error!.issues[0]!.path).toEqual([
      "elements",
      "t",
      "props",
      "content",
    ]);
  });

  it("rejects props that belong to a different component", () => {
    const result = catalog.validate({
      root: "card-1",
      elements: {
        "card-1": { type: "Card", props: { content: "Hi" }, children: [] },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]!.path).toEqual([
      "elements",
      "card-1",
      "props",
      "title",
    ]);
  });

  it("validates each element against its own component", () => {
    const result = catalog.validate({
      root: "card-1",
      elements: {
        "card-1": {
          type: "Card",
          props: { title: "Hello" },
          children: ["text-1"],
        },
        "text-1": { type: "Text", props: { content: 1 }, children: [] },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path)).toEqual([
      ["elements", "text-1", "props", "content"],
    ]);
  });

  it("reports nested prop issues at their full path", () => {
    const nested = defineCatalog(testSchema, {
      components: {
        Field: {
          props: z.object({
            label: z.string(),
            meta: z.object({ count: z.number() }),
          }),
          description: "",
          slots: [],
        },
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const result = nested.validate({
      root: "f",
      elements: {
        f: {
          type: "Field",
          props: { label: "a", meta: { count: "x" } },
          children: [],
        },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path)).toEqual([
      ["elements", "f", "props", "meta", "count"],
    ]);
  });

  it("validates discriminated union props against the selected component", () => {
    const badges = defineCatalog(testSchema, {
      components: {
        Badge: {
          props: z.discriminatedUnion("tone", [
            z.object({ tone: z.literal("info"), text: z.string() }),
            z.object({ tone: z.literal("count"), count: z.number() }),
          ]),
          description: "",
          slots: [],
        },
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const valid = {
      root: "b",
      elements: {
        b: {
          type: "Badge",
          props: { tone: "count", count: 3 },
          children: [],
        },
      },
    };
    expect(badges.validate(valid).success).toBe(true);
    const result = badges.validate({
      root: "b",
      elements: {
        b: {
          type: "Badge",
          props: { tone: "count", count: "3" },
          children: [],
        },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]!.path).toEqual([
      "elements",
      "b",
      "props",
      "count",
    ]);
  });

  it("accepts and rejects the same props with one component or several", () => {
    const Bar = {
      props: z.object({ done: z.number().int().min(0).max(10) }),
      description: "",
    };
    const Label = { props: z.object({ text: z.string() }), description: "" };
    const one = defineCatalog(testSchema, { components: { Bar }, actions: {} });
    const two = defineCatalog(testSchema, {
      components: { Bar, Label },
      actions: {},
    });
    const spec = (done: number) => ({
      root: "a",
      elements: { a: { type: "Bar", props: { done }, children: [] } },
    });
    expect(one.validate(spec(99)).success).toBe(false);
    expect(two.validate(spec(99)).success).toBe(false);
    expect(one.validate(spec(5)).success).toBe(true);
    expect(two.validate(spec(5)).success).toBe(true);
  });

  it("pairs props with a ref under any key and allows optional props", () => {
    const sceneSchema = defineSchema((s) => ({
      spec: s.object({
        clips: s.array(
          s.object({
            component: s.ref("catalog.components"),
            props: { ...s.propsOf("catalog.components"), ...s.optional() },
          }),
        ),
      }),
      catalog: s.object({
        components: s.map({ props: s.zod() }),
      }),
    }));
    const scenes = defineCatalog(sceneSchema, {
      components: {
        Title: { props: z.object({ text: z.string() }) },
        Image: { props: z.object({ src: z.string() }) },
      },
    });
    const title = { component: "Title", props: { text: "Hi" } };
    const bare = { component: "Image" };
    const wrong = { component: "Image", props: { text: "Hi" } };
    expect(scenes.validate({ clips: [title] }).success).toBe(true);
    expect(scenes.validate({ clips: [bare] }).success).toBe(true);
    const result = scenes.validate({ clips: [wrong] });
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]!.path).toEqual(["clips", 0, "props", "src"]);
  });

  it("leaves props open when no sibling ref selects the component", () => {
    const looseSchema = defineSchema((s) => ({
      spec: s.object({
        name: s.string(),
        props: s.propsOf("catalog.components"),
      }),
      catalog: s.object({
        components: s.map({ props: s.zod() }),
      }),
    }));
    const loose = defineCatalog(looseSchema, {
      components: {
        Title: { props: z.object({ text: z.string() }) },
        Image: { props: z.object({ src: z.string() }) },
      },
    });
    expect(loose.validate({ name: "Image", props: { text: 1 } }).success).toBe(
      true,
    );
  });

  it("keeps the JSON Schema for props open with several components", () => {
    const openSchema = defineSchema((s) => ({
      spec: s.object({
        root: s.string(),
        elements: s.record(
          s.object({
            type: s.ref("catalog.components"),
            props: s.record(s.any()),
            children: s.array(s.string()),
            slots: { ...s.record(s.array(s.string())), ...s.optional() },
            on: { ...s.eventsOf("catalog.components"), ...s.optional() },
            visible: { ...s.any(), ...s.optional() },
          }),
        ),
      }),
      catalog: testSchema.definition.catalog,
    }));
    const data = {
      components: {
        Text: { props: z.object({ content: z.string() }), description: "" },
        Card: { props: z.object({ title: z.string() }), description: "" },
      },
      actions: {},
    };
    const paired = defineCatalog(testSchema, data);
    const open = defineCatalog(openSchema, data);
    expect(paired.jsonSchema()).toEqual(open.jsonSchema());
    expect(paired.jsonSchema({ strict: true })).toEqual(
      open.jsonSchema({ strict: true }),
    );
  });
});

// =============================================================================
// catalog.validate() with dynamic prop expressions
// =============================================================================

describe("catalog.validate dynamic prop expressions", () => {
  const catalog = defineCatalog(testSchema, {
    components: {
      Text: {
        props: z.object({ content: z.string() }),
        description: "",
        slots: [],
      },
      Card: {
        props: z.object({
          title: z.string(),
          meta: z.object({ label: z.string() }),
          tags: z.array(z.string()),
        }),
        description: "",
        slots: ["default"],
      },
    },
    actions: {},
  });

  const expressions: [string, Record<string, unknown>][] = [
    ["$state", { $state: "/title" }],
    ["$item", { $item: "label" }],
    ["$index", { $index: true }],
    ["$bindState", { $bindState: "/form/email" }],
    ["$bindItem", { $bindItem: "value" }],
    [
      "$cond",
      {
        $cond: { $state: "/dark", eq: true },
        $then: { $state: "/darkColor" },
        $else: "#ffffff",
      },
    ],
    ["$template", { $template: "Hello, ${/name}!" }],
    [
      "$computed",
      { $computed: "fullName", args: { first: { $state: "/first" } } },
    ],
  ];

  it("accepts built-in expressions where the schema expects a string", () => {
    for (const [name, expression] of expressions) {
      const result = catalog.validate({
        root: "t",
        elements: {
          t: { type: "Text", props: { content: expression }, children: [] },
        },
      });
      expect(result.success, `${name} expression`).toBe(true);
      expect(result.data?.elements.t?.props).toEqual({ content: expression });
    }
  });

  it("accepts a dynamic expression where the schema expects an array", () => {
    const props = {
      title: "List",
      meta: { label: "Items" },
      tags: { $state: "/tags" },
    };
    const result = catalog.validate({
      root: "c",
      elements: { c: { type: "Card", props, children: [] } },
    });
    expect(result.success).toBe(true);
    expect(result.data?.elements.c?.props).toEqual(props);
  });

  it("accepts dynamic expressions nested in object and array props", () => {
    const props = {
      title: { $template: "Items: ${/cart/count}" },
      meta: { label: { $state: "/label" } },
      tags: [{ $item: "tag" }, { $index: true }, "static"],
    };
    const result = catalog.validate({
      root: "c",
      elements: { c: { type: "Card", props, children: [] } },
    });
    expect(result.success).toBe(true);
    expect(result.data?.elements.c?.props).toEqual(props);
  });

  it("rejects unregistered $-prefixed keys and accepts registered custom directives", () => {
    const content = { $format: "date", value: { $state: "/createdAt" } };
    const spec = {
      root: "t",
      elements: { t: { type: "Text", props: { content }, children: [] } },
    };

    const withoutDirectives = catalog.validate(spec);
    expect(withoutDirectives.success).toBe(false);
    expect(withoutDirectives.error!.issues.map((issue) => issue.path)).toEqual([
      ["elements", "t", "props", "content"],
    ]);

    const formatDirective = defineDirective({
      name: "$format",
      schema: z.object({ $format: z.string(), value: z.unknown() }),
      resolve: (val) => String(val.value ?? ""),
    });
    const withDirectives = catalog.validate(spec, {
      directives: [formatDirective],
    });
    expect(withDirectives.success).toBe(true);
  });

  it("does not let an unregistered $-key bypass concrete constraints on nested objects", () => {
    const boundedCatalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
        Table: {
          props: z.object({
            columns: z.array(
              z.object({
                header: z.string(),
                width: z.number().int().min(1).max(200),
              }),
            ),
          }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });

    const result = boundedCatalog.validate({
      root: "tbl",
      elements: {
        tbl: {
          type: "Table",
          props: {
            columns: [{ header: "Name", width: 9999, $bogus: true }],
          },
          children: [],
        },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path)).toEqual([
      ["elements", "tbl", "props", "columns", 0, "width"],
    ]);
  });

  it("validates concrete sibling props inside unions alongside dynamic expressions", () => {
    const unionCatalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
        Action: {
          props: z.object({
            item: z.union([
              z.object({
                kind: z.literal("a"),
                label: z.string(),
                count: z.number(),
              }),
              z.object({
                kind: z.literal("b"),
                url: z.string(),
              }),
            ]),
          }),
          description: "",
          slots: [],
        },
        TypedAction: {
          props: z.object({
            item: z.discriminatedUnion("kind", [
              z.object({
                kind: z.literal("a"),
                label: z.string(),
                count: z.number(),
              }),
              z.object({
                kind: z.literal("b"),
                url: z.string(),
              }),
            ]),
          }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });

    // Valid concrete siblings + dynamic label passes
    const valid = unionCatalog.validate({
      root: "a",
      elements: {
        a: {
          type: "Action",
          props: {
            item: { kind: "a", label: { $state: "/label" }, count: 3 },
          },
          children: [],
        },
      },
    });
    expect(valid.success).toBe(true);

    // Invalid concrete sibling next to dynamic label fails
    const invalidSibling = unionCatalog.validate({
      root: "a",
      elements: {
        a: {
          type: "Action",
          props: {
            item: { kind: "a", label: { $state: "/label" }, count: "bad" },
          },
          children: [],
        },
      },
    });
    expect(invalidSibling.success).toBe(false);

    // Missing required concrete sibling next to dynamic label fails
    const missingSibling = unionCatalog.validate({
      root: "a",
      elements: {
        a: {
          type: "Action",
          props: {
            item: { kind: "a", label: { $state: "/label" } },
          },
          children: [],
        },
      },
    });
    expect(missingSibling.success).toBe(false);

    // Discriminated union still rejects invalid concrete sibling
    const invalidDisc = unionCatalog.validate({
      root: "a",
      elements: {
        a: {
          type: "TypedAction",
          props: {
            item: { kind: "a", label: { $state: "/label" }, count: "bad" },
          },
          children: [],
        },
      },
    });
    expect(invalidDisc.success).toBe(false);
    expect(invalidDisc.error!.issues.map((issue) => issue.path)).toEqual([
      ["elements", "a", "props", "item", "count"],
    ]);
  });

  it("rejects only the invalid concrete literal next to dynamic expressions", () => {
    const result = catalog.validate({
      root: "c",
      elements: {
        c: {
          type: "Card",
          props: {
            title: { $state: "/title" },
            meta: { label: { $template: "${/label}" } },
            tags: "not-an-array",
          },
          children: [],
        },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues).toHaveLength(1);
    expect(result.error!.issues[0]!.code).toBe("invalid_type");
    expect(result.error!.issues[0]!.path).toEqual([
      "elements",
      "c",
      "props",
      "tags",
    ]);
  });

  it("still rejects a concrete literal where an expression would be accepted", () => {
    const result = catalog.validate({
      root: "t",
      elements: { t: { type: "Text", props: { content: 42 }, children: [] } },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path)).toEqual([
      ["elements", "t", "props", "content"],
    ]);
  });

  it("still reports missing required props next to dynamic expressions", () => {
    const result = catalog.validate({
      root: "c",
      elements: {
        c: {
          type: "Card",
          props: { title: { $state: "/title" } },
          children: [],
        },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path)).toEqual([
      ["elements", "c", "props", "meta"],
      ["elements", "c", "props", "tags"],
    ]);
  });

  it("rejects malformed expressions and plain objects", () => {
    for (const content of [{ $state: 42 }, { literal: "object" }]) {
      const result = catalog.validate({
        root: "t",
        elements: { t: { type: "Text", props: { content }, children: [] } },
      });
      expect(result.success).toBe(false);
      expect(result.error!.issues.map((issue) => issue.path)).toEqual([
        ["elements", "t", "props", "content"],
      ]);
    }
  });

  it("rejects an expression as the whole props object", () => {
    const result = catalog.validate({
      root: "t",
      elements: {
        t: { type: "Text", props: { $state: "/props" }, children: [] },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path)).toEqual([
      ["elements", "t", "props", "content"],
    ]);
  });
});

// =============================================================================
// catalog.jsonSchema()
// =============================================================================

describe("catalog.jsonSchema", () => {
  it("returns a JSON Schema object", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const jsonSchema = catalog.jsonSchema();
    expect(jsonSchema).toBeDefined();
    expect(typeof jsonSchema).toBe("object");
  });

  it("returns a non-empty object for a catalog with components", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const jsonSchema = catalog.jsonSchema();
    expect(jsonSchema).toBeDefined();
    expect(jsonSchema).not.toBeNull();
    expect(typeof jsonSchema).toBe("object");
  });

  describe("strict mode (LLM structured output compatible)", () => {
    function hasNoPropertyNames(obj: unknown): boolean {
      if (typeof obj !== "object" || obj === null) return true;
      if ("propertyNames" in obj) return false;
      return Object.values(obj).every(hasNoPropertyNames);
    }

    function allObjectsHaveAdditionalPropertiesFalse(obj: unknown): boolean {
      if (typeof obj !== "object" || obj === null) return true;
      const record = obj as Record<string, unknown>;
      if (record.type === "object") {
        if (record.additionalProperties !== false) return false;
      }
      return Object.values(record).every(
        allObjectsHaveAdditionalPropertiesFalse,
      );
    }

    function allObjectPropertiesRequired(obj: unknown): boolean {
      if (typeof obj !== "object" || obj === null) return true;
      const record = obj as Record<string, unknown>;
      if (
        record.type === "object" &&
        record.properties &&
        typeof record.properties === "object"
      ) {
        const propKeys = Object.keys(record.properties);
        const required = (record.required as string[]) ?? [];
        if (!propKeys.every((k) => required.includes(k))) return false;
      }
      return Object.values(record).every(allObjectPropertiesRequired);
    }

    it("sets additionalProperties: false on all nested objects", () => {
      const catalog = defineCatalog(testSchema, {
        components: {
          Card: {
            props: z.object({
              title: z.string(),
              subtitle: z.string().optional(),
            }),
            description: "",
            slots: [],
          },
        },
        actions: {},
      });
      const schema = catalog.jsonSchema({ strict: true });
      expect(allObjectsHaveAdditionalPropertiesFalse(schema)).toBe(true);
    });

    it("does not emit propertyNames", () => {
      const catalog = defineCatalog(testSchema, {
        components: {
          Text: {
            props: z.object({ content: z.string() }),
            description: "",
            slots: [],
          },
        },
        actions: {},
      });
      const schema = catalog.jsonSchema({ strict: true });
      expect(hasNoPropertyNames(schema)).toBe(true);
    });

    it("lists all properties in required (optional uses nullable)", () => {
      const catalog = defineCatalog(testSchema, {
        components: {
          Card: {
            props: z.object({
              title: z.string(),
              subtitle: z.string().optional(),
            }),
            description: "",
            slots: [],
          },
        },
        actions: {},
      });
      const schema = catalog.jsonSchema({ strict: true });
      expect(allObjectPropertiesRequired(schema)).toBe(true);
    });

    it("converts record types without additionalProperties schema value", () => {
      const catalog = defineCatalog(testSchema, {
        components: {
          Text: {
            props: z.object({ content: z.string() }),
            description: "",
            slots: [],
          },
        },
        actions: {},
      });
      const schema = catalog.jsonSchema({
        strict: true,
      }) as Record<string, unknown>;

      // Walk the schema and ensure no additionalProperties is set to a non-false value
      function noAdditionalPropertiesSchema(obj: unknown): boolean {
        if (typeof obj !== "object" || obj === null) return true;
        const rec = obj as Record<string, unknown>;
        if (
          "additionalProperties" in rec &&
          rec.additionalProperties !== false
        ) {
          return false;
        }
        return Object.values(rec).every(noAdditionalPropertiesSchema);
      }
      expect(noAdditionalPropertiesSchema(schema)).toBe(true);
    });

    it("wraps optional properties with anyOf nullable", () => {
      // Use a schema where propsOf resolves to a single component's props
      // (no record wrapper around the props) so the optional anyOf handling
      // is directly visible in the JSON Schema output.
      const flatSchema = defineSchema((s) => ({
        spec: s.object({
          component: s.object({
            type: s.ref("catalog.components"),
            props: s.propsOf("catalog.components"),
          }),
        }),
        catalog: s.object({
          components: s.map({
            props: s.zod(),
            description: s.string(),
          }),
        }),
      }));

      const catalog = defineCatalog(flatSchema, {
        components: {
          Card: {
            props: z.object({
              heading: z.string(),
              caption: z.string().optional(),
            }),
            description: "",
          },
        },
      });

      const schema = catalog.jsonSchema({ strict: true }) as {
        properties: {
          component: {
            properties: { props: Record<string, unknown> };
          };
        };
      };

      const propsSchema = schema.properties.component.properties.props;

      // caption is optional – in strict mode it must be in `required`
      // and wrapped in anyOf with null
      const captionSchema = (
        propsSchema as {
          properties: { caption: Record<string, unknown> };
        }
      ).properties.caption;
      expect(captionSchema).toEqual({
        anyOf: [{ type: "string" }, { type: "null" }],
      });

      const propsRequired = (propsSchema as { required: string[] }).required;
      expect(propsRequired).toContain("heading");
      expect(propsRequired).toContain("caption");
    });

    it("does not affect default (non-strict) output", () => {
      const catalog = defineCatalog(testSchema, {
        components: {
          Text: {
            props: z.object({ content: z.string() }),
            description: "",
            slots: [],
          },
        },
        actions: {},
      });
      const defaultSchema = catalog.jsonSchema();
      const defaultSchema2 = catalog.jsonSchema({ strict: false });
      expect(defaultSchema).toEqual(defaultSchema2);
    });
  });
});

// =============================================================================
// catalog.jsonSchema() event bindings
// =============================================================================

describe("catalog.jsonSchema event bindings", () => {
  // A flat element object keeps the element shape visible in strict mode,
  // where record/map values are emitted as opaque objects.
  const flatEventSchema = defineSchema(
    (s) => ({
      spec: s.object({
        element: s.object({
          type: s.ref("catalog.components"),
          props: s.propsOf("catalog.components"),
          on: { ...s.eventsOf("catalog.components"), ...s.optional() },
        }),
      }),
      catalog: testSchema.definition.catalog,
    }),
    {
      builtInActions: [{ name: "setState", description: "Update state" }],
    },
  );

  function eventCatalog() {
    return defineCatalog(testSchema, {
      components: {
        Button: {
          props: z.object({ label: z.string() }),
          description: "",
          events: ["press"],
        },
        Input: {
          props: z.object({ value: z.string() }),
          description: "",
          events: ["change"],
        },
      },
      actions: { go: { description: "" } },
    });
  }

  type JsonObject = Record<string, any>;

  function findPropertyNames(value: unknown): boolean {
    if (typeof value !== "object" || value === null) return false;
    if ("propertyNames" in value) return true;
    return Object.values(value).some(findPropertyNames);
  }

  // Checks a value against the strict JSON Schema subset this package emits:
  // objects, arrays, anyOf, enum, and primitive types.
  function accepts(schema: JsonObject, value: unknown): boolean {
    if (schema.anyOf) {
      return schema.anyOf.some((option: JsonObject) => accepts(option, value));
    }
    if (schema.enum) return schema.enum.includes(value);
    if (schema.type === "null") return value === null;
    if (schema.type === "string") return typeof value === "string";
    if (schema.type === "boolean") return typeof value === "boolean";
    if (schema.type === "array") {
      return (
        Array.isArray(value) &&
        value.every((item) => accepts(schema.items, item))
      );
    }
    if (schema.type !== "object") return true;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return false;
    }
    const record = value as JsonObject;
    const required: string[] = schema.required ?? [];
    if (!required.every((key) => key in record)) return false;
    const properties = schema.properties ?? {};
    if (
      schema.additionalProperties === false &&
      !Object.keys(record).every((key) => key in properties)
    ) {
      return false;
    }
    return Object.entries(record).every(
      ([key, item]) => !(key in properties) || accepts(properties[key], item),
    );
  }

  it("describes the element-level on field keyed by declared events", () => {
    const schema = eventCatalog().jsonSchema() as JsonObject;
    expect(JSON.stringify(schema)).toContain('"on"');

    const element = schema.properties.elements
      .additionalProperties as JsonObject;
    const on = element.properties.on as JsonObject;
    expect(on.type).toBe("object");
    expect(Object.keys(on.properties)).toEqual(["press", "change"]);
    expect(on.additionalProperties).toBe(false);
    expect(on.required ?? []).toEqual([]);
  });

  it("references catalog actions from each event binding", () => {
    const schema = eventCatalog().jsonSchema() as JsonObject;
    const on = schema.properties.elements.additionalProperties.properties
      .on as JsonObject;
    const press = on.properties.press as JsonObject;
    const binding = press.anyOf[0] as JsonObject;
    expect(binding.properties.action).toEqual({ enum: ["go"] });
    expect(press.anyOf[1]).toEqual({
      type: "array",
      items: binding,
    });
  });

  it("includes built-in action names in the action enum", () => {
    const catalog = defineCatalog(flatEventSchema, {
      components: {
        Button: {
          props: z.object({ label: z.string() }),
          description: "",
          events: ["press"],
        },
      },
      actions: { go: { description: "" } },
    });
    const schema = catalog.jsonSchema() as JsonObject;
    const on = schema.properties.element.properties.on as JsonObject;
    const binding = on.properties.press.anyOf[0] as JsonObject;
    expect(binding.properties.action).toEqual({ enum: ["go", "setState"] });
  });

  it("preserves validated on bindings", () => {
    const catalog = eventCatalog();
    const spec = {
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Go" },
          children: [],
          on: {
            press: [
              { action: "go", params: { name: { $state: "/name" } } },
              { action: "go" },
            ],
          },
        },
      },
    };
    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });

  it("rejects undeclared events, unknown actions, and malformed bindings", () => {
    const catalog = eventCatalog();
    const withOn = (on: unknown) => ({
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Go" },
          children: [],
          on,
        },
      },
    });
    expect(catalog.validate(withOn(undefined)).success).toBe(true);
    expect(catalog.validate(withOn({ click: { action: "go" } })).success).toBe(
      false,
    );
    expect(
      catalog.validate(withOn({ press: { action: "missing" } })).success,
    ).toBe(false);
    expect(catalog.validate(withOn({ press: {} })).success).toBe(false);
    expect(
      catalog.validate(
        withOn({ press: { action: "go", onSuccess: { action: "missing" } } }),
      ).success,
    ).toBe(false);
  });

  it("keeps on open when no component declares events", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
        },
      },
      actions: { go: { description: "" } },
    });
    const spec = {
      root: "text",
      elements: {
        text: {
          type: "Text",
          props: { content: "Hi" },
          children: [],
          on: { press: { action: "go" } },
        },
      },
    };
    expect(catalog.validate(spec).success).toBe(true);
    const schema = catalog.jsonSchema() as JsonObject;
    const on = schema.properties.elements.additionalProperties.properties
      .on as JsonObject;
    expect(on.type).toBe("object");
    expect(on.additionalProperties).toBeDefined();
  });

  it("emits strict-compatible nullable event properties", () => {
    const catalog = defineCatalog(flatEventSchema, {
      components: {
        Button: {
          props: z.object({ label: z.string() }),
          description: "",
          events: ["press"],
        },
      },
      actions: { go: { description: "" } },
    });
    const schema = catalog.jsonSchema({ strict: true }) as JsonObject;
    expect(findPropertyNames(schema)).toBe(false);

    const on = schema.properties.element.properties.on as JsonObject;
    expect(on.anyOf[1]).toEqual({ type: "null" });
    const onObject = on.anyOf[0] as JsonObject;
    expect(onObject.additionalProperties).toBe(false);
    expect(onObject.required).toEqual(["press"]);

    const press = onObject.properties.press as JsonObject;
    expect(press.anyOf[1]).toEqual({ type: "null" });
    const eventValue = press.anyOf[0] as JsonObject;
    expect(eventValue.anyOf[0].properties.action).toEqual({
      enum: ["go", "setState"],
    });
    expect(eventValue.anyOf[1].type).toBe("array");
  });

  it("round-trips a strict eventsOf payload with null placeholders", () => {
    const catalog = defineCatalog(flatEventSchema, {
      components: {
        Button: {
          props: z.object({ label: z.string() }),
          description: "",
          events: ["press"],
        },
        Input: {
          props: z.object({ value: z.string() }),
          description: "",
          events: ["change"],
        },
      },
      actions: { go: { description: "" } },
    });
    const schema = catalog.jsonSchema({ strict: true }) as JsonObject;
    const on = schema.properties.element.properties.on as JsonObject;
    const onObject = on.anyOf[0] as JsonObject;
    // Strict mode requires every declared event key, so unselected events are
    // represented by null.
    expect(onObject.required).toEqual(["press", "change"]);

    const press = onObject.properties.press as JsonObject;
    const eventValue = press.anyOf[0] as JsonObject;
    const binding = eventValue.anyOf[0] as JsonObject;
    // Optional binding fields become required nullable placeholders.
    for (const field of [
      "params",
      "confirm",
      "onSuccess",
      "onError",
      "preventDefault",
    ]) {
      expect(binding.required).toContain(field);
      expect(binding.properties[field].anyOf).toContainEqual({ type: "null" });
    }

    // A payload matching that strict shape, as a structured-output client
    // would send it.
    const strictPayload = {
      element: {
        type: "Button",
        props: { label: "Go" },
        on: {
          press: {
            action: "go",
            params: null,
            confirm: null,
            onSuccess: null,
            onError: null,
            preventDefault: null,
          },
          change: null,
        },
      },
    };

    const result = catalog.validate(strictPayload);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      element: {
        type: "Button",
        props: { label: "Go" },
        on: { press: { action: "go" } },
      },
    });
  });

  it("round-trips a strict confirm with null optional fields", () => {
    const catalog = defineCatalog(flatEventSchema, {
      components: {
        Button: {
          props: z.object({ label: z.string() }),
          description: "",
          events: ["press"],
        },
      },
      actions: { remove: { description: "" } },
    });
    const schema = catalog.jsonSchema({ strict: true }) as JsonObject;
    const on = schema.properties.element.properties.on as JsonObject;
    const eventValue = on.anyOf[0].properties.press.anyOf[0] as JsonObject;
    const binding = eventValue.anyOf[0] as JsonObject;
    const confirm = binding.properties.confirm as JsonObject;
    // Optional dialog fields are required nullable placeholders in strict mode.
    expect(confirm.anyOf[0].required).toEqual([
      "title",
      "message",
      "confirmLabel",
      "cancelLabel",
      "variant",
    ]);
    for (const field of ["confirmLabel", "cancelLabel", "variant"]) {
      expect(confirm.anyOf[0].properties[field].anyOf).toContainEqual({
        type: "null",
      });
    }

    // The strict shape as a structured-output client sends it, including the
    // nullable placeholders of nested handler steps.
    const strictPayload = {
      element: {
        type: "Button",
        props: { label: "Delete" },
        on: {
          press: {
            action: "remove",
            params: null,
            confirm: {
              title: "Delete?",
              message: "Sure?",
              confirmLabel: null,
              cancelLabel: null,
              variant: null,
            },
            onSuccess: { action: "remove", params: null },
            onError: [{ action: "remove", params: null }],
            preventDefault: null,
          },
        },
      },
    };
    expect(accepts(schema, strictPayload)).toBe(true);

    const result = catalog.validate(strictPayload);
    expect(result.success).toBe(true);
    // Null placeholders are normalized away, keeping the dialog text.
    expect(result.data).toEqual({
      element: {
        type: "Button",
        props: { label: "Delete" },
        on: {
          press: {
            action: "remove",
            confirm: { title: "Delete?", message: "Sure?" },
            onSuccess: { action: "remove" },
            onError: [{ action: "remove" }],
          },
        },
      },
    });
  });
});

describe("catalog.zodSchema", () => {
  it("returns a Zod schema that validates valid specs", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const zodSchema = catalog.zodSchema();
    const result = zodSchema.safeParse({
      root: "t",
      elements: {
        t: { type: "Text", props: { content: "hi" }, children: [] },
      },
    });
    expect(result.success).toBe(true);
  });

  it("returns a Zod schema that rejects invalid specs", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Text: {
          props: z.object({}),
          description: "",
          slots: [],
        },
      },
      actions: {},
    });
    const zodSchema = catalog.zodSchema();
    const result = zodSchema.safeParse({ root: 42 });
    expect(result.success).toBe(false);
  });

  it("derives the inline format example from filtered components", () => {
    const catalog = defineCatalog(testSchema, {
      components: {
        Card: {
          props: z.object({ title: z.string() }),
          description: "Card container",
          slots: [],
        },
        Badge: {
          props: z.object({ label: z.string() }),
          description: "Status badge",
          slots: [],
        },
      },
      actions: {},
    });

    const prompt = catalog.prompt({
      mode: "inline",
      components: { exclude: ["Card"] },
    });

    expect(prompt).toContain('"type":"Badge"');
    expect(prompt).not.toContain('"type":"Card"');
  });

  it("populates params for built-in setState watchers and omits unknown built-in examples", () => {
    const withSetState = defineSchema(
      (s) => ({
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
          components: s.map({
            props: s.zod(),
            description: s.string(),
            slots: s.array(s.string()),
          }),
          actions: s.map({ description: s.string() }),
        }),
      }),
      {
        builtInActions: [{ name: "setState", description: "Update state" }],
      },
    );
    const setStateCatalog = defineCatalog(withSetState, {
      components: {
        Probe: { props: z.object({ label: z.string() }), description: "Probe", slots: [] },
      },
      actions: {},
    });
    expect(setStateCatalog.prompt()).toContain(
      '"watch":{"/filter":{"action":"setState","params":{"statePath":"/selected","value":"example"}}}',
    );

    const withOpaqueBuiltIn = defineSchema(
      (s) => ({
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
          components: s.map({
            props: s.zod(),
            description: s.string(),
            slots: s.array(s.string()),
          }),
          actions: s.map({ description: s.string() }),
        }),
      }),
      {
        builtInActions: [{ name: "customBuiltIn", description: "Opaque built-in" }],
      },
    );
    const opaqueCatalog = defineCatalog(withOpaqueBuiltIn, {
      components: {
        Probe: { props: z.object({ label: z.string() }), description: "Probe", slots: [] },
      },
      actions: {},
    });
    const opaquePrompt = opaqueCatalog.prompt();
    expect(opaquePrompt).toContain("STATE WATCHERS:");
    expect(opaquePrompt).not.toContain('"action":"customBuiltIn"');
  });
});

describe("InferSpec", () => {
  const catalog = defineCatalog(testSchema, {
    components: {
      Card: {
        props: z.object({ title: z.string() }),
        description: "",
        slots: [],
      },
      Button: {
        props: z.object({ label: z.string() }),
        description: "",
        slots: [],
      },
    },
    actions: { go: { description: "Go" } },
  });

  it("keeps catalog component and action keys", () => {
    type Spec = InferSpec<typeof testSchema.definition, typeof catalog.data>;
    type Element = Spec["elements"][string];

    expectTypeOf<Element["type"]>().toEqualTypeOf<"Card" | "Button">();
    expectTypeOf<Element["props"]>().toEqualTypeOf<Record<string, unknown>>();
    expectTypeOf<
      CatalogReferenceKeys<typeof catalog.data.actions>
    >().toEqualTypeOf<"go">();
  });

  it("keeps catalog keys in the catalog's own spec type", () => {
    type OwnElement = (typeof catalog._specType)["elements"][string];
    type Validated = NonNullable<ReturnType<typeof catalog.validate>["data"]>;
    type ValidatedElement = Validated["elements"][string];

    expectTypeOf<OwnElement["type"]>().toEqualTypeOf<"Card" | "Button">();
    expectTypeOf<ValidatedElement["type"]>().toEqualTypeOf<"Card" | "Button">();
  });

  it("treats optional, numeric, and symbol-only catalogs as open", () => {
    type Entry = { props: z.ZodType; description: string };

    expectTypeOf<CatalogReferenceKeys<{}>>().toEqualTypeOf<string>();
    expectTypeOf<
      CatalogReferenceKeys<{ Text?: Entry }>
    >().toEqualTypeOf<string>();
    expectTypeOf<
      CatalogReferenceKeys<Record<string, Entry>>
    >().toEqualTypeOf<string>();
    expectTypeOf<
      CatalogReferenceKeys<Record<number, Entry>>
    >().toEqualTypeOf<string>();
    expectTypeOf<
      CatalogReferenceKeys<{ [key: symbol]: Entry }>
    >().toEqualTypeOf<string>();
  });

  it("falls back to open types for empty and index-signature catalogs", () => {
    type EmptySpec = InferSpec<
      typeof testSchema.definition,
      { components: {}; actions: {} }
    >;
    type EmptyElement = EmptySpec["elements"][string];
    type EmptyProps = EmptyElement["props"];
    expectTypeOf<EmptyElement["type"]>().toEqualTypeOf<string>();
    expectTypeOf<EmptyProps>().toEqualTypeOf<Record<string, unknown>>();

    type WideSpec = InferSpec<
      typeof testSchema.definition,
      {
        components: Record<string, { props: z.ZodType<{ title: string }> }>;
        actions: Record<string, { description: string }>;
      }
    >;
    type WideElement = WideSpec["elements"][string];
    type WideProps = WideElement["props"];
    expectTypeOf<WideElement["type"]>().toEqualTypeOf<string>();
    expectTypeOf<WideProps>().toEqualTypeOf<Record<string, unknown>>();
  });
});
