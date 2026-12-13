# @json-render/tui

Native-compilable terminal renderer for json-render. It draws a JSON spec with the components from [`tui`](https://tui-sdk.dev), runs on Node.js 24 or later, and compiles to a native executable with `scriptc`.

## Installation

```bash
pnpm add @json-render/core @json-render/tui tui zod
```

Peer dependencies: `tui >=0.3.0 <0.6.0` and `zod ^4.0.0`. Node.js 24 or later is required.

## Quick Start

```typescript
import { runTui } from "@json-render/tui";

const app = runTui({
  spec: {
    root: "root",
    elements: {
      root: {
        type: "Stack",
        props: { direction: "vertical", gap: 1, padding: 1, border: "rounded", title: "Build status" },
        children: ["status", "close"],
      },
      status: {
        type: "Text",
        props: { content: "3 checks passed, 0 failed.", tone: "success" },
        children: [],
      },
      close: {
        type: "Button",
        props: { label: "Close", tone: "primary" },
        on: { press: { action: "exit", params: { code: 0 } } },
        children: [],
      },
    },
  },
});

const outcome = await app.done();
```

`runTui` starts the app and returns a handle. `done()` resolves a `SessionOutcome` with `exitCode`, `result`, and the final `state`. A button that runs `exit`, Ctrl+C, and `app.stop()` all close the session; `runTui` calls `tui.stop()` so the promise settles.

## Prompt Generation

Built-in actions (`setState`, `pushState`, `removeState`, `exit`) are declared once on `schema.builtInActions`. Pass `actions: {}` unless you register custom ones:

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/tui/schema";
import { standardComponentDefinitions } from "@json-render/tui/catalog";

export const catalog = defineCatalog(schema, {
  components: standardComponentDefinitions,
  actions: {},
});

const systemPrompt = catalog.prompt();
```

## Streaming

`consumeStream` accepts an `AsyncIterable<string>` or `ReadableStream<string>` of SpecStream JSONL patches. The session moves from `idle` to `streaming`, then to `ready` when the stream ends; non-patch lines are ignored, and a thrown failure or an explicit `stream.error` moves it to `error`.

See the [API reference](https://json-render.dev/docs/api/tui#streaming) for a complete streaming example.

## Agents

Pass `agentServer` from `tui/agent` to expose the running app over MCP. The [TUI agent example](https://github.com/vercel-labs/json-render/tree/main/examples/tui-agent) shows the `runTui` wiring and the `pnpm start mcp` launch command.

The server exposes `snapshot` (components, state, focus, and rendered screen) and `act` (focus, type, press). `agent: "secret"` redacts a component's structured state metadata and `agent: "hidden"` omits it from the component list. On `snapshot.screen`, `tui` also masks the control of a `secret` component with `#` and blanks a `hidden` one. The `label` stays visible, as does the same value drawn by another component, such as a `Text` bound to the same state path.

For tests, `createTestTui()` runs the same view headless at 80x24 and attaches `agent()`.

## Standard Components

Layout: `Stack`. Content: `Text`, `Markdown`. Selection and input: `Listbox`, `Table`, `Dialog`, `Input`, `Textarea`, `CheckboxGroup`, `Tabs`, `ScrollArea`, `Button`. Display and drawing: `Meter`, `Sparkline`, `Chart`, `Canvas`.

Each component definition declares its `events`. Bind them with the element `on` field, for example `press` on `Button`, `change` and `submit` on `Input`, and `change` on `Tabs`.

## Native Compilation

Import `@json-render/tui/server` from code that only builds prompts or runs on a server; it exports the schema and catalog definitions without the renderer. To build a standalone binary, install `scriptc` and compile the same file:

```bash
npx scriptc build app.ts -o app
./app
```

On macOS arm64, `zod` also needs the libnode pack, for example `@scriptc/libnode-darwin-arm64`.

## Documentation

- [API Reference](https://json-render.dev/docs/api/tui)
- [Renderers Overview](https://json-render.dev/docs/renderers)
- [TUI agent example](https://github.com/vercel-labs/json-render/tree/main/examples/tui-agent)
