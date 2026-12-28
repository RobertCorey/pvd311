import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SNAP_META, STALE_MS, readCitySnap, rebuildCitySnap, refreshCitySnap } from '../src/citysnap.js';
import { loadCases, mapFeed, resetStreetCache } from '../src/street.js';
import { weekSummary } from '../src/week.js';
import type { Store } from '../src/contracts.js';

const NOW = Date.parse('2026-12-28T22:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const kase = (id: string, ago: number, o: Record<string, unknown> = {}) => ({
  id, caseType: 'Pothole Report', category: 'pothole', street: `${id} Main St`, status: 'Assigned', createdAt: day(ago), firstSeenAt: day(ago),
  statusSeen: { Assigned: day(ago) }, lat: 41.8236, lng: -71.4128, followerUids: ['secret-uid'], ...o,
});
const closed = (id: string, ago: number) => kase(id, ago, { status: 'Resolved', statusSeen: { Submitted: day(ago), Resolved: day(ago - 1) },
  detail: { resolution: 'Filled the pothole', resolutionDate: null, answers: { cop_plate: 'ABC123' }, labels: { cop_plate: 'Plate' } } });

function memStore(cases: Record<string, unknown>[]) {
  const meta: Record<string, any> = {};
  const store = {
    getMeta: vi.fn(async (k: string) => meta[k] ?? null),
    setMeta: vi.fn(async (k: string, v: object) => { meta[k] = { ...meta[k], ...v }; }),
    listCityCasesSince: vi.fn(async (since: string, n: number) => cases.filter((c) => String(c.createdAt) >= since).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, n)),
    fetchCityCases: vi.fn(async (ids: string[]) => cases.filter((c) => ids.includes(String(c.id)))),
  };
  return { store: store as unknown as Store & typeof store, meta, cases };
}

describe('the one-document copy of the city cases', () => {
  beforeEach(() => resetStreetCache());

  it('serves every window without reading a case, with the same numbers as reading them all', async () => {
    const { store } = memStore([kase('a', 1), closed('b', 5), kase('c', 80), closed('d', 140), kase('ancient', 200)]);
    const direct = await loadCases(store, 90, NOW);
    expect(store.listCityCasesSince).toHaveBeenCalledTimes(1);
    await rebuildCitySnap(store, NOW);
    store.listCityCasesSince.mockClear(); resetStreetCache();
    const copy = await loadCases(store, 90, NOW);
    expect(copy.map((c) => c.id)).toEqual(direct.map((c) => c.id));
    expect(mapFeed(copy, { days: 90, now: NOW })).toEqual(mapFeed(direct, { days: 90, now: NOW }));
    expect(weekSummary(copy, { now: NOW, until: '2026-12-27' })).toEqual(weekSummary(direct, { now: NOW, until: '2026-12-27' }));
    expect((await loadCases(store, 7, NOW)).map((c) => c.id)).toEqual(['a', 'b']);
    expect((await loadCases(store, 90, NOW, 2)).map((c) => c.id)).toEqual(['a', 'b']);
    expect(store.listCityCasesSince).not.toHaveBeenCalled();
  });

  it('keeps plates and followers out', async () => {
    const { store } = memStore([closed('b', 5)]);
    await rebuildCitySnap(store, NOW);
    expect(JSON.stringify(await readCitySnap(store, NOW))).not.toMatch(/ABC123|secret-uid/);
  });

  it('a sync reads again only what it touched', async () => {
    const m = memStore([kase('a', 1), kase('b', 5)]);
    await refreshCitySnap(m.store, [], NOW); // no copy yet: everything
    expect(m.store.listCityCasesSince).toHaveBeenCalledTimes(1);
    m.cases[1] = closed('b', 5); m.cases.push(kase('new', 0));
    await refreshCitySnap(m.store, ['b', 'new'], NOW + 1000);
    expect(m.store.listCityCasesSince).toHaveBeenCalledTimes(1);
    expect(m.store.fetchCityCases).toHaveBeenCalledWith(['b', 'new']);
    expect((await readCitySnap(m.store, NOW))!.map((c) => [c.id, c.status])).toEqual([['new', 'Assigned'], ['a', 'Assigned'], ['b', 'Resolved']]);
    m.store.setMeta.mockClear();
    await refreshCitySnap(m.store, [], NOW + 2000); // nothing moved: nothing written
    expect(m.store.setMeta).not.toHaveBeenCalled();
  });

  it('goes back to reading the cases when the copy is old or broken', async () => {
    const { store, meta } = memStore([kase('a', 1)]);
    await rebuildCitySnap(store, NOW);
    expect(await readCitySnap(store, NOW + STALE_MS + 1)).toBeNull();
    meta[SNAP_META].gz = 'not gzip';
    expect((await loadCases(store, 30, NOW)).map((c) => c.id)).toEqual(['a']);
    expect(store.listCityCasesSince).toHaveBeenCalledTimes(2);
  });

  it('fits in one Firestore document at its fullest', async () => {
    const hex = () => crypto.randomUUID();
    const { store, meta } = memStore(Array.from({ length: 6000 }, (_, i) => ({ ...closed(hex(), (i % 150) + 1), street: `${i} ${hex().slice(0, 8)} Street`, lat: 41.8 + Math.random() / 20, lng: -71.4 - Math.random() / 20 })));
    await rebuildCitySnap(store, NOW);
    expect(meta[SNAP_META].gz.length).toBeLessThan(900_000);
  });
});
