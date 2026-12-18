import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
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

function runNode(type: "module" | "commonjs", code: string): { stdout: string; stderr: string } {
  if (!existsSync(resolve(packageDir, "dist/index.server.mjs"))) {
    throw new Error(
      "@json-render/solid is not built; run `pnpm --filter @json-render/solid build` first",
    );
  }
  const res = spawnSync(process.execPath, [`--input-type=${type}`, "-e", code], {
    cwd: packageDir,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(res.stderr || `node exited with ${res.status}`);
  }
  return { stdout: res.stdout.trim(), stderr: res.stderr };
}

describe("server conditions", () => {
  it("imports under Node's ESM and CJS server conditions", () => {
    expect(
      runNode("module", `import * as m from "@json-render/solid"; console.log(typeof m.Renderer);`).stdout,
    ).toBe("function");
    expect(
      runNode("commonjs", `const m = require("@json-render/solid"); console.log(typeof m.Renderer);`).stdout,
    ).toBe("function");
  });

  it("renders safe specs, nested $item repeats, and blocks unsafe Solid SSR props", () => {
    const { stdout } = runNode(
      "module",
      `${SSR_PRELUDE}
      const registry = { Text: (p) => p.element.props.text, Box: (p) => p.children };
      const run = (text) => renderSpec({ root: "r", elements: { r: { type: "Text", props: { text }, children: [] } } }, registry);
      const topLevelT = renderSpec({ root: "r", elements: { r: { type: "Text", props: { t: "<b>hi</b>", text: "ok" }, children: [] } } }, { Text: (p) => p.element.props.t });
      const nested = renderSpec(
        {
          root: "r",
          elements: {
            r: { type: "Box", props: {}, repeat: { statePath: "/groups" }, children: ["g"] },
            g: { type: "Box", props: {}, repeat: { statePath: { $item: "tags" } }, children: ["t"] },
            t: { type: "Text", props: { text: { $item: "" } }, children: [] },
          },
        },
        registry,
        { groups: [{ tags: ["alpha", "beta"] }] },
      );
      console.log(JSON.stringify({
        safe: run("Hello from SSR"),
        topLevelT,
        nested,
        forged: run({ t: "<script>alert(1)</script>" }),
        inherited: run(JSON.parse('{"__proto__":{"t":"<script>alert(1)</script>"}}')),
        fn: run(() => "<script>alert(1)</script>"),
      }));`,
    );
    const { safe, topLevelT, nested, forged, inherited, fn } = JSON.parse(stdout);
    expect(safe).toContain("Hello from SSR");
    expect(topLevelT).toContain("&lt;b>hi&lt;/b>");
    expect(topLevelT).not.toContain("<b>");
    expect(nested).toContain("alpha");
    expect(nested).toContain("beta");
    expect(forged).not.toContain("<script");
    expect(inherited).not.toContain("<script");
    expect(fn).not.toContain("<script");
  });

  it("bounds DAG, cycle, repeat, prop, repeat-path, visibility, and log expansion during SSR", () => {
    const { stdout, stderr } = runNode(
      "module",
      `${SSR_PRELUDE}
      const count = (spec, state) => {
        let n = 0;
        renderSpec(spec, { Box: (p) => { n += 1; return p.children; } }, state);
        return n;
      };
      const dag = { n25: { type: "Box", props: {}, children: [] } };
      for (let i = 0; i < 25; i++) dag["n" + i] = { type: "Box", props: {}, children: ["n" + (i + 1), "n" + (i + 1)] };
      const dagRepeat = { n14: { type: "Box", props: {}, repeat: { statePath: "/a".repeat(2000) }, children: ["leaf"] }, leaf: { type: "Box", props: {}, children: [] } };
      for (let i = 0; i < 14; i++) dagRepeat["n" + i] = { type: "Box", props: {}, children: ["n" + (i + 1), "n" + (i + 1)] };
      const dagVis = { n14: { type: "Box", props: {}, visible: { $state: "/bigNum", gt: 0 }, children: [] } };
      for (let i = 0; i < 14; i++) dagVis["n" + i] = { type: "Box", props: {}, children: ["n" + (i + 1), "n" + (i + 1)] };
      const hugeType = "X".repeat(50_000);
      console.log(JSON.stringify({
        dag: count({ root: "n0", elements: dag }),
        dagRepeat: count({ root: "n0", elements: dagRepeat }, {}),
        dagVis: count({ root: "n0", elements: dagVis }, { bigNum: " ".repeat(200_000) + "42" }),
        cycle: count({ root: "a", elements: { a: { type: "Box", props: {}, children: ["b"] }, b: { type: "Box", props: {}, children: ["a"] } } }),
        repeat: count({ root: "r", elements: { r: { type: "Box", props: {}, repeat: { statePath: "/items" }, children: ["c"] }, c: { type: "Box", props: {}, children: [] } } }, { items: Array(15000).fill(1) }),
        heavyProps: count({ root: "r", elements: { r: { type: "Box", props: {}, repeat: { statePath: "/items" }, children: ["c"] }, c: { type: "Box", props: { data: { $state: "/big" } }, children: [] } } }, { items: Array(500).fill(1), big: Array(1000).fill(1) }),
        heavyText: count({ root: "r", elements: { r: { type: "Box", props: {}, repeat: { statePath: "/items" }, children: ["c"] }, c: { type: "Box", props: { text: { $state: "/text" } }, children: [] } } }, { items: Array(500).fill(1), text: "x".repeat(50_000) }),
        unknownType: count({ root: "r", elements: { r: { type: "Box", props: {}, repeat: { statePath: "/items" }, children: ["u"] }, u: { type: hugeType, props: {}, children: [] } } }, { items: Array(500).fill(1) }),
      }));`,
    );
    const { dag, dagRepeat, dagVis, cycle, repeat, heavyProps, heavyText, unknownType } = JSON.parse(stdout);
    expect(dag).toBeLessThanOrEqual(10_000);
    expect(dagRepeat).toBeLessThan(300);
    expect(dagVis).toBeLessThan(30);
    expect(cycle).toBe(2);
    expect(repeat).toBeLessThanOrEqual(10_000);
    expect(heavyProps).toBeLessThan(200);
    expect(heavyText).toBeLessThan(30);
    expect(unknownType).toBe(1);
    expect(stderr.length).toBeLessThan(4096);
  });
});
