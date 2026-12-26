import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Schema, SchemaType } from "./schema";
import {
  schema as chatSchema,
  modalSchema as chatModalSchema,
} from "../../chat/src/schema";
import { schema as imageSchema } from "../../image/src/schema";
import { schema as inkSchema } from "../../ink/src/schema";
import { schema as reactEmailSchema } from "../../react-email/src/schema";
import { schema as reactNativeSchema } from "../../react-native/src/schema";
import { schema as reactPdfSchema } from "../../react-pdf/src/schema";
import { schema as reactSchema } from "../../react/src/schema";
import { schema as solidSchema } from "../../solid/src/schema";
import { schema as svelteSchema } from "../../svelte/src/schema";
import { schema as tuiSchema } from "../../tui/src/schema";
import { schema as vueSchema } from "../../vue/src/schema";

const schemas: Record<string, Schema> = {
  chat: chatSchema,
  "chat-modal": chatModalSchema,
  image: imageSchema,
  ink: inkSchema,
  react: reactSchema,
  "react-email": reactEmailSchema,
  "react-native": reactNativeSchema,
  "react-pdf": reactPdfSchema,
  solid: solidSchema,
  svelte: svelteSchema,
  tui: tuiSchema,
  vue: vueSchema,
};

describe("renderer schema repeat parity", () => {
  it.each(Object.entries(schemas))(
    "%s declares repeat as an optional element field",
    (_name, schema) => {
      const spec = schema.definition.spec as SchemaType<
        "object",
        Record<string, SchemaType>
      >;
      const elements = spec.inner?.elements as SchemaType<
        "record",
        SchemaType<"object", Record<string, SchemaType>>
      >;
      const repeat = elements.inner?.inner?.repeat;

      expect(repeat?.kind).toBe("any");
      expect(repeat?.optional).toBe(true);
    },
  );
});

const interactiveSchemas: Record<string, Schema> = {
  react: reactSchema,
  vue: vueSchema,
  solid: solidSchema,
  svelte: svelteSchema,
  ink: inkSchema,
  tui: tuiSchema,
  "react-native": reactNativeSchema,
};

const componentCatalog = {
  components: {
    Box: {
      props: z.object({}),
      slots: ["default"],
      description: "Box",
      events: ["press"],
    },
  },
  actions: { go: { description: "Run go" } },
};

describe("renderer schema state parity", () => {
  it.each(Object.entries(schemas))(
    "%s preserves top-level state through validation",
    (_name, schema) => {
      const catalog = (schema as any).createCatalog(componentCatalog);
      const spec = {
        root: "box",
        elements: { box: { type: "Box", props: {}, children: [] } },
        state: { count: 1, rows: [{ id: "a" }], nested: { on: true } },
      };

      const result = catalog.validate(spec);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(spec);
    },
  );
});

describe("interactive renderer element field parity", () => {
  it.each(Object.entries(interactiveSchemas))(
    "%s preserves element on and watch through validation",
    (_name, schema) => {
      const catalog = (schema as any).createCatalog(componentCatalog);
      const spec = {
        root: "box",
        elements: {
          box: {
            type: "Box",
            props: {},
            children: [],
            on: { press: { action: "go" } },
            watch: { "/count": [{ action: "go" }] },
          },
        },
      };

      const result = catalog.validate(spec);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(spec);
    },
  );
});

/**
 * Element fields each renderer reads at runtime. Validation must keep every one
 * of them: a field the schema does not declare is stripped by the Zod parse, so
 * `validate()` returns success while handing back a spec that no longer renders
 * the same UI.
 */
const elementFields: Record<string, string[]> = {
  chat: ["visible", "repeat"],
  "chat-modal": ["visible", "repeat"],
  image: ["visible", "repeat"],
  ink: ["on", "visible", "repeat", "watch"],
  react: ["slots", "on", "visible", "repeat", "watch"],
  "react-email": ["visible", "repeat"],
  "react-native": ["on", "visible", "repeat", "watch"],
  "react-pdf": ["visible", "repeat"],
  solid: ["on", "visible", "repeat", "watch"],
  svelte: ["on", "visible", "repeat", "watch"],
  tui: ["on", "visible", "repeat", "watch"],
  vue: ["slots", "on", "visible", "repeat", "watch"],
};

const fieldValues: Record<string, unknown> = {
  slots: { header: ["label"] },
  on: { press: { action: "go" } },
  watch: { "/count": [{ action: "go" }] },
  visible: { $state: "/tab", eq: "home" },
  repeat: { statePath: "/rows", key: "id" },
};

describe("renderer element field parity", () => {
  it.each(Object.entries(elementFields))(
    "%s keeps every element field it renders through validation",
    (name, fields) => {
      const catalog = (schemas[name] as any).createCatalog(componentCatalog);
      const element: Record<string, unknown> = {
        type: "Box",
        props: {},
        children: [],
      };
      for (const field of fields) element[field] = fieldValues[field];
      const spec = {
        root: "box",
        elements: {
          box: element,
          label: { type: "Box", props: {}, children: [] },
        },
        state: { tab: "home", count: 0, rows: [{ id: "a" }] },
      };

      const result = catalog.validate(spec);
      expect(result.success).toBe(true);
      const validated = result.data as typeof spec;
      expect(validated.state).toEqual(spec.state);
      expect(validated.elements.box).toEqual(element);
    },
  );
});
