/**
 * storm.ts — the After-Storm Walk (docs/api.md; dates in shared/storm.ts, points in shared/stormPoints.ts).
 *
 *   POST /api/storm/checkin   corners a walker stood at and tapped "Check in" → this account's whole list
 *   GET  /api/storm/me        that list
 *   GET  /api/storm/crew      how many people went out and what they found, citywide: public
 *
 * A check-in is a tap: no photo, nothing for the city, no report. We keep the corner and the day, in one document per walker.
 *
 * Firestore, per request: 1 read, then 1 write for the list and 1 for the crew's count of each day in it. Nothing new
 * costs the read alone.
 */
import type { Store } from './contracts.js';
import type { AuthUser } from './auth.js';
import { etDate, etMidnight } from './quota.js';
import { inCity } from '../../shared/neighborhoods.js';
import { STORM_KINDS, STORM_START, inStorm, stormPhotosOpen } from '../../shared/storm.js';
import type { StormCheck } from '../../shared/stormPoints.js';

/** Check-ins kept per person and day, far more than anyone walks: only there so the document stays small. */
export const DAY_MAX = 150;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});
/** An account as the crew's count knows it. */
const hashed = async (s: string) => `h${[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16)}`;

// ── POST /api/storm/checkin ─────────────────────────────────

/** One corner as the phone sends it, or null: about 10 m exact, inside the city, on a day of the walk that has come. */
function readPlace(x: unknown, today: string): Omit<StormCheck, 'at'> | null {
  const { corner, lat, lng, day } = (x ?? {}) as Record<string, unknown>;
  if (typeof corner !== 'string' || !/^[\w-]{1,24}$/.test(corner)) return null;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !inCity(lat, lng)) return null;
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || day > today || !inStorm(`${day}T12:00:00-05:00`)) return null;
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
    if (await store.saveStormWalk(auth.uid, checks, walk.rev)) {
      const me = await hashed(auth.uid);
      for (const [day, n] of news) await wentOut(store, me, day, n);
      return json({ checks });
    } // else another phone or tab of theirs saved meanwhile: read again
  }
  const r = json({ error: 'busy', retryAfterSec: 5 }, 503);
  r.headers.set('retry-after', '5');
  return r;
}

/** A guest signed in (guest.ts): their corners join the account's, each once a day. The crew's count keeps knowing them
 *  as the guest for the days before, so someone out again after claiming can count as two people. */
export async function mergeStormWalk(store: Store, from: string, to: string): Promise<void> {
  const theirs = (await store.getStormWalk(from)).checks;
  if (!theirs.length) return;
  for (let i = 0; i < 6; i++) {
    const walk = await store.getStormWalk(to), mine = new Set(walk.checks.map((c) => `${c.day} ${c.corner}`));
    const news = theirs.filter((c) => !mine.has(`${c.day} ${c.corner}`));
    if (!news.length) return;
    const ats = new Set<string>();
    const checks = [...walk.checks, ...news].sort((a, b) => a.at.localeCompare(b.at)).map((c) => {
      let at = c.at;
      while (ats.has(at)) at = new Date(Date.parse(at) + 1).toISOString(); // `at` stays unique
      ats.add(at);
      return { ...c, at };
    });
    if (await store.saveStormWalk(to, checks, walk.rev)) return;
  }
  throw new Error('storm walk busy');
}

// ── GET /api/storm/me ───────────────────────────────────────

/** Open after the event too, for the postcard. */
export async function myStorm(store: Store, auth: AuthUser): Promise<Response> {
  return json({ checks: (await store.getStormWalk(auth.uid)).checks });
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
