# @json-render/solid

SolidJS renderer for json-render. Turn JSON specs into Solid components with data binding, visibility, actions, validation, and streaming.

## Installation

```bash
npm install @json-render/core @json-render/solid zod
```

Peer dependencies: `solid-js ^1.9.0` and `zod ^4.0.0`.

## Quick Start

### 1. Create a Catalog

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/solid/schema";
import { z } from "zod";

export const catalog = defineCatalog(schema, {
  components: {
    Card: {
      props: z.object({
        title: z.string(),
        description: z.string().nullable(),
      }),
      description: "A card container",
    },
    Button: {
      props: z.object({
        label: z.string(),
        action: z.string(),
      }),
      description: "A clickable button",
    },
    Input: {
      props: z.object({
        value: z
          .union([z.string(), z.record(z.string(), z.unknown())])
          .nullable(),
        label: z.string(),
        placeholder: z.string().nullable(),
      }),
      description: "Text input with optional state binding",
    },
  },
  actions: {
    submit: { description: "Submit the form" },
    cancel: { description: "Cancel and close" },
  },
});
```

### 2. Define Component Implementations

`defineRegistry` conditionally requires the `actions` field only when the catalog declares actions.

Registry callbacks receive resolved values through `renderProps.props`. Read changing values inside JSX to preserve Solid's reactivity; `useBoundProp` returns a scalar value and a write-back setter, not an accessor.

```tsx
import { defineRegistry, useBoundProp } from "@json-render/solid";
import { catalog } from "./catalog";

export const { registry } = defineRegistry(catalog, {
  components: {
    Card: (renderProps) => (
      <div class="card">
        <h3>{renderProps.props.title}</h3>
        {renderProps.children}
      </div>
    ),
    Button: (renderProps) => (
      <button onClick={() => renderProps.emit("press")}>
        {renderProps.props.label}
      </button>
    ),
    Input: (renderProps) => {
      const [, setValue] = useBoundProp(
        renderProps.props.value,
        renderProps.bindings?.value,
      );
      return (
        <label>
          {renderProps.props.label}
          <input
            value={String(renderProps.props.value ?? "")}
            placeholder={String(renderProps.props.placeholder ?? "")}
            onInput={(e) => setValue(e.currentTarget.value)}
          />
        </label>
      );
    },
  },
  actions: {
    submit: async () => {},
    cancel: async () => {},
  },
});
```

### 3. Render Specs

```tsx
import { Renderer, JSONUIProvider } from "@json-render/solid";
import { registry } from "./registry";

export function App(props: { spec: any }) {
  return (
    <JSONUIProvider
      registry={registry}
      initialState={{ form: { name: "" } }}
      handlers={{ submit: () => console.log("submit") }}
    >
      <Renderer spec={props.spec} registry={registry} />
    </JSONUIProvider>
  );
}
```

## Spec Format

`@json-render/solid` uses the same flat element map format as React/Vue:

```typescript
interface Spec {
  root: string;
  elements: Record<string, UIElement>;
  state?: Record<string, unknown>;
}

interface UIElement {
  type: string;
  props: Record<string, unknown>;
  children?: string[];
  visible?: VisibilityCondition;
  watch?: Record<string, ActionBinding | ActionBinding[]>;
}
```

## Providers

| Provider              | Purpose                                              |
| --------------------- | ---------------------------------------------------- |
| `StateProvider`       | State model and JSON Pointer read/write APIs         |
| `ActionProvider`      | Action dispatch, loading tracking, confirmation flow |
| `VisibilityProvider`  | Visibility condition evaluation from current state   |
| `ValidationProvider`  | Field-level and full-form validation                 |
| `RepeatScopeProvider` | Repeat context (`$item`, `$index`, `$bindItem`)      |
| `JSONUIProvider`      | Combined provider wiring for renderer trees          |

### External Store (Controlled Mode)

Pass a `StateStore` to `StateProvider`, `JSONUIProvider`, or the component returned by `createRenderer`.
When `store` is provided, `initialState` and `onStateChange` are ignored.

```tsx
import { createStateStore, StateProvider } from "@json-render/solid";

const store = createStateStore({ count: 0 });

<StateProvider store={store}>{/* ... */}</StateProvider>;
```

## Hooks

| Hook                                          | Purpose                                               |
| --------------------------------------------- | ----------------------------------------------------- |
| `useStateStore()`                             | Access `state`, `get`, `set`, `update`, `getSnapshot` |
| `useStateValue(path)`                         | Read a value by JSON Pointer path via accessor        |
| `useStateBinding(path)`                       | Legacy two-way binding helper returning an accessor   |
| `useVisibility()` / `useIsVisible()`          | Visibility context and checks                         |
| `useActions()` / `useAction()`                | Action context and single-action helper               |
| `useValidation()` / `useOptionalValidation()` | Validation context (throwing/non-throwing)            |
| `useFieldValidation(path, config)`            | Field state accessors plus validate/touch/clear       |
| `useBoundProp(value, binding)`                | Resolved prop value plus a write-back setter          |
| `useUIStream(options)`                        | Stream UI specs from an endpoint                      |
| `useChatUI(options)`                          | Chat-style spec generation hook                       |

## Built-in Actions

These actions are available in the Solid schema and handled by `ActionProvider`:

- `setState`
- `pushState`
- `removeState`
- `validateForm`

`setState`/`pushState`/`removeState` mutate the state model. `validateForm` validates registered fields and writes `{ valid, errors }` to state (`/formValidation` by default).

## Events and Action Binding

Components can use either `emit("event")` or `on("event")`.

- `emit` fires named event bindings directly.
- `on` returns an `EventHandle` with `emit`, `bound`, and `shouldPreventDefault`.

This mirrors the React package API while preserving Solid's fine-grained reactivity.

## Streaming

`useUIStream` and `useChatUI` support JSON patch streaming and mixed text/spec data parts.

```tsx
import { useUIStream } from "@json-render/solid";

const stream = useUIStream({ api: "/api/generate" });
await stream.send("Build me a dashboard");
```

## Key Exports

| Export             | Purpose                                                                    |
| ------------------ | -------------------------------------------------------------------------- |
| `defineRegistry`   | Create catalog-aware component and action registry helpers                 |
| `Renderer`         | Render a `Spec` with a component registry                                  |
| `createRenderer`   | Build an app-level renderer with provider wiring                           |
| `JSONUIProvider`   | Combined provider tree (`state` + `visibility` + `validation` + `actions`) |
| `schema`           | Solid element schema with built-in actions                                 |
| `createStateStore` | Framework-agnostic in-memory `StateStore`                                  |

### Types

| Export                      | Purpose                                                  |
| --------------------------- | -------------------------------------------------------- |
| `ComponentContext`          | Catalog-aware component context type                     |
| `BaseComponentProps`        | Catalog-agnostic component props type                    |
| `EventHandle`               | Event metadata (`emit`, `bound`, `shouldPreventDefault`) |
| `StateStore`                | Controlled state backend interface                       |
| `StateModel`                | Renderer state model type                                |
| `SolidSchema` / `SolidSpec` | Solid schema/spec types                                  |

## Differences from `@json-render/react`

Nested lists can set `repeat.statePath` to `{ "$item": "field" }` to iterate an array on the enclosing repeat item.

Most APIs are intentionally aligned, but there are runtime behavior differences due to Solid:

- Solid components run once, then update via signals.
- Keep changing reads inside JSX expressions, `createMemo`, or `createEffect`.
- Avoid props destructuring in component signatures when values should remain reactive.
- Hooks that read changing state return accessors; call them inside JSX or effects.

## Documentation

Full docs: [json-render.dev/docs/api/solid](https://json-render.dev/docs/api/solid)

## License

Apache-2.0

## Server rendering

Import `renderSpec` and `ServerRenderer` from `@json-render/solid/server` to render static specs with `renderToString` from `solid-js/web` without pulling DOM-only transforms onto the server.

Under `node`, `deno`, and `worker` conditions the root `@json-render/solid` import resolves to an SSR build compiled with Solid's server output, so importing it on the server does not call client-only APIs. Browser bundlers keep the DOM build.

```tsx
import { renderToString } from "solid-js/web";
import { renderSpec, type ServerComponents } from "@json-render/solid/server";
import { catalog } from "./catalog";

const components = {
  Card: (p) => <section>{p.children}</section>,
} satisfies ServerComponents<typeof catalog>;

const html = renderToString(() => renderSpec(spec, { components, catalog }));
```

- Components receive `{ props, element, children, slots }` via `createComponent`, where `element` is `{ key, type, repeatIndex? }` (`repeatIndex` only on repeated children, keeping the original array index after filtering). Children and slots resolve lazily inside the parent Solid `Context.Provider`, while static errors are reported eagerly.
- Fatal evaluation errors always throw `StaticEvalError`; element errors throw unless `onError` returns fallback output or `null`.
