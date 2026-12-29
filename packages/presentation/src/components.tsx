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
import type { PresentationProps } from "./catalog";

/** Height with a stage and no height set: the stage and the scene captions are positioned, so they add none. */
const DEFAULT_STAGE_HEIGHT = 560;

interface SceneInfo {
  title: string;
  summary: string | null;
}

interface PresentationContextValue {
  current: string | null;
  register: (key: string, info: SceneInfo) => void;
  unregister: (key: string) => void;
  staged: boolean;
}

const PresentationContext = createContext<PresentationContextValue | null>(
  null,
);
const SceneKeyContext = createContext<string | null>(null);

const childKey = (child: ReactNode): string | null =>
  isValidElement(child) && child.key != null ? String(child.key) : null;

const button: CSSProperties = {
  font: "inherit",
  fontSize: 14,
  minWidth: 36,
  height: 34,
  padding: "0 10px",
  border: "1px solid rgba(127, 127, 127, 0.35)",
  borderRadius: 8,
  background: "var(--jr-presentation-control-bg, Canvas)",
  color: "inherit",
  cursor: "pointer",
};

const visuallyHidden: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};

/**
 * Scenes shown one at a time in their order. The current scene is bindable state, so it can drive the URL or other
 * components. A `stage` slot keeps content (such as a SpatialView) across scenes, with each scene shown as a caption.
 */
export function Presentation({
  props,
  children,
  slots,
  bindings,
  emit,
}: BaseComponentProps<PresentationProps<"Presentation">>) {
  const keys: string[] = [];
  Children.forEach(children, (child) => {
    const key = childKey(child);
    if (key) keys.push(key);
  });
  const [bound, setBound] = useBoundProp<string | null>(
    props.scene ?? null,
    bindings?.scene,
  );
  const [local, setLocal] = useState<string | null>(props.scene ?? null);
  const isBound = Boolean(bindings?.scene);
  const requested = (isBound ? bound : local) ?? null;
  const current =
    requested && keys.includes(requested) ? requested : (keys[0] ?? null);
  const index = current ? keys.indexOf(current) : -1;

  const go = useCallback(
    (key: string | null) => {
      if (!key || key === current) return;
      if (isBound) setBound(key);
      else setLocal(key);
      emit("change");
    },
    [current, emit, isBound, setBound],
  );
  useEffect(() => {
    if (!isBound) setLocal(props.scene ?? null);
  }, [isBound, props.scene]);

  const [infos, setInfos] = useState(() => new Map<string, SceneInfo>());
  const register = useCallback((key: string, info: SceneInfo) => {
    setInfos((prev) => {
      const old = prev.get(key);
      if (old && old.title === info.title && old.summary === info.summary)
        return prev;
      return new Map(prev).set(key, info);
    });
  }, []);
  const unregister = useCallback((key: string) => {
    setInfos((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);
  const staged = Boolean(slots?.stage);
  const context = useMemo(
    () => ({ current, register, unregister, staged }),
    [current, register, unregister, staged],
  );

  const [overview, setOverview] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () =>
      setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void rootRef.current?.requestFullscreen?.().catch(() => {});
  };

  const next = () => go(keys[index + 1] ?? null);
  const prev = () => go(keys[index - 1] ?? null);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']"))
      return;
    // Keys aimed at an interactive child (a zoomable view, a button) stay with it, except paging keys.
    const own =
      target === e.currentTarget || !target.closest("[tabindex], button, a");
    const actions: Record<string, (() => void) | undefined> = {
      ArrowRight: own ? next : undefined,
      ArrowLeft: own ? prev : undefined,
      " ": own ? next : undefined,
      PageDown: next,
      PageUp: prev,
      Home: own ? () => go(keys[0] ?? null) : undefined,
      End: own ? () => go(keys[keys.length - 1] ?? null) : undefined,
      o: () => setOverview((v) => !v),
      O: () => setOverview((v) => !v),
      Escape: overview ? () => setOverview(false) : undefined,
    };
    const action = actions[e.key];
    if (action) {
      e.preventDefault();
      action();
    }
  };

  const title = current ? infos.get(current)?.title : undefined;
  const duration = props.transitionMs ?? 200;

  return (
    <PresentationContext.Provider value={context}>
      <div
        ref={rootRef}
        role="region"
        aria-roledescription="presentation"
        aria-label={props.label ?? undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        data-presentation=""
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          height: fullscreen
            ? "100%"
            : (props.height ?? (staged ? DEFAULT_STAGE_HEIGHT : undefined)),
          background: fullscreen
            ? "var(--jr-presentation-bg, Canvas)"
            : undefined,
          color: "inherit",
          outlineOffset: 2,
        }}
      >
        <div aria-live="polite" style={visuallyHidden}>
          {title ? `Scene ${index + 1} of ${keys.length}: ${title}` : ""}
        </div>
        <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
          {staged && (
            <div style={{ position: "absolute", inset: 0 }}>{slots!.stage}</div>
          )}
          {Children.map(children, (child) => (
            <SceneKeyContext.Provider value={childKey(child)}>
              <SceneTransition
                active={childKey(child) === current}
                duration={duration}
              >
                {child}
              </SceneTransition>
            </SceneKeyContext.Provider>
          ))}
          {overview && (
            <nav
              aria-label="Scenes"
              style={{
                position: "absolute",
                inset: 0,
                overflow: "auto",
                padding: 16,
                background: "var(--jr-presentation-bg, Canvas)",
                zIndex: 2,
              }}
            >
              <ol
                style={{
                  listStyle: "none",
                  margin: 0,
                  padding: 0,
                  display: "grid",
                  gap: 8,
                  gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
                }}
              >
                {keys.map((key, i) => (
                  <li key={key}>
                    <button
                      type="button"
                      aria-current={key === current ? "step" : undefined}
                      onClick={() => {
                        go(key);
                        setOverview(false);
                        rootRef.current?.focus();
                      }}
                      style={{
                        ...button,
                        width: "100%",
                        height: "auto",
                        minHeight: 64,
                        padding: 12,
                        textAlign: "left",
                        // Set the whole border: overriding only its color can drop the shorthand's color.
                        border:
                          key === current
                            ? "1px solid var(--jr-presentation-accent, #2563eb)"
                            : button.border,
                      }}
                    >
                      <span
                        style={{ display: "block", fontSize: 12, opacity: 0.7 }}
                      >
                        {i + 1}
                      </span>
                      <span style={{ display: "block", fontWeight: 600 }}>
                        {infos.get(key)?.title ?? key}
                      </span>
                      {infos.get(key)?.summary && (
                        <span
                          style={{
                            display: "block",
                            fontSize: 13,
                            opacity: 0.75,
                          }}
                        >
                          {infos.get(key)!.summary}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ol>
            </nav>
          )}
        </div>
        {props.controls !== false && (
          <div
            role="toolbar"
            aria-label="Presentation controls"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: 8,
              borderTop: "1px solid rgba(127, 127, 127, 0.25)",
            }}
          >
            <button
              type="button"
              style={button}
              onClick={prev}
              disabled={index <= 0}
              aria-label="Previous scene"
            >
              ←
            </button>
            <span style={{ fontSize: 14, minWidth: 64, textAlign: "center" }}>
              {index + 1} of {keys.length}
            </span>
            <button
              type="button"
              style={button}
              onClick={next}
              disabled={index >= keys.length - 1}
              aria-label="Next scene"
            >
              →
            </button>
            <span
              style={{
                flex: 1,
                fontSize: 14,
                opacity: 0.75,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {title}
            </span>
            <button
              type="button"
              style={button}
              aria-pressed={overview}
              onClick={() => setOverview((v) => !v)}
            >
              All scenes
            </button>
            <button
              type="button"
              style={button}
              aria-pressed={fullscreen}
              onClick={toggleFullscreen}
            >
              {fullscreen ? "Exit full screen" : "Full screen"}
            </button>
          </div>
        )}
      </div>
    </PresentationContext.Provider>
  );
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
  }, []);
  return reduced;
}

function SceneTransition({
  active,
  duration,
  children,
}: {
  active: boolean;
  duration: number;
  children: ReactNode;
}) {
  const reduced = usePrefersReducedMotion();
  const fade = reduced || !duration ? 0 : duration;
  // Inactive scenes stay mounted but invisible, so opacity can fade. On the way out, visibility switches only after
  // the fade, so `inert` takes the leaving scene out of the tab order and stops its controls right away.
  return (
    <div
      inert={!active}
      aria-hidden={active ? undefined : true}
      data-scene-active={active ? "" : undefined}
      style={{
        height: "100%",
        ...(active ? {} : { position: "absolute", inset: 0 }),
        opacity: active ? 1 : 0,
        visibility: active ? "visible" : "hidden",
        pointerEvents: active ? undefined : "none",
        transition: fade
          ? `opacity ${fade}ms ease, visibility 0s linear ${active ? 0 : fade}ms`
          : undefined,
      }}
    >
      {children}
    </div>
  );
}

/** One scene of a Presentation. Emits `enter` when it becomes the current scene. */
export function Scene({
  props,
  children,
  emit,
}: BaseComponentProps<PresentationProps<"Scene">>) {
  const presentation = useContext(PresentationContext);
  const key = useContext(SceneKeyContext);
  const { title, summary } = props;
  useLayoutEffect(() => {
    if (presentation && key)
      presentation.register(key, { title, summary: summary ?? null });
  }, [presentation, key, title, summary]);
  useEffect(() => {
    if (!presentation || !key) return;
    return () => presentation.unregister(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const active = Boolean(presentation && key && presentation.current === key);
  useEffect(() => {
    if (active) emit("enter");
    // Fire once each time the scene becomes current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const staged = presentation?.staged ?? false;
  return (
    <section
      aria-label={title}
      data-scene={key ?? ""}
      style={
        staged
          ? {
              position: "absolute",
              left: 16,
              bottom: 16,
              maxWidth: "min(560px, calc(100% - 32px))",
              maxHeight: "60%",
              overflow: "auto",
              padding: "14px 18px",
              borderRadius: 12,
              border: "1px solid rgba(127, 127, 127, 0.3)",
              background: "var(--jr-presentation-caption-bg, Canvas)",
              zIndex: 1,
            }
          : {
              height: "100%",
              overflow: "auto",
              padding: 16,
              boxSizing: "border-box",
            }
      }
    >
      <h2 style={{ margin: 0, fontSize: staged ? 20 : 28 }}>{title}</h2>
      {summary && <p style={{ margin: "6px 0 0", opacity: 0.75 }}>{summary}</p>}
      {children as ReactNode}
    </section>
  );
}

/** Registry implementations for `presentationComponentDefinitions`. */
export const presentationComponents = { Presentation, Scene };
