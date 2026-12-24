"use client";

import React, {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { BaseComponentProps } from "@json-render/react";
import { gridToBox, layoutGraph, routeEdges, type Box } from "./graph-layout";
import type { VisualizationProps } from "./catalog";

/** A graph lays out at most this many nodes. */
export const MAX_NODES = 500;

interface NodeInfo {
  col: number | null;
  row: number | null;
  label: string | null;
}

interface GraphContextValue {
  register: (key: string, info: NodeInfo) => void;
  unregister: (key: string) => void;
}

const GraphContext = createContext<GraphContextValue | null>(null);
const NodeContext = createContext<{ key: string | null; box: Box | null }>({
  key: null,
  box: null,
});

const childKey = (child: ReactNode): string | null =>
  isValidElement(child) && child.key != null ? String(child.key) : null;

const visuallyHidden: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};

const EMPHASIS = {
  strong: { color: "var(--jr-viz-accent, #2563eb)", width: 2.5, opacity: 1 },
  normal: {
    color: "var(--jr-viz-edge, currentColor)",
    width: 1.5,
    opacity: 0.85,
  },
  muted: {
    color: "var(--jr-viz-edge, currentColor)",
    width: 1.25,
    opacity: 0.45,
  },
} as const;
const DASH = { solid: undefined, dashed: "7 4", dotted: "1.5 4" } as const;

type Emphasis = keyof typeof EMPHASIS;
type Line = keyof typeof DASH;

function LineSample({ line, emphasis }: { line: Line; emphasis: Emphasis }) {
  const e = EMPHASIS[emphasis];
  return (
    <svg width={34} height={10} aria-hidden="true" style={{ flex: "none" }}>
      <line
        x1={1}
        y1={5}
        x2={33}
        y2={5}
        stroke={e.color}
        strokeWidth={e.width}
        strokeOpacity={e.opacity}
        strokeDasharray={DASH[line]}
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Nodes connected by labelled edges. GraphNode children are placed on a grid, either where they ask (col and row) or
 * by the chosen layout; edges are routed around other nodes. The same relationships are listed as text for
 * assistive technology.
 */
export function Graph({
  props,
  children,
}: BaseComponentProps<VisualizationProps<"Graph">>) {
  const [infos, setInfos] = useState(() => new Map<string, NodeInfo>());
  const register = useCallback((key: string, info: NodeInfo) => {
    setInfos((prev) => {
      const old = prev.get(key);
      if (
        old &&
        old.col === info.col &&
        old.row === info.row &&
        old.label === info.label
      )
        return prev;
      const next = new Map(prev);
      next.set(key, info);
      return next;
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
  const context = useMemo(
    () => ({ register, unregister }),
    [register, unregister],
  );

  const nodes: { key: string; node: ReactNode }[] = [];
  Children.forEach(children, (child) => {
    const key = childKey(child);
    if (key && nodes.length < MAX_NODES) nodes.push({ key, node: child });
  });

  const size = {
    width: props.nodeWidth ?? 180,
    height: props.nodeHeight ?? 72,
    gapX: props.gapX ?? 72,
    gapY: props.gapY ?? 64,
  };
  const edges = props.edges ?? [];
  const nodeKeys = nodes.map((n) => n.key).join("\u0000");
  const boxes = useMemo(() => {
    const positions = layoutGraph(
      nodes.map(({ key }) => ({
        key,
        col: infos.get(key)?.col,
        row: infos.get(key)?.row,
      })),
      edges,
      {
        layout: props.layout ?? "grid",
        direction: props.direction ?? "down",
        columns: props.columns ?? undefined,
      },
    );
    const out = new Map<string, Box>();
    for (const [key, p] of positions) out.set(key, gridToBox(p, size));
    return out;
    // nodeKeys stands in for the node list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    nodeKeys,
    infos,
    edges,
    props.layout,
    props.direction,
    props.columns,
    size.width,
    size.height,
    size.gapX,
    size.gapY,
  ]);

  const routes = useMemo(() => routeEdges(boxes, edges), [boxes, edges]);
  const warned = useRef(false);
  useEffect(() => {
    if (warned.current) return;
    const missing = edges.filter(
      (e) => !boxes.has(e.source) || !boxes.has(e.target),
    );
    if (missing.length && infos.size === nodes.length) {
      warned.current = true;
      console.warn(
        `[json-render] Graph edges reference missing nodes: ${missing.map((e) => `${e.source} -> ${e.target}`).join(", ")}`,
      );
    }
  }, [edges, boxes, infos.size, nodes.length]);

  let width = 0;
  let height = 0;
  for (const b of boxes.values()) {
    width = Math.max(width, b.x + b.width);
    height = Math.max(height, b.y + b.height);
  }
  const id = useId().replace(/:/g, "");
  const name = (key: string) => infos.get(key)?.label ?? key;

  return (
    <GraphContext.Provider value={context}>
      <figure
        role="figure"
        aria-label={props.label ?? undefined}
        style={{ margin: 0 }}
      >
        <div style={{ overflowX: "auto" }}>
          <div style={{ position: "relative", width, height, minWidth: width }}>
            {nodes.map(({ key, node }) => (
              <NodeContext.Provider
                key={key}
                value={{ key, box: boxes.get(key) ?? null }}
              >
                {node}
              </NodeContext.Provider>
            ))}
            <svg
              width={width}
              height={height}
              aria-hidden="true"
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                overflow: "visible",
              }}
            >
              <defs>
                {(Object.keys(EMPHASIS) as Emphasis[]).map((k) => (
                  <marker
                    key={k}
                    id={`${id}-arrow-${k}`}
                    viewBox="0 0 10 10"
                    refX={9}
                    refY={5}
                    markerWidth={7}
                    markerHeight={7}
                    orient="auto-start-reverse"
                  >
                    <path
                      d="M0 0 L10 5 L0 10 z"
                      fill={EMPHASIS[k].color}
                      fillOpacity={EMPHASIS[k].opacity}
                    />
                  </marker>
                ))}
              </defs>
              {routes.map((route, i) => {
                if (!route) return null;
                const edge = edges[i]!;
                const e = EMPHASIS[edge.emphasis ?? "normal"];
                return (
                  <path
                    key={`p${i}`}
                    d={route.d}
                    fill="none"
                    stroke={e.color}
                    strokeOpacity={e.opacity}
                    strokeWidth={e.width}
                    strokeDasharray={DASH[edge.line ?? "solid"]}
                    strokeLinecap="round"
                    markerEnd={`url(#${id}-arrow-${edge.emphasis ?? "normal"})`}
                  />
                );
              })}
              {routes.map((route, i) => {
                const edge = edges[i]!;
                if (!route || !edge.label) return null;
                const e = EMPHASIS[edge.emphasis ?? "normal"];
                return (
                  <text
                    key={`t${i}`}
                    x={route.label.x}
                    y={route.label.y + 4}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={600}
                    fill={e.color}
                    fillOpacity={Math.max(e.opacity, 0.7)}
                    stroke="var(--jr-viz-bg, Canvas)"
                    strokeWidth={5}
                    strokeLinejoin="round"
                    paintOrder="stroke"
                  >
                    {edge.label}
                  </text>
                );
              })}
            </svg>
          </div>
        </div>
        {props.legend?.length ? (
          <ul
            style={{
              listStyle: "none",
              padding: 0,
              margin: "12px 0 0",
              display: "flex",
              flexWrap: "wrap",
              gap: "6px 16px",
              fontSize: 13,
            }}
          >
            {props.legend.map((item, i) => (
              <li
                key={i}
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                <LineSample
                  line={item.line ?? "solid"}
                  emphasis={item.emphasis ?? "normal"}
                />
                {item.label}
              </li>
            ))}
          </ul>
        ) : null}
        <ul style={visuallyHidden}>
          {edges.map((edge, i) =>
            boxes.has(edge.source) && boxes.has(edge.target) ? (
              <li key={i}>
                {name(edge.source)} {edge.label ?? "connects to"}{" "}
                {name(edge.target)}
              </li>
            ) : null,
          )}
        </ul>
      </figure>
    </GraphContext.Provider>
  );
}

/** A node in a Graph. Holds any components; positioned by its Graph. */
export function GraphNode({
  props,
  children,
  on,
}: BaseComponentProps<VisualizationProps<"GraphNode">>) {
  const graph = useContext(GraphContext);
  const { key, box } = useContext(NodeContext);
  const { col, row, label } = props;
  useLayoutEffect(() => {
    if (graph && key)
      graph.register(key, {
        col: col ?? null,
        row: row ?? null,
        label: label ?? null,
      });
  }, [graph, key, col, row, label]);
  useEffect(() => {
    if (!graph || !key) return;
    return () => graph.unregister(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const press = on("press");
  const appearance = props.appearance ?? "outline";
  return (
    <div
      data-graph-node={key ?? ""}
      role={press.bound ? "button" : "group"}
      tabIndex={press.bound ? 0 : undefined}
      aria-label={label ?? undefined}
      onClick={press.bound ? () => press.emit() : undefined}
      onKeyDown={
        press.bound
          ? (e) => {
              if (
                (e.key === "Enter" || e.key === " ") &&
                e.target === e.currentTarget
              ) {
                e.preventDefault();
                press.emit();
              }
            }
          : undefined
      }
      style={{
        position: box ? "absolute" : "relative",
        left: box?.x,
        top: box?.y,
        width: box?.width,
        height: box?.height,
        boxSizing: "border-box",
        overflow: "hidden",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        padding: 8,
        borderRadius: appearance === "dashed" ? 999 : 10,
        border:
          appearance === "none"
            ? undefined
            : `1px ${appearance === "dashed" ? "dashed" : "solid"} var(--jr-viz-node-border, rgba(127, 127, 127, 0.55))`,
        background: "var(--jr-viz-node-bg, transparent)",
        cursor: press.bound ? "pointer" : undefined,
      }}
    >
      {children as ReactNode}
    </div>
  );
}

const STATUS_TEXT = {
  done: "Done",
  current: "Current",
  upcoming: "Upcoming",
} as const;
const TimelineContext = createContext<"horizontal" | "vertical">("horizontal");
/** Whether this milestone is the last one, so it draws no connector after itself. */
const LastMilestoneContext = createContext(false);

/** An ordered sequence of milestones. */
export function Timeline({
  props,
  children,
}: BaseComponentProps<VisualizationProps<"Timeline">>) {
  const orientation = props.orientation ?? "horizontal";
  const horizontal = orientation === "horizontal";
  return (
    <TimelineContext.Provider value={orientation}>
      <ol
        aria-label={props.label ?? undefined}
        style={{
          listStyle: "none",
          margin: 0,
          padding: 0,
          display: "grid",
          gridAutoFlow: horizontal ? "column" : "row",
          gridAutoColumns: horizontal ? "minmax(0, 1fr)" : undefined,
          gap: horizontal ? 12 : 0,
        }}
      >
        {Children.toArray(children).map((child, index, all) => (
          <LastMilestoneContext.Provider
            key={isValidElement(child) ? (child.key ?? index) : index}
            value={index === all.length - 1}
          >
            {child}
          </LastMilestoneContext.Provider>
        ))}
      </ol>
    </TimelineContext.Provider>
  );
}

/** One step of a Timeline. */
export function Milestone({
  props,
  children,
}: BaseComponentProps<VisualizationProps<"Milestone">>) {
  const orientation = useContext(TimelineContext);
  const last = useContext(LastMilestoneContext);
  const status = props.status ?? "upcoming";
  const horizontal = orientation === "horizontal";
  const colour =
    status === "done"
      ? "var(--jr-viz-done, #16a34a)"
      : status === "current"
        ? "var(--jr-viz-accent, #2563eb)"
        : "var(--jr-viz-edge, currentColor)";
  const dot: CSSProperties = {
    width: 14,
    height: 14,
    borderRadius: "50%",
    boxSizing: "border-box",
    border: `2px solid ${colour}`,
    background: status === "upcoming" ? "transparent" : colour,
    opacity: status === "upcoming" ? 0.55 : 1,
    flex: "none",
    boxShadow:
      status === "current"
        ? `0 0 0 4px color-mix(in srgb, ${colour} 20%, transparent)`
        : undefined,
  };
  const rule: CSSProperties = horizontal
    ? {
        flex: 1,
        height: 2,
        background: "var(--jr-viz-edge, currentColor)",
        opacity: 0.2,
        marginLeft: 6,
      }
    : {
        width: 2,
        flex: 1,
        minHeight: 16,
        background: "var(--jr-viz-edge, currentColor)",
        opacity: 0.2,
        margin: "6px 0",
      };
  return (
    <li
      aria-current={status === "current" ? "step" : undefined}
      style={{
        display: "flex",
        flexDirection: horizontal ? "column" : "row",
        gap: horizontal ? 8 : 12,
        minWidth: 0,
      }}
    >
      <div
        aria-hidden="true"
        style={{
          display: "flex",
          flexDirection: horizontal ? "row" : "column",
          alignItems: "center",
          alignSelf: "stretch",
        }}
      >
        <span style={dot} />
        {!last && <span style={rule} />}
      </div>
      <div style={{ minWidth: 0, paddingBottom: horizontal ? 0 : 16 }}>
        {props.label && (
          <div style={{ fontSize: 13, opacity: 0.7 }}>{props.label}</div>
        )}
        <div style={{ fontWeight: 600 }}>
          {props.title}
          <span style={visuallyHidden}> ({STATUS_TEXT[status]})</span>
        </div>
        {children as ReactNode}
      </div>
    </li>
  );
}

/** Registry implementations for `visualizationComponentDefinitions`. */
export const visualizationComponents = {
  Graph,
  GraphNode,
  Timeline,
  Milestone,
};
