/**
 * guest.ts — guests: people who play, check in and report without signing in (Rob, 2026-12-28).
 *
 * A guest is a Firebase anonymous login the app makes by itself. Anyone can get one straight from Google, so it counts
 * for nothing until we take it in: its first call here makes its users/{uid}, and one network can make only so many a day.
 * From then on it is an account like any other (same quota, AI check and daily brake), without an email address.
 *
 *   POST /api/me/claim { guestToken }   signed in for real: that guest's reports, check-ins and phone move to this account
 *
 * The guest's document stays behind with `claimedBy`, so its login can't be used again and a repeated claim is harmless.
 */
import type { Env, Mailer, ReportDoc, Store } from './contracts.js';
import { verifyIdToken, type AuthUser } from './auth.js';
import { allow, sha } from './authmail.js';
import { ensureUser } from './me.js';
import { identityKey, moveQuota, network } from './quota.js';
import { mergeStormWalk } from './storm.js';
import { claimPushEndpoint, upsertPushSub } from './push.js';
import { mailOpenAsk } from './cityask.js';
import { logEvent } from './health.js';
import { stormPhotosOpen } from '../../shared/storm.js';

/** New guests per network and day. A home, a café or a carrier's shared address has a few; clearing the browser for a
 *  fresh quota runs out here (and at the network's own report limit, quota.ts). Past it the app asks to sign in. *  During the storm event more, because its players are on mobile data, where a carrier can put many of them behind one
 *  IPv4 address. */
export const GUESTS_PER_NETWORK = 20, STORM_GUESTS_PER_NETWORK = 200;
const MAX_REPORTS = 200;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const isGuest = (u: Pick<AuthUser, 'provider'>): boolean => u.provider === 'anonymous';

/** Guests this isolate has already taken in: their next calls cost no read. */
const known = new Set<string>();

/** Null = go ahead. Otherwise the answer for a guest we don't take: too many new ones, or already claimed. */
export async function guestRefusal(store: Store, u: AuthUser, ip: string, fresh = false): Promise<Response | null> {
  if (!isGuest(u) || (!fresh && known.has(u.uid))) return null;
  const doc = await store.getUser(u.uid);
  if (doc?.claimedBy) { known.delete(u.uid); return json({ error: 'auth_required', reason: 'claimed' }, 401); }
  if (!doc) {
    if (!(await allow(store, `guest_${await sha(network(ip))}`, { n: stormPhotosOpen(Date.now()) ? STORM_GUESTS_PER_NETWORK : GUESTS_PER_NETWORK, windowMs: 24 * 60 * 60_000 }))) return json({ error: 'guest_limit' }, 429);
    await ensureUser(store, u);
  }
  if (known.size > 5000) known.clear();
  known.add(u.uid);
  return null;
}

export async function claimGuest(request: Request, env: Env, deps: { store: Store; mailer: Mailer }, auth: AuthUser): Promise<Response> {
  const { store } = deps;
  if (isGuest(auth)) return json({ error: 'auth_required' }, 401);
  const body = (await request.json().catch(() => null)) as { guestToken?: unknown } | null;
  const guest = typeof body?.guestToken === 'string' ? await verifyIdToken(env, body.guestToken) : null;
  if (!guest || !isGuest(guest)) return json({ error: 'invalid_guest' }, 400);
  const was = await store.getUser(guest.uid);
  if (!was) return json({ reports: 0 }); // never did anything here
  if (was.claimedBy && was.claimedBy !== auth.uid) return json({ error: 'already_claimed' }, 409);

  const me = await ensureUser(store, auth);
  // First, so nothing more is written under the guest while its things move.
  await store.patchUser(guest.uid, { claimedBy: me.uid, claimedAt: was.claimedAt ?? new Date().toISOString() });
  known.delete(guest.uid);

  const reporterEmail = me.email && me.prefs?.emailUpdates !== false ? me.email : null;
  const reports = await store.findReportsByOwner(guest.uid, MAX_REPORTS);
  for (const r of reports) {
    const moved: Partial<ReportDoc> = { ownerUid: me.uid, reporterEmail, ...(r.quotaSlot ? { quotaSlot: { ...r.quotaSlot, key: identityKey(me.uid, me.email) } } : {}) };
    await store.patchReport(r.id, moved);
    // The city may have asked while there was nobody to write to.
    await mailOpenAsk(env, deps, { ...r, ...moved }).catch((e) => { console.error('[guest] ask mail failed', e); });
  }
  if (!was.claimedAt) await moveQuota(store, identityKey(guest.uid, null), identityKey(me.uid, me.email));
  await mergeStormWalk(store, guest.uid, me.uid);
  if (was.push?.length) {
    let push = me.push ?? [];
    for (const sub of was.push) { await claimPushEndpoint(store, me.uid, sub.endpoint); push = upsertPushSub(push, sub, new Date().toISOString()); }
    await store.patchUser(me.uid, { push });
  }
  await logEvent(store, { level: 'info', kind: 'guest.claimed', msg: `A guest signed in (${auth.provider}): ${reports.length} report${reports.length === 1 ? '' : 's'} moved`, data: { reports: reports.length } });
  return json({ reports: reports.length });
}

export const _test = { forget: () => known.clear() };
