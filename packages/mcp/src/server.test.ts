import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { defineCatalog, defineSchema } from "@json-render/core";
import { schema as reactSchema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createMcpApp } from "./server";
import type { CreateMcpAppOptions } from "./types";

const catalogData = {
  components: { ...shadcnComponentDefinitions },
  actions: {
    saveRecord: {
      params: z.object({ id: z.string(), note: z.string().optional() }),
      description: "Save a record by id.",
    },
  },
  functions: {
    formatText: (args: Record<string, unknown>) => String(args.value ?? ""),
  },
};

const catalog = defineCatalog(reactSchema, catalogData);

const shadcnCatalog = defineCatalog(reactSchema, {
  components: { ...shadcnComponentDefinitions },
  actions: {},
});

async function start(options: CreateMcpAppOptions) {
  const server = await createMcpApp(options);
  const client = new Client({ name: "test-client", version: "0.0.1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    client.connect(clientTransport),
    server.connect(serverTransport),
  ]);
  return { client, server };
}

async function callSpec(
  client: Client,
  spec: unknown,
  name = "render-ui",
): Promise<CallToolResult> {
  return (await client.callTool({
    name,
    arguments: { spec },
  })) as CallToolResult;
}

function resultText(result: CallToolResult): string {
  const block = result.content[0];
  if (!block || block.type !== "text") {
    throw new Error("expected a text content block");
  }
  return block.text;
}

function buttonSpec(on: unknown): Record<string, unknown> {
  return {
    root: "button",
    elements: {
      button: {
        type: "Button",
        props: { label: "Go", variant: "primary", disabled: false },
        children: [],
        on,
      },
    },
  };
}

function stackProps() {
  return {
    direction: "vertical",
    gap: "md",
    align: "start",
    justify: "start",
    className: "",
  };
}

describe("json-render MCP tool", () => {
  it("preserves state, actions, watchers, and prop expressions", async () => {
    const { client } = await start({
      name: "issue-393",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const spec = {
      root: "card",
      state: { name: "Ada", count: 1 },
      elements: {
        card: {
          type: "Card",
          props: {
            title: "Profile",
            description: "Demo",
            maxWidth: "md",
            centered: false,
            className: "",
          },
          children: ["name", "save"],
        },
        name: {
          type: "Text",
          props: { text: { $state: "/name" }, variant: "body" },
          children: [],
        },
        save: {
          type: "Button",
          props: { label: "Save", variant: "primary", disabled: false },
          children: [],
          on: {
            press: {
              action: "setState",
              params: { statePath: "/count", value: 2 },
            },
          },
          watch: {
            "/name": {
              action: "setState",
              params: { statePath: "/count", value: 3 },
            },
          },
        },
      },
    };

    const result = await callSpec(client, spec);
    expect(result.isError).not.toBe(true);

    const parsed = JSON.parse(resultText(result));
    expect(parsed.state).toEqual({ name: "Ada", count: 1 });
    expect(parsed.elements.name.props.text).toEqual({ $state: "/name" });
    expect(parsed.elements.save.on.press).toEqual({
      action: "setState",
      params: { statePath: "/count", value: 2 },
    });
    expect(parsed.elements.save.watch["/name"]).toEqual({
      action: "setState",
      params: { statePath: "/count", value: 3 },
    });

    await client.close();
  });

  it("rejects unknown props", async () => {
    const { client } = await start({
      name: "issue-393",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const result = await callSpec(client, {
      root: "text",
      elements: {
        text: {
          type: "Text",
          props: { text: "Hello", bogus: 1 },
          children: [],
        },
      },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("bogus");

    await client.close();
  });

  it("accepts dynamic prop expressions", async () => {
    const { client } = await start({
      name: "expressions",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const result = await callSpec(client, {
      root: "stack",
      state: { name: "Ada", recordId: "r1" },
      elements: {
        stack: {
          type: "Stack",
          props: stackProps(),
          children: ["a", "b", "c", "d", "e", "f", "g", "h"],
        },
        a: {
          type: "Text",
          props: { text: { $state: "/name" }, variant: "body" },
          children: [],
        },
        b: {
          type: "Text",
          props: { text: { $bindState: "/name" }, variant: "body" },
          children: [],
        },
        c: {
          type: "Text",
          props: { text: { $item: "title" }, variant: "body" },
          children: [],
        },
        d: {
          type: "Text",
          props: { text: { $index: true }, variant: "body" },
          children: [],
        },
        e: {
          type: "Text",
          props: { text: { $bindItem: "title" }, variant: "body" },
          children: [],
        },
        f: {
          type: "Text",
          props: { text: { $template: "Hi ${/name}" }, variant: "body" },
          children: [],
        },
        g: {
          type: "Text",
          props: {
            text: {
              $cond: { $state: "/name", eq: "Ada" },
              $then: "match",
              $else: "miss",
            },
            variant: "body",
          },
          children: [],
        },
        h: {
          type: "Text",
          props: {
            text: { $computed: "formatText", args: { value: "Ada" } },
            variant: "body",
          },
          children: [],
        },
      },
    });

    expect(result.isError).not.toBe(true);
    expect(JSON.parse(resultText(result)).state).toEqual({
      name: "Ada",
      recordId: "r1",
    });

    await client.close();
  });

  it("rejects wrong prop types and missing required props", async () => {
    const { client } = await start({
      name: "bad-props",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const wrongType = await callSpec(client, {
      root: "text",
      elements: {
        text: { type: "Text", props: { text: 42 }, children: [] },
      },
    });
    expect(wrongType.isError).toBe(true);

    const missing = await callSpec(client, {
      root: "text",
      elements: { text: { type: "Text", props: {}, children: [] } },
    });
    expect(missing.isError).toBe(true);

    await client.close();
  });

  it("accepts $value visibility conditions", async () => {
    const { client } = await start({
      name: "visibility",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const result = await callSpec(client, {
      root: "text",
      state: { count: 2 },
      elements: {
        text: {
          type: "Text",
          props: { text: "Shown", variant: "body" },
          children: [],
          visible: { $value: { $state: "/count" }, gt: 0 },
        },
      },
    });

    expect(result.isError).not.toBe(true);

    await client.close();
  });

  it("rejects invalid visibility shapes", async () => {
    const { client } = await start({
      name: "visibility",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const result = await callSpec(client, {
      root: "text",
      state: { count: 2 },
      elements: {
        text: {
          type: "Text",
          props: { text: "Shown", variant: "body" },
          children: [],
          visible: { $state: "/count", $item: "name" },
        },
      },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result).length).toBeGreaterThan(0);

    await client.close();
  });

  it("accepts built-in and catalog actions with dynamic params", async () => {
    const { client } = await start({
      name: "actions",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const result = await callSpec(
      client,
      buttonSpec({
        press: [
          {
            action: "setState",
            params: { statePath: "/count", value: 1 },
          },
          {
            action: "pushState",
            params: { statePath: "/items", value: "first" },
          },
          {
            action: "removeState",
            params: { statePath: "/items", index: 0 },
          },
          {
            action: "validateForm",
            params: { statePath: "/formValidation" },
          },
          { action: "push", params: { screen: "detail" } },
          { action: "pop", params: {} },
          {
            action: "saveRecord",
            params: {
              id: { $state: "/recordId" },
              note: { $template: "Row ${/recordId}" },
            },
            confirm: { title: "Save", message: "Save this record?" },
            onSuccess: [
              {
                action: "setState",
                params: { statePath: "/saved", value: true },
              },
            ],
            onError: [
              {
                action: "removeState",
                params: { statePath: "/saved", index: 0 },
              },
            ],
          },
        ],
      }),
    );

    expect(result.isError).not.toBe(true);

    await client.close();
  });

  it("rejects unknown actions and invalid params", async () => {
    const { client } = await start({
      name: "actions",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const unknownAction = await callSpec(
      client,
      buttonSpec({ press: { action: "missingAction", params: {} } }),
    );
    expect(unknownAction.isError).toBe(true);

    const wrongParamType = await callSpec(
      client,
      buttonSpec({
        press: { action: "saveRecord", params: { id: 5 } },
      }),
    );
    expect(wrongParamType.isError).toBe(true);

    const unknownParam = await callSpec(
      client,
      buttonSpec({
        press: {
          action: "saveRecord",
          params: { id: "r1", bogus: 1 },
        },
      }),
    );
    expect(unknownParam.isError).toBe(true);
    expect(resultText(unknownParam)).toContain("bogus");

    await client.close();
  });

  it("binds declared component events", async () => {
    const { client } = await start({
      name: "events",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const result = await callSpec(
      client,
      buttonSpec({
        press: {
          action: "setState",
          params: { statePath: "/pressed", value: true },
        },
      }),
    );
    expect(result.isError).not.toBe(true);

    const undeclared = await callSpec(
      client,
      buttonSpec({
        click: {
          action: "setState",
          params: { statePath: "/clicked", value: true },
        },
      }),
    );
    expect(undeclared.isError).toBe(true);

    await client.close();
  });

  it("reports structural spec failures", async () => {
    const { client } = await start({
      name: "structure",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
    });

    const missingRoot = await callSpec(client, {
      elements: {
        text: { type: "Text", props: { text: "Hi" }, children: [] },
      },
    });
    expect(missingRoot.isError).toBe(true);

    const missingChild = await callSpec(client, {
      root: "stack",
      elements: {
        stack: {
          type: "Stack",
          props: stackProps(),
          children: ["ghost"],
        },
      },
    });
    expect(missingChild.isError).toBe(true);
    expect(resultText(missingChild)).toContain("ghost");

    const emptyElements = await callSpec(client, {
      root: "text",
      elements: {},
    });
    expect(emptyElements.isError).toBe(true);
    expect(resultText(emptyElements).toLowerCase()).toContain("elements");

    const repeatWithoutChildren = await callSpec(client, {
      root: "stack",
      state: { items: [] },
      elements: {
        stack: {
          type: "Stack",
          props: stackProps(),
          children: [],
          repeat: { statePath: "/items", key: "id" },
        },
      },
    });
    expect(repeatWithoutChildren.isError).toBe(true);
    expect(resultText(repeatWithoutChildren).toLowerCase()).toContain("repeat");

    const repeatNotArray = await callSpec(client, {
      root: "stack",
      state: { items: { wrong: true } },
      elements: {
        stack: {
          type: "Stack",
          props: stackProps(),
          children: ["child"],
          repeat: { statePath: "/items", key: "id" },
        },
        child: { type: "Text", props: { text: "Hi" }, children: [] },
      },
    });
    expect(repeatNotArray.isError).toBe(true);
    expect(resultText(repeatNotArray)).toContain(
      "Repeat statePath must reference an array",
    );

    await client.close();
  });

  it("emits a concise catalog-derived description and JSON Schema", async () => {
    const { client } = await start({
      name: "shadcn",
      version: "1.0.0",
      catalog: shadcnCatalog,
      html: "<html></html>",
    });

    const listed = await client.listTools();
    const tool = listed.tools[0];
    expect(tool?.name).toBe("render-ui");

    const description = tool?.description ?? "";
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThan(2000);
    expect(description).not.toContain('"op":"add"');

    const inputSchema = tool?.inputSchema as unknown as Record<string, unknown>;
    expect(inputSchema.$schema).toBe("http://json-schema.org/draft-07/schema#");
    const serialized = JSON.stringify(inputSchema);
    expect(serialized.length).toBeLessThan(60000);
    expect(serialized).toContain("Additional CSS classes");
    expect(serialized).not.toMatch(/__schema\d+/);

    const definitions = inputSchema.definitions as
      | Record<string, unknown>
      | undefined;
    expect(definitions).toBeDefined();
    for (const name of [
      "PropExpression",
      "VisibilityCondition",
      "JsonValue",
      "ActionBinding",
      "ActionBindingList",
      "ActionBindings",
      "RepeatConfig",
    ]) {
      expect(Object.keys(definitions ?? {})).toContain(name);
    }

    const card = await callSpec(client, {
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "Hi" }, children: [] },
      },
    });
    expect(card.isError).not.toBe(true);

    const unknownCardProp = await callSpec(client, {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Hi", bogus: 1 },
          children: [],
        },
      },
    });
    expect(unknownCardProp.isError).toBe(true);
    expect(resultText(unknownCardProp)).toContain("bogus");

    await client.close();
  });

  it("honors a description override", async () => {
    const { client } = await start({
      name: "override",
      version: "1.0.0",
      catalog,
      html: "<html></html>",
      tool: { description: "Custom tool description" },
    });

    const listed = await client.listTools();
    expect(listed.tools[0]?.description).toBe("Custom tool description");

    await client.close();
  });

  it("keeps tool schemas independent across servers", async () => {
    const first = await start({
      name: "multi-one",
      version: "1.0.0",
      catalog: shadcnCatalog,
      html: "<html></html>",
    });
    const second = await start({
      name: "multi-two",
      version: "1.0.0",
      catalog: shadcnCatalog,
      html: "<html></html>",
      tool: { name: "render-ui-alt" },
    });

    const [firstTools, secondTools] = await Promise.all([
      first.client.listTools(),
      second.client.listTools(),
    ]);

    expect(firstTools.tools.map((tool) => tool.name)).toEqual(["render-ui"]);
    expect(secondTools.tools.map((tool) => tool.name)).toEqual([
      "render-ui-alt",
    ]);

    const firstSchema = JSON.stringify(firstTools.tools[0]?.inputSchema);
    const secondSchema = JSON.stringify(secondTools.tools[0]?.inputSchema);
    expect(firstSchema).not.toMatch(/__schema\d+/);
    expect(secondSchema).not.toMatch(/__schema\d+/);
    expect(firstSchema).toBe(secondSchema);

    await first.client.close();
    await second.client.close();
  });

  it("falls back to the catalog schema for custom schemas", async () => {
    const customSchema = defineSchema((s) => ({
      spec: s.object({
        title: s.string(),
        tags: { ...s.array(s.string()), ...s.optional() },
      }),
      catalog: s.object({
        components: s.map({ props: s.zod() }),
      }),
    }));
    const customCatalog = defineCatalog(customSchema, { components: {} });

    const { client } = await start({
      name: "custom",
      version: "1.0.0",
      catalog: customCatalog,
      html: "<html></html>",
    });

    const valid = await callSpec(client, { title: "Hello" });
    expect(valid.isError).not.toBe(true);
    expect(JSON.parse(resultText(valid))).toEqual({ title: "Hello" });

    const invalid = await callSpec(client, { title: 42 });
    expect(invalid.isError).toBe(true);
    expect(resultText(invalid).toLowerCase()).toContain("title");

    await client.close();
  });
});
