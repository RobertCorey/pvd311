/** Everything the storm game asks of the world outside its page, in one place, so a preview can answer instead. */
import { apiFetch, parseError, withTimeout } from '../api/client';
import { myReports } from '../api/me';
import type { ReportSubmission } from '../api/types';
import { authHeaders } from '../lib/auth';
import { draftStore } from '../lib/draft';
import { forwardGeocode, reverseGeocode } from '../lib/geo';
import type { StormCheck, StormReport, StormVerdict } from '@shared/stormPoints';
import type { Print } from './roll';

export interface CheckResult { verdict: StormVerdict; points: number; reason: 'same_photo' | 'same_place' | 'photo_used' | null; check: StormCheck }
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
/** `fresh` is for a photo just taken: where they stand now, or nothing if the phone isn't sure to about a corner. */
const locate = (fresh = false) => new Promise<{ lat: number; lng: number }>((ok, no) => {
  if (!navigator.geolocation) { no(new Error('unsupported')); return; }
  if (fresh) setTimeout(() => no(new Error('slow')), 15_000); // the browser's own limit doesn't run while it asks for permission
  navigator.geolocation.getCurrentPosition((p) => { if (fresh && p.coords.accuracy > 50) no(new Error('vague')); else ok({ lat: p.coords.latitude, lng: p.coords.longitude }); }, no, { enableHighAccuracy: true, timeout: fresh ? 8000 : 12_000, maximumAge: fresh ? 5000 : 60_000 });
});
/** Where they are, as they move, until the returned function is called. */
const watch = (on: (at: { lat: number; lng: number }) => void, no: () => void): (() => void) => {
  if (!navigator.geolocation) { no(); return () => {}; }
  const id = navigator.geolocation.watchPosition((p) => on({ lat: p.coords.latitude, lng: p.coords.longitude }), no, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 10_000 });
  return () => navigator.geolocation.clearWatch(id);
};
/** Hand a problem photo to the normal report form, filled in; true when the form should open now. The print's id is the
 *  report's idempotency key: the same problem opened twice is filed once. The address is in English, for the city. */
async function toForm(p: Print, photo: Blob | null, kept?: ReportSubmission | null): Promise<boolean> {
  // Refused before: exactly what they had written then, not the storm map's first version.
  if (kept) return draftStore.save({ category: kept.category, address: kept.address, lat: kept.lat ?? null, lng: kept.lng ?? null, extra: kept.extra ?? {}, description: kept.description, descriptionOriginal: kept.descriptionOriginal ?? null, photo, clientId: p.id, reason: 'autosave' });
  const t = withTimeout(4000);
  const found = p.near ? await reverseGeocode(p.lat, p.lng, t.signal).catch(() => null) : null;
  t.done();
  return draftStore.save({ category: p.what ?? 'storm_drain', address: found ?? (p.near && p.place ? `Near ${p.place}` : p.place), lat: p.lat, lng: p.lng, extra: {}, description: '', descriptionOriginal: null, photo, clientId: p.id, reason: 'autosave' });
}

export const env = {
  now: () => Date.now(),
  base: '/storm/',
  check, checks, locate, watch, toForm, geocode: forwardGeocode,
  reports: async (): Promise<StormReportItem[]> => (await myReports()).items,
  /** Set only by the preview (app/preview): nobody has to sign in, and sample photos stand in for a walk. */
  preview: null as null | { label: string; spot: string; photos: () => Promise<File[]> },
};
