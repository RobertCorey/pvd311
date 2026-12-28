/** Everything the storm game asks of the world outside its page, in one place, so a preview can answer instead. */
import { apiFetch, getNearby, parseError, withTimeout } from '../api/client';
import { myReports } from '../api/me';
import type { NearbyItem, ReportSubmission } from '../api/types';
import { authHeaders } from '../lib/auth';
import { draftStore, sentDrafts } from '../lib/draft';
import { reverseGeocode } from '../lib/geo';
import { outbox } from '../lib/outbox';
import { STORM_START } from '@shared/storm';
import type { StormCheck, StormReport, StormVerdict } from '@shared/stormPoints';
import type { Print } from './roll';

export interface CheckResult { verdict: StormVerdict; /** What the photo check saw wrong: a report category, `wire` or `other`. */ kind: string | null; points: number; reason: 'same_photo' | 'same_place' | 'photo_used' | null; check: StormCheck }
export type StormReportItem = StormReport & { id: string; category: string; clientId?: string | null };

async function check(p: Print, photo: Blob): Promise<CheckResult> {
  const fd = new FormData();
  fd.set('photo', photo, 'photo.jpg'); fd.set('lat', String(p.lat)); fd.set('lng', String(p.lng)); fd.set('day', p.day);
  if (p.corner) fd.set('corner', p.corner);
  if (p.dhash) fd.set('dhash', p.dhash);
  const t = withTimeout(45_000);
  try {
    const r = await apiFetch('/api/storm/check', { method: 'POST', body: fd, signal: t.signal, headers: await authHeaders() });
    if (!r.ok) throw await parseError(r);
    return (await r.json()) as CheckResult;
  } finally { t.done(); }
}
async function checks(): Promise<StormCheck[]> {
  const t = withTimeout(15_000);
  try {
    const r = await apiFetch('/api/storm/me', { signal: t.signal, headers: await authHeaders() });
    if (!r.ok) throw await parseError(r);
    return ((await r.json()) as { checks: StormCheck[] }).checks;
  } finally { t.done(); }
}
/** The crew's citywide numbers (GET /api/storm/crew): real people only, and never where they were. */
export interface CrewCount { today: number; yesterday: number; people: number; clears: number; sent: number }
async function crew(): Promise<CrewCount> {
  const t = withTimeout(15_000);
  try {
    const r = await apiFetch('/api/storm/crew', { signal: t.signal });
    if (!r.ok) throw await parseError(r);
    return (await r.json()) as CrewCount;
  } finally { t.done(); }
}
/** One email when the event opens (POST /api/storm/notify). */
async function notify(email: string, lang: string): Promise<void> {
  const t = withTimeout(15_000);
  try {
    const r = await apiFetch('/api/storm/notify', { method: 'POST', body: JSON.stringify({ email, lang }), signal: t.signal, headers: { 'content-type': 'application/json' } });
    if (!r.ok) throw await parseError(r);
  } finally { t.done(); }
}
/** Something already on the city's public list. */
export interface Before { id: string; lat: number; lng: number; category: string; at: string; open: boolean }
/** Problems of the street itself. Kinds that point at a household or a car stay out. */
const STREET = new Set(['pothole', 'street_light', 'graffiti', 'sidewalk_repair', 'tree', 'street_flooding', 'traffic_signal', 'storm_drain', 'storm_drain_damaged', 'traffic_sign', 'sinkhole', 'street_repair', 'sidewalk_tree', 'crosswalk_striping', 'manhole_damaged']);
/** The month before the event. Nothing reported since it began: with a few people out, today's reports on one map would
 *  draw somebody's walk. One request a visit. */
async function before(): Promise<Before[]> {
  const { getStreetMap } = await import('../api/street');
  return (await getStreetMap(30)).cases.filter((c) => c.lat != null && c.lng != null && c.createdAt && Date.parse(c.createdAt) < Date.parse(STORM_START) && STREET.has(c.category))
    .map((c) => ({ id: c.id, lat: c.lat!, lng: c.lng!, category: c.category, at: c.createdAt!, open: c.open }));
}
/** A place this phone is sure of to about a corner, and when (this device's clock). */
export interface Fix { lat: number; lng: number; t: number }
const SURE = 50; // metres
const toFix = (p: GeolocationPosition): Fix => ({ lat: p.coords.latitude, lng: p.coords.longitude, t: Date.now() });
/** Where they stand now, for a photo just taken; nothing when the phone isn't sure. */
const locate = () => new Promise<Fix>((ok, no) => {
  navigator.geolocation.getCurrentPosition((p) => { if (p.coords.accuracy > SURE) no(new Error('vague')); else ok(toFix(p)); }, no, { enableHighAccuracy: true, timeout: 6000, maximumAge: 5000 });
});
/** Where they are, as they move, until the returned function is called. `no` says whether location is refused, or only not found. */
const watch = (on: (at: Fix) => void, no: (denied: boolean) => void): (() => void) => {
  if (!navigator.geolocation) { no(true); return () => {}; }
  // The clock starts at the first answer of any kind: while the browser still asks for permission, nothing is wrong.
  let vague = 0;
  const id = navigator.geolocation.watchPosition((p) => {
    if (p.coords.accuracy <= SURE) { clearTimeout(vague); vague = -1; on(toFix(p)); } else if (!vague) vague = window.setTimeout(() => no(false), 15_000);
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
/** Send a problem as it stands on the card they just approved: into this phone's outbox, which sends it once they are
 *  signed in and online. The print's id is the report's idempotency key. */
async function send(p: Print, photo: Blob, address: string): Promise<void> {
  await outbox.add({ category: p.what!, description: '', address, lat: p.lat, lng: p.lng, extra: null, photo: new File([photo], 'photo.jpg', { type: 'image/jpeg' }) }, p.id);
  sentDrafts.add(p.id);
}
/** Hand a problem photo to the normal report form, filled in; true when the form should open now. The print's id is the
 *  report's idempotency key: the same problem opened twice is filed once. The address is in English, for the city. */
async function toForm(p: Print, photo: Blob | null, kept?: ReportSubmission | null): Promise<boolean> {
  // Refused before: exactly what they had written then, not the storm map's first version.
  if (kept) return draftStore.save({ category: kept.category, address: kept.address, lat: kept.lat ?? null, lng: kept.lng ?? null, extra: kept.extra ?? {}, description: kept.description, descriptionOriginal: kept.descriptionOriginal ?? null, photo, clientId: p.id, reason: 'autosave' });
  return draftStore.save({ category: p.what ?? 'storm_drain', address: await address(p), lat: p.lat, lng: p.lng, extra: {}, description: '', descriptionOriginal: null, photo, clientId: p.id, reason: 'autosave' });
}

export const env = {
  now: () => Date.now(),
  base: '/storm/',
  check, checks, crew, notify, before, locate, watch, toForm, address, nearby, send,
  reports: async (): Promise<StormReportItem[]> => (await myReports()).items,
  /** Set only by the preview (app/preview): nobody has to sign in, and a sample photo stands in for the camera. */
  preview: null as null | { label: string; photo: () => Promise<File> },
};
