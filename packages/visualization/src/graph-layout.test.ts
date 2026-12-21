import { describe, expect, it } from "vitest";
import { gridToBox, layoutGraph, routeEdges } from "./graph-layout";

const size = { width: 100, height: 50, gapX: 40, gapY: 40 };

describe("layoutGraph", () => {
  it("fills a grid in reading order", () => {
    const p = layoutGraph([{ key: "a" }, { key: "b" }, { key: "c" }], [], {
      columns: 2,
    });
    expect(p.get("a")).toEqual({ col: 0, row: 0 });
    expect(p.get("b")).toEqual({ col: 1, row: 0 });
    expect(p.get("c")).toEqual({ col: 0, row: 1 });
  });

  it("skips grid cells that pinned nodes already take", () => {
    const p = layoutGraph(
      [{ key: "a" }, { key: "pinned", col: 1, row: 0 }, { key: "b" }],
      [],
      { columns: 2 },
    );
    expect(p.get("a")).toEqual({ col: 0, row: 0 });
    expect(p.get("b")).toEqual({ col: 0, row: 1 });
  });

  it("ranks layered nodes along the edges and centres each layer", () => {
    const p = layoutGraph(
      [{ key: "root" }, { key: "left" }, { key: "right" }, { key: "leaf" }],
      [
        { source: "root", target: "left" },
        { source: "root", target: "right" },
        { source: "left", target: "leaf" },
      ],
      { layout: "layered" },
    );
    expect(p.get("root")).toEqual({ col: 0.5, row: 0 });
    expect(p.get("left")!.row).toBe(1);
    expect(p.get("right")!.row).toBe(1);
    expect(p.get("leaf")!.row).toBe(2);
    const right = layoutGraph(
      [{ key: "a" }, { key: "b" }],
      [{ source: "a", target: "b" }],
      { layout: "layered", direction: "right" },
    );
    expect(right.get("b")).toEqual({ col: 1, row: 0 });
  });

  it("survives cycles and keeps explicit positions", () => {
    const p = layoutGraph(
      [{ key: "a" }, { key: "b" }, { key: "c", col: 5, row: 5 }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "a" },
      ],
      { layout: "layered" },
    );
    expect(p.get("c")).toEqual({ col: 5, row: 5 });
    expect(p.size).toBe(3);
  });
});

describe("routeEdges", () => {
  const boxes = new Map([
    ["a", gridToBox({ col: 0, row: 0 }, size)],
    ["middle", gridToBox({ col: 1, row: 0 }, size)],
    ["b", gridToBox({ col: 2, row: 0 }, size)],
  ]);

  it("bends an edge around a node in the way, deterministically", () => {
    const [route] = routeEdges(boxes, [{ source: "a", target: "b" }]);
    const again = routeEdges(boxes, [{ source: "a", target: "b" }])[0];
    expect(route).toEqual(again);
    const control = route!.d.match(/Q(\S+) (\S+)/)!;
    expect(Number(control[2])).not.toBeCloseTo(25);
  });

  it("bows two edges between the same pair apart, and skips missing ends", () => {
    const [one, two, missing] = routeEdges(boxes, [
      { source: "a", target: "middle" },
      { source: "middle", target: "a" },
      { source: "a", target: "nowhere" },
    ]);
    expect(one!.d).not.toBe(two!.d);
    expect(missing).toBeNull();
  });
});

describe("layout and routing edge cases", () => {
  const overlap = (
    a: { col: number; row: number },
    b: { col: number; row: number },
  ) => Math.abs(a.col - b.col) < 1 && Math.abs(a.row - b.row) < 1;

  it("keeps automatic layered nodes off pinned cells", () => {
    const nodes = [
      { key: "a" },
      { key: "d" },
      { key: "b" },
      { key: "p", col: 0, row: 0 },
    ];
    const out = layoutGraph(nodes, [{ source: "a", target: "b" }], {
      layout: "layered",
    });
    const all = [...out.values()];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++)
        expect(overlap(all[i]!, all[j]!), `${i} and ${j}`).toBe(false);
    expect(out.get("p")).toEqual({ col: 0, row: 0 });
  });

  it("gives finite, consecutive layers when a cycle leaves a rank empty", () => {
    const out = layoutGraph(
      [{ key: "A" }, { key: "B" }, { key: "C" }, { key: "D" }],
      [
        { source: "A", target: "B" },
        { source: "B", target: "C" },
        { source: "C", target: "B" },
      ],
      { layout: "layered" },
    );
    const rows = [...out.values()].map((p) => p.row);
    for (const p of out.values()) {
      expect(Number.isFinite(p.col)).toBe(true);
      expect(Number.isFinite(p.row)).toBe(true);
    }
    expect([...new Set(rows)].sort()).toEqual([0, 1, 2]);
  });

  it("routes an edge around the middle of three stacked nodes at default size", () => {
    const def = { width: 180, height: 72, gapX: 72, gapY: 64 };
    const boxes = new Map([
      ["top", gridToBox({ col: 0, row: 0 }, def)],
      ["mid", gridToBox({ col: 0, row: 1 }, def)],
      ["bottom", gridToBox({ col: 0, row: 2 }, def)],
    ]);
    const [route] = routeEdges(boxes, [{ source: "top", target: "bottom" }]);
    const n = route!.d.match(/-?[\d.]+/g)!.map(Number);
    const [x0, y0, cx, cy, x1, y1] = n as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const mid = boxes.get("mid")!;
    for (let t = 0; t <= 1; t += 0.02) {
      const x = (1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t ** 2 * x1;
      const y = (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t ** 2 * y1;
      const inMid =
        x > mid.x &&
        x < mid.x + mid.width &&
        y > mid.y &&
        y < mid.y + mid.height;
      expect(inMid, `t=${t.toFixed(2)}`).toBe(false);
    }
  });
});
