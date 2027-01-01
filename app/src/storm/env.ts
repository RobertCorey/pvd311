/** Everything the storm game asks of the world outside its page, in one place, so a preview can answer instead. */
import { apiFetch, getNearby, parseError, withTimeout } from '../api/client';
import { myReports } from '../api/me';
import type { NearbyItem, ReportSubmission } from '../api/types';
import { authHeaders } from '../lib/auth';
import { draftStore, sentDrafts } from '../lib/draft';
import { reverseGeocode } from '../lib/geo';
import { outbox } from '../lib/outbox';
import { STORM_START } from '@shared/storm';
import type { StormCheck, StormDrain, StormPatrol, StormReport } from '@shared/stormPoints';
import type { Patrol, Print } from './roll';
import { troubles, type Trouble } from './trouble';

export type StormReportItem = StormReport & { id: string; category: string; address?: string; clientId?: string | null };

/** Tell the server about check-ins, as many as are waiting; the answer is the account's whole list. */
async function checkIn(ps: readonly Print[]): Promise<StormCheck[]> {
  const t = withTimeout(20_000);
  try {
    const places = ps.slice(0, 200).map(({ corner, lat, lng, day }) => ({ corner, lat, lng, day }));
    const r = await apiFetch('/api/storm/checkin', { method: 'POST', body: JSON.stringify({ places }), signal: t.signal, headers: { 'content-type': 'application/json', ...(await authHeaders()) } });
    if (!r.ok) throw await parseError(r);
    return ((await r.json()) as { checks: StormCheck[] }).checks;
  } finally { t.done(); }
}
/** Tell the server about finished patrols: how long and which day, never where. */
async function clear(ps: readonly Patrol[]): Promise<StormPatrol[]> {
  const t = withTimeout(20_000);
  try {
    const patrols = ps.slice(0, 50).map(({ id, minutes, day }) => ({ id, minutes, day }));
    const r = await apiFetch('/api/storm/patrol', { method: 'POST', body: JSON.stringify({ patrols }), signal: t.signal, headers: { 'content-type': 'application/json', ...(await authHeaders()) } });
    if (!r.ok) throw await parseError(r);
    return ((await r.json()) as { patrols: StormPatrol[] }).patrols;
  } finally { t.done(); }
}
/** A blocked drain they cleared: both photos, for the check only. Never the place. The answer carries the bonus drawn. */
async function dry(p: Print, before: Blob, after: Blob): Promise<StormDrain[]> {
  const t = withTimeout(45_000);
  try {
    const body = new FormData();
    body.set('id', p.id); body.set('day', p.day); body.set('before', before, 'before.jpg'); body.set('after', after, 'after.jpg');
    const r = await apiFetch('/api/storm/drain', { method: 'POST', body, signal: t.signal, headers: await authHeaders() });
    if (!r.ok) throw await parseError(r);
    return ((await r.json()) as { drains: StormDrain[] }).drains;
  } finally { t.done(); }
}
/** Everything this account did. */
async function mine(): Promise<{ checks: StormCheck[]; patrols: StormPatrol[]; drains: StormDrain[] }> {
  const t = withTimeout(15_000);
  try {
    const r = await apiFetch('/api/storm/me', { signal: t.signal, headers: await authHeaders() });
    if (!r.ok) throw await parseError(r);
    const { checks, patrols, drains } = (await r.json()) as { checks: StormCheck[]; patrols?: StormPatrol[]; drains?: StormDrain[] };
    return { checks, patrols: patrols ?? [], drains: drains ?? [] };
  } finally { t.done(); }
}
/** The crew's citywide numbers (GET /api/storm/crew): real people only, and never where they were. */
export interface CrewCount { today: number; yesterday: number; people: number; clears: number; sent: number }
export async function getCrew(): Promise<CrewCount> {
  const t = withTimeout(15_000);
  try {
    const r = await apiFetch('/api/storm/crew', { signal: t.signal });
    if (!r.ok) throw await parseError(r);
    return (await r.json()) as CrewCount;
  } finally { t.done(); }
}
/** One email when the event opens (POST /api/storm/notify). `keep`: this page no longer says the address gets deleted. */
async function notify(email: string, lang: string): Promise<void> {
  const t = withTimeout(15_000);
  try {
    const r = await apiFetch('/api/storm/notify', { method: 'POST', body: JSON.stringify({ email, lang, keep: true }), signal: t.signal, headers: { 'content-type': 'application/json' } });
    if (!r.ok) throw await parseError(r);
  } finally { t.done(); }
}
/** Problems of the street itself. Kinds that point at a household or a car stay out. */
export const STREET = new Set(['pothole', 'street_light', 'graffiti', 'sidewalk_repair', 'tree', 'street_flooding', 'traffic_signal', 'storm_drain', 'storm_drain_damaged', 'traffic_sign', 'sinkhole', 'street_repair', 'sidewalk_tree', 'crosswalk_striping', 'manhole_damaged']);
/** The month before the event. Nothing reported since it began: with a few people out, today's reports on one map would
 *  draw somebody's walk. One request a visit. */
async function before(): Promise<Trouble[]> {
  const { getStreetMap } = await import('../api/street');
  return troubles((await getStreetMap(30)).cases.filter((c) => c.lat != null && c.lng != null && c.createdAt && Date.parse(c.createdAt) < Date.parse(STORM_START) && STREET.has(c.category))
    .map((c) => ({ id: c.id, lat: c.lat!, lng: c.lng!, category: c.category, at: c.createdAt!, status: c.status, open: c.open, street: c.street, note: c.resolution })));
}
/** A place this phone is sure of to about a corner, and when (this device's clock). */
export interface Fix { lat: number; lng: number; t: number; /** Metres it may be off. */ acc?: number }
const SURE = 50; // metres
const toFix = (p: GeolocationPosition): Fix => ({ lat: p.coords.latitude, lng: p.coords.longitude, t: Date.now(), acc: p.coords.accuracy });
/** Where they stand now, for a photo just taken; nothing when the phone isn't sure. */
const locate = () => new Promise<Fix>((ok, no) => {
  navigator.geolocation.getCurrentPosition((p) => { if (p.coords.accuracy > SURE) no(new Error('vague')); else ok(toFix(p)); }, no, { enableHighAccuracy: true, timeout: 6000, maximumAge: 5000 });
});
/** Where they are, as they move, until the returned function is called. `no` says whether location is refused, or only not
 *  found; `gone`: it was sure once and hasn't been for a while, so the last place no longer holds. */
const watch = (on: (at: Fix) => void, no: (denied: boolean, gone?: boolean) => void): (() => void) => {
  if (!navigator.geolocation) { no(true); return () => {}; }
  // The clock starts at the first answer of any kind: while the browser still asks for permission, nothing is wrong.
  let vague = 0, sure = false;
  const id = navigator.geolocation.watchPosition((p) => {
    if (p.coords.accuracy <= SURE) { clearTimeout(vague); vague = 0; sure = true; on(toFix(p)); } else if (!vague) vague = window.setTimeout(() => no(false, sure), sure ? 45_000 : 15_000);
  }, (e) => no(e.code === e.PERMISSION_DENIED), { enableHighAccuracy: true, timeout: 20_000, maximumAge: 5000 });
  return () => { clearTimeout(vague); navigator.geolocation.clearWatch(id); };
};
/** The address the city gets for a problem: the corner, or the nearest house number. In English, for the city. */
async function address(p: Print): Promise<string> {
  const t = withTimeout(4000);
  const found = p.near ? await reverseGeocode(p.lat, p.lng, t.signal).catch(() => null) : null;
  t.done();
  return found ?? (p.near && p.place ? `Near ${p.place}` : p.place);
}
/** What the city's list and ours already have of this kind, close by. */
const nearby = async (p: Print): Promise<NearbyItem[]> => (await getNearby(p.lat, p.lng, p.what, 40)).items;
/** What they tapped, in English for the city: its own type name can say less ("Tree problem"), and it sends back a report
 *  that has no description. */
const SAYS: Record<string, string> = {
  tree: 'Branch or tree down.', traffic_sign: 'Broken street sign.', storm_drain: 'Blocked storm drain.', sinkhole: 'Sunken pavement.',
  pothole: 'Pothole.', storm_drain_damaged: 'Broken storm drain grate.', storm_property: 'Building damaged in the storm.',
};
/** Send a problem as it stands on the card they just approved: into this phone's outbox, which sends it once they are
 *  signed in and online. The print's id is the report's idempotency key. */
async function send(p: Print, photo: Blob, address: string, words = ''): Promise<void> {
  await outbox.add({ category: p.what!, description: words || (SAYS[p.what!] ?? ''), address, lat: p.lat, lng: p.lng, extra: null, photo: new File([photo], 'photo.jpg', { type: 'image/jpeg' }) }, p.id);
  sentDrafts.add(p.id);
}
/** Hand a problem photo to the normal report form, filled in; true when the form should open now. The print's id is the
 *  report's idempotency key: the same problem opened twice is filed once. The address is in English, for the city. */
async function toForm(p: Print, photo: Blob | null, kept?: ReportSubmission | null): Promise<boolean> {
  // Refused before: exactly what they had written then, not the storm map's first version.
  if (kept) return draftStore.save({ category: kept.category, address: kept.address, lat: kept.lat ?? null, lng: kept.lng ?? null, extra: kept.extra ?? {}, description: kept.description, descriptionOriginal: kept.descriptionOriginal ?? null, photo, clientId: p.id, reason: 'autosave' });
  return draftStore.save({ category: p.what ?? 'storm_drain', address: await address(p), lat: p.lat, lng: p.lng, extra: {}, description: SAYS[p.what ?? 'storm_drain'] ?? '', descriptionOriginal: null, photo, clientId: p.id, reason: 'autosave' });
}

export const env = {
  now: () => Date.now(),
  base: '/storm/',
  checkIn, clear, dry, mine, crew: getCrew, notify, before, locate, watch, toForm, address, nearby, send,
  reports: async (): Promise<StormReportItem[]> => (await myReports()).items,
  /** Set only by the preview (app/preview): nobody has to sign in, and a sample photo stands in for the camera. */
  preview: null as null | { label: string; photo: () => Promise<File> },
};
