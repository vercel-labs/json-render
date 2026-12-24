# @json-render/mcp

MCP Apps integration for [json-render](https://github.com/vercel-labs/json-render). Serve json-render UIs as interactive MCP Apps inside Claude, ChatGPT, Cursor, VS Code, and other MCP-capable clients, or render specs as SVG and PNG images.

## What are MCP Apps?

[MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps) is an extension to the Model Context Protocol that lets MCP servers return interactive HTML UIs rendered directly inside chat conversations. Instead of text-only tool responses, users get full interactive interfaces -- dashboards, forms, data visualizations -- embedded inline.

## Installation

```bash
npm install @json-render/mcp @json-render/core @modelcontextprotocol/server
```

For Node HTTP transports, also install `@modelcontextprotocol/node`. The Quick Start below uses the stdio transport from `@modelcontextprotocol/server/stdio` and also needs React and shadcn.

```bash
npm install @json-render/react @json-render/shadcn react react-dom
```

For image output, also install `@json-render/image`, and `@resvg/resvg-js` when the tool produces PNG:

```bash
npm install @json-render/image @resvg/resvg-js
```

## Quick Start

### 1. Define your catalog

```ts
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";

const catalog = defineCatalog(schema, {
  components: { ...shadcnComponentDefinitions },
  actions: {},
});
```

### 2. Create the MCP server

```ts
import { createMcpApp } from "@json-render/mcp";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import fs from "node:fs";

serveStdio(() =>
  createMcpApp({
    name: "My Dashboard",
    version: "1.0.0",
    catalog,
    html: fs.readFileSync("dist/index.html", "utf-8"),
  }),
);
```

`serveStdio` reads the opening exchange and serves the connection as either the `2026-07-28` revision or a legacy `2025-*` revision, using the same factory for both.

### 3. Build the UI (iframe)

Create a React app that uses `useJsonRenderApp` from `@json-render/mcp/app`:

```tsx
import { useJsonRenderApp } from "@json-render/mcp/app";
import { JSONUIProvider, Renderer } from "@json-render/react";

function McpAppView({ registry }) {
  const { spec, partialSpec, loading, connected, error } = useJsonRenderApp();
  const current = partialSpec ?? spec;

  if (error) return <div>Error: {error.message}</div>;
  if (!current) return <div>Waiting for spec...</div>;

  return (
    <JSONUIProvider registry={registry} initialState={current.state ?? {}}>
      <Renderer spec={current} registry={registry} loading={loading} />
    </JSONUIProvider>
  );
}
```

Bundle with Vite + `vite-plugin-singlefile` into a single HTML file, then pass it to `createMcpApp` as the `html` option.

### 4. Connect to a client

Add to `.cursor/mcp.json` or Claude Desktop config:

```json
{
  "mcpServers": {
    "my-app": {
      "command": "node",
      "args": ["./server.js", "--stdio"]
    }
  }
}
```

## Rendering images

The package also serves json-render image specs. Choose the tools a server exposes with `mode` on `createMcpApp`, or register the image tool directly on a server you already have.

### With `createMcpApp`

```ts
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

The three modes are `ui`, `image`, and `ui+image`. `ui+image` registers both `render-ui` and `render-image` on the same server, and callers can use either tool.

### With an existing server

```ts
import { McpServer } from "@modelcontextprotocol/server";
import { registerJsonRenderImageTool } from "@json-render/mcp/image";

const server = new McpServer({ name: "My Server", version: "1.0.0" });

await registerJsonRenderImageTool(server, {
  fonts: [{ name: "Inter", data: fontData, weight: 400 }],
  format: "svg",
});
```

The tool defaults to the name `render-image`, the title `Render Image`, the format `png`, and the catalog `standardImageCatalog`.

PNG output returns an MCP image content block with base64 `data` and `mimeType: "image/png"`. SVG output returns a text content block that contains the SVG string. Invalid specs return `isError: true` with the validation messages.

Dynamic props are checked against the original component prop schemas after expression resolution, including each repeat instance and custom component. For example, `Text.text` and `Heading.text` must resolve to strings, not render nodes. Invalid resolved props return `isError: true` before the affected component renders.

Fonts are required for any spec that renders text. Shapes render without a font, but the `fonts` option is still required. The tool caps each image dimension at 2048 pixels and the rendered tree at 2000 elements, including repeat instances.

### Custom catalogs

A custom catalog needs a matching renderer for each component it adds. Pass those renderers in `registry`, which merges over the standard components.

```ts
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/image/server";
import { standardComponentDefinitions } from "@json-render/image/catalog";
import { z } from "zod";

const catalog = defineCatalog(schema, {
  components: {
    ...standardComponentDefinitions,
    Badge: {
      props: z.object({ label: z.string(), color: z.string().nullable() }),
      slots: [],
      description: "A colored badge label",
    },
  },
});

await registerJsonRenderImageTool(server, {
  fonts,
  catalog,
  registry: {
    Badge: ({ element }) => (
      <span style={{ color: element.props.color ?? "#000" }}>
        {element.props.label}
      </span>
    ),
  },
});
```

`standardComponentDefinitions` includes `Image`, so a catalog built from it opts back in to the component that the default catalog omits.

## API Reference

### Server Side (main export)

#### `createMcpApp(options)`

Creates a fully-configured `McpServer` with json-render tools and UI resources. Returns a `Promise<McpServer>` that resolves once they are registered. Pass a factory that returns that promise to `serveStdio`; if you wire a transport yourself, await it first.

Pass `mode` to declare what the server serves. The `catalog`/`html` shorthand still works and registers a single UI tool.

The tool's `inputSchema` is generated from the catalog, so component props, events, actions, and visibility are validated before anything renders. When `tool.description` is omitted, a concise description of the spec format is generated from the catalog. A spec that fails validation returns `isError: true` with the validation messages instead of a partial UI. The `render-ui` and `render-image` tools are annotated with `readOnlyHint: true` because they only validate and render the spec, so clients that read the hint can skip asking the user to confirm each call.

| Option    | Type             | Description                                       |
| --------- | ---------------- | ------------------------------------------------- |
| `name`    | `string`         | Server name shown in client UIs                   |
| `version` | `string`         | Server version                                    |
| `catalog` | `Catalog`        | json-render catalog defining available components |
| `html`    | `string`         | Bundled HTML for the iframe UI                    |
| `tool`    | `McpToolOptions` | Optional tool name/title/description overrides    |

`createMcpApp` also accepts `CreateMcpAppModeOptions` for explicit modes. Use one shape or the other, not both.

#### `CreateMcpAppModeOptions`

| Option    | Type         | Description                     |
| --------- | ------------ | ------------------------------- |
| `name`    | `string`     | Server name shown in client UIs |
| `version` | `string`     | Server version                  |
| `mode`    | `McpAppMode` | Tools and views to register     |

#### `McpAppMode`

```ts
type McpAppMode =
  | { kind: "ui"; catalog: Catalog; html: string; tool?: McpToolOptions }
  | { kind: "image"; image: McpImageOptions }
  | {
      kind: "ui+image";
      catalog: Catalog;
      html: string;
      tool?: McpToolOptions;
      image: McpImageOptions;
    };
```

| `kind`     | Registers                                             |
| ---------- | ----------------------------------------------------- |
| `ui`       | The `render-ui` tool and its UI resource              |
| `image`    | The `render-image` tool                               |
| `ui+image` | Both `render-ui` with its resource and `render-image` |

#### `McpImageOptions`

Options for the image tool, used by the `image` and `ui+image` modes and by `registerJsonRenderImageTool`.

| Option     | Type                      | Description                                                     |
| ---------- | ------------------------- | --------------------------------------------------------------- |
| `fonts`    | `ImageFont[]`             | Font data for rendering text                                    |
| `catalog`  | `Catalog`                 | Image catalog. Defaults to `standardImageCatalog`               |
| `registry` | `Record<string, unknown>` | Custom component renderers, merged over the standard components |
| `format`   | `"png" \| "svg"`          | Output format. Defaults to `"png"`                              |
| `width`    | `number`                  | Override the image width                                        |
| `height`   | `number`                  | Override the image height                                       |
| `tool`     | `McpToolOptions`          | Optional tool name/title/description overrides                  |

#### `registerJsonRenderTool(server, options)`

Register a json-render tool on an existing `McpServer`. Returns a `Promise<void>` that resolves once the tool is registered. The `inputSchema` comes from the catalog, and `description` is optional: when omitted, a concise description is generated from the catalog. Invalid specs return `isError: true` with the validation messages.

#### `registerJsonRenderResource(server, options)`

Register a json-render UI resource on an existing `McpServer`. Returns a `Promise<void>` that resolves once the resource is registered.

### Image Tool (`@json-render/mcp/image`)

#### `registerJsonRenderImageTool(server, options)`

Register a json-render image tool on an existing `McpServer`. Returns a `Promise<void>` that resolves once the tool is registered. Options are `McpImageOptions`.

The tool defaults to the name `render-image`, the title `Render Image`, the format `png`, and the catalog `standardImageCatalog`. Pass `tool` to override the name, title, or description. It requires `@json-render/image`, and `@resvg/resvg-js` for PNG output.

Invalid specs return `isError: true` with the validation messages instead of an image.

#### `standardImageCatalog`

Default catalog for the image tool. It combines the `@json-render/image` schema with the standard image components, except `Image`: Satori fetches `Image.src` on the server, so the default catalog cannot make a spec fetch arbitrary URLs. Pass a custom catalog built from the standard component definitions when you need `Image`.

### Client Side (`@json-render/mcp/app`)

#### `useJsonRenderApp(options?)`

React hook for the iframe-side app. Connects to the MCP host, receives tool input and tool results, and maintains the current json-render spec.

The hook accepts a spec directly or wrapped as `{ spec }`. It looks for a JSON spec in the first text block, then checks `structuredContent` from a successful tool result. `partialSpec` holds the latest spec from streaming tool input, and `streaming` is `true` until the tool result arrives, the host cancels the call (`ui/notifications/tool-cancelled`), or the connection closes. Render `partialSpec ?? spec` to show the interface while it is generated.

Returns `{ spec, partialSpec, streaming, loading, connected, connecting, error, app, callServerTool }`.

#### `buildAppHtml(options)`

Generate a self-contained HTML string from bundled JS/CSS for use as a UI resource.

### Agnostic Protocol Utilities

These subpaths depend on `@modelcontextprotocol/server` and `zod`, not on any `@json-render/*` package, and work with any `McpServer`. `@json-render/mcp/webmcp` has no MCP SDK dependency.

#### `@json-render/mcp/tasks`

Explicit task state machine (`createTaskStore`, `registerTasksExtension`, `registerTaskTool`, `TASK_TRANSITIONS`, `isTerminalTaskStatus`) for the `2026-07-28` SEP-2663 `io.modelcontextprotocol/tasks` extension (`resultType: "task"`, `tasks/get`, `tasks/update`, `tasks/cancel`, `ttlMs`, `pollIntervalMs`), with bounded concurrency, TTL expiry, `AbortSignal` cancellation propagation, and `input_required` pause/resume.

#### `@json-render/mcp/elicitation`

Explicit elicitation helpers (`resolveClientElicitationSupport`, `elicitForm`, `confirmAction`, `elicitUrl`, `createRequestStateSigner`, `buildMrtrElicitationResult`) for form and URL modes, capability negotiation, and HMAC-signed single-use SEP-2322 MRTR `requestState` tokens. It also re-exports the SDK v2 `inputRequired`, `acceptedContent`, and `inputResponse` helpers and `UrlElicitationRequiredError`.

#### `@json-render/mcp/events`

SEP-3415 events broker (`createEventHub`, `registerEventsExtension`) supporting `events/list`, cursor-indexed `events/poll`, and long-lived push `events/stream` with heartbeats, truncation reporting, and termination notifications.

#### `@json-render/mcp/webmcp`

Browser-side W3C WebMCP (`document.modelContext`) helper (`isWebMcpSupported`, `getModelContext`, `defineWebMcpTool`, `registerWebMcpTool`, `registerWebMcpTools`) with Zod schema conversion, runtime validation for Zod `inputSchema` (plain JSON Schema objects are forwarded as metadata), feature-detected `waitForToolsUntil`, `outputSchema` pass-through (supported by Chrome 159+), best-effort rollback of batch registrations on failure, and `AbortSignal`-based teardown. Depends only on `zod`, with no MCP SDK dependency, and works in any browser app.

## Client Support

MCP Apps are supported by Claude, ChatGPT, VS Code (Copilot), Cursor, Goose, and Postman.
