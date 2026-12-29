/**
 * mailqueue.ts — one email instead of many when several reports have news close together (Rob, 2026-12-29: "if people
 * submit a bunch of requests, we want to be careful about the amount of email traffic").
 *
 * Two queues, both in mailQueue/{key}, one doc per address:
 *   reporters — filed / the city's own mail / status / not sent, for anyone with more than one report in play. The mail
 *               waits until QUIET_MS pass with nothing new and none of their reports is still on its way to the city, at
 *               most MAX_WAIT_MS, and never within GAP_MS of the last combined one. Someone with a single report gets
 *               each mail at once, as before.
 *   reviews   — Rob's approve/reject mail. The first goes at once; more within REVIEW_GAP_MS share the next one, which
 *               leaves out whatever was decided meanwhile.
 * Never queued: the city's questions, answer receipts, sign-in codes, alerts. Pushes are not touched either.
 * One waiting item goes out as the mail it would have been. If the queue can't be written the mail is sent at once.
 */
import type { Env, Mailer, MailQueueDoc, QueuedMail, ReportDoc, Store, UserDoc } from './contracts.js';
import { CATEGORIES } from '../../shared/categories.js';
import { sha } from './authmail.js';
import { logEvent } from './health.js';
import { updatesLine } from './notify.js';

const MIN = 60_000;
export const QUIET_MS = 15 * MIN;
export const MAX_WAIT_MS = 120 * MIN;
export const GAP_MS = 180 * MIN;
export const REVIEW_GAP_MS = 30 * MIN;
/** A failed send is tried again this much later; the same wait covers a Worker that dies halfway through one. */
const RETRY_MS = 10 * MIN;
const GIVE_UP_MS = 24 * 60 * MIN;
const RECENT_MS = 30 * 24 * 60 * MIN;
const MAX_ITEMS = 40;
const QUOTE_MAX = 2_000;
const PER_RUN = 25;
export const REVIEW_KEY = 'admin_review';
const LIVE = new Set<string>(['pending', 'awaiting_review', 'processing', 'submitted', 'rejected']);

/** Does this person have more than this one report in play, their own or followed? */
export async function hasSeveral(store: Store, user: Pick<UserDoc, 'uid' | 'following'>, reportId: string, now = Date.now()): Promise<boolean> {
  if ((user.following ?? []).some((id) => id !== reportId)) return true;
  const mine = await store.findReportsByOwner(user.uid, 12);
  return mine.length >= 12 || mine.some((r) => r.id !== reportId && LIVE.has(r.status) && now - (r.timestamp?.seconds ?? 0) * 1000 < RECENT_MS);
}

/** When a reporter's queue is due, given its newest item arrived `now`. */
export function reporterDue(q: Pick<MailQueueDoc, 'firstAt' | 'lastSentAt'>, now: number): number {
  return Math.max(Math.min(now + QUIET_MS, (q.firstAt ?? now) + MAX_WAIT_MS), (q.lastSentAt ?? 0) + GAP_MS);
}

/** Change a queue doc without losing what another run writes to it at the same moment. `null` from `change` = leave it. */
async function edit(store: Store, key: string, change: (q: MailQueueDoc) => MailQueueDoc | null): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const { doc, rev } = await store.getMailQueue(key);
    const next = change(doc ?? { to: null, uid: null, items: [], firstAt: null, dueAt: null, lastSentAt: null });
    if (!next || await store.saveMailQueue(key, next, rev)) return;
  }
  throw new Error(`mail queue ${key} is busy`);
}

/** Queue one mail for a reporter or follower who has several reports. False = not queued, send it now. */
export async function holdForReporter(store: Store, to: string, user: UserDoc | null, item: Omit<QueuedMail, 'id' | 'at'>, now = Date.now()): Promise<boolean> {
  try {
    if (!user || !(await hasSeveral(store, user, item.reportId, now))) return false;
    const full: QueuedMail = { ...item, quote: item.quote ? cut(item.quote) : null, id: crypto.randomUUID(), at: now };
    await edit(store, await sha(to.toLowerCase()), (q) => {
      const next = { ...q, to: to.toLowerCase(), uid: user.uid, items: [...q.items, full], firstAt: q.firstAt ?? now };
      return { ...next, dueAt: next.items.length >= MAX_ITEMS ? now : reporterDue(next, now) };
    });
    return true;
  } catch (e) {
    console.error('[mailqueue] not queued, sending now:', e instanceof Error ? e.message : e);
    return false;
  }
}

/** A review mail is wanted for this report. True = it waits for the next combined one; false = send it now. */
export async function holdReview(store: Store, reportId: string, now = Date.now()): Promise<boolean> {
  try {
    let held = false;
    await edit(store, REVIEW_KEY, (q) => {
      held = q.items.length > 0 || now - (q.lastSentAt ?? 0) < REVIEW_GAP_MS;
      if (!held) return { ...q, lastSentAt: now };
      if (q.items.some((x) => x.reportId === reportId)) return null;
      const item: QueuedMail = { id: crypto.randomUUID(), at: now, kind: 'admin_review', reportId, caseId: null, category: '', address: '', follower: false, line: '', quote: null, mail: null };
      return { ...q, items: [...q.items, item], firstAt: q.firstAt ?? now, dueAt: q.dueAt ?? Math.max(now, (q.lastSentAt ?? 0) + REVIEW_GAP_MS) };
    });
    return held;
  } catch (e) {
    console.error('[mailqueue] review not queued, sending now:', e instanceof Error ? e.message : e);
    return false;
  }
}

/** Every five minutes, from the minute cron. `sendReviews` is hitl.ts's (it holds the signing). Never throws. */
export async function flushMailQueue(env: Env, store: Store, mailer: Mailer, sendReviews: (reports: ReportDoc[]) => Promise<void>, now = Date.now()): Promise<number> {
  let sent = 0;
  for (const key of await store.listDueMailQueues(now, PER_RUN)) {
    try {
      const { doc, rev } = await store.getMailQueue(key);
      if (!doc?.items.length || doc.dueAt == null || doc.dueAt > now) continue;
      // More of their reports are about to be filed: wait for those too, up to the limit.
      const waiting = key !== REVIEW_KEY && doc.uid && now < (doc.firstAt ?? 0) + MAX_WAIT_MS && doc.items.length < MAX_ITEMS
        && (await store.countOwnerByStatus(doc.uid, 'pending')) + (await store.countOwnerByStatus(doc.uid, 'processing')) > 0;
      // Taken for RETRY_MS: a run that dies halfway is picked up again, and Resend's idempotency key stops a second copy.
      if (!(await store.saveMailQueue(key, { ...doc, dueAt: now + RETRY_MS }, rev)) || waiting) continue;

      const ok = key === REVIEW_KEY ? await flushReviews(store, doc, sendReviews) : await flushReporter(env, store, mailer, doc);
      if (ok === 'failed' && now - (doc.firstAt ?? now) < GIVE_UP_MS) continue;
      const done = new Set(doc.items.map((x) => x.id));
      await edit(store, key, (q) => {
        const items = q.items.filter((x) => !done.has(x.id));
        const next = { ...q, items, firstAt: items[0]?.at ?? null, lastSentAt: ok === 'sent' ? now : q.lastSentAt };
        return { ...next, dueAt: !items.length ? null : key === REVIEW_KEY ? (next.lastSentAt ?? 0) + REVIEW_GAP_MS : reporterDue(next, now) };
      });
      if (ok === 'sent') sent++;
      const reports = [...new Set(doc.items.map((x) => x.reportId))];
      if (ok !== 'nothing' && doc.items.length > 1) {
        await logEvent(store, {
          level: ok === 'sent' ? 'info' : 'error', kind: ok === 'sent' ? 'mail.combined' : 'mail.dropped',
          msg: ok === 'sent' ? `One email for ${doc.items.length} updates on ${reports.length} report${reports.length === 1 ? '' : 's'}` : `A combined email could not be sent for a day and was given up (${doc.items.length} updates)`,
          data: { queue: key === REVIEW_KEY ? 'review' : 'reporter', updates: doc.items.length, reports },
        });
      }
    } catch (e) {
      console.error('[mailqueue] flush failed:', e instanceof Error ? e.message : e);
    }
  }
  return sent;
}

type Flushed = 'sent' | 'failed' | 'nothing';

async function flushReviews(store: Store, doc: MailQueueDoc, sendReviews: (reports: ReportDoc[]) => Promise<void>): Promise<Flushed> {
  const open = (await store.fetchReports([...new Set(doc.items.map((x) => x.reportId))]))
    .filter((r) => r.status === 'awaiting_review' || (r.status === 'pending' && !r.approvedAt)); // pending: queued a moment before it is parked
  if (!open.length) return 'nothing';
  try { await sendReviews(open); return 'sent'; }
  catch (e) { console.error('[mailqueue] review mail failed:', e instanceof Error ? e.message : e); return 'failed'; }
}

async function flushReporter(env: Env, store: Store, mailer: Mailer, doc: MailQueueDoc): Promise<Flushed> {
  // They may have turned updates off while this waited. "We didn't send your report" goes out either way, as it always has.
  const user = doc.uid ? await store.getUser(doc.uid) : null;
  const items = user?.prefs?.emailUpdates === false ? doc.items.filter((x) => x.kind === 'not_sent') : doc.items;
  if (!items.length || !doc.to) return 'nothing';
  const idempotencyKey = `mq-${await sha(items.map((x) => x.id).join())}`;
  const one = items.length === 1 ? items[0] : null;
  if (one?.mail) {
    const ok = await mailer.sendTo(doc.to, one.mail.subject, one.mail.html, { ...(one.mail.replyTo ? { replyTo: one.mail.replyTo } : {}), kind: one.kind, reportId: one.reportId, caseId: one.caseId, idempotencyKey });
    return ok === false ? 'failed' : 'sent';
  }
  const m = combinedEmail(items, env.APP_BASE_URL ?? 'https://fixmypvd.org');
  const ids = new Set(items.map((x) => x.reportId));
  const ok = await mailer.sendTo(doc.to, m.subject, m.html, {
    replyTo: env.RELAY_ADDRESS ?? 'cases@fixmypvd.org', kind: 'report_digest', reportId: ids.size === 1 ? items[0].reportId : null, caseId: null, idempotencyKey,
  });
  return ok === false ? 'failed' : 'sent';
}

/** Several updates as one mail: a block per report, in the order each first had news, its updates oldest first. */
export function combinedEmail(items: QueuedMail[], base: string): { subject: string; html: string } {
  const by = new Map<string, QueuedMail[]>();
  for (const x of items) by.set(x.reportId, [...(by.get(x.reportId) ?? []), x]);
  const groups = [...by.values()], n = groups.length;
  const mine = groups.filter((g) => !g[0].follower).length;
  const what = n === 1 ? (mine ? 'your report' : 'a report you follow') : mine === n ? `${n} of your reports` : mine ? `${n} reports` : `${n} reports you follow`;
  const filed = groups.every((g) => g.some((x) => x.kind === 'filed'));
  const subject = filed && mine === n && n > 1 ? `${n} of your reports were filed with Providence 311` : `News on ${what}`;
  const root = base.replace(/\/+$/, '');
  const block = (g: QueuedMail[]): string => {
    const caseId = g.map((x) => x.caseId).filter(Boolean).pop();
    // "Filed" already says the city has it; its receipt a few seconds later adds nothing.
    const lines = g.filter((x) => !(x.receipt && g.some((y) => y.kind === 'filed')));
    return `<div style="margin:0 0 1.25em;padding:0 0 1em;border-bottom:1px solid #ddd">`
      + `<p style="margin:0 0 .4em"><b>${esc(label(g[0].category))}</b>, ${esc(g[0].address)}${caseId ? ` (city case ${esc(caseId)})` : ''}${g[0].follower ? ', a report you follow' : ''}</p>`
      + lines.map((x) => `<p style="margin:0 0 .4em">${esc(x.line)}</p>${x.quote ? `<blockquote style="margin:0 0 .6em;padding:8px 12px;border-left:3px solid #ccc;white-space:pre-wrap">${esc(x.quote)}</blockquote>` : ''}`).join('')
      + `<p style="margin:0"><a href="${esc(root)}/r/${encodeURIComponent(g[0].reportId)}">Track it here</a></p></div>`;
  };
  const html = `<p>Here is the latest on ${what}, in one email.</p>${groups.map(block).join('')}`
    + `<p>If the city asks you a question, we email you about it right away. Replying to this email reaches the FixMyPVD team, not the city.</p>`
    + `<p style="color:#888">FixMyPVD is an independent project, not affiliated with the City of Providence. ${updatesLine(base)}</p>`;
  return { subject, html };
}

const label = (category: string): string => CATEGORIES[category as keyof typeof CATEGORIES]?.label ?? category.replace(/_/g, ' ');
const cut = (s: string): string => (s.length > QUOTE_MAX ? `${s.slice(0, QUOTE_MAX).trimEnd()}\n\n[trimmed]` : s);
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
