import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createStateStore,
  defineCatalog,
  defineDirective,
  resolvePropValue,
  StaticEvalError,
  type Spec,
  type UIElement,
} from "@json-render/core";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { z } from "zod";
import { defineRegistry, JSONUIProvider, Renderer } from "./renderer";
import { schema } from "./schema";
import {
  renderSpec,
  ServerRenderer,
  type ServerComponent,
  type ServerComponentProps,
  type ServerComponents,
  type ServerElementInfo,
} from "./server";

const catalog = defineCatalog(schema, {
  components: {
    Layout: { props: z.object({ title: z.string() }), slots: ["header"] },
    Text: { props: z.object({ text: z.string() }), slots: [] },
    List: { props: z.object({}), slots: [] },
    Item: {
      props: z.object({ name: z.string(), index: z.number() }),
      slots: [],
    },
  },
  actions: {},
});

const serverComponents = {
  Layout: ({ props, children, slots }) => (
    <section>
      <h1>{props.title}</h1>
      <header>{slots?.header}</header>
      <main>{children}</main>
    </section>
  ),
  Text: ({ props }) => <span>{props.text}</span>,
  List: ({ children }) => <ul>{children}</ul>,
  Item: ({ props }) => <li>{`${props.index}:${props.name}`}</li>,
} satisfies ServerComponents<typeof catalog>;

const clientRegistry = defineRegistry(catalog, {
  components: {
    Layout: ({ props, children, slots }) => (
      <section>
        <h1>{props.title}</h1>
        <header>{slots?.header}</header>
        <main>{children}</main>
      </section>
    ),
    Text: ({ props }) => <span>{props.text}</span>,
    List: ({ children }) => <ul>{children}</ul>,
    Item: ({ props }) => <li>{`${props.index}:${props.name}`}</li>,
  },
}).registry;

const requiresEmit = ({
  props,
}: ServerComponentProps<{ label: string }> & { emit: (e: string) => void }) => (
  <button>{props.label}</button>
);

type RequiresEmitAccepted =
  typeof requiresEmit extends ServerComponent<{
    label: string;
  }>
    ? true
    : false;
const _rejectedServerComponent: RequiresEmitAccepted = false;
void _rejectedServerComponent;

const functions = {
  sum: (args: Record<string, unknown>) =>
    String(Number(args.a) + Number(args.b)),
};

const directives = [
  defineDirective({
    name: "$upper",
    schema: z.object({ $upper: z.unknown() }),
    resolve: (value, ctx) =>
      String(resolvePropValue(value.$upper, ctx)).toUpperCase(),
  }),
];

const state = {
  user: { name: "Ada" },
  premium: true,
  tasks: [
    { id: "a", label: "Ship", done: true },
    { id: "b", label: "Rest", done: false },
    { id: "c", label: "Test", done: true },
  ],
};

const element = (
  type: string,
  props: Record<string, unknown> = {},
  extra: Partial<UIElement> = {},
): UIElement => ({ type, props, children: [], ...extra });
const specWith = (
  elements: Record<string, UIElement>,
  root = "root",
): Spec => ({ root, elements });
const single = (
  type: string,
  props: Record<string, unknown> = {},
  extra: Partial<UIElement> = {},
): Spec => specWith({ root: element(type, props, extra) });

const paritySpec = specWith({
  root: element(
    "Layout",
    { title: { $template: "Hello ${/user/name}" } },
    {
      slots: { header: ["header"] },
      children: ["name", "plan", "total", "list"],
    },
  ),
  header: element("Text", { text: { $upper: { $state: "/user/name" } } }),
  name: element("Text", { text: { $state: "/user/name" } }),
  plan: element("Text", {
    text: {
      $cond: { $state: "/premium", eq: true },
      $then: { $template: "Premium ${/user/name}" },
      $else: "Free",
    },
  }),
  total: element("Text", { text: { $computed: "sum", args: { a: 2, b: 3 } } }),
  list: element(
    "List",
    {},
    {
      repeat: { statePath: "/tasks", key: "id" },
      visible: [{ $item: "done", eq: true }],
      children: ["item"],
    },
  ),
  item: element("Item", { name: { $item: "label" }, index: { $index: true } }),
});

function containsFunction(value: unknown): boolean {
  if (typeof value === "function") return true;
  if (value === null || typeof value !== "object") return false;
  return Object.values(value).some(containsFunction);
}

function errorFrom(run: () => void): StaticEvalError {
  try {
    run();
  } catch (error) {
    return error as StaticEvalError;
  }
  throw new Error("expected renderSpec to throw");
}

describe("server renderer", () => {
  it("matches client HTML for expressions, filters, slots, and directives", () => {
    const clientHtml = renderToStaticMarkup(
      <JSONUIProvider
        registry={clientRegistry}
        initialState={state}
        functions={functions}
        directives={directives}
      >
        <Renderer spec={paritySpec} registry={clientRegistry} />
      </JSONUIProvider>,
    );
    const options = {
      components: serverComponents,
      catalog,
      state,
      functions,
      directives,
    };
    expect(renderToStaticMarkup(renderSpec(paritySpec, options))).toBe(
      clientHtml,
    );
    expect(
      renderToStaticMarkup(<ServerRenderer spec={paritySpec} {...options} />),
    ).toBe(clientHtml);
    expect(clientHtml).toContain("Premium Ada");
    expect(clientHtml).toContain("0:Ship");
    expect(clientHtml).toContain("2:Test");
    expect(clientHtml).not.toContain("Rest");
  });

  it("prerenders async server components", async () => {
    async function AsyncText({
      props,
    }: ServerComponentProps<{ text: string }>) {
      await Promise.resolve();
      return <span>{props.text}</span>;
    }
    const { prelude } = await prerender(
      renderSpec(single("AsyncText", { text: "ready" }), {
        components: { AsyncText },
      }),
    );
    await expect(new Response(prelude).text()).resolves.toBe(
      "<span>ready</span>",
    );
  });

  it("passes client references through without invoking them", () => {
    const reference = Object.freeze({
      $$typeof: Symbol.for("react.client.reference"),
    });
    const components = { Client: reference as unknown as ServerComponent };
    const spec = specWith({
      root: {
        type: "Client",
        props: {
          title: { $state: "/title" },
          meta: { $state: "/meta" },
        },
      },
    });
    const tree = renderSpec(spec, {
      components,
      state: { title: "Hi", meta: { ok: true } },
    }) as ReactElement<{ props: Record<string, unknown> }>;
    expect(tree.type).toBe(reference);
    expect(Object.getPrototypeOf(tree.props)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(tree.props.props)).toBe(Object.prototype);
    expect("children" in tree.props).toBe(false);
    expect("slots" in tree.props).toBe(false);
    expect(containsFunction(tree.props)).toBe(false);
  });

  it("throws StaticEvalError for invalid components, props, and specs", () => {
    const codeOf = (spec: Spec, options: Parameters<typeof renderSpec>[1]) =>
      errorFrom(() => renderSpec(spec, options)).code;
    expect(codeOf(single("Missing"), { components: serverComponents })).toBe(
      "unknown_component",
    );
    expect(
      codeOf(single("Text", { text: 42 }), {
        components: serverComponents,
        catalog,
      }),
    ).toBe("invalid_props");
    expect(
      codeOf(
        single("Text", { text: "x" }, { on: { press: { action: "noop" } } }),
        { components: serverComponents },
      ),
    ).toBe("client_feature");
    expect(
      codeOf(specWith({}, "missing"), { components: serverComponents }),
    ).toBe("invalid_spec");
  });

  it("renders onError fallbacks and drops null results", () => {
    const spec = specWith({
      root: element("List", {}, { children: ["good", "bad"] }),
      good: element("Text", { text: "kept" }),
      bad: element("Missing"),
    });
    const options = { components: serverComponents };
    expect(
      renderToStaticMarkup(
        renderSpec(spec, { ...options, onError: () => <i>missing</i> }),
      ),
    ).toBe("<ul><span>kept</span><i>missing</i></ul>");
    expect(
      renderToStaticMarkup(
        renderSpec(spec, { ...options, onError: () => null }),
      ),
    ).toBe("<ul><span>kept</span></ul>");
  });

  it("strips client features into static HTML", () => {
    const spec = single(
      "Text",
      { text: "static" },
      { on: { press: { action: "noop" } } },
    );
    expect(
      renderToStaticMarkup(
        renderSpec(spec, {
          components: serverComponents,
          clientFeatures: "strip",
        }),
      ),
    ).toBe("<span>static</span>");
  });

  it("passes element identity and repeat index to components", () => {
    const seen: ServerElementInfo[] = [];
    const Probe = ({ element: info }: ServerComponentProps) => {
      seen.push(info);
      return <i>{`${info.type}:${info.key}:${info.repeatIndex ?? "-"}`}</i>;
    };
    const spec = specWith({
      root: element("List", {}, { children: ["top", "item"] }),
      top: element("Probe"),
      item: element(
        "List",
        {},
        {
          repeat: { statePath: "/rows", key: "id" },
          visible: [{ $item: "keep", eq: true }],
          children: ["probe"],
        },
      ),
      probe: element("Probe"),
    });
    const html = renderToStaticMarkup(
      renderSpec(spec, {
        components: {
          List: ({ children }: ServerComponentProps) => <ul>{children}</ul>,
          Probe,
        },
        state: {
          rows: [
            { id: "a", keep: true },
            { id: "b", keep: false },
            { id: "c", keep: true },
          ],
        },
      }),
    );
    expect(html).toBe(
      "<ul><i>Probe:top:-</i><ul><i>Probe:probe:0</i><i>Probe:probe:2</i></ul></ul>",
    );
    expect(seen.map((info) => info.repeatIndex)).toEqual([undefined, 0, 2]);
    expect("repeatIndex" in seen[0]!).toBe(false);
  });

  it("loads the built server entries under react-server conditions", () => {
    const root = process.cwd();
    const esm = pathToFileURL(
      join(root, "packages/react/dist/server.mjs"),
    ).href;
    const cjs = join(root, "packages/react/dist/server.js");
    const script = `const assert = require("node:assert"); (async () => { const esm = await import(${JSON.stringify(esm)}); const cjs = require(${JSON.stringify(cjs)}); for (const mod of [esm, cjs]) { assert.equal(typeof mod.renderSpec, "function"); assert.equal(typeof mod.ServerRenderer, "function"); } })().catch((error) => { console.error(error); process.exit(1); });`;
    execFileSync(
      process.execPath,
      ["--conditions=react-server", "-e", script],
      { cwd: root },
    );
  });
});

it("renders on the server without reading a browser-only store snapshot", () => {
  const html = renderToStaticMarkup(
    <JSONUIProvider
      registry={{ Name: ({ element }) => <b>{String(element.props.name)}</b> }}
      store={{
        ...createStateStore({}),
        getSnapshot: () => {
          throw new Error("window is not defined");
        },
        getServerSnapshot: () => ({ name: "Ada" }),
      }}
    >
      <Renderer
        spec={{
          root: "a",
          elements: {
            a: { type: "Name", props: { name: { $state: "/name" } } },
          },
        }}
        registry={{
          Name: ({ element }) => <b>{String(element.props.name)}</b>,
        }}
      />
    </JSONUIProvider>,
  );
  expect(html).toBe("<b>Ada</b>");
});
