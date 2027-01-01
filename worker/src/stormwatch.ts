/**
 * stormwatch.ts — GET /api/admin/storm: who is playing the storm event and what became of what they sent (/admin → Storm).
 *
 * Admin only, and the only place that puts a walker's corners next to a person: the public numbers (storm.ts, stormCrew)
 * never carry a place. Players come from Firestore (stormWalks + the reports made since STORM_START), page visits from
 * Analytics Engine (ui.ts). Visitors and players can't be matched up: the page's visitor id is never stored with a player.
 *
 * Firestore, per build: one read per walker, one per report since the start, one per player not looked up in the last
 * 10 minutes. Built at most once a minute per isolate, and only while someone has the tab open.
 */
import type { Env, ReportDoc, Store } from './contracts.js';
import { adminEmails } from './adminapi.js';
import { PUBLIC_STATUS, notFiledReason, toIso } from './api.js';
import { etDate, etMidnight } from './quota.js';
import { stormOnly } from './storm.js';
import { sql } from './ui.js';
import { hoodOf } from '../../shared/neighborhoods.js';
import { STORM_KINDS, STORM_START } from '../../shared/storm.js';
import { stormScore, type StormCheck, type StormDrain, type StormPatrol } from '../../shared/stormPoints.js';

export const WATCH_TTL_MS = 60_000;
/** Most walkers and reports read per build. */
export const WATCH_MAX = 300;
const WHO_TTL_MS = 10 * 60_000;
/** A visitor seen this recently is "on the page now". */
const NOW_MS = 10 * 60_000;
const ARRIVALS = 40;

export interface WatchReport {
  id: string; category: string; address: string; lat: number | null; lng: number | null; photoUrl: string | null;
  createdAt: string; status: string; portalCaseId: string | null; portalStatus: string | null; filedAt: string | null;
}
export interface WatchPlayer {
  uid: string; email: string | null; /** Guests are numbered in the order they first played. */ guest: number | null; you: boolean;
  first: string; last: string; hood: string | null; points: number; checks: StormCheck[]; patrols: StormPatrol[]; drains: StormDrain[]; reports: WatchReport[];
}
export interface WatchPage {
  now: number; today: number; total: number;
  arrivals: { at: string; source: string; device: string }[];
  acts: { at: string; event: string; meta: string }[];
}
export interface StormWatch { at: string; day: string; players: WatchPlayer[]; truncated: boolean; /** null: the analytics didn't answer. */ page: WatchPage | null }

interface Who { email: string | null; guest: boolean; claimed: boolean; at: number }
const seen = new Map<string, Who>();

async function whoIs(store: Store, uid: string, now: number): Promise<Who> {
  const had = seen.get(uid);
  if (had && now - had.at < WHO_TTL_MS) return had;
  const u = await store.getUser(uid);
  const who = { email: u?.email ?? null, guest: !u?.email, claimed: !!u?.claimedBy, at: now };
  seen.set(uid, who);
  return who;
}

const watchReport = (r: ReportDoc): WatchReport => ({
  id: r.id, category: r.category, address: r.address, lat: r.lat ?? null, lng: r.lng ?? null,
  photoUrl: r.photo && /^https?:/.test(r.photo) ? r.photo : null, createdAt: toIso(r.timestamp) ?? '', status: r.status,
  portalCaseId: r.portalCaseId ?? null, portalStatus: r.portalStatus ?? null, filedAt: r.status === 'submitted' ? toIso(r.statusUpdatedAt) : null,
});

/** Everyone who finished a patrol, cleared a drain or checked in, or sent the kind of problem the walk looks for, last active first. */
export async function watchPlayers(env: Env, store: Store, now: number): Promise<{ players: WatchPlayer[]; truncated: boolean }> {
  const [walks, docs] = await Promise.all([store.listStormWalks(WATCH_MAX), store.listReports({ since: STORM_START, limit: WATCH_MAX })]);
  const walkOf = new Map(walks.map((w) => ({ ...w, ...stormOnly(w) })).filter((w) => w.checks.length || w.patrols.length || w.drains.length).map((w) => [w.uid, w]));
  const reportsOf = new Map<string, ReportDoc[]>();
  for (const r of docs) if (r.ownerUid) reportsOf.set(r.ownerUid, [...(reportsOf.get(r.ownerUid) ?? []), r]);
  const uids = [...new Set([...walkOf.keys(), ...[...reportsOf].filter(([, rs]) => rs.some((r) => (STORM_KINDS as readonly string[]).includes(r.category))).map(([uid]) => uid)])];
  const admins = adminEmails(env);
  const rows = await Promise.all(uids.map(async (uid) => {
    const who = await whoIs(store, uid, now), { checks, patrols, drains } = walkOf.get(uid) ?? { checks: [], patrols: [], drains: [] }, reports = reportsOf.get(uid) ?? [];
    const stops = [...[...patrols, ...drains].map((p) => ({ at: p.at, lat: null, lng: null })), ...checks.map((c) => ({ at: c.at, lat: c.lat as number | null, lng: c.lng as number | null })), ...reports.map((r) => ({ at: toIso(r.timestamp) ?? '', lat: r.lat ?? null, lng: r.lng ?? null }))].sort((a, b) => a.at.localeCompare(b.at));
    const end = stops[stops.length - 1], spot = stops.filter((s) => s.lat != null && s.lng != null).at(-1); // patrols and drains have no place
    const score = stormScore({ checks, patrols, drains, reports: reports.map((r) => ({
      lat: r.lat ?? null, lng: r.lng ?? null, createdAt: toIso(r.timestamp), status: PUBLIC_STATUS[r.status] ?? 'received', category: r.category,
      junk: r.status === 'awaiting_review' ? r.aiJunk ?? null : null, notFiled: notFiledReason(r),
    })) });
    return { who, player: {
      uid, email: who.email, guest: null as number | null, you: !!who.email && admins.includes(who.email.toLowerCase()),
      first: stops[0].at, last: end.at, hood: spot ? hoodOf(spot.lat!, spot.lng!) : null, points: score.points,
      checks, patrols, drains, reports: reports.map(watchReport),
    } };
  }));
  // Numbered before the claimed ones go, so that a guest who signs in doesn't renumber the others.
  rows.sort((a, b) => a.player.first.localeCompare(b.player.first));
  let n = 0;
  for (const r of rows) if (r.who.guest) r.player.guest = ++n;
  return {
    players: rows.filter((r) => !r.who.claimed).map((r) => r.player).sort((a, b) => b.last.localeCompare(a.last)),
    truncated: walks.length >= WATCH_MAX || docs.length >= WATCH_MAX,
  };
}

/** Visits to /storm since the start. Our own checks carry utm_source=claude_check. */
export async function watchPage(env: Env, now: number): Promise<WatchPage | null> {
  if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN) return null;
  const from = `FROM fixmypvd_ui WHERE timestamp >= toDateTime(${Date.parse(STORM_START) / 1000}) AND blob2 = '/storm' AND blob7 != 'claude_check'`;
  const [rows, acts] = await Promise.all([
    sql(env, `SELECT index1 AS visitor, blob7 AS source, blob8 AS ref, blob6 AS device, toUnixTimestamp(MIN(timestamp)) AS first, toUnixTimestamp(MAX(timestamp)) AS last ${from} GROUP BY visitor, source, ref, device ORDER BY first LIMIT 10000`),
    // What the server's own lists can't show: a suggested walk begun, a photo taken (sent or not).
    sql(env, `SELECT toUnixTimestamp(timestamp) AS at, blob1 AS event, blob4 AS meta ${from} AND blob1 IN ('storm_walk', 'storm_roll') ORDER BY at DESC LIMIT ${ARRIVALS}`),
  ]);
  const iso = (s: unknown) => new Date(Number(s) * 1000).toISOString();
  const by = new Map<string, { first: number; last: number; source: string; device: string }>();
  for (const r of rows) {
    const v = by.get(String(r.visitor)), first = Number(r.first), last = Number(r.last);
    if (!v) by.set(String(r.visitor), { first, last, source: String(r.source || r.ref || ''), device: String(r.device) });
    else v.last = Math.max(v.last, last); // rows come by first visit, so the first one says where they came from
  }
  const all = [...by.values()], midnight = etMidnight(etDate(now));
  return {
    now: all.filter((v) => v.last * 1000 > now - NOW_MS).length, today: all.filter((v) => v.last * 1000 >= midnight).length, total: all.length,
    arrivals: all.sort((a, b) => b.first - a.first).slice(0, ARRIVALS).map((v) => ({ at: iso(v.first), source: v.source, device: v.device })),
    acts: acts.map((a) => ({ at: iso(a.at), event: String(a.event), meta: String(a.meta) })),
  };
}

let cache: { at: number; body: Promise<StormWatch> } | null = null;

export function stormWatch(env: Env, store: Store, now = Date.now()): Promise<StormWatch> {
  if (cache && now - cache.at < WATCH_TTL_MS && now >= cache.at) return cache.body;
  const body = Promise.all([
    watchPlayers(env, store, now),
    watchPage(env, now).catch((e) => { console.error('[stormwatch] analytics failed', e); return null; }),
  ]).then(([p, page]) => ({ at: new Date(now).toISOString(), day: etDate(now), ...p, page }));
  const mine = cache = { at: now, body };
  body.catch(() => { if (cache === mine) cache = null; }); // a failed read is tried again, not kept
  return body;
}

export const _test = { forget: () => { cache = null; seen.clear(); } };
