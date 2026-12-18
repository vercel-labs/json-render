/**
 * Deterministic layouts for spatial regions. Each function returns one cell per child, in the region's local
 * coordinates, inside `box`. The same input always gives the same cells.
 */
import type { Rect } from "./camera";

export type LayoutKind = "grid" | "row" | "column" | "radial";

export interface LayoutResult {
  cells: Rect[];
  /** Space left free in the middle (radial only), for the region's own label */
  hole: Rect | null;
}

export function gridLayout(
  count: number,
  box: Rect,
  gap: number,
): LayoutResult {
  if (count <= 0) return { cells: [], hole: null };
  const aspect = box.width / Math.max(box.height, 1e-6);
  const columns = Math.max(
    1,
    Math.min(count, Math.round(Math.sqrt(count * aspect)) || 1),
  );
  const rows = Math.ceil(count / columns);
  const width = (box.width - gap * (columns - 1)) / columns;
  const height = (box.height - gap * (rows - 1)) / rows;
  const cells = Array.from({ length: count }, (_, i) => ({
    x: box.x + (i % columns) * (width + gap),
    y: box.y + Math.floor(i / columns) * (height + gap),
    width: Math.max(1, width),
    height: Math.max(1, height),
  }));
  return { cells, hole: null };
}

export function rowLayout(count: number, box: Rect, gap: number): LayoutResult {
  if (count <= 0) return { cells: [], hole: null };
  const width = (box.width - gap * (count - 1)) / count;
  return {
    cells: Array.from({ length: count }, (_, i) => ({
      x: box.x + i * (width + gap),
      y: box.y,
      width: Math.max(1, width),
      height: box.height,
    })),
    hole: null,
  };
}

export function columnLayout(
  count: number,
  box: Rect,
  gap: number,
): LayoutResult {
  if (count <= 0) return { cells: [], hole: null };
  const height = (box.height - gap * (count - 1)) / count;
  return {
    cells: Array.from({ length: count }, (_, i) => ({
      x: box.x,
      y: box.y + i * (height + gap),
      width: box.width,
      height: Math.max(1, height),
    })),
    hole: null,
  };
}

/**
 * Equal circles on a ring, clockwise from 12 o'clock, leaving a hole in the middle for the region's label. Each cell is
 * the square around one circle: the circles never overlap, but neighbouring squares can, so use it for circular
 * children (SpatialRegion with shape "circle").
 */
export function radialLayout(count: number, box: Rect): LayoutResult {
  if (count <= 0) return { cells: [], hole: null };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const radius = Math.min(box.width, box.height) / 2;
  // Unit child radius 1 on a ring of radius rho; never closer than 2.2 so the middle keeps room for a label.
  const rho =
    count === 1 ? 2.2 : Math.max((1 / Math.sin(Math.PI / count)) * 1.08, 2.2);
  const scale = (radius * 0.96) / (rho + 1);
  const child = scale;
  const cells = Array.from({ length: count }, (_, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / count;
    const x = cx + Math.cos(angle) * rho * scale;
    const y = cy + Math.sin(angle) * rho * scale;
    return { x: x - child, y: y - child, width: child * 2, height: child * 2 };
  });
  const holeRadius = (rho - 1) * scale * 0.92;
  return {
    cells,
    hole: {
      x: cx - holeRadius,
      y: cy - holeRadius,
      width: holeRadius * 2,
      height: holeRadius * 2,
    },
  };
}

export function layoutChildren(
  kind: LayoutKind,
  count: number,
  box: Rect,
  gap: number,
): LayoutResult {
  switch (kind) {
    case "row":
      return rowLayout(count, box, gap);
    case "column":
      return columnLayout(count, box, gap);
    case "radial":
      return radialLayout(count, box);
    default:
      return gridLayout(count, box, gap);
  }
}
