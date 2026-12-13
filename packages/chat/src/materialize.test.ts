import type { Spec } from "@json-render/core";
import { describe, expect, it } from "vitest";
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
    expect(root.reads()).toBeLessThanOrEqual(4000);
  });

  it.each(["visited", "missing", "hidden", "malformed"])(
    "bounds ordinary child edges to %s elements",
    (kind) => {
      const elements: Record<string, unknown> = {
        root: { type: "Modal", props: {}, children: ["a", "b"] },
        a: { type: "Fields", props: {}, children: Array(1500).fill("field") },
        b: { type: "Fields", props: {}, children: Array(1500).fill("field") },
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
      expect(Object.keys(result.elements).length).toBeLessThanOrEqual(4);
    },
  );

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
