import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  StaticEvalError,
  type ComponentSchema,
  type StaticEvalCatalog,
} from "@json-render/core";
import { renderToStaticMarkup } from "react-dom/server";
import { createNextApp, renderPage, type ServerRegistry } from "./server";
import type { NextAppSpec } from "./types";

const permissive = {
  safeParse: (value: unknown) => ({ success: true as const, data: value }),
} as unknown as ComponentSchema;

const catalog: StaticEvalCatalog = {
  get _specType(): never {
    throw new Error("_specType is only for type inference");
  },
  data: {
    components: {
      Frame: { props: permissive },
      Text: { props: permissive },
    },
  },
} as StaticEvalCatalog;

const components: ServerRegistry = {
  Frame: ({ props, children }) => (
    <section data-frame>
      {String(props.title)}
      {children}
    </section>
  ),
  Text: ({ props }) => <span>{String(props.text)}</span>,
};

const spec: NextAppSpec = {
  state: { user: "Ada" },
  layouts: {
    main: {
      root: "shell",
      elements: {
        shell: { type: "Frame", props: { title: "Site" }, children: ["slot"] },
        slot: { type: "Slot", props: {}, children: [] },
      },
    },
  },
  routes: {
    "/": {
      layout: "main",
      page: {
        root: "heading",
        elements: {
          heading: {
            type: "Text",
            props: { text: { $state: "/user" } },
            children: [],
          },
        },
      },
    },
  },
};

describe("renderPage", () => {
  it("renders a page into a layout slot with catalog and merged state", async () => {
    const data = await createNextApp({ spec }).getPageData({
      params: Promise.resolve({ slug: [] }),
    });
    expect(data).not.toBeNull();
    const html = renderToStaticMarkup(
      renderPage(data!, { components, catalog, state: { user: "Grace" } }),
    );
    expect(html).toContain("Site");
    expect(html).toContain("Grace");
    expect(html).not.toContain("Ada");
  });

  it("loads the built server entries free of client-only code", () => {
    const root = process.cwd();
    const esmPath = join(root, "packages/next/dist/server.mjs");
    const cjsPath = join(root, "packages/next/dist/server.js");
    const esm = pathToFileURL(esmPath).href;
    const script = `const assert = require("node:assert"); (async () => { const esm = await import(${JSON.stringify(esm)}); const cjs = require(${JSON.stringify(cjsPath)}); for (const mod of [esm, cjs]) { assert.equal(typeof mod.renderPage, "function"); } })().catch((error) => { console.error(error); process.exit(1); });`;
    execFileSync(
      process.execPath,
      ["--conditions=react-server", "-e", script],
      {
        cwd: root,
      },
    );
    for (const file of [esmPath, cjsPath]) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toContain("createContext");
      expect(source).not.toContain("use client");
    }
  });

  it("rejects repeated layout slots that exceed the composed node budget", () => {
    const data = {
      spec: {
        root: "p",
        elements: {
          p: {
            type: "Frame",
            props: { title: "P" },
            children: ["a", "b", "c", "d", "e"],
          },
          a: { type: "Text", props: { text: "1" } },
          b: { type: "Text", props: { text: "2" } },
          c: { type: "Text", props: { text: "3" } },
          d: { type: "Text", props: { text: "4" } },
          e: { type: "Text", props: { text: "5" } },
        },
      },
      layoutSpec: {
        root: "shell",
        elements: {
          shell: {
            type: "Frame",
            props: { title: "L" },
            children: ["s", "s", "s", "s"],
          },
          s: { type: "Slot", props: {} },
        },
      },
    };
    let caught: unknown;
    try {
      renderPage(data, { components, maxNodes: 20 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StaticEvalError);
    expect((caught as StaticEvalError).code).toBe("limit");
  });

  it("ignores layoutSpec.state to match getPageData and client PageRenderer", async () => {
    const themedSpec: NextAppSpec = {
      layouts: {
        main: {
          root: "shell",
          state: { theme: "dark" },
          elements: {
            shell: {
              type: "Frame",
              props: { title: { $state: "/theme" } },
              children: ["slot"],
            },
            slot: { type: "Slot", props: {}, children: [] },
          },
        },
      },
      routes: {
        "/": {
          layout: "main",
          page: {
            root: "heading",
            elements: {
              heading: { type: "Text", props: { text: "Home" }, children: [] },
            },
          },
        },
      },
    };
    const data = await createNextApp({ spec: themedSpec }).getPageData({
      params: Promise.resolve({ slug: [] }),
    });
    expect(data?.initialState).toBeUndefined();
    const html = renderToStaticMarkup(renderPage(data!, { components }));
    expect(html).not.toContain("dark");
    expect(html).toContain("Home");
  });
});
