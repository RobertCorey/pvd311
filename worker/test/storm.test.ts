import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AuthUser } from '../src/auth';

const user = (uid: string): AuthUser => ({ uid, email: `${uid}@example.com`, emailVerified: true, name: null, provider: 'password' });
vi.mock('../src/auth', async (orig) => ({
  ...(await orig<typeof import('../src/auth')>()),
  userFromRequest: async (_env: unknown, req: Request) => { const t = (req.headers.get('authorization') ?? '').replace(/^Bearer /, ''); return t ? user(t) : null; },
}));

import { handleApi } from '../src/api';
import { DAY_MAX, _test, stormReported } from '../src/storm';
import { etDate } from '../src/quota';
import { createStore } from '../src/firestore';
import type { Env, Store } from '../src/contracts';
import { STORM_LEVELS, etDay, samePhoto, sameSpot, stormLevel, stormScore, type StormCheck, type StormReport } from '../../shared/stormPoints';

const env = {} as Env;
const NOON = '2026-12-29T17:00:00Z'; // Tue 12:00 EST, the walk's first day
const A = { lat: 41.8268, lng: -71.4025 }; // College Hill
const north = (m: number) => ({ lat: A.lat + m / 110_540, lng: A.lng });
const at = (corner: string, o: object = {}) => ({ corner, ...A, day: '2026-12-29', ...o });

/** Counts Firestore reads and writes the way it bills them. */
function memStore() {
  const walks = new Map<string, { checks: StormCheck[]; rev: string }>();
  const meta = new Map<string, any>();
  const io = { reads: 0, writes: 0 };
  let rev = 0;
  const store = {
    getStormWalk: async (uid: string) => { io.reads++; const w = walks.get(uid); return w ? structuredClone(w) : { checks: [], rev: null }; },
    saveStormWalk: async (uid: string, checks: StormCheck[], was: string | null) => {
      if ((walks.get(uid)?.rev ?? null) !== was) return false;
      io.writes++;
      walks.set(uid, { checks: structuredClone(checks), rev: String(++rev) });
      return true;
    },
    bumpStormCrew: async (day: string, person: string, n: number) => {
      io.writes++;
      const d = ((meta.get('stormCrew') ?? meta.set('stormCrew', { days: {} }).get('stormCrew')).days[`d${day.replaceAll('-', '')}`] ??= {});
      d[person] = (d[person] ?? 0) + n;
    },
    countSubmittedSince: async () => { io.reads++; return 4; },
    getMeta: async (id: string) => { io.reads++; return meta.get(id) ?? null; },
    setMeta: async (id: string, v: unknown) => { io.writes++; meta.set(id, v); },
  };
  return { store: store as unknown as Store, walks, meta, io };
}
type Mem = ReturnType<typeof memStore>;

async function checkIn(s: Mem, who: string | null, places: unknown) {
  const r = (await handleApi(new Request('https://api.test/api/storm/checkin', { method: 'POST', body: JSON.stringify({ places }), headers: who ? { authorization: `Bearer ${who}` } : {} }), env, { store: s.store }))!;
  return { status: r.status, body: await r.json() as any };
}
const mine = async (s: Mem, who: string) => (await (await handleApi(new Request('https://api.test/api/storm/me', { headers: { authorization: `Bearer ${who}` } }), env, { store: s.store }))!.json() as any).checks as StormCheck[];

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOON)); _test.forgetCrew(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('POST /api/storm/checkin', () => {
  it('one tap: 1 read, 2 writes, and only the corner, the day and the time are kept', async () => {
    const s = memStore();
    const kept = { corner: 'c-101', lat: 41.8268, lng: -71.4025, day: '2026-12-29', at: '2026-12-29T17:00:00.000Z' };
    expect(await checkIn(s, 'ann', [{ ...at('c-101'), lat: 41.826812, lng: -71.402549, note: 'dropped' }])).toEqual({ status: 200, body: { checks: [kept] } });
    expect(s.io).toEqual({ reads: 1, writes: 2 });
    expect(s.walks.get('ann')!.checks).toEqual([kept]);
    expect(await mine(s, 'ann')).toEqual([kept]);
  });

  it('an hour\'s walk at once, after signing in: in order, a corner once a day, and sending it again writes nothing', async () => {
    const s = memStore(), walk = [at('a'), at('b'), at('a'), at('c')];
    const { body } = await checkIn(s, 'ann', walk);
    expect(body.checks.map((c: StormCheck) => c.corner)).toEqual(['a', 'b', 'c']);
    expect(new Set(body.checks.map((c: StormCheck) => c.at)).size).toBe(3);
    expect(stormScore({ checks: body.checks, reports: [] }).points).toBe(15);
    const io = { ...s.io };
    expect((await checkIn(s, 'ann', walk)).body).toEqual(body); // a retry after a lost answer
    expect(s.io).toEqual({ reads: io.reads + 1, writes: io.writes });
    vi.setSystemTime(new Date('2026-12-30T17:00:00Z'));
    expect((await checkIn(s, 'ann', [at('a', { day: '2026-12-30' })])).body.checks).toHaveLength(4); // a new day
  });

  it('two phones at the same moment: nothing is lost', async () => {
    const s = memStore();
    expect((await Promise.all(['a', 'b', 'c', 'd'].map((c) => checkIn(s, 'ann', [at(c)])))).map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect((await mine(s, 'ann')).map((c) => c.corner).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('only during the walk and the Monday after, for a day that has come; /me stays open after it', async () => {
    const s = memStore();
    for (const day of ['2026-12-28', '2026-12-30', 'today', undefined]) expect(await checkIn(s, 'ann', [at('a', { day })])).toMatchObject({ status: 400, body: { error: 'invalid_place' } });
    vi.setSystemTime(new Date('2027-01-04T15:00:00Z'));
    expect((await checkIn(s, 'ann', [at('a', { day: '2027-01-03' })])).status).toBe(200);
    expect((await checkIn(s, 'ann', [at('a', { day: '2027-01-04' })])).status).toBe(400);
    for (const t of ['2026-12-29T11:59:59Z', '2027-01-05T05:00:00Z']) {
      vi.setSystemTime(new Date(t));
      expect(await checkIn(s, 'ann', [at('b')])).toMatchObject({ status: 403, body: { error: 'storm_closed' } });
    }
    expect(await mine(s, 'ann')).toHaveLength(1);
  });

  it('needs an account and real places in the city, all of them or none', async () => {
    const s = memStore();
    expect(await checkIn(s, null, [at('a')])).toMatchObject({ status: 401, body: { error: 'unauthenticated' } });
    for (const places of [undefined, [], 'a', Array(201).fill(at('a'))]) expect(await checkIn(s, 'ann', places)).toMatchObject({ status: 400, body: { error: 'invalid_places' } });
    for (const o of [{ corner: '' }, { corner: 'x'.repeat(25) }, { corner: 'a b' }, { corner: null }, { lat: '41.8' }, { lat: null }, { lat: 41.7, lng: -71.45 }]) {
      expect(await checkIn(s, 'ann', [at('ok'), at('a', o)])).toMatchObject({ status: 400, body: { error: 'invalid_place' } });
    }
    expect(await checkIn(s, 'ann', [null])).toMatchObject({ status: 400 });
    expect(s.io).toEqual({ reads: 0, writes: 0 });
  });

  it('takes every corner on the game\'s own map', async () => {
    const spots = JSON.parse(readFileSync(new URL('../../app/public/storm/spots.json', import.meta.url), 'utf8')) as { id: string; lat: number; lng: number }[];
    const places = spots.map(({ id, lat, lng }) => ({ corner: id, lat, lng, day: '2026-12-29' }));
    for (let i = 0; i < places.length; i += 150) expect((await checkIn(memStore(), 'ann', places.slice(i, i + 150))).status).toBe(200);
  });

  it('a day has room for far more corners than anyone walks, and no more', async () => {
    const s = memStore();
    const { body } = await checkIn(s, 'ann', Array.from({ length: DAY_MAX + 5 }, (_, i) => at(`c${i}`)));
    expect(body.checks).toHaveLength(DAY_MAX);
  });
});

describe('GET /api/storm/crew', () => {
  const crew = async (s: Mem) => { const r = (await handleApi(new Request('https://api.test/api/storm/crew'), env, { store: s.store }))!; return { status: r.status, text: await r.text() }; };

  it('counts people and check-ins for the whole city, once per person a day, and never says who or where', async () => {
    const s = memStore();
    await checkIn(s, 'ann', [at('a'), at('b')]); await checkIn(s, 'bob', [at('a')]);
    const { status, text } = await crew(s);
    expect(status).toBe(200); // no account needed
    expect(JSON.parse(text)).toEqual({ day: '2026-12-29', today: 2, yesterday: 0, people: 2, clears: 3, sent: 4 });
    vi.setSystemTime(new Date('2026-12-30T17:00:00Z'));
    expect(JSON.parse((await crew(s)).text)).toMatchObject({ today: 0, yesterday: 2, people: 2 });
  });

  it('is read once a minute, and a count that fails does not cost anyone their check-in', async () => {
    const s = memStore();
    await crew(s); await crew(s);
    expect(s.io.reads).toBe(2);
    s.store.bumpStormCrew = async () => { throw new Error('down'); };
    expect((await checkIn(s, 'ann', [at('a')])).body.checks).toHaveLength(1);
  });

  it('a storm report puts its reporter on the crew; another kind, or one before the start, does not', async () => {
    const s = memStore();
    await stormReported(s.store, 'dee', 'tree', Date.now());
    await stormReported(s.store, 'eve', 'parking', Date.now());
    await stormReported(s.store, 'fay', 'tree', Date.parse('2026-12-29T11:00:00Z'));
    expect(JSON.parse((await crew(s)).text)).toMatchObject({ today: 1, people: 1, clears: 0 });
  });
});

describe('Firestore requests (firestore.ts)', () => {
  it('a save is one atomic commit with its precondition; a conflict is false, any other failure throws', async () => {
    const { privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const pem = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
    let reply = () => Response.json({ writeResults: [{ transformResults: [{ integerValue: '5' }, { integerValue: '2' }, { integerValue: '1' }] }] });
    let sent: any;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('oauth2')) return Response.json({ access_token: 't', expires_in: 3600 });
      expect(url).toMatch(/documents:commit$/);
      sent = JSON.parse(String(init.body));
      return reply();
    }));
    const store = createStore({ FIREBASE_PROJECT_ID: 'p', FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'a@b', private_key: pem }) } as Env);
    expect(await store.bumpMeta('authcode_x', ['tries', 'd20261229'])).toEqual([5, 2, 1]);
    expect(sent.writes).toMatchObject([{ updateMask: { fieldPaths: [] } /* without it the commit would empty the document */, updateTransforms: [{ fieldPath: 'tries', increment: { integerValue: '1' } }, { fieldPath: 'd20261229', increment: { integerValue: '1' } }] }]);
    await store.bumpStormCrew('2026-12-29', 'hann', 0);
    expect(sent.writes).toMatchObject([{ updateMask: { fieldPaths: [] }, updateTransforms: [{ fieldPath: 'days.d20261229.hann', increment: { integerValue: '0' } }] }]);
    expect(await store.saveStormWalk('ann', [], 'rev1')).toBe(true);
    expect(sent.writes.map((w: any) => [w.update.name.split('/').slice(-2).join('/'), w.currentDocument])).toEqual([['stormWalks/ann', { updateTime: 'rev1' }]]);
    for (const status of ['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'ABORTED']) {
      reply = () => Response.json({ error: { status } }, { status: 409 });
      expect(await store.saveStormWalk('ann', [], null)).toBe(false);
    }
    reply = () => Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
    await expect(store.saveStormWalk('ann', [], null)).rejects.toThrow('429');
  });
});

describe('shared/stormPoints.ts', () => {
  const c = (corner = 'a', o: Partial<StormCheck> = {}): StormCheck => ({ corner, ...A, day: '2026-12-29', at: '2026-12-29T17:00:00.000Z', ...o });
  const r = (o: Partial<StormReport>): StormReport => ({ ...A, createdAt: '2026-12-29T18:00:00.000Z', status: 'sent', ...o });
  const score = (checks: StormCheck[], reports: StormReport[] = []) => stormScore({ checks, reports }).points;

  it('a check-in is 5, a problem is 20, and both count on one corner', () => {
    expect(score([c()])).toBe(5);
    expect(score([], [r({})])).toBe(20);
    expect(score([c()], [r({})])).toBe(25);
    expect(score([c(), c('a', { day: '2026-12-30' })], [r({})])).toBe(30);
  });
  it('a report counts from the moment it is sent, until it is called junk or turned down, and only one made during the walk', () => {
    for (const status of ['received', 'sending', 'needs_attention', 'sent']) expect(score([c()], [r({ status, junk: null })])).toBe(25);
    for (const junk of ['photo', 'spam', 'abuse']) expect(score([c()], [r({ status: 'received', junk })])).toBe(5);
    expect(score([c()], [r({ status: 'rejected', notFiled: { code: 'reviewed' } })])).toBe(5);
    expect(score([c()], [r({ status: 'rejected', notFiled: { code: 'duplicate' } })])).toBe(25); // someone told the city first: still a real find
    // Taken back, then a real one from the same spot.
    expect(score([], [r({ status: 'received', junk: 'photo' }), r({ status: 'received', createdAt: '2026-12-29T18:10:00.000Z' })])).toBe(20);
    expect(stormScore({ checks: [], reports: [r({ status: 'received' }), r({ createdAt: '2026-12-29T19:00:00.000Z' })] })).toMatchObject({ points: 20, problems: 1 });
    expect(score([], [r({ createdAt: '2026-12-28T18:00:00.000Z' }), r({ createdAt: null })])).toBe(0);
  });
  it('one score per place and day, whatever the order or repeats; no cap', () => {
    expect(score([c(), c('a', { at: 'x' }), c('b', north(10))])).toBe(10);
    expect(score([], [r({}), r({ createdAt: '2026-12-29T19:00:00.000Z' })])).toBe(20);
    expect(score([], [r({ lat: null, lng: null }), r({ lat: null, lng: null })])).toBe(40); // no place to compare
    expect(score(Array.from({ length: 200 }, (_, i) => c(`c${i}`)))).toBe(1000);
    // Sent from the phone, on the server's list or not yet: 20, never twice for one place.
    const f = { corner: null, lat: 41.82, lng: -71.41, day: '2026-12-29' }, found = (o: Parameters<typeof stormScore>[0]) => stormScore({ ...o, found: [f, f] }).points;
    expect(found({ checks: [], reports: [] })).toBe(20);
    expect(found({ checks: [], reports: [r({ lat: f.lat, lng: f.lng })] })).toBe(20);
    // Another kind of thing on the same corner counts by itself.
    expect(stormScore({ checks: [c('a', { lat: f.lat, lng: f.lng })], reports: [], found: [{ ...f, what: 'pothole' }, { ...f, what: 'pothole' }, { ...f, what: 'storm_drain_damaged' }, { ...f, what: 'storm_drain' }] }).points).toBe(45);
  });
  it('places and photos', () => {
    expect(sameSpot({ corner: 'a', ...A }, { corner: null, ...north(39) })).toBe(true);
    expect(sameSpot({ corner: 'a', lat: null, lng: null }, { corner: null, ...A })).toBe(false);
    expect(samePhoto('f0e1d2c3b4a59687', 'F0E1D2C3B4A59688')).toBe(true);  // 4 bits
    expect(samePhoto('f0e1d2c3b4a59687', 'f0e1d2c3b4a59678')).toBe(false); // 8 bits
    expect(samePhoto('0000000000000000', '0000000000000001')).toBe(false); // two black frames
    expect(samePhoto(null, 'f0e1d2c3b4a59687')).toBe(false);
  });
  it('levels, and the same New York day as the quota', () => {
    expect(stormLevel(0)).toEqual({ level: null, next: STORM_LEVELS[0] });
    expect(stormLevel(30).level).toBe(STORM_LEVELS[1]);
    expect(stormLevel(9999)).toEqual({ level: STORM_LEVELS[4], next: null });
    for (const t of ['2026-12-30T04:59:59Z', '2026-12-30T05:00:00Z', '2026-07-01T03:59:00Z']) expect(etDay(Date.parse(t))).toBe(etDate(Date.parse(t)));
  });
});
