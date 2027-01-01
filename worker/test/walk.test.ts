import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../src/auth';

vi.mock('../src/auth', async (orig) => ({
  ...(await orig<typeof import('../src/auth')>()),
  userFromRequest: async (_env: unknown, req: Request): Promise<AuthUser | null> => { const uid = (req.headers.get('authorization') ?? '').replace(/^Bearer /, ''); return uid ? { uid, email: `${uid}@example.com`, emailVerified: true, name: null, provider: 'password' } : null; },
}));

import { handleApi } from '../src/api';
import type { Env, Store, StormWalkDoc } from '../src/contracts';
import { patrolWorth, walkScore, weatherOn } from '../../shared/walkPoints';

const DURING = '2027-01-02T17:00:00Z', LATER = '2027-03-10T17:00:00Z';
function memStore() {
  let doc: StormWalkDoc = { checks: [], patrols: [], drains: [] }, rev: string | null = null;
  const crew: string[] = [];
  return { crew, store: {
    getStormWalk: async () => ({ ...structuredClone(doc), rev }),
    saveStormWalk: async (_: string, w: StormWalkDoc, was: string | null) => { if (was !== rev) return false; doc = structuredClone(w); rev = `${Number(rev ?? 0) + 1}`; return true; },
    bumpStormCrew: async (day: string) => { crew.push(day); },
  } as unknown as Store };
}
const call = async (store: Store, path: string, patrols?: unknown, who: string | null = 'ann') => {
  const r = (await handleApi(new Request(`https://api.test${path}`, { method: patrols ? 'POST' : 'GET', body: patrols ? JSON.stringify({ patrols }) : undefined, headers: who ? { authorization: `Bearer ${who}` } : {} }), {} as Env, { store }))!;
  return { status: r.status, body: await r.json() as any };
};
const p = (id: string, day: string, minutes = 40) => ({ id: `patrol-${id}`, minutes, day });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(LATER)); });
afterEach(() => vi.useRealTimers());

describe('/api/walk', () => {
  it('takes patrols all year, each once, while the storm game stays closed', async () => {
    const s = memStore();
    expect((await call(s.store, '/api/walk/patrol', [p('1', '2027-03-10')], null)).status).toBe(401);
    expect((await call(s.store, '/api/storm/patrol', [p('1', '2027-03-10')])).status).toBe(403);
    expect((await call(s.store, '/api/walk/patrol', [p('1', '2027-03-10'), p('2', '2027-03-09')])).body.patrols).toHaveLength(2);
    expect((await call(s.store, '/api/walk/patrol', [p('1', '2027-03-10')])).body.patrols).toHaveLength(2);
    expect(s.crew).toEqual([]); // the storm crew's count is over
    for (const day of ['2027-03-11', '2027-01-20', 'today']) expect((await call(s.store, '/api/walk/patrol', [p('3', day)])).status).toBe(400);
  });
  it('the storm game sees only its own days', async () => {
    const s = memStore();
    vi.setSystemTime(new Date(DURING));
    await call(s.store, '/api/walk/patrol', [p('1', '2027-01-02')]);
    expect(s.crew).toEqual(['2027-01-02']);
    vi.setSystemTime(new Date(LATER));
    await call(s.store, '/api/walk/patrol', [p('2', '2027-03-10')]);
    expect((await call(s.store, '/api/walk/me')).body.patrols).toHaveLength(2);
    expect((await call(s.store, '/api/storm/me')).body.patrols.map((x: { id: string }) => x.id)).toEqual(['patrol-1']);
  });
});

describe('points', () => {
  const wet = [{ from: '2027-03-09', to: '2027-03-10', x: 2 }];
  const report = (o: object = {}) => ({ lat: 41.82, lng: -71.41, createdAt: '2027-03-10T17:00:00Z', status: 'sent', category: 'pothole', ...o });
  const none = { patrols: [], drains: [], reports: [] };
  it('a patrol pays for what was walked of it', () => {
    expect([patrolWorth(40, 1, 40), patrolWorth(40, 0.8, 30), patrolWorth(40, 0.5, 30), patrolWorth(40, 1, 5), patrolWorth(40, 0, 40), patrolWorth(300, 1, 300)]).toEqual([40, 40, 20, 10, 0, 240]);
  });
  it('weather multiplies its own days and no others', () => {
    expect([weatherOn('2027-03-08', wet), weatherOn('2027-03-09', wet)?.x, weatherOn('2027-03-10', wet)?.x, weatherOn('2027-03-11', wet)]).toEqual([null, 2, 2, null]);
    const at = (day: string) => walkScore({ ...none, patrols: [p('1', day)], drains: [{ id: 'd', x: 3, day }] }, wet);
    expect([at('2027-03-08'), at('2027-03-09')]).toEqual([100, 200]);
    // Late in the evening in Providence is already the next day in UTC.
    expect(walkScore({ ...none, reports: [report({ createdAt: '2027-03-11T03:00:00Z' })] }, wet)).toBe(40);
  });
  it('one of each kind per place and day, and nothing for junk', () => {
    expect(walkScore({ ...none, reports: [report(), report(), report({ category: 'graffiti' }), report({ createdAt: '2027-03-12T17:00:00Z' }), report({ lat: 41.83, junk: 'spam' })] }, [])).toBe(60);
  });
});
