import { afterEach, describe, it, expect, vi } from "vitest";
import satori from "satori";
import type { Spec } from "@json-render/core";
import { renderToSvg } from "./render";

// Do not send an over-budget tree to the layout engine if a guard regresses.
vi.mock("satori", () => ({ default: vi.fn(async () => "<svg />") }));

describe("repeat budgets", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each(["literal", "state", "template"])(
    "charges %s text for every repeat instance before layout",
    async (source) => {
      const big = "x".repeat(1024 * 1024);
      const text =
        source === "literal"
          ? big
          : source === "state"
            ? { $state: "/big" }
            : { $template: "${/chunk}".repeat(1024) };
      const spec: Spec = {
        root: "frame",
        state: {
          big: source === "state" ? big : "",
          chunk: "x".repeat(1024),
          items: Array(999).fill(null),
        },
        elements: {
          frame: {
            type: "Frame",
            props: { width: 400, height: 200 },
            children: ["text"],
          },
          text: {
            type: "Text",
            props: { text },
            repeat: { statePath: "/items" },
            children: ["dummy"],
          },
          dummy: { type: "Box", props: {}, children: [] },
        },
      };

      // The expanded tree fits the MCP tool's 2,000-node limit.
      await expect(renderToSvg(spec, { maxNodes: 2000 })).rejects.toThrow(
        /character budget/,
      );
      expect(satori).not.toHaveBeenCalled();
    },
  );

  it("shares the text budget across nested repeats", async () => {
    const spec: Spec = {
      root: "frame",
      state: {
        big: "x".repeat(1024 * 1024),
        groups: Array.from({ length: 3 }, () => ({ items: [0, 1, 2] })),
      },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200 },
          children: ["group"],
        },
        group: {
          type: "Box",
          props: {},
          repeat: { statePath: "/groups" },
          children: ["text"],
        },
        text: {
          type: "Text",
          props: { text: { $state: "/big" } },
          repeat: { statePath: { $item: "items" } },
          children: [],
        },
      },
    };

    await expect(renderToSvg(spec, { maxNodes: 2000 })).rejects.toThrow(
      /character budget/,
    );
    expect(satori).not.toHaveBeenCalled();
  });

  it("charges resolved entries for every repeat instance before layout", async () => {
    const spec: Spec = {
      root: "frame",
      state: {
        data: Array.from({ length: 1000 }, () => ({})),
        items: Array(999).fill(null),
      },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200 },
          children: ["box"],
        },
        box: {
          type: "Box",
          props: { data: { $state: "/data" } },
          repeat: { statePath: "/items" },
          children: [],
        },
      },
    };

    await expect(renderToSvg(spec, { maxNodes: 2000 })).rejects.toThrow(
      /entry budget/,
    );
    expect(satori).not.toHaveBeenCalled();
  });
});
