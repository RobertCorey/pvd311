import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleAdmin } from '../src/adminapi';
import { WATCH_TTL_MS, _test, stormWatch, watchPage } from '../src/stormwatch';
import type { Env, ReportDoc, Store } from '../src/contracts';

const NOW = Date.parse('2026-12-30T17:00:00Z'); // Wed noon, the event's second day
const env = { ADMIN_EMAILS: 'rob@example.com' } as unknown as Env;
const check = (corner: string, at: string) => ({ corner, lat: 41.8268, lng: -71.4025, day: at.slice(0, 10), at }); // College Hill
const report = (id: string, ownerUid: string, o: object = {}) => ({ id, ownerUid, category: 'tree', address: '1 Hope St', lat: 41.83, lng: -71.4, photo: 'https://x.test/p.jpg', timestamp: { seconds: Date.parse('2026-12-30T16:30:00Z') / 1000 }, status: 'pending', ...o }) as unknown as ReportDoc;

function fake(o: { walks?: { uid: string; checks: ReturnType<typeof check>[]; patrols?: object[] }[]; reports?: ReportDoc[]; users?: Record<string, object> } = {}) {
  return {
    listStormWalks: vi.fn(async () => (o.walks ?? []).map((w) => ({ patrols: [], drains: [], ...w }))), listReports: vi.fn(async () => o.reports ?? []),
    getUser: vi.fn(async (uid: string) => o.users?.[uid] ?? null),
  } as unknown as Store & { listStormWalks: ReturnType<typeof vi.fn>; getUser: ReturnType<typeof vi.fn>; listReports: ReturnType<typeof vi.fn> };
}
beforeEach(() => _test.forget());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('storm watch: players', () => {
  it('puts check-ins and reports together, last active first, with the game score', async () => {
    const s = fake({
      walks: [{ uid: 'g1', checks: [check('a', '2026-12-29T14:00:00.000Z'), check('b', '2026-12-29T14:10:00.000Z')] }, { uid: 'rob', checks: [check('a', '2026-12-29T15:00:00.000Z')] }],
      reports: [report('r1', 'g1', { status: 'submitted', portalCaseId: 'PVD2026-1', statusUpdatedAt: '2026-12-30T16:35:00.000Z' }), report('r2', 'other', { category: 'missed_trash' })],
      users: { g1: { email: null, provider: 'anonymous' }, rob: { email: 'Rob@example.com' }, other: { email: 'o@example.com' } },
    });
    const w = await stormWatch(env, s, NOW);
    expect(w.players.map((p) => [p.uid, p.guest, p.you, p.points])).toEqual([['g1', 1, false, 30], ['rob', null, true, 5]]); // a trash report alone is not playing
    expect(w.players[0]).toMatchObject({ first: '2026-12-29T14:00:00.000Z', last: '2026-12-30T16:30:00.000Z' });
    expect(w.players[0].reports[0]).toMatchObject({ id: 'r1', status: 'submitted', portalCaseId: 'PVD2026-1', filedAt: '2026-12-30T16:35:00.000Z' });
    expect(w.players[1].hood).toBe('College Hill');
    expect(w.page).toBeNull(); // no analytics token here
  });

  it('a patrol makes someone a player, with no place to show', async () => {
    const s = fake({ walks: [{ uid: 'g1', checks: [], patrols: [{ id: 'patrol-1', minutes: 40, day: '2026-12-30', at: '2026-12-30T15:00:00.000Z' }] }], users: { g1: { email: null } } });
    expect((await stormWatch(env, s, NOW)).players[0]).toMatchObject({ uid: 'g1', points: 40, hood: null, last: '2026-12-30T15:00:00.000Z', patrols: [{ minutes: 40 }] });
  });

  it('takes the points back for junk, leaves out a claimed guest and keeps the other numbers', async () => {
    const s = fake({
      walks: [{ uid: 'was', checks: [check('a', '2026-12-29T13:00:00.000Z')] }, { uid: 'g2', checks: [check('a', '2026-12-29T14:00:00.000Z')] }],
      reports: [report('r1', 'g2', { status: 'awaiting_review', aiJunk: 'photo' })],
      users: { was: { email: null, claimedBy: 'acct' }, g2: { email: null } },
    });
    expect((await stormWatch(env, s, NOW)).players.map((p) => [p.uid, p.guest, p.points])).toEqual([['g2', 2, 5]]);
  });

  it('builds once a minute, and tries again at once after a failed read', async () => {
    const s = fake({ walks: [{ uid: 'g1', checks: [check('a', '2026-12-29T14:00:00.000Z')] }] });
    s.listStormWalks.mockRejectedValueOnce(new Error('down'));
    await expect(stormWatch(env, s, NOW)).rejects.toThrow('down');
    await Promise.all([stormWatch(env, s, NOW + 1), stormWatch(env, s, NOW + 2)]);
    expect(s.listStormWalks).toHaveBeenCalledTimes(2);
    await stormWatch(env, s, NOW + 1 + WATCH_TTL_MS);
    expect(s.listStormWalks).toHaveBeenCalledTimes(3);
    expect(s.getUser).toHaveBeenCalledTimes(1);
  });
});

describe('storm watch: the page', () => {
  const an = { ...env, CF_ACCOUNT_ID: 'a', CF_ANALYTICS_TOKEN: 't' } as unknown as Env;
  const s = (iso: string) => String(Date.parse(iso) / 1000);
  it('counts a visitor once and says where they first came from', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, i: { body: string }) => Response.json({ data: i.body.includes('GROUP BY')
      ? [
        { visitor: 'v1', source: 'reddit_open', ref: '', device: 'mobile', first: s('2026-12-29T14:00:00Z'), last: s('2026-12-29T14:05:00Z') },
        { visitor: 'v2', source: '', ref: 'www.reddit.com', device: 'desktop', first: s('2026-12-29T15:00:00Z'), last: s('2026-12-29T15:00:00Z') },
        { visitor: 'v1', source: '', ref: '', device: 'mobile', first: s('2026-12-30T16:55:00Z'), last: s('2026-12-30T16:58:00Z') },
      ] : [{ at: s('2026-12-30T16:56:00Z'), event: 'storm_roll', meta: '' }] })));
    const p = (await watchPage(an, NOW))!;
    expect([p.now, p.today, p.total]).toEqual([1, 1, 2]);
    expect(p.arrivals).toEqual([{ at: '2026-12-29T15:00:00.000Z', source: 'www.reddit.com', device: 'desktop' }, { at: '2026-12-29T14:00:00.000Z', source: 'reddit_open', device: 'mobile' }]);
    expect(p.acts).toEqual([{ at: '2026-12-30T16:56:00.000Z', event: 'storm_roll', meta: '' }]);
  });
  it('still shows the players when the analytics fail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 500 })));
    const w = await stormWatch(an, fake({ walks: [{ uid: 'g1', checks: [check('a', '2026-12-29T14:00:00.000Z')] }] }), NOW);
    expect(w.page).toBeNull();
    expect(w.players).toHaveLength(1);
  });
});

it('GET /api/admin/storm is for the admin only', async () => {
  const req = new Request('https://api.test/api/admin/storm'), url = new URL(req.url);
  const rob = { uid: 'rob', email: 'rob@example.com', emailVerified: true, name: null, provider: 'google.com' };
  expect((await handleAdmin(req, url, env, fake(), null)).status).toBe(401);
  expect((await handleAdmin(req, url, env, fake(), { ...rob, email: 'x@example.com' })).status).toBe(403);
  expect((await handleAdmin(req, url, env, fake(), { ...rob, provider: 'anonymous', email: null as unknown as string })).status).toBe(403);
  const ok = await handleAdmin(req, url, env, fake(), rob);
  expect([ok.status, ok.headers.get('cache-control')]).toEqual([200, 'no-store']);
});
