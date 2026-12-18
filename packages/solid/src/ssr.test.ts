import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const packageDir = resolve(__dirname, "..");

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
    const esm = runNode(
      "module",
      `import * as m from "@json-render/solid"; console.log(typeof m.Renderer);`,
    );
    const cjs = runNode(
      "commonjs",
      `const m = require("@json-render/solid"); console.log(typeof m.Renderer);`,
    );
    expect(esm).toBe("function");
    expect(cjs).toBe("function");
  });

  it("renders a spec to a string with solid-js/web", () => {
    const out = runNode(
      "module",
      `
      import { renderToString } from "solid-js/web";
      import { createComponent } from "solid-js";
      import { JSONUIProvider, Renderer } from "@json-render/solid";
      const registry = { Text: (props) => props.element.props.text };
      const spec = { root: "root", elements: { root: { type: "Text", props: { text: "Hello from SSR" }, children: [] } } };
      console.log(renderToString(() =>
        createComponent(JSONUIProvider, {
          registry,
          get children() {
            return createComponent(Renderer, { spec, registry });
          },
        }),
      ));
      `,
    );
    expect(out).toContain("Hello from SSR");
  });

  it("blocks unsafe Solid SSR props during rendering", () => {
    const out = runNode(
      "module",
      `
      import { renderToString } from "solid-js/web";
      import { createComponent } from "solid-js";
      import { JSONUIProvider, Renderer } from "@json-render/solid";
      const registry = { Text: (props) => props.element.props.text };
      const render = (text) => renderToString(() =>
        createComponent(JSONUIProvider, {
          registry,
          get children() {
            return createComponent(Renderer, {
              registry,
              spec: { root: "root", elements: { root: { type: "Text", props: { text }, children: [] } } },
            });
          },
        }),
      );
      console.log(JSON.stringify({
        safe: render("Hello from SSR"),
        forged: render({ t: "<script>alert(1)</script>" }),
        inherited: render(JSON.parse('{"__proto__":{"t":"<script>alert(1)</script>"}}')),
        fn: render(() => "<script>alert(1)</script>"),
      }));
      `,
    );
    const { safe, forged, inherited, fn } = JSON.parse(out);
    expect(safe).toContain("Hello from SSR");
    expect(forged).not.toContain("<script");
    expect(inherited).not.toContain("<script");
    expect(fn).not.toContain("<script");
  });
});
