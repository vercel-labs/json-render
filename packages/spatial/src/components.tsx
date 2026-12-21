"use client";

import React, {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useBoundProp, type BaseComponentProps } from "@json-render/react";
import {
  boundsOf,
  cameraTransform,
  easeInOutCubic,
  fitRect,
  interpolateCamera,
  panBy,
  zoomAt,
  type Camera,
  type Rect,
  type Size,
  type ZoomLimits,
  worldToScreen,
} from "./camera";
import type { SpatialProps } from "./catalog";
import { layoutChildren, type LayoutKind } from "./layout";

interface SpatialViewContextValue {
  register: (key: string, rect: Rect, parent: string | null) => void;
  unregister: (key: string) => void;
  focus: string | null;
  /** Selects an item. Returns false when a pointer click only ended a drag, so it isn't a selection. */
  select: (key: string, viaPointer: boolean) => boolean;
  /** Current camera zoom, for detail that depends on on-screen size */
  zoom: number;
  /** Viewport width in pixels */
  viewportWidth: number;
  /** Whether a world point is inside the viewport right now */
  onScreen: (x: number, y: number) => boolean;
}

function isEditable(target: EventTarget): boolean {
  const el = target as HTMLElement;
  return Boolean(
    el.closest?.(
      "input, textarea, select, [contenteditable='true'], [contenteditable='']",
    ),
  );
}

/** Where a child sits: its parent's world origin, the cell a layout gave it (if any), its parent and depth. */
interface Placement {
  origin: { x: number; y: number };
  cell: Rect | null;
  parent: string | null;
  depth: number;
}

const SpatialViewContext = createContext<SpatialViewContextValue | null>(null);
/** The element key of the SpatialView child being rendered. Children are keyed by their element key. */
const ItemKeyContext = createContext<string | null>(null);
const PlacementContext = createContext<Placement>({
  origin: { x: 0, y: 0 },
  cell: null,
  parent: null,
  depth: 0,
});

/** Nesting deeper than this stops rendering children, so a malformed spec can't recurse without bound. */
export const MAX_DEPTH = 12;
/** A region lays out at most this many children. */
export const MAX_CHILDREN = 200;

const childKey = (child: ReactNode): string | null =>
  isValidElement(child) && child.key != null ? String(child.key) : null;

/** Resolve a placed element's local rectangle (its layout cell, else its own props) and its world rectangle. */
function usePlacedRect(
  props: {
    x?: number | null;
    y?: number | null;
    width?: number | null;
    height?: number | null;
  },
  fallback: { width: number; height: number },
) {
  const placement = useContext(PlacementContext);
  const local: Rect = placement.cell ?? {
    x: props.x ?? 0,
    y: props.y ?? 0,
    width: props.width ?? fallback.width,
    height: props.height ?? fallback.height,
  };
  const world: Rect = {
    ...local,
    x: placement.origin.x + local.x,
    y: placement.origin.y + local.y,
  };
  return { placement, local, world };
}

/** Register a placed element with the view so the camera can fit it, and handle selecting it. */
function usePlacedElement(
  world: Rect,
  parent: string | null,
  emit: (event: string) => void,
) {
  const view = useContext(SpatialViewContext);
  const key = useContext(ItemKeyContext);
  const { x, y, width, height } = world;
  useLayoutEffect(() => {
    if (view && key) view.register(key, { x, y, width, height }, parent);
  }, [view, key, x, y, width, height, parent]);
  useEffect(() => {
    if (!view || !key) return;
    return () => view.unregister(key);
    // Unregister only when the element goes away, not on every view update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const focused = Boolean(view && key && view.focus === key);
  const activate = (viaPointer: boolean) => {
    if (view && key && !view.select(key, viaPointer)) return;
    emit("press");
  };
  const handlers = {
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      if (e.defaultPrevented) return;
      const interactive = (e.target as HTMLElement).closest?.(
        "a, button, input, select, textarea, summary, [role='button'], [contenteditable='true']",
      );
      // A click on a nested item or control belongs to it, not to this element.
      if (interactive && interactive !== e.currentTarget) return;
      e.preventDefault();
      activate(true);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (
        (e.key === "Enter" || e.key === " ") &&
        e.target === e.currentTarget
      ) {
        e.preventDefault();
        activate(false);
      }
    },
  };
  return { key, view, focused, handlers };
}

/**
 * Outlines stay 1px on screen (2px when focused) at every zoom. They are drawn as an inset shadow, because browsers
 * round borders thinner than 1px up to 1px before the camera scales them, which made outlines thicken as you zoomed in.
 * `--jr-spatial-shadow` lets a theme add its own shadow after the outline.
 */
const outlineShadow = (focused: boolean, zoom = 1): string =>
  `inset 0 0 0 ${(focused ? 2 : 1) / zoom}px ${focused ? "var(--jr-spatial-accent, #2563eb)" : "var(--jr-spatial-border, rgba(127, 127, 127, 0.35))"}, var(--jr-spatial-shadow, 0 0 #0000)`;

const DEFAULT_HEIGHT = 480;
const DEFAULT_PADDING = 24;
const DEFAULT_TRANSITION_MS = 450;
const KEY_PAN_FRACTION = 0.15;
const KEY_ZOOM_FACTOR = 1.25;

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
}

function useElementSize(
  ref: React.RefObject<HTMLElement | null>,
  fallbackHeight: number,
): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: fallbackHeight });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((s) =>
        s.width === r.width && s.height === r.height
          ? s
          : { width: r.width, height: r.height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

const controlButton: CSSProperties = {
  font: "inherit",
  fontSize: 14,
  minWidth: 32,
  height: 32,
  padding: "0 8px",
  border: "1px solid rgba(127, 127, 127, 0.35)",
  borderRadius: 6,
  background: "var(--jr-spatial-control-bg, Canvas)",
  color: "inherit",
  cursor: "pointer",
};

/**
 * A pannable, zoomable viewport. Children are laid out in world coordinates (use SpatialItem). The camera fits the
 * focused item, or every item when nothing is focused, and animates between them.
 */
export function SpatialView({
  props,
  children,
  bindings,
  emit,
}: BaseComponentProps<SpatialProps<"SpatialView">>) {
  const [boundFocus, setBoundFocus] = useBoundProp<string | null>(
    props.focus ?? null,
    bindings?.focus,
  );
  const [localFocus, setLocalFocus] = useState<string | null>(
    props.focus ?? null,
  );
  const isBound = Boolean(bindings?.focus);
  const focus = (isBound ? boundFocus : localFocus) ?? null;
  const setFocus = useCallback(
    (key: string | null) => {
      if (isBound) setBoundFocus(key);
      else setLocalFocus(key);
      emit("focus");
    },
    [emit, isBound, setBoundFocus],
  );
  useEffect(() => {
    if (!isBound) setLocalFocus(props.focus ?? null);
  }, [isBound, props.focus]);

  const limits: ZoomLimits = useMemo(
    () => ({ minZoom: props.minZoom ?? 0.05, maxZoom: props.maxZoom ?? 8 }),
    [props.minZoom, props.maxZoom],
  );
  const padding = props.padding ?? DEFAULT_PADDING;
  const height = props.height ?? DEFAULT_HEIGHT;
  const reducedMotion = usePrefersReducedMotion();
  const duration = reducedMotion
    ? 0
    : (props.transitionMs ?? DEFAULT_TRANSITION_MS);

  const viewportRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(viewportRef, height);

  const itemsRef = useRef(new Map<string, Rect>());
  const parentsRef = useRef(new Map<string, string | null>());
  const [itemsVersion, setItemsVersion] = useState(0);
  const register = useCallback(
    (key: string, rect: Rect, parent: string | null) => {
      parentsRef.current.set(key, parent);
      const prev = itemsRef.current.get(key);
      if (
        prev &&
        prev.x === rect.x &&
        prev.y === rect.y &&
        prev.width === rect.width &&
        prev.height === rect.height
      )
        return;
      itemsRef.current.set(key, rect);
      setItemsVersion((v) => v + 1);
    },
    [],
  );
  // Parent links outlive unmounting: semantic zoom unmounts a focused child when its region collapses, and Escape
  // still has to reach that region. The map is keyed by element key, so it stays as small as the spec.
  const unregister = useCallback((key: string) => {
    if (itemsRef.current.delete(key)) setItemsVersion((v) => v + 1);
  }, []);

  const target = useMemo((): Camera | null => {
    if (!size.width || !size.height) return null;
    const rect =
      (focus && itemsRef.current.get(focus)) ||
      boundsOf(itemsRef.current.values());
    return rect ? fitRect(rect, size, padding, limits) : null;
    // itemsVersion invalidates the memo when items move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, size, padding, limits, itemsVersion]);

  const [camera, setCamera] = useState<Camera | null>(null);
  const cameraRef = useRef<Camera | null>(null);
  cameraRef.current = camera;
  const userMovedRef = useRef(false);
  const frameRef = useRef<number | null>(null);

  const stopAnimation = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  const animateTo = useCallback(
    (to: Camera) => {
      stopAnimation();
      const from = cameraRef.current;
      if (!from || duration <= 0) {
        setCamera(to);
        return;
      }
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        setCamera(interpolateCamera(from, to, easeInOutCubic(t)));
        frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
      };
      frameRef.current = requestAnimationFrame(step);
    },
    [duration, stopAnimation],
  );
  useEffect(() => stopAnimation, [stopAnimation]);

  // Follow focus changes, resizes and moved items, unless the user has panned or zoomed since.
  // A new focus always moves the camera: it clears the manual-move flag before deciding.
  const followedFocusRef = useRef(focus);
  useEffect(() => {
    if (followedFocusRef.current !== focus) {
      followedFocusRef.current = focus;
      userMovedRef.current = false;
    }
    if (target && !userMovedRef.current) animateTo(target);
  }, [target, focus, animateTo]);

  const moveCamera = useCallback(
    (update: (c: Camera) => Camera) => {
      const current = cameraRef.current;
      if (!current) return;
      stopAnimation();
      userMovedRef.current = true;
      setCamera(update(current));
    },
    [stopAnimation],
  );

  const fit = useCallback(() => {
    userMovedRef.current = false;
    if (target) animateTo(target);
  }, [animateTo, target]);

  // Pointer: drag to pan, two pointers to pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; camera: Camera } | null>(null);
  const dragMovedRef = useRef(false);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragMovedRef.current = false;
    if (pointers.current.size === 2 && cameraRef.current) {
      const [a, b] = [...pointers.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      pinchRef.current = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        camera: cameraRef.current,
      };
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointers.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      const rect = viewportRef.current!.getBoundingClientRect();
      const mid = {
        x: (a.x + b.x) / 2 - rect.left,
        y: (a.y + b.y) / 2 - rect.top,
      };
      const pinch = pinchRef.current;
      const factor = Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance;
      dragMovedRef.current = true;
      moveCamera(() => zoomAt(pinch.camera, factor, mid, size, limits));
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    if (!dragMovedRef.current && Math.hypot(dx, dy) < 3) {
      pointers.current.set(e.pointerId, prev);
      return;
    }
    if (!dragMovedRef.current)
      viewportRef.current?.setPointerCapture?.(e.pointerId);
    dragMovedRef.current = true;
    moveCamera((c) => panBy(c, dx, dy));
  };
  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchRef.current = null;
  };

  // Wheel zooms around the cursor. Registered natively so preventDefault works (React wheel listeners are passive).
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      moveCamera((c) =>
        zoomAt(
          c,
          factor,
          { x: e.clientX - rect.left, y: e.clientY - rect.top },
          size,
          limits,
        ),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [moveCamera, size, limits]);

  const center = { x: size.width / 2, y: size.height / 2 };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target !== e.currentTarget) {
      if (isEditable(e.target)) return; // typing in a field inside an item is never a shortcut
      if (e.key.startsWith("Arrow")) return; // arrows inside items belong to the item
    }
    const step = Math.min(size.width, size.height) * KEY_PAN_FRACTION;
    const actions: Record<string, () => void> = {
      ArrowLeft: () => moveCamera((c) => panBy(c, step, 0)),
      ArrowRight: () => moveCamera((c) => panBy(c, -step, 0)),
      ArrowUp: () => moveCamera((c) => panBy(c, 0, step)),
      ArrowDown: () => moveCamera((c) => panBy(c, 0, -step)),
      "+": () =>
        moveCamera((c) => zoomAt(c, KEY_ZOOM_FACTOR, center, size, limits)),
      "=": () =>
        moveCamera((c) => zoomAt(c, KEY_ZOOM_FACTOR, center, size, limits)),
      "-": () =>
        moveCamera((c) => zoomAt(c, 1 / KEY_ZOOM_FACTOR, center, size, limits)),
      "0": fit,
      Escape: () => {
        if (focus !== null) setFocus(parentsRef.current.get(focus) ?? null);
        else fit();
      },
    };
    const action = actions[e.key];
    if (action) {
      e.preventDefault();
      action();
    }
  };

  const select = useCallback(
    (key: string, viaPointer: boolean) => {
      if (viaPointer && dragMovedRef.current) return false; // the pointer was dragging, not selecting
      if (key === focus) fit();
      else setFocus(key);
      return true;
    },
    [fit, focus, setFocus],
  );

  const zoom = camera?.zoom ?? 1;
  const contextValue = useMemo(
    () => ({
      register,
      unregister,
      focus,
      select,
      zoom,
      viewportWidth: size.width,
      onScreen: (x: number, y: number) => {
        if (!camera || !size.width) return true;
        const p = worldToScreen({ x, y }, camera, size);
        return p.x >= 0 && p.x <= size.width && p.y >= 0 && p.y <= size.height;
      },
    }),
    [register, unregister, focus, select, zoom, size, camera],
  );

  return (
    <SpatialViewContext.Provider value={contextValue}>
      <div
        ref={viewportRef}
        role="group"
        aria-roledescription="zoomable view"
        aria-label={props.label ?? undefined}
        tabIndex={0}
        data-spatial-view=""
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        style={{
          position: "relative",
          overflow: "hidden",
          height,
          touchAction: "none",
          outlineOffset: 2,
        }}
      >
        <div
          data-spatial-world=""
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            transformOrigin: "0 0",
            transform: camera ? cameraTransform(camera, size) : undefined,
            visibility: camera ? "visible" : "hidden",
          }}
        >
          {Children.map(children, (child) => (
            <ItemKeyContext.Provider value={childKey(child)}>
              {child}
            </ItemKeyContext.Provider>
          ))}
        </div>
        {props.controls !== false && (
          <div
            role="toolbar"
            aria-label="View controls"
            style={{
              position: "absolute",
              right: 8,
              bottom: 8,
              display: "flex",
              gap: 4,
            }}
          >
            <button
              type="button"
              style={controlButton}
              aria-label="Zoom in"
              onClick={() =>
                moveCamera((c) =>
                  zoomAt(c, KEY_ZOOM_FACTOR, center, size, limits),
                )
              }
            >
              +
            </button>
            <button
              type="button"
              style={controlButton}
              aria-label="Zoom out"
              onClick={() =>
                moveCamera((c) =>
                  zoomAt(c, 1 / KEY_ZOOM_FACTOR, center, size, limits),
                )
              }
            >
              −
            </button>
            <button type="button" style={controlButton} onClick={fit}>
              Fit
            </button>
          </div>
        )}
      </div>
    </SpatialViewContext.Provider>
  );
}

/** A box in a SpatialView or SpatialRegion that holds any components; selecting it focuses the view on it. */
export function SpatialItem({
  props,
  children,
  emit,
}: BaseComponentProps<SpatialProps<"SpatialItem">>) {
  const { placement, local, world } = usePlacedRect(props, {
    width: 320,
    height: 200,
  });
  const { key, view, focused, handlers } = usePlacedElement(
    world,
    placement.parent,
    emit,
  );
  const outline = props.appearance !== "none";
  return (
    <div
      data-spatial-item={key ?? ""}
      role="button"
      tabIndex={0}
      aria-label={props.label ?? undefined}
      aria-current={focused ? "true" : undefined}
      {...handlers}
      style={{
        position: "absolute",
        left: local.x,
        top: local.y,
        width: local.width,
        height: local.height,
        boxSizing: "border-box",
        overflow: "hidden",
        cursor: "pointer",
        borderRadius: outline ? 8 : undefined,
        boxShadow: outline ? outlineShadow(focused, view?.zoom) : undefined,
      }}
    >
      <PlacementContext.Provider
        value={{
          origin: { x: world.x, y: world.y },
          cell: null,
          parent: key,
          depth: placement.depth + 1,
        }}
      >
        {children as ReactNode}
      </PlacementContext.Provider>
    </div>
  );
}

/**
 * A titled group that lays out its children automatically. It shows its title and summary until it is `detailAt`
 * pixels wide on screen, then mounts and shows its children, so nested regions become an overview you zoom into.
 */
export function SpatialRegion({
  props,
  children,
  emit,
}: BaseComponentProps<SpatialProps<"SpatialRegion">>) {
  const { placement, local, world } = usePlacedRect(props, {
    width: 800,
    height: 500,
  });
  const { key, view, focused, handlers } = usePlacedElement(
    world,
    placement.parent,
    emit,
  );
  const circle = props.shape === "circle";
  const layout: LayoutKind = props.layout ?? (circle ? "radial" : "grid");
  const gap = props.gap ?? Math.min(local.width, local.height) * 0.04;

  const shown = collectChildren(children).slice(0, MAX_CHILDREN);
  const tooDeep = placement.depth >= MAX_DEPTH;
  const screenWidth = local.width * (view?.zoom ?? 1);
  const expanded =
    shown.length > 0 && !tooDeep && screenWidth >= (props.detailAt ?? 280);

  // Content area: below the title band for rectangles, the whole circle for radial layouts.
  const header = circle
    ? 0
    : Math.min(local.height * 0.18, Math.max(local.width * 0.06, 24) * 1.8);
  const bx = circle ? 0 : gap;
  const by = circle ? 0 : header;
  const bw = circle ? local.width : Math.max(1, local.width - 2 * gap);
  const bh = circle ? local.height : Math.max(1, local.height - header - gap);
  const { cells, hole } = useMemo(
    () =>
      layoutChildren(
        layout,
        shown.length,
        { x: bx, y: by, width: bw, height: bh },
        gap,
      ),
    [layout, shown.length, bx, by, bw, bh, gap],
  );

  // Text is sized on screen, not in the world, so it stays readable at any zoom and never grows into a wall of
  // letters behind the focused region. Sizes below are screen pixels, divided by zoom to get world units.
  const zoom = view?.zoom ?? 1;
  const clamp = (v: number, lo: number, hi: number) =>
    Math.min(hi, Math.max(lo, v));
  // A region without children may fill the view, so its title can grow larger than one in a ring.
  const titlePx = clamp(
    screenWidth * (expanded ? 0.045 : 0.085),
    12,
    expanded ? 34 : shown.length ? 26 : 40,
  );
  const summaryPx = clamp(titlePx * 0.62, 11.5, shown.length ? 18 : 22);
  const titleSize = titlePx / zoom;
  // A region much wider than the viewport is context around the focus: keep its outline, drop its label.
  // Labels whose region's middle is off screen would only show as cut-off words at the edge.
  const labelled =
    (!view?.viewportWidth || screenWidth <= view.viewportWidth * 2.2) &&
    (!view ||
      view.onScreen(world.x + world.width / 2, world.y + world.height / 2));
  const showSummary =
    Boolean(props.summary) &&
    (!expanded || Boolean(hole)) &&
    screenWidth >= 150;
  const centred = circle || !expanded;
  return (
    <div
      data-spatial-region={key ?? ""}
      data-depth={placement.depth}
      data-expanded={expanded ? "" : undefined}
      role="button"
      tabIndex={0}
      aria-label={
        [props.title, props.summary].filter(Boolean).join(". ") || undefined
      }
      aria-current={focused ? "true" : undefined}
      aria-expanded={shown.length ? expanded : undefined}
      {...handlers}
      style={{
        position: "absolute",
        left: local.x,
        top: local.y,
        width: local.width,
        height: local.height,
        boxSizing: "border-box",
        cursor: "pointer",
        borderRadius: circle ? "50%" : 12,
        boxShadow: outlineShadow(focused, view?.zoom),
        background: "var(--jr-spatial-region-bg, transparent)",
      }}
    >
      <div
        aria-hidden="true"
        style={{
          position: "absolute",
          // In a circle, text stays inside its inner square-ish area (72% of the width) instead of the full width.
          left: expanded && hole ? hole.x : circle ? local.width * 0.14 : 0,
          top: expanded && hole ? hole.y : 0,
          width:
            expanded && hole
              ? hole.width
              : circle
                ? local.width * 0.72
                : local.width,
          height: expanded ? (hole ? hole.height : header) : local.height,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: centred ? "center" : "flex-start",
          textAlign: centred ? "center" : "left",
          padding: expanded && !hole ? `0 ${gap}px` : titleSize * 0.6,
          boxSizing: "border-box",
          pointerEvents: "none",
          visibility: labelled ? undefined : "hidden",
        }}
      >
        {props.title && (
          <div
            data-spatial-title=""
            style={{
              fontSize: titleSize,
              fontWeight: 600,
              lineHeight: 1.2,
              fontFamily: "var(--jr-spatial-title-font, inherit)",
            }}
          >
            {props.title}
          </div>
        )}
        {showSummary && (
          <div
            data-spatial-summary=""
            style={{
              fontSize: summaryPx / zoom,
              lineHeight: 1.35,
              color: "var(--jr-spatial-muted, inherit)",
              opacity:
                "var(--jr-spatial-muted-opacity, 0.75)" as unknown as number,
              marginTop: titleSize * 0.3,
              display: "-webkit-box",
              WebkitBoxOrient: "vertical",
              // The middle of a radial region has room for more of the summary.
              WebkitLineClamp: expanded && hole ? 7 : 4,
              overflow: "hidden",
            }}
          >
            {props.summary}
          </div>
        )}
      </div>
      {expanded &&
        shown.map(({ key: k, node }, i) => {
          const cell = (k && props.placement?.[k]) || cells[i] || null;
          const child = (
            <PlacementContext.Provider
              value={{
                // Inside a cell box, positions are relative to the box; the world position is unchanged.
                origin: cell
                  ? { x: world.x + cell.x, y: world.y + cell.y }
                  : { x: world.x, y: world.y },
                cell: cell
                  ? { x: 0, y: 0, width: cell.width, height: cell.height }
                  : null,
                parent: key,
                depth: placement.depth + 1,
              }}
            >
              {node}
            </PlacementContext.Provider>
          );
          return (
            <ItemKeyContext.Provider key={k ?? i} value={k}>
              {cell ? (
                // Any catalog component lands in its cell, not only SpatialItem and SpatialRegion.
                <div
                  data-spatial-cell=""
                  style={{
                    position: "absolute",
                    left: cell.x,
                    top: cell.y,
                    width: cell.width,
                    height: cell.height,
                  }}
                >
                  {child}
                </div>
              ) : (
                child
              )}
            </ItemKeyContext.Provider>
          );
        })}
    </div>
  );
}

function collectChildren(
  children: ReactNode,
): { key: string | null; node: ReactNode }[] {
  const out: { key: string | null; node: ReactNode }[] = [];
  Children.forEach(children, (child) => {
    if (child != null && child !== false)
      out.push({ key: childKey(child), node: child });
  });
  return out;
}

/** Registry implementations for `spatialComponentDefinitions`. */
export const spatialComponents = { SpatialView, SpatialItem, SpatialRegion };
