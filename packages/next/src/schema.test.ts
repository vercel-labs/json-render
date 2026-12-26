import { describe, expect, it } from "vitest";
import { schema, type NextSpec } from "./schema";

const catalog = schema.createCatalog({
  components: {},
  actions: {},
});

describe("@json-render/next schema", () => {
  it("accepts the minimal public Next app spec shape", () => {
    const spec = {
      routes: {
        "/": {
          page: {
            root: "root",
            elements: {
              root: {
                type: "Card",
                props: {},
                children: [],
              },
            },
          },
        },
      },
    };

    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });

  it("preserves optional metadata fields during validation", () => {
    const spec = {
      metadata: {
        title: "Home",
        alternates: {
          canonical: "https://example.com",
        },
      },
      routes: {
        "/": {
          page: {
            root: "root",
            elements: {
              root: {
                type: "Card",
                props: {},
                children: [],
              },
            },
          },
        },
      },
    };

    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });

  it("still requires children on every page element", () => {
    const result = catalog.validate({
      routes: {
        "/": {
          page: {
            root: "root",
            elements: {
              root: {
                type: "Card",
                props: {},
              },
            },
          },
        },
      },
    });

    expect(result.success).toBe(false);
  });

  it("preserves optional element fields on page elements", () => {
    const spec = {
      routes: {
        "/": {
          page: {
            root: "root",
            elements: {
              root: {
                type: "Card",
                props: {},
                children: [],
                slots: { header: ["title"] },
                on: { press: { action: "go" } },
                repeat: { statePath: "/items", key: "id" },
                watch: { "/count": [{ action: "go" }] },
              },
            },
            state: { items: [] },
          },
        },
      },
    };

    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });

  it("preserves optional element fields on layout elements", () => {
    const spec = {
      routes: {},
      layouts: {
        main: {
          root: "shell",
          elements: {
            shell: {
              type: "Shell",
              props: {},
              children: [],
              slots: { footer: ["foot"] },
              on: { press: { action: "go" } },
              repeat: { statePath: "/items", key: "id" },
              watch: { "/count": [{ action: "go" }] },
            },
          },
          state: { open: false },
        },
      },
    };

    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(spec);
  });

  it("infers documented Next fields as optional", () => {
    type InferredSpec = NextSpec<Parameters<typeof schema.createCatalog>[0]>;

    const spec: InferredSpec = {
      routes: {
        "/": {
          page: {
            root: "root",
            elements: {
              root: {
                type: "Card",
                props: {},
                children: [],
              },
            },
          },
        },
      },
    };

    expect(spec.routes["/"]?.page.root).toBe("root");
  });
});
