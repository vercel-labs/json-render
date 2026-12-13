---
name: tui
description: Native terminal renderer for json-render that turns JSON specs into interactive TUIs with @json-render/tui. Use when building terminal apps from JSON, compiling with scriptc, or exposing a terminal app to agents through tui/agent.
---

# @json-render/tui

Native-compilable terminal renderer for json-render. It draws a spec with the components from [`tui`](https://tui-sdk.dev) and runs the same file on Node.js 24 or later or as a native executable built with `scriptc`.

Use this package for immediate-mode terminal rendering, a compiled binary, or MCP access through `tui/agent`. Use `@json-render/ink` when the app needs React components in the terminal.

## Install

```bash
npm install @json-render/core @json-render/tui tui zod
```

Peer dependencies: `tui >=0.3.0 <0.6.0` and `zod ^4.0.0`. For a native build, add `npm install -D scriptc`.

## Setup

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/tui/schema";
import { standardComponentDefinitions } from "@json-render/tui/catalog";
import { runTui } from "@json-render/tui";

const catalog = defineCatalog(schema, {
  components: standardComponentDefinitions,
  actions: {},
});

const app = runTui({
  spec: {
    root: "root",
    state: { status: "idle" },
    elements: {
      root: {
        type: "Stack",
        props: { direction: "vertical", gap: 1, padding: 1, border: "rounded" },
        children: ["status", "close"],
      },
      status: {
        type: "Text",
        props: { content: { $state: "/status" } },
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

The built-in actions (`setState`, `pushState`, `removeState`, `exit`) are declared once on `schema.builtInActions`. Pass `actions: {}` unless you register custom ones with the `actions` option on `runTui`, `createTestTui`, or `createSession`.

## Spec structure

The schema uses a flat element map with a root key:

```json
{
  "root": "main",
  "elements": {
    "main": { "type": "Stack", "props": { "direction": "vertical", "padding": 1 }, "children": ["title"] },
    "title": { "type": "Text", "props": { "content": "Deploy" }, "children": [] }
  }
}
```

Every child key must exist in `elements`, and leaves still need `children: []`. `state` belongs at the spec root, next to `root` and `elements`. Put `visible`, `on`, `repeat`, and `watch` on the element object, not inside `props`; the schema validates those four element fields.

## Expressions

- `{ "$state": "/path" }` reads state.
- `{ "$bindState": "/path" }` binds an input value for two-way updates.
- `{ "$bindItem": "field" }` binds a field on the current repeat item.
- `{ "$item": "field" }` reads a field on the current repeat item.
- `{ "$index": true }` reads the current repeat index.
- `{ "$cond": { "$state": "/mode", "eq": "edit" }, "$then": "Save", "$else": "Edit" }` picks a value.
- `{ "$template": "Hello, ${/name}" }` interpolates state.

`$computed` is not supported by the built-in TUI resolver. Use `$state`, `$cond`, and `$template`.

Use `visible` with a condition such as `{ "$state": "/open", "eq": true }`, and `repeat: { "statePath": "/items" }` on a container to render one copy per array item.

## Standard components

- `Stack`: `direction` (`vertical` or `horizontal`), `gap`, `padding`, `border`, `title`, `tone`, `bg`, `size`. Layout, borders, and padding.
- `Text`: `content`, `tone`, `bold`, `dim`, `italic`, `underline`, `strikethrough`, `fg`, `bg`, `link`, `wrap`, `highlightQuery`, `size`.
- `Markdown`: `content`, `size`.
- `Listbox`: `items`, `value`, `highlighted`, `loop`, `activation`, `label`, `agent`, `size`. Events: `change`, `select`, `highlight`.
- `Table`: `columns`, `rows`, `value`, `highlighted`, `loop`, `label`, `agent`, `size`. Events: `change`, `select`, `highlight`.
- `Dialog`: `open`, `title`, `dismissible`, `width`, `height`, `label`, `agent`. Events: `open`, `close`. Floats above the flow.
- `Input`: `value`, `placeholder`, `label`, `agent`, `size`. Events: `change`, `submit`.
- `Textarea`: `value`, `placeholder`, `submitShortcut`, `label`, `agent`, `size`. Events: `change`, `submit`.
- `CheckboxGroup`: `items`, `value`, `highlighted`, `loop`, `label`, `agent`, `size`. Events: `change`, `highlight`, `submit`.
- `Tabs`: `items`, `value`, `loop`, `label`, `agent`, `size`. Events: `change`. The active child matches `value` by child key or `props.tab`, falling back to the child at the active item's index.
- `ScrollArea`: `lines`, `content`, `mode` (`plain`, `markdown`, `diff`), `offset`, `stickToEnd`, `highlightQuery`, `label`, `agent`, `size`.
- `Button`: `label`, `tone`, `disabled`, `agent`, `size`. Events: `press`.
- `Meter`: `value`, `label`, `tone`, `trackTone`, `size`.
- `Sparkline`: `values`, `label`, `min`, `max`, `tone`, `size`.
- `Chart`: `series` (`values` and optional `tone`), `min`, `max`, `size`.
- `Canvas`: `mode` (`blocks` or `braille`), `shapes` (`point`, `line`, `rect`, `circle`), `size`.

Tones are `default`, `primary`, `success`, `destructive`, `muted`, `highlight`, `selected`, `code`, `link`, `heading`, `border`, and `match`.

## Actions and confirmation

```json
{ "action": "setState", "params": { "statePath": "/activeTab", "value": "home" } }
{ "action": "pushState", "params": { "statePath": "/items", "value": { "text": "New" } } }
{ "action": "removeState", "params": { "statePath": "/items", "index": 0 } }
{ "action": "exit", "params": { "code": 0, "result": { "ok": true } } }
```

`pushState` also accepts `clearStatePath`. Its value can contain `{ "$state": "/path" }` references and `"$id"` tokens.

Add `confirm` to a binding to show a confirmation dialog. The session exposes it as `pendingConfirmation`, and accepting runs the deferred action immediately. If the deferred action is `exit`, the session transitions to `closed`.

```json
{
  "action": "exit",
  "params": { "code": 0 },
  "confirm": { "title": "Close the app", "message": "The session will stop.", "variant": "danger" }
}
```

## Streaming

`consumeStream` accepts an `AsyncIterable<string>` or `ReadableStream<string>` of SpecStream JSONL patches. Non-patch lines are ignored. When the stream ends the session moves to `ready`, even when no patch applied, leaving `spec` as `null`. Only a thrown stream failure or an explicit `stream.error` moves it to `error`.

```typescript
const app = runTui({});
await app.consumeStream(stream);
const outcome = await app.done();
```

## Testing and agents

`createTestTui` runs the view without a terminal. The default screen is 80 columns by 24 rows; call `resize(columns, rows)` to test smaller terminals.

```typescript
import { createTestTui } from "@json-render/tui";

const tui = createTestTui({ spec });
const agent = tui.agent();

tui.press("enter");
const screen = tui.screen();
```

Methods: `press`, `type`, `click`, `screen`, `find`, `focused`, `resize`, `settle`, `agent`, and `consumeStream`. `agent()` returns an in-process driver with `snapshot` and `act`; it does not start an MCP server.

To expose a live app over MCP, pass `agentServer` from `tui/agent`:

```typescript
import { runTui } from "@json-render/tui";
import { agentServer } from "tui/agent";

const app = runTui({
  spec,
  agent: agentServer({ name: "build-status", allow: () => true }),
});
```

The server exposes `snapshot` and `act`. `agent: "secret"` redacts a component's structured state metadata and `agent: "hidden"` omits it from the snapshot's component list. On `snapshot.screen`, `tui` also masks the control of a `secret` component with `#` and blanks a `hidden` one. The `label` stays visible, as does the same value drawn by another component, so do not treat these modes as complete confidentiality controls. The `allow` callback can reject steps, but it is not a modal security policy.

## Native build

```bash
npx scriptc build app.ts -o app
./app
```

Native builds need clang and a linker. On macOS arm64, `zod` also needs the libnode pack, for example `@scriptc/libnode-darwin-arm64`. Import `@json-render/tui/server` in code that only builds prompts or runs on a server.

## Terminal guidelines

- Use `Stack` for layout, borders, padding, and gap, keep structure in children, and prefer vertical layouts at narrow widths.
- Test at the default 80x24 and at smaller sizes; wrapped text changes how much content fits.
- Use semantic tones such as `primary`, `success`, `destructive`, and `muted`.
- Use `Dialog` for modals and `Button` with `confirm` for approvals.
- Use `exit` when the app should return a decision or result to the caller.
