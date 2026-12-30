# json-render

<p>
  <a href="https://vercel.com/labs#labs-products"><img alt="Vercel Labs Product" src="https://img.shields.io/badge/LABS-PRODUCT-0a0a0a.svg?style=for-the-badge&amp;logo=Vercel&amp;labelColor=000000" height="28"></a>
  <a href="https://www.npmjs.com/package/@json-render/core"><img alt="npm version: @json-render/core" src="https://img.shields.io/npm/v/%40json-render%2Fcore.svg?style=for-the-badge&amp;labelColor=000000" height="28"></a>
  <a href="https://github.com/vercel-labs/json-render/blob/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/github/license/vercel-labs/json-render.svg?style=for-the-badge&amp;labelColor=000000" height="28"></a>
  <a href="https://www.npmjs.com/package/@json-render/core"><img alt="npm downloads per month: @json-render/core" src="https://img.shields.io/npm/dm/%40json-render%2Fcore.svg?style=for-the-badge&amp;labelColor=000000&amp;label=npm%20downloads" height="28"></a>
</p>

json-render is a framework for generative UI. AI generates interfaces from natural language, and json-render renders them from JSON specs constrained to a catalog of components and actions you define. The catalog keeps generated UI predictable and type-safe, with no arbitrary code execution.

json-render does not call a model itself. Generate specs with any AI SDK and stream them into a renderer; SpecStream renders the UI progressively while the model is still responding. The same catalog works across React, Vue, Svelte, Solid, and React Native.

## How it works

This is the flow with `@json-render/react`:

![Diagram of the json-render flow: a catalog defines the prompt and registry, a model streams a spec through your API route, and Renderer draws it with your components.](./.github/assets/how-it-works.svg)

1. `useUIStream` sends the user's prompt to your API route.
2. The route calls the model with that prompt and `catalog.prompt()`, a system prompt generated from your catalog.
3. The model streams a spec as JSON patches, one per line, and the route returns the stream to the client.
4. `useUIStream` applies each patch to the spec, and `Renderer` draws every element with the matching component from your registry.
5. Component events run actions. When an action updates state, the props bound to it re-render.

## Installation

Install the core package with a renderer using npm:

```console
$ npm install @json-render/core @json-render/react
```

The React renderer requires React 19 and Zod 4. Add the Vercel AI SDK (`ai`) when you generate specs with a model. See [installation](https://json-render.dev/docs/installation) for the packages and peer dependencies of each target.

## Packages

Each renderer turns a spec constrained to a catalog into output for one platform or format. Every public package is published under the `@json-render` scope:

| Package | Description |
| --- | --- |
| `@json-render/core` | Schemas, catalogs, AI prompts, dynamic props, and SpecStream utilities |
| `@json-render/react` | React renderer, contexts, and hooks |
| `@json-render/vue` | Vue 3 renderer, composables, and providers |
| `@json-render/svelte` | Svelte 5 renderer with runes-based reactivity |
| `@json-render/solid` | SolidJS renderer with fine-grained reactive contexts |
| `@json-render/shadcn` | 36 prebuilt shadcn/ui components (Radix UI + Tailwind CSS) |
| `@json-render/shadcn-svelte` | 36 prebuilt shadcn-svelte components (Svelte 5 + Tailwind CSS) |
| `@json-render/react-three-fiber` | React Three Fiber renderer for 3D scenes, including Gaussian splatting |
| `@json-render/react-native` | React Native renderer with standard mobile components |
| `@json-render/next` | Next.js renderer for full apps with routes, layouts, SSR, and metadata |
| `@json-render/tanstack-start` | TanStack Start renderer for full apps with routes, layouts, SSR, and head metadata |
| `@json-render/remotion` | Remotion video renderer with a timeline schema |
| `@json-render/react-pdf` | React PDF renderer for PDF documents |
| `@json-render/react-email` | React Email renderer for HTML and plain-text emails |
| `@json-render/chat` | Chat SDK renderer for Slack, Teams, Discord, and Google Chat cards |
| `@json-render/ink` | Ink terminal renderer with built-in components for interactive TUIs |
| `@json-render/tui` | Native-compilable TUI renderer built on Vercel Labs `tui` and `tui/agent` |
| `@json-render/image` | Image renderer for SVG and PNG output via Satori (OG images, social cards) |
| `@json-render/directives` | Prebuilt directives: `$format`, `$math`, `$concat`, `$count`, `$truncate`, `$pluralize`, `$join`, and `$t` (i18n) |
| `@json-render/codegen` | Utilities for generating code from json-render UI trees |
| `@json-render/devtools` | Framework-agnostic devtools core with panel UI, event store, picker, and stream taps |
| `@json-render/devtools-react` | React adapter for `@json-render/devtools` with a drop-in `<JsonRenderDevtools />` component |
| `@json-render/devtools-vue` | Vue adapter for `@json-render/devtools` |
| `@json-render/devtools-svelte` | Svelte adapter for `@json-render/devtools` |
| `@json-render/devtools-solid` | SolidJS adapter for `@json-render/devtools` |
| `@json-render/redux` | Redux and Redux Toolkit adapter for `StateStore` |
| `@json-render/zustand` | Zustand adapter for `StateStore` |
| `@json-render/jotai` | Jotai adapter for `StateStore` |
| `@json-render/xstate` | XState Store atom adapter for `StateStore` |
| `@json-render/mcp` | MCP Apps integration for Claude, ChatGPT, Cursor, and VS Code |
| `@json-render/yaml` | YAML wire format with a streaming parser, edit modes, and an AI SDK transform |

## Build a UI

Define a catalog of the components AI can use (`catalog.ts`):

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";

export const catalog = defineCatalog(schema, {
  components: {
    Card: {
      props: z.object({ title: z.string() }),
      slots: ["default"],
      description: "Container for grouping content",
    },
    Button: {
      props: z.object({ label: z.string() }),
      description: "Clickable button that emits a press event",
    },
  },
});
```

Map each catalog type to a component with `defineRegistry` (`registry.tsx`):

```tsx
import { defineRegistry } from "@json-render/react";
import { catalog } from "./catalog";

export const { registry } = defineRegistry(catalog, {
  components: {
    Card: ({ props, children }) => (
      <div className="card">
        <h3>{props.title}</h3>
        {children}
      </div>
    ),
    Button: ({ props, emit }) => (
      <button onClick={() => emit("press")}>{props.label}</button>
    ),
  },
});
```

AI generates JSON specs like this:

```json
{
  "root": "card-1",
  "elements": {
    "card-1": {
      "type": "Card",
      "props": { "title": "Revenue" },
      "children": ["button-1"]
    },
    "button-1": {
      "type": "Button",
      "props": { "label": "Refresh" },
      "children": []
    }
  }
}
```

Render the spec:

```tsx
import { JSONUIProvider, Renderer, type Spec } from "@json-render/react";
import { registry } from "./registry";

export function GeneratedUI({ spec }: { spec: Spec }) {
  return (
    <JSONUIProvider registry={registry} initialState={spec.state}>
      <Renderer spec={spec} registry={registry} />
    </JSONUIProvider>
  );
}
```

`JSONUIProvider` supplies the state, visibility, action, and validation contexts for `Renderer` and rendered components. The [quick start](https://json-render.dev/docs/quick-start) shows wiring the individual providers and custom handlers.

## Generate with AI

Create a streaming API route. `catalog.prompt()` returns a system prompt describing your components, prop schemas, actions, and the spec format:

```typescript
// app/api/generate/route.ts
import { streamText } from "ai";
import { catalog } from "@/lib/catalog";

export async function POST(req: Request) {
  const { prompt } = await req.json();
  const result = streamText({
    model: "anthropic/claude-haiku-4.5",
    system: catalog.prompt(),
    prompt,
  });
  return result.toTextStreamResponse();
}
```

On the client, `useUIStream` sends prompts and builds the spec as chunks arrive:

```tsx
import { JSONUIProvider, Renderer, useUIStream } from "@json-render/react";
import { registry } from "./registry";

export function GeneratedUI() {
  const { spec, isStreaming, send } = useUIStream({ api: "/api/generate" });

  return (
    <>
      <button disabled={isStreaming} onClick={() => send("Show revenue")}>
        Generate
      </button>
      <JSONUIProvider registry={registry} initialState={spec?.state}>
        <Renderer spec={spec} registry={registry} loading={isStreaming} />
      </JSONUIProvider>
    </>
  );
}
```

## Use prebuilt components

`@json-render/shadcn` provides definitions and matching implementations for 36 shadcn/ui components, so you don't have to build them from scratch:

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";

const catalog = defineCatalog(schema, {
  components: {
    Card: shadcnComponentDefinitions.Card,
    Stack: shadcnComponentDefinitions.Stack,
    Heading: shadcnComponentDefinitions.Heading,
    Button: shadcnComponentDefinitions.Button,
  },
  actions: {},
});
```

Install it alongside `@json-render/core` and `@json-render/react`, then register the implementations from `@json-render/shadcn` under the same names with `defineRegistry`. Requires Tailwind CSS; see the [shadcn API reference](https://json-render.dev/docs/api/shadcn).

## Documentation

- [Introduction](https://json-render.dev/docs): what generative UI is and how json-render works.
- [Quick start](https://json-render.dev/docs/quick-start): a complete app from catalog to streaming UI.
- [Catalog](https://json-render.dev/docs/catalog): define the components and actions AI can use.
- [Renderers](https://json-render.dev/docs/renderers): supported output targets and platform setup.
- [Streaming](https://json-render.dev/docs/streaming): render specs progressively as a model responds.
- [Data binding](https://json-render.dev/docs/data-binding): connect props to state and wire actions.
- [Jev (experimental)](https://json-render.dev/docs/jev): compose specs with a decision model.
- [API reference](https://json-render.dev/docs/api/core): package APIs, starting with core.
- [Hosted examples](https://json-render.dev/examples): demos of the renderers and integrations.
- [Runnable examples](./examples): apps in this repository.

To run the examples locally, install dependencies and start the workspace with `pnpm install` and `pnpm dev`. The `dev` script requires [portless](https://github.com/vercel-labs/portless); the docs and playground run at http://json-render.localhost:1355.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for local development, repository layout, and pull request guidelines. Report bugs in [GitHub Issues](https://github.com/vercel-labs/json-render/issues).
