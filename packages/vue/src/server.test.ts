import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { defineComponent, h, type PropType, type VNodeChild } from "vue";
import { renderToString } from "vue/server-renderer";
import {
  defineCatalog,
  defineDirective,
  resolvePropValue,
  StaticEvalError,
  type Spec,
  type UIElement,
} from "@json-render/core";
import { z } from "zod";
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

const Layout: ServerComponent<{ title: string }> = defineComponent({
  props: {
    props: { type: Object as PropType<{ title: string }>, required: true },
  },
  setup:
    (p, { slots }) =>
    () =>
      h("section", [
        h("h1", null, String(p.props.title)),
        h("header", null, slots.header?.()),
        h("main", null, slots.default?.()),
      ]),
});

const serverComponents = {
  Layout,
  Text: (p) => h("span", null, String(p.props.text)),
  List: (p, { slots }) => h("ul", null, slots.default?.()),
  Item: (p) => h("li", null, `${p.props.index}:${p.props.name}`),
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
): Spec => ({
  root,
  elements,
});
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

const options = {
  components: serverComponents,
  catalog,
  state,
  functions,
  directives,
};

function render(node: VNodeChild): Promise<string> {
  return renderToString(h("div", node == null ? [] : [node]));
}

function errorFrom(run: () => unknown): StaticEvalError {
  try {
    run();
  } catch (error) {
    return error as StaticEvalError;
  }
  throw new Error("expected renderSpec to throw");
}

describe("server renderer", () => {
  it("renders expressions, filters, slots, and directives", async () => {
    const expected =
      "<section><h1>Hello Ada</h1><header><span>ADA</span></header><main><span>Ada</span><span>Premium Ada</span><span>5</span><ul><li>0:Ship</li><li>2:Test</li></ul></main></section>";
    expect(
      await renderToString(h(ServerRenderer, { spec: paritySpec, ...options })),
    ).toBe(expected);
    expect(await render(renderSpec(paritySpec, options))).toBe(
      `<div>${expected}</div>`,
    );
    expect(expected).toContain("Premium Ada");
    expect(expected).not.toContain("Rest");
  });

  it("throws StaticEvalError for invalid components, props, and specs", () => {
    const codeOf = (spec: Spec, runOptions: Parameters<typeof renderSpec>[1]) =>
      errorFrom(() => renderSpec(spec, runOptions)).code;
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
    expect(() =>
      renderSpec(single("Missing"), { components: serverComponents }),
    ).toThrow(StaticEvalError);
  });

  it("renders onError fallbacks and drops null results", async () => {
    const spec = specWith({
      root: element("List", {}, { children: ["good", "bad"] }),
      good: element("Text", { text: "kept" }),
      bad: element("Missing"),
    });
    const fallback = await render(
      renderSpec(spec, { ...options, onError: () => h("i", "missing") }),
    );
    expect(fallback).toContain("<span>kept</span>");
    expect(fallback).toContain("<i>missing</i>");
    expect(
      await render(renderSpec(spec, { ...options, onError: () => null })),
    ).toBe("<div><ul><span>kept</span><!----></ul></div>");
    expect(
      renderSpec(single("Missing"), {
        components: serverComponents,
        onError: () => null,
      }),
    ).toBeNull();
  });

  it("passes element identity and repeat index to components", async () => {
    const seen: ServerElementInfo[] = [];
    const Probe = (p: ServerComponentProps) => {
      seen.push(p.element);
      return h(
        "i",
        `${p.element.type}:${p.element.key}:${p.element.repeatIndex ?? "-"}`,
      );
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
    const html = await render(
      renderSpec(spec, {
        components: { List: serverComponents.List, Probe },
        state: {
          rows: [
            { id: "a", keep: true },
            { id: "b", keep: false },
            { id: "c", keep: true },
          ],
        },
      }),
    );
    expect(html).toContain("<i>Probe:top:-</i>");
    expect(html).toContain("<i>Probe:probe:0</i>");
    expect(html).toContain("<i>Probe:probe:2</i>");
    expect(seen.map((info) => info.repeatIndex)).toEqual([undefined, 0, 2]);
    expect("repeatIndex" in seen[0]!).toBe(false);
  });

  it("strips client features into static output", async () => {
    const spec = single(
      "Text",
      { text: "static" },
      { on: { press: { action: "noop" } } },
    );
    expect(
      await render(renderSpec(spec, { ...options, clientFeatures: "strip" })),
    ).toBe("<div><span>static</span></div>");
  });

  it("rejects forged VNode, markerless VNode, innerHTML, and function props without a catalog", () => {
    const payloads: unknown[] = [
      {
        __v_isVNode: true,
        type: "script",
        props: null,
        children: "alert(1)",
        shapeFlag: 9,
      },
      [
        {
          type: "script",
          props: null,
          children: "alert(1)",
          shapeFlag: 9,
        },
      ],
      [{ type: "script", props: null, children: "alert(1)" }],
      { innerHTML: "<script>alert(1)</script>" },
      [{ innerHTML: "<script>alert(1)</script>" }],
    ];
    for (const payload of payloads) {
      expect(
        errorFrom(() =>
          renderSpec(single("Text", { text: payload }), {
            components: serverComponents,
          }),
        ).code,
      ).toBe("invalid_props");
      expect(
        errorFrom(() =>
          renderSpec(single("Text", { text: { $state: "/evil" } }), {
            components: serverComponents,
            state: { evil: payload },
          }),
        ).code,
      ).toBe("invalid_props");
    }
    expect(
      errorFrom(() =>
        renderSpec(single("Text", { text: { $computed: "makeFn" } }), {
          components: serverComponents,
          functions: { makeFn: () => () => "x" },
        }),
      ).code,
    ).toBe("invalid_props");
  });

  it("loads the built server entries in plain Node", () => {
    const root = process.cwd();
    const esm = pathToFileURL(join(root, "packages/vue/dist/server.mjs")).href;
    const cjs = join(root, "packages/vue/dist/server.js");
    const script = `const assert = require("node:assert"); (async () => { const esm = await import(${JSON.stringify(esm)}); const cjs = require(${JSON.stringify(cjs)}); for (const mod of [esm, cjs]) { assert.equal(typeof mod.renderSpec, "function"); assert.ok(mod.ServerRenderer && typeof mod.ServerRenderer === "object"); } })().catch((error) => { console.error(error); process.exit(1); });`;
    execFileSync(process.execPath, ["-e", script], { cwd: root });
  });
});
