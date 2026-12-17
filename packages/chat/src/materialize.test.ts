import type { Spec } from "@json-render/core";
import { describe, expect, it } from "vitest";
import {
  CardSpecError,
  ModalSpecError,
  toCard,
  toModal,
  toPartialCard,
} from "./index";
import { materialize } from "./materialize";

function countedChildren(keys: string[]) {
  let reads = 0;
  const children = new Proxy(keys, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  return { children, reads: () => reads };
}

const caught = (fn: () => unknown): Error => {
  try {
    fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a throw");
};

describe("materialization work budget", () => {
  it("does not rescan children for already-visited output keys", () => {
    const group = countedChildren(Array(50).fill("field"));
    const result = materialize(
      {
        root: "root",
        elements: {
          root: { type: "Modal", props: {}, children: Array(50).fill("group") },
          group: { type: "Fields", props: {}, children: group.children },
          field: { type: "Field", props: {}, children: [] },
        },
      },
      3,
    );
    expect(result.overflow).toBe(false);
    expect(result.overflowReason).toBeNull();
    expect(Object.keys(result.elements)).toHaveLength(3);
    expect(result.elements.root?.children).toEqual(["group"]);
    expect(result.elements.group?.children).toEqual(["field"]);
    expect(group.reads()).toBeLessThanOrEqual(100);
  });

  it("validates source children once across repeat scopes", () => {
    const group = countedChildren(Array(20).fill("field"));
    const result = materialize(
      {
        root: "root",
        state: { items: Array(20).fill({}) },
        elements: {
          root: {
            type: "Modal",
            props: {},
            repeat: { statePath: "/items" },
            children: ["group"],
          },
          group: { type: "Fields", props: {}, children: group.children },
          field: { type: "Field", props: {}, children: [] },
        },
      },
      1000,
    );
    expect(result.overflow).toBe(false);
    expect(Object.keys(result.elements)).toHaveLength(41);
    expect(group.reads()).toBeLessThanOrEqual(20 + 20 * 20);
  });

  it("bounds shape validation before scanning a large children array", () => {
    const root = countedChildren(Array(10_000).fill("field"));
    const result = materialize(
      {
        root: "root",
        elements: {
          root: { type: "Modal", props: {}, children: root.children },
          field: { type: "Field", props: {}, children: [] },
        },
      },
      3,
    );
    expect(result.overflow).toBe(true);
    expect(result.overflowReason).toBe("work");
    expect(root.reads()).toBe(0);
  });

  it.each(["visited", "missing", "hidden", "malformed"])(
    "bounds ordinary %s child edges during traversal",
    (kind) => {
      const elements: Record<string, unknown> = {
        root: { type: "Modal", props: {}, children: ["group"] },
        group: {
          type: "Fields",
          props: {},
          children: Array(2500).fill("field"),
        },
      };
      if (kind !== "missing") {
        elements.field =
          kind === "malformed"
            ? { type: "Field", children: [42] }
            : {
                type: "Field",
                props: {},
                visible: kind !== "hidden",
                children: [],
              };
      }
      const result = materialize(
        { root: "root", elements } as unknown as Spec,
        1000,
      );
      expect(result.overflow).toBe(true);
      expect(result.overflowReason).toBe("work");
    },
  );

  it("evaluates visibility once for duplicate hidden references", () => {
    let checks = 0;
    const visible = {
      get $state() {
        checks++;
        return "/shown";
      },
      eq: true,
    };
    const result = materialize(
      {
        root: "root",
        state: { shown: false },
        elements: {
          root: {
            type: "Modal",
            props: {},
            children: Array(50).fill("hidden"),
          },
          hidden: { type: "Text", props: {}, visible, children: [] },
        },
      } as unknown as Spec,
      1000,
    );
    expect(result.overflow).toBe(false);
    expect(result.elements.root).toBeDefined();
    expect(result.elements.hidden).toBeUndefined();
    expect(checks).toBe(1);
  });

  it("preserves malformed children errors", () => {
    const result = materialize(
      {
        root: "root",
        elements: { root: { type: "Modal", children: [42] } },
      } as unknown as Spec,
      1000,
    );
    expect(result.issues).toEqual([
      'root: "children" must be an array of element keys',
    ]);
    expect(result.overflow).toBe(false);
  });
});

describe("overflow reasons", () => {
  it("keeps a partial card prefix when root children exceed the work budget", () => {
    const root = countedChildren(Array(10_000).fill("text"));
    const spec = {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Big" },
          children: root.children,
        },
        text: { type: "Text", props: { content: "Hi" }, children: [] },
      },
    } as unknown as Spec;
    const partial = toPartialCard(spec);
    expect(partial?.children.map((child) => child.type)).toEqual(["text"]);
    expect(root.reads()).toBeLessThanOrEqual(4000);
    const error = caught(() => toCard(spec));
    expect(error).toBeInstanceOf(CardSpecError);
    expect(error.message).toBe(
      "the spec expands past the work budget; reduce child references or repeat sizes",
    );
    expect(error.message).not.toMatch(/more than 1000 elements/);
  });

  it("reports the element budget in toCard and toModal", () => {
    const card = {
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "Hi" }, children: ["a", "b"] },
        a: { type: "Text", props: { content: "A" }, children: [] },
        b: { type: "Text", props: { content: "B" }, children: [] },
      },
    } as unknown as Spec;
    const cardError = caught(() => toCard(card, { maxElements: 2 }));
    expect(cardError).toBeInstanceOf(CardSpecError);
    expect(cardError.message).toBe(
      "the spec expands to more than 2 elements and table rows",
    );
    const modal = {
      root: "modal",
      elements: {
        modal: {
          type: "Modal",
          props: { callbackId: "c", title: "Hi" },
          children: ["a", "b"],
        },
        a: { type: "Text", props: { content: "A" }, children: [] },
        b: { type: "Text", props: { content: "B" }, children: [] },
      },
    } as unknown as Spec;
    const modalError = caught(() => toModal(modal, { maxElements: 2 }));
    expect(modalError).toBeInstanceOf(ModalSpecError);
    expect(modalError.message).toBe("the spec expands to more than 2 elements");
  });

  it("reports the work budget in toCard and toModal", () => {
    const card = {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Big" },
          children: Array(5000).fill("text"),
        },
        text: { type: "Text", props: { content: "Hi" }, children: [] },
      },
    } as unknown as Spec;
    const cardError = caught(() => toCard(card));
    expect(cardError).toBeInstanceOf(CardSpecError);
    expect(cardError.message).toBe(
      "the spec expands past the work budget; reduce child references or repeat sizes",
    );
    const modal = {
      root: "modal",
      elements: {
        modal: {
          type: "Modal",
          props: { callbackId: "c", title: "Big" },
          children: Array(5000).fill("text"),
        },
        text: { type: "Text", props: { content: "Hi" }, children: [] },
      },
    } as unknown as Spec;
    const modalError = caught(() => toModal(modal));
    expect(modalError).toBeInstanceOf(ModalSpecError);
    expect(modalError.message).toBe(
      "the spec expands past the work budget; reduce child references or repeat sizes",
    );
  });
});
