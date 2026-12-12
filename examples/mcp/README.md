# MCP App Example

A json-render MCP App that serves interactive shadcn/ui-based UIs and rendered images directly inside Claude, ChatGPT, Cursor, VS Code, and other MCP-capable clients.

## Setup

```bash
pnpm install
pnpm build
```

## Usage

### With Cursor

Add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "json-render": {
      "command": "npx",
      "args": ["tsx", "examples/mcp/server.ts", "--stdio"]
    }
  }
}
```

### With Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "json-render": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/examples/mcp/server.ts", "--stdio"]
    }
  }
}
```

### HTTP Transport

```bash
pnpm start
# Server listens on http://localhost:3001/mcp
```

### Stdio Transport

```bash
pnpm start:stdio
```

## Tools

The server exposes two tools.

- `render-ui` sends the bundled React app to the client, which renders it in a sandboxed iframe.
- `render-image` renders the spec on the server and returns a PNG as an MCP image content block. Set `format: "svg"` in the image options to return an SVG string instead.

Image rendering adds these dependencies:

- `@json-render/image` turns the spec into SVG.
- `@resvg/resvg-js` turns that SVG into a PNG.
- `geist` supplies the Geist Regular font, which `server.ts` loads from `node_modules/geist/dist/fonts/geist-sans/Geist-Regular.ttf`. Text needs a font, and shapes render without one.

## How It Works

1. The Vite build bundles the React app (with shadcn components and `useJsonRenderApp` hook) into a single self-contained HTML file
2. The MCP server registers a `render-ui` tool whose input schema is generated from the catalog, with a concise description covering spec semantics
3. When the LLM calls the tool, it generates a json-render spec constrained to the catalog
4. The host renders the bundled HTML in a sandboxed iframe
5. The iframe receives the spec via the MCP Apps protocol and renders it with json-render
6. The image tool renders an image spec to SVG with `@json-render/image` and, for PNG output, converts it with `@resvg/resvg-js`
