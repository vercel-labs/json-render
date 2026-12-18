/**
 * Framework-free camera math for spatial views. A camera is the world point shown at the centre of the viewport
 * plus a zoom factor (screen pixels per world unit). All functions are pure and deterministic.
 */

export interface Camera {
  /** World x shown at the horizontal centre of the viewport */
  x: number;
  /** World y shown at the vertical centre of the viewport */
  y: number;
  /** Screen pixels per world unit */
  zoom: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface ZoomLimits {
  minZoom: number;
  maxZoom: number;
}

export const DEFAULT_ZOOM_LIMITS: ZoomLimits = { minZoom: 0.05, maxZoom: 8 };

export function clampZoom(
  zoom: number,
  limits: ZoomLimits = DEFAULT_ZOOM_LIMITS,
): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return limits.minZoom;
  return Math.min(limits.maxZoom, Math.max(limits.minZoom, zoom));
}

/** The smallest rectangle that contains every rectangle, or null for an empty list. */
export function boundsOf(rects: Iterable<Rect>): Rect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** A camera that shows the whole rectangle, centred, with `padding` screen pixels around it. */
export function fitRect(
  rect: Rect,
  viewport: Size,
  padding = 24,
  limits: ZoomLimits = DEFAULT_ZOOM_LIMITS,
): Camera {
  const availableWidth = Math.max(1, viewport.width - 2 * padding);
  const availableHeight = Math.max(1, viewport.height - 2 * padding);
  const zoom = clampZoom(
    Math.min(
      availableWidth / Math.max(rect.width, 1e-6),
      availableHeight / Math.max(rect.height, 1e-6),
    ),
    limits,
  );
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, zoom };
}

export function worldToScreen(
  point: Point,
  camera: Camera,
  viewport: Size,
): Point {
  return {
    x: (point.x - camera.x) * camera.zoom + viewport.width / 2,
    y: (point.y - camera.y) * camera.zoom + viewport.height / 2,
  };
}

export function screenToWorld(
  point: Point,
  camera: Camera,
  viewport: Size,
): Point {
  return {
    x: (point.x - viewport.width / 2) / camera.zoom + camera.x,
    y: (point.y - viewport.height / 2) / camera.zoom + camera.y,
  };
}

/** Zoom by `factor` while keeping the world point under `screenPoint` where it is. */
export function zoomAt(
  camera: Camera,
  factor: number,
  screenPoint: Point,
  viewport: Size,
  limits: ZoomLimits = DEFAULT_ZOOM_LIMITS,
): Camera {
  const zoom = clampZoom(camera.zoom * factor, limits);
  const anchor = screenToWorld(screenPoint, camera, viewport);
  return {
    zoom,
    x: anchor.x - (screenPoint.x - viewport.width / 2) / zoom,
    y: anchor.y - (screenPoint.y - viewport.height / 2) / zoom,
  };
}

/** Move the view by a distance in screen pixels (dragging right moves the content right). */
export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return {
    ...camera,
    x: camera.x - dx / camera.zoom,
    y: camera.y - dy / camera.zoom,
  };
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * The camera part-way between two cameras, `t` from 0 to 1. Zoom moves in log space so a transition across a large
 * zoom range looks even instead of rushing at one end.
 */
export function interpolateCamera(from: Camera, to: Camera, t: number): Camera {
  const k = Math.min(1, Math.max(0, t));
  return {
    x: from.x + (to.x - from.x) * k,
    y: from.y + (to.y - from.y) * k,
    zoom: Math.exp(
      Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * k,
    ),
  };
}

/** The CSS transform that places world content for this camera (apply with `transform-origin: 0 0`). */
export function cameraTransform(camera: Camera, viewport: Size): string {
  const tx = viewport.width / 2 - camera.x * camera.zoom;
  const ty = viewport.height / 2 - camera.y * camera.zoom;
  return `translate(${tx}px, ${ty}px) scale(${camera.zoom})`;
}

export function camerasEqual(a: Camera, b: Camera, epsilon = 1e-6): boolean {
  return (
    Math.abs(a.x - b.x) < epsilon &&
    Math.abs(a.y - b.y) < epsilon &&
    Math.abs(a.zoom - b.zoom) < epsilon
  );
}
