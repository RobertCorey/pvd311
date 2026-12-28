import { metres } from './roll';

/** The neighborhood someone covers: where they checked the most places. Worked out on the phone, never asked or sent.
 *  The reward is covering your own ground, so there is one stamp and nothing to gain from another neighborhood. */
export interface Home { hood: string; /** Places checked there. */ n: number; /** Places that finish its stamp. */ of: number }

/** Pieces in a stamp, and the most places one asks for. */
const PIECES = 12;
/** The order the pieces print in, so the picture comes together from all over instead of row by row. */
const ORDER = [5, 10, 0, 7, 8, 2, 9, 3, 4, 6, 1, 11];

export function homeOf(places: readonly { lat: number; lng: number }[], hoodAt: (lat: number, lng: number) => string | null, corners: (hood: string) => number): Home | null {
  const by = new Map<string, { lat: number; lng: number }[]>();
  for (const p of places) {
    const h = hoodAt(p.lat, p.lng); if (!h) continue;
    const seen = by.get(h) ?? []; by.set(h, seen);
    if (!seen.some((x) => metres(x, p) < 45)) seen.push(p); // the same corner again is no new ground
  }
  let best: Home | null = null;
  for (const [hood, seen] of by) if (!best || seen.length > best.n) best = { hood, n: seen.length, of: Math.min(PIECES, corners(hood) || PIECES) };
  return best;
}
export const covered = (h: Home) => h.n >= h.of;
/** Which of the 4 by 3 pieces have printed. */
export function printed(n: number, of: number): boolean[] {
  const k = n >= of ? PIECES : Math.floor((PIECES * n) / of), out = Array<boolean>(PIECES).fill(false);
  for (const i of ORDER.slice(0, k)) out[i] = true;
  return out;
}
