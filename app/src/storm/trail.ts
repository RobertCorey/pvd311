/** The ground covered between two check-ins. The game can't follow a phone in a pocket, so it assumes the shortest walk
 *  from the last corner to this one. Worked out and kept on the phone only: a line of streets says where someone lives. */
import { metres, type Print } from './roll';
import { pathTo, type Graph } from './route';

/** Metres a second: faster than this between two check-ins was a car or a bus, and gets no line. */
const ON_FOOT = 3.5;

/** Today's check-ins in order, each with its walk from the one before, for those that have none yet. Empty when there is none to draw. */
export function newWays(g: Graph, prints: readonly Print[], day: string): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  let last: Print | null = null;
  for (const p of prints) {
    if (p.kind !== 'checkin' || p.day !== day || !p.corner) continue;
    if (!p.way) {
      const r = last && pathTo(g, last, { id: p.corner, n: p.place, lat: p.lat, lng: p.lng } as Parameters<typeof pathTo>[2]);
      const quick = r && last?.t && p.t ? r.meters / Math.max(1, (p.t - last.t) / 1000) > ON_FOOT : false;
      out.set(p.id, r && !quick ? r.path.map(([a, b]) => [+a.toFixed(5), +b.toFixed(5)]) : []);
    }
    last = p;
  }
  return out;
}
export const wayMetres = (way: readonly [number, number][]) => way.reduce((m, [lat, lng], i) => (i ? m + metres({ lat: way[i - 1][0], lng: way[i - 1][1] }, { lat, lng }) : 0), 0);
