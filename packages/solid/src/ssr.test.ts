import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const packageDir = resolve(__dirname, "..");

const SSR_PRELUDE = `
  import { renderToString } from "solid-js/web";
  import { createComponent } from "solid-js";
  import { JSONUIProvider, Renderer } from "@json-render/solid";
  const renderSpec = (spec, registry, initialState) =>
    renderToString(() =>
      createComponent(JSONUIProvider, {
        registry,
        initialState,
        get children() { return createComponent(Renderer, { spec, registry }); },
      }),
    );
`;

function runNode(type: "module" | "commonjs", code: string): string {
  if (!existsSync(resolve(packageDir, "dist/index.server.mjs"))) {
    throw new Error(
      "@json-render/solid is not built; run `pnpm --filter @json-render/solid build` first",
    );
  }
  return execFileSync(process.execPath, [`--input-type=${type}`, "-e", code], {
    cwd: packageDir,
    encoding: "utf8",
  }).trim();
}

describe("server conditions", () => {
  it("imports under Node's ESM and CJS server conditions", () => {
    expect(
      runNode("module", `import * as m from "@json-render/solid"; console.log(typeof m.Renderer);`),
    ).toBe("function");
    expect(
      runNode("commonjs", `const m = require("@json-render/solid"); console.log(typeof m.Renderer);`),
    ).toBe("function");
  });

  it("renders safe specs and blocks unsafe Solid SSR props", () => {
    const out = runNode(
      "module",
      `${SSR_PRELUDE}
      const registry = { Text: (p) => p.element.props.text };
      const run = (text) => renderSpec({ root: "r", elements: { r: { type: "Text", props: { text }, children: [] } } }, registry);
      console.log(JSON.stringify({
        safe: run("Hello from SSR"),
        forged: run({ t: "<script>alert(1)</script>" }),
        inherited: run(JSON.parse('{"__proto__":{"t":"<script>alert(1)</script>"}}')),
        fn: run(() => "<script>alert(1)</script>"),
      }));`,
    );
    const { safe, forged, inherited, fn } = JSON.parse(out);
    expect(safe).toContain("Hello from SSR");
    expect(forged).not.toContain("<script");
    expect(inherited).not.toContain("<script");
    expect(fn).not.toContain("<script");
  });

  it("bounds DAG, cycle, and repeat expansion during SSR", () => {
    const out = runNode(
      "module",
      `${SSR_PRELUDE}
      const count = (spec, state) => {
        let n = 0;
        renderSpec(spec, { Box: (p) => { n += 1; return p.children; } }, state);
        return n;
      };
      const dag = { n25: { type: "Box", props: {}, children: [] } };
      for (let i = 0; i < 25; i++) dag["n" + i] = { type: "Box", props: {}, children: ["n" + (i + 1), "n" + (i + 1)] };
      console.log(JSON.stringify({
        dag: count({ root: "n0", elements: dag }),
        cycle: count({ root: "a", elements: { a: { type: "Box", props: {}, children: ["b"] }, b: { type: "Box", props: {}, children: ["a"] } } }),
        repeat: count({ root: "r", elements: { r: { type: "Box", props: {}, repeat: { statePath: "/items" }, children: ["c"] }, c: { type: "Box", props: {}, children: [] } } }, { items: Array(15000).fill(1) }),
        heavyProps: count({ root: "r", elements: { r: { type: "Box", props: {}, repeat: { statePath: "/items" }, children: ["c"] }, c: { type: "Box", props: { data: { $state: "/big" } }, children: [] } } }, { items: Array(500).fill(1), big: Array(1000).fill(1) }),
        heavyText: count({ root: "r", elements: { r: { type: "Box", props: {}, repeat: { statePath: "/items" }, children: ["c"] }, c: { type: "Box", props: { text: { $state: "/text" } }, children: [] } } }, { items: Array(500).fill(1), text: "x".repeat(50_000) }),
      }));`,
    );
    const { dag, cycle, repeat, heavyProps, heavyText } = JSON.parse(out);
    expect(dag).toBeLessThanOrEqual(10_000);
    expect(cycle).toBe(2);
    expect(repeat).toBeLessThanOrEqual(10_000);
    expect(heavyProps).toBeLessThan(200);
    expect(heavyText).toBeLessThan(30);
  });
});
