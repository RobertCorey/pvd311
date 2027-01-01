/** The line of a walk, from the places the phone gives while the page is open. Kept on the phone. */
import { lengthOf, metres, shortest, type At } from './paint';
import type { Graph } from '../storm/route';

/** `g`: the phone saw nothing here (locked, in a pocket); the line is the shortest way between. */
export interface Seg { g: 0 | 1; p: At[] }
export interface Line { segs: Seg[]; /** The last place heard, and when. */ last: { at: At; t: number } | null }
export const NONE: Line = { segs: [], last: null };

/** Steps smaller than this are the phone wobbling. */
const STEP = 8;
/** Nobody walks this fast (m/s): a place that jumped. Kept up, it is a bus, which paints nothing. */
const JUMP = 4;
/** Longer without a word than this (s), and the phone was asleep. */
const ASLEEP = 45;
/** The fastest a gap can have been walked (m/s). */
const WALKED = 2.3;

export function hear(line: Line, f: { lat: number; lng: number; t: number; acc?: number }, g: Graph): Line {
  const at: At = [f.lat, f.lng], { segs, last } = line;
  if (!last) return { segs: [...segs, { g: 0, p: [at] }], last: { at, t: f.t } };
  const d = metres(last.at, at), s = Math.max(0.1, (f.t - last.t) / 1000);
  if (d < Math.max(STEP, Math.min(25, (f.acc ?? 0) / 2))) return { segs, last: { at: last.at, t: f.t } };
  const next = { at, t: f.t }, fresh: Seg = { g: 0, p: [at] };
  if (s > ASLEEP) {
    if (d < 60) return { segs: add(segs, at), last: next };
    const way = shortest(g, last.at, at);
    return lengthOf(way) / s <= WALKED ? { segs: [...segs, { g: 1, p: way }, fresh], last: next } : { segs: [...segs, fresh], last: next };
  }
  if (d / s > JUMP) return line; // `last` stays: after a while it is a gap, and too fast for one
  return { segs: add(segs, at), last: next };
}
const add = (segs: Seg[], at: At): Seg[] => { const l = segs[segs.length - 1]; return [...segs.slice(0, -1), { ...l, p: [...l.p, at] }]; };

export const walked = (l: Line): number => l.segs.reduce((m, s) => m + lengthOf(s.p), 0);
