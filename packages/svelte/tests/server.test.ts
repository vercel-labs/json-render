// @vitest-environment node
import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { z } from "zod";
import {
  defineCatalog,
  defineDirective,
  resolvePropValue,
  StaticEvalError,
  type Spec,
  type UIElement,
} from "@json-render/core";
import { schema } from "../src/schema.js";
import {
  resolveServerTree,
  ServerRenderer,
  type ServerComponents,
} from "../src/server.js";
import TestServerText from "./fixtures/TestServerText.svelte";
import TestServerItem from "./fixtures/TestServerItem.svelte";
import TestServerList from "./fixtures/TestServerList.svelte";
import TestServerLayout from "./fixtures/TestServerLayout.svelte";
import TestServerError from "./fixtures/TestServerError.svelte";
import TestServerElement from "./fixtures/TestServerElement.svelte";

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

const components = {
  Layout: TestServerLayout,
  Text: TestServerText,
  List: TestServerList,
  Item: TestServerItem,
} satisfies ServerComponents<typeof catalog>;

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

const options = { components, catalog, state, functions, directives };

function serverHtml(spec: Spec, extra: Record<string, unknown> = {}): string {
  const { body } = render(ServerRenderer, {
    props: { spec, ...options, ...extra },
  });
  return body.replace(/<!--[\s\S]*?-->/g, "");
}

function errorFrom(run: () => unknown): StaticEvalError {
  try {
    run();
  } catch (error) {
    return error as StaticEvalError;
  }
  throw new Error("expected a StaticEvalError");
}

describe("server renderer", () => {
  it("renders expressions, filters, slots, and directives on the server", () => {
    const html = serverHtml(paritySpec);
    expect(html).toContain("<header><span>ADA</span></header>");
    expect(html).toContain("Premium Ada");
    expect(html).toContain("<li>0:Ship</li><li>2:Test</li>");
    expect(html).not.toContain("Rest");
  });

  it("throws StaticEvalError for invalid components, props, and specs", () => {
    expect(errorFrom(() => serverHtml(single("Missing"))).code).toBe(
      "unknown_component",
    );
    expect(
      errorFrom(() => serverHtml(single("Text", { text: 42 }), { catalog }))
        .code,
    ).toBe("invalid_props");
    expect(
      errorFrom(() =>
        serverHtml(
          single("Text", { text: "x" }, { on: { press: { action: "noop" } } }),
        ),
      ).code,
    ).toBe("client_feature");
    expect(errorFrom(() => serverHtml(specWith({}, "missing"))).code).toBe(
      "invalid_spec",
    );
  });

  it("renders onError fallbacks, drops null, and reports each error once", () => {
    const spec = specWith({
      root: element("List", {}, { children: ["good", "bad"] }),
      good: element("Text", { text: "kept" }),
      bad: element("Missing"),
    });
    expect(serverHtml(spec, { onError: () => TestServerError })).toContain(
      "<ul><span>kept</span><i>unknown_component</i></ul>",
    );
    expect(serverHtml(spec, { onError: () => null })).toContain(
      "<ul><span>kept</span></ul>",
    );
    let calls = 0;
    resolveServerTree(spec, {
      components,
      onError: () => {
        calls += 1;
        return null;
      },
    });
    expect(calls).toBe(1);
  });

  it("walks ignored slots so nested errors still throw", () => {
    const spec = specWith({
      root: element("Layout", { title: "T" }, { slots: { header: ["bad"] } }),
      bad: element("Missing"),
    });
    expect(() => resolveServerTree(spec, { components })).toThrow(
      StaticEvalError,
    );
    let calls = 0;
    const tree = resolveServerTree(spec, {
      components,
      onError: () => {
        calls += 1;
        return null;
      },
    });
    expect(calls).toBe(1);
    expect(tree?.status).toBe("render");
  });

  it("passes element identity and repeat index to components", () => {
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
    const html = serverHtml(spec, {
      components: { List: TestServerList, Probe: TestServerElement },
      catalog: undefined,
      state: {
        rows: [
          { id: "a", keep: true },
          { id: "b", keep: false },
          { id: "c", keep: true },
        ],
      },
    });
    expect(html).toContain("<i>Probe:top:-:false</i>");
    expect(html).toContain("<i>Probe:probe:0:true</i>");
    expect(html).toContain("<i>Probe:probe:2:true</i>");
  });

  it("strips client features into static HTML", () => {
    const spec = single(
      "Text",
      { text: "static" },
      { on: { press: { action: "noop" } } },
    );
    expect(serverHtml(spec, { clientFeatures: "strip" })).toBe(
      "<span>static</span>",
    );
  });

  it("bounds empty named slots without a catalog", () => {
    const tooMany = Object.fromEntries(
      Array.from({ length: 65 }, (_, i) => [`s${i}`, [] as string[]]),
    );
    expect(
      errorFrom(() =>
        resolveServerTree(
          single("Layout", { title: "x" }, { slots: tooMany }),
          { components },
        ),
      ).code,
    ).toBe("invalid_slot");

    const ten = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`s${i}`, [] as string[]]),
    );
    expect(
      errorFrom(() =>
        resolveServerTree(single("Layout", { title: "x" }, { slots: ten }), {
          components,
          maxNodes: 5,
        }),
      ).code,
    ).toBe("limit");
  });
});
