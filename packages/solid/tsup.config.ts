import { defineConfig } from "tsup";
import { solidPlugin } from "esbuild-plugin-solid";

export default defineConfig([
  {
    entry: ["src/index.ts", "src/schema.ts"],
    format: ["cjs", "esm"],
    dts: true,
    sourcemap: true,
    esbuildPlugins: [solidPlugin({ solid: { generate: "dom" } })],
    external: ["solid-js", "@json-render/core"],
  },
  {
    entry: ["src/server.ts"],
    format: ["cjs", "esm"],
    dts: true,
    sourcemap: true,
    clean: false,
    external: ["solid-js", "solid-js/web", "@json-render/core"],
  },
  {
    entry: { "index.server": "src/index.ts" },
    format: ["cjs", "esm"],
    dts: false,
    sourcemap: true,
    clean: false,
    esbuildPlugins: [solidPlugin({ solid: { generate: "ssr" } })],
    external: ["solid-js", "solid-js/web", "@json-render/core"],
  },
]);
