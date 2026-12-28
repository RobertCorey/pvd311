/**
 * The After-Storm Walk (Dec 29, 2026 – Jan 3, 2027): the dates and the six kinds of problem it is about. Shared by
 * the app (/storm, the home banner, the tracking page's line) and the Worker (GET /api/storm, the walk's report limits).
 * Everything switches itself on and off by these dates. Every report that reaches the city counts, however many one
 * person sends (Rob, 2026-12-28: don't hold back someone who walks 5 miles and reports 20 problems); rejected ones and
 * duplicates never do.
 */
/** When the flood watch ends, so nobody is sent out into the storm. */
export const STORM_START = '2026-12-29T07:00:00-05:00';
/** Exclusive: midnight ending Sunday. */
export const STORM_END = '2027-01-04T00:00:00-05:00';

/** shared/categories.ts keys, in the page's order. Downed wires are left out on purpose: people must stay away from them. */
export const STORM_KINDS = ['storm_drain', 'tree', 'street_flooding', 'pothole', 'traffic_sign', 'street_light'] as const;
export type StormKind = (typeof STORM_KINDS)[number];
export const isStormKind = (k: string): k is StormKind => (STORM_KINDS as readonly string[]).includes(k);

export type StormPhase = 'before' | 'on' | 'after';
export function stormPhase(now: number): StormPhase {
  return now < Date.parse(STORM_START) ? 'before' : now < Date.parse(STORM_END) ? 'on' : 'after';
}
/** A walker's marks: this many reports sent to the city. */
export const STORM_MARKS = [1, 5, 10, 20] as const;

/** Was a report made during the walk? */
export const inStorm = (iso: string | null): boolean => iso != null && stormPhase(Date.parse(iso)) === 'on';

/** GET /api/storm. Counts only reports that were sent to the city. */
export interface StormTally { sent: number; people: number; kinds: Record<StormKind, number> }
