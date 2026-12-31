/**
 * route.ts: walking loops past low spots, worked out on the phone. No dependencies, no DOM, no network.
 *
 *   const g = loadGraph(walkJson)
 *   planOffers(g, spots, { lat, lng }, { minutes: 40, visited, seed }) three kinds of walk to choose from
 *   planLoop(g, spots, { lat, lng }, { minutes: 40, style, visited, seed })   one loop back to the start, or null
 *   planVia(g, spots, { lat, lng }, points)                            a loop through given points, or null
 *   pathTo(g, { lat, lng }, spot)                                      one way to one spot, or null
 *
 * Units: metres and minutes. Walking 1.25 m/s, plus one minute at each stop.
 */

export type LatLng = { lat: number; lng: number };
export type Spot = { id: string; n: string; lat: number; lng: number; hood: string; w: number; k: number };
export type Minutes = 20 | 40 | 60 | 120;
/** scenic: a classic if one is in reach, else the greenest way round. winding: up and down quiet streets. new: most corners not yet visited. */
export type Style = 'scenic' | 'winding' | 'new';
/** street is '' on an unnamed path: the caller words that ("path" / "sendero"). */
export type Step = { street: string; meters: number };
export type Stop = Spot & { at: number };
export type Route = {
  path: [number, number][];
  stops: Stop[];
  meters: number;
  minutes: number;
  steps: Step[];
  hoods: string[];
  /** Metres in a straight line from where the person stands to the first street (part of `meters`). */
  gap: number;
  style: Style | null;
  /** 0 to 100: greenery, water, quiet and old streets against traffic, highway and industry. */
  nice: number;
  /** Metres beside a park, beside water, on quiet streets, on busy ones. The rest is none of these. */
  kind: { park: number; water: number; quiet: number; busy: number };
  /** The best-known place on the walk, as a full English name ("Blackstone Boulevard"). */
  landmark: string | null;
  /** The street or path with the most metres of new ground, '' if none has a name. planOffers gives each offer a different one where it can. */
  main: string;
  /** Metres uphill, rounded; from ground heights at corners. */
  climb: number;
  /** True when nothing fits the minutes asked and this is the shortest longer walk. */
  longer: boolean;
};
export type Offers = Record<Style, Route | null>;
export type LoopOpts = { minutes: Minutes; visited?: ReadonlySet<string>; seed?: number; style?: Style };

export type WalkJson = {
  v: number; o: number[]; q: number;
  x: number[]; y: number[];
  a: number[]; b: number[]; len: number[]; n: number[]; p: string; s: number[]; sh: number[];
  names: string[]; hoods: string[]; h: number[];
  spots: Record<string, number>; city: number[][];
  g: string; k: string; z: number[]; marks: { n: string; r: number; e: number[] }[];
};

export type Graph = {
  N: number; M: number;
  o: [number, number]; q: number; kx: number; ky: number;
  /** node position, metres east/north of the origin */
  X: Float32Array; Y: Float32Array;
  A: Int32Array; B: Int32Array; len: Float32Array; name: Int32Array; pen: Uint8Array;
  /** shape points of edge e: SX/SY[S0[e] .. S0[e+1]) */
  S0: Int32Array; SX: Float32Array; SY: Float32Array;
  /** adjacency: edges of node v are adj[H[v] .. H[v+1]) */
  H: Int32Array; adj: Int32Array;
  /** edges that run beside each other (two sides of a parkway, a path along a street): walking one counts as walking the other */
  T0: Int32Array; twin: Int32Array;
  hood: Uint8Array; names: string[]; hoods: string[];
  spots: Map<string, number>;
  city: { x: Float64Array; y: Float64Array }[];
  cell: number; cw: number; ch: number; C0: Int32Array; cells: Int32Array;
  /** search scratch, reused between calls */
  dist: Float64Array; from: Int32Array; mark: Int32Array; closed: Int32Array; stamp: number;
  /** nice 0-9 and kind (0 quiet, 1 park, 2 water, 3 busy, 4 other) per edge; height per node in half metres; known places */
  nice: Uint8Array; kind: Uint8Array; z: Int16Array; marks: { name: string; rank: number; edges: Int32Array }[];
  /** cost per metre by style, and what the running search uses */
  costs: Record<Style, Float32Array>; cur: Float32Array; again: number; turn: number;
  /** edges of offers already made (avoid[e] === offer) */
  avoid: Int32Array; offer: number;
  /** nodes the running walk has already been through (been[v] === walk) */
  been: Int32Array;
  /** 1 on a road nobody would pick for a walk: see ROUGH */
  rough: Uint8Array;
  /** walking cost between corners, kept from one plan to the next: a row per corner, by its place in spotAt */
  spotAt: Map<number, number>; rows: (Float32Array | undefined)[]; free: boolean;
  /** least cost per metre worth assuming by style; steers the search */
  pull: number;
  used: Int32Array; walk: number; hk: Float64Array; hv: Int32Array;
};

export const WALK_MPS = 1.25;
export const STOP_MIN = 1;
const PER_MIN = WALK_MPS * 60;
/** Cost per metre by penalty class: quiet, tertiary, secondary, primary, path or park, by water, industrial edge, under a bridge. */
const COST = [1, 1.05, 1.15, 1.9, 1.3, 1.55, 2.0, 2.4];
/** Extra cost per metre for walking a street twice. */
const AGAIN: Record<Style, number> = { scenic: 4, winding: 5, new: 4 };
/** Cost in metres of coming back through a corner the walk has already used: keeps it a loop, not a knot. */
const CROSS = 90;
/** Fast, wide or ramp-lined roads. The map's road class does not tell them from a shopping street, so they are named here. */
const ROUGH = new Set(['Allens Ave', 'Huntington Ave', 'Service Road 1', 'Service Road 3', 'Service Rd', 'Royal Little Dr', 'Dupont Dr', 'Niantic Ave', 'Reservoir Ave', 'Memorial Blvd', 'Harris Ave', 'Kinsley Ave', 'Park Ave', 'Gano St', 'Branch Ave', 'Smithfield Ave', 'Thurbers Ave', 'Dean St', 'Orms St', 'Silver Spring St', 'North Main St']);
const ROUGH_COST = 1.2;
/** Metres a walk must spend at a place to be named after it: a fifth of the walk, or 1.2 km on a long one. */
const claim = (meters: number) => Math.min(1200, Math.max(250, 0.2 * meters));
/** A walk shorter than this share of the minutes asked is not an answer. */
const TOO_SHORT = 0.65;
/** Extra cost per metre for a street another offer already uses. */
const SHARED = 1.4;
/** Cost in metres of turning into another street: keeps a walk from stair-stepping through a grid. */
const TURN: Record<Style, number> = { scenic: 25, winding: 6, new: 25 };
const WINDING = [1, 1.6, 2.3, 3, 1.25, 1.6, 2.5, 3];
const VALUE = [1, 2.2, 3.8];
const USUAL: Record<number, number> = { 20: 2, 40: 5, 60: 8, 120: 16 };
/** Past this far outside the city line, or this far from any street, there is no route. */
const OUTSIDE_M = 120, FAR_M = 700;

// ------------------------------------------------------------------ loading

const undelta = (d: readonly number[]): number[] => { let s = 0; return d.map((v) => (s += v)); };

export function loadGraph(j: WalkJson): Graph {
  const N = j.x.length, M = j.a.length;
  const kx = 111320 * Math.cos((j.o[1] + 0.05) * Math.PI / 180), ky = 111080;
  const x = undelta(j.x), y = undelta(j.y), a = undelta(j.a), fx = j.q * kx, fy = j.q * ky;
  const X = Float32Array.from(x, (v) => v * fx), Y = Float32Array.from(y, (v) => v * fy);
  const A = Int32Array.from(a), B = Int32Array.from(j.b, (d, i) => a[i] + d);
  const S0 = new Int32Array(M + 1), SX = new Float32Array(j.sh.length / 2), SY = new Float32Array(j.sh.length / 2);
  for (let e = 0, k = 0; e < M; e++) {
    let px = x[A[e]], py = y[A[e]];
    for (let i = 0; i < j.s[e]; i++, k++) { px += j.sh[2 * k]; py += j.sh[2 * k + 1]; SX[k] = px * fx; SY[k] = py * fy; }
    S0[e + 1] = k;
  }
  const H = new Int32Array(N + 1);
  for (let e = 0; e < M; e++) { H[A[e] + 1]++; H[B[e] + 1]++; }
  for (let v = 0; v < N; v++) H[v + 1] += H[v];
  const at = H.slice(), adj = new Int32Array(2 * M);
  for (let e = 0; e < M; e++) { adj[at[A[e]]++] = e; adj[at[B[e]]++] = e; }
  const hood = new Uint8Array(N);
  for (let i = 0, v = 0; i < j.h.length; i += 2) for (let c = 0; c < j.h[i + 1]; c++) hood[v++] = j.h[i];

  // grid of edges, by the box around each
  const cell = 120;
  let mx = 0, my = 0;
  for (let v = 0; v < N; v++) { if (X[v] > mx) mx = X[v]; if (Y[v] > my) my = Y[v]; }
  const cw = Math.floor(mx / cell) + 2, ch = Math.floor(my / cell) + 2, clamp = (v: number, n: number) => (v < 0 ? 0 : v >= n ? n - 1 : v);
  const C0 = new Int32Array(cw * ch + 1), boxes = new Int32Array(4 * M);
  for (let e = 0; e < M; e++) {
    let x0 = Math.min(X[A[e]], X[B[e]]), x1 = Math.max(X[A[e]], X[B[e]]), y0 = Math.min(Y[A[e]], Y[B[e]]), y1 = Math.max(Y[A[e]], Y[B[e]]);
    for (let k = S0[e]; k < S0[e + 1]; k++) { x0 = Math.min(x0, SX[k]); x1 = Math.max(x1, SX[k]); y0 = Math.min(y0, SY[k]); y1 = Math.max(y1, SY[k]); }
    const b = [clamp(Math.floor(x0 / cell), cw), clamp(Math.floor(x1 / cell), cw), clamp(Math.floor(y0 / cell), ch), clamp(Math.floor(y1 / cell), ch)];
    boxes.set(b, 4 * e);
    for (let r = b[2]; r <= b[3]; r++) for (let c = b[0]; c <= b[1]; c++) C0[r * cw + c + 1]++;
  }
  for (let i = 0; i < cw * ch; i++) C0[i + 1] += C0[i];
  const cells = new Int32Array(C0[cw * ch]), ca = C0.slice();
  for (let e = 0; e < M; e++) for (let r = boxes[4 * e + 2]; r <= boxes[4 * e + 3]; r++) for (let c = boxes[4 * e]; c <= boxes[4 * e + 1]; c++) cells[ca[r * cw + c]++] = e;

  const g: Graph = {
    N, M, o: [j.o[0], j.o[1]], q: j.q, kx, ky, X, Y, A, B, len: Float32Array.from(j.len, (v) => Math.max(1, v)), name: Int32Array.from(j.n),
    pen: Uint8Array.from(j.p, (c) => c.charCodeAt(0) - 48), S0, SX, SY, H, adj, T0: new Int32Array(M + 1), twin: new Int32Array(0),
    hood, names: j.names, hoods: j.hoods, spots: new Map(Object.entries(j.spots)),
    city: j.city.map((r) => ({ x: Float64Array.from(undelta(r.filter((_, i) => i % 2 === 0)), (v) => v * fx), y: Float64Array.from(undelta(r.filter((_, i) => i % 2 === 1)), (v) => v * fy) })),
    cell, cw, ch, C0, cells,
    nice: Uint8Array.from(j.g, (c) => c.charCodeAt(0) - 48), kind: Uint8Array.from(j.k, (c) => c.charCodeAt(0) - 48), z: Int16Array.from(undelta(j.z)),
    marks: j.marks.map((m) => ({ name: m.n, rank: m.r, edges: Int32Array.from(undelta(m.e)) })),
    costs: { scenic: new Float32Array(M), winding: new Float32Array(M), new: new Float32Array(M) }, cur: new Float32Array(0), again: AGAIN.new, turn: TURN.new,
    avoid: new Int32Array(M), offer: 1,
    dist: new Float64Array(N), from: new Int32Array(N), mark: new Int32Array(N), closed: new Int32Array(N), stamp: 0,
    been: new Int32Array(N), rough: Uint8Array.from(j.n, (n, e) => (ROUGH.has(j.names[n]) && j.p[e] !== '0' && j.p[e] !== '4' ? 1 : 0)),
    spotAt: new Map(), rows: [], free: false, pull: 1,
    used: new Int32Array(M), walk: 0, hk: new Float64Array(4 * M + 16), hv: new Int32Array(4 * M + 16),
  };
  for (const v of g.spots.values()) if (!g.spotAt.has(v)) g.spotAt.set(v, g.spotAt.size);
  for (let e = 0; e < M; e++) {
    const p = g.pen[e], dull = 9 - g.nice[e], bad = ROUGH_COST * g.rough[e];
    g.costs.new[e] = COST[p] + bad;
    g.costs.scenic[e] = 1 + 0.17 * dull + (p === 7 ? 0.8 : p === 5 ? 0.1 : 0) + bad;
    g.costs.winding[e] = WINDING[p] * (1 + 0.04 * dull) + bad;
  }
  g.cur = g.costs.new;
  // side-by-side pairs: the middle of one lies within 28 m of the other (50 m for two sides of one boulevard), abreast of it, and they point the same way
  const pairs: number[][] = Array.from({ length: M }, () => []);
  for (let e = 0; e < M; e++) {
    if (g.len[e] < 12) continue;
    const m = pointOn(g, e, 0.5), dx = X[B[e]] - X[A[e]], dy = Y[B[e]] - Y[A[e]], dl = Math.hypot(dx, dy) || 1;
    const i = clamp(Math.floor(m.y / cell), ch) * cw + clamp(Math.floor(m.x / cell), cw);
    for (let k = C0[i]; k < C0[i + 1]; k++) {
      const f = cells[k];
      if (f === e) continue;
      const p = project(g, f, m.x, m.y);
      if (p.d > (g.name[e] && g.name[e] === g.name[f] ? 50 : 28) || p.end || Math.abs((p.ux * dx + p.uy * dy) / dl) < 0.9) continue;
      if (!pairs[e].includes(f)) pairs[e].push(f);
      if (!pairs[f].includes(e)) pairs[f].push(e);
    }
  }
  for (let e = 0; e < M; e++) g.T0[e + 1] = g.T0[e] + pairs[e].length;
  g.twin = Int32Array.from(pairs.flat());
  return g;
}

// ------------------------------------------------------------------ geometry

const count = (g: Graph, e: number) => g.S0[e + 1] - g.S0[e] + 2;
const px = (g: Graph, e: number, i: number) => (i === 0 ? g.X[g.A[e]] : i > g.S0[e + 1] - g.S0[e] ? g.X[g.B[e]] : g.SX[g.S0[e] + i - 1]);
const py = (g: Graph, e: number, i: number) => (i === 0 ? g.Y[g.A[e]] : i > g.S0[e + 1] - g.S0[e] ? g.Y[g.B[e]] : g.SY[g.S0[e] + i - 1]);

type Hit = { d: number; x: number; y: number; seg: number; t: number; end: boolean; ux: number; uy: number };
/** Closest point of edge e to (x, y): t is the share of the edge's length before it. */
function project(g: Graph, e: number, x: number, y: number): Hit {
  const n = count(g, e), best: Hit = { d: Infinity, x: 0, y: 0, seg: 0, t: 0, end: true, ux: 1, uy: 0 };
  let run = 0, at = 0;
  for (let i = 0; i + 1 < n; i++) {
    const ax = px(g, e, i), ay = py(g, e, i), dx = px(g, e, i + 1) - ax, dy = py(g, e, i + 1) - ay, l2 = dx * dx + dy * dy, l = Math.sqrt(l2);
    const raw = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0, t = raw < 0 ? 0 : raw > 1 ? 1 : raw;
    const d = Math.hypot(ax + t * dx - x, ay + t * dy - y);
    if (d < best.d) { best.d = d; best.x = ax + t * dx; best.y = ay + t * dy; best.seg = i; best.end = (i === 0 && raw < 0) || (i === n - 2 && raw > 1); best.ux = dx / (l || 1); best.uy = dy / (l || 1); at = run + t * l; }
    run += l;
  }
  best.t = run ? at / run : 0;
  return best;
}
function pointOn(g: Graph, e: number, t: number): { x: number; y: number } {
  const n = count(g, e); let total = 0;
  for (let i = 0; i + 1 < n; i++) total += Math.hypot(px(g, e, i + 1) - px(g, e, i), py(g, e, i + 1) - py(g, e, i));
  let left = total * t;
  for (let i = 0; i + 1 < n; i++) {
    const dx = px(g, e, i + 1) - px(g, e, i), dy = py(g, e, i + 1) - py(g, e, i), l = Math.hypot(dx, dy);
    if (left <= l && l > 0) return { x: px(g, e, i) + dx * left / l, y: py(g, e, i) + dy * left / l };
    left -= l;
  }
  return { x: px(g, e, n - 1), y: py(g, e, n - 1) };
}
const toXY = (g: Graph, lat: number, lng: number) => ({ x: (lng - g.o[0]) * g.kx, y: (lat - g.o[1]) * g.ky });
const toLL = (g: Graph, x: number, y: number): [number, number] => [Math.round((y / g.ky + g.o[1]) * 1e6) / 1e6, Math.round((x / g.kx + g.o[0]) * 1e6) / 1e6];

/** Metres outside the city line: 0 inside. */
function outside(g: Graph, x: number, y: number): number {
  let inside = false, d = Infinity;
  for (const r of g.city) for (let i = 0, k = r.x.length - 1; i < r.x.length; k = i++) {
    if (r.y[i] > y !== r.y[k] > y && x < ((r.x[k] - r.x[i]) * (y - r.y[i])) / (r.y[k] - r.y[i]) + r.x[i]) inside = !inside;
    const dx = r.x[i] - r.x[k], dy = r.y[i] - r.y[k], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((x - r.x[k]) * dx + (y - r.y[k]) * dy) / l)) : 0;
    d = Math.min(d, Math.hypot(r.x[k] + t * dx - x, r.y[k] + t * dy - y));
  }
  return inside ? 0 : d;
}

export function nearest(g: Graph, lat: number, lng: number): { node: number; distM: number } {
  const { x, y } = toXY(g, lat, lng);
  let node = -1, best = Infinity;
  for (let v = 0; v < g.N; v++) { const dx = g.X[v] - x, dy = g.Y[v] - y, d = dx * dx + dy * dy; if (d < best) { best = d; node = v; } }
  return { node, distM: Math.sqrt(best) };
}

/** Where a walk begins: a point part way along an edge, so nobody is sent to the corner and back past their own door. */
type Start = { x: number; y: number; ox: number; oy: number; gap: number; e: number; seg: number; da: number; db: number };
function findStart(g: Graph, s: LatLng): Start | null {
  if (!s || !Number.isFinite(s.lat) || !Number.isFinite(s.lng)) return null;
  const { x, y } = toXY(g, s.lat, s.lng);
  if (outside(g, x, y) > OUTSIDE_M) return null;
  let best: Hit | null = null, edge = -1, score = Infinity;
  const cx = Math.floor(x / g.cell), cy = Math.floor(y / g.cell);
  for (let ring = 0; ring * g.cell < FAR_M + g.cell; ring++) {
    if (best && (ring - 1) * g.cell > score) break;
    for (let r = cy - ring; r <= cy + ring; r++) for (let c = cx - ring; c <= cx + ring; c++) {
      if (r < 0 || c < 0 || r >= g.ch || c >= g.cw || Math.max(Math.abs(r - cy), Math.abs(c - cx)) !== ring) continue;
      for (let k = g.C0[r * g.cw + c]; k < g.C0[r * g.cw + c + 1]; k++) {
        const e = g.cells[k], h = project(g, e, x, y), v = h.d + (g.pen[e] === 7 ? 40 : g.pen[e] > 3 ? 12 : 0);
        if (v < score) { score = v; best = h; edge = e; }
      }
    }
  }
  if (!best || best.d > FAR_M) return null;
  const da = best.t * g.len[edge];
  return { x: best.x, y: best.y, ox: x, oy: y, gap: best.d, e: edge, seg: best.seg, da, db: g.len[edge] - da };
}

// ------------------------------------------------------------------ shortest paths

function push(g: Graph, n: number, k: number, v: number): number {
  const { hk, hv } = g; let i = n;
  while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= k) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; }
  hk[i] = k; hv[i] = v; return n + 1;
}
/** Removes the smallest; the caller has read hv[0]. */
function pop(g: Graph, n: number): number {
  const { hk, hv } = g, m = n - 1, k = hk[m], v = hv[m]; let i = 0;
  for (;;) { let c = 2 * i + 1; if (c >= m) break; if (c + 1 < m && hk[c + 1] < hk[c]) c++; if (hk[c] >= k) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; }
  hk[i] = k; hv[i] = v; return m;
}
/** Sets what the searches that follow count as a good street. */
function use(g: Graph, s: Style) { g.cur = g.costs[s]; g.again = AGAIN[s]; g.turn = TURN[s]; g.pull = s === 'scenic' ? 1.35 : 1; }
const edgeCost = (g: Graph, e: number) => g.len[e] * (g.cur[e] + (g.used[e] >= g.walk ? g.again : 0) + (g.avoid[e] === g.offer && !g.free ? SHARED : 0));

/** From a node (or the start point) to one node, or to everything within `limit` when dst is -1. Distances stay in g.dist where g.mark is g.stamp. */
function search(g: Graph, src: number | Start, dst: number, limit: number, half?: [boolean, boolean]): boolean {
  const { X, Y, A, B, H, adj, dist, from, mark, closed, been, walk, pull, hk, hv } = g, stamp = ++g.stamp;
  const tx = dst < 0 ? 0 : X[dst], ty = dst < 0 ? 0 : Y[dst];
  const startEdge = typeof src === 'number' ? -1 : src.e;
  let n = 0;
  const seed = (v: number, d: number, e: number) => {
    if (mark[v] === stamp && dist[v] <= d) return;
    mark[v] = stamp; dist[v] = d; from[v] = e; n = push(g, n, d + (dst < 0 ? 0 : pull * Math.hypot(X[v] - tx, Y[v] - ty)), v);
  };
  if (typeof src === 'number') seed(src, 0, -1);
  else {
    const c = g.cur[src.e];
    seed(A[src.e], src.da * (c + (half?.[0] ? g.again : 0)), -2);
    seed(B[src.e], src.db * (c + (half?.[1] ? g.again : 0)), -3);
  }
  while (n > 0) {
    const v = hv[0], top = hk[0]; n = pop(g, n);
    if (closed[v] === stamp) continue;
    closed[v] = stamp;
    if (v === dst) return true;
    if (top > limit) return false;
    for (let i = H[v]; i < H[v + 1]; i++) {
      const e = adj[i], u = A[e] === v ? B[e] : A[e];
      if (closed[u] === stamp || e === startEdge) continue; // from part way along an edge, going its whole length means passing the door again
      const f = from[v], d = dist[v] + edgeCost(g, e) + (g.name[f === -1 ? e : f < 0 ? startEdge : f] === g.name[e] ? 0 : g.turn) + (been[u] === walk && u !== dst ? CROSS : 0);
      if (mark[u] === stamp && dist[u] <= d) continue;
      mark[u] = stamp; dist[u] = d; from[u] = e;
      n = push(g, n, dst < 0 ? d : d + pull * Math.hypot(X[u] - tx, Y[u] - ty), u);
    }
  }
  return dst < 0;
}
/** The edges to dst after search(), first to last. end is -2 (left the start by A), -3 (by B) or -1. */
function trace(g: Graph, dst: number): { edges: number[]; end: number } {
  const edges: number[] = []; let v = dst;
  for (;;) { const e = g.from[v]; if (e < 0) return { edges: edges.reverse(), end: e }; edges.push(e); v = g.A[e] === v ? g.B[e] : g.A[e]; }
}

// ------------------------------------------------------------------ putting a walk together

/** out/home: which end of the starting edge the walk leaves by and comes back by (-2 A, -3 B, 0 none). */
type Walk = { nodes: number[]; edges: number[]; out: number; home: number; stops: { c: number; i: number }[]; meters: number; again: number };

function mark(g: Graph, e: number) { g.used[e] = g.walk; for (let i = g.T0[e]; i < g.T0[e + 1]; i++) g.used[g.twin[i]] = g.walk; }

/** Walks the tour on real streets, making a street already walked expensive. */
function realise(g: Graph, st: Start, tour: number[], nodeOf: (c: number) => number, isStop: (c: number) => boolean): Walk | null {
  g.walk++;
  const w: Walk = { nodes: [], edges: [], out: 0, home: 0, stops: [], meters: 0, again: 0 }, half: [boolean, boolean] = [false, false];
  const add = (e: number, l: number) => { w.meters += l; if (g.used[e] >= g.walk) w.again += l; };
  const lay = (edges: number[]) => {
    for (const e of edges) add(e, g.len[e]);
    for (const e of edges) mark(g, e);
    for (const e of edges) { const v = w.nodes[w.nodes.length - 1]; w.edges.push(e); const u = g.A[e] === v ? g.B[e] : g.A[e]; w.nodes.push(u); g.been[u] = g.walk; }
  };
  /** never trim back past the last stop */
  const free = () => !w.stops.length || w.stops[w.stops.length - 1].i < w.nodes.length - 1;
  for (let i = 0; i < tour.length; i++) {
    const dst = nodeOf(tour[i]);
    if (i === 0) {
      if (!search(g, st, dst, 1e9)) return null;
      const t = trace(g, dst), first = t.end === -2 ? 0 : 1; w.out = t.end; half[first] = true; w.nodes.push(first ? g.B[st.e] : g.A[st.e]); g.been[w.nodes[0]] = g.walk;
      w.meters += first ? st.db : st.da; lay(t.edges);
    } else if (w.nodes[w.nodes.length - 1] !== dst) {
      if (!search(g, w.nodes[w.nodes.length - 1], dst, 1e9)) return null;
      const t = trace(g, dst).edges;
      // a shaping point is not a place to go: never walk in and back out for it
      if (!isStop(tour[i - 1])) while (t.length && w.edges.length && free() && t[0] === w.edges[w.edges.length - 1]) {
        const e = t.shift()!; w.edges.pop(); w.nodes.pop(); w.meters -= g.len[e];
      }
      lay(t);
    }
    if (isStop(tour[i])) w.stops.push({ c: tour[i], i: w.nodes.length - 1 });
  }
  if (!search(g, st, w.nodes[w.nodes.length - 1], 1e9, half)) return null;
  const last = w.nodes[w.nodes.length - 1], t = trace(g, last), side = t.end === -2 ? 0 : 1;
  const back = t.edges.reverse();
  if (tour.length && !isStop(tour[tour.length - 1])) while (back.length && w.edges.length && free() && back[0] === w.edges[w.edges.length - 1]) { const e = back.shift()!; w.edges.pop(); w.nodes.pop(); w.meters -= g.len[e]; }
  lay(back); w.home = t.end;
  const l = side ? st.db : st.da; w.meters += l; if (half[side]) w.again += l;
  w.meters += 2 * st.gap;
  return w;
}

/** What a walk goes past: mean niceness, metres by kind, metres at each known place, share of metres other offers use. */
function measure(g: Graph, w: Walk): { nice: number; kind: number[]; marks: Float64Array; shared: number; rough: number; most: number; knots: number } {
  const kind = [0, 0, 0, 0, 0], on = new Map<number, number>(); let sum = 0, all = 0, shared = 0, rough = 0, most = 0, knots = 0;
  const by = new Map<number, number>(), met = new Set<number>();
  for (const e of w.edges) { const l = g.len[e]; all += l; sum += l * g.nice[e]; kind[g.kind[e]] += l; if (g.avoid[e] === g.offer) shared += l; if (g.rough[e]) rough += l; if (!on.has(e) && g.name[e]) { const t = (by.get(g.name[e]) ?? 0) + l; by.set(g.name[e], t); if (t > most) most = t; } on.set(e, (on.get(e) ?? 0) + l); }
  // a knot: the walk comes back to a corner it has been through, other than by turning straight round (a stretch walked twice is one knot)
  for (let i = 0, was = false; i < w.nodes.length; i++) { const v = w.nodes[i], hit = met.has(v); if (hit && !was) knots++; was = hit; met.add(v); }
  const marks = new Float64Array(g.marks.length);
  if (on.size) g.marks.forEach((m, i) => { for (const e of m.edges) if (on.has(e)) marks[i] += g.len[e]; });
  return { nice: all ? sum / all : 0, kind, marks, shared: all ? shared / all : 0, rough, most, knots };
}

/** Length of a string pulled tight around the walk: a plain loop is about as long as this, a serpentine much longer. */
function hull(g: Graph, nodes: readonly number[]): number {
  const p = [...nodes].sort((a, b) => g.X[a] - g.X[b] || g.Y[a] - g.Y[b]), turn = (a: number, b: number, c: number) => (g.X[b] - g.X[a]) * (g.Y[c] - g.Y[a]) - (g.Y[b] - g.Y[a]) * (g.X[c] - g.X[a]);
  let total = 0;
  for (const side of [p, p.slice().reverse()]) {
    const h: number[] = [];
    for (const v of side) { while (h.length > 1 && turn(h[h.length - 2], h[h.length - 1], v) <= 0) h.pop(); h.push(v); }
    for (let i = 1; i < h.length; i++) total += Math.hypot(g.X[h[i]] - g.X[h[i - 1]], g.Y[h[i]] - g.Y[h[i - 1]]);
  }
  return Math.max(1, total);
}

function rng(seed: number): () => number {
  let a = (Math.floor(seed) * 2654435761 + 1013904223) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Metres of new ground on each named street: the block walked out and back again to the door counts once. */
function streets(g: Graph, st: Start, w: Walk): Map<string, number> {
  const by = new Map<string, number>(), add = (n: number, l: number) => { if (n) by.set(g.names[n], (by.get(g.names[n]) ?? 0) + l); };
  add(g.name[st.e], w.home && w.home !== w.out ? st.da + st.db : w.out === -2 ? st.da : st.db);
  for (const e of new Set(w.edges)) add(g.name[e], g.len[e]);
  return by;
}
/** "Elmgrove Ave", "Elmgrove Avenue" and "Blackstone Boulevard Walking Path" name one place each. */
const plain = (s: string) => s.replace(/ (St|Street|Ave|Avenue|Blvd|Boulevard|Pkwy|Parkway|Rd|Dr|Ct|Pl|Ln|Ter|Way)\b.*$/, '');

function finish(g: Graph, st: Start, w: Walk, spotOf: (c: number) => Spot, loop: boolean, style: Style | null): Route {
  const pts: [number, number][] = [], put = (x: number, y: number) => { const p = toLL(g, x, y), l = pts[pts.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) pts.push(p); };
  /** the piece of the starting edge between the start point and one of its ends, walked outward */
  const stub = (end: number, out: boolean) => {
    const idx: number[] = [];
    if (end === -2) for (let i = st.seg; i >= 0; i--) idx.push(i); else for (let i = st.seg + 1; i < count(g, st.e); i++) idx.push(i);
    for (const i of out ? idx : idx.reverse()) put(px(g, st.e, i), py(g, st.e, i));
  };
  const steps: Step[] = [], step = (name: number, m: number) => { const s = g.names[name], l = steps[steps.length - 1]; if (l && l.street === s) l.meters += m; else steps.push({ street: s, meters: m }); };
  const stops: Stop[] = [], hoodM = new Map<number, number>(), order: number[] = [];
  put(st.ox, st.oy); put(st.x, st.y); stub(w.out, true);
  let run = st.gap + (w.out === -2 ? st.da : st.db), k = 0;
  step(g.name[st.e], run);
  const here = (i: number) => { while (k < w.stops.length && w.stops[k].i === i) stops.push({ ...spotOf(w.stops[k++].c), at: Math.round(run) }); };
  here(0);
  for (let i = 0; i < w.edges.length; i++) {
    const e = w.edges[i], v = w.nodes[i], fwd = g.A[e] === v, n = count(g, e);
    for (let j = 1; j < n; j++) put(px(g, e, fwd ? j : n - 1 - j), py(g, e, fwd ? j : n - 1 - j));
    run += g.len[e]; step(g.name[e], g.len[e]);
    const h = g.hood[w.nodes[i + 1]]; if (h) { if (!hoodM.has(h)) order.push(h); hoodM.set(h, (hoodM.get(h) ?? 0) + g.len[e]); }
    here(i + 1);
  }
  if (loop) { stub(w.home, false); put(st.x, st.y); put(st.ox, st.oy); const l = (w.home === -2 ? st.da : st.db) + st.gap; run += l; step(g.name[st.e], l); }
  // a few metres of crosswalk or a jog is not an instruction
  const merged: Step[] = [];
  let carry = 0;
  for (const s of steps) {
    const l = merged[merged.length - 1];
    if (s.meters < (s.street ? 15 : 35) && steps.length > 1) { if (l) l.meters += s.meters; else carry += s.meters; }
    else if (l && l.street === s.street) l.meters += s.meters;
    else { merged.push({ street: s.street, meters: s.meters + carry }); carry = 0; }
  }
  if (!merged.length) merged.push({ street: steps[0].street, meters: carry });
  const m = measure(g, w), kinds = m.kind.map(Math.round);
  let landmark: string | null = null, fame = 0;
  for (const [i, k] of g.marks.entries()) { const l = m.marks[i], f = k.rank * k.rank * l; if (l >= claim(w.meters || run) && f > fame) { fame = f; landmark = k.name; } }
  let main = '', most = 0;
  for (const [s, l] of streets(g, st, w)) if (l > most) { most = l; main = s; }
  // a rise counts once it is more than 1.5 m, so uneven ground is not a hill
  let climb = 0, low = Infinity, high = -Infinity;
  for (const v of w.nodes) { const h = g.z[v] / 2; if (h > high) high = h; if (low === Infinity) low = h; if (h < high - 1.5) { if (high - low > 1.5) climb += high - low; low = high = h; } if (h < low) low = high = h; }
  if (high - low > 1.5) climb += high - low;
  const mine = new Set(stops.map((s) => s.hood));
  const hoods = order.filter((h) => (hoodM.get(h) ?? 0) >= 80 || mine.has(g.hoods[h - 1])).map((h) => g.hoods[h - 1]);
  for (const h of mine) if (!hoods.includes(h)) hoods.push(h);
  return { path: pts, stops, meters: Math.round(run), minutes: Math.round((run / PER_MIN + stops.length * STOP_MIN) * 10) / 10, steps: merged.map((s) => ({ street: s.street, meters: Math.round(s.meters) })), hoods, gap: Math.round(st.gap),
    style, nice: Math.round(100 * Math.max(0, Math.min(1, (m.nice - 2) / 6))), kind: { park: kinds[1], water: kinds[2], quiet: kinds[0], busy: kinds[3] }, landmark, main, climb: Math.round(climb), longer: false };
}

// ------------------------------------------------------------------ the public planners

export function pathTo(g: Graph, start: LatLng, spot: Spot): Route | null {
  try {
    const st = findStart(g, start), dst = g.spots.get(spot.id) ?? -1;
    if (!st || dst < 0) return null;
    g.walk++;
    if (!search(g, st, dst, 1e9)) return null;
    const t = trace(g, dst), nodes = [t.end === -2 ? g.A[st.e] : g.B[st.e]];
    for (const e of t.edges) { const v = nodes[nodes.length - 1]; nodes.push(g.A[e] === v ? g.B[e] : g.A[e]); }
    return finish(g, st, { nodes, edges: t.edges, out: t.end, home: 0, stops: [{ c: 0, i: nodes.length - 1 }], meters: 0, again: 0 }, () => spot, false, null);
  } catch { return null; }
}

/** The points in a link's `?via=`: "41.82817,-71.38555;41.8292,-71.38629". Null when there are none, too many or one that isn't a point. */
export function parseVia(q: string | null): LatLng[] | null {
  const l = (q ?? '').split(';').filter(Boolean).map((p) => { const m = /^(-?\d{1,3}\.\d{1,7}),(-?\d{1,3}\.\d{1,7})$/.exec(p.trim()); return m ? { lat: +m[1], lng: +m[2] } : null; });
  return l.length && l.length <= 15 && l.every((p) => p) ? (l as LatLng[]) : null;
}

/** A route set up for one account during the event, for a demo: the account by a hash, so nobody can read who. Goes with the event. */
const OWN: Record<number, string> = { 3712386445: '41.82817,-71.38555;41.82920,-71.38629;41.82923,-71.38789;41.82842,-71.38860;41.83004,-71.38795;41.83264,-71.38861;41.83231,-71.38961;41.83143,-71.38610;41.83087,-71.38542' };
export const ownVia = (uid: string | undefined): string | null => {
  let h = 2166136261;
  for (const c of uid ?? '') h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (uid && OWN[h >>> 0]) || null;
};

/** A walk somebody already worked out: from where the person stands through each point in turn, and back. The points
 *  only shape it; its stops are the corners it goes past, as on any other walk. A street may be walked twice. */
export function planVia(g: Graph, spots: readonly Spot[], start: LatLng, via: readonly LatLng[]): Route | null {
  try {
    const st = findStart(g, start), at = via.map((p) => nearest(g, p.lat, p.lng));
    if (!st || !at.length || at.some((p) => p.distM > 200)) return null;
    g.offer++; use(g, 'new');
    const w: Walk = { nodes: [], edges: [], out: 0, home: 0, stops: [], meters: 0, again: 0 };
    const lay = (edges: number[]) => { for (const e of edges) { const v = w.nodes[w.nodes.length - 1]; w.edges.push(e); w.nodes.push(g.A[e] === v ? g.B[e] : g.A[e]); } };
    for (const { node } of at) {
      g.walk++; // every leg on its own: going back the way they came is fine here
      const last = w.nodes[w.nodes.length - 1];
      if (last === node) continue;
      if (!search(g, last ?? st, node, 1e9)) return null;
      const t = trace(g, node);
      if (last === undefined) { w.out = t.end; w.nodes.push(t.end === -2 ? g.A[st.e] : g.B[st.e]); }
      lay(t.edges);
    }
    g.walk++;
    const last = w.nodes[w.nodes.length - 1];
    if (!search(g, st, last, 1e9)) return null;
    const t = trace(g, last);
    lay(t.edges.reverse()); w.home = t.end;
    const byNode = new Map(spots.flatMap((s, c) => { const v = g.spots.get(s.id); return v === undefined ? [] : [[v, c] as const]; }));
    w.nodes.forEach((v, i) => { const c = byNode.get(v); if (c !== undefined) { byNode.delete(v); w.stops.push({ c, i }); } });
    return finish(g, st, w, (c) => spots[c], true, null);
  } catch { return null; } finally { use(g, 'new'); }
}

const LENGTHS: Minutes[] = [20, 40, 60, 120];

/** One loop. When nothing fits the minutes asked, the next longer one that does, with `longer` set. */
export function planLoop(g: Graph, spots: readonly Spot[], start: LatLng, opts: LoopOpts): Route | null {
  g.offer++;
  return longer(g, spots, start, opts)?.route ?? null;
}

/** Three kinds of walk from one place. A kind that would only repeat another is null. */
export function planOffers(g: Graph, spots: readonly Spot[], start: LatLng, opts: Omit<LoopOpts, 'style'>): Offers {
  const out: Offers = { scenic: null, winding: null, new: null };
  const made: Plan[] = [];
  g.offer++;
  for (const style of ['scenic', 'winding', 'new'] as const) {
    const least = style === 'new' ? Math.max(0, ...made.filter((m) => !m.route.longer).map((m) => m.route.stops.length)) : 0;
    let p = longer(g, spots, start, { ...opts, style, least });
    for (let k = 1; k < (opts.minutes > 60 ? 2 : 4) && p && p.shared > 0.4; k++) { const q = longer(g, spots, start, { ...opts, style, least, seed: (opts.seed ?? 0) + 101 * k }); if (q && q.shared < p.shared) p = q; }
    if (!p || p.shared > 0.6) continue;
    out[style] = p.route; made.push(p);
    for (const e of p.walk.edges) { g.avoid[e] = g.offer; for (let i = g.T0[e]; i < g.T0[e + 1]; i++) g.avoid[g.twin[i]] = g.offer; }
  }
  // "nothing shorter starts here" cannot stand beside a walk that is shorter
  if (made.some((p) => !p.route.longer)) for (const p of made.filter((m) => m.route.longer)) { out[p.route.style!] = null; made.splice(made.indexOf(p), 1); }
  // no two cards under one name: a later walk takes its next street
  const said = new Set<string>(), dim = (s: string) => (ROUGH.has(s) ? 0.6 : 1); // nor under a ramp road, if a better street comes close
  for (const { route, walk, st } of made) {
    const by = [...streets(g, st, walk)].sort((a, b) => b[1] * dim(b[0]) - a[1] * dim(a[0])), pick = by.find(([s]) => !said.has(plain(s)));
    if (route.style === 'scenic' && route.landmark) said.add(plain(route.landmark));
    else { if (pick) route.main = pick[0]; said.add(plain(route.main)); }
  }
  return out;
}

type Plan = { route: Route; walk: Walk; shared: number; st: Start };
/** least: stops another offer already has, so that "most to check" is not the one with fewer */
type Ask = LoopOpts & { least?: number };
function longer(g: Graph, spots: readonly Spot[], start: LatLng, opts: Ask): Plan | null {
  try {
    const hope = spots.some((s) => !opts.visited?.has(s.id));
    let small: Plan | null = null;
    for (const minutes of LENGTHS) {
      if (minutes < opts.minutes) continue;
      const p = plan(g, spots, start, { ...opts, minutes });
      if (!p || (hope && !p.route.stops.length)) continue;
      if (minutes !== opts.minutes) p.route.longer = true;
      if (p.route.minutes >= minutes * TOO_SHORT) return p;
      small ??= p;
    }
    return small;
  } catch { /* no walk is better than a broken page */ } finally { use(g, 'new'); }
  return null;
}

type Cand = { spot: Spot | null; node: number; x: number; y: number; v: number };

function plan(g: Graph, spots: readonly Spot[], start: LatLng, opts: Ask): Plan | null {
  const style = opts.style ?? 'new', T = opts.minutes, st = findStart(g, start);
  if (!st || !(T > 0)) return null;
  const rand = rng(opts.seed ?? 0), budget = Math.max(200, T * PER_MIN * 0.88 - 2 * st.gap);
  // ---- spots close enough to be on a loop of this length
  const reach = budget / 2;
  let cands: Cand[] = [];
  for (const s of spots) {
    const node = g.spots.get(s.id);
    if (node === undefined || opts.visited?.has(s.id)) continue;
    const d = Math.hypot(g.X[node] - st.x, g.Y[node] - st.y);
    if (d < reach * 0.85) cands.push({ spot: s, node, x: g.X[node], y: g.Y[node], v: VALUE[s.k] ?? 1 });
  }
  use(g, 'new');
  g.walk++;
  search(g, st, -1, reach * 1.35);
  const far = new Float32Array(g.N).fill(Infinity);
  for (let v = 0; v < g.N; v++) if (g.closed[v] === g.stamp) far[v] = g.dist[v];
  const d0: number[] = [];
  cands = cands.filter((c) => { if (g.mark[c.node] !== g.stamp || g.dist[c.node] > reach * 1.3) return false; d0.push(g.dist[c.node]); return true; });
  const n = cands.length, span = 1500;
  /** Kept on the graph: the same whatever the walk, so three offers and "three more" share the work. */
  const row = (i: number): Float32Array => {
    const at = slot[i]; let r = g.rows[at];
    if (!r) {
      r = new Float32Array(g.spotAt.size); use(g, 'new'); g.walk++; g.free = true; search(g, cands[i].node, -1, span); g.free = false;
      for (const [v, j] of g.spotAt) r[j] = g.closed[v] === g.stamp ? g.dist[v] : Math.max(span, 1.45 * Math.hypot(g.X[v] - cands[i].x, g.Y[v] - cands[i].y));
      g.rows[at] = r;
    }
    return r;
  };
  const slot = cands.map((c) => g.spotAt.get(c.node)!);
  /** -1 is the start; n and up are shaping points */
  const D = (a: number, b: number): number => {
    if (a === b) return 0;
    if (a < 0) return b < n ? d0[b] : 1.3 * Math.hypot(cands[b].x - st.x, cands[b].y - st.y);
    if (b < 0) return D(b, a);
    if (a >= n || b >= n) return 1.3 * Math.hypot(cands[a].x - cands[b].x, cands[a].y - cands[b].y);
    return row(a)[slot[b]];
  };
  const isStop = (c: number) => c < n, nodeOf = (c: number) => cands[c].node;
  const atNode = new Map<number, number>(); cands.forEach((c, i) => atNode.set(c.node, i));

  const startHood = g.hood[g.A[st.e]];
  /** Corners in the neighborhood where the walk starts count a bit more: the point is to cover your own ground. */
  const value = (w: Walk) => { let v = 0; for (const s of w.stops) v += cands[s.c].v + (startHood && g.hood[cands[s.c].node] === startHood ? 0.3 : 0); return v; };
  const minutes = (w: Walk) => w.meters / PER_MIN + w.stops.length * STOP_MIN;
  const par = T / 5; // a good haul of value for the time
  const lead = (opts.seed ?? 0) * 2.4 + rand() * 0.5; // each seed looks mainly in a new direction
  /** How far a stop is reached by going in and back out the same way, metres one way. */
  const spur = (w: Walk, i: number) => { let m = 0; for (let k = 1; i - k >= 0 && i + k <= w.edges.length && w.edges[i - k] === w.edges[i + k - 1]; k++) m += g.len[w.edges[i - k]]; return m; };
  const spurs = (w: Walk) => { let k = 0; for (const s of w.stops) k += Math.min(1.5, spur(w, s.i) / 150); return k; };
  const usual = USUAL[T] ?? T / 7.5, wanted = style === 'new' ? Math.max(opts.least ?? 0, T <= 20 ? 2 : T / 10) : Math.max(2, Math.ceil(usual * 0.6));
  /** Metres at the best classic on the walk. */
  const classic = (m: Float64Array) => { let b = 0; g.marks.forEach((k, i) => { if (k.rank === 3 && m[i] > b) b = m[i]; }); return b; };
  const CLASSIC_M = claim(T * PER_MIN * 0.88);
  /** The longest stretch with nothing to look at, metres; the way home counts. */
  const bare = (w: Walk) => { let run = 0, at = 0, most = 0, k = 0; for (let i = 0; i <= w.edges.length; i++) { if (k < w.stops.length && w.stops[k].i === i) { most = Math.max(most, run - at); at = run; while (k < w.stops.length && w.stops[k].i === i) k++; } if (i < w.edges.length) run += g.len[w.edges[i]]; } return Math.max(most, run - at); };
  const score = (w: Walk, heading: number) => {
    const t = minutes(w) / T; let area = 0;
    for (let i = 0; i < w.nodes.length; i++) { const a = w.nodes[i], b = w.nodes[(i + 1) % w.nodes.length]; area += (g.X[a] - st.x) * (g.Y[b] - st.y) - (g.X[b] - st.x) * (g.Y[a] - st.y); }
    const round = Math.min(1, (4 * Math.PI * Math.abs(area) / 2) / (w.meters * w.meters || 1));
    const L = w.meters || 1, m = measure(g, w), quiet = m.kind[0] / L, busy = m.kind[3] / L;
    const fit = -3 * Math.max(0, 0.9 - t) - 40 * Math.max(0, t - 1.04) - 12 * Math.max(0, 0.78 - t) - 0.3 * spurs(w) - 0.4 * Math.max(0, wanted - w.stops.length) - 3 * Math.max(0, m.shared - 0.12)
      - 0.32 * m.knots - 2.2 * m.rough / L - 0.5 * Math.min(1.5, Math.max(0, bare(w) - 0.36 * T * PER_MIN) / 1000) + 0.9 * Math.min(0.3, m.most / L);
    const haul = Math.min(1.6, value(w) / par);
    if (style === 'scenic') return fit + 0.35 * haul + 5 * m.nice / 9 + 1.1 * Math.min(1, classic(m.marks) / (1.15 * claim(L))) + (classic(m.marks) >= CLASSIC_M && w.stops.length >= wanted ? 0.8 : 0) - 7 * w.again / L + 0.4 * round + 0.15 * Math.cos(heading - lead) - 0.8 * busy;
    if (style === 'winding') return fit + 1.6 * Math.min(0.6, L / hull(g, w.nodes) - 1) + 0.4 * haul + 1.6 * quiet - 1.6 * busy + 0.8 * m.nice / 9 - 7 * w.again / L + 0.3 * Math.cos(heading - lead);
    return fit - 0.8 * Math.max(0, (opts.least ?? 0) - w.stops.length) + 1.25 * haul - 7 * w.again / L + 0.5 * round - 0.9 * busy + 0.32 * Math.cos(heading - lead);
  };

  /** Spots passed on the way count as stops while there is time for them. */
  const sweep = (w: Walk) => {
    const have = new Set(w.stops.map((s) => s.c));
    for (let i = 0; i < w.nodes.length; i++) {
      const c = atNode.get(w.nodes[i]);
      if (c === undefined || have.has(c) || minutes(w) + STOP_MIN > T * 1.045) continue;
      have.add(c); w.stops.push({ c, i });
    }
    w.stops.sort((a, b) => a.i - b.i);
  };
  const swap2 = (tour: number[]) => {
    for (let pass = 0, better = true; better && pass < 6; pass++) {
      better = false;
      for (let i = 0; i < tour.length - 1; i++) for (let k = i + 1; k < tour.length; k++) {
        const a = i ? tour[i - 1] : -1, d = k + 1 < tour.length ? tour[k + 1] : -1;
        if (D(a, tour[k]) + D(tour[i], d) + 1 < D(a, tour[i]) + D(tour[k], d)) {
          for (let l = i, r = k; l < r; l++, r--) { const s = tour[l]; tour[l] = tour[r]; tour[r] = s; }
          better = true;
        }
      }
    }
  };
  const length = (tour: number[]) => { let s = 0, p = -1; for (const c of tour) { s += D(p, c); p = c; } return s + D(p, -1); };

  type Try = { w: Walk; s: number; heading: number };
  const build = (heading: number, size: number, ban: ReadonlySet<number>, turn: number, seedTour: number[] = []): Try | null => {
    // a circle through the start: spots near its line are worth more, so the walk goes around instead of out and back
    const r = budget / (2 * Math.PI * 1.27) * size, cx = st.x + r * Math.cos(heading), cy = st.y + r * Math.sin(heading);
    const pull = new Float32Array(cands.length);
    for (let i = 0; i < n; i++) { const off = (Math.hypot(cands[i].x - cx, cands[i].y - cy) - r) / (0.5 * r); pull[i] = ban.has(i) ? 0 : cands[i].v * (0.8 + 0.4 * noise[i]) * Math.exp(-off * off); }
    let phi = style === 'new' ? 0.93 : 1, best: Try | null = null;
    const tour: number[] = seedTour.slice(), dead = new Set<number>();
    const fill = () => {
      let len = length(tour);
      for (;;) {
        const stopsNow = tour.reduce((k, c) => k + (isStop(c) ? 1 : 0), 0), left = T * 0.985 - (len * phi + 2 * st.gap) / PER_MIN - stopsNow * STOP_MIN;
        let bi = -1, bp = 0, bs = 0, bd = 0;
        for (let i = 0; i < n; i++) {
          if (pull[i] < 0.04 || dead.has(i) || tour.includes(i)) continue;
          for (let p = 0; p <= tour.length; p++) {
            const a = p ? tour[p - 1] : -1, b = p < tour.length ? tour[p] : -1, d = tour.length ? D(a, i) + D(i, b) - D(a, b) : 2 * D(-1, i), m = d * phi / PER_MIN + STOP_MIN;
            if (m > left) continue;
            const s = pull[i] / (Math.max(0, m) + 1.2);
            if (s > bs) { bs = s; bi = i; bp = p; bd = d; }
          }
        }
        if (bi < 0) return;
        tour.splice(bp, 0, bi); len += bd;
      }
    };
    fill(); swap2(tour); fill();
    for (let round = 0; round < 5; round++) {
      if (!tour.length) shape(tour, cx, cy, r, turn);
      use(g, style);
      const w = realise(g, st, tour, nodeOf, isStop);
      if (!w) return best;
      const t0 = minutes(w); sweep(w);
      const s = score(w, heading);
      if (!best || s > best.s) best = { w, s, heading };
      const t = minutes(w) / T;
      if (t > 1.04) {
        // drop the stop that costs the most time for what it gives
        let bi = -1, bs = -1; const over = t0 - T;
        for (let i = 0; i < tour.length; i++) {
          const a = i ? tour[i - 1] : -1, b = i + 1 < tour.length ? tour[i + 1] : -1, save = (D(a, tour[i]) + D(tour[i], b) - D(a, b)) / PER_MIN + (isStop(tour[i]) ? STOP_MIN : 0);
          const q = Math.min(save, over + 2) / (cands[tour[i]].v || 0.3);
          if (q > bs) { bs = q; bi = i; }
        }
        if (bi < 0) return best;
        dead.add(tour[bi]); tour.splice(bi, 1); phi = Math.max(phi, 0.9 * phi + 0.1 * (w.meters / Math.max(1, length(tour))));
      } else if (t < 0.92) {
        const before = tour.length, est = length(tour);
        phi = Math.min(phi, Math.max(0.6, est > 0 ? (w.meters - 2 * st.gap) / est : phi));
        fill();
        if (tour.length === before) { if (t > 0.86 || !shape(tour, cx, cy, r, turn)) return best; }
        swap2(tour);
      } else return best;
    }
    return best;
  };
  /** Adds a point on the circle, in the widest gap, that is only there to give the walk its length and shape. */
  const shape = (tour: number[], cx: number, cy: number, r: number, turn: number): boolean => {
    if (tour.filter((c) => !isStop(c)).length >= 3) return false;
    const a0 = Math.atan2(st.y - cy, st.x - cx), ang = (c: number) => { const a = (Math.atan2(cands[c].y - cy, cands[c].x - cx) - a0) * turn; return ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); };
    const all = [0, ...tour.map(ang).sort((p, q) => p - q), 2 * Math.PI];
    let gap = 0, mid = Math.PI;
    for (let i = 1; i < all.length; i++) if (all[i] - all[i - 1] > gap) { gap = all[i] - all[i - 1]; mid = (all[i] + all[i - 1]) / 2; }
    const a = a0 + turn * mid, x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
    let node = -1, bd = (0.45 * r) ** 2;
    for (let v = 0; v < g.N; v++) { const dx = g.X[v] - x, dy = g.Y[v] - y, d = dx * dx + dy * dy; if (d < bd && g.H[v + 1] - g.H[v] > 2) { bd = d; node = v; } }
    if (node < 0 || tour.some((c) => cands[c].node === node)) return false;
    cands.push({ spot: null, node, x: g.X[node], y: g.Y[node], v: 0 });
    const c = cands.length - 1; let bp = 0, bc = Infinity;
    for (let p = 0; p <= tour.length; p++) { const u = p ? tour[p - 1] : -1, b = p < tour.length ? tour[p] : -1, d = D(u, c) + D(c, b) - D(u, b); if (d < bc) { bc = d; bp = p; } }
    tour.splice(bp, 0, c); return true;
  };

  const point = (node: number, v: number) => { cands.push({ spot: null, node, x: g.X[node], y: g.Y[node], v }); return cands.length - 1; };
  /**
   * Walks that spend real time at a known place: pick two of its corners far apart, reach it at one and leave it at the other,
   * so the walk goes along the place and home another way. The pair with the most metres there that the time allows, then smaller ones.
   */
  const classics = (): Try[] => {
    const out: Try[] = [], room = T * PER_MIN * 0.93 - 2 * st.gap - Math.ceil(usual * 0.6) * STOP_MIN * PER_MIN;
    const EASE = 0.78; // `far` counts turns and traffic as metres
    const plans: { a: number; b: number; mid: number; worth: number }[] = [];
    for (const k of g.marks) {
      if (k.rank < 2) continue;
      const on = new Set<number>(); for (const e of k.edges) { on.add(g.A[e]); on.add(g.B[e]); }
      const near = [...on].filter((v) => 2 * far[v] * EASE < room); if (near.length < 2) continue;
      near.sort((p, q) => far[p] - far[q]);
      const some = near.filter((_, i) => i % Math.ceil(near.length / 28) === 0), pairs: { a: number; b: number; on: number; all: number }[] = [];
      for (const a of some) for (const b of some) {
        if (a === b) continue;
        const l = 1.1 * Math.hypot(g.X[a] - g.X[b], g.Y[a] - g.Y[b]), all = (far[a] + far[b]) * EASE + l;
        if (all <= room) pairs.push({ a, b, on: l, all });
      }
      for (const part of T > 60 ? [1, 0.8] : [1, 0.9, 0.8, 0.65]) {
        // ties and near ties go by the seed, so "three more" is not the same boulevard corner to corner
        let top: { a: number; b: number; on: number } | null = null, best = 0;
        for (const p of pairs) if (p.all <= room * part) { const v = Math.min(p.on, 0.55 * room) * (0.85 + 0.15 * rand()); if (v > best) { best = v; top = p; } }
        if (top && !plans.some((p) => p.a === top!.a && p.b === top!.b)) {
          const mx = (g.X[top.a] + g.X[top.b]) / 2, my = (g.Y[top.a] + g.Y[top.b]) / 2; let mid = -1, md = 200 * 200;
          for (const v of on) { const d = (g.X[v] - mx) ** 2 + (g.Y[v] - my) ** 2; if (d < md) { md = d; mid = v; } }
          plans.push({ a: top.a, b: top.b, mid: top.on > 350 && mid !== top.a && mid !== top.b ? mid : -1, worth: Math.min(1, best / claim(T * PER_MIN)) * k.rank * (0.8 + 0.4 * rand()) });
        }
      }
    }
    plans.sort((p, q) => q.worth - p.worth);
    for (const { a, b, mid } of plans.slice(0, T > 60 ? 7 : 12)) {
      const tour = [a, mid, b].filter((v) => v >= 0).map((v) => point(v, 99)), h = Math.atan2((g.Y[a] + g.Y[b]) / 2 - st.y, (g.X[a] + g.X[b]) / 2 - st.x), t = build(h, 1, none, 1, tour);
      if (t) out.push(t);
    }
    return out;
  };
  /** Corners a few steps off a line of shaping points are worth the detour. */
  const pickUp = (tour: number[], most: number, off: number, ends: boolean) => {
    /** where corner i fits best: sets at, returns the metres it adds, less for a corner more worth seeing */
    let at = -1;
    const fit = (i: number): number => {
      const { x, y, v } = cands[i]; let best = Infinity;
      for (let p = ends ? 0 : 1; p < tour.length + (ends ? 1 : 0); p++) {
        const u = p ? cands[tour[p - 1]] : st, b = p < tour.length ? cands[tour[p]] : st;
        const d = Math.sqrt((u.x - x) ** 2 + (u.y - y) ** 2) + Math.sqrt((x - b.x) ** 2 + (y - b.y) ** 2) - Math.sqrt((u.x - b.x) ** 2 + (u.y - b.y) ** 2);
        if (d < best) { best = d; at = p; }
      }
      return best / (0.7 + 0.2 * v);
    };
    const list: { i: number; d: number }[] = [];
    for (let i = 0; i < n; i++) { const d = fit(i); if (d < off) list.push({ i, d }); }
    list.sort((a, b) => a.d - b.d);
    let left = most;
    for (const { i } of list) { if (left <= 0) return; if (fit(i) < off) { tour.splice(at, 0, i); left--; } }
  };
  /** A plain ring through the start, then the corners near its line: the clean loop that a tour of scattered corners often is not. */
  const rings = (H: number): Try[] => {
    const out: Try[] = [];
    for (let i = 0; i < H; i++) {
      const heading = lead + (i / H) * 2 * Math.PI, long = [1, 0.7, 1.4][i % 3];
      let L = (T * PER_MIN * 0.96 - usual * 0.8 * STOP_MIN * PER_MIN - 2 * st.gap) / 1.25, best: Try | null = null;
      for (let round = 0; round < 3; round++) {
        const r = L / (2 * Math.PI), c = Math.cos(heading), s = Math.sin(heading), tour: number[] = [];
        for (const a of T > 20 ? [1.25, 2.4, 3.9, 5.05] : [1.6, 3.14, 4.7]) {
          const u = r * long * (1 - Math.cos(a)), v = (r / long) * Math.sin(a) * (i % 2 ? 1 : -1), x = st.x + u * c - v * s, y = st.y + u * s + v * c;
          let node = -1, bd = (0.5 * r) ** 2;
          for (const v of open) { const dx = g.X[v] - x, dy = g.Y[v] - y, d = dx * dx + dy * dy; if (d < bd) { bd = d; node = v; } }
          if (node >= 0 && !tour.some((c) => cands[c].node === node)) tour.push(point(node, 0));
        }
        if (tour.length < 2) break;
        pickUp(tour, usual, T <= 20 ? 160 : 200, true);
        use(g, style);
        const w = realise(g, st, tour, nodeOf, isStop); if (!w) break;
        sweep(w);
        const v = score(w, heading), t = minutes(w) / T;
        if (!best || v > best.s) best = { w, s: v, heading };
        if (t > 0.88 && t < 1.04) break;
        L *= Math.max(0.6, Math.min(1.4, 0.96 / t));
      }
      if (best) out.push(best);
    }
    return out;
  };
  /** Through streets in reach: not a dead end, not a corner on a road nobody would choose. */
  const open: number[] = [];
  for (let v = 0; v < g.N; v++) if (far[v] < Infinity && g.H[v + 1] - g.H[v] > 2) { let ok = true; for (let i = g.H[v]; i < g.H[v + 1]; i++) if (g.rough[g.adj[i]] || g.pen[g.adj[i]] === 7) ok = false; if (ok) open.push(v); }
  /** Up one street and down the next: rows of a grid turned to the streets here, one block out from the way home. */
  const serpentine = (): Try[] => {
    const out: Try[] = [], a = Math.atan2(py(g, st.e, st.seg + 1) - py(g, st.e, st.seg), px(g, st.e, st.seg + 1) - px(g, st.e, st.seg));
    const calm: number[] = [];
    for (let v = 0; v < g.N; v++) if (far[v] < Infinity) { let ok = 0; for (let i = g.H[v]; i < g.H[v + 1]; i++) if (g.pen[g.adj[i]] < 2) ok++; if (ok > 1) calm.push(v); }
    const quietNode = (x: number, y: number) => { let node = -1, bd = 130 * 130; for (const v of calm) { const dx = g.X[v] - x, dy = g.Y[v] - y, d = dx * dx + dy * dy; if (d < bd) { bd = d; node = v; } } return node; };
    for (const axis of [a, a + Math.PI / 2]) for (const f of [1, -1]) for (const side of [1, -1]) for (const R of T <= 20 ? [2, 3] : T <= 40 ? [3, 4] : T <= 60 ? [4, 6] : [f * side > 0 ? 6 : 8]) {
      const ux = f * Math.cos(axis), uy = f * Math.sin(axis), vx = -uy * side, vy = ux * side, h = 125, w0 = 95;
      let L = (T * PER_MIN * 0.97 - usual * 0.7 * STOP_MIN * PER_MIN - 2 * st.gap) / 1.12, best: Try | null = null;
      for (let round = 0; round < 3; round++) {
        const W = (L - 2 * (R - 1) * h + (R - 2) * w0) / R;
        if (W < 150) break;
        const tour: number[] = [], add = (u: number, v: number) => { const node = quietNode(st.x + u * ux + v * vx, st.y + u * uy + v * vy); if (node >= 0 && (!tour.length || cands[tour[tour.length - 1]].node !== node)) tour.push(point(node, 0)); };
        for (let k = 0; k < R; k++) { const far1 = k % 2 === 0; if (k > 0) add(far1 ? w0 : W, k * h); add(far1 ? W : w0, k * h); }
        if (R % 2) add(W, (R - 1) * h);
        if (R > 2) add(0, (R - 1) * h);
        if (tour.length < 3) break;
        pickUp(tour, usual, 110, false);
        use(g, style);
        const w = realise(g, st, tour, nodeOf, isStop); if (!w) break;
        sweep(w);
        const s = score(w, Math.atan2(uy + vy, ux + vx)), t = minutes(w) / T;
        if (!best || s > best.s) best = { w, s, heading: Math.atan2(uy + vy, ux + vx) };
        if (t > 0.88 && t < 1.04) break;
        L *= Math.max(0.6, Math.min(1.35, 0.96 / t));
      }
      if (best) out.push(best);
    }
    return out;
  };

  const noise = Float32Array.from({ length: n }, () => rand());
  const tries: Try[] = [], none = new Set<number>(), H = style === 'winding' ? 4 : T > 60 ? 6 : style === 'new' ? 20 : 10, sizes = [1, 0.8, 1.15, 0.9, 0.65];
  for (let i = 0; i < H; i++) { const t = build(lead + (i / H) * 2 * Math.PI, sizes[i % 5], none, i % 2 ? 1 : -1); if (t) tries.push(t); }
  if (T <= 20 && n > 1) {
    // so short that the shape matters less than having two places to look: try the nearest pairs outright
    const two: { s: number; t: number[] }[] = [];
    for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) { const s = length([i, k]); if (s < budget * 1.25) two.push({ s, t: [i, k] }); }
    two.sort((a, b) => a.s - b.s);
    for (const { t } of two.slice(0, 12)) { const x = (cands[t[0]].x + cands[t[1]].x) / 2 - st.x, y = (cands[t[0]].y + cands[t[1]].y) / 2 - st.y, r = build(Math.atan2(y, x), 1, none, 1, t); if (r) tries.push(r); }
  }
  tries.push(...rings(T > 60 ? 6 : 16));
  if (style === 'scenic') {
    tries.push(...classics());
    const keeps = () => tries.filter((t) => classic(measure(g, t.w).marks) >= CLASSIC_M && t.w.stops.length >= wanted - 1 && minutes(t.w) <= T * 1.05 && minutes(t.w) >= T * 0.75 && t.w.again < 0.2 * t.w.meters);
    let good = keeps();
    for (let i = 0; i < (T > 60 ? 1 : 4) && !good.length; i++) { for (let c = 0; c < n; c++) noise[c] = rand(); tries.push(...classics()); good = keeps(); } // one seed's taste can miss it
    if (good.length) { tries.length = 0; tries.push(...good); }
  }
  if (style === 'winding') tries.push(...serpentine());
  if (!tries.length) return null;
  tries.sort((a, b) => b.s - a.s);
  let best = tries[0];
  // the best few: take out any stop that is only reached by going in and back the same way, and try again
  for (const t of tries.slice(0, 3)) {
    let cur = t;
    for (let pass = 0; pass < 2; pass++) {
      const ban = new Set<number>();
      for (const s of cur.w.stops) if (spur(cur.w, s.i) > 50) ban.add(s.c);
      if (!ban.size) break;
      const kept = cur.w.stops.map((s) => s.c).filter((c) => !ban.has(c)), again = build(cur.heading, 1, ban, 1, kept);
      if (!again || again.s <= cur.s || (style === 'scenic' && classic(measure(g, again.w).marks) < Math.min(CLASSIC_M, classic(measure(g, cur.w).marks)))) break;
      cur = again;
    }
    if (cur.s > best.s) best = cur;
  }
  return { route: finish(g, st, best.w, (c) => cands[c].spot as Spot, true, style), walk: best.w, st, shared: measure(g, best.w).shared };
}
