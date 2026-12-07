import type { Spec } from "@json-render/core";
import { cardToSlackBlocks } from "@chat-adapter/slack/blocks";
import { cardToAdaptiveCard } from "@chat-adapter/teams/cards";
import { describe, expect, it } from "vitest";
import type { CardElement, Thread } from "chat";
import {
  CardSpecError,
  streamCard,
  toCard,
  toPartialCard,
  type CardMessage,
  type CardTarget,
} from "./index";

const report: Spec = {
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: { title: "Weekly deploys", subtitle: "Oct 27 to Nov 2" },
      children: ["kpis", "chart", "table", "actions"],
    },
    kpis: { type: "Fields", props: {}, children: ["f1", "f2"] },
    f1: {
      type: "Field",
      props: { label: "Deploys", value: "1,284" },
      children: [],
    },
    f2: {
      type: "Field",
      props: { label: "Failure rate", value: "2.1%" },
      children: [],
    },
    chart: {
      type: "Chart",
      props: {
        title: "Deploys per day",
        chart: {
          type: "bar",
          categories: ["Mon", "Tue", "Wed"],
          series: [{ name: "Deploys", values: [180, 210, 195] }],
        },
      },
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
      },
      children: [],
    },
    actions: { type: "Actions", props: {}, children: ["ack"] },
    ack: {
      type: "Button",
      props: { id: "ack", label: "Acknowledge", style: "primary" },
      children: [],
    },
  },
} as Spec;

const clone = () => structuredClone(report) as any;

// The action ids of every actions block in the serialized Slack message, so
// tests assert what Slack receives rather than the card element shape.
const slackActionIds = (card: CardElement | null): string[][] =>
  cardToSlackBlocks(card as never)
    .filter((b) => b.type === "actions")
    .map((b) =>
      (b as unknown as { elements: Array<{ action_id: string }> }).elements.map(
        (e) => e.action_id,
      ),
    );

describe("toCard", () => {
  it("renders one spec as native Slack blocks and a Teams Adaptive Card", () => {
    const card = toCard(report);
    expect(cardToSlackBlocks(card as never).map((b) => b.type)).toEqual([
      "header",
      "context",
      "section",
      "data_visualization",
      "data_table",
      "actions",
    ]);
    const teams = cardToAdaptiveCard(card as never) as {
      type: string;
      body: { type: string }[];
      actions: { title: string; type: string }[];
    };
    expect(teams.type).toBe("AdaptiveCard");
    expect(teams.body.map((b) => b.type)).toContain("Table");
    expect(teams.actions).toEqual([
      expect.objectContaining({ title: "Acknowledge", type: "Action.Submit" }),
    ]);
  });

  it("validates props per component type", () => {
    const spec = clone();
    spec.elements.f1.props.label = 42;
    expect(() => toCard(spec)).toThrow(/f1\.props\.label/);
  });

  it("rejects a series with the wrong number of values", () => {
    const spec = clone();
    spec.elements.chart.props.chart.series[0].values = [1, 2];
    expect(() => toCard(spec)).toThrow(/expected 3/);
  });

  it("rejects duplicate Button ids expanded by repeat in one Actions group", () => {
    const spec = clone();
    spec.state = { requests: [{ id: "first" }, { id: "second" }] };
    spec.elements.actions.repeat = { statePath: "/requests" };

    expect(() => toCard(spec)).toThrow(
      /actions: button id "ack" is used 2 times in one Actions/,
    );
  });

  it("rejects two Button elements that share an id in one Actions group", () => {
    const spec = clone();
    spec.elements.ack2 = {
      type: "Button",
      props: { id: "ack", label: "Acknowledge again" },
      children: [],
    };
    spec.elements.actions.children = ["ack", "ack2"];

    expect(() => toCard(spec)).toThrow(
      /actions: button id "ack" is used 2 times in one Actions/,
    );
  });

  it("renders distinct per-item button ids as unique Slack action ids", () => {
    const spec = clone();
    spec.state = { requests: [{ id: "first" }, { id: "second" }] };
    spec.elements.actions.repeat = { statePath: "/requests" };
    spec.elements.ack.props.id = { $item: "id" };

    const blocks = cardToSlackBlocks(toCard(spec) as never);
    expect(blocks).toContainEqual(
      expect.objectContaining({
        type: "actions",
        elements: [
          expect.objectContaining({ action_id: "first" }),
          expect.objectContaining({ action_id: "second" }),
        ],
      }),
    );
  });

  it("allows the same button id in separate Actions groups", () => {
    const spec = clone();
    spec.elements.ack2 = {
      type: "Button",
      props: { id: "ack", label: "Acknowledge again" },
      children: [],
    };
    spec.elements.actions2 = {
      type: "Actions",
      props: {},
      children: ["ack2"],
    };
    spec.elements.card.children.push("actions2");

    const blocks = cardToSlackBlocks(toCard(spec) as never);
    const actions = blocks.filter(
      (b) => b.type === "actions",
    ) as unknown as Array<{
      elements: Array<{ action_id: string }>;
    }>;
    expect(actions.map((b) => b.elements.map((e) => e.action_id))).toEqual([
      ["ack"],
      ["ack"],
    ]);
  });

  it("renders LinkButtons with the same URL as distinct Slack action ids", () => {
    const spec = clone();
    spec.elements.link = {
      type: "LinkButton",
      props: { label: "Docs", url: "https://example.com/docs" },
      children: [],
    };
    spec.elements.link2 = {
      type: "LinkButton",
      props: { label: "Docs again", url: "https://example.com/docs" },
      children: [],
    };
    spec.elements.actions.children = ["ack", "link", "link2"];

    const card = toCard(spec);
    expect(slackActionIds(card)).toEqual([
      [
        "ack",
        "link-https://example.com/docs",
        "link-https://example.com/docs-2",
      ],
    ]);
    // Both links keep their URL; only their action ids differ.
    const actions = cardToSlackBlocks(card as never).find(
      (b) => b.type === "actions",
    ) as unknown as { elements: Array<{ action_id: string; url?: string }> };
    expect(actions.elements.map((e) => e.url)).toEqual([
      undefined,
      "https://example.com/docs",
      "https://example.com/docs",
    ]);
    // A rerender of the same spec repeats the same ids.
    expect(slackActionIds(toCard(spec))).toEqual(slackActionIds(card));
  });

  it("keeps a Button id shaped like a derived link id distinct from that link", () => {
    const spec = clone();
    spec.elements.link = {
      type: "LinkButton",
      props: { label: "Docs", url: "https://example.com/docs" },
      children: [],
    };
    spec.elements.ack.props = {
      id: "link-https://example.com/docs",
      label: "Open",
    };
    // The link comes first: the declared Button id is reserved either way.
    spec.elements.actions.children = ["link", "ack"];

    const card = toCard(spec);
    expect(slackActionIds(card)).toEqual([
      ["link-https://example.com/docs-2", "link-https://example.com/docs"],
    ]);
    const ids = slackActionIds(card).flat();
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("fits long derived link ids to 255 characters without colliding", () => {
    const spec = clone();
    const url = `https://example.com/${"a".repeat(300)}`;
    spec.elements.link = {
      type: "LinkButton",
      props: { label: "Docs", url },
      children: [],
    };
    spec.elements.link2 = {
      type: "LinkButton",
      props: { label: "Docs again", url },
      children: [],
    };
    spec.elements.actions.children = ["link", "link2"];

    const ids = slackActionIds(toCard(spec)).flat();
    expect(ids).toHaveLength(2);
    expect(ids.every((id) => id.length <= 255)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it("accepts a Button id of exactly 255 characters and keeps it intact", () => {
    const spec = clone();
    const id = "a".repeat(255);
    spec.elements.ack.props.id = id;

    expect(slackActionIds(toCard(spec))).toEqual([[id]]);
  });

  it("rejects Button ids longer than Slack's 255-character action_id limit", () => {
    const spec = clone();
    spec.elements.ack.props.id = "a".repeat(255) + "x";
    expect(() => toCard(spec)).toThrow(/button id is 256 characters/);
  });

  it("rejects long Button ids that would collide after Slack truncation", () => {
    const spec = clone();
    spec.elements.ack.props.id = "a".repeat(255) + "x";
    spec.elements.ack2 = {
      type: "Button",
      props: { id: "a".repeat(255) + "y", label: "Acknowledge again" },
      children: [],
    };
    spec.elements.actions.children = ["ack", "ack2"];

    expect(() => toCard(spec)).toThrow(/button id is 256 characters/);
  });

  it("enforces platform limits only when they are passed", () => {
    const spec = clone();
    spec.elements.table2 = spec.elements.table;
    spec.elements.card.children.push("table2");
    expect(() => toCard(spec)).not.toThrow();
    expect(() => toCard(spec, { limits: { tables: 1 } })).toThrow(
      CardSpecError,
    );
  });
});

describe("toPartialCard", () => {
  it("returns null before the root Card arrives and skips incomplete children", () => {
    expect(toPartialCard({ elements: {} })).toBeNull();
    const card = toPartialCard({
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Hi" },
          children: ["text", "kpis"],
        },
        text: { type: "Text", props: { content: "Hello" }, children: [] },
        kpis: { type: "Fields", props: {}, children: ["f1"] },
      },
    } as Partial<Spec>);
    expect(card?.children.map((c) => c.type)).toEqual(["text"]);
  });

  it("keeps one button per id in an Actions group repeated over state", () => {
    const spec = clone();
    spec.state = { requests: [{ id: "first" }, { id: "second" }] };
    spec.elements.actions.repeat = { statePath: "/requests" };

    const card = toPartialCard(spec);
    const actions = cardToSlackBlocks(card as never).find(
      (b) => b.type === "actions",
    ) as unknown as { elements: Array<{ action_id: string }> };
    expect(actions.elements.map((e) => e.action_id)).toEqual(["ack"]);
  });

  it("omits a button whose id exceeds Slack's action_id limit", () => {
    const spec = clone();
    spec.elements.ack.props.id = "a".repeat(256);
    spec.elements.link = {
      type: "LinkButton",
      props: { label: "Docs", url: "https://example.com/docs" },
      children: [],
    };
    spec.elements.actions.children = ["ack", "link"];

    // toCard rejects the spec, while the partial card keeps the valid sibling
    // instead of posting an action_id Slack would truncate.
    expect(() => toCard(spec)).toThrow(/button id is 256 characters/);
    expect(slackActionIds(toPartialCard(spec))).toEqual([
      ["link-https://example.com/docs"],
    ]);
  });
});

describe("streamCard", () => {
  it("posts once, edits as elements land, and ends with the validated card", async () => {
    const calls: Array<{ op: string; children: number }> = [];
    const target = {
      async post(card: CardElement) {
        calls.push({ op: "post", children: card.children.length });
        return {
          async edit(next: CardElement) {
            calls.push({ op: "edit", children: next.children.length });
          },
        };
      },
    };
    const lines = Object.entries(report.elements).map(([key, value]) =>
      JSON.stringify({ op: "add", path: `/elements/${key}`, value }),
    );
    async function* model() {
      yield `${JSON.stringify({ op: "add", path: "/root", value: "card" })}\n`;
      for (const line of lines) yield `${line}\n`;
    }
    const result = await streamCard(target, model(), { updateIntervalMs: 0 });
    expect(calls[0]?.op).toBe("post");
    expect(calls.filter((c) => c.op === "post")).toHaveLength(1);
    expect(calls.at(-1)?.children).toBe(4);
    expect(result.card.title).toBe("Weekly deploys");
  });

  const lines = (spec: Spec) => [
    `${JSON.stringify({ op: "add", path: "/root", value: spec.root })}\n`,
    ...Object.entries(spec.elements).map(
      ([key, value]) =>
        `${JSON.stringify({ op: "add", path: `/elements/${key}`, value })}\n`,
    ),
  ];

  // Yields the spec's patches, then throws if `fail` is set.
  async function* model(spec: Spec, fail?: Error) {
    yield* lines(spec);
    if (fail) throw fail;
  }

  // Records every message it posts; `edits` decides which edit calls reject.
  const target = (rejectEdit: (n: number) => boolean = () => false) => {
    const posted: CardMessage[] = [];
    const rejection = new Error("edit rejected");
    let edits = 0;
    const value: CardTarget = {
      async post() {
        const message: CardMessage = {
          async edit() {
            if (rejectEdit(++edits)) throw rejection;
          },
        };
        posted.push(message);
        return message;
      },
    };
    return { value, posted, rejection };
  };

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => expect.fail("streamCard resolved"),
      (error: unknown) => error,
    );

  const titleOnly: Spec = {
    root: "card",
    elements: { card: { type: "Card", props: { title: "Hi" }, children: [] } },
  };

  it("sets postedMessage on CardSpecError when the final spec fails after the post", async () => {
    const t = target();
    const error = await failure(
      streamCard(t.value, model(report), {
        updateIntervalMs: 0,
        limits: { charts: 0 },
      }),
    );
    expect(error).toBeInstanceOf(CardSpecError);
    expect((error as CardSpecError).issues).toEqual([
      "at most 0 Chart per message",
    ]);
    expect(t.posted).toHaveLength(1);
    expect((error as CardSpecError).postedMessage).toBe(t.posted[0]);
  });

  it("leaves postedMessage undefined on CardSpecError when nothing was posted", async () => {
    const t = target();
    const empty: Spec = {
      root: "card",
      elements: { card: { type: "Card", props: {}, children: [] } },
    };
    const error = await failure(
      streamCard(t.value, model(empty), { updateIntervalMs: 0 }),
    );
    expect(error).toBeInstanceOf(CardSpecError);
    expect(t.posted).toHaveLength(0);
    expect((error as CardSpecError).postedMessage).toBeUndefined();
  });

  it("rethrows a text stream error unchanged after the post", async () => {
    const t = target();
    const cause = new DOMException("aborted", "AbortError");
    const error = await failure(
      streamCard(t.value, model(titleOnly, cause), { updateIntervalMs: 0 }),
    );
    expect(t.posted).toHaveLength(1);
    expect(error).toBe(cause);
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("rethrows a rejected edit unchanged after the post", async () => {
    const t = target((n) => n === 1);
    const error = await failure(
      streamCard(t.value, model(report), { updateIntervalMs: 0 }),
    );
    expect(t.posted).toHaveLength(1);
    expect(error).toBe(t.rejection);
  });

  it("rethrows a rejected final edit unchanged", async () => {
    // The interval holds back the subtitle patch, so only the final flush edits.
    const t = target(() => true);
    async function* stream() {
      yield* lines(titleOnly);
      yield `${JSON.stringify({ op: "add", path: "/elements/card/props/subtitle", value: "Final" })}\n`;
    }
    const error = await failure(
      streamCard(t.value, stream(), { updateIntervalMs: 60_000 }),
    );
    expect(t.posted).toHaveLength(1);
    expect(error).toBe(t.rejection);
  });

  it("rethrows errors unchanged and without postedMessage before anything is posted", async () => {
    const cause = new Error("stream aborted");
    const empty = target();
    async function* abort(): AsyncGenerator<string> {
      throw cause;
    }
    expect(await failure(streamCard(empty.value, abort()))).toBe(cause);
    expect(empty.posted).toHaveLength(0);

    const postFails = new Error("post rejected");
    const rejecting: CardTarget = {
      async post() {
        throw postFails;
      },
    };
    expect(
      await failure(
        streamCard(rejecting, model(titleOnly), { updateIntervalMs: 0 }),
      ),
    ).toBe(postFails);
  });
});

describe("CardSpecError", () => {
  it("has no postedMessage when toCard throws it", () => {
    expect.assertions(2);
    try {
      toCard(report, { limits: { charts: 0 } });
    } catch (error) {
      expect(error).toBeInstanceOf(CardSpecError);
      expect((error as CardSpecError).postedMessage).toBeUndefined();
    }
  });
});

// A Chat SDK Thread must be usable as a streamCard target without casts.
export const threadIsCardTarget = (thread: Thread): CardTarget => thread;

describe("state expressions", () => {
  it("resolves $state props against spec.state", () => {
    const card = toCard({
      root: "card",
      state: { total: "985" },
      elements: {
        card: { type: "Card", props: { title: "Deploys" }, children: ["kpis"] },
        kpis: { type: "Fields", props: {}, children: ["f"] },
        f: {
          type: "Field",
          props: { label: "Total", value: { $state: "/total" } },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(card.children[0]).toEqual({
      type: "fields",
      children: [{ type: "field", label: "Total", value: "985" }],
    });
  });
});

describe("repeat", () => {
  it("renders a repeated element's children once per state item", () => {
    const card = toCard({
      root: "card",
      state: {
        people: [
          { name: "Ana", done: 3 },
          { name: "Luis", done: 5 },
        ],
      },
      elements: {
        card: { type: "Card", props: { title: "Standup" }, children: ["list"] },
        list: {
          type: "Section",
          props: {},
          repeat: { statePath: "/people" },
          children: ["kpis"],
        },
        kpis: { type: "Fields", props: {}, children: ["who"] },
        who: {
          type: "Field",
          props: { label: { $item: "name" }, value: { $item: "done" } },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(card.children[0]).toEqual({
      type: "section",
      children: [
        {
          type: "fields",
          children: [{ type: "field", label: "Ana", value: "3" }],
        },
        {
          type: "fields",
          children: [{ type: "field", label: "Luis", value: "5" }],
        },
      ],
    });
  });

  it("reports children that never arrived", () => {
    const spec = clone();
    spec.elements.card.children.push("ghost");
    expect(() => toCard(spec)).toThrow(/missing element "ghost"/);
  });
});

describe("nested cards", () => {
  it("renders an inner Card as a titled Section", () => {
    const card = toCard({
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "Standup" }, children: ["ana"] },
        ana: { type: "Card", props: { title: "Ana" }, children: ["note"] },
        note: {
          type: "Text",
          props: { content: "Shipped the API" },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(card.children[0]).toEqual({
      type: "section",
      children: [
        { type: "text", content: "Ana", style: "bold" },
        { type: "text", content: "Shipped the API", style: undefined },
      ],
    });
  });
});

describe("table rows from state", () => {
  it("accepts rows bound to an array of objects", () => {
    const card = toCard({
      root: "card",
      state: { people: [{ name: "Ana", points: 16 }] },
      elements: {
        card: { type: "Card", props: {}, children: ["t"] },
        t: {
          type: "Table",
          props: { headers: ["Name", "Points"], rows: { $state: "/people" } },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(card.children[0]).toMatchObject({
      type: "table",
      rows: [["Ana", "16"]],
    });
  });
});

describe("repeated table", () => {
  it("expands template rows once per item", () => {
    const card = toCard({
      root: "card",
      state: {
        prs: [
          { author: "ana", age: 2 },
          { author: "luis", age: 5 },
        ],
      },
      elements: {
        card: { type: "Card", props: {}, children: ["t"] },
        t: {
          type: "Table",
          props: {
            headers: ["Author", "Age"],
            rows: [{ a: { $item: "author" }, b: { $item: "age" } }],
          },
          repeat: { statePath: "/prs" },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(card.children[0]).toMatchObject({
      rows: [
        ["ana", "2"],
        ["luis", "5"],
      ],
    });
  });
});

describe("object rows", () => {
  it("matches object keys to headers by name and ignores extra keys", () => {
    const card = toCard({
      root: "card",
      state: { prs: [{ id: 7, status: "open", author: "ana" }] },
      elements: {
        card: { type: "Card", props: {}, children: ["t"] },
        t: {
          type: "Table",
          props: { headers: ["Author", "Status"], rows: { $state: "/prs" } },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(card.children[0]).toMatchObject({ rows: [["ana", "open"]] });
  });
});

describe("object rows with partial header matches", () => {
  it("fills unmatched headers with the remaining non-id keys", () => {
    const card = toCard({
      root: "card",
      state: {
        prs: [{ id: "1", title: "Add auth", author: "ana", age: "2d" }],
      },
      elements: {
        card: { type: "Card", props: {}, children: ["t"] },
        t: {
          type: "Table",
          props: { headers: ["PR", "Author", "Age"], rows: { $state: "/prs" } },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(card.children[0]).toMatchObject({
      rows: [["Add auth", "ana", "2d"]],
    });
  });
});

describe("review fixes", () => {
  // Six nested repeats over ten items would expand to a million elements.
  const bomb = () => {
    const elements: Record<string, unknown> = {
      card: { type: "Card", props: { title: "Bomb" }, children: ["l0"] },
    };
    for (let i = 0; i < 6; i++)
      elements[`l${i}`] = {
        type: "Section",
        props: {},
        repeat: { statePath: "/items" },
        children: [i < 5 ? `l${i + 1}` : "leaf"],
      };
    elements.leaf = { type: "Text", props: { content: "x" }, children: [] };
    return {
      root: "card",
      state: { items: Array.from({ length: 10 }, (_, i) => i) },
      elements,
    } as unknown as Spec;
  };

  it("stops expanding nested repeats at the element budget", () => {
    const started = Date.now();
    expect(() => toCard(bomb())).toThrow(/more than 1000 elements/);
    const partial = toPartialCard(bomb());
    expect(Date.now() - started).toBeLessThan(2000);
    const count = (node: unknown): number =>
      1 +
      (
        ((node as { children?: unknown[] }).children ?? []) as unknown[]
      ).reduce<number>((sum, child) => sum + count(child), 0);
    expect(count(partial)).toBeLessThanOrEqual(1001);
  });

  it("rejects children under a component without slots", () => {
    const spec = clone();
    spec.elements.extra = {
      type: "Text",
      props: { content: "lost" },
      children: [],
    };
    spec.elements.summary = {
      type: "Text",
      props: { content: "hi" },
      children: ["extra"],
    };
    spec.elements.card.children.push("summary");
    expect(() => toCard(spec)).toThrow(/summary: Text cannot have children/);
  });

  it("filters repeat items by the container's item-scoped visible condition", () => {
    const card = toCard({
      root: "card",
      state: {
        todos: [
          { t: "a", status: "todo" },
          { t: "b", status: "done" },
        ],
      },
      elements: {
        card: { type: "Card", props: { title: "Todos" }, children: ["list"] },
        list: {
          type: "Section",
          props: {},
          repeat: { statePath: "/todos" },
          visible: { $item: "status", eq: "todo" },
          children: ["row"],
        },
        row: { type: "Text", props: { content: { $item: "t" } }, children: [] },
      },
    } as unknown as Spec);
    expect(card.children[0]).toEqual({
      type: "section",
      children: [{ type: "text", content: "a", style: undefined }],
    });
  });

  it("rejects an empty Card", () => {
    expect(() =>
      toCard({
        root: "card",
        elements: { card: { type: "Card", props: {}, children: [] } },
      } as unknown as Spec),
    ).toThrow(/needs a title, an image or at least one child/);
  });

  it("does not post a titleless card before its first child arrives", async () => {
    const posts: number[] = [];
    const target = {
      async post(card: CardElement) {
        posts.push(card.children.length);
        return { async edit() {} };
      },
    };
    async function* model() {
      yield `${JSON.stringify({ op: "add", path: "/root", value: "card" })}\n`;
      yield `${JSON.stringify({ op: "add", path: "/elements/card", value: { type: "Card", props: {}, children: ["t"] } })}\n`;
      yield `${JSON.stringify({ op: "add", path: "/elements/t", value: { type: "Text", props: { content: "Hi" }, children: [] } })}\n`;
    }
    await streamCard(target, model(), { updateIntervalMs: 0 });
    expect(posts).toEqual([1]);
  });
});

describe("image-only card", () => {
  it("accepts a Card with only an imageUrl", () => {
    const card = toCard({
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { imageUrl: "https://example.com/chart.png" },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(card.imageUrl).toBe("https://example.com/chart.png");
  });
});

describe("group pruning", () => {
  const blockTypes = (card: CardElement | null) =>
    cardToSlackBlocks(card as never).map((b) => b.type);

  it("drops children a group cannot hold while streaming", async () => {
    const spec = {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Hi" },
          children: ["kpis", "acts"],
        },
        kpis: { type: "Fields", props: {}, children: ["oops", "f"] },
        oops: { type: "Text", props: { content: "not a field" }, children: [] },
        f: { type: "Field", props: { label: "A", value: "1" }, children: [] },
        acts: { type: "Actions", props: {}, children: ["oops"] },
      },
    } as unknown as Spec;
    const partial = toPartialCard(spec);
    expect(() => cardToSlackBlocks(partial as never)).not.toThrow();
    expect(partial?.children).toEqual([
      { type: "fields", children: [{ type: "field", label: "A", value: "1" }] },
    ]);

    const lines = [
      { op: "add", path: "/root", value: "card" },
      ...Object.entries(spec.elements).map(([key, value]) => ({
        op: "add",
        path: `/elements/${key}`,
        value,
      })),
    ].map((patch) => `${JSON.stringify(patch)}\n`);
    async function* model() {
      yield* lines;
    }
    const target = {
      async post(card: CardElement) {
        cardToSlackBlocks(card as never);
        return {
          async edit(next: CardElement) {
            cardToSlackBlocks(next as never);
          },
        };
      },
    };
    // The final spec is invalid, so streamCard rejects with the spec issues,
    // not with a TypeError from a malformed partial card.
    await expect(
      streamCard(target, model(), { updateIntervalMs: 0 }),
    ).rejects.toBeInstanceOf(CardSpecError);
  });

  it("omits Fields and Actions left empty by repeat or visible", () => {
    const card = toCard({
      root: "card",
      state: { items: [], show: false },
      elements: {
        card: {
          type: "Card",
          props: { title: "Status" },
          children: ["kpis", "acts", "note"],
        },
        kpis: {
          type: "Fields",
          props: {},
          repeat: { statePath: "/items" },
          children: ["f"],
        },
        f: {
          type: "Field",
          props: { label: { $item: "k" }, value: { $item: "v" } },
          children: [],
        },
        acts: { type: "Actions", props: {}, children: ["go"] },
        go: {
          type: "Button",
          props: { id: "go", label: "Go" },
          visible: { $state: "/show" },
          children: [],
        },
        note: { type: "Text", props: { content: "All quiet" }, children: [] },
      },
    } as unknown as Spec);
    expect(card.children.map((c) => c.type)).toEqual(["text"]);
    expect(blockTypes(card)).not.toContain("actions");
  });

  it("rejects a Card that only held empty groups", () => {
    expect(() =>
      toCard({
        root: "card",
        state: { items: [] },
        elements: {
          card: { type: "Card", props: {}, children: ["kpis"] },
          kpis: {
            type: "Fields",
            props: {},
            repeat: { statePath: "/items" },
            children: ["f"],
          },
          f: { type: "Field", props: { label: "a", value: "b" }, children: [] },
        },
      } as unknown as Spec),
    ).toThrow(/needs a title, an image or at least one child/);
  });
});
