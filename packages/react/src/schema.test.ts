import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineCatalog } from "@json-render/core";
import { schema } from "./schema";

const catalog = defineCatalog(schema, {
  components: {
    Button: {
      props: z.object({ label: z.string() }),
      description: "A button",
      events: ["press"],
    },
    Field: {
      props: z.object({ value: z.string() }),
      description: "A text field",
      events: ["change"],
    },
  },
  actions: { go: { description: "Run the action" } },
});

type JsonObject = Record<string, any>;

describe("@json-render/react schema", () => {
  it("describes the element-level on field in JSON Schema", () => {
    const json = catalog.jsonSchema() as JsonObject;
    expect(JSON.stringify(json)).toContain('"on"');

    const element = json.properties.elements.additionalProperties as JsonObject;
    const on = element.properties.on as JsonObject;
    expect(on.type).toBe("object");
    expect(Object.keys(on.properties)).toEqual(["press", "change"]);
    expect(on.properties.press.anyOf[0].properties.action.enum).toEqual([
      "go",
      "setState",
      "pushState",
      "removeState",
      "validateForm",
      "push",
      "pop",
    ]);
  });

  it("keeps strict JSON Schema compatible", () => {
    const json = catalog.jsonSchema({ strict: true }) as JsonObject;

    function allObjectsClosed(value: unknown): boolean {
      if (typeof value !== "object" || value === null) return true;
      const record = value as JsonObject;
      if (record.type === "object") {
        if (record.additionalProperties !== false) return false;
      }
      if ("propertyNames" in record) return false;
      return Object.values(record).every(allObjectsClosed);
    }

    expect(allObjectsClosed(json)).toBe(true);
  });

  it("preserves event bindings through validation", () => {
    const spec = {
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Go" },
          children: [],
          on: {
            press: { action: "go", params: { name: { $state: "/name" } } },
          },
        },
      },
    };
    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });

  it("rejects events no component declares", () => {
    const result = catalog.validate({
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Go" },
          children: [],
          on: { submit: { action: "go" } },
        },
      },
    });
    expect(result.success).toBe(false);
  });

  it("accepts array bindings and built-in actions", () => {
    const spec = {
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Go" },
          children: [],
          on: {
            press: [
              {
                action: "setState",
                params: { statePath: "/saved", value: true },
              },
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

  it("accepts the runtime push and pop actions with declared events", () => {
    const spec = {
      root: "button",
      elements: {
        button: {
          type: "Button",
          props: { label: "Details" },
          children: [],
          on: {
            press: { action: "push", params: { screen: "details" } },
          },
        },
        field: {
          type: "Field",
          props: { value: "search" },
          children: [],
          on: { change: { action: "pop" } },
        },
      },
    };
    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });

  it("accepts the runtime push and pop actions without declared events", () => {
    const noEventCatalog = defineCatalog(schema, {
      components: {
        Text: {
          props: z.object({ content: z.string() }),
          description: "Plain text",
        },
      },
      actions: {},
    });
    const spec = {
      root: "text",
      elements: {
        text: {
          type: "Text",
          props: { content: "Details" },
          children: [],
          on: {
            press: [
              { action: "push", params: { screen: "details" } },
              { action: "pop" },
            ],
          },
        },
      },
    };
    const result = noEventCatalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });
});
