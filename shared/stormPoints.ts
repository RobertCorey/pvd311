/**
 * Points for the After-Storm Walk (dates: shared/storm.ts). The one copy of the rules: the Worker uses them to refuse a
 * second score, the app to show the total. Pure: no clock, no network.
 *   Every place checked: 10, a clear drain once its photo is checked, a problem as soon as it is marked. 10 more for the
 *   problem once the city has it (the report's status is 'sent'), so calling a clear drain a problem gains nothing.
 *   One score per place, kind of thing, person and New York day: a clear drain and a broken sign on one corner both count.
 *   A drain reported there beats a clear check. The same photo never counts twice.
 *   No cap, and nothing compares people.
 */
import { stormPhotosOpen } from './storm.js';

export const CLEAR_POINTS = 10;
/** Marked as a problem, not with the city yet. Counted on the person's own phone only. */
export const FOUND_POINTS = 10;
export const PROBLEM_POINTS = 20;
/** Two photos this close on one day are the same place, unless both name a corner. */
export const SPOT_METERS = 40;
/** dHashes this many bits apart or fewer are the same photo. */
export const SAME_PHOTO_BITS = 4;

export type StormVerdict = 'clear' | 'problem' | 'not_a_drain' | 'unclear_photo' | 'refused';
export interface StormPlace { corner: string | null; lat: number | null; lng: number | null }
/** One checked photo, as GET /api/storm/me returns it. `at` is unique per person. */
export interface StormCheck extends StormPlace { day: string; verdict: StormVerdict; at: string }
/** What scoring needs of a GET /api/me/reports item. */
export interface StormReport { lat: number | null; lng: number | null; createdAt: string | null; status: string; category?: string }
/** A problem marked on the phone. */
export interface StormFound extends StormPlace { day: string; what?: string }
const DRAIN = 'storm_drain';
/** Blocked or broken, it is the same drain. No kind given means a drain. */
export const drainKind = (k?: string): string => (!k || k.startsWith(DRAIN) ? DRAIN : k);

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** New York calendar date (YYYY-MM-DD) of an instant. */
export function etDay(ms: number): string {
  const p = Object.fromEntries(dayFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** Metres on a flat projection: exact enough across a street. */
function near(a: Omit<StormPlace, 'corner'>, b: Omit<StormPlace, 'corner'>): boolean {
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return false;
  const kx = 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot((a.lng - b.lng) * kx, (a.lat - b.lat) * 110_540) <= SPOT_METERS;
}
/** Two named corners are compared by name, anything else by distance. */
export const sameSpot = (a: StormPlace, b: StormPlace): boolean => (a.corner && b.corner ? a.corner === b.corner : near(a, b));

const HEX64 = /^[0-9a-f]{16}$/i;
const bits = (x: bigint) => { let n = 0; for (; x; x &= x - 1n) n++; return n; };
/** Same picture by 64-bit dHash (16 hex digits). A nearly all-0 or all-1 hash is a flat or black frame: it proves nothing. */
export function samePhoto(a: string | null, b: string | null): boolean {
  if (!a || !b || !HEX64.test(a) || !HEX64.test(b)) return false;
  const x = BigInt(`0x${a}`), y = BigInt(`0x${b}`);
  const plain = (h: bigint) => { const n = bits(h); return n <= SAME_PHOTO_BITS || n >= 64 - SAME_PHOTO_BITS; };
  return !plain(x) && !plain(y) && bits(x ^ y) <= SAME_PHOTO_BITS;
}

/** The whole event's score. Order of the lists doesn't matter; a check listed twice counts once. */
export function stormScore(o: { checks: readonly StormCheck[]; reports: readonly StormReport[]; found?: readonly StormFound[] }): { points: number; clears: number; problems: number } {
  const sent: (StormReport & { day: string })[] = [];
  for (const r of [...o.reports].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))) {
    if (r.status !== 'sent' || !r.createdAt || !stormPhotosOpen(Date.parse(r.createdAt))) continue;
    const day = etDay(Date.parse(r.createdAt));
    if (!sent.some((s) => s.day === day && drainKind(s.category) === drainKind(r.category) && near(s, r))) sent.push({ ...r, day });
  }
  const clear: StormCheck[] = [];
  for (const c of [...o.checks].sort((a, b) => a.at.localeCompare(b.at))) {
    if (c.verdict !== 'clear' || sent.some((s) => s.day === c.day && drainKind(s.category) === DRAIN && near(s, c))) continue;
    if (!clear.some((x) => x.day === c.day && (x.at === c.at || sameSpot(x, c)))) clear.push(c);
  }
  const found: StormFound[] = [];
  for (const f of o.found ?? []) {
    const kind = drainKind(f.what), here = (x: StormPlace & { day: string }) => x.day === f.day && sameSpot(x, f);
    if (kind === DRAIN && clear.some(here)) continue;
    if (found.some((x) => drainKind(x.what) === kind && here(x)) || sent.some((x) => x.day === f.day && drainKind(x.category) === kind && near(x, f))) continue;
    found.push(f);
  }
  return { points: clear.length * CLEAR_POINTS + found.length * FOUND_POINTS + sent.length * PROBLEM_POINTS, clears: clear.length, problems: sent.length };
}

/** Levels, lowest first: `id` is the i18n key of the name. */
export const STORM_LEVELS = [
  { id: 'storm.level.puddle_jumper', from: 1 },
  { id: 'storm.level.gutter_scout', from: 50 },
  { id: 'storm.level.drain_whisperer', from: 120 },
  { id: 'storm.level.cloud_buster', from: 250 },
  { id: 'storm.level.harbor_legend', from: 500 },
] as const;
/** The level reached (null below the first) and the next one (null at the top). */
export function stormLevel(points: number): { level: (typeof STORM_LEVELS)[number] | null; next: (typeof STORM_LEVELS)[number] | null } {
  const i = STORM_LEVELS.filter((l) => points >= l.from).length;
  return { level: STORM_LEVELS[i - 1] ?? null, next: STORM_LEVELS[i] ?? null };
}
