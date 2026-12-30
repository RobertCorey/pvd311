/**
 * Paint: which blocks someone walked, and when. A block (one edge of the walking graph) keeps only its last date. It is worked
 * out and kept on the phone: a map of the streets someone walks shows where they live.
 */
import type { Graph } from '../src/storm/route';

export type At = [number, number]; // lat, lng
export type Paint = Map<number, number>; // block -> ms when it was last walked
export const DAY = 86_400_000;
/** Paint wears off in four steps of a week. */
export const LASTS = 28;
/** 0 fresh, 1, 2, 3 nearly gone, 4 gone. */
export const wear = (t: number, now: number) => Math.min(4, Math.max(0, Math.floor((now - t) / DAY / 7)));

/** How far a phone's place may be off the street and still be on it. */
const REACH = 28;
/** How much of a block has to be walked for the block to count. */
const MOST = 0.6;

const xy = (g: Graph, [lat, lng]: At): At => [(lng - g.o[0]) * g.kx, (lat - g.o[1]) * g.ky];
export const latlng = (g: Graph, x: number, y: number): At => [g.o[1] + y / g.ky, g.o[0] + x / g.kx];
export const metres = (a: At, b: At) => Math.hypot((a[0] - b[0]) * 111_080, (a[1] - b[1]) * 82_900);
export const lengthOf = (p: readonly At[]) => p.reduce((m, q, i) => (i ? m + metres(p[i - 1], q) : 0), 0);

export function shape(g: Graph, e: number): At[] {
  const p: At[] = [[g.X[g.A[e]], g.Y[g.A[e]]]];
  for (let k = g.S0[e]; k < g.S0[e + 1]; k++) p.push([g.SX[k], g.SY[k]]);
  p.push([g.X[g.B[e]], g.Y[g.B[e]]]);
  return p;
}
export const lineOf = (g: Graph, e: number): At[] => shape(g, e).map(([x, y]) => latlng(g, x, y));

/** The block under a place, going the way they go; -1 when none is close. */
function blockAt(g: Graph, x: number, y: number, dx: number, dy: number): { e: number; at: number } {
  const cx = Math.floor(x / g.cell), cy = Math.floor(y / g.cell), d = Math.hypot(dx, dy) || 1;
  let e = -1, at = 0, best = REACH;
  const seen = new Set<number>();
  for (let r = cy - 1; r <= cy + 1; r++) for (let c = cx - 1; c <= cx + 1; c++) {
    if (r < 0 || c < 0 || r >= g.ch || c >= g.cw) continue;
    for (let k = g.C0[r * g.cw + c]; k < g.C0[r * g.cw + c + 1]; k++) {
      const f = g.cells[k];
      if (seen.has(f)) continue;
      seen.add(f);
      const p = shape(g, f);
      let run = 0;
      for (let i = 1; i < p.length; i++) {
        const [ax, ay] = p[i - 1], ux = p[i][0] - ax, uy = p[i][1] - ay, l = Math.hypot(ux, uy) || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / (l * l)));
        const off = Math.hypot(ax + ux * t - x, ay + uy * t - y) + 22 * (1 - Math.abs((ux * dx + uy * dy) / (l * d))); // a street across is not the one they are on
        if (off < best) { best = off; e = f; at = run + l * t; }
        run += l;
      }
    }
  }
  return { e, at };
}

/** The blocks a line of places went along. */
export function blocks(g: Graph, line: readonly At[]): Set<number> {
  const span = new Map<number, Set<number>>();
  for (let i = 1; i < line.length; i++) {
    const a = xy(g, line[i - 1]), b = xy(g, line[i]), l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // The way they go, over a few places: one place alone jumps around.
    const p = xy(g, line[Math.max(0, i - 3)]), q = xy(g, line[Math.min(line.length - 1, i + 2)]), n = Math.max(1, Math.ceil(l / 6));
    const own = l > 30, dx = own ? b[0] - a[0] : q[0] - p[0], dy = own ? b[1] - a[1] : q[1] - p[1];
    for (let k = 0; k < n; k++) {
      const hit = blockAt(g, a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, dx, dy);
      if (hit.e < 0) continue;
      let s = span.get(hit.e);
      if (!s) span.set(hit.e, (s = new Set()));
      s.add(Math.floor(hit.at / 8));
    }
  }
  const out = new Set<number>();
  for (const [e, s] of span) if (s.size >= Math.max(1, Math.floor((g.len[e] / 8) * MOST))) out.add(e);
  return out;
}

/** The shortest way between two places, on streets. For the website, which sees nothing while the phone is locked. */
export function shortest(g: Graph, from: At, to: At): At[] {
  const near = (p: At) => { const [x, y] = xy(g, p); let v = 0, d = Infinity; for (let i = 0; i < g.N; i++) { const m = Math.hypot(g.X[i] - x, g.Y[i] - y); if (m < d) { d = m; v = i; } } return v; };
  const a = near(from), b = near(to), dist = new Map<number, number>([[a, 0]]), back = new Map<number, number>(), open = new Set([a]), done = new Set<number>();
  while (open.size) {
    let v = -1, d = Infinity;
    for (const o of open) { const k = dist.get(o)! + Math.hypot(g.X[o] - g.X[b], g.Y[o] - g.Y[b]); if (k < d) { d = k; v = o; } }
    if (v === b) break;
    open.delete(v); done.add(v);
    for (let i = g.H[v]; i < g.H[v + 1]; i++) {
      const e = g.adj[i], w = g.A[e] === v ? g.B[e] : g.A[e], n = dist.get(v)! + g.len[e];
      if (!done.has(w) && n < (dist.get(w) ?? Infinity)) { dist.set(w, n); back.set(w, e); open.add(w); }
    }
  }
  const out: At[] = [];
  for (let v = b; v !== a && back.has(v);) { const e = back.get(v)!, p = lineOf(g, e); out.push(...(g.A[e] === v ? p : p.reverse())); v = g.A[e] === v ? g.B[e] : g.A[e]; }
  return [from, ...out.reverse(), to];
}

/** Routes prefer blocks with no paint, then the most worn. */
export function favor(g: Graph, paint: Paint, now: number): () => void {
  const was = Object.values(g.costs).map((c) => [c, c.slice()] as const);
  for (const [e, t] of paint) { const w = wear(t, now); if (w < 4) for (const [c] of was) c[e] *= [3.2, 2.4, 1.5, 1.1][w]; }
  g.rows = [];
  return () => { for (const [c, o] of was) c.set(o); g.rows = []; };
}
