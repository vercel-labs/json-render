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
