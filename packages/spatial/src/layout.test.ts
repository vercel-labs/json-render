import { describe, expect, it } from "vitest";
import { gridLayout, layoutChildren, radialLayout, rowLayout } from "./layout";

const box = { x: 10, y: 20, width: 900, height: 400 };
const inside = (r: { x: number; y: number; width: number; height: number }) =>
  r.x >= box.x - 1e-6 &&
  r.y >= box.y - 1e-6 &&
  r.x + r.width <= box.x + box.width + 1e-6 &&
  r.y + r.height <= box.y + box.height + 1e-6;
const overlaps = (a: typeof box, b: typeof box) =>
  a.x < b.x + b.width - 1e-6 &&
  b.x < a.x + a.width - 1e-6 &&
  a.y < b.y + b.height - 1e-6 &&
  b.y < a.y + a.height - 1e-6;

describe("layouts", () => {
  it("radial keeps its circles inside the region's circle without overlaps", () => {
    const square = { x: 0, y: 0, width: 600, height: 600 };
    for (const count of [1, 2, 3, 7, 12]) {
      const circles = radialLayout(count, square).cells.map((c) => ({
        x: c.x + c.width / 2,
        y: c.y + c.height / 2,
        r: c.width / 2,
      }));
      circles.forEach((c) =>
        expect(Math.hypot(c.x - 300, c.y - 300) + c.r).toBeLessThanOrEqual(
          300 + 1e-6,
        ),
      );
      for (let i = 0; i < circles.length; i++)
        for (let j = i + 1; j < circles.length; j++) {
          const a = circles[i]!;
          const b = circles[j]!;
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(
            a.r + b.r - 1e-6,
          );
        }
    }
  });

  it.each(["grid", "row", "column"] as const)(
    "%s keeps cells inside the box without overlaps",
    (kind) => {
      for (const count of [1, 2, 3, 7, 12]) {
        const { cells } = layoutChildren(kind, count, box, 12);
        expect(cells).toHaveLength(count);
        cells.forEach((c) => expect(inside(c)).toBe(true));
        for (let i = 0; i < cells.length; i++)
          for (let j = i + 1; j < cells.length; j++)
            expect(overlaps(cells[i]!, cells[j]!)).toBe(false);
      }
    },
  );

  it("is deterministic", () => {
    expect(radialLayout(8, box)).toEqual(radialLayout(8, box));
    expect(gridLayout(5, box, 8)).toEqual(gridLayout(5, box, 8));
  });

  it("places radial children clockwise from the top, around a hole for the label", () => {
    const { cells, hole } = radialLayout(4, {
      x: 0,
      y: 0,
      width: 400,
      height: 400,
    });
    const centres = cells.map((c) => ({
      x: c.x + c.width / 2,
      y: c.y + c.height / 2,
    }));
    expect(centres[0]!.x).toBeCloseTo(200);
    expect(centres[0]!.y).toBeLessThan(200);
    expect(centres[1]!.x).toBeGreaterThan(200);
    expect(hole).not.toBeNull();
    cells.forEach((c) => expect(overlaps(c, hole!)).toBe(false));
  });

  it("returns nothing for no children", () => {
    expect(rowLayout(0, box, 4).cells).toEqual([]);
  });
});
