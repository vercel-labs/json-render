import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import {
  createMcpHandler,
  InMemoryTransport,
} from "@modelcontextprotocol/server";
import { defineCatalog, defineSchema, type Catalog } from "@json-render/core";
import { schema as reactSchema } from "../../react/src/schema";
import { schema as imageSchema } from "../../image/src/schema";
import { shadcnComponentDefinitions } from "../../shadcn/src/catalog";
import { createMcpApp } from "./server";
import type {
  CreateMcpAppModeOptions,
  CreateMcpAppOptions,
  McpImageOptions,
} from "./types";

const one = (
  type: string,
  props: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  root: "a",
  elements: { a: { type, props, children: [], ...extra } },
});

const specOf = (r: { structuredContent?: unknown }) =>
  (r.structuredContent as { spec?: any })?.spec;

function refsIn(node: unknown, into: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) refsIn(item, into);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") into.push(value);
      else refsIn(value, into);
    }
  }
  return into;
}

function resolvePointer(root: unknown, pointer: string): unknown {
  if (pointer === "#") return root;
  if (!pointer.startsWith("#/")) {
    throw new Error(`Unsupported $ref: ${pointer}`);
  }
  let current: unknown = root;
  for (const raw of pointer.slice(2).split("/")) {
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      decoded = raw;
    }
    const segment = decoded.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current)) {
      const index = Number(segment);
      current =
        Number.isInteger(index) && index >= 0 && index < current.length
          ? current[index]
          : undefined;
    } else if (
      current &&
      typeof current === "object" &&
      Object.prototype.hasOwnProperty.call(current, segment)
    ) {
      current = (current as Record<string, unknown>)[segment];
    } else current = undefined;
    if (current === undefined) throw new Error(`Dangling $ref: ${pointer}`);
  }
  return current;
}

function refDangling(schema: unknown): string[] {
  return refsIn(schema).filter((ref) => {
    try {
      resolvePointer(schema, ref);
      return false;
    } catch {
      return true;
    }
  });
}

function refCycles(
  schema: unknown,
  defsKey: string,
  defs: Record<string, unknown>,
): string[] {
  const roots = [
    ...Object.keys(defs).map((name) => `#/${defsKey}/${name}`),
    ...new Set(refsIn(schema)),
  ];
  return roots.filter((start) => {
    const cyclic = (pointer: string, stack: string[]): boolean =>
      stack.includes(pointer) ||
      refsIn(resolvePointer(schema, pointer)).some((ref) =>
        cyclic(ref, [...stack, pointer]),
      );
    return cyclic(start, []);
  });
}

function expandRefs(schema: unknown, node: unknown = schema): unknown {
  if (Array.isArray(node)) return node.map((item) => expandRefs(schema, item));
  if (!node || typeof node !== "object") return node;
  const record = node as Record<string, unknown>;
  if (typeof record.$ref === "string") {
    const { $ref, ...rest } = record;
    const target = expandRefs(schema, resolvePointer(schema, $ref)) as Record<
      string,
      unknown
    >;
    return Object.keys(rest).length ? { ...target, ...rest } : target;
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      key,
      expandRefs(schema, value),
    ]),
  );
}

async function connect(catalog: Catalog, description?: string) {
  const server = await createMcpApp({
    name: "test",
    version: "0.0.0",
    catalog,
    html: "<p>view</p>",
    tool: description ? { description } : undefined,
  });
  const client = new Client({ name: "c", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  const call = async (spec: unknown) => {
    const res = await client.callTool({
      name: "render-ui",
      arguments: { spec },
    });
    const text =
      (res.content as { type: string; text?: string }[]).find(
        (c) => c.type === "text",
      )?.text ?? "";
    return {
      isError: res.isError === true,
      text,
      structuredContent: res.structuredContent as { spec?: unknown },
    };
  };
  return {
    client,
    call,
    close: () => Promise.allSettled([client.close(), server.close()]),
  };
}

const reproCatalog = defineCatalog(reactSchema, {
  components: {
    Text: {
      props: z.object({
        text: z.string(),
        count: z.number().positive().optional(),
      }),
      slots: ["default", "header"],
      description: "Text",
    },
    Button: { props: z.object({ label: z.string() }), description: "Button" },
    StrictBtn: {
      props: z.object({ label: z.string() }),
      events: ["press"],
      description: "Strict button",
    },
  },
  actions: {
    save: {
      params: z.object({ id: z.string(), count: z.number() }),
      description: "Save record",
    },
  },
});

describe("@json-render/mcp server", () => {
  it("preserves state/on/watch and rejects unknown props (#393 repro)", async () => {
    const { call, close } = await connect(reproCatalog);
    try {
      const validSpec = {
        root: "main",
        state: { name: "Ada" },
        elements: {
          main: {
            type: "Text",
            props: { text: { $state: "/name" }, count: { $state: "/n" } },
            slots: { header: ["go"] },
            visible: { $value: { $state: "/name" }, eq: "Ada" },
            children: ["go"],
          },
          go: {
            type: "Button",
            props: { label: "Go" },
            on: {
              press: [
                {
                  action: "setState",
                  params: { statePath: "/name", value: "Bob" },
                  confirm: { title: "Confirm", message: "Sure?" },
                  onSuccess: [{ set: { "/ok": true } }, { navigate: "/done" }],
                  onError: [{ set: { "/err": true } }],
                },
                {
                  action: "save",
                  params: { id: { $state: "/name" }, count: 2 },
                },
                { action: "validateForm" },
                { action: "push", params: { screen: "next" } },
                { action: "pop" },
              ],
            },
            watch: {
              "/name": {
                action: "setState",
                params: { statePath: "/x", value: 1 },
              },
            },
            children: [],
          },
        },
      };

      const ok = await call(validSpec);
      expect(ok.isError).toBe(false);
      expect([ok.structuredContent?.spec, ok.text]).toEqual([
        validSpec,
        "Rendered UI (2 elements).",
      ]);

      const bogus = await call({
        ...validSpec,
        elements: {
          ...validSpec.elements,
          go: { ...validSpec.elements.go, props: { label: "Go", bogus: 1 } },
        },
      });
      expect(bogus.isError).toBe(true);
      expect(bogus.text).toContain("bogus");
    } finally {
      await close();
    }
  });

  it("returns structuredContent with a concise text summary", async () => {
    const { call, close } = await connect(reproCatalog);
    try {
      const spec = one("Text", { text: "Hello" });
      const res = await call(spec);
      expect([res.structuredContent, res.text]).toEqual([
        { spec },
        "Rendered UI (1 element).",
      ]);
    } finally {
      await close();
    }
  });

  it("accepts a JSON-stringified spec", async () => {
    const { client, call, close } = await connect(reproCatalog);
    try {
      const spec = one("Button", { label: "Go" });
      const parsed = await call(JSON.stringify(spec));
      expect(parsed.isError).toBe(false);
      expect([parsed.structuredContent?.spec, parsed.text]).toEqual([
        spec,
        "Rendered UI (1 element).",
      ]);

      const invalidJson = await call("{bad");
      expect(invalidJson.isError).toBe(true);
      expect(invalidJson.text).toContain("Invalid JSON string");

      expect((await call("42")).isError).toBe(true);
      expect((await call(JSON.stringify(one("Button", {})))).isError).toBe(
        true,
      );

      const tool = (await client.listTools()).tools[0]!;
      const advertised = (
        tool.inputSchema as { properties: { spec: { type?: string } } }
      ).properties.spec;
      expect(advertised.type).toBe("object");
    } finally {
      await close();
    }
  });

  it("enforces expressions, prop types, slots, events, actions, and validateSpec", async () => {
    const { call, close } = await connect(reproCatalog);
    try {
      const exprs = [
        { $state: "/a" },
        { $bindState: "/a" },
        { $item: "title" },
        { $index: true },
        { $bindItem: "title" },
        { $template: "Hi ${/a}" },
        { $cond: { $state: "/ok" }, $then: "y", $else: "n" },
        { $computed: "fmt", args: { x: 1 } },
      ];
      for (const expr of exprs) {
        expect((await call(one("Text", { text: expr }))).isError).toBe(false);
      }

      const nullPlaceholders = await call(
        one(
          "StrictBtn",
          { label: "Go" },
          {
            on: {
              press: [
                {
                  action: "validateForm",
                  params: null,
                  confirm: {
                    title: "Confirm",
                    message: "Proceed?",
                    confirmLabel: null,
                    cancelLabel: null,
                    variant: null,
                  },
                  onSuccess: null,
                  onError: null,
                  preventDefault: null,
                },
                {
                  action: "setState",
                  params: { statePath: "/x", value: null },
                  confirm: null,
                  onSuccess: null,
                  onError: null,
                  preventDefault: null,
                },
              ],
            },
          },
        ),
      );
      expect(nullPlaceholders.isError).toBe(false);
      expect(specOf(nullPlaceholders).elements.a.on.press).toEqual([
        {
          action: "validateForm",
          confirm: { title: "Confirm", message: "Proceed?" },
        },
        { action: "setState", params: { statePath: "/x", value: null } },
      ]);
      expect(nullPlaceholders.text).toBe("Rendered UI (1 element).");

      const rejected = [
        one("Text", { text: 123 }),
        one("Text", { text: "a", count: -1 }),
        one("Text", { text: "a" }, { slots: { bad: [] } }),
        one("StrictBtn", { label: "Go" }, { on: { click: { action: "pop" } } }),
        one("Button", { label: "Go" }, { on: { press: { action: "nope" } } }),
        one(
          "Button",
          { label: "Go" },
          {
            on: { press: { action: "save", params: { id: "1", count: "x" } } },
          },
        ),
        {
          root: "missing",
          elements: {
            a: { type: "Button", props: { label: "A" }, children: [] },
          },
        },
        one("Text", { text: "A" }, { children: ["ghost"] }),
        { root: "a", elements: {} },
        {
          ...one("Text", { text: "A" }, { repeat: { statePath: "/items" } }),
          state: { items: [1] },
        },
        {
          root: "a",
          state: { items: "nope" },
          elements: {
            a: {
              type: "Text",
              props: { text: "A" },
              repeat: { statePath: "/items" },
              children: ["b"],
            },
            b: { type: "Button", props: { label: "B" }, children: [] },
          },
        },
      ];
      for (const spec of rejected) {
        const res = await call(spec);
        expect(res.isError).toBe(true);
        expect(res.text.length).toBeGreaterThan(0);
      }
    } finally {
      await close();
    }
  });

  it("emits compact draft 2020-12 schema and short description for 36-component shadcn catalog", async () => {
    const shadcnCatalog = defineCatalog(reactSchema, {
      components: shadcnComponentDefinitions,
      actions: {},
    });
    const { client, call, close } = await connect(shadcnCatalog);
    const second = await connect(shadcnCatalog, "Custom override");
    try {
      const tool = (await client.listTools()).tools[0]!;
      expect(tool.description!.length).toBeLessThan(2000);
      expect(tool.description).not.toContain('"op":"add"');
      expect((await second.client.listTools()).tools[0]!.description).toBe(
        "Custom override",
      );

      const serialized = JSON.stringify(tool.inputSchema);
      expect(serialized.length).toBeLessThan(45000);
      expect(serialized).toContain("Additional CSS classes");
      const schema = tool.inputSchema as Record<string, unknown>;
      const defs = (schema.$defs ?? {}) as Record<string, unknown>;
      expect(Object.keys(defs)).toEqual(
        expect.arrayContaining([
          "VisibilityCondition",
          "PropExpression",
          "RepeatConfig",
          "ActionBinding",
          "ActionBindingList",
          "ActionBindings",
        ]),
      );
      expect(Object.keys(defs).some((d) => /^__schema\d+$/.test(d))).toBe(
        false,
      );
      expect(refDangling(schema)).toEqual([]);
      expect(refCycles(schema, "$defs", defs)).toEqual([]);
      expect(JSON.stringify(expandRefs(schema)).length).toBeLessThan(120000);

      expect(
        (
          await call(
            one("Card", {
              title: "Overview",
              description: null,
              maxWidth: null,
              centered: null,
              className: null,
            }),
          )
        ).isError,
      ).toBe(false);
      const omitted = await call(one("Card", { title: "Overview" }));
      expect(omitted.isError).toBe(false);
      expect(specOf(omitted).elements.a.props).toEqual({
        title: "Overview",
        description: null,
        maxWidth: null,
        centered: null,
        className: null,
      });
      expect(omitted.text).toBe("Rendered UI (1 element).");
      expect((await call(one("Button", {}))).isError).toBe(true);
      expect(
        (
          await call({
            root: "a",
            elements: {
              a: { type: "Card", props: { title: "Overview" } },
            },
          })
        ).isError,
      ).toBe(true);
      expect(
        (await call(one("Card", { title: "Overview", bogus: true }))).isError,
      ).toBe(true);
    } finally {
      await close();
      await second.close();
    }
  });

  it("breaks $ref cycles from recursive catalog props", async () => {
    const Tree = z.object({
      label: z.string(),
      children: z.array(z.lazy(() => Tree)).optional(),
    });
    const { client, call, close } = await connect(
      defineCatalog(reactSchema, {
        components: { Tree: { props: Tree, description: "Tree" } },
        actions: {},
      }),
    );
    try {
      const schema = (await client.listTools()).tools[0]!.inputSchema as Record<
        string,
        unknown
      >;
      const defs = (schema.$defs ?? {}) as Record<string, unknown>;
      expect(Object.keys(defs).length).toBeGreaterThan(0);
      expect(refDangling(schema)).toEqual([]);
      expect(refCycles(schema, "$defs", defs)).toEqual([]);
      const spec = {
        root: "a",
        elements: {
          a: {
            type: "Tree",
            props: {
              label: "a",
              children: [{ label: "b", children: [{ label: "c" }] }],
            },
            children: [],
          },
        },
      };
      const ok = await call(spec);
      expect(ok.isError).toBe(false);
      expect([specOf(ok).elements.a.props, ok.text]).toEqual([
        spec.elements.a.props,
        "Rendered UI (1 element).",
      ]);
    } finally {
      await close();
    }
  });

  it("reports actionable validation errors", async () => {
    const { call, close } = await connect(
      defineCatalog(reactSchema, {
        components: shadcnComponentDefinitions,
        actions: {},
      }),
    );
    const cases: [Record<string, unknown>, string[]][] = [
      [one("Button", {}), ["props.label", "expected string"]],
      [
        one("Card", { maxWidth: "xl" }),
        ["props.maxWidth", '"sm"|"md"|"lg"|"full"'],
      ],
      [
        one(
          "Button",
          { label: "Go" },
          { on: { press: { action: "exorcise" } } },
        ),
        ["on.press.action", '"exorcise"', "Available actions:", "setState"],
      ],
      [
        one(
          "Button",
          { label: "Go" },
          { on: { press: { action: "setState" } } },
        ),
        ["on.press.params", "expected object"],
      ],
      [
        one("Ghost", {}),
        ["elements.a.type", '"Ghost"', "Available components:"],
      ],
      [
        one("Button", { label: { $state: 123 } }),
        ["props.label.$state", "expected string"],
      ],
      [
        one("Tabs", { tabs: [{ label: 42, value: "x" }] }),
        ["props.tabs.0.label", "expected string"],
      ],
      [
        one(
          "Button",
          { label: "Go" },
          { visible: { $state: "/a", $item: "b" } },
        ),
        ["Unrecognized key"],
      ],
      [
        one("Button", { label: { foo: "bar" } }),
        ["props.label", "expected string", "received object"],
      ],
      [
        one("Button", { label: { $bogus: "/x" } }),
        ["Unrecognized key", '"$bogus"'],
      ],
    ];
    try {
      for (const [spec, expected] of cases) {
        const result = await call(spec);
        expect(result.isError).toBe(true);
        for (const part of expected) expect(result.text).toContain(part);
      }
    } finally {
      await close();
    }
  });

  it("omits nullable props while keeping defaults and refinements", async () => {
    const { client, call, close } = await connect(
      defineCatalog(reactSchema, {
        components: {
          Panel: {
            props: z.object({
              title: z.string().nullable(),
              mode: z.string().default("configured").nullable(),
              rows: z.array(
                z.object({ align: z.enum(["left", "right"]).nullable() }),
              ),
            }),
            description: "Panel",
          },
        },
        actions: {
          pin: {
            params: z
              .object({
                id: z.string().nullable().describe("Item identifier"),
              })
              .refine((p) => p.id !== "x", { message: "id cannot be x" }),
            description: "Pin an item",
          },
          tag: {
            params: z.object({
              label: z.string().describe("Tag name"),
              headers: z.record(z.string(), z.string()),
            }),
            description: "Tag an item",
          },
        },
      }),
    );
    try {
      const schema = (await client.listTools()).tools[0]!.inputSchema as Record<
        string,
        any
      >;
      expect(
        schema.properties.spec.properties.elements.additionalProperties
          .properties.props.required,
      ).toEqual(["rows"]);
      expect(schema.properties.spec.description).toContain(
        "- pin(params: { id?: string | null (Item identifier) }): Pin an item",
      );
      expect(schema.properties.spec.description).toContain(
        "- tag(params: { label: string (Tag name), headers: Record<string, string> }): Tag an item",
      );

      const ok = await call(
        one(
          "Panel",
          { rows: [{}] },
          { on: { press: { action: "pin", params: {} } } },
        ),
      );
      expect(ok.isError).toBe(false);
      expect(specOf(ok).elements.a).toMatchObject({
        props: { title: null, mode: "configured", rows: [{ align: null }] },
        on: { press: { action: "pin", params: { id: null } } },
      });
      expect(ok.text).toBe("Rendered UI (1 element).");

      const bad = await call(
        one(
          "Panel",
          { title: { $state: "/t" }, rows: [{}] },
          { on: { press: { action: "pin", params: { id: "x" } } } },
        ),
      );
      expect(bad.isError).toBe(true);
      expect(bad.text).toContain("id cannot be x");
    } finally {
      await close();
    }
  });

  it("handles static catalogs, id collisions, and custom non-flat-tree schemas", async () => {
    const img = await connect(
      defineCatalog(imageSchema, {
        components: {
          Frame: {
            props: z.object({
              val: z.string().meta({ id: "VisibilityCondition" }),
              expr: z.string().meta({ id: "PropExpression" }),
            }),
            description: "Frame",
          },
        },
      }),
    );
    try {
      const tool = (await img.client.listTools()).tools[0]!;
      const defs = (tool.inputSchema as { $defs?: Record<string, unknown> })
        .$defs!;
      expect(Object.keys(defs)).toEqual(
        expect.arrayContaining(["VisibilityCondition_jr", "PropExpression_jr"]),
      );
      expect(defs.PropExpression).toBeUndefined();
      expect(defs.VisibilityCondition).toBeUndefined();
      expect(defs.PropExpression_jr).toEqual({
        type: "object",
        description: "Dynamic expression",
      });
      expect(
        (await img.call(one("Frame", { val: "a", expr: "b" }, { on: {} })))
          .isError,
      ).toBe(true);
    } finally {
      await img.close();
    }

    const custom = await connect(
      defineCatalog(
        defineSchema((s) => ({
          spec: s.object({ title: s.string() }),
          catalog: s.object({}),
        })),
        {},
      ),
    );
    try {
      const customTool = (await custom.client.listTools()).tools[0]!;
      expect(customTool.description).toContain("OUTPUT FORMAT");
      expect((await custom.call({ title: "Hi" })).isError).toBe(false);
      expect((await custom.call({ title: 42 })).isError).toBe(true);
    } finally {
      await custom.close();
    }

    const rawSpec = await connect(
      defineCatalog(
        defineSchema((s) => ({ spec: s.string(), catalog: s.object({}) })),
        {},
      ),
    );
    try {
      const res = await rawSpec.call("hello");
      expect(res.isError).toBe(false);
      expect([res.structuredContent?.spec, res.text]).toEqual([
        "hello",
        "Rendered UI.",
      ]);
    } finally {
      await rawSpec.close();
    }

    const extendedFlat = await connect(
      defineCatalog(
        defineSchema((s) => ({
          spec: s.object({
            root: s.string(),
            theme: s.string(),
            elements: s.record(
              s.object({
                type: s.ref("catalog.components"),
                props: s.propsOf("catalog.components"),
                children: s.array(s.string()),
                meta: { ...s.any(), ...s.optional() },
              }),
            ),
          }),
          catalog: s.object({
            components: s.map({ props: s.zod(), description: s.string() }),
          }),
        })),
        {
          components: {
            Box: { props: z.object({}), description: "Box" },
          },
        },
      ),
    );
    try {
      const ok = await extendedFlat.call({
        root: "b",
        theme: "dark",
        elements: {
          b: { type: "Box", props: {}, children: [], meta: { id: 1 } },
        },
      });
      expect(ok.isError).toBe(false);
      expect(ok.structuredContent?.spec).toMatchObject({
        theme: "dark",
        elements: { b: { meta: { id: 1 } } },
      });
      expect(ok.text).toBe("Rendered UI (1 element).");
      const missingRequired = await extendedFlat.call({
        root: "b",
        elements: { b: { type: "Box", props: {}, children: [] } },
      });
      expect(missingRequired.isError).toBe(true);
    } finally {
      await extendedFlat.close();
    }

    const permissive = await connect(
      defineCatalog(reactSchema, {
        components: {
          Widget: {
            props: z.object({
              config: z.object({ title: z.string().optional() }),
              enabled: z.coerce.boolean(),
              parsed: z.string().transform((v) => Number(v)),
            }),
            description: "Widget",
          },
        },
        actions: {},
      }),
    );
    try {
      const res = await permissive.call(
        one("Widget", {
          config: { $state: "/cfg" },
          enabled: { $state: "/on" },
          parsed: "42",
        }),
      );
      expect(res.isError).toBe(false);
      expect(specOf(res).elements.a.props).toEqual({
        config: { $state: "/cfg" },
        enabled: { $state: "/on" },
        parsed: 42,
      });
      expect(res.text).toBe("Rendered UI (1 element).");
    } finally {
      await permissive.close();
    }
  });

  it("serves the app on protocol revision 2026-07-28 through createMcpHandler", async () => {
    const handler = createMcpHandler(() =>
      createMcpApp({
        name: "test",
        version: "0.0.0",
        catalog: reproCatalog,
        html: "<p>view</p>",
      }),
    );

    const post = async (
      method: string,
      params: Record<string, unknown> = {},
      name?: string,
    ) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
      };
      if (name !== undefined) headers["Mcp-Name"] = name;
      const response = await handler.fetch(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
        }),
      );
      expect(response.status).toBe(200);
      return (await response.json()) as {
        result?: Record<string, unknown>;
        error?: { message?: string };
      };
    };

    try {
      const discover = await post("server/discover");
      expect(discover.result?.supportedVersions).toContain("2026-07-28");

      const tools = await post("tools/list");
      const toolList = tools.result?.tools as { name: string }[] | undefined;
      expect(toolList?.[0]?.name).toBe("render-ui");

      const spec = one("Button", { label: "Go" });
      const called = await post(
        "tools/call",
        { name: "render-ui", arguments: { spec } },
        "render-ui",
      );
      const content = called.result?.content as
        | { type: string; text?: string }[]
        | undefined;
      expect(called.result?.isError).toBeUndefined();
      expect([
        (called.result?.structuredContent as { spec?: unknown })?.spec,
        content?.[0]?.text,
      ]).toEqual([spec, "Rendered UI (1 element)."]);

      const resource = await post(
        "resources/read",
        { uri: "ui://render-ui/view.html" },
        "ui://render-ui/view.html",
      );
      const contents = resource.result?.contents as
        | { uri: string; mimeType?: string; text?: string }[]
        | undefined;
      expect(contents?.[0]?.text).toBe("<p>view</p>");
      expect(contents?.[0]?.mimeType).toBe("text/html;profile=mcp-app");
    } finally {
      await handler.close();
    }
  });
});

async function loadImageFonts(): Promise<McpImageOptions["fonts"]> {
  return [
    {
      name: "Geist",
      data: await readFile(
        path.join(
          path.dirname(fileURLToPath(import.meta.url)),
          "../../../apps/web/public/Geist-Regular.ttf",
        ),
      ),
      weight: 400,
    },
  ];
}

async function connectApp(
  options: CreateMcpAppOptions | CreateMcpAppModeOptions,
) {
  const server = await createMcpApp(options);
  const client = new Client({ name: "c", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    client,
    toolNames: async () =>
      (await client.listTools()).tools.map((tool) => tool.name),
    close: () => Promise.allSettled([client.close(), server.close()]),
  };
}

describe("@json-render/mcp createMcpApp modes", () => {
  it("rejects mixed options", async () => {
    await expect(
      createMcpApp({
        name: "test",
        version: "0.0.0",
        mode: { kind: "image", image: { fonts: [] } },
        catalog: reproCatalog,
      } as never),
    ).rejects.toThrow("either mode");
  });

  it("registers render-ui and render-image for ui+image", async () => {
    const app = await connectApp({
      name: "test",
      version: "0.0.0",
      mode: {
        kind: "ui+image",
        catalog: reproCatalog,
        html: "<p>view</p>",
        image: { fonts: await loadImageFonts() },
      },
    });
    try {
      expect((await app.toolNames()).sort()).toEqual([
        "render-image",
        "render-ui",
      ]);
    } finally {
      await app.close();
    }
  });

  it("registers only render-image for image", async () => {
    const app = await connectApp({
      name: "test",
      version: "0.0.0",
      mode: { kind: "image", image: { fonts: await loadImageFonts() } },
    });
    try {
      expect(await app.toolNames()).toEqual(["render-image"]);
    } finally {
      await app.close();
    }
  });
});
