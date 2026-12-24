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
} from "./camera";
import type { SpatialProps } from "./catalog";

interface SpatialViewContextValue {
  register: (key: string, rect: Rect) => void;
  unregister: (key: string) => void;
  focus: string | null;
  /** Selects an item. Returns false when a pointer click only ended a drag, so it isn't a selection. */
  select: (key: string, viaPointer: boolean) => boolean;
}

function isEditable(target: EventTarget): boolean {
  const el = target as HTMLElement;
  return Boolean(
    el.closest?.(
      "input, textarea, select, [contenteditable='true'], [contenteditable='']",
    ),
  );
}

const SpatialViewContext = createContext<SpatialViewContextValue | null>(null);
/** The element key of the SpatialView child being rendered. Children are keyed by their element key. */
const ItemKeyContext = createContext<string | null>(null);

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
  const [itemsVersion, setItemsVersion] = useState(0);
  const register = useCallback((key: string, rect: Rect) => {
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
  }, []);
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
        if (focus !== null) setFocus(null);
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

  const contextValue = useMemo(
    () => ({ register, unregister, focus, select }),
    [register, unregister, focus, select],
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
            <ItemKeyContext.Provider
              value={
                isValidElement(child) && child.key != null
                  ? String(child.key)
                  : null
              }
            >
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

/** A region of a SpatialView in world coordinates. Holds any components; selecting it focuses the view on it. */
export function SpatialItem({
  props,
  children,
  emit,
}: BaseComponentProps<SpatialProps<"SpatialItem">>) {
  const view = useContext(SpatialViewContext);
  const key = useContext(ItemKeyContext);
  const { x, y, width, height } = props;

  useLayoutEffect(() => {
    if (!view || !key) return;
    view.register(key, { x, y, width, height });
  }, [view, key, x, y, width, height]);
  useEffect(() => {
    if (!view || !key) return;
    return () => view.unregister(key);
    // Unregister only when the item goes away, not on every view update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const focused = Boolean(view && key && view.focus === key);
  const activate = (viaPointer: boolean) => {
    if (view && key && !view.select(key, viaPointer)) return;
    emit("press");
  };
  const fromInteractiveChild = (target: EventTarget, current: EventTarget) => {
    const el = target as HTMLElement;
    const interactive = el.closest?.(
      "a, button, input, select, textarea, summary, [role='button'], [contenteditable='true']",
    );
    return Boolean(interactive && interactive !== current);
  };

  const outline = props.appearance !== "none";
  return (
    <div
      data-spatial-item={key ?? ""}
      role="button"
      tabIndex={0}
      aria-label={props.label ?? undefined}
      aria-current={focused ? "true" : undefined}
      onClick={(e) => {
        if (!fromInteractiveChild(e.target, e.currentTarget)) activate(true);
      }}
      onKeyDown={(e) => {
        if (
          (e.key === "Enter" || e.key === " ") &&
          e.target === e.currentTarget
        ) {
          e.preventDefault();
          activate(false);
        }
      }}
      style={{
        position: "absolute",
        left: x,
        top: y,
        width,
        height,
        boxSizing: "border-box",
        overflow: "hidden",
        cursor: "pointer",
        borderRadius: outline ? 8 : undefined,
        border: outline
          ? `1px solid ${focused ? "var(--jr-spatial-accent, #2563eb)" : "var(--jr-spatial-border, rgba(127, 127, 127, 0.35))"}`
          : undefined,
      }}
    >
      {children as ReactNode}
    </div>
  );
}

/** Registry implementations for `spatialComponentDefinitions`. */
export const spatialComponents = { SpatialView, SpatialItem };
