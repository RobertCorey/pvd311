import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushMailQueue, holdReview, REVIEW_KEY } from '../src/mailqueue';
import { notifyReport } from '../src/notify';
import { reject, requestReview, sendReviews } from '../src/hitl';
import { createMailer } from '../src/email';
import type { Env, MailQueueDoc, Mailer, ReportDoc, Store, UserDoc } from '../src/contracts';

const env = { APP_BASE_URL: 'https://fixmypvd.org', RELAY_ADDRESS: 'cases@fixmypvd.org', HITL_SECRET: 's', HITL_MODE: 'ramp' } as unknown as Env;
const T0 = Date.parse('2026-12-29T14:00:00Z'), MIN = 60_000;

function world(n: number) {
  const reports = Array.from({ length: n }, (_, i) => ({
    id: `r${i + 1}`, ownerUid: 'u1', reporterEmail: 'Walker@example.com', category: 'pothole', address: `${i + 1} Hope St`, status: 'pending',
    description: `Hole ${i + 1}`, portalCaseId: null, timestamp: { seconds: T0 / 1000 }, extra: {},
  })) as unknown as ReportDoc[];
  const user = { uid: 'u1', email: 'walker@example.com', prefs: { emailUpdates: true }, following: [] as string[] } as unknown as UserDoc;
  const queues = new Map<string, { doc: MailQueueDoc; rev: number }>();
  const events: any[] = [];
  const byId = (id: string) => reports.find((r) => r.id === id);
  const store = {
    getUser: async (uid: string) => (uid === 'u1' ? user : null),
    findReportsByOwner: async () => reports,
    countOwnerByStatus: async (_: string, s: string) => reports.filter((r) => r.status === s).length,
    fetchReport: async (id: string) => byId(id) ?? null,
    fetchReports: async (ids: string[]) => ids.map(byId).filter(Boolean),
    updateReportStatus: async (id: string, s: string) => { byId(id)!.status = s as ReportDoc['status']; },
    patchReport: async (id: string, f: object) => { Object.assign(byId(id)!, f); },
    addEvent: async (e: any) => { events.push(e); },
    getMailQueue: async (k: string) => { const q = queues.get(k); return { doc: q ? structuredClone(q.doc) : null, rev: q ? String(q.rev) : null }; },
    saveMailQueue: async (k: string, doc: MailQueueDoc, rev: string | null) => {
      const q = queues.get(k);
      if ((q ? String(q.rev) : null) !== rev) return false;
      queues.set(k, { doc: structuredClone(doc), rev: (q?.rev ?? 0) + 1 });
      return true;
    },
    listDueMailQueues: async (now: number) => [...queues].filter(([, q]) => q.doc.dueAt != null && q.doc.dueAt <= now).map(([k]) => k),
  } as unknown as Store;
  const sent: { to: string; subject: string; html: string; o: any; at: number }[] = [];
  const sendTo = vi.fn(async (to: string, subject: string, html: string, o: any) => { sent.push({ to, subject, html, o, at: Date.now() - T0 }); return true; });
  const send = vi.fn(async (subject: string, html: string, o: any) => { sent.push({ to: 'rob', subject, html, o, at: Date.now() - T0 }); return 'm'; });
  const mailer = { sendTo, send, alert: vi.fn() } as unknown as Mailer;
  const file = async (i: number) => {
    const r = reports[i]; r.status = 'submitted'; r.portalCaseId = `PVD2026-9000${i}`;
    await notifyReport(store, mailer, r, `Your report was filed with Providence 311 (${r.portalCaseId})`, '<p>full</p>', { kind: 'filed', news: { line: `Filed with the city as ${r.portalCaseId}.`, quote: null } });
    await notifyReport(store, mailer, r, `Providence 311 on your report ${r.portalCaseId}`, '<p>copy</p>', { kind: 'city_copy', replyTo: 'cases@fixmypvd.org', news: { line: 'The city confirmed it has the report.', quote: null, receipt: true } });
  };
  /** The five-minute cron, for `minutes`. */
  const run = async (minutes: number) => {
    for (let m = 0; m < minutes; m += 5) { vi.setSystemTime(Date.now() + 5 * MIN); await flushMailQueue(env, store, mailer, (rs) => sendReviews(mailer, env, rs, 'https://api.test')); }
  };
  return { reports, user, queues, events, store, mailer, sent, sendTo, send, file, run };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0); });
afterEach(() => { vi.useRealTimers(); });

describe('a reporter with several reports', () => {
  it('six reports filed one after another: one email instead of twelve', async () => {
    const w = world(6);
    for (let i = 0; i < 6; i++) { await w.file(i); await w.run(5); }
    expect(w.sent).toHaveLength(0);
    await w.run(30);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].to).toBe('walker@example.com');
    expect(w.sent[0].subject).toBe('6 of your reports were filed with Providence 311');
    for (let i = 0; i < 6; i++) { expect(w.sent[0].html).toContain(`Filed with the city as PVD2026-9000${i}.`); expect(w.sent[0].html).toContain(`/r/r${i + 1}"`); }
    expect(w.sent[0].html).not.toContain('confirmed it has the report'); // "filed" already says so
    expect(w.sent[0].o).toMatchObject({ kind: 'report_digest', replyTo: 'cases@fixmypvd.org' });
    expect(w.events).toMatchObject([{ kind: 'mail.combined', data: { updates: 12 } }]);
    await w.run(600);
    expect(w.sent).toHaveLength(1); // nothing twice
  });

  it('waits for reports still being filed, but not past two hours; the next one keeps three hours away', async () => {
    const w = world(3);
    await w.file(0);
    await w.run(110);
    expect(w.sent).toHaveLength(0); // r2 and r3 are still pending
    await w.run(15);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].subject).toBe('News on your report');
    const first = w.sent[0].at;
    await w.file(1); await w.file(2);
    await w.run(240);
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1].at - first).toBeGreaterThanOrEqual(180 * MIN);
    expect(w.sent[1].subject).toBe('2 of your reports were filed with Providence 311');
  });

  it('one waiting update goes out as its own usual email', async () => {
    const w = world(2);
    w.reports[1].status = 'submitted';
    await notifyReport(w.store, w.mailer, w.reports[1], 'The city closed your request (X)', '<p>full</p>', { kind: 'status', news: { line: 'x', quote: null } });
    w.reports[0].status = 'submitted';
    await w.run(20);
    expect(w.sent).toMatchObject([{ subject: 'The city closed your request (X)', html: '<p>full</p>', o: { kind: 'status', reportId: 'r2' } }]);
  });

  it("quotes the city's own words, escaped", async () => {
    const w = world(2);
    w.reports.forEach((r) => { r.status = 'submitted'; });
    for (const r of w.reports) await notifyReport(w.store, w.mailer, r, 's', 'h', { kind: 'city_copy', news: { line: 'The city wrote:', quote: 'Sent <b>to</b> DPW' } });
    await w.run(20);
    expect(w.sent[0].subject).toBe('News on 2 of your reports');
    expect(w.sent[0].html).toContain('Sent &lt;b&gt;to&lt;/b&gt; DPW');
  });

  it('updates turned off while waiting: only "we didn\'t send it" still goes', async () => {
    const w = world(2);
    await w.file(0);
    await reject(w.store, 'r2', 'rob', { mailer: w.mailer, env, reason: 'Not in Providence' });
    w.user.prefs.emailUpdates = false;
    await w.run(30);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].subject).toBe("[FixMyPVD] We didn't send your Pothole report");
  });

  it('a failed send is tried again with the same key, and news that arrives meanwhile is kept', async () => {
    const w = world(2);
    w.sendTo.mockResolvedValueOnce(false);
    await w.file(0); w.reports[1].status = 'submitted';
    await w.run(15);
    expect(w.sent).toHaveLength(0);
    const key = w.sendTo.mock.calls[0][3].idempotencyKey;
    await w.run(10);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].o.idempotencyKey).toBe(key);
    w.sendTo.mockImplementationOnce(async (to, subject, html, o) => { await w.file(1); w.sent.push({ to, subject, html, o, at: 0 }); return true; });
    await notifyReport(w.store, w.mailer, w.reports[0], 's', 'h', { kind: 'status', news: { line: 'x', quote: null } });
    await w.run(185);
    expect(w.sent).toHaveLength(2);
    await w.run(185);
    expect(w.sent).toHaveLength(3);
    expect(w.sent[2].html).toContain('PVD2026-90001');
  });
});

it('a single report: every email goes at once, as before', async () => {
  const w = world(1);
  await w.file(0);
  expect(w.sent.map((m) => m.o.kind)).toEqual(['filed', 'city_copy']);
  expect(w.queues.size).toBe(0);
});

it('mail without `news` (and any queue trouble) goes at once', async () => {
  const w = world(3);
  await notifyReport(w.store, w.mailer, w.reports[0], 'q', 'h', { kind: 'city_copy' });
  (w.store as any).getMailQueue = async () => { throw new Error('down'); };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await w.file(0);
  expect(w.sent).toHaveLength(3);
});

describe('review mail', () => {
  it('the first goes at once, the rest share one that leaves out what was decided', async () => {
    const w = world(5);
    for (const r of w.reports) await requestReview(w.store, w.mailer, env, r, 'https://api.test');
    expect(w.sent.map((m) => m.subject)).toEqual(['[FixMyPVD] Review: Pothole @ 1 Hope St']);
    expect(w.reports.every((r) => r.status === 'awaiting_review')).toBe(true);
    w.reports[2].status = 'rejected';
    await w.run(35);
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1].subject).toBe('[FixMyPVD] 3 reports to review');
    for (const id of ['r2', 'r4', 'r5']) { expect(w.sent[1].html).toContain(`/hitl/approve/${id}/`); expect(w.sent[1].html).toContain(`/hitl/reject/${id}/`); }
    expect(w.sent[1].html).not.toContain('/r3/');
    await w.run(60);
    expect(w.sent).toHaveLength(2);
    expect(await holdReview(w.store, 'r9')).toBe(false); // quiet again: at once
  });

  it('nothing left to decide: no email', async () => {
    const w = world(2);
    for (const r of w.reports) await requestReview(w.store, w.mailer, env, r, 'https://api.test');
    w.reports[1].status = 'submitted';
    await w.run(60);
    expect(w.sent).toHaveLength(1);
    expect(w.queues.get(REVIEW_KEY)!.doc).toMatchObject({ items: [], dueAt: null });
  });
});

it('createMailer passes the idempotency key to Resend and says when a send failed', async () => {
  const calls: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_u: string, o: any) => { calls.push(o.headers); return new Response('{}', { status: o.headers['idempotency-key'] ? 200 : 500 }); }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const m = createMailer({ RESEND_API_KEY: 'k', NOTIFY_EMAIL: 'r@x.org', NOTIFY_FROM: 'f@x.org' } as unknown as Env);
    expect(await m.sendTo('a@b.co', 's', 'h', { idempotencyKey: 'mq-1' })).toBe(true);
    expect(calls[0]['idempotency-key']).toBe('mq-1');
    expect(await m.sendTo('a@b.co', 's', 'h')).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});
