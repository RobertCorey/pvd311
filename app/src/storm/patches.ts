/**
 * The crew's patches: what someone collects as they go. Worked out from what the walk already knows, so nothing about them is
 * stored anywhere but which were already shown. They carry no points and nothing compares people. A kind of problem earns its
 * patch only once the city has the report, so calling something a problem gains nothing. Places and days count, never distance
 * or other neighborhoods.
 */
import { STORM_KINDS } from '@shared/storm';

/** What the patches are worked out from. */
export interface Tally {
  /** Places checked over the whole event. */
  places: number;
  /** Days out, and how many are left, today included. */
  days: number; daysLeft: number;
  /** Is the neighborhood's stamp finished? */
  stamp: boolean;
  /** Kinds of problems found, and those the city has. `reports`: problems of any kind the city has. */
  found: ReadonlySet<string>; city: ReadonlySet<string>; reports: number;
  /** Everything the whole crew checked and reported, once it is known. */
  crew: number;
}
export interface Patch { id: string; /** How many it takes, and of what. Without these it is one thing, done or not. */ n?: number; of?: 'places' | 'days' | 'crew'; /** A kind of problem (shared/storm.ts). */ kind?: string }

export const PATCHES: readonly Patch[] = [
  { id: 'boots', n: 1, of: 'places' }, { id: 'overtime', n: 3, of: 'places' }, { id: 'double', n: 10, of: 'places' }, { id: 'sit', n: 20, of: 'places' },
  ...STORM_KINDS.map((k) => ({ id: k, kind: k })),
  { id: 'record' },
  { id: 'back', n: 2, of: 'days' }, { id: 'regular', n: 4, of: 'days' }, { id: 'perfect', n: 6, of: 'days' },
  { id: 'captain' },
  { id: 'crew25', n: 25, of: 'crew' }, { id: 'crew100', n: 100, of: 'crew' }, { id: 'crew250', n: 250, of: 'crew' },
];

/** How far along: `n` is never more than what it takes. */
export const soFar = (p: Patch, t: Tally): number => Math.min(p.n ?? 1, p.of ? t[p.of] : (p.kind ? t.city.has(p.kind) : p.id === 'record' ? t.reports > 0 : t.stamp) ? 1 : 0);
/** The crew's patches go to everyone on the crew: one place is enough. */
export const earned = (p: Patch, t: Tally): boolean => soFar(p, t) >= (p.n ?? 1) && (p.of !== 'crew' || t.places > 0);
/** Can it still be earned? Only the days run out. */
export const open = (p: Patch, t: Tally): boolean => p.of !== 'days' || t.days + t.daysLeft >= p.n!;
/** The next one that another place brings closer. */
export const nextPatch = (t: Tally): Patch | null => PATCHES.find((p) => p.of === 'places' && !earned(p, t)) ?? null;
/** The next one the whole crew is working on. */
export const nextCrew = (t: Tally): Patch | null => PATCHES.find((p) => p.of === 'crew' && t.crew < p.n!) ?? null;
