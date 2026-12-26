import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm"],
    dts: true,
    sourcemap: true,
    clean: false,
    external: ["tui", "tui/agent", "@json-render/core", "zod"],
  },
  {
    entry: ["src/schema.ts", "src/catalog.ts", "src/server.ts"],
    format: ["cjs", "esm"],
    dts: true,
    sourcemap: true,
    clean: false,
    external: ["@json-render/core", "zod"],
  },
]);
