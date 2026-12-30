/** Problem spots on the storm map: places the city already heard about before the event. `!` is still on the city's list,
 *  `?` is one the city closed. Tapping either says what is known (TroubleCard). */
import { metres } from './roll';

/** One case on the city's public list. */
export interface CityCase { id: string; lat: number; lng: number; category: string; at: string; status: string; open: boolean; street: string; note: string | null }
/** One kind of problem at a spot, however many times it was reported. */
export interface Problem { id: string; category: string; /** Reports of it. */ n: number; /** The first of them. */ since: string; open: boolean; /** What the city wrote when it closed it. */ note: string | null }
export interface Trouble { id: string; lat: number; lng: number; street: string; open: boolean; problems: Problem[] }

/** Reports this close together are one place: neighbors give the same corner a few steps apart. */
const SAME = 20; // metres
/** The city's street field sometimes holds a whole sentence somebody typed. */
const street = (cases: readonly CityCase[]) => cases.find((c) => c.street && c.street.length <= 45)?.street ?? '';

/** The city's form letter opens with a sentence that says nothing; what was done comes after it. */
const gist = (note: string | null) => note?.replace(/^Your (request|concern) was forwarded to the Department of Public Works for review\.\s+(?=\S)/, '… ') ?? null;

/** Every spot once, with what was reported there: what is still open first, then the newest. */
export function troubles(cases: readonly CityCase[]): Trouble[] {
  const places: CityCase[][] = [];
  for (const c of cases) { const p = places.find((x) => metres(x[0], c) < SAME); if (p) p.push(c); else places.push([c]); }
  return places.flatMap((here) => {
    const kinds = new Map<string, CityCase[]>();
    for (const c of here) kinds.set(c.category, [...(kinds.get(c.category) ?? []), c]);
    const problems = [...kinds].flatMap(([category, all]) => {
      // "Merged" is a copy of another case: it counts as a report, but says nothing about the problem itself.
      const real = all.filter((c) => c.status !== 'Merged').sort((a, b) => Number(b.open) - Number(a.open) || b.at.localeCompare(a.at));
      return real.length ? [{ id: real[0].id, category, n: all.length, since: all.map((c) => c.at).sort()[0], open: real[0].open, note: real[0].open ? null : gist(real[0].note), at: real[0].at }] : [];
    }).sort((a, b) => Number(b.open) - Number(a.open) || b.at.localeCompare(a.at)).map(({ at: _, ...p }) => p);
    return problems.length ? [{ id: problems[0].id, lat: here[0].lat, lng: here[0].lng, street: street(here), open: problems[0].open, problems }] : [];
  });
}
