import { defineConfig } from "tsup";

export default defineConfig({
  entry: [
    "src/index.ts",
    "src/app.ts",
    "src/build-app-html-entry.ts",
    "src/tasks.ts",
    "src/elicitation.ts",
    "src/events.ts",
    "src/webmcp.ts",
  ],
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: [
    "react",
    "react-dom",
    "zod",
    "@json-render/core",
    "@json-render/react",
    "@modelcontextprotocol/client",
    "@modelcontextprotocol/core",
    "@modelcontextprotocol/ext-apps",
    "@modelcontextprotocol/sdk",
    "@modelcontextprotocol/server",
  ],
});
