import { afterEach, describe, it, expect, vi } from "vitest";
import satori from "satori";
import type { Spec } from "@json-render/core";
import { buildTree, renderToSvg } from "./render";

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

  it("fits a repeated element right inside the text budget", async () => {
    const spec: Spec = {
      root: "frame",
      state: {
        text: "x".repeat(1_000_000),
        items: Array(8).fill(null),
      },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200 },
          children: ["text"],
        },
        text: {
          type: "Text",
          props: { text: { $state: "/text" } },
          repeat: { statePath: "/items" },
          children: [],
        },
      },
    };

    await expect(renderToSvg(spec)).resolves.toBe("<svg />");
    expect(satori).toHaveBeenCalledTimes(1);
  });

  it("falls back to item indexes when repeat keys are not primitives", async () => {
    const spec: Spec = {
      root: "frame",
      state: {
        items: [
          {
            id: {
              toString() {
                throw new Error("repeat key was coerced");
              },
            },
          },
          { id: ["a", "b"] },
        ],
      },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200 },
          children: ["box"],
        },
        box: {
          type: "Box",
          props: {},
          repeat: { statePath: "/items", key: "id" },
          children: [],
        },
      },
    };

    await renderToSvg(spec);
    const tree = vi.mocked(satori).mock.calls[0]?.[0];
    const keys: string[] = [];
    const collectKeys = (node: unknown) => {
      if (node === null || typeof node !== "object") return;
      const element = node as {
        key?: string | null;
        props?: { children?: unknown };
      };
      if (element.key != null) keys.push(element.key);
      const children = element.props?.children;
      for (const child of Array.isArray(children) ? children : [children]) {
        collectKeys(child);
      }
    };
    collectKeys(tree);

    expect(keys).toEqual(["frame", "0", "1"]);
  });

  it("charges huge string repeat keys against the shared text budget", async () => {
    const id = "k".repeat(1024 * 1024);
    const spec: Spec = {
      root: "frame",
      state: {
        items: Array.from({ length: 8 }, () => ({ id })),
      },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200 },
          children: ["box"],
        },
        box: {
          type: "Box",
          props: {},
          repeat: { statePath: "/items", key: "id" },
          children: [],
        },
      },
    };

    await expect(renderToSvg(spec)).rejects.toThrow(/character budget/);
    expect(satori).not.toHaveBeenCalled();
  });

  it("enforces the shared text budget in buildTree and ignores satori options", async () => {
    const spec: Spec = {
      root: "frame",
      state: {
        big: "x".repeat(1024 * 1024),
        items: Array(9).fill(null),
      },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200 },
          children: ["text"],
        },
        text: {
          type: "Text",
          props: { text: { $state: "/big" } },
          repeat: { statePath: "/items" },
          children: [],
        },
      },
    };
    const loadAdditionalAsset = vi.fn(async () => "");

    await expect(buildTree(spec, { maxNodes: 2000 })).rejects.toThrow(
      /character budget/,
    );
    await expect(
      renderToSvg(spec, {
        maxNodes: 2000,
        satori: { embedFont: false, loadAdditionalAsset },
      }),
    ).rejects.toThrow(/character budget/);
    expect(loadAdditionalAsset).not.toHaveBeenCalled();
    expect(satori).not.toHaveBeenCalled();
  });
});
