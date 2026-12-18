---
name: mcp
description: MCP Apps integration for json-render. Use when building MCP servers that render interactive UIs or SVG and PNG images in Claude, ChatGPT, Cursor, or VS Code, or when integrating json-render with the Model Context Protocol.
---

# @json-render/mcp

MCP Apps integration that serves json-render UIs as interactive MCP Apps inside Claude, ChatGPT, Cursor, VS Code, and other MCP-capable clients, and renders specs as SVG or PNG images.

## Quick Start

### Server (Node.js)

```typescript
import { createMcpApp } from "@json-render/mcp";
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import fs from "node:fs";

const catalog = defineCatalog(schema, {
  components: { ...shadcnComponentDefinitions },
  actions: {},
});

serveStdio(() =>
  createMcpApp({
    name: "My App",
    version: "1.0.0",
    catalog,
    html: fs.readFileSync("dist/index.html", "utf-8"),
  }),
);
```

`serveStdio` serves both the `2026-07-28` revision and legacy `2025-*` revisions from the same factory.

### Image server

```typescript
import { createMcpApp } from "@json-render/mcp";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import fs from "node:fs";

serveStdio(() =>
  createMcpApp({
    name: "Image Server",
    version: "1.0.0",
    mode: {
      kind: "image",
      image: {
        fonts: [
          {
            name: "Inter",
            data: fs.readFileSync("./Inter-Regular.ttf"),
            weight: 400,
            style: "normal",
          },
        ],
        format: "png",
      },
    },
  }),
);
```

`mode.kind` is `ui`, `image`, or `ui+image`. `ui+image` registers both `render-ui` and `render-image` on the same server. To add the image tool to a server you already have, call `registerJsonRenderImageTool` from `@json-render/mcp/image` instead.

### Client (React, inside iframe)

```tsx
import { useJsonRenderApp } from "@json-render/mcp/app";
import { JSONUIProvider, Renderer } from "@json-render/react";

function McpAppView({ registry }) {
  const { spec, partialSpec, loading, error } = useJsonRenderApp();
  const current = partialSpec ?? spec;
  if (!current) return <div>{error ? `Error: ${error.message}` : "Waiting..."}</div>;
  return (
    <>{error && <div>Error: {error.message}</div>}
    <JSONUIProvider registry={registry} initialState={spec?.state ?? {}}>
      <Renderer spec={current} registry={registry} loading={loading} />
    </JSONUIProvider>
    </>
  );
}
```

## Architecture

1. `createMcpApp()` creates an `McpServer` and registers the tools for its `mode`: a `render-ui` tool with a `ui://` HTML resource, a `render-image` tool, or both
2. The tools are registered with a catalog-derived `inputSchema` (components, props, events, actions, visibility) and a concise description of the spec format; invalid specs return `isError: true` with validation messages, and valid results return `structuredContent: { spec }` with a short text summary
3. The image tool validates resolved props against the original component schemas for every instance, including repeats and custom components, before invoking its renderer. `Text.text` and `Heading.text` must resolve to strings. It renders specs with `@json-render/image`. PNG returns an MCP image content block, and SVG returns a text block that contains the SVG string. Fonts are required for text, each image dimension is capped at 2048 pixels, and the rendered tree is capped at 2000 elements
4. The HTML resource is a Vite-bundled single-file React app with json-render renderers
5. Inside the iframe, `useJsonRenderApp()` connects to the host via `postMessage` and renders specs

## Server API

- `createMcpApp(options)` - main entry, creates a full MCP server; `mode` selects `ui`, `image`, or `ui+image`
- `registerJsonRenderTool(server, options)` - register a json-render tool on an existing server
- `registerJsonRenderResource(server, options)` - register the UI resource

## Image API (`@json-render/mcp/image`)

- `registerJsonRenderImageTool(server, options)` - register a `render-image` tool on an existing server; pass `fonts`, set `format` to `"png"` (default) or `"svg"`, and add `registry` entries for any components a custom catalog adds
- `standardImageCatalog` - default image catalog, built from the `@json-render/image` schema and the standard component definitions minus `Image`, since Satori fetches `Image.src` on the server; pass a custom catalog built from `standardComponentDefinitions` when you need it

## Client API (`@json-render/mcp/app`)

- `useJsonRenderApp(options?)` - React hook, returns `{ spec, partialSpec, streaming, loading, connected, connecting, error, app, callServerTool }`; reads specs from the first text block or `structuredContent` and ignores error results
- `buildAppHtml(options)` - generate HTML from bundled JS/CSS

## Building the iframe HTML

Bundle the React app into a single self-contained HTML file using Vite + `vite-plugin-singlefile`:

```typescript
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: { outDir: "dist" },
});
```

## Client Configuration

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "my-app": {
      "command": "npx",
      "args": ["tsx", "server.ts", "--stdio"]
    }
  }
}
```

### Claude Desktop

```json
{
  "mcpServers": {
    "my-app": {
      "command": "npx",
      "args": ["tsx", "/path/to/server.ts", "--stdio"]
    }
  }
}
```

## Dependencies

```bash
# Server
npm install @json-render/mcp @json-render/core @modelcontextprotocol/server

# Client (iframe)
npm install @json-render/react @json-render/shadcn react react-dom

# Images (@resvg/resvg-js is only needed for PNG)
npm install @json-render/image @resvg/resvg-js

# Build tools
npm install -D vite @vitejs/plugin-react vite-plugin-singlefile
```
