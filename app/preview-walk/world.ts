/** The preview's pretend world: a walker, a month of walks, a few known problems. Every problem and date here is made up. */
import { planOffers, type Graph, type Spot as Corner } from '../src/storm/route';
import { DAY, metres, type At, type Paint } from './paint';
import HISTORY from './history.json';

/** Pretend today: after the storm event. */
export const TODAY = Date.parse('2027-01-12T10:42:00-05:00');
/** Dexter Training Ground, a public park. Nobody's door. */
export const START: At = [41.81461, -71.43047];
export const history = (first: boolean): Paint => new Map(first ? [] : (HISTORY as [number, number][]).map(([e, ago]) => [e, TODAY - ago * DAY]));
export const NEWS = 'The city filled the pothole at Dexter and Division. You sent it on December 19.';
export const NEWS_AT: At = [41.81461, -71.43047];
export const SPOTS: { id: string; what: string; at: At; place: string; since: string; open: boolean }[] = [
  { id: 's1', what: 'street_light', at: [41.81612, -71.4352], place: 'Westminster & Sycamore', since: 'January 4', open: true },
  { id: 's2', what: 'pothole', at: [41.81263, -71.4296], place: 'Cranston & Dexter', since: 'December 28', open: false },
  { id: 's3', what: 'traffic_sign', at: [41.81772, -71.42681], place: 'Knight & Washington', since: 'January 7', open: true },
  { id: 's4', what: 'sidewalk_repair', at: [41.81279, -71.42378], place: 'Bridgham & Dodge', since: 'November 30', open: true },
  { id: 's5', what: 'graffiti', at: [41.81102, -71.43205], place: 'Cranston & Hollis', since: 'January 2', open: false },
  { id: 's6', what: 'pothole', at: [41.8118, -71.43569], place: 'Messer & Chapin', since: 'January 9', open: true },
  { id: 's7', what: 'street_light', at: [41.82029, -71.42737], place: 'Broadway & Sutton', since: 'December 22', open: true },
  { id: 's8', what: 'pothole', at: [41.81325, -71.43804], place: 'Hudson & Ellery', since: 'January 5', open: false },
  { id: 's9', what: 'storm_drain', at: [41.81586, -71.42416], place: 'Cranston & Burgess', since: 'January 6', open: true },
];
/** Where a freestyle walker happens to go. */
export function wander(g: Graph, corners: Corner[], n: number): At[] {
  const o = planOffers(g, corners, { lat: START[0], lng: START[1] }, { minutes: 40, seed: 40 + n });
  return (o.winding ?? o.new ?? o.scenic)!.path;
}
/** The places on a line from one distance along it to another. */
export function between(p: readonly At[], from: number, to: number): At[] {
  const out: At[] = []; let run = 0;
  const on = (a: At, b: At, t: number): At => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let i = 1; i < p.length; i++) {
    const l = metres(p[i - 1], p[i]);
    if (run > from && run < to) out.push(p[i - 1]);
    if (to >= run && to <= run + l) { out.push(on(p[i - 1], p[i], l ? (to - run) / l : 0)); return out; }
    run += l;
  }
  return [...out, p[p.length - 1]];
}
