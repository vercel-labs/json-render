import type { Spec } from "@json-render/core";
import { describe, expect, it } from "vitest";
import type { ActionsElement, CardChild, CardElement } from "chat";
import { CardSpecError, cardToSpec, toCard } from "./index";

const card = (children: CardChild[], extra: Partial<CardElement> = {}) =>
  ({ type: "card", children, ...extra }) as CardElement;

// Every element the chat catalog has, in one spec, so a round trip covers the
// whole conversion in one place.
const full: Spec = {
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: {
        title: "Weekly deploys",
        subtitle: "Oct 27 to Nov 2",
        imageUrl: "https://example.com/header.png",
      },
      children: [
        "section",
        "kpis",
        "table",
        "bar",
        "pie",
        "divider",
        "image",
        "actions",
      ],
    },
    section: {
      type: "Section",
      props: {},
      children: ["bold", "muted", "plain"],
    },
    bold: {
      type: "Text",
      props: { content: "Incident **resolved**", style: "bold" },
      children: [],
    },
    muted: {
      type: "Text",
      props: { content: "Owner: payments", style: "muted" },
      children: [],
    },
    plain: {
      type: "Text",
      props: { content: "Deploys are up 12%" },
      children: [],
    },
    kpis: { type: "Fields", props: {}, children: ["deploys", "failures"] },
    deploys: {
      type: "Field",
      props: { label: "Deploys", value: "1,284" },
      children: [],
    },
    failures: {
      type: "Field",
      props: { label: "Failure rate", value: "2.1%" },
      children: [],
    },
    table: {
      type: "Table",
      props: {
        headers: ["Project", "Deploys"],
        rows: [
          ["web", "412"],
          ["api", "203"],
        ],
        align: ["left", "right"],
        caption: "Deploys per project",
      },
      children: [],
    },
    bar: {
      type: "Chart",
      props: {
        title: "Deploys per day",
        chart: {
          type: "bar",
          categories: ["Mon", "Tue", "Wed"],
          series: [
            { name: "Deploys", values: [180, 210, 195] },
            { name: "Failures", values: [2, 4, 1] },
          ],
          xLabel: "Day",
          yLabel: "Count",
        },
      },
      children: [],
    },
    pie: {
      type: "Chart",
      props: {
        title: "Traffic share",
        chart: {
          type: "pie",
          segments: [
            { label: "Europe", value: 31 },
            { label: "America", value: 46 },
          ],
        },
      },
      children: [],
    },
    divider: { type: "Divider", props: {}, children: [] },
    image: {
      type: "Image",
      props: { url: "https://picsum.photos/600/300", alt: "Deploy preview" },
      children: [],
    },
    actions: {
      type: "Actions",
      props: {},
      children: ["approve", "docs", "environment", "priority"],
    },
    approve: {
      type: "Button",
      props: {
        id: "approve",
        label: "Approve",
        style: "primary",
        value: "approved",
        actionType: "action",
        disabled: false,
        tooltip: "Ship it",
        visibleTo: ["U_APPROVER"],
      },
      children: [],
    },
    docs: {
      type: "LinkButton",
      props: {
        label: "Open runbook",
        url: "https://example.com/runbook",
        style: "default",
        tooltip: "Opens the runbook",
        visibleTo: ["U_APPROVER", "U_ONCALL"],
      },
      children: [],
    },
    environment: {
      type: "Select",
      props: {
        id: "environment",
        label: "Environment",
        options: [
          { label: "Production", value: "production" },
          { label: "Preview", value: "preview", description: "Branch deploy" },
        ],
        initialOption: "production",
        placeholder: "Pick one",
        optional: true,
        dispatchAction: true,
      },
      children: [],
    },
    priority: {
      type: "RadioSelect",
      props: {
        id: "priority",
        label: "Priority",
        options: [
          { label: "Normal", value: "normal" },
          { label: "Urgent", value: "urgent" },
        ],
        initialOption: "normal",
        optional: false,
        dispatchAction: false,
      },
      children: [],
    },
  },
} as Spec;

const byType = (spec: Spec, type: string) =>
  Object.values(spec.elements).filter((element) => element.type === type);

const only = (spec: Spec, type: string) => {
  const [element] = byType(spec, type);
  if (!element) throw new Error(`no ${type} in the spec`);
  return element;
};

describe("cardToSpec", () => {
  it("round trips every standard component back to the same card", () => {
    const original = toCard(full);
    const converted = cardToSpec(original);
    expect(toCard(converted)).toEqual(original);
  });

  it("uses the card catalog component types and deterministic keys", () => {
    const spec = cardToSpec(toCard(full));
    expect(spec.root).toBe("card");
    expect(Object.keys(spec.elements).slice(0, 3)).toEqual([
      "card",
      "el_1",
      "el_2",
    ]);
    expect(spec.elements.card?.props).toEqual({
      title: "Weekly deploys",
      subtitle: "Oct 27 to Nov 2",
      imageUrl: "https://example.com/header.png",
    });
    expect(byType(spec, "Field").map((field) => field.props)).toEqual([
      { label: "Deploys", value: "1,284" },
      { label: "Failure rate", value: "2.1%" },
    ]);
    const button = only(spec, "Button").props;
    expect(button).toEqual({
      id: "approve",
      label: "Approve",
      style: "primary",
      value: "approved",
      actionType: "action",
      disabled: false,
      tooltip: "Ship it",
      visibleTo: ["U_APPROVER"],
    });
    expect(only(spec, "LinkButton").props).toEqual({
      label: "Open runbook",
      url: "https://example.com/runbook",
      style: "default",
      tooltip: "Opens the runbook",
      visibleTo: ["U_APPROVER", "U_ONCALL"],
    });
    expect(only(spec, "Select").props).toEqual({
      id: "environment",
      label: "Environment",
      options: [
        { label: "Production", value: "production" },
        { label: "Preview", value: "preview", description: "Branch deploy" },
      ],
      initialOption: "production",
      placeholder: "Pick one",
      optional: true,
      dispatchAction: true,
    });
    expect(only(spec, "RadioSelect").props).toEqual({
      id: "priority",
      label: "Priority",
      options: [
        { label: "Normal", value: "normal" },
        { label: "Urgent", value: "urgent" },
      ],
      initialOption: "normal",
      optional: false,
      dispatchAction: false,
    });
  });

  it("converts pie segments directly", () => {
    const spec = cardToSpec(toCard(full));
    expect(only(spec, "Chart").props.chart).toBeDefined();
    const pie = byType(spec, "Chart").find(
      (chart) => (chart.props.chart as { type: string }).type === "pie",
    );
    expect(pie?.props).toEqual({
      title: "Traffic share",
      chart: {
        type: "pie",
        segments: [
          { label: "Europe", value: 31 },
          { label: "America", value: 46 },
        ],
      },
    });
  });

  it("lines series data up with the categories order", () => {
    const spec = cardToSpec(
      card([
        {
          type: "chart",
          title: "Deploys per day",
          chart: {
            type: "line",
            categories: ["Mon", "Tue", "Wed"],
            series: [
              {
                name: "Deploys",
                data: [
                  { label: "Wed", value: 9 },
                  { label: "Mon", value: 4 },
                ],
              },
            ],
          },
        },
      ]),
    );

    expect(only(spec, "Chart").props.chart).toEqual({
      type: "line",
      categories: ["Mon", "Tue", "Wed"],
      series: [{ name: "Deploys", values: [4, 0, 9] }],
    });
  });

  it("drops unsafe URLs from the card, image, link button and link", () => {
    const spec = cardToSpec(
      card(
        [
          { type: "image", url: "data:image/png;base64,AAAA", alt: "Pixel" },
          { type: "image", url: "javascript:alert(1)" },
          { type: "link", label: "Docs", url: "data:text/html,<script>" },
          { type: "link", label: "Safe", url: "https://example.com/docs" },
          {
            type: "actions",
            children: [
              {
                type: "link-button",
                label: "Runbook",
                url: "javascript:alert(1)",
              },
              {
                type: "link-button",
                label: "Dashboard",
                url: "https://vercel.com/dashboard",
              },
            ],
          },
        ],
        { imageUrl: "javascript:alert(1)" },
      ),
    );

    const json = JSON.stringify(spec);
    expect(json).not.toContain("javascript:");
    expect(json).not.toContain("data:image");
    expect(json).not.toContain("data:text");
    expect(spec.elements.card?.props.imageUrl).toBeUndefined();
    expect(byType(spec, "Image")).toEqual([]);
    expect(
      byType(spec, "LinkButton").map((button) => button.props.url),
    ).toEqual(["https://vercel.com/dashboard"]);
    expect(byType(spec, "Text").map((text) => text.props.content)).toEqual([
      "Docs",
    ]);
    expect(byType(spec, "Link").map((link) => link.props)).toEqual([
      { label: "Safe", url: "https://example.com/docs" },
    ]);
  });

  it("omits empty containers and card inputs", () => {
    const spec = cardToSpec(
      card([
        { type: "fields", children: [] },
        {
          type: "actions",
          children: [
            {
              type: "text_input",
              id: "note",
              label: "Note",
            } as unknown as ActionsElement["children"][number],
          ],
        },
        { type: "section", children: [] },
        { type: "text", content: "Still here" },
      ]),
    );

    expect(Object.keys(spec.elements)).toEqual(["card", "el_1"]);
    expect(spec.elements.el_1).toEqual({
      type: "Text",
      props: { content: "Still here" },
      children: [],
    });
  });

  it("stops at the element budget", () => {
    const spec = cardToSpec(
      card([
        { type: "text", content: "one" },
        { type: "text", content: "two" },
        { type: "text", content: "three" },
        { type: "divider" },
      ]),
      { maxElements: 3 },
    );

    expect(Object.keys(spec.elements)).toEqual(["card", "el_1", "el_2"]);
    expect(toCard(spec).children.map((child) => child.type)).toEqual([
      "text",
      "text",
    ]);
  });

  it("keeps a section without children out of the budget path", () => {
    const spec = cardToSpec(
      card(
        [
          {
            type: "section",
            children: [
              {
                type: "section",
                children: [{ type: "text", content: "deep" }],
              },
            ],
          },
        ],
        { title: "Nested" },
      ),
      { maxElements: 2 },
    );

    expect(Object.keys(spec.elements)).toEqual(["card"]);
    expect(toCard(spec)).toEqual(card([], { title: "Nested" }));
  });
});

// Every child key an element claims, so a dropped element can never leave a
// dangling reference behind.
const danglingKeys = (spec: Spec) =>
  Object.values(spec.elements)
    .flatMap((element) => element.children ?? [])
    .filter((key) => !spec.elements[key]);

const nest = (depth: number, leaf: unknown) => {
  let node = leaf;
  for (let index = 0; index < depth; index++)
    node = { type: "section", children: [node] };
  return node;
};

describe("cardToSpec input handling", () => {
  it("skips malformed children instead of throwing", () => {
    const spec = cardToSpec(
      card([
        {
          type: "fields",
          children: [
            null,
            42,
            "text",
            { type: "field", label: "Deploys", value: "12" },
          ],
        },
        {
          type: "actions",
          children: [
            undefined,
            { type: "button", id: "approve", label: "Approve" },
            [],
          ],
        },
        { type: "text", content: "" },
        null,
        "nope",
      ] as unknown as CardChild[]),
    );

    expect(byType(spec, "Fields")).toHaveLength(1);
    expect(byType(spec, "Field")).toHaveLength(1);
    expect(byType(spec, "Actions")).toHaveLength(1);
    expect(byType(spec, "Button")).toHaveLength(1);
    expect(byType(spec, "Text")).toEqual([]);
    expect(danglingKeys(spec)).toEqual([]);
    expect(toCard(spec).children.map((child) => child.type)).toEqual([
      "fields",
      "actions",
    ]);
  });

  it("rejects an unusable budget and a non-card input", () => {
    for (const maxElements of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(() =>
        cardToSpec(card([{ type: "divider" }]), { maxElements }),
      ).toThrow(CardSpecError);
      expect(() =>
        cardToSpec(card([{ type: "divider" }]), { maxElements }),
      ).toThrow(/maxElements must be a positive safe integer/);
    }
    expect(() => cardToSpec(null as unknown as CardElement)).toThrow(
      /card must be a card element/,
    );
    expect(() =>
      cardToSpec({ type: "section", children: [] } as unknown as CardElement),
    ).toThrow(/card must be a card element/);
  });
});

describe("cardToSpec budgets", () => {
  it("stops at the element budget and reclaims dropped groups", () => {
    const spec = cardToSpec(
      card([
        { type: "fields", children: [] },
        { type: "text", content: "one" },
        { type: "fields", children: [] },
        { type: "text", content: "two" },
        { type: "text", content: "three" },
      ]),
      { maxElements: 3 },
    );

    expect(Object.keys(spec.elements)).toEqual(["card", "el_1", "el_2"]);
    expect(byType(spec, "Text").map((text) => text.props.content)).toEqual([
      "one",
      "two",
    ]);
    expect(danglingKeys(spec)).toEqual([]);
  });

  it("counts table cells against the work budget", () => {
    const rows = Array.from({ length: 5000 }, (_, index) => [
      "row",
      `${index}`,
    ]);
    const spec = cardToSpec(
      card([{ type: "table", headers: ["Name", "Count"], rows }], {
        title: "Big table",
      }),
      { maxElements: 20 },
    );

    // The work budget is max(20 * 4, 4000) points. The table element costs one,
    // the two headers cost two, and each row costs two, so 1998 rows fit.
    expect(only(spec, "Table").props.rows).toHaveLength(1998);
  });
});

describe("cardToSpec structure", () => {
  it("breaks a cycle but keeps a shared subtree", () => {
    const loop: { type: string; children: unknown[] } = {
      type: "section",
      children: [],
    };
    loop.children.push(loop);
    const looped = cardToSpec(
      card([loop as unknown as CardChild], { title: "Loop" }),
    );
    expect(Object.keys(looped.elements)).toEqual(["card"]);
    expect(danglingKeys(looped)).toEqual([]);

    const shared = { type: "text", content: "shared" };
    const repeated = cardToSpec(
      card([shared, shared] as unknown as CardChild[], { title: "Shared" }),
    );
    expect(byType(repeated, "Text").map((text) => text.props.content)).toEqual([
      "shared",
      "shared",
    ]);
  });

  it("follows one depth limit and never emits a dangling child key", () => {
    for (let depth = 0; depth <= 40; depth++) {
      const groups = {
        type: "section",
        children: [
          {
            type: "fields",
            children: [{ type: "field", label: "A", value: "1" }],
          },
          {
            type: "actions",
            children: [{ type: "button", id: "a", label: "A" }],
          },
        ],
      };
      const spec = cardToSpec(
        card([nest(depth, groups) as CardChild], { title: "Boundary" }),
      );

      expect(danglingKeys(spec)).toEqual([]);
      for (const element of Object.values(spec.elements))
        if (element.type === "Fields" || element.type === "Actions")
          expect((element.children ?? []).length).toBeGreaterThan(0);
    }
  });

  it("stops nesting at the depth limit", () => {
    const deep = (depth: number) =>
      Object.keys(
        cardToSpec(
          card(
            [nest(depth, { type: "text", content: "bottom" }) as CardChild],
            {
              title: "Deep",
            },
          ),
        ).elements,
      ).length;

    // Root plus one section per level plus the text, until the limit drops the
    // leaf and every section that held only that leaf.
    expect(deep(0)).toBe(2);
    expect(deep(5)).toBe(7);
    expect(deep(31)).toBe(33);
    expect(deep(32)).toBe(1);
    expect(deep(60)).toBe(1);
  });
});

describe("cardToSpec charts", () => {
  it("keeps duplicate categories and negative values apart", () => {
    const spec = cardToSpec(
      card([
        {
          type: "chart",
          title: "Net spend",
          chart: {
            type: "bar",
            categories: ["A", "A", "B"],
            series: [
              {
                name: "Net",
                data: [
                  { label: "A", value: -5 },
                  { label: "A", value: 7 },
                  { label: "B", value: Number.NaN },
                ],
              },
            ],
          },
        },
      ]),
    );

    expect(only(spec, "Chart").props.chart).toMatchObject({
      series: [{ name: "Net", values: [-5, 7, 0] }],
    });
  });

  it("fills slots from unlabeled points by position", () => {
    // A point without a label is what a hand-built card can carry.
    const unlabeled = {
      type: "chart",
      title: "Unlabeled",
      chart: {
        type: "line",
        categories: ["X", "Y"],
        series: [{ name: "S", data: [{ value: 4 }, { value: 9 }] }],
      },
    } as unknown as CardChild;
    const spec = cardToSpec(card([unlabeled]));

    expect(only(spec, "Chart").props.chart).toMatchObject({
      series: [{ name: "S", values: [4, 9] }],
    });
  });

  it("drops pie segments without a label or a positive share", () => {
    const spec = cardToSpec(
      card([
        {
          type: "chart",
          title: "Share",
          chart: {
            type: "pie",
            segments: [
              { label: "", value: 5 },
              { label: "Zero", value: 0 },
              { label: "Negative", value: -2 },
              { label: "NaN", value: Number.NaN },
              { label: "Europe", value: 31 },
            ],
          },
        },
      ]),
    );

    expect(only(spec, "Chart").props.chart).toEqual({
      type: "pie",
      segments: [{ label: "Europe", value: 31 }],
    });
  });

  it("omits a chart whose segments are all unusable", () => {
    const spec = cardToSpec(
      card(
        [
          {
            type: "chart",
            title: "Empty",
            chart: { type: "pie", segments: [{ label: "", value: 0 }] },
          },
        ],
        { title: "No chart" },
      ),
    );

    expect(byType(spec, "Chart")).toEqual([]);
    expect(toCard(spec)).toEqual(card([], { title: "No chart" }));
  });
});

describe("cardToSpec links", () => {
  it("turns safe links into Link elements that round trip through toCard", () => {
    const original = card([
      { type: "link", label: "a[b]\\c", url: "https://example.com/a(1) b" },
      { type: "link", label: "Docs", url: "https://example.com/docs" },
      { type: "link", label: "Email", url: "mailto:ops@example.com" },
    ]);
    const spec = cardToSpec(original);
    expect(byType(spec, "Link").map((link) => link.props)).toEqual([
      { label: "a[b]\\c", url: "https://example.com/a(1) b" },
      { label: "Docs", url: "https://example.com/docs" },
      { label: "Email", url: "mailto:ops@example.com" },
    ]);
    expect(toCard(spec)).toEqual(original);
  });

  it("falls back to escaped text for unsafe links and drops empty labels", () => {
    const spec = cardToSpec(
      card([
        { type: "link", label: "a*b_c", url: "javascript:alert(1)" },
        { type: "link", label: "No URL" } as unknown as CardChild,
        { type: "link", label: "", url: "https://example.com/docs" },
      ]),
    );

    expect(byType(spec, "Link")).toEqual([]);
    expect(byType(spec, "Text").map((text) => text.props.content)).toEqual([
      "a\\*b\\_c",
      "No URL",
    ]);
  });
});

describe("cardToSpec work-budget regressions", () => {
  it("bounds sparse chart series with empty data against the work budget", () => {
    const categories = Array.from({ length: 1000 }, (_, i) => `c${i}`);
    const series = Array.from({ length: 1000 }, (_, i) => ({
      name: `s${i}`,
      data: [],
    }));
    const start = performance.now();
    const spec = cardToSpec(
      card(
        [
          {
            type: "chart",
            title: "Sparse",
            chart: { type: "bar", categories, series },
          },
        ],
        { title: "Sparse card" },
      ),
      { maxElements: 10 },
    );
    expect(performance.now() - start).toBeLessThan(500);
    const chart = byType(spec, "Chart")[0];
    const emitted =
      chart && (chart.props.chart as { series: { values: number[] }[] }).series;
    // Budget is 4000 work units; 1000 categories + at most 3 series of 1000 values.
    expect((emitted ?? []).length).toBeLessThanOrEqual(4);
    expect(toCard(spec)).toBeDefined();
  });

  it("bounds oversized table headers, visibleTo lists, malformed children, and nested scalar arrays independently", () => {
    const headers = Array.from({ length: 50_000 }, (_, i) => `h${i}`);
    const ids = Array.from({ length: 50_000 }, (_, i) => `U${i}`);
    const nulls = Array.from({ length: 50_000 }, () => null);
    const hugeNested = Array.from({ length: 50_000 }, (_, i) => `x${i}`);

    const start = performance.now();
    const tableSpec = cardToSpec(
      card([{ type: "table", headers, rows: [] }], { title: "Headers" }),
      { maxElements: 10 },
    );
    const visibleSpec = cardToSpec(
      card(
        [
          {
            type: "actions",
            children: [
              { type: "button", id: "ok", label: "Ok", visibleTo: ids },
            ],
          },
        ],
        { title: "Visible" },
      ),
      { maxElements: 10 },
    );
    const nullSpec = cardToSpec(
      card([{ type: "fields", children: nulls } as unknown as CardChild], {
        title: "Nulls",
      }),
      { maxElements: 10 },
    );
    const scalarSpec = cardToSpec(
      card(
        [
          {
            type: "table",
            headers: ["Name"],
            rows: [[hugeNested as unknown as string]],
          },
        ],
        { title: "Scalar" },
      ),
      { maxElements: 10 },
    );

    expect(performance.now() - start).toBeLessThan(500);
    expect(byType(tableSpec, "Table")).toEqual([]);
    // Oversized visibleTo drops the restricted control instead of truncating or clearing it.
    expect(byType(visibleSpec, "Button")).toEqual([]);
    expect(byType(nullSpec, "Fields")).toEqual([]);
    expect(only(scalarSpec, "Table").props.rows).toEqual([[""]]);
  });

  it("omits restricted controls when remaining work exhausts before reading visibleTo", () => {
    // Work budget is 4000: 1 table + 2 headers + 1997 rows * 2 + 1 text = 3998,
    // leaving 2 units: 1 for Actions + 1 for Button + 0 left for visibleTo.
    const rows = Array.from({ length: 1997 }, (_, i) => ["k", String(i)]);
    const zeroLeft = cardToSpec(
      card(
        [
          { type: "table", headers: ["A", "B"], rows },
          { type: "text", content: "padding" },
          {
            type: "actions",
            children: [
              {
                type: "button",
                id: "approve",
                label: "Approve",
                visibleTo: ["U01APPROVER"],
              },
              {
                type: "link-button",
                url: "https://example.com/admin",
                label: "Admin",
                visibleTo: ["U01APPROVER"],
              },
            ],
          },
        ],
        { title: "Boundary zero" },
      ),
      { maxElements: 10 },
    );
    expect(byType(zeroLeft, "Button")).toEqual([]);
    expect(byType(zeroLeft, "LinkButton")).toEqual([]);

    // Same setup with 1 unit left for a 2-id visibleTo: partial truncation also drops the control.
    const partialLeft = cardToSpec(
      card(
        [
          { type: "table", headers: ["A", "B"], rows },
          {
            type: "actions",
            children: [
              {
                type: "button",
                id: "approve",
                label: "Approve",
                visibleTo: ["U01APPROVER", "U02APPROVER"],
              },
            ],
          },
        ],
        { title: "Boundary partial" },
      ),
      { maxElements: 10 },
    );
    expect(byType(partialLeft, "Button")).toEqual([]);

    // Non-array or empty-string-only visibleTo also drops the control.
    const malformed = cardToSpec(
      card(
        [
          {
            type: "actions",
            children: [
              {
                type: "button",
                id: "b1",
                label: "Bad1",
                visibleTo: "U01" as unknown as string[],
              },
              {
                type: "button",
                id: "b2",
                label: "Bad2",
                visibleTo: [""],
              },
            ],
          },
        ],
        { title: "Malformed" },
      ),
    );
    expect(byType(malformed, "Button")).toEqual([]);
  });
});
