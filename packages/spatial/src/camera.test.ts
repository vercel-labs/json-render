import { describe, expect, it } from "vitest";
import {
  boundsOf,
  cameraTransform,
  clampZoom,
  fitRect,
  interpolateCamera,
  panBy,
  screenToWorld,
  worldToScreen,
  zoomAt,
} from "./camera";

const viewport = { width: 800, height: 480 };

describe("camera math", () => {
  it("fits a rectangle in the padded viewport, centred", () => {
    const camera = fitRect(
      { x: 0, y: 0, width: 1100, height: 100 },
      viewport,
      24,
    );
    expect(camera.x).toBe(550);
    expect(camera.y).toBe(50);
    expect(camera.zoom).toBeCloseTo(752 / 1100);
  });

  it("clamps zoom to the limits, including for empty or invalid sizes", () => {
    expect(
      fitRect({ x: 0, y: 0, width: 1, height: 1 }, viewport, 0, {
        minZoom: 0.1,
        maxZoom: 4,
      }).zoom,
    ).toBe(4);
    expect(clampZoom(Number.NaN, { minZoom: 0.1, maxZoom: 4 })).toBe(0.1);
    expect(clampZoom(-2)).toBe(0.05);
  });

  it("converts between world and screen in both directions", () => {
    const camera = { x: 120, y: -40, zoom: 2.5 };
    const p = { x: 300, y: 17 };
    const back = screenToWorld(
      worldToScreen(p, camera, viewport),
      camera,
      viewport,
    );
    expect(back.x).toBeCloseTo(p.x);
    expect(back.y).toBeCloseTo(p.y);
  });

  it("keeps the point under the cursor fixed while zooming", () => {
    const camera = { x: 0, y: 0, zoom: 1 };
    const cursor = { x: 600, y: 100 };
    const before = screenToWorld(cursor, camera, viewport);
    const after = zoomAt(camera, 3, cursor, viewport);
    const moved = screenToWorld(cursor, after, viewport);
    expect(after.zoom).toBe(3);
    expect(moved.x).toBeCloseTo(before.x);
    expect(moved.y).toBeCloseTo(before.y);
  });

  it("pans by screen distance", () => {
    expect(panBy({ x: 0, y: 0, zoom: 2 }, 100, -50)).toEqual({
      x: -50,
      y: 25,
      zoom: 2,
    });
  });

  it("interpolates zoom in log space and hits both ends exactly", () => {
    const a = { x: 0, y: 0, zoom: 1 };
    const b = { x: 100, y: 50, zoom: 16 };
    expect(interpolateCamera(a, b, 0)).toEqual(a);
    expect(interpolateCamera(a, b, 1).zoom).toBeCloseTo(16);
    expect(interpolateCamera(a, b, 0.5).zoom).toBeCloseTo(4);
    expect(interpolateCamera(a, b, 2).x).toBe(100);
  });

  it("finds the bounds of several rectangles, or null for none", () => {
    expect(boundsOf([])).toBeNull();
    expect(
      boundsOf([
        { x: 0, y: 0, width: 10, height: 10 },
        { x: -5, y: 20, width: 10, height: 5 },
      ]),
    ).toEqual({ x: -5, y: 0, width: 15, height: 25 });
  });

  it("produces the same transform for the same input", () => {
    const camera = fitRect(
      { x: 10, y: 20, width: 300, height: 200 },
      viewport,
      24,
    );
    expect(cameraTransform(camera, viewport)).toBe(
      cameraTransform({ ...camera }, viewport),
    );
  });
});
