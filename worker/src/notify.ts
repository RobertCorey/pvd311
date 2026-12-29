/**
 * notify.ts — who gets a reporter-facing status email for a report, and what the city-status email (and its push to
 * the owner's phones) says.
 *   reporterEmail (unless the owning account turned email updates off)
 *   + followerUids → users/{uid}.email when that account's prefs.emailUpdates is on
 * Someone with several reports in play gets their updates combined (mailqueue.ts).
 * De-duplicated, lowercase. Never throws (a broken user doc just drops that recipient). A mail can be worded twice:
 * the owner's ("your request") and the followers' ("a report you follow") — notifyReport's `followers`.
 * Every resident mail's footer links to Account → Updates (updatesLine), the one place to change what we send.
 */
import type { QueuedMail, ReportDoc, Store, Mailer, UserDoc } from './contracts.js';
import type { EmailKind } from './emaillog.js';
import type { PushPayload } from './push.js';
import { holdForReporter } from './mailqueue.js';

/** Who gets a report's mail, each marked `follower` unless it is the reporter's own address. */
export async function recipientsFor(store: Store, report: ReportDoc, opts: { excludeOwner?: boolean } = {}): Promise<{ to: string; follower: boolean; user: UserDoc | null }[]> {
  const out = new Map<string, { follower: boolean; user: UserDoc | null }>();
  const add = (e: string | null | undefined, follower: boolean, user: UserDoc | null) => { if (e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && !out.has(e.toLowerCase())) out.set(e.toLowerCase(), { follower, user }); };
  try {
    let ownerOptedOut = false, ownerDoc: UserDoc | null = null;
    if (report.ownerUid && !opts.excludeOwner) {
      ownerDoc = await store.getUser(report.ownerUid).catch(() => null);
      ownerOptedOut = ownerDoc?.prefs?.emailUpdates === false;
    }
    if (!ownerOptedOut && !opts.excludeOwner) add(report.reporterEmail, false, ownerDoc);
    const ownerEmail = opts.excludeOwner ? report.reporterEmail?.toLowerCase() ?? null : null;
    for (const uid of (report.followerUids ?? []).slice(0, 200)) {
      if (uid === report.ownerUid) continue;
      const u = await store.getUser(uid).catch(() => null);
      if (u?.email && u.prefs?.emailUpdates !== false && u.email.toLowerCase() !== ownerEmail) add(u.email, true, u);
    }
  } catch (e) {
    console.error('[notify] recipients failed', e);
  }
  return [...out].map(([to, r]) => ({ to, ...r }));
}

/** Send one reporter-facing email to everyone who should hear about this report — followers get `followers`' wording
 *  when given. `news` = the same update in a line, for the combined email of someone with several reports; without it
 *  the mail always goes at once. Gated inside mailer.sendTo. */
export async function notifyReport(store: Store, mailer: Mailer, report: ReportDoc, subject: string, html: string, opts?: { replyTo?: string; excludeOwner?: boolean; kind?: EmailKind; followers?: { subject: string; html: string }; news?: Pick<QueuedMail, 'line' | 'quote' | 'receipt'> }): Promise<number> {
  const to = await recipientsFor(store, report, { excludeOwner: opts?.excludeOwner });
  const meta = { kind: opts?.kind, reportId: report.id, caseId: report.portalCaseId ?? report.cityCaseId ?? null };
  for (const r of to) {
    const m = r.follower && opts?.followers ? opts.followers : { subject, html };
    const replyTo = opts?.replyTo ? { replyTo: opts.replyTo } : {};
    if (opts?.news && opts.kind && await holdForReporter(store, r.to, r.user, {
      ...opts.news, kind: opts.kind, reportId: report.id, caseId: meta.caseId, category: report.category, address: report.address, follower: r.follower, mail: { ...m, ...replyTo },
    })) continue;
    await mailer.sendTo(r.to, m.subject, m.html, { ...replyTo, ...meta });
  }
  return to.length;
}

/**
 * Our own words for a city status change. Neutral on purpose: the city's "Resolved" often means it handed
 * the case to another department, not that the problem is fixed (PVD2026-90091, 2026-10-16), so we only say
 * what the city did to the request. The city's status name and its Resolution Message are quoted, never parsed.
 */
const STATUS_PHRASE: Record<string, string> = {
  Submitted: 'The city received your request',
  Assigned: 'The city assigned your request',
  'In Progress': 'The city marked your request in progress',
  'Department Responded': 'A city department responded to your request',
  Resolved: 'The city closed your request',
  Closed: 'The city closed your request',
  Completed: 'The city closed your request',
  Cancelled: 'The city cancelled your request',
  Canceled: 'The city cancelled your request',
  Merged: 'The city merged your request with another one',
};
export const statusPhrase = (status: string): string => STATUS_PHRASE[status] ?? 'The city updated your request';
/** The same phrase for someone who follows the request: "The city closed a report you follow". */
const followerPhrase = (status: string): string => statusPhrase(status).replace(/\byour request\b/, 'a report you follow');

/** Account → Updates in the app, where people change what they hear from us (Rob, 2026-10-28: settings live only there). */
export const updatesUrl = (base: string): string => `${base.replace(/\/+$/, '')}/account/updates`;

/** The sentence every resident mail's footer carries (report status, filed, city copy, city follow, both Monday digests). */
export const updatesLine = (base: string): string => `Change or stop these emails under <a href="${esc(updatesUrl(base))}">Account → Updates</a>.`;

/** Subject + HTML for the watcher's "city status changed" email. `resolution` = the city's Resolution Message, verbatim.
 *  `follower`: the wording for someone who follows the report rather than filed it. */
export function statusChangeEmail(o: { category: string; address: string; caseId: string; status: string; trackUrl: string; resolution: string | null; base: string; follower?: boolean }): { subject: string; html: string } {
  const phrase = o.follower ? followerPhrase(o.status) : statusPhrase(o.status);
  const note = o.resolution
    ? `<p style="margin-bottom:4px">The city's note:</p><blockquote style="margin:0 0 1em;padding:8px 12px;border-left:3px solid #ccc;white-space:pre-wrap">${esc(o.resolution)}</blockquote>`
    : '';
  const html = `<p>${esc(phrase)}: ${o.follower ? 'the' : 'your'} ${esc(o.category.replace(/_/g, ' '))} report at ${esc(o.address)} (city case <b>${esc(o.caseId)}</b>).</p>`
    + `<p>City status: <b>${esc(o.status)}</b></p>${note}`
    + `<p><a href="${esc(o.trackUrl)}">Track it here</a>.</p><p style="color:#888">FixMyPVD is an independent project, not affiliated with the City of Providence. ${updatesLine(o.base)}</p>`;
  return { subject: `${phrase} (${o.caseId})`, html };
}

/** How recent a forwarded city email must be to stand in for our status email (Rob, 2026-10-30). */
export const CITY_MAIL_COVERS_MS = 24 * 60 * 60 * 1000;

/**
 * True when the reporter already has the city's own words on this status move: a forwarded city email (relay.ts
 * city_copy; not an ask, which the owner gets as "the city needs more information") that arrived after the previous
 * status move and within CITY_MAIL_COVERS_MS. Then the status email would repeat it (PVD2026-90437, 2026-10-30:
 * "Providence 311 on your report…" and "The city closed your request" a few minutes apart), so only the push goes out.
 * `prevStatusAt` = when the report took its previous status (ISO), null if never.
 */
export function cityMailCovers(cityMessages: ReportDoc['cityMessages'], prevStatusAt: string | null, now: Date = new Date()): boolean {
  const since = Math.max(now.getTime() - CITY_MAIL_COVERS_MS, prevStatusAt ? Date.parse(prevStatusAt) || 0 : 0);
  return (cityMessages ?? []).some((m) => m.kind !== 'ask' && Date.parse(m.at) > since);
}

/**
 * The same status move as a push (push.ts) to the report owner's phones: title = the mail's phrase ("The city closed
 * your request"), body "<category> at <address> — <status>" plus " · " and the first 80 characters of the city's note
 * when there is one, url = the tracking page, tag = the report, so a later move replaces the earlier notification.
 */
export function statusChangePush(o: { reportId: string; category: string; address: string; status: string; trackUrl: string; resolution: string | null }): PushPayload {
  const note = o.resolution ? ` · ${o.resolution.replace(/\s+/g, ' ').trim().slice(0, 80)}` : '';
  return { title: statusPhrase(o.status), body: `${o.category.replace(/_/g, ' ')} at ${o.address} — ${o.status}${note}`, url: o.trackUrl, tag: `report:${o.reportId}` };
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
