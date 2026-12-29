/**
 * The After-Storm Walk (Dec 29, 2026 – Jan 3, 2027): its dates and what its page tells people to look for. Shared by the
 * app (/storm, the home banner, the line after sending) and the Worker (the walk's report limits, quota.ts). Everything
 * switches itself on and off by these dates. Any kind of problem counts, however many one person sends (Rob,
 * 2026-12-28: don't hold back someone who walks 5 miles and reports 20 problems); a report that isn't sent never does.
 */
/** The page opened at 9 AM. Copies already open on phones still had 7 AM and let people in, so what they did from 7 counts. */
export const STORM_START = '2026-12-29T07:00:00-05:00';
/** Exclusive: midnight ending Sunday. */
export const STORM_END = '2027-01-04T00:00:00-05:00';

/** Photos from the walk can still be added for a day after it: people sort them at home. */
export const STORM_PHOTOS_END = '2027-01-05T00:00:00-05:00';

/** Storm damage worth reporting, as shared/categories.ts keys. The event is about all of it, no one kind more than another
 * (Rob, 2026-12-28). Downed wires are left out on purpose: people must stay away. */
export const STORM_KINDS = ['tree', 'traffic_sign', 'storm_drain', 'sinkhole', 'pothole', 'storm_drain_damaged', 'storm_property'] as const;

export type StormPhase = 'before' | 'on' | 'after';
export function stormPhase(now: number): StormPhase {
  return now < Date.parse(STORM_START) ? 'before' : now < Date.parse(STORM_END) ? 'on' : 'after';
}
/** Can photos be added now? */
export const stormPhotosOpen = (now: number): boolean => stormPhase(now) !== 'before' && now < Date.parse(STORM_PHOTOS_END);
/** Was a report made during the walk? */
export const inStorm = (iso: string | null): boolean => iso != null && stormPhase(Date.parse(iso)) === 'on';
