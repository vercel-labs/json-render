/**
 * Deterministic graph layout and edge routing. Nodes sit on a grid (explicit col/row, or automatic), edges are
 * quadratic curves clipped to node boxes that bend around other nodes. The same input always gives the same output.
 */

export interface GridPosition {
  col: number;
  row: number;
}

export interface NodeInput {
  key: string;
  col?: number | null;
  row?: number | null;
}

export interface EdgeInput {
  source: string;
  target: string;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type GraphLayoutKind = "grid" | "layered";
export type GraphDirection = "down" | "right";

/** Grid positions for every node. Explicit col/row always win; the rest are filled in by the chosen layout. */
export function layoutGraph(
  nodes: NodeInput[],
  edges: EdgeInput[],
  options: {
    layout?: GraphLayoutKind;
    direction?: GraphDirection;
    columns?: number;
  } = {},
): Map<string, GridPosition> {
  const out = new Map<string, GridPosition>();
  const auto = nodes.filter((n) => n.col == null || n.row == null);
  if (options.layout === "layered") {
    const keys = new Set(auto.map((n) => n.key));
    const rank = new Map(auto.map((n) => [n.key, 0]));
    // Longest path from the sources, relaxed at most n times so cycles can't loop forever.
    for (let pass = 0; pass < auto.length; pass++) {
      let changed = false;
      for (const e of edges) {
        if (!keys.has(e.source) || !keys.has(e.target) || e.source === e.target)
          continue;
        const next = rank.get(e.source)! + 1;
        if (next > rank.get(e.target)! && next < auto.length) {
          rank.set(e.target, next);
          changed = true;
        }
      }
      if (!changed) break;
    }
    const ranked: string[][] = [];
    for (const n of auto) (ranked[rank.get(n.key)!] ??= []).push(n.key);
    // A cycle can leave a rank empty; drop the gaps so layers are consecutive.
    const layers = ranked.filter(Boolean);
    const widest = Math.max(1, ...layers.map((l) => l.length));
    // Cells pinned nodes take. Layers are centred, so positions can be fractional: any overlap counts.
    const pinned = nodes
      .filter((n) => n.col != null && n.row != null)
      .map((n) => ({ col: n.col!, row: n.row! }));
    const overlaps = (p: GridPosition) =>
      pinned.some(
        (q) => Math.abs(q.col - p.col) < 1 && Math.abs(q.row - p.row) < 1,
      );
    layers.forEach((layer, r) => {
      const offset = (widest - layer.length) / 2;
      let along = offset;
      for (const key of layer) {
        const at = (a: number): GridPosition =>
          options.direction === "right"
            ? { col: r, row: a }
            : { col: a, row: r };
        while (overlaps(at(along))) along++;
        const p = at(along);
        out.set(key, p);
        pinned.push(p);
        along++;
      }
    });
  } else {
    const columns = Math.max(
      1,
      options.columns ?? Math.ceil(Math.sqrt(nodes.length)),
    );
    // Fill cells in reading order, skipping the ones pinned nodes already take.
    const taken = new Set(
      nodes
        .filter((n) => n.col != null && n.row != null)
        .map((n) => `${n.col},${n.row}`),
    );
    let cell = 0;
    for (const n of auto) {
      while (taken.has(`${cell % columns},${Math.floor(cell / columns)}`))
        cell++;
      out.set(n.key, { col: cell % columns, row: Math.floor(cell / columns) });
      cell++;
    }
  }
  for (const n of nodes)
    if (n.col != null && n.row != null)
      out.set(n.key, { col: n.col, row: n.row });
  return out;
}

export function gridToBox(
  p: GridPosition,
  size: { width: number; height: number; gapX: number; gapY: number },
): Box {
  return {
    x: p.col * (size.width + size.gapX),
    y: p.row * (size.height + size.gapY),
    width: size.width,
    height: size.height,
  };
}

const inside = (p: { x: number; y: number }, b: Box, pad = 0) =>
  p.x > b.x - pad &&
  p.x < b.x + b.width + pad &&
  p.y > b.y - pad &&
  p.y < b.y + b.height + pad;

const centre = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

function quad(
  a: { x: number; y: number },
  c: { x: number; y: number },
  b: { x: number; y: number },
  t: number,
) {
  return {
    x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * c.x + t ** 2 * b.x,
    y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * c.y + t ** 2 * b.y,
  };
}

function control(
  a: { x: number; y: number },
  b: { x: number; y: number },
  offset: number,
) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return {
    x: (a.x + b.x) / 2 + (-dy / len) * offset * 2,
    y: (a.y + b.y) / 2 + (dx / len) * offset * 2,
  };
}

export interface RoutedEdge {
  /** SVG path data */
  d: string;
  /** Where the label goes */
  label: { x: number; y: number };
}

/**
 * Route each edge between node boxes. Two edges between the same pair bow apart; an edge that would cross another
 * node bends around it. Edges with a missing end are returned as null.
 */
export function routeEdges(
  boxes: Map<string, Box>,
  edges: EdgeInput[],
): (RoutedEdge | null)[] {
  const pairs = new Map<string, number>();
  const pairKey = (e: EdgeInput) => [e.source, e.target].sort().join("\u0000");
  for (const e of edges)
    pairs.set(pairKey(e), (pairs.get(pairKey(e)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const all = [...boxes.entries()];
  const unit = Math.max(
    16,
    ...all.map(([, b]) => Math.min(b.width, b.height) / 3),
  );
  return edges.map((e) => {
    const from = boxes.get(e.source);
    const to = boxes.get(e.target);
    if (!from || !to || e.source === e.target) return null;
    const a = centre(from);
    const b = centre(to);
    const key = pairKey(e);
    const count = pairs.get(key)!;
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    const sign = e.source < e.target ? 1 : -1;
    let offset = count > 1 ? (index - (count - 1) / 2) * unit * 0.7 * sign : 0;
    if (count === 1) {
      const others = all
        .filter(([k]) => k !== e.source && k !== e.target)
        .map(([, box]) => box);
      // Small bends first, then wider ones until a detour clears the largest node in the way.
      const widestBox = Math.max(
        0,
        ...others.map((b) => Math.max(b.width, b.height)),
      );
      const wider: number[] = [];
      for (let m = 3; m * unit <= widestBox + 2 * unit; m++) wider.push(m, -m);
      for (const o of [0, 1, -1, 1.6, -1.6, 2.2, -2.2, ...wider].map(
        (m) => m * unit,
      )) {
        const c = control(a, b, o);
        let hit = false;
        for (let t = 0.05; t < 0.95 && !hit; t += 0.025)
          hit = others.some((box) => inside(quad(a, c, b, t), box, 6));
        if (!hit) {
          offset = o;
          break;
        }
      }
    }
    const c = control(a, b, offset);
    let t0 = 0;
    let t1 = 1;
    while (t0 < 0.5 && inside(quad(a, c, b, t0), from, 2)) t0 += 0.005;
    while (t1 > 0.5 && inside(quad(a, c, b, t1), to, 6)) t1 -= 0.005;
    const p0 = quad(a, c, b, t0);
    const p1 = quad(a, c, b, t1);
    // Control point of the clipped sub-curve, so the visible piece follows the same path.
    const cc = {
      x:
        (1 - t0) * ((1 - t1) * a.x + t1 * c.x) +
        t0 * ((1 - t1) * c.x + t1 * b.x),
      y:
        (1 - t0) * ((1 - t1) * a.y + t1 * c.y) +
        t0 * ((1 - t1) * c.y + t1 * b.y),
    };
    const r = (v: number) => Math.round(v * 10) / 10;
    return {
      d: `M${r(p0.x)} ${r(p0.y)} Q${r(cc.x)} ${r(cc.y)} ${r(p1.x)} ${r(p1.y)}`,
      label: quad(p0, cc, p1, 0.5),
    };
  });
}
