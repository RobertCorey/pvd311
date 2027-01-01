/**
 * Points for the Walk tab, all year (Rob, 2027-01-01: patrol is "ongoing", and "extra point when there are weather events").
 * Same worth as the storm game (stormPoints.ts): a point a minute on patrol, 20 for a problem sent, 20 times the bonus for a
 * drain they cleared. Weather only multiplies what is done on its days. Pure: no clock, no network.
 */
import { CHECKIN_POINTS, PATROL_MAX, PROBLEM_POINTS, drainKind, etDay, sameSpot, stormOff, type StormCheck, type StormDrain, type StormFound, type StormPatrol, type StormReport } from './stormPoints.js';

/** Days with extra points: New York dates, both included. A new storm is one more line here. */
export interface Weather { from: string; to: string; x: number }
export const WEATHER: readonly Weather[] = [
  { from: '2026-12-29', to: '2027-01-03', x: 2 }, // the After-Storm Walk
];
export const weatherOn = (day: string, list: readonly Weather[] = WEATHER): Weather | null => list.find((w) => day >= w.from && day <= w.to) ?? null;
const times = (day: string, list: readonly Weather[]) => weatherOn(day, list)?.x ?? 1;

/**
 * Minutes a patrol is worth when they stop: all of them once most of the route is walked, else the part that was, in whole
 * fives. Never more than twice the time they were out, so a route can't be ridden.
 */
export function patrolWorth(planned: number, /** Share of the route walked, 0 to 1. */ share: number, /** Minutes since they started. */ out: number): number {
  const part = share >= 0.8 ? 1 : Math.max(0, share);
  return Math.min(PATROL_MAX, Math.round(Math.min(planned * part, out * 2) / 5) * 5);
}

export interface WalkDone { checks?: readonly StormCheck[]; patrols: readonly Pick<StormPatrol, 'id' | 'minutes' | 'day'>[]; drains: readonly Pick<StormDrain, 'id' | 'x' | 'day'>[]; reports: readonly StormReport[] }
/** Everything they did, ever. One of each kind of problem per place and day; the order of the lists doesn't matter. */
export function walkScore(o: WalkDone, weather: readonly Weather[] = WEATHER): number {
  let points = 0;
  const once = <T extends { id: string }>(l: readonly T[]) => new Map(l.map((x) => [x.id, x])).values();
  for (const p of once(o.patrols)) points += p.minutes * times(p.day, weather);
  for (const d of once(o.drains)) points += PROBLEM_POINTS * d.x * times(d.day, weather);
  for (const key of new Set((o.checks ?? []).map((c) => `${c.day} ${c.corner}`))) points += CHECKIN_POINTS * times(key.slice(0, 10), weather);
  const sent: StormFound[] = [];
  for (const r of o.reports) {
    if (!r.createdAt || stormOff(r)) continue;
    const f: StormFound = { corner: null, lat: r.lat, lng: r.lng, day: etDay(Date.parse(r.createdAt)), what: r.category };
    if (sent.some((s) => s.day === f.day && drainKind(s.what) === drainKind(f.what) && sameSpot(s, f))) continue;
    sent.push(f);
    points += PROBLEM_POINTS * times(f.day, weather);
  }
  return points;
}

/** Ranks. The first five are the storm crew's, at twice their points, since its days count double here: nobody loses one. */
export const WALK_LEVELS = [
  { id: 'storm.level.puddle_jumper', from: 1 },
  { id: 'storm.level.gutter_scout', from: 60 },
  { id: 'storm.level.drain_whisperer', from: 160 },
  { id: 'storm.level.cloud_buster', from: 320 },
  { id: 'storm.level.harbor_legend', from: 600 },
  { id: 'walk.level.sommelier', from: 1200 },
  { id: 'walk.level.names', from: 2500 },
  { id: 'walk.level.turkey', from: 5000 },
] as const;
export type WalkLevel = (typeof WALK_LEVELS)[number];
/** The rank reached (null before the first) and the next one (null at the top). */
export function walkLevel(points: number): { level: WalkLevel | null; next: WalkLevel | null } {
  const i = WALK_LEVELS.filter((l) => points >= l.from).length;
  return { level: WALK_LEVELS[i - 1] ?? null, next: WALK_LEVELS[i] ?? null };
}
