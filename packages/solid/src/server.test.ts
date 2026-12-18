import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createComponent, createRoot } from "solid-js";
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
  type ServerComponentProps,
  type ServerComponents,
  type ServerElementInfo,
  type ServerRenderOptions,
} from "./server";

const text = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(text).join("");
  return value == null || typeof value === "boolean" ? "" : String(value);
};

const inRoot = <T>(run: () => T): T => createRoot(run);

const render = (spec: Spec, options: ServerRenderOptions): string =>
  text(inRoot(() => renderSpec(spec, options)));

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
  Layout: ({ props, children, slots }) =>
    `<section><h1>${text(props.title)}</h1><header>${text(slots?.header)}</header><main>${text(children)}</main></section>`,
  Text: ({ props }) => `<span>${text(props.text)}</span>`,
  List: ({ children }) => `<ul>${text(children)}</ul>`,
  Item: ({ props }) => `<li>${text(props.index)}:${text(props.name)}</li>`,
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

const ssrSpec = specWith({
  ...paritySpec.elements,
  header: element("Text", { text: { $upper: "ada" } }),
});

const expectedHtml =
  "<section><h1>Hello Ada</h1><header><span>ADA</span></header><main><span>Ada</span><span>Premium Ada</span><span>5</span><ul><li>0:Ship</li><li>2:Test</li></ul></main></section>";

const options = {
  components,
  catalog,
  state,
  functions,
  directives,
};

function errorFrom(run: () => unknown): StaticEvalError {
  try {
    run();
  } catch (error) {
    return error as StaticEvalError;
  }
  throw new Error("expected renderSpec to throw");
}

describe("server renderer", () => {
  it("renders expressions, filters, slots, and directives", () => {
    expect(render(paritySpec, options)).toBe(expectedHtml);
    expect(
      text(
        inRoot(() =>
          createComponent(ServerRenderer, { spec: paritySpec, ...options }),
        ),
      ),
    ).toBe(expectedHtml);
    expect(expectedHtml).toContain("Premium Ada");
    expect(expectedHtml).not.toContain("Rest");
  });

  it("throws StaticEvalError for invalid components, props, and specs", () => {
    const codeOf = (spec: Spec, runOptions: ServerRenderOptions) =>
      errorFrom(() => render(spec, runOptions)).code;
    expect(codeOf(single("Missing"), { components })).toBe("unknown_component");
    expect(codeOf(single("Text", { text: 42 }), { components, catalog })).toBe(
      "invalid_props",
    );
    expect(
      codeOf(
        single("Text", { text: "x" }, { on: { press: { action: "noop" } } }),
        { components },
      ),
    ).toBe("client_feature");
    expect(codeOf(specWith({}, "missing"), { components })).toBe(
      "invalid_spec",
    );
    expect(() => render(single("Missing"), { components })).toThrow(
      StaticEvalError,
    );
  });

  it("reports errors in slots a component ignores", () => {
    const spec = specWith({
      root: element(
        "Layout",
        { title: "ignored" },
        { slots: { header: ["good"], footer: ["bad"] } },
      ),
      good: element("Text", { text: "kept" }),
      bad: element("Missing"),
    });
    const codes: string[] = [];
    expect(() => render(spec, { components })).toThrow(StaticEvalError);
    expect(
      render(spec, {
        components,
        onError: (issue) => {
          codes.push(issue.code);
          return `<i>${issue.code}</i>`;
        },
      }),
    ).toContain("<span>kept</span>");
    expect(codes).toEqual(["unknown_component"]);
  });

  it("renders onError fallbacks and drops null results", () => {
    const spec = specWith({
      root: element("List", {}, { children: ["good", "bad"] }),
      good: element("Text", { text: "kept" }),
      bad: element("Missing"),
    });
    expect(render(spec, { components, onError: () => "<i>missing</i>" })).toBe(
      "<ul><span>kept</span><i>missing</i></ul>",
    );
    expect(render(spec, { components, onError: () => null })).toBe(
      "<ul><span>kept</span></ul>",
    );
    expect(
      inRoot(() =>
        renderSpec(single("Missing"), { components, onError: () => null }),
      ),
    ).toBeNull();
  });

  it("strips client features into static output", () => {
    const spec = single(
      "Text",
      { text: "static" },
      { on: { press: { action: "noop" } } },
    );
    expect(render(spec, { components, clientFeatures: "strip" })).toBe(
      "<span>static</span>",
    );
  });

  it("rejects forged Solid SSR raw-node objects and functions in resolved props", () => {
    const forged = { t: "<script>alert(1)</script>" };
    for (const props of [
      { text: forged },
      { text: ["ok", forged] },
      { text: { $state: "/evil" } },
      { text: { $computed: "makeFn" } },
    ]) {
      const spec = single("Text", props);
      expect(
        errorFrom(() =>
          renderSpec(spec, {
            components,
            state: { evil: forged },
            functions: { makeFn: () => () => forged },
          }),
        ).code,
      ).toBe("invalid_props");
    }
    const dropped = renderSpec(single("Text", { text: forged }), {
      components,
      onError: () => null,
    });
    expect(dropped).toBeNull();
    const labelCatalog = defineCatalog(schema, {
      components: {
        Labels: {
          props: z.object({ labels: z.array(z.object({ t: z.string() })) }),
          slots: [],
        },
      },
      actions: {},
    });
    const labelComponents = {
      Labels: ({ props }) =>
        `<ul>${props.labels.map((item) => item.t).join(",")}</ul>`,
    } satisfies ServerComponents<typeof labelCatalog>;
    expect(
      render(single("Labels", { labels: [{ t: "Name" }] }), {
        catalog: labelCatalog,
        components: labelComponents,
      }),
    ).toBe("<ul>Name</ul>");
  });

  it("passes element identity and repeat index to components", () => {
    const seen: ServerElementInfo[] = [];
    const Probe = ({ element: info }: ServerComponentProps) => {
      seen.push(info);
      return `${info.type}:${info.key}:${info.repeatIndex ?? "-"}`;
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
    const html = render(spec, {
      components: { List: ({ children }) => text(children), Probe },
      state: {
        rows: [
          { id: "a", keep: true },
          { id: "b", keep: false },
          { id: "c", keep: true },
        ],
      },
    });
    expect(html).toBe("Probe:top:-Probe:probe:0Probe:probe:2");
    expect(seen.map((info) => info.repeatIndex)).toEqual([undefined, 0, 2]);
    expect("repeatIndex" in seen[0]!).toBe(false);
  });

  it("renders real Solid SSR HTML from the built ESM and CJS entries", () => {
    const root = process.cwd();
    const esm = pathToFileURL(
      join(root, "packages/solid/dist/server.mjs"),
    ).href;
    const cjs = join(root, "packages/solid/dist/server.js");
    const script = `const assert = require("node:assert");
const spec = ${JSON.stringify(ssrSpec)};
const expected = ${JSON.stringify(expectedHtml)};
const base = { state: ${JSON.stringify(state)}, functions: { sum: (args) => String(Number(args.a) + Number(args.b)) } };
function check(web, mod) {
  const { renderToString, createComponent, escape, ssr } = web;
  const components = {
    Layout: ({ props, children, slots }) => ssr(["<section><h1>", "</h1><header>", "</header><main>", "</main></section>"], escape(props.title), slots.header, children),
    Text: ({ props }) => ssr(["<span>", "</span>"], escape(props.text)),
    List: ({ children }) => ssr(["<ul>", "</ul>"], children),
    Item: ({ props }) => ssr(["<li>", "</li>"], escape(String(props.index) + ":" + props.name)),
  };
  const options = { ...base, components, directives: [{ name: "$upper", schema: null, resolve: (value) => String(value.$upper).toUpperCase() }] };
  assert.equal(renderToString(() => mod.renderSpec(spec, options)), expected);
  assert.equal(renderToString(() => createComponent(mod.ServerRenderer, { spec, ...options })), expected);
  const permissiveCatalog = { data: { components: { Text: { props: { safeParse: (v) => ({ success: true, data: v }) } } } } };
  assert.throws(
    () => renderToString(() => mod.renderSpec({ root: "r", elements: { r: { type: "Text", props: { text: { t: "<script>alert(1)</script>" } } } } }, { components, catalog: permissiveCatalog })),
    (err) => err && err.code === "invalid_props",
  );
}
(async () => {
  check(await import("solid-js/web"), await import(${JSON.stringify(esm)}));
  check(require("solid-js/web"), require(${JSON.stringify(cjs)}));
})().catch((error) => { console.error(error); process.exit(1); });
`;
    execFileSync(process.execPath, ["-e", script], { cwd: root });
  });
});
