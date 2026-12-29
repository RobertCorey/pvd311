/**
 * Points for the After-Storm Walk (dates: shared/storm.ts). The one copy of the rules: the Worker uses them to refuse a
 * second score, the app to show the total. Pure: no clock, no network.
 *   A patrol: a point a minute, for picking a route, walking it and marking it clear at its end, so a longer one is worth
 *   more (Rob, 2026-12-29). A problem: 20 as soon as they tap Send, on a patrol or not (Rob, 2026-12-28).
 *   They don't wait for the city. When the AI check calls it junk, or a person turns it down, the 20 are taken back; a
 *   person who then sends it on after all gives them back.
 *   One of each kind of problem per place, person and New York day. The same photo never counts twice.
 *   A blocked drain they cleared themselves, a photo before and one after: the 20 times a bonus that
 *   is drawn when the photos pass, 2, 3 or 5 (Rob, 2026-12-29: randomness, a drain clear bonus). The question whether it
 *   is safe comes first and never mentions points. It never goes to the city: there is nothing left to fix.
 *   Before patrols (the first day until the evening) a tap at a corner was a check-in for 5. Those keep their points.
 *   No cap, and nothing compares people.
 */
import { stormPhotosOpen } from './storm.js';

export const CHECKIN_POINTS = 5;
export const PROBLEM_POINTS = 20;
/** What a walk of this many minutes counts for: whole fives, so the card and the score say the same round number. */
export const patrolMinutes = (minutes: number): number => Math.min(PATROL_MAX, Math.max(5, Math.round(minutes / 5) * 5));
/** The longest patrol, in minutes. */
export const PATROL_MAX = 240;
/** Two places this close on one day are the same place, unless both name a corner. */
export const SPOT_METERS = 40;
/** dHashes this many bits apart or fewer are the same photo. */
export const SAME_PHOTO_BITS = 4;

export interface StormPlace { corner: string | null; lat: number | null; lng: number | null }
/** One check-in, as GET /api/storm/me returns it. `at` is when the server got it, unique per person. */
export interface StormCheck { corner: string; lat: number; lng: number; day: string; at: string }
/** One route walked and marked clear. How long and which day, never where. `id` comes from the phone. */
export interface StormPatrol { id: string; minutes: number; day: string; at: string }
/** A blocked drain cleared by hand (or foot). */
export interface StormDrain { id: string; day: string; at: string; /** The bonus drawn. */ x: number }
/** The bonus for a number from 0 up to 1. */
export const drainBonus = (r: number): number => (r < 0.55 ? 2 : r < 0.85 ? 3 : 5);
/** What scoring needs of a GET /api/me/reports item. */
export interface StormReport {
  lat: number | null; lng: number | null; createdAt: string | null; status: string; category?: string;
  /** What the AI check held it for, while it waits for a person. */ junk?: string | null;
  /** Why it was not sent on. */ notFiled?: { code: string } | null;
}
/** Did this report lose its points? Someone else having told the city first is not junk. */
export const stormOff = (r: StormReport): boolean => !!r.junk || (r.status === 'rejected' && r.notFiled?.code !== 'duplicate');
/** A problem sent from this phone that the server's list doesn't have yet. */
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

/** The whole event's score. Order of the lists doesn't matter; a corner listed twice on one day counts once. */
export function stormScore(o: { checks: readonly StormCheck[]; patrols?: readonly Pick<StormPatrol, 'id' | 'minutes'>[]; drains?: readonly Pick<StormDrain, 'id' | 'x'>[]; reports: readonly StormReport[]; found?: readonly StormFound[] }): { points: number; checkins: number; /** On patrol, in all. */ minutes: number; /** With the city. */ problems: number } {
  const sent: (StormReport & { day: string })[] = [];
  for (const r of [...o.reports].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))) {
    if (stormOff(r) || !r.createdAt || !stormPhotosOpen(Date.parse(r.createdAt))) continue;
    const day = etDay(Date.parse(r.createdAt));
    const same = sent.find((s) => s.day === day && drainKind(s.category) === drainKind(r.category) && near(s, r));
    if (!same) sent.push({ ...r, day });
    else if (r.status === 'sent') same.status = 'sent';
  }
  const checkins = new Set(o.checks.map((c) => `${c.day} ${c.corner}`)).size;
  const bonus = [...new Map((o.drains ?? []).map((d) => [d.id, d.x])).values()].reduce((a, b) => a + b, 0);
  const minutes = [...new Map((o.patrols ?? []).map((p) => [p.id, p.minutes])).values()].reduce((a, b) => a + b, 0);
  const found: StormFound[] = [];
  for (const f of o.found ?? []) {
    const kind = drainKind(f.what), here = (x: StormPlace & { day: string }) => x.day === f.day && sameSpot(x, f);
    if (found.some((x) => drainKind(x.what) === kind && here(x)) || sent.some((x) => x.day === f.day && drainKind(x.category) === kind && near(x, f))) continue;
    found.push(f);
  }
  return { points: minutes + checkins * CHECKIN_POINTS + (found.length + sent.length + bonus) * PROBLEM_POINTS, checkins, minutes, problems: sent.filter((s) => s.status === 'sent').length };
}

/** Levels, lowest first: `id` is the i18n key of the name. */
export const STORM_LEVELS = [
  { id: 'storm.level.puddle_jumper', from: 1 },
  { id: 'storm.level.gutter_scout', from: 30 },
  { id: 'storm.level.drain_whisperer', from: 80 },
  { id: 'storm.level.cloud_buster', from: 160 },
  { id: 'storm.level.harbor_legend', from: 300 },
] as const;
/** The level reached (null below the first) and the next one (null at the top). */
export function stormLevel(points: number): { level: (typeof STORM_LEVELS)[number] | null; next: (typeof STORM_LEVELS)[number] | null } {
  const i = STORM_LEVELS.filter((l) => points >= l.from).length;
  return { level: STORM_LEVELS[i - 1] ?? null, next: STORM_LEVELS[i] ?? null };
}
