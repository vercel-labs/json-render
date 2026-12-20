import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  evaluateStaticSpec,
  StaticEvalError,
  toServerElementInfo,
  type ResolvedNode,
  type StaticEvalCatalog,
  type StaticEvalIssue,
  type StaticEvalOptions,
  type StaticEvalResult,
} from "./static-eval";
import type { Spec, StateModel, UIElement, VisibilityCondition } from "./types";

type Render = Extract<ResolvedNode, { status: "render" }>;
type Ok = Extract<StaticEvalResult, { status: "ok" }>;

const e = (
  type: string,
  props: Record<string, unknown> = {},
  children?: string[],
): UIElement => ({ type, props, ...(children ? { children } : {}) });

const x = (
  type: string,
  props: Record<string, unknown>,
  extra: Partial<UIElement>,
): UIElement => ({ type, props, ...extra });

const s = (
  elements: Record<string, UIElement>,
  state?: StateModel,
  root = "root",
): Spec => ({ root, elements, ...(state === undefined ? {} : { state }) });

function run(spec: Spec, options?: StaticEvalOptions): Ok {
  const result = evaluateStaticSpec(spec, options);
  if (result.status !== "ok") throw new Error(result.issue.code);
  return result;
}

function node(value: ResolvedNode | null | undefined): Render {
  if (!value || value.status !== "render") throw new Error("expected render");
  return value;
}

function err(value: ResolvedNode | null | undefined): StaticEvalIssue {
  if (!value || value.status !== "error") throw new Error("expected error");
  return value.issue;
}

const kids = (value: ResolvedNode | null | undefined) =>
  node(value).children ?? [];

function fatal(spec: Spec, options?: StaticEvalOptions): StaticEvalIssue {
  const result = evaluateStaticSpec(spec, options);
  if (result.status !== "fatal") throw new Error("expected fatal");
  return result.issue;
}

describe("evaluateStaticSpec", () => {
  it("resolves props, children, and merged state", () => {
    const { root } = run(
      s(
        {
          root: e("Card", { title: { $template: "Hi ${/user/name}" } }, [
            "text",
          ]),
          text: e("Text", { value: { $state: "/user/name" } }),
        },
        { user: { name: "Ada" } },
      ),
      { state: { user: { name: "Grace" } } },
    );
    expect(node(root).props).toEqual({ title: "Hi Grace" });
    expect(Object.getPrototypeOf(node(root).props)).toBe(Object.prototype);
    expect(node(kids(root)[0]).props).toEqual({ value: "Grace" });
  });

  it("drops hidden children and returns null for a hidden root", () => {
    const hidden = run(
      s({
        root: e("Card", {}, ["a", "b"]),
        a: e("Text"),
        b: x("Text", {}, { visible: false }),
      }),
    );
    expect(kids(hidden.root).map((kid) => node(kid).elementKey)).toEqual(["a"]);
    expect(run(s({ root: x("Text", {}, { visible: false }) })).root).toBeNull();
  });

  it("keeps original index when a repeat filter removes row 0", () => {
    const list = node(
      run(
        s(
          {
            list: x(
              "List",
              {},
              {
                repeat: { statePath: "/rows", key: "id" },
                visible: [{ $item: "keep", eq: true }],
                children: ["row"],
              },
            ),
            row: e("Text", { id: { $item: "id" }, index: { $index: true } }),
          },
          {
            rows: [
              { id: "a", keep: false },
              { id: "b", keep: true },
            ],
          },
          "list",
        ),
      ).root,
    );
    expect(list.children).toHaveLength(1);
    expect(node(list.children?.[0])).toMatchObject({
      repeatIndex: 1,
      props: { id: "b", index: 1 },
    });
  });

  it("produces unique keys for colon ids and duplicate repeat keys", () => {
    const list = node(
      run(
        s(
          {
            list: x(
              "List",
              {},
              {
                repeat: { statePath: "/rows", key: "id" },
                children: ["row", "row"],
              },
            ),
            row: e("Text"),
          },
          {
            rows: [{ id: "a:b" }, { id: "a" }, { id: "same" }, { id: "same" }],
          },
          "list",
        ),
      ).root,
    );
    const keys = kids(list).map((kid) => kid.key);
    expect(keys).toHaveLength(8);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("evaluates slots in the enclosing scope, not the inner repeat scope", () => {
    const root = node(
      run(
        s(
          {
            groups: x(
              "Group",
              {},
              {
                repeat: { statePath: "/groups" },
                children: ["card"],
              },
            ),
            card: x(
              "Card",
              {},
              {
                repeat: { statePath: { $item: "subs" } },
                slots: { header: ["label"] },
                children: ["row"],
              },
            ),
            label: e("Text", {
              group: { $item: "name" },
              index: { $index: true },
            }),
            row: e("Text", { id: { $item: "id" } }),
          },
          { groups: [{ name: "G", subs: [{ id: 1 }] }] },
          "groups",
        ),
      ).root,
    );
    const card = node(kids(root)[0]);
    expect(Object.getPrototypeOf(card.slots)).toBe(Object.prototype);
    expect(node(card.slots?.header?.[0]).props).toEqual({
      group: "G",
      index: 0,
    });
    expect(node(kids(card)[0]).props).toEqual({ id: 1 });
  });

  it("validates catalog props, slots, and async schemas", () => {
    const catalog: StaticEvalCatalog = {
      data: {
        components: {
          Root: { props: z.object({}), slots: ["header"] },
          Text: { props: z.object({ value: z.string() }) },
          Async: {
            props: z.object({ value: z.string().refine(async () => true) }),
          },
        },
      },
    };
    const valid = run(
      s({
        root: x(
          "Root",
          {},
          { slots: { header: ["text"] }, children: ["text"] },
        ),
        text: e("Text", { value: "ok" }),
      }),
      { catalog },
    );
    expect(node(valid.root).slots?.header).toHaveLength(1);

    const bad = run(
      s({ root: e("Root", {}, ["text"]), text: e("Text", { value: 1 }) }),
      { catalog },
    );
    expect(err(kids(bad.root)[0]).code).toBe("invalid_props");

    const async = run(
      s({
        root: e("Root", {}, ["async", "good"]),
        async: e("Async", { value: "x" }),
        good: e("Text", { value: "ok" }),
      }),
      { catalog },
    );
    expect(err(kids(async.root)[0]).code).toBe("invalid_props");
    expect(node(kids(async.root)[1]).props).toEqual({ value: "ok" });

    for (const slotName of ["default", "footer"]) {
      const slots = run(
        s({ root: x("Root", {}, { slots: { [slotName]: [] } }) }),
        { catalog },
      );
      expect(err(slots.root).code).toBe("invalid_slot");
    }
  });

  it("rejects unknown components before resolving props", () => {
    const spec = s({ root: e("Card", { value: { $computed: "missing" } }) });
    const byPredicate = run(spec, { hasComponent: (type) => type === "Text" });
    expect(err(byPredicate.root).code).toBe("unknown_component");
    const byCatalog = run(spec, {
      catalog: { data: { components: { Text: { props: z.object({}) } } } },
    });
    expect(err(byCatalog.root).code).toBe("unknown_component");
  });

  it("reports unsafe keys and deep expressions locally", () => {
    const nestedProto = JSON.parse('{"a":{"b":{"__proto__":{}}}}');
    let deep: unknown = { leaf: true };
    for (let index = 0; index < 70; index += 1) deep = { a: deep };
    const result = run(
      s({
        root: e("Card", {}, ["unsafe", "deep", "visibleUnsafe", "good"]),
        unsafe: e("Text", nestedProto),
        deep: e("Text", deep as Record<string, unknown>),
        visibleUnsafe: x(
          "Text",
          {},
          {
            visible: { $value: JSON.parse('{"__proto__":{}}') },
          },
        ),
        good: e("Text", { ok: true }),
      }),
      { maxDepth: 2 },
    );
    const nodes = kids(result.root);
    expect(
      nodes.map((item) =>
        item.status === "error" ? item.issue.code : item.status,
      ),
    ).toEqual([
      "unsafe_prop_key",
      "resolution_failed",
      "unsafe_prop_key",
      "render",
    ]);
  });

  it("errors on client features or strips them", () => {
    const spec = s(
      { root: e("Text", { value: { $bindState: "/name" } }) },
      { name: "Ada" },
    );
    expect(err(run(spec).root).code).toBe("client_feature");
    const stripped = run(spec, { clientFeatures: "strip" });
    expect(node(stripped.root).props).toEqual({ value: "Ada" });
    expect(stripped.warnings).toEqual([
      expect.objectContaining({ code: "client_feature", elementKey: "root" }),
    ]);
    const handlers = run(s({ root: x("Button", {}, { on: { press: [] } }) }));
    expect(err(handlers.root).code).toBe("client_feature");
  });

  it("reports missing elements and invalid specs", () => {
    const missing = run(s({ root: e("Card", {}, ["gone"]) }));
    expect(err(kids(missing.root)[0]).code).toBe("missing_element");
    for (const bad of [
      null,
      { elements: {} },
      { root: "", elements: {} },
      { root: "root", elements: {} },
      { root: "root", elements: [] },
    ]) {
      expect(fatal(bad as unknown as Spec).code).toBe("invalid_spec");
    }
  });

  it("reports repeat scope and array errors", () => {
    const outside = run(
      s({ root: x("List", {}, { repeat: { statePath: { $item: "subs" } } }) }),
    );
    expect(err(outside.root).code).toBe("repeat_outside_scope");
    const notArray = run(
      s(
        { root: x("List", {}, { repeat: { statePath: "/items" } }) },
        {
          items: "nope",
        },
      ),
    );
    expect(err(notArray.root).code).toBe("invalid_repeat");
    for (const state of [{}, { items: null }]) {
      const absent = run(
        s(
          {
            root: x(
              "List",
              {},
              { repeat: { statePath: "/items" }, children: ["item"] },
            ),
            item: e("Text", { text: { $item: "name" } }),
          },
          state,
        ),
      );
      expect(node(absent.root).children).toEqual([]);
    }
  });

  it("keeps malformed nodes local without crashing valid siblings", () => {
    const malformed = (badNode: UIElement) =>
      run(
        s(
          {
            root: e("Card", {}, ["bad", "good"]),
            bad: badNode,
            good: e("Text", { ok: true }),
          },
          { items: [{}] },
        ),
      );
    for (const props of [null, "nope", []]) {
      const nodes = kids(
        malformed(e("Text", props as unknown as Record<string, unknown>)).root,
      );
      expect(err(nodes[0]).code).toBe("invalid_props");
      expect(node(nodes[1]).props).toEqual({ ok: true });
    }
    const cases: Array<[UIElement, string]> = [
      [e("Text", {}, "nope" as unknown as string[]), "invalid_spec"],
      [
        x(
          "Text",
          {},
          { slots: { header: "nope" } as unknown as Record<string, string[]> },
        ),
        "invalid_slot",
      ],
      [
        x(
          "Text",
          {},
          {
            repeat: { statePath: "/items" },
            visible: { $and: null } as unknown as VisibilityCondition,
          },
        ),
        "resolution_failed",
      ],
    ];
    for (const [badNode, code] of cases) {
      const nodes = kids(malformed(badNode).root);
      expect(err(nodes[0]).code).toBe(code);
      expect(node(nodes[1]).props).toEqual({ ok: true });
    }
  });

  it("handles shared, cyclic, and exponential DAGs", () => {
    const shared = run(
      s({
        root: e("Card", {}, ["a", "b"]),
        a: e("Card", {}, ["leaf"]),
        b: e("Card", {}, ["leaf"]),
        leaf: e("Text"),
      }),
    );
    expect(node(kids(node(kids(shared.root)[0]))[0]).elementKey).toBe("leaf");

    const cyclic = run(s({ root: e("Card", {}, ["root"]) }));
    const cycle = err(kids(cyclic.root)[0]);
    expect(cycle.code).toBe("cycle");
    expect(cycle.path).toBe("root/root");

    const elements: Record<string, UIElement> = {};
    for (let index = 0; index < 6; index += 1) {
      elements[`n${index}`] = e("Card", {}, [`n${index + 1}`, `n${index + 1}`]);
      if (index === 5) elements.n5 = e("Card");
    }
    expect(fatal({ root: "n0", elements }, { maxNodes: 20 }).code).toBe(
      "limit",
    );
  });

  it("normalizes non-finite and sub-one limits", () => {
    const spec = s(
      {
        a: e("Card", {}, ["b"]),
        b: e("Card", {}, ["c"]),
        c: e("Text"),
      },
      undefined,
      "a",
    );
    for (const options of [
      { maxDepth: 0, maxNodes: 0 },
      { maxDepth: -1, maxNodes: -1 },
      { maxDepth: Infinity, maxNodes: Infinity },
      { maxDepth: Number.NaN, maxNodes: Number.NaN },
    ]) {
      const a = node(run(spec, options).root);
      const b = node(kids(a)[0]);
      expect(node(kids(b)[0]).elementKey).toBe("c");
    }
  });

  it("fails when a repeated literal array exceeds maxValues", () => {
    const wide = Array.from({ length: 500 }, (_, index) => index);
    const rows = Array.from({ length: 300 }, (_, index) => ({ index }));
    const issue = fatal(
      s(
        {
          list: x(
            "List",
            {},
            {
              repeat: { statePath: "/rows" },
              children: ["row"],
            },
          ),
          row: e("Text", { values: wide }),
        },
        { rows },
        "list",
      ),
      { maxValues: 5000 },
    );
    expect(issue.code).toBe("limit");
  });

  it("fails when a repeated $state array exceeds maxValues", () => {
    const wide = Array.from({ length: 500 }, (_, index) => index);
    const rows = Array.from({ length: 300 }, (_, index) => ({ index }));
    const issue = fatal(
      s(
        {
          list: x(
            "List",
            {},
            {
              repeat: { statePath: "/rows" },
              children: ["row"],
            },
          ),
          row: e("Text", { values: { $state: "/wide" } }),
        },
        { rows, wide },
        "list",
      ),
      { maxValues: 5000 },
    );
    expect(issue.code).toBe("limit");
  });

  it("rejects elements with too many named slots", () => {
    const slots: Record<string, string[]> = {};
    for (let index = 0; index < 65; index += 1) slots[`slot${index}`] = [];
    const result = run(s({ root: x("Card", {}, { slots }) }));
    expect(err(result.root).code).toBe("invalid_slot");
  });

  it("charges the node budget for empty named slots", () => {
    const slots: Record<string, string[]> = {};
    for (let index = 0; index < 10; index += 1) slots[`slot${index}`] = [];
    const issue = fatal(s({ root: x("Card", {}, { slots }) }), { maxNodes: 5 });
    expect(issue.code).toBe("limit");
  });

  it("accepts catalog entries without props and reports nodeCount", () => {
    const catalog: StaticEvalCatalog = { data: { components: { Slot: {} } } };
    const result = run(s({ root: e("Slot", { label: "ok" }) }), { catalog });
    expect(node(result.root).props).toEqual({ label: "ok" });
    expect(result.nodeCount).toBe(1);
  });

  it("charges maxValues for wide arrays inside repeat visibility filters", () => {
    const wide = Array.from({ length: 500 }, (_, i) => i);
    const items = Array.from({ length: 300 }, (_, i) => ({ id: i, ok: true }));
    const spec = s(
      {
        root: x(
          "List",
          {},
          {
            repeat: { statePath: "/items", key: "id" },
            visible: [
              {
                $item: "ok",
                eq: { $cond: { $item: "ok" }, $then: wide, $else: false },
              },
            ],
            children: ["row"],
          },
        ),
        row: e("Text", { label: "x" }),
      },
      { items },
    );
    const result = evaluateStaticSpec(spec, { maxValues: 5_000 });
    expect(result.status).toBe("fatal");
    if (result.status === "fatal") expect(result.issue.code).toBe("limit");
  });
});

describe("static evaluation budgets", () => {
  it("rejects template amplification across shared elements", () => {
    const text = "a".repeat(8_192);
    const elements: Record<string, UIElement> = {
      root: e(
        "Card",
        {},
        Array.from({ length: 200 }, () => "shared"),
      ),
      shared: e("Text", {
        value: {
          $template: Array.from({ length: 32 }, () => "${/text}").join(""),
        },
      }),
    };
    const issue = fatal(s(elements, { text }), { maxTextChars: 1_000_000 });
    expect(issue.code).toBe("limit");
    expect(issue.message).toMatch(/expanded text/i);
  });

  it("counts raw spec strings against the text budget", () => {
    const elements: Record<string, UIElement> = {
      root: e("Card", {}, ["shared", "shared", "shared", "shared"]),
      shared: e("Text", { label: "x".repeat(1_000) }),
    };
    expect(fatal(s(elements), { maxTextChars: 3_000 }).code).toBe("limit");
  });

  it("validates a repeated hidden element's children once", () => {
    const elements: Record<string, UIElement> = {
      root: e(
        "Card",
        {},
        Array.from({ length: 5_000 }, () => "hidden"),
      ),
      hidden: x(
        "Card",
        {},
        {
          visible: false,
          children: Array.from(
            { length: 50_000 },
            (_value, index) => `leaf${index % 16}`,
          ),
        },
      ),
    };
    for (let index = 0; index < 16; index += 1) {
      elements[`leaf${index}`] = e("Text");
    }
    const started = performance.now();
    const result = run(s(elements));
    const elapsed = performance.now() - started;
    expect(result.nodeCount).toBe(5_001);
    expect(node(result.root).children).toEqual([]);
    expect(elapsed).toBeLessThan(2_000);
  });

  it("charges child array entries before scanning them", () => {
    const elements: Record<string, UIElement> = {
      root: x(
        "Card",
        {},
        {
          children: Array.from({ length: 5_000 }, () => "leaf"),
        },
      ),
      leaf: e("Text"),
    };
    expect(fatal(s(elements), { maxValues: 1_000 }).code).toBe("limit");
  });

  it("charges child references against the text budget", () => {
    const leaf = `leaf${"x".repeat(300)}`;
    const elements: Record<string, UIElement> = {
      root: e("Card", {}, [leaf, leaf]),
      [leaf]: e("Text"),
    };
    expect(fatal(s(elements), { maxTextChars: 400 }).code).toBe("limit");
  });

  it("charges slot names and slot references against the text budget", () => {
    const leaf = `leaf${"z".repeat(300)}`;
    const slotName = `body${"y".repeat(300)}`;
    const elements: Record<string, UIElement> = {
      root: x("Card", {}, { slots: { [slotName]: [leaf] } }),
      [leaf]: e("Text"),
    };
    expect(fatal(s(elements), { maxTextChars: 400 }).code).toBe("limit");
  });

  it("charges generated repeat keys read from state before serializing them", () => {
    const itemKey = "k".repeat(400);
    const elements: Record<string, UIElement> = {
      root: x(
        "Card",
        {},
        {
          repeat: { statePath: "/rows", key: "id" },
          children: ["row"],
        },
      ),
      row: e("Text"),
    };
    const spec = s(elements, { rows: [{ id: itemKey }] });
    expect(fatal(spec, { maxTextChars: 1_000 }).code).toBe("limit");
    expect(run(spec, { maxTextChars: 4_000 }).nodeCount).toBe(3);
  });

  it("charges a generated child key as one string against the per-string cap", () => {
    const elements: Record<string, UIElement> = {
      root: e("Card", {}, ["k"]),
      k: e("Text"),
    };
    const spec = s(elements);
    // The key reads `[0,"k"]`: 12 characters once its quotes, comma, and
    // brackets count, so a cap of 11 rejects it even though each part is under
    // the cap on its own.
    expect(fatal(spec, { maxStringLength: 11 }).code).toBe("limit");
    expect(run(spec, { maxStringLength: 12 }).nodeCount).toBe(2);
  });

  it("charges every part of a generated slot key against one per-string cap", () => {
    const slotName = "s".repeat(10);
    const childKey = "k".repeat(10);
    const elements: Record<string, UIElement> = {
      root: x("Card", {}, { slots: { [slotName]: [childKey] } }),
      [childKey]: e("Text"),
    };
    const spec = s(elements);
    // Brackets, both escaped strings, the index, and two commas: 129 characters
    // for one key, so the cap applies to the whole key rather than to each part.
    expect(fatal(spec, { maxStringLength: 128 }).code).toBe("limit");
    const ok = run(spec, { maxStringLength: 129 });
    expect(node(ok.root).slots?.[slotName]).toHaveLength(1);
  });

  it("rejects an oversized slot map without enumerating every key", () => {
    const slots: Record<string, string[]> = {};
    for (let index = 0; index < 5_000; index += 1) {
      slots[`slot${index}`] = ["leaf"];
    }
    const elements: Record<string, UIElement> = {
      root: x("Card", {}, { slots }),
      leaf: e("Text"),
    };
    const started = performance.now();
    const issue = err(run(s(elements)).root);
    expect(issue.code).toBe("invalid_slot");
    expect(issue.message).toMatch(/Too many slots/);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("StaticEvalError", () => {
  it("copies the issue and forwards the cause", () => {
    const cause = new Error("boom");
    const data: StaticEvalIssue = {
      code: "resolution_failed",
      message: "failed",
      elementKey: "a",
      elementType: "Text",
      path: "root/a",
      cause,
    };
    const error = new StaticEvalError(data);
    expect(error.name).toBe("StaticEvalError");
    expect(error).toMatchObject(data);
    expect(error.cause).toBe(cause);
  });
});

describe("toServerElementInfo", () => {
  it("omits repeatIndex for non-repeat nodes", () => {
    const root = node(run(s({ root: e("Text") })).root);
    const info = toServerElementInfo(root);
    expect(info).toEqual({ key: root.elementKey, type: "Text" });
    expect("repeatIndex" in info).toBe(false);
  });

  it("keeps the original repeatIndex through a filtered repeat", () => {
    const list = node(
      run(
        s(
          {
            list: x(
              "List",
              {},
              {
                repeat: { statePath: "/rows", key: "id" },
                visible: [{ $item: "keep", eq: true }],
                children: ["row"],
              },
            ),
            row: e("Text"),
          },
          {
            rows: [
              { id: "a", keep: false },
              { id: "b", keep: true },
            ],
          },
          "list",
        ),
      ).root,
    );
    const row = node(list.children?.[0]);
    const info = toServerElementInfo(row);
    expect(info).toEqual({ key: row.elementKey, type: "Text", repeatIndex: 1 });
    expect(JSON.parse(JSON.stringify(info))).toEqual(info);
  });
});
