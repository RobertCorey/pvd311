import type { Graph } from './route';

/** A named street as one line, for the names on the map. */
export interface Street { name: string; line: [number, number][] }

/** The walking graph's edges joined into long lines, street by street: at every crossing the straightest way on. */
export function streets(g: Graph): Street[] {
  const at = (x: number, y: number): [number, number] => [g.o[1] + y / g.ky, g.o[0] + x / g.kx];
  const used = new Uint8Array(g.M), out: Street[] = [];
  /** Edge e's points in metres, walked from node v. */
  const points = (e: number, v: number) => {
    const p: [number, number][] = [[g.X[g.A[e]], g.Y[g.A[e]]]];
    for (let k = g.S0[e]; k < g.S0[e + 1]; k++) p.push([g.SX[k], g.SY[k]]);
    p.push([g.X[g.B[e]], g.Y[g.B[e]]]);
    return g.A[e] === v ? p : p.reverse();
  };
  const grow = (line: [number, number][], v: number, name: number) => {
    for (;;) {
      const [x1, y1] = line[line.length - 1], [x0, y0] = line[line.length - 2], d1 = Math.hypot(x1 - x0, y1 - y0) || 1;
      let best = -1, turn = 0.5; // anything sharper is a corner, and starts a line of its own
      for (let i = g.H[v]; i < g.H[v + 1]; i++) {
        const e = g.adj[i];
        if (used[e] || g.name[e] !== name) continue;
        const [, [x2, y2]] = points(e, v), d2 = Math.hypot(x2 - x1, y2 - y1) || 1, cos = ((x1 - x0) * (x2 - x1) + (y1 - y0) * (y2 - y1)) / (d1 * d2);
        if (cos > turn) { turn = cos; best = e; }
      }
      if (best < 0) return;
      used[best] = 1;
      line.push(...points(best, v).slice(1));
      v = g.A[best] === v ? g.B[best] : g.A[best];
    }
  };
  for (let e = 0; e < g.M; e++) {
    const name = g.names[g.name[e]];
    if (used[e] || !name) continue;
    used[e] = 1;
    const line = points(e, g.A[e]);
    grow(line, g.B[e], g.name[e]);
    line.reverse();
    grow(line, g.A[e], g.name[e]);
    out.push({ name, line: line.map(([x, y]) => at(x, y)) });
  }
  return out;
}
