import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Env, ReportDoc } from '../src/contracts';

// runTick's brakes and the emailed approve link, with the store and the city portal swapped for mocks.
const h = vi.hoisted(() => ({ meta: {} as Record<string, any>, report: null as any, submit: null as any, approved: [] as string[] }));
vi.mock('../src/firestore', () => ({
  createAuthStore: () => ({}),
  createStore: () => ({
    tryAcquireEngineLock: async () => true, releaseEngineLock: async () => {},
    getMeta: async (id: string) => h.meta[id] ?? null,
    setMeta: async (id: string, v: object) => { h.meta[id] = { ...h.meta[id], ...v }; },
    findStuckProcessing: async () => [], findRecentSubmissions: async () => [],
    fetchPendingReports: async () => (h.report?.status === 'pending' ? [h.report] : []),
    fetchReport: async () => h.report,
    updateReportStatus: async (_: string, status: string) => { h.report.status = status; if (status === 'pending') h.approved.push('yes'); },
    patchReport: async (_: string, f: object) => { Object.assign(h.report, f); },
    requeueReport: async () => {}, getUser: async () => null, findReportsByOwner: async () => [], addEvent: async () => {},
    getPhoto: async () => ({ bytes: new Uint8Array(3), contentType: 'image/jpeg' }),
  }),
}));
vi.mock('../src/portal', () => ({ createPortal: () => ({ launch: async () => {}, close: async () => {}, submitReport: () => h.submit() }) }));

import worker from '../src/index';
import { runTick, MAX_AUTO_PER_DAY } from '../src/engine';
import { actionUrl } from '../src/email';

const env = { HITL_MODE: 'ramp', ACCOUNT_TRUST_N: '1', HITL_SECRET: 'test' } as unknown as Env;
beforeEach(() => {
  h.meta = {}; h.approved = [];
  h.report = { id: 'report-0001', ownerUid: 'u', category: 'pothole', address: '12 Angell St', lat: 41.8282, lng: -71.4005, description: 'Deep pothole', photo: 'https://img.test/p.jpg', status: 'pending' } as Partial<ReportDoc>;
  h.submit = async () => ({ caseId: 'PVD2026-1' });
});
const hoursAgo = (n: number) => Date.now() - n * 3_600_000;

describe('runTick', () => {
  it('files a clean report', async () => {
    await runTick(env);
    expect(h.report.status).toBe('submitted');
    expect(h.meta.engine.submissionTimestamps).toHaveLength(1);
  });
  it('a pause pressed while a report is being filed sticks', async () => {
    h.submit = async () => { h.meta.engine = { ...h.meta.engine, paused: true }; return { caseId: 'PVD2026-1' }; };
    await runTick(env);
    expect(h.report.status).toBe('submitted');
    expect(h.meta.engine.paused).toBe(true);
    h.report.status = 'pending'; h.meta.engine.lastSubmissionTime = 0;
    await runTick(env);
    expect(h.report.status).toBe('pending');
  });
  it('a failed filing does not lift a pause either', async () => {
    h.submit = async () => { h.meta.engine = { ...h.meta.engine, paused: true }; throw new Error('portal down'); };
    await runTick(env);
    expect(h.meta.engine).toMatchObject({ paused: true, consecutiveFailures: 1 });
  });
  it(`after ${MAX_AUTO_PER_DAY} in 24 hours the next one waits for a person, unless a person approved it`, async () => {
    h.meta.engine = { submissionTimestamps: Array.from({ length: MAX_AUTO_PER_DAY }, () => hoursAgo(5)) };
    await runTick(env);
    expect(h.report.status).toBe('awaiting_review');
    Object.assign(h.report, { status: 'pending', approvedAt: new Date().toISOString() });
    await runTick(env);
    expect(h.report.status).toBe('submitted');
  });
  it('yesterday\'s filings do not count towards either cap', async () => {
    h.meta.engine = { submissionTimestamps: Array.from({ length: MAX_AUTO_PER_DAY }, () => hoursAgo(25)) };
    await runTick(env);
    expect(h.report.status).toBe('submitted');
  });
});

describe('the emailed approve link', () => {
  const tap = async () => worker.fetch(new Request(await actionUrl('https://w.test', 'test', 'approve', 'report-0001')), env, {} as ExecutionContext);
  it('approves a waiting report', async () => {
    h.report.status = 'awaiting_review'; h.report.review = { requestedAt: '2026-12-29T15:00:00Z' };
    expect((await tap()).status).toBe(200);
    expect(h.approved).toHaveLength(1);
  });
  it('refuses once the reporter has changed the words, or the report is already filed', async () => {
    Object.assign(h.report, { status: 'awaiting_review', review: { requestedAt: '2026-12-29T15:00:00Z' }, editedAt: '2026-12-29T15:05:00Z' });
    expect((await tap()).status).toBe(409);
    Object.assign(h.report, { status: 'submitted', editedAt: null });
    expect((await tap()).status).toBe(409);
    expect(h.approved).toHaveLength(0);
  });
});
