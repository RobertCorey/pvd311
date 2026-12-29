import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../src/auth';

// Guests (guest.ts), through handleApi with the token check swapped for a table: `g1`… are anonymous logins.
const who = (t: string): AuthUser | null => (/^g\d+$/.test(t) ? { uid: `guest_${t}`, email: null, emailVerified: false, name: null, provider: 'anonymous' }
  : t === 'ann' || t === 'bob' ? { uid: `uid_${t}`, email: `${t}@example.com`, emailVerified: true, name: null, provider: 'google.com' } : null);
vi.mock('../src/auth', async (orig) => ({
  ...(await orig<typeof import('../src/auth')>()),
  userFromRequest: async (_env: unknown, req: Request) => who((req.headers.get('authorization') ?? '').replace(/^Bearer /, '')),
  verifyIdToken: async (_env: unknown, t: string) => who(t),
}));

import { handleApi } from '../src/api';
import type { ReportDoc, Store, UserDoc } from '../src/contracts';
import { GUESTS_PER_NETWORK, STORM_GUESTS_PER_NETWORK, _test } from '../src/guest';
import { accountStanding } from '../src/me';
import { network } from '../src/quota';

const NOON = '2026-12-29T17:00:00Z';
function mem() {
  const meta = new Map<string, any>(), users = new Map<string, UserDoc>(), reports = new Map<string, ReportDoc>(), walks = new Map<string, any>();
  let rev = 0;
  const store = {
    getMeta: async (id: string) => structuredClone(meta.get(id) ?? null),
    setMeta: async (id: string, v: object) => { meta.set(id, { ...meta.get(id), ...structuredClone(v) }); },
    getUser: vi.fn(async (uid: string) => structuredClone(users.get(uid) ?? null)),
    patchUser: async (uid: string, f: object) => { users.set(uid, { ...users.get(uid), ...f } as UserDoc); },
    findByClientId: async (c: string) => [...reports.values()].find((r) => r.clientId === c) ?? null,
    patchReport: async (id: string, f: object) => { reports.set(id, { ...reports.get(id), id, ...f } as ReportDoc); },
    findReportsByOwner: async (uid: string) => [...reports.values()].filter((r) => r.ownerUid === uid),
    getStormWalk: async (uid: string) => structuredClone(walks.get(uid) ?? { checks: [], patrols: [], drains: [], rev: null }),
    saveStormWalk: async (uid: string, walk: object, was: string | null) => { if ((walks.get(uid)?.rev ?? null) !== was) return false; walks.set(uid, { ...walk, rev: String(++rev) }); return true; },
    bumpStormCrew: async () => {}, addEvent: async () => {},
  };
  return { store: store as unknown as Store, meta, users, reports, walks };
}
type Mem = ReturnType<typeof mem>;
const mails: { to: string; subject: string }[] = [];
const mailer = { sendTo: async (to: string, subject: string) => { mails.push({ to, subject }); } } as any;
async function call(s: Mem, as: string, path: string, body?: object | FormData, ip = '203.0.113.7') {
  const r = (await handleApi(new Request(`https://api.test${path}`, { method: body ? 'POST' : 'GET', body: body instanceof FormData ? body : body && JSON.stringify(body), headers: { authorization: `Bearer ${as}`, 'cf-connecting-ip': ip } }), { APP_BASE_URL: 'https://fixmypvd.org' } as any, { store: s.store, mailer }))!;
  return { status: r.status, body: (await r.json()) as any };
}
let n = 0;
const report = (s: Mem, as: string, clientId = `c${++n}`, ip?: string) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ clientId, category: 'missed_trash', address: '25 Dorrance St', description: 'bins not collected' })) f.set(k, v);
  return call(s, as, '/api/report', f, ip);
};
const place = (corner: string) => ({ corner, lat: 41.8268, lng: -71.4025, day: '2026-12-29' });

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOON)); _test.forget(); mails.length = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('a guest', () => {
  it('checks in and reports without an address, on the same quota as anyone', async () => {
    const s = mem();
    expect((await call(s, 'g1', '/api/storm/checkin', { places: [place('a')] })).body.checks).toHaveLength(1);
    const r = await report(s, 'g1');
    expect(r.status).toBe(201);
    expect(s.reports.get(r.body.id)).toMatchObject({ ownerUid: 'guest_g1', reporterEmail: null, status: 'pending' });
    expect((await report(s, 'g1')).body).toMatchObject({ error: 'rate_limited', reason: 'gap' });
    expect((await call(s, 'g1', '/api/me')).body.quota.dayUsed).toBe(1);
  });

  it('is never an admin, and a stranger with no login still gets nothing', async () => {
    const s = mem();
    expect((await call(s, 'g1', '/api/admin/overview')).status).toBeGreaterThanOrEqual(401);
    expect((await report(s, 'nobody')).body.error).toBe('auth_required');
  });

  it.each([['during the event', NOON, STORM_GUESTS_PER_NETWORK], ['otherwise', '2027-02-01T17:00:00Z', GUESTS_PER_NETWORK]])('new guests run out per network %s, an IPv6 phone changing address included; the ones already in go on', async (_when, at, max) => {
    vi.setSystemTime(new Date(at));
    const s = mem();
    for (let i = 1; i <= max; i++) expect((await call(s, `g${i}`, '/api/me', undefined, `2600:1:2:3::${i}`)).status).toBe(200);
    expect(await call(s, 'g998', '/api/me', undefined, '2600:1:2:3:ffff::9')).toMatchObject({ status: 429, body: { error: 'guest_limit' } });
    expect((await report(s, 'g998', 'x', '2600:1:2:3::5')).status).toBe(429);
    expect(s.users.has('guest_g998')).toBe(false);
    expect((await call(s, 'g998', '/api/me', undefined, '2600:1:2:4::1')).status).toBe(200);
    _test.forget();
    expect((await call(s, 'g1', '/api/me', undefined, '2600:1:2:3::1')).status).toBe(200);
  });

  it('never outgrows the check for reports that look off', async () => {
    const s = mem();
    for (const uid of ['guest_g1', 'uid_ann']) {
      s.users.set(uid, { uid, provider: uid === 'uid_ann' ? 'google.com' : 'anonymous' } as UserDoc);
      for (let i = 0; i < 3; i++) s.reports.set(`${uid}${i}`, { id: `${uid}${i}`, ownerUid: uid, status: 'submitted' } as ReportDoc);
    }
    expect(await accountStanding(s.store, 'uid_ann', 3)).toBe('trusted');
    expect(await accountStanding(s.store, 'guest_g1', 3)).toBe('new');
  });
});

describe('POST /api/me/claim', () => {
  it("moves the guest's reports, patrols, corners and quota to the account, once", async () => {
    const s = mem();
    await call(s, 'ann', '/api/storm/checkin', { places: [place('a')] });
    await call(s, 'g1', '/api/storm/checkin', { places: [place('a'), place('b')] });
    await call(s, 'g1', '/api/storm/patrol', { patrols: [{ id: 'patrol-1', minutes: 40, day: '2026-12-29' }] });
    const id = (await report(s, 'g1', 'mine')).body.id;
    for (let i = 0; i < 2; i++) expect(await call(s, 'ann', '/api/me/claim', { guestToken: 'g1' })).toEqual({ status: 200, body: { reports: i ? 0 : 1 } });
    expect(s.reports.get(id)).toMatchObject({ ownerUid: 'uid_ann', reporterEmail: 'ann@example.com', quotaSlot: { key: 'u_ann@example.com' } });
    const { checks, patrols } = (await call(s, 'ann', '/api/storm/me')).body;
    expect(checks.map((c: any) => c.corner).sort()).toEqual(['a', 'b']);
    expect(patrols.map((p: any) => p.minutes)).toEqual([40]);
    expect(new Set(checks.map((c: any) => c.at)).size).toBe(2);
    expect((await call(s, 'ann', '/api/me')).body.quota.dayUsed).toBe(1);
    // The phone's retry of that same report, now as the account, is not filed twice.
    expect((await report(s, 'ann', 'mine')).body).toMatchObject({ id, idempotent: true });
  });

  it('ends the guest, and nobody else can claim it', async () => {
    const s = mem();
    await call(s, 'g1', '/api/me');
    await call(s, 'ann', '/api/me/claim', { guestToken: 'g1' });
    expect((await report(s, 'g1')).status).toBe(401);
    _test.forget();
    expect((await call(s, 'g1', '/api/storm/me')).status).toBe(401);
    expect((await call(s, 'bob', '/api/me/claim', { guestToken: 'g1' })).status).toBe(409);
  });

  it('refuses a guest claiming, and a token that is not a guest', async () => {
    const s = mem();
    expect((await call(s, 'g1', '/api/me/claim', { guestToken: 'g2' })).status).toBe(401);
    expect((await call(s, 'ann', '/api/me/claim', { guestToken: 'bob' })).status).toBe(400);
    expect((await call(s, 'ann', '/api/me/claim', { guestToken: 'g7' })).body).toEqual({ reports: 0 });
  });

  it('mails the question the city asked while there was no address', async () => {
    const s = mem();
    await call(s, 'g1', '/api/me');
    s.reports.set('r1', { id: 'r1', ownerUid: 'guest_g1', category: 'missed_trash', address: 'x', status: 'submitted', portalCaseId: 'PVD2026-1', cityAsks: [{ id: 'a', at: NOON, text: 'Which side?', source: 'email', notifiedAt: null, answers: [] }] } as unknown as ReportDoc);
    await call(s, 'ann', '/api/me/claim', { guestToken: 'g1' });
    await call(s, 'ann', '/api/me/claim', { guestToken: 'g1' });
    expect(mails).toEqual([{ to: 'ann@example.com', subject: 'The city needs more information about your report (PVD2026-1)' }]);
  });
});

it('network: an IPv4 address is itself, an IPv6 one is its /64', () => {
  expect(network('203.0.113.7')).toBe('203.0.113.7');
  expect(network('2600:1:2:3:4:5:6:7')).toBe('2600:1:2:3::');
  expect(network('2600:0001::7')).toBe('2600:1:0:0::');
});
