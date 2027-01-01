/**
 * storm.ts — the After-Storm Walk (docs/api.md; dates in shared/storm.ts, points in shared/stormPoints.ts).
 *
 *   POST /api/storm/patrol    routes a walker picked, walked and marked clear → everything this account did
 *   POST /api/storm/drain     a blocked drain they cleared themselves: a photo before and one after → everything too
 *   POST /api/storm/checkin   corners tapped "Check in" at, before patrols replaced that (Dec 29) → this account's corners
 *   GET  /api/storm/me        all of it
 *   POST /api/walk/patrol · /drain, GET /api/walk/me   the same for the Walk tab, all year (shared/walkPoints.ts)
 *   GET  /api/storm/crew      how many people went out and what they found, citywide: public
 *
 * One document per walker holds both; what the storm routes answer is cut to the event's own days.
 *
 * None of it is a report, and nothing goes to the city. The two drain photos are looked at and not kept. One document per walker. Of a patrol we keep its minutes and the day;
 * the route stays on the phone, because it starts at somebody's door.
 *
 * Firestore, per request: 1 read, then 1 write for the list and 1 for the crew's count of each day in it. Nothing new
 * costs the read alone.
 */
import type { Env, StormWalkDoc, Store } from './contracts.js';
import type { AuthUser } from './auth.js';
import { allow } from './authmail.js';
import { drainCleared, photoReadable, type ModerationPhoto } from './moderation.js';
import { etDate, etMidnight } from './quota.js';
import { inCity } from '../../shared/neighborhoods.js';
import { STORM_KINDS, STORM_START, inStorm, stormPhotosOpen } from '../../shared/storm.js';
import { PATROL_MAX, drainBonus, type StormCheck, type StormPatrol } from '../../shared/stormPoints.js';

/** Check-ins kept per person and day, far more than anyone walks: only there so the document stays small. */
export const DAY_MAX = 150;
/** Minutes on patrol kept per person and day: ten hours. The rest is left out without an error. */
export const DAY_MINUTES = 600;
/** Drain photo checks per person in 24 hours, tries included: each one costs money. */
export const DAY_DRAINS = 40;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});
/** An account as the crew's count knows it. */
const hashed = async (s: string) => `h${[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16)}`;

// ── POST /api/storm/checkin ─────────────────────────────────

/** A day of the walk that has come. */
const isDay = (day: unknown, today: string): day is string => typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && day <= today && inStorm(`${day}T12:00:00-05:00`);

/** The Walk tab has no last day, only how long a phone may sit on a walk before handing it in. */
const LATE_DAYS = 30;
const isWalkDay = (day: unknown, today: string): day is string => typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && day <= today && Date.parse(today) - Date.parse(day) <= LATE_DAYS * 86_400_000;
/** What an answer holds: all of it for the Walk tab, the event's days for the storm game. */
const view = (w: StormWalkDoc, walk: boolean): StormWalkDoc => (walk ? { checks: w.checks, patrols: w.patrols, drains: w.drains } : stormOnly(w));
export function stormOnly({ checks, patrols, drains }: StormWalkDoc): StormWalkDoc {
  const on = (x: { day: string }) => inStorm(`${x.day}T12:00:00-05:00`);
  return { checks, patrols: patrols.filter(on), drains: drains.filter(on) };
}

/** One corner as the phone sends it, or null: about 10 m exact, inside the city. */
function readPlace(x: unknown, today: string): Omit<StormCheck, 'at'> | null {
  const { corner, lat, lng, day } = (x ?? {}) as Record<string, unknown>;
  if (typeof corner !== 'string' || !/^[\w-]{1,24}$/.test(corner)) return null;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !inCity(lat, lng)) return null;
  if (!isDay(day, today)) return null;
  return { corner, lat: Math.round(lat * 1e4) / 1e4, lng: Math.round(lng * 1e4) / 1e4, day };
}

/** A list, because someone who signs in after an hour's walk has an hour of corners on their phone. A corner counts once a
 *  day, so sending the same list again changes nothing. */
export async function checkIn(request: Request, store: Store, auth: AuthUser): Promise<Response> {
  const now = Date.now();
  if (!stormPhotosOpen(now)) return json({ error: 'storm_closed' }, 403);
  const body = await request.json().catch(() => null) as { places?: unknown } | null;
  const today = etDate(now), sent = Array.isArray(body?.places) ? body.places : [];
  if (!sent.length || sent.length > 200) return json({ error: 'invalid_places', field: 'places' }, 400);
  const places = sent.map((x) => readPlace(x, today));
  if (places.some((p) => !p)) return json({ error: 'invalid_place', field: 'places' }, 400);

  for (let i = 0; i < 6; i++) {
    const walk = await store.getStormWalk(auth.uid), checks = [...walk.checks], news = new Map<string, number>();
    for (const p of places as Omit<StormCheck, 'at'>[]) {
      const that = checks.filter((c) => c.day === p.day);
      if (that.length >= DAY_MAX || that.some((c) => c.corner === p.corner)) continue;
      const last = checks.length ? Date.parse(checks[checks.length - 1].at) : 0;
      checks.push({ ...p, at: new Date(Math.max(now, last + 1)).toISOString() }); // `at` stays unique
      news.set(p.day, (news.get(p.day) ?? 0) + 1);
    }
    if (!news.size) return json({ checks });
    if (await store.saveStormWalk(auth.uid, { ...walk, checks }, walk.rev)) {
      const me = await hashed(auth.uid);
      for (const [day, n] of news) await wentOut(store, me, day, n);
      return json({ checks });
    } // else another phone or tab of theirs saved meanwhile: read again
  }
  return busy();
}
const busy = () => { const r = json({ error: 'busy', retryAfterSec: 5 }, 503); r.headers.set('retry-after', '5'); return r; };

// ── POST /api/storm/patrol ──────────────────────────────────

function readPatrol(x: unknown, today: string, ok: typeof isDay): Omit<StormPatrol, 'at'> | null {
  const { id, minutes, day } = (x ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[\w-]{8,40}$/.test(id) || !ok(day, today)) return null;
  if (typeof minutes !== 'number' || minutes < 5 || minutes > PATROL_MAX || minutes % 5) return null;
  return { id, minutes, day };
}

/** A list, like check-ins: patrols finished offline go together. Each counts once, by its id. */
export async function patrol(request: Request, store: Store, auth: AuthUser, always = false): Promise<Response> {
  const now = Date.now();
  if (!always && !stormPhotosOpen(now)) return json({ error: 'storm_closed' }, 403);
  const body = await request.json().catch(() => null) as { patrols?: unknown } | null;
  const today = etDate(now), sent = Array.isArray(body?.patrols) ? body.patrols : [];
  if (!sent.length || sent.length > 50) return json({ error: 'invalid_patrols', field: 'patrols' }, 400);
  const done = sent.map((x) => readPatrol(x, today, always ? isWalkDay : isDay));
  if (done.some((p) => !p)) return json({ error: 'invalid_patrol', field: 'patrols' }, 400);

  for (let i = 0; i < 6; i++) {
    const walk = await store.getStormWalk(auth.uid), patrols = [...walk.patrols], news = new Map<string, number>();
    for (const p of done as Omit<StormPatrol, 'at'>[]) {
      if (patrols.some((x) => x.id === p.id) || patrols.reduce((m, x) => m + (x.day === p.day ? x.minutes : 0), p.minutes) > DAY_MINUTES) continue;
      patrols.push({ ...p, at: new Date(now).toISOString() });
      news.set(p.day, (news.get(p.day) ?? 0) + 1);
    }
    const all = { checks: walk.checks, patrols, drains: walk.drains };
    if (!news.size) return json(view(all, always));
    if (await store.saveStormWalk(auth.uid, all, walk.rev)) {
      const me = await hashed(auth.uid);
      for (const [day, n] of news) if (!always || isDay(day, today)) await wentOut(store, me, day, n);
      return json(view(all, always));
    }
  }
  return busy();
}

// ── POST /api/storm/drain ───────────────────────────────────

/** Two photos of one drain, blocked and then clear. The AI check says whether they show that; when it can't answer, they
 *  get the points: they did the work. Same id again: same answer, no second check. */
export async function drain(request: Request, env: Env, store: Store, auth: AuthUser, always = false): Promise<Response> {
  const now = Date.now();
  if (!always && !stormPhotosOpen(now)) return json({ error: 'storm_closed' }, 403);
  const form = await request.formData().catch(() => null), id = form?.get('id'), day = form?.get('day');
  if (!form || typeof id !== 'string' || !/^[\w-]{8,40}$/.test(id) || !(always ? isWalkDay : isDay)(day, etDate(now))) return json({ error: 'invalid_drain' }, 400);
  const photos: ModerationPhoto[] = [];
  for (const k of ['before', 'after']) {
    const f = form.get(k);
    if (!(f instanceof File) || !f.size || f.size > 3_500_000) return json({ error: 'invalid_photo', field: k }, 400);
    const p = { bytes: new Uint8Array(await f.arrayBuffer()), contentType: f.type };
    if (!photoReadable(p)) return json({ error: 'invalid_photo', field: k }, 400);
    photos.push(p);
  }
  const all = (w: StormWalkDoc) => ({ checks: w.checks, patrols: w.patrols, drains: w.drains });
  let walk = await store.getStormWalk(auth.uid);
  if (walk.drains.some((d) => d.id === id)) return json(view(walk, always));
  if (!(await allow(store, `drain_${await hashed(auth.uid)}`, { n: DAY_DRAINS, windowMs: 24 * 60 * 60_000 }))) return json({ error: 'rate_limited' }, 429);
  const ok = await drainCleared(env, photos[0], photos[1], store).catch((e) => { console.error('[storm] drain check failed', e); return true; });
  if (!ok) return json({ error: 'not_clear' }, 422);
  for (let i = 0; i < 6; i++) {
    if (i) walk = await store.getStormWalk(auth.uid);
    if (walk.drains.some((d) => d.id === id)) return json(view(walk, always));
    const next = { ...all(walk), drains: [...walk.drains, { id, day, at: new Date(now).toISOString(), x: drainBonus(Math.random()) }] };
    if (await store.saveStormWalk(auth.uid, next, walk.rev)) {
      if (!always || isDay(day, etDate(now))) await wentOut(store, await hashed(auth.uid), day, 0);
      return json(view(next, always));
    }
  }
  return busy();
}

/** A guest signed in (guest.ts): their patrols, drains and corners join the account's, a corner once a day. The crew's count keeps knowing them
 *  as the guest for the days before, so someone out again after claiming can count as two people. */
export async function mergeStormWalk(store: Store, from: string, to: string): Promise<void> {
  const { checks: theirs, patrols: walked, drains } = await store.getStormWalk(from);
  if (!theirs.length && !walked.length && !drains.length) return;
  for (let i = 0; i < 6; i++) {
    const walk = await store.getStormWalk(to), mine = new Set(walk.checks.map((c) => `${c.day} ${c.corner}`));
    const news = theirs.filter((c) => !mine.has(`${c.day} ${c.corner}`));
    const more = walked.filter((p) => !walk.patrols.some((x) => x.id === p.id));
    const dry = drains.filter((d) => !walk.drains.some((x) => x.id === d.id));
    if (!news.length && !more.length && !dry.length) return;
    const ats = new Set<string>();
    const checks = [...walk.checks, ...news].sort((a, b) => a.at.localeCompare(b.at)).map((c) => {
      let at = c.at;
      while (ats.has(at)) at = new Date(Date.parse(at) + 1).toISOString(); // `at` stays unique
      ats.add(at);
      return { ...c, at };
    });
    if (await store.saveStormWalk(to, { checks, patrols: [...walk.patrols, ...more].sort((a, b) => a.at.localeCompare(b.at)), drains: [...walk.drains, ...dry] }, walk.rev)) return;
  }
  throw new Error('storm walk busy');
}

// ── GET /api/storm/me ───────────────────────────────────────

/** Open after the event too, for the postcard. */
export async function myStorm(store: Store, auth: AuthUser, always = false): Promise<Response> {
  return json(view(await store.getStormWalk(auth.uid), always));
}

// ── GET /api/storm/crew ─────────────────────────────────────

/** Someone was out that day. Never worth failing their check-in or report over. */
const wentOut = (store: Store, person: string, day: string, clears: number) =>
  store.bumpStormCrew(day, person, clears).catch((e) => { console.error('[storm] crew count failed', e); });

/** A report of the kind the walk looks for, made during it: its reporter was out too, though the city may not have it yet. */
export async function stormReported(store: Store, uid: string, category: string, now: number): Promise<void> {
  if (inStorm(new Date(now).toISOString()) && (STORM_KINDS as readonly string[]).includes(category)) await wentOut(store, await hashed(uid), etDate(now), 0);
}

const CREW_TTL_MS = 60_000;
let crewSeen: { at: number; body: unknown } | null = null;

/** The crew's numbers for the whole city. No neighborhood and no place on purpose: with a handful of people out, even one
 *  corner would say where somebody lives. Two reads a minute per isolate at most. */
export async function stormCrew(store: Store): Promise<Response> {
  const now = Date.now();
  if (!crewSeen || now - crewSeen.at >= CREW_TTL_MS || now < crewSeen.at) {
    const started = now >= Date.parse(STORM_START);
    const [doc, sent] = started ? await Promise.all([store.getMeta<{ days?: Record<string, Record<string, number>> }>('stormCrew'), store.countSubmittedSince(STORM_START)]) : [null, 0];
    const days = doc?.days ?? {}, today = etDate(now);
    const on = (day: string) => Object.values(days[`d${day.replaceAll('-', '')}`] ?? {});
    const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
    crewSeen = { at: now, body: {
      day: today, today: on(today).length, yesterday: on(etDate(etMidnight(today) - 1)).length,
      people: new Set(Object.values(days).flatMap((d) => Object.keys(d))).size, clears: sum(Object.values(days).flatMap((d) => Object.values(d))), sent,
    } };
  }
  const r = json(crewSeen.body);
  r.headers.set('cache-control', 'public, max-age=30');
  return r;
}

export const _test = { forgetCrew: () => { crewSeen = null; } };
