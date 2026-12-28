import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AuthUser } from '../src/auth';

const user = (uid: string): AuthUser => ({ uid, email: `${uid}@example.com`, emailVerified: true, name: null, provider: 'password' });
vi.mock('../src/auth', async (orig) => ({
  ...(await orig<typeof import('../src/auth')>()),
  userFromRequest: async (_env: unknown, req: Request) => { const t = (req.headers.get('authorization') ?? '').replace(/^Bearer /, ''); return t ? user(t) : null; },
}));

import { handleApi } from '../src/api';
import { LIMITS, STORM_AI_MODEL, _test, stormReported } from '../src/storm';
import { etDate } from '../src/quota';
import { aiJson } from '../src/ai';
import { createStore } from '../src/firestore';
import type { Env, Store, StoredCheck } from '../src/contracts';
import { STORM_LEVELS, etDay, samePhoto, sameSpot, stormLevel, stormScore, type StormCheck, type StormReport } from '../../shared/stormPoints';

const env = { ANTHROPIC_API_KEY: 'test' } as Env;
const NOON = '2026-12-29T17:00:00Z'; // Tue 12:00 EST, the walk's first day
const A = { lat: 41.8268, lng: -71.4025 }; // College Hill
const north = (m: number) => ({ lat: A.lat + m / 110_540, lng: A.lng });

/** Counts Firestore reads and writes the way it bills them. */
function memStore() {
  const walks = new Map<string, { checks: StoredCheck[]; rev: string }>();
  const photos = new Set<string>();
  const days = new Map<string, { total: number; ips: Record<string, number>; people: Record<string, number> }>();
  const meta = new Map<string, any>();
  const io = { reads: 0, writes: 0 };
  let rev = 0;
  const store = {
    getStormWalk: async (uid: string) => { io.reads++; const w = walks.get(uid); return w ? structuredClone(w) : { checks: [], rev: null }; },
    saveStormWalk: async (uid: string, checks: StoredCheck[], at: string | null, claim: string | null) => {
      if ((walks.get(uid)?.rev ?? null) !== at || (claim && photos.has(claim))) return false;
      io.writes += claim ? 2 : 1;
      walks.set(uid, { checks: structuredClone(checks), rev: String(++rev) });
      if (claim) photos.add(claim);
      return true;
    },
    stormPhotoTaken: async (sha: string) => { io.reads++; return photos.has(sha); },
    bumpStormDay: async (day: string, ip: string, person: string, n: number) => {
      io.writes++;
      const d = days.get(day) ?? { total: 0, ips: {}, people: {} }; days.set(day, d);
      d.total += n; d.ips[ip] = (d.ips[ip] ?? 0) + n; d.people[person] = (d.people[person] ?? 0) + n;
      return { total: d.total, ip: d.ips[ip], person: d.people[person] };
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
  return { store: store as unknown as Store, walks, photos, days, meta, io };
}
type Mem = ReturnType<typeof memStore>;

const ai = vi.fn();
const verdict = (v: string, problem: string | null = null, stop_reason = 'end_turn', kind: string | null = v === 'problem' ? 'storm_drain' : null) => ai.mockImplementation(async () => Response.json({
  id: 'm', type: 'message', role: 'assistant', model: STORM_AI_MODEL, stop_reason, content: [{ type: 'text', text: JSON.stringify({ verdict: v, kind, problem }) }], usage: { input_tokens: 1, output_tokens: 1 },
}));
let n = 0;
/** A different little "JPEG" each time, unless given its bytes. */
const jpeg = (id = ++n) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, id >> 8, id & 255]);

async function check(s: Mem, who: string | null, fields: Record<string, string | number> = A, o: { photo?: Uint8Array | null; ip?: string; env?: Env } = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  if (o.photo !== null) fd.set('photo', new File([o.photo ?? jpeg()], 'p.jpg', { type: 'image/jpeg' }));
  const r = (await handleApi(new Request('https://api.test/api/storm/check', { method: 'POST', body: fd, headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), 'cf-connecting-ip': o.ip ?? '203.0.113.7' } }), o.env ?? env, { store: s.store }))!;
  return { status: r.status, body: await r.json() as any, headers: r.headers };
}
const mine = async (s: Mem, who: string) => (await (await handleApi(new Request('https://api.test/api/storm/me', { headers: { authorization: `Bearer ${who}` } }), env, { store: s.store }))!.json() as any).checks as StormCheck[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOON));
  _test.full.clear(); _test.forgetCrew(); ai.mockReset(); verdict('clear'); vi.stubGlobal('fetch', ai);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('POST /api/storm/check', () => {
  it('an all clear: 10 points, 1 read and 4 writes, and only the place, day, verdict and fingerprints are kept', async () => {
    const s = memStore();
    const r = await check(s, 'ann', { corner: 'c-101', lat: 41.826812, lng: -71.402549, dhash: 'F0E1D2C3B4A59687' });
    expect(r.status).toBe(200);
    const kept = { corner: 'c-101', lat: 41.8268, lng: -71.4025, day: '2026-12-29', verdict: 'clear', at: '2026-12-29T17:00:00.000Z' };
    expect(r.body).toEqual({ verdict: 'clear', kind: null, problem: null, points: 10, reason: null, check: kept });
    expect(s.io).toEqual({ reads: 1, writes: 4 });
    expect(s.walks.get('ann')!.checks).toEqual([{ ...kept, sha: expect.stringMatching(/^[0-9a-f]{64}$/), dhash: 'f0e1d2c3b4a59687' }]);
    expect(await mine(s, 'ann')).toEqual([kept]); // no fingerprints on the wire
    expect(s.io.reads).toBe(2);
    const sent = JSON.parse(String(ai.mock.calls[0][1].body));
    expect(sent.model).toBe(STORM_AI_MODEL);
    expect(sent.messages[0].content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: expect.any(String) } }]);
    expect(JSON.stringify(sent)).not.toContain('41.82'); // the AI gets the picture, not the place
  });

  it.each(['problem', 'not_a_street', 'unclear_photo', 'refused'])('%s: no points, fewer writes, and the place can still be scored', async (v) => {
    const s = memStore();
    verdict(v, 'Leaves cover the grate');
    const r = await check(s, 'ann');
    expect(r.body).toMatchObject({ verdict: v, points: 0, reason: null, problem: v === 'problem' ? 'Leaves cover the grate' : null });
    expect(s.io).toEqual({ reads: 1, writes: v === 'problem' ? 3 : 2 }); // a blocked drain: they were out
    verdict('clear');
    expect((await check(s, 'ann')).body.points).toBe(10);
  });

  it('says which kind of problem it saw; one it has no name for is other', async () => {
    const s = memStore();
    verdict('problem', 'A tree across the sidewalk', 'end_turn', 'tree');
    expect((await check(s, 'ann')).body).toMatchObject({ verdict: 'problem', kind: 'tree', problem: 'A tree across the sidewalk' });
    verdict('problem', 'A wire on the ground', 'end_turn', 'wire');
    expect((await check(s, 'ann')).body.kind).toBe('wire');
    verdict('problem', null, 'end_turn', 'asteroid');
    expect((await check(s, 'ann')).body.kind).toBe('other');
    verdict('clear', null, 'end_turn', 'tree');
    expect((await check(s, 'ann')).body).toMatchObject({ verdict: 'clear', kind: null });
  });

  it('only while the walk is on, and the Monday after; /me stays open after it', async () => {
    const s = memStore();
    await check(s, 'ann');
    for (const t of ['2026-12-29T11:59:59Z', '2027-01-05T05:00:00Z']) {
      vi.setSystemTime(new Date(t));
      expect(await check(s, 'ann')).toMatchObject({ status: 403, body: { error: 'storm_closed' } });
    }
    expect(await mine(s, 'ann')).toHaveLength(1);
    expect(ai).toHaveBeenCalledTimes(1);
  });

  it('needs an account, a place in the city and a JPEG of at most 400 KB', async () => {
    const s = memStore();
    expect(await check(s, null)).toMatchObject({ status: 401, body: { error: 'unauthenticated' } });
    const bad = async (error: string, f: Record<string, string | number>, photo?: Uint8Array | null) =>
      expect(await check(s, 'ann', f, { photo })).toMatchObject({ status: 400, body: { error } });
    await bad('place_required', {});
    await bad('lat_lng_pair', { lat: 41.82 });
    await bad('invalid_coords', { lat: 'x', lng: 'y' });
    await bad('outside_providence', { lat: 41.7, lng: -71.45 });
    await bad('invalid_corner', { corner: 'x'.repeat(25) });
    await bad('invalid_dhash', { ...A, dhash: 'zz' });
    await bad('photo_required', A, null);
    await bad('invalid_photo', A, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const big = new Uint8Array(400 * 1024 + 1); big.set([0xff, 0xd8, 0xff]);
    await bad('invalid_photo', A, big);
    expect(ai).not.toHaveBeenCalled();
    expect(s.io).toEqual({ reads: 0, writes: 0 });
  });

  it('the same photo or the same place never asks the AI again: one read, no write', async () => {
    const s = memStore();
    const photo = jpeg();
    const first = await check(s, 'ann', { ...A, dhash: 'f0e1d2c3b4a59687' }, { photo });
    const io = { ...s.io };
    const cases: [string, Record<string, string | number>, Uint8Array | undefined][] = [
      ['same_photo', A, photo],                                             // a retry after a lost answer
      ['same_photo', { ...north(900), dhash: 'f0e1d2c3b4a59680' }, undefined], // re-encoded, moved elsewhere
      ['same_place', north(35), undefined],
    ];
    for (const [reason, f, p] of cases) expect((await check(s, 'ann', f, { photo: p })).body).toEqual({ ...first.body, points: 0, reason });
    expect(s.io).toEqual({ reads: io.reads + 3, writes: io.writes });
    expect(ai).toHaveBeenCalledTimes(1);
    expect((await check(s, 'ann', north(60))).body.points).toBe(10);
    vi.setSystemTime(new Date('2026-12-30T05:00:00Z')); // midnight in Providence: a new day
    expect((await check(s, 'ann', A)).body).toMatchObject({ points: 10, check: { day: '2026-12-30' } });
  });

  it('a better retake of a photo that did not score is looked at', async () => {
    const s = memStore();
    verdict('unclear_photo');
    await check(s, 'ann', { ...A, dhash: 'f0e1d2c3b4a59687' });
    verdict('clear');
    expect((await check(s, 'ann', { ...A, dhash: 'f0e1d2c3b4a59686' })).body.points).toBe(10);
  });

  it('the very same file never scores for a second person', async () => {
    const s = memStore();
    const photo = jpeg();
    await check(s, 'ann', A, { photo });
    const r = await check(s, 'bob', A, { photo });
    expect(r.body).toMatchObject({ verdict: 'refused', points: 0, reason: 'photo_used' });
    expect(stormScore({ checks: await mine(s, 'bob'), reports: [] }).points).toBe(0);
    expect((await check(s, 'bob', A)).body.points).toBe(10); // their own photo of the same drain does
  });

  it('a whole roll at once: every place is kept, and one place sent twice scores once', async () => {
    const s = memStore();
    const rs = await Promise.all([0, 0, 100, 200, 300].map((m) => check(s, 'ann', north(m))));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(rs.reduce((t, r) => t + r.body.points, 0)).toBe(40);
    const all = await mine(s, 'ann');
    expect(all).toHaveLength(4);
    expect(new Set(all.map((c) => c.at)).size).toBe(4);
    expect(stormScore({ checks: all, reports: [] })).toEqual({ points: 40, clears: 4, problems: 0 });
  });

  it('a photo added the next morning, or on the Monday after, counts for the day it was taken', async () => {
    const s = memStore();
    vi.setSystemTime(new Date('2027-01-04T15:00:00Z'));
    expect((await check(s, 'ann', { ...A, day: '2027-01-03' })).body).toMatchObject({ points: 10, check: { day: '2027-01-03' } });
    expect((await check(s, 'bob')).body).toMatchObject({ check: { day: '2027-01-03' } }); // no day given: the walk's last
    for (const day of ['2027-01-04', '2026-12-28', 'today']) expect(await check(s, 'ann', { ...A, day })).toMatchObject({ status: 400, body: { error: 'invalid_day' } });
    vi.setSystemTime(new Date('2027-01-05T05:00:00Z'));
    expect((await check(s, 'cat', { ...A, day: '2027-01-03' })).body).toMatchObject({ error: 'storm_closed' });
  });

  it('60 photos a day per person, until midnight', async () => {
    const s = memStore();
    for (let i = 0; i < LIMITS.person; i++) expect((await check(s, 'ann', { corner: `c${i}` })).status).toBe(200);
    const r = await check(s, 'ann', { corner: 'one-more' });
    expect(r).toMatchObject({ status: 429, body: { error: 'rate_limited', reason: 'day', retryAfterSec: 12 * 3600 } });
    expect(r.headers.get('retry-after')).toBe(String(12 * 3600));
    vi.setSystemTime(new Date('2026-12-30T05:00:00Z'));
    expect((await check(s, 'ann', { corner: 'one-more' })).status).toBe(200);
  });

  it('per IP: refused without using up the day for everyone, and later tries cost no write', async () => {
    const s = memStore();
    for (let i = 0; i < LIMITS.ip; i++) await check(s, `u${i}`);
    for (let i = 0; i < 2; i++) {
      const io = { ...s.io };
      expect(await check(s, 'ann')).toMatchObject({ status: 429, body: { error: 'rate_limited', reason: 'ip' } });
      expect(s.io).toEqual({ reads: io.reads + 1, writes: io.writes + (i ? 0 : 2) });
    }
    expect(s.days.get('2026-12-29')!.total).toBe(LIMITS.ip);
    expect((await check(s, 'ann', A, { ip: '203.0.113.8' })).status).toBe(200);
  });

  it('the day\'s ceiling: 503 busy, no AI call', async () => {
    const s = memStore();
    s.days.set('2026-12-29', { total: LIMITS.all, ips: {}, people: {} });
    for (let i = 0; i < 2; i++) expect(await check(s, 'ann')).toMatchObject({ status: 503, body: { error: 'busy', retryAfterSec: 12 * 3600 } });
    expect(ai).not.toHaveBeenCalled();
    expect(s.days.get('2026-12-29')!.total).toBe(LIMITS.all);
  });

  it('AI down, cut off or without a key: 503, nothing kept, the count given back; the same photo works later', async () => {
    const s = memStore();
    const photo = jpeg();
    const down = { status: 503, body: { error: 'ai_unavailable', retryAfterSec: 60 } };
    ai.mockImplementation(async () => Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529, headers: { 'retry-after-ms': '1' } }));
    expect(await check(s, 'ann', A, { photo })).toMatchObject(down);
    verdict('clear', null, 'max_tokens');
    expect(await check(s, 'ann', A, { photo })).toMatchObject(down);
    expect(await check(s, 'ann', A, { photo, env: {} as Env })).toMatchObject(down);
    expect(s.walks.size).toBe(0);
    expect(s.photos.size).toBe(0);
    expect(s.days.get('2026-12-29')!.total).toBe(0);
    verdict('clear');
    expect((await check(s, 'ann', A, { photo })).body.points).toBe(10);
  });

  it('a safety refusal is an answer, and a JPEG the AI cannot open is the photo\'s fault: neither is retried for ever', async () => {
    const s = memStore();
    verdict('clear', null, 'refusal');
    expect((await check(s, 'ann')).body).toMatchObject({ verdict: 'refused', points: 0 });
    ai.mockImplementation(async () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'Could not process image' } }, { status: 400 }));
    expect(await check(s, 'ann')).toMatchObject({ status: 400, body: { error: 'invalid_photo' } });
  });

  it('a Haiku model is sent no server-side fallback, which it does not have', () => {
    expect(aiJson({}, 'claude-haiku-5-5')).not.toHaveProperty('fallbacks');
    expect(aiJson({})).toHaveProperty('fallbacks', 'default');
  });
});

describe('GET /api/storm/crew', () => {
  const crew = async (s: Mem) => { const r = (await handleApi(new Request('https://api.test/api/storm/crew'), env, { store: s.store }))!; return { status: r.status, text: await r.text() }; };

  it('counts people and all-clear corners for the whole city, once per person a day, and never says who or where', async () => {
    const s = memStore();
    await check(s, 'ann'); await check(s, 'ann', north(200));
    verdict('problem', 'covered in leaves'); await check(s, 'bob', north(400)); // out, though the drain was blocked
    verdict('not_a_street'); await check(s, 'cat', north(600));
    const { status, text } = await crew(s);
    expect(status).toBe(200); // no account needed
    expect(JSON.parse(text)).toEqual({ day: '2026-12-29', today: 2, yesterday: 0, people: 2, clears: 2, sent: 4 });
    vi.setSystemTime(new Date('2026-12-30T17:00:00Z'));
    expect(JSON.parse((await crew(s)).text)).toMatchObject({ today: 0, yesterday: 2, people: 2 });
  });

  it('is read once a minute, and a count that fails does not cost anyone their check', async () => {
    const s = memStore();
    await crew(s); await crew(s);
    expect(s.io.reads).toBe(2);
    s.store.bumpStormCrew = async () => { throw new Error('down'); };
    expect((await check(s, 'ann')).body).toMatchObject({ verdict: 'clear', points: 10 });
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
  it('a save is one atomic commit with both preconditions; a conflict is false, any other failure throws', async () => {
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
    expect(await store.bumpStormDay('2026-12-29', 'habc', 'hann', 1)).toEqual({ total: 5, ip: 2, person: 1 });
    expect(sent.writes).toHaveLength(1);
    expect(sent.writes[0].updateMask).toEqual({ fieldPaths: [] }); // without it the commit would empty the document
    expect(await store.bumpMeta('authcode_x', ['tries', 'd20261229'])).toEqual([5, 2, 1]);
    expect(sent.writes).toMatchObject([{ updateMask: { fieldPaths: [] }, updateTransforms: [{ fieldPath: 'tries', increment: { integerValue: '1' } }, { fieldPath: 'd20261229', increment: { integerValue: '1' } }] }]);
    await store.bumpStormCrew('2026-12-29', 'hann', 0);
    expect(sent.writes).toMatchObject([{ updateMask: { fieldPaths: [] }, updateTransforms: [{ fieldPath: 'days.d20261229.hann', increment: { integerValue: '0' } }] }]);
    expect(await store.saveStormWalk('ann', [], 'rev1', 'sha1')).toBe(true);
    expect(sent.writes.map((w: any) => [w.update.name.split('/').slice(-2).join('/'), w.currentDocument])).toEqual([['stormWalks/ann', { updateTime: 'rev1' }], ['stormPhotos/sha1', { exists: false }]]);
    for (const status of ['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'ABORTED']) {
      reply = () => Response.json({ error: { status } }, { status: 409 });
      expect(await store.saveStormWalk('ann', [], null, null)).toBe(false);
    }
    reply = () => Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
    await expect(store.saveStormWalk('ann', [], null, null)).rejects.toThrow('429');
  });
});

describe('shared/stormPoints.ts', () => {
  const c = (o: Partial<StormCheck>): StormCheck => ({ corner: null, ...A, day: '2026-12-29', verdict: 'clear', at: '2026-12-29T17:00:00.000Z', ...o });
  const r = (o: Partial<StormReport>): StormReport => ({ ...A, createdAt: '2026-12-29T18:00:00.000Z', status: 'sent', ...o });
  const score = (checks: StormCheck[], reports: StormReport[] = []) => stormScore({ checks, reports }).points;

  it('a problem the city has is 20, whatever else was checked there', () => {
    expect(score([], [r({})])).toBe(20);
    expect(score([c({})], [r({})])).toBe(30); // looked one way all clear, found something the other way
    expect(score([c({}), c({ day: '2026-12-30', at: '2026-12-30T17:00:00.000Z' })], [r({})])).toBe(40);
  });
  it('a report counts once the city has it, and only one made during the walk', () => {
    for (const status of ['received', 'sending', 'needs_attention', 'rejected']) expect(score([c({})], [r({ status })])).toBe(10);
    expect(score([], [r({ createdAt: '2026-12-28T18:00:00.000Z' }), r({ createdAt: null })])).toBe(0);
  });
  it('one score per place and day, whatever the order or repeats; no cap', () => {
    const twice = [c({ at: '2026-12-29T17:05:00.000Z', ...north(30) }), c({}), c({})];
    expect(score(twice)).toBe(10);
    expect(score([...twice].reverse())).toBe(10);
    expect(score([c({ corner: 'a' }), c({ corner: 'b', at: 'x' })])).toBe(20); // two named corners, even close ones
    expect(score([], [r({}), r({ createdAt: '2026-12-29T19:00:00.000Z' })])).toBe(20);
    expect(score([], [r({ lat: null, lng: null }), r({ lat: null, lng: null })])).toBe(40); // no place to compare
    expect(score(Array.from({ length: 200 }, (_, i) => c({ corner: `c${i}`, at: `t${i}` })))).toBe(2000);
    expect(score([c({ verdict: 'problem' }), c({ verdict: 'refused', at: 'x' })])).toBe(0);
    // A problem marked on the phone: 10 now, 20 in all once the city has it, never both for one place.
    const f = { corner: null, lat: 41.82, lng: -71.41, day: '2026-12-29' }, found = (o: Parameters<typeof stormScore>[0]) => stormScore({ ...o, found: [f, f] }).points;
    expect(found({ checks: [], reports: [] })).toBe(10);
    expect(found({ checks: [c({ lat: f.lat, lng: f.lng })], reports: [] })).toBe(20);
    expect(found({ checks: [], reports: [r({ lat: f.lat, lng: f.lng })] })).toBe(20);
    // Another kind of thing on the same corner counts by itself.
    expect(stormScore({ checks: [c({})], reports: [r({ category: 'traffic_sign' })] }).points).toBe(30);
    expect(stormScore({ checks: [c({ lat: f.lat, lng: f.lng })], reports: [], found: [{ ...f, what: 'pothole' }, { ...f, what: 'pothole' }, { ...f, what: 'storm_drain_damaged' }, { ...f, what: 'storm_drain' }] }).points).toBe(30);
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
    expect(stormLevel(50).level).toBe(STORM_LEVELS[1]);
    expect(stormLevel(9999)).toEqual({ level: STORM_LEVELS[4], next: null });
    for (const t of ['2026-12-30T04:59:59Z', '2026-12-30T05:00:00Z', '2026-07-01T03:59:00Z']) expect(etDay(Date.parse(t))).toBe(etDate(Date.parse(t)));
  });
});
