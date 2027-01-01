/**
 * The crew's patches: what someone collects as they go. Worked out from what the walk already knows, so nothing about them is
 * stored anywhere but which were already shown. They carry no points and nothing compares people. A kind of problem earns its
 * patch only once the city has the report, so calling something a problem gains nothing. Time on patrol and days count, never
 * other neighborhoods.
 */
import { STORM_KINDS } from '@shared/storm';

/** What the patches are worked out from. */
export interface Tally {
  /** Out at all: a patrol, a problem or an old check-in. */
  out: boolean;
  /** Minutes on patrol over the whole event. */
  minutes: number;
  /** Already shown to them: a patch is never taken back. */
  had?: ReadonlySet<string>;
  /** Days out, and how many are left, today included. */
  days: number; daysLeft: number;
  /** Is the neighborhood's stamp finished? */
  stamp: boolean;
  /** Kinds of problems found, and those the city has. `reports`: problems of any kind the city has. */
  found: ReadonlySet<string>; city: ReadonlySet<string>; reports: number;
  /** Everything the whole crew checked and reported, once it is known. */
  crew: number;
  /** Walk only (src/walk): miles on foot, drains cleared by hand, out on a storm day. */
  miles?: number; fixed?: number; storm?: boolean;
}
export interface Patch { id: string; /** How many it takes, and of what. Without these it is one thing, done or not. */ n?: number; of?: 'minutes' | 'days' | 'crew' | 'miles' | 'fixed'; /** A kind of problem (shared/storm.ts). */ kind?: string }

export const PATCHES: readonly Patch[] = [
  { id: 'boots' }, { id: 'overtime', n: 60, of: 'minutes' }, { id: 'double', n: 120, of: 'minutes' }, { id: 'sit', n: 240, of: 'minutes' },
  ...STORM_KINDS.map((k) => ({ id: k, kind: k })),
  { id: 'record' },
  { id: 'back', n: 2, of: 'days' }, { id: 'regular', n: 4, of: 'days' }, { id: 'perfect', n: 6, of: 'days' },
  { id: 'captain' },
  { id: 'crew25', n: 25, of: 'crew' }, { id: 'crew100', n: 100, of: 'crew' }, { id: 'crew250', n: 250, of: 'crew' },
];

/** The ones to collect on Walk, all year. The ones it shares with the storm are the same patch. */
export const WALK_PATCHES: readonly Patch[] = [
  { id: 'boots' }, { id: 'mile', n: 1, of: 'miles' },
  ...['pothole', 'trash_public', 'storm_drain', 'street_light', 'traffic_sign', 'sidewalk_repair', 'graffiti'].map((k) => ({ id: k, kind: k })),
  { id: 'record' }, { id: 'drains', n: 3, of: 'fixed' },
  { id: 'overtime', n: 60, of: 'minutes' }, { id: 'double', n: 120, of: 'minutes' }, { id: 'sit', n: 240, of: 'minutes' },
  { id: 'back', n: 2, of: 'days' }, { id: 'regular', n: 4, of: 'days' }, { id: 'fixture', n: 25, of: 'days' },
  { id: 'ten', n: 10, of: 'miles' }, { id: 'marathon', n: 26, of: 'miles' },
  { id: 'soaked' },
];

/** How far along: `n` is never more than what it takes. */
export const soFar = (p: Patch, t: Tally): number => Math.min(p.n ?? 1, p.of ? Math.floor(t[p.of] ?? 0) : (p.kind ? t.city.has(p.kind) : p.id === 'record' ? t.reports > 0 : p.id === 'boots' ? t.out : p.id === 'soaked' ? t.storm : t.stamp) ? 1 : 0);
/** The crew's patches go to everyone on the crew: one time out is enough. */
export const earned = (p: Patch, t: Tally): boolean => !!t.had?.has(p.id) || (soFar(p, t) >= (p.n ?? 1) && (p.of !== 'crew' || t.out));
/** Can it still be earned? Only the days run out. */
export const open = (p: Patch, t: Tally): boolean => p.of !== 'days' || t.days + t.daysLeft >= p.n!;
/** The next one that another patrol brings closer. */
export const nextPatch = (t: Tally): Patch | null => PATCHES.find((p) => (p.id === 'boots' || p.of === 'minutes') && !earned(p, t)) ?? null;
