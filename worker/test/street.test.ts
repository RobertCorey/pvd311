import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// push.ts has its own suite; here pushAll is a spy so the digest tests see the payload it hands over (hasPush stays real).
vi.mock('../src/push.js', async (orig) => ({
  ...(await orig<typeof import('../src/push.js')>()),
  ensureVapid: vi.fn(async () => ({ publicKey: 'pub', privateJwk: { kty: 'EC' } })),
  pushAll: vi.fn(async () => 1),
}));

import { pushAll } from '../src/push.js';
import { nearbyCases, handleStreet, handleStreetCase, handleStreetCity, handleStreetMap, cityOverview, mapFeed, snapDays, resetStreetCache, streetDigestEmail, runStreetDigest, streetUrl, isPrivateCityField, publicAnswer, PUBLIC_TEXT_FIELDS, streetCaseDetail, LOAD_LIMIT, KNOWN_STATUSES, type MapItem } from '../src/street.js';
import type { Env, Mailer, PushSub, Store, UserDoc } from '../src/contracts.js';

// Angell St / Thayer St corner (41.8282, -71.4005) as "home"; cases are placed by hand around it.
const HOME = { lat: 41.8282, lng: -71.4005 };
const NOW = Date.parse('2026-10-25T12:00:00Z');
/** The Monday digest run: the week that ended yesterday, Mon Oct 19 – Sun Oct 25, holds the rows dated from NOW. */
const MONDAY = Date.parse('2026-10-26T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

const row = (id: string, o: Record<string, unknown> = {}) => ({
  id, caseType: 'Pothole', category: 'pothole', street: '10 Angell St', status: 'Assigned',
  createdAt: daysAgo(3), firstSeenAt: daysAgo(3), lat: 41.8283, lng: -71.4006, ...o,
});

describe('nearbyCases', () => {
  it('keeps cases inside the radius that were created or closed inside the window, newest activity first', () => {
    const rows = [
      row('new-near'),
      row('far', { lat: 41.84, lng: -71.41 }),                                     // ~1.5 km away
      row('old-open', { createdAt: daysAgo(45), firstSeenAt: daysAgo(45) }),      // created before the window, still open
      row('old-closed-this-week', { createdAt: daysAgo(45), firstSeenAt: daysAgo(45), status: 'Resolved', detail: { resolutionDate: daysAgo(1), resolution: 'Filled.' } }),
      row('no-geo', { lat: null, lng: null }),
      row('draft', { status: 'Draft' }),
    ];
    const got = nearbyCases(rows, { ...HOME, radiusM: 300, days: 30, now: NOW });
    expect(got.map((c) => c.id)).toEqual(['old-closed-this-week', 'new-near']);
    expect(got[0]).toMatchObject({ open: false, closedAt: daysAgo(1), resolution: 'Filled.', distanceM: expect.any(Number) });
    expect(got[1]).toMatchObject({ open: true, closedAt: null, resolution: null });
    expect(got[1].distanceM).toBeLessThan(20);
  });

  it('dates a close we watched (statusSeen) when the city gave no resolution date', () => {
    const rows = [row('watched', { status: 'Resolved', statusSeen: { Assigned: daysAgo(3), Resolved: daysAgo(2) } })];
    expect(nearbyCases(rows, { ...HOME, radiusM: 300, days: 30, now: NOW })[0].closedAt).toBe(daysAgo(2));
  });
});

const env = { APP_BASE_URL: 'https://fixmypvd.org' } as Env;

describe('GET /api/street', () => {
  beforeEach(() => { resetStreetCache(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
  afterEach(() => vi.useRealTimers());
  const store = (rows: Record<string, unknown>[]) => ({ listCityCasesSince: vi.fn(async () => rows) } as unknown as Store);

  it('rejects points outside Rhode Island and clamps radius / days', async () => {
    const s = store([row('a')]);
    expect((await handleStreet(new URL('https://api.test/api/street?lat=40.7&lng=-74'), s)).status).toBe(400);
    const r = await handleStreet(new URL(`https://api.test/api/street?lat=${HOME.lat}&lng=${HOME.lng}&radiusM=99999&days=0`), s);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('max-age=300');
    const j = await r.json() as { items: unknown[]; radiusM: number; days: number };
    expect(j).toMatchObject({ radiusM: 1000, days: 30 });
    expect(j.items).toHaveLength(1);
  });

  it('reads Firestore once per window and serves the next call from memory', async () => {
    const s = store([row('a')]);
    const url = new URL(`https://api.test/api/street?lat=${HOME.lat}&lng=${HOME.lng}`);
    await handleStreet(url, s); await handleStreet(url, s);
    expect((s.listCityCasesSince as any).mock.calls).toHaveLength(1);
    // The load window reaches back past the asked-for days so a case closed this month but opened in August still shows.
    const since = (s.listCityCasesSince as any).mock.calls[0][0] as string;
    expect(Date.parse(since)).toBeLessThan(Date.now() - 80 * 86_400_000);
  });
});

describe('citywide overview', () => {
  beforeEach(() => { resetStreetCache(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
  afterEach(() => vi.useRealTimers());
  it('counts the week, ranks case types, lists the newest activity, and does not need coordinates', () => {
    const rows = [
      row('a', { lat: null, lng: null }),
      row('b', { caseType: 'Pothole' }),
      row('c', { caseType: 'Street Light Out', status: 'Resolved', detail: { resolutionDate: daysAgo(1), resolution: 'Fixed' } }),
      row('old', { createdAt: daysAgo(20) }),
      row('draft', { status: 'Draft' }),
    ];
    const o = cityOverview(rows, { days: 7, now: NOW, latestN: 2 });
    expect(o).toMatchObject({ days: 7, total: 3, open: 2, closed: 1, located: 2 });
    expect(o.topTypes).toEqual([{ caseType: 'Pothole', category: 'pothole', n: 2 }, { caseType: 'Street Light Out', category: 'pothole', n: 1 }]);
    expect(o.latest.map((c) => c.id)).toEqual(['c', 'a']);
    expect(o.latest[0]).toMatchObject({ open: false, resolution: 'Fixed' });
    expect(o.latest[0]).not.toHaveProperty('distanceM');
  });
  it('GET /api/street/city defaults to 7 days and is cacheable', async () => {
    const s = { listCityCasesSince: vi.fn(async () => [row('a')]) } as unknown as Store;
    const r = await handleStreetCity(new URL('https://api.test/api/street/city'), s);
    expect(r.headers.get('cache-control')).toContain('max-age=300');
    expect(await r.json()).toMatchObject({ days: 7, total: 1 });
  });
});

describe('weekly digest', () => {
  const user = (o: Partial<UserDoc> = {}): UserDoc => ({
    uid: 'u1', email: 'me@example.com', emailVerified: true, displayName: null, provider: 'google', createdAt: daysAgo(30), lastSeenAt: daysAgo(1),
    prefs: { emailUpdates: true, streetDigest: true }, addresses: [{ id: 'a1', label: 'Home', address: '12 Angell St', lat: HOME.lat, lng: HOME.lng }], following: [], ...o,
  });
  /** What a re-read of a user returns mid-run (a resident who changed something after the run read the list). */
  const fresh = new Map<string, UserDoc>();
  function deps(users: UserDoc[], rows: Record<string, unknown>[]) {
    const sent: { to: string; subject: string; html: string; kind?: string }[] = [];
    const patched: Record<string, unknown>[] = [];
    const store = {
      listStreetDigestUsers: vi.fn(async () => users),
      listCityCasesSince: vi.fn(async () => rows),
      patchUser: vi.fn(async (_uid: string, f: Record<string, unknown>) => { patched.push(f); }),
      getUser: vi.fn(async (uid: string) => fresh.get(uid) ?? users.find((u) => u.uid === uid) ?? null),
      setMeta: vi.fn(async () => {}), addEvent: vi.fn(async () => {}),
    } as unknown as Store;
    const mailer = { sendTo: vi.fn(async (to: string, subject: string, html: string, o?: { kind?: string }) => { sent.push({ to, subject, html, kind: o?.kind }); }) } as unknown as Mailer;
    return { store, mailer, sent, patched };
  }
  beforeEach(() => resetStreetCache());

  it('mails one summary per account with activity near a saved address, and nothing when the week was quiet', async () => {
    const rows = [row('p1'), row('p2', { caseType: 'Street Light Out', status: 'Resolved', detail: { resolutionDate: daysAgo(2), resolution: 'Bulb replaced' } })];
    const quiet = user({ uid: 'u2', email: 'far@example.com', addresses: [{ id: 'b', label: 'Work', address: '1 Far Away Rd', lat: 41.84, lng: -71.41 }] });
    const unverified = user({ uid: 'u3', email: 'x@example.com', emailVerified: false });
    const d = deps([user(), quiet, unverified], rows);
    const r = await runStreetDigest(env, d.store, d.mailer, { now: MONDAY });
    expect(r).toEqual({ users: 3, mailed: 1, pushed: 0 });
    expect(d.sent).toHaveLength(1);
    expect(d.sent[0]).toMatchObject({ to: 'me@example.com', subject: 'This week near Home: 2 new, 1 closed', kind: 'street_digest' });
    expect(d.sent[0].html).toContain('Street Light Out');
    expect(d.sent[0].html).toContain('Bulb replaced');
    // "See everything near here" opens the map on the week the mail counted, not the page's default 30 days.
    expect(d.sent[0].html).toContain(streetUrl('https://fixmypvd.org', { lat: HOME.lat, lng: HOME.lng, address: '12 Angell St' }, { from: '2026-10-19', to: '2026-10-25' }).replace(/&/g, '&amp;'));
    expect(d.sent[0].html).toContain('&amp;from=2026-10-19&amp;to=2026-10-25');
    // Settings live only in Account → Updates (2026-10-28): the footer links there, not to the street page.
    expect(d.sent[0].html).toContain('You asked for this weekly email on FixMyPVD. Change or stop these emails under <a href="https://fixmypvd.org/account/updates">Account → Updates</a>.');
    expect(d.sent[0].html).not.toMatch(/Turn off|Hear about this street/);
  });

  it('writes back only the coordinates it found, merged into a fresh read — a switch flipped during the run stays flipped', async () => {
    fresh.clear();
    const before = user({ addresses: [{ id: 'a1', label: 'Home', address: '12 Angell St', lat: null, lng: null, digest: true }, { id: 'a2', label: 'Work', address: '5 Hope St', lat: null, lng: null, digest: true }] });
    // Meanwhile the resident turned Work off in Account → Updates and added a third street.
    fresh.set('u1', { ...before, addresses: [{ ...before.addresses[0] }, { ...before.addresses[1], digest: false }, { id: 'a3', label: 'Gym', address: '1 Main St', digest: false }] });
    const d = deps([before], [row('p1')]);
    // Without this the run geocodes against the live ArcGIS service.
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ candidates: [{ location: { x: HOME.lng, y: HOME.lat }, score: 100 }] })));
    try { await runStreetDigest(env, d.store, d.mailer, { now: MONDAY }); } finally { vi.unstubAllGlobals(); }
    const written = (d.patched[0] as { addresses: Record<string, unknown>[] }).addresses;
    expect(written.map((a) => [a.id, a.digest])).toEqual([['a1', true], ['a2', false], ['a3', false]]);
    expect(written[0].lat).not.toBeNull();
    fresh.clear();
  });

  it('geocodes a saved address that has no coordinates yet and stores them on the account', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ candidates: [{ location: { x: HOME.lng, y: HOME.lat }, score: 100 }] })));
    const d = deps([user({ addresses: [{ id: 'a1', label: 'Home', address: '12 Angell St', lat: null, lng: null }] })], [row('p1')]);
    (d.store as any).getMeta = vi.fn(async () => null);
    try {
      expect(await runStreetDigest(env, d.store, d.mailer, { now: MONDAY })).toEqual({ users: 1, mailed: 1, pushed: 0 });
      expect(d.patched[0]).toEqual({ addresses: [{ id: 'a1', label: 'Home', address: '12 Angell St', lat: HOME.lat, lng: HOME.lng }] });
    } finally { vi.unstubAllGlobals(); }
  });

  describe('per saved address (addresses[].digest, 2026-10-28)', () => {
    const sub: PushSub = { endpoint: 'https://push.test/1', p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg', ua: 'test', createdAt: '2026-10-01T00:00:00.000Z' };
    const WORK = { lat: 41.8210, lng: -71.4120 }; // Dorrance St, ≈ 1.2 km from home — its own 300 m circle
    const rows = () => [row('p-home'), row('p-work', { lat: WORK.lat, lng: WORK.lng, street: '1 Dorrance St' })];
    const home = (digest?: boolean) => ({ id: 'a1', label: 'Home', address: '12 Angell St', lat: HOME.lat, lng: HOME.lng, ...(digest === undefined ? {} : { digest }) });
    const work = (digest?: boolean) => ({ id: 'a2', label: 'Work', address: '1 Dorrance St', lat: WORK.lat, lng: WORK.lng, ...(digest === undefined ? {} : { digest }) });
    beforeEach(() => { vi.mocked(pushAll).mockClear(); vi.mocked(pushAll).mockImplementation(async () => 1); });

    it('mails and pushes only the addresses that are on, whatever the old account-wide pref says', async () => {
      const d = deps([user({ addresses: [home(false), work(true)], push: [sub] })], rows());
      expect(await runStreetDigest(env, d.store, d.mailer, { now: MONDAY })).toEqual({ users: 1, mailed: 1, pushed: 1 });
      expect(d.sent[0].subject).toBe('This week near Work: 1 new, 0 closed');
      expect(d.sent[0].html).toContain('Dorrance');
      expect(d.sent[0].html).not.toContain('10 Angell St');
      expect(vi.mocked(pushAll).mock.calls.map(([, , p]) => p.tag)).toEqual(['street:a2']);
    });

    it('an account whose addresses are all off gets nothing — no rows read, no mail, no push', async () => {
      const d = deps([user({ addresses: [home(false), work(false)], push: [sub] })], rows());
      expect(await runStreetDigest(env, d.store, d.mailer, { now: MONDAY })).toEqual({ users: 1, mailed: 0, pushed: 0 });
      expect(d.store.listCityCasesSince).not.toHaveBeenCalled();
      expect(pushAll).not.toHaveBeenCalled();
    });

    it('migration: an address without a flag follows the old prefs.streetDigest — on means both, off means neither', async () => {
      const on = deps([user({ addresses: [home(), work()] })], rows());
      expect(await runStreetDigest(env, on.store, on.mailer, { now: MONDAY })).toMatchObject({ mailed: 1 });
      expect(on.sent[0].subject).toBe('This week near 2 of your streets: 2 new, 0 closed');
      const off = deps([user({ prefs: { emailUpdates: true }, addresses: [home(), work(true)] })], rows());
      await runStreetDigest(env, off.store, off.mailer, { now: MONDAY });
      expect(off.sent[0].subject).toBe('This week near Work: 1 new, 0 closed');
    });

    it('only an address that is on gets geocoded; the stored list keeps the others (and every flag) as they were', async () => {
      const fetch = vi.fn(async () => Response.json({ candidates: [{ location: { x: WORK.lng, y: WORK.lat }, score: 100 }] }));
      vi.stubGlobal('fetch', fetch);
      const d = deps([user({ addresses: [{ ...home(false), lat: null, lng: null }, { ...work(true), lat: null, lng: null }] })], rows());
      (d.store as any).getMeta = vi.fn(async () => null);
      (d.store as any).setMeta = vi.fn(async () => {});
      try {
        expect(await runStreetDigest(env, d.store, d.mailer, { now: MONDAY })).toMatchObject({ mailed: 1 });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(d.patched[0]).toEqual({ addresses: [{ ...home(false), lat: null, lng: null }, work(true)] });
      } finally { vi.unstubAllGlobals(); }
    });
  });

  it('the email names several addresses when more than one had activity', () => {
    const items = nearbyCases([row('p1')], { ...HOME, radiusM: 300, days: 7, now: NOW });
    const m = streetDigestEmail([
      { label: 'Home', address: '12 Angell St', url: 'https://x/1', items },
      { label: 'Work', address: '1 Dorrance St', url: 'https://x/2', items },
    ], { base: 'https://fixmypvd.org', since: daysAgo(7), until: new Date(NOW).toISOString() });
    expect(m.subject).toBe('This week near 2 of your streets: 2 new, 0 closed');
    expect(m.html).toContain('https://x/2');
  });
});

describe('mapFeed', () => {
  const minutes = (iso: string) => Math.floor(Date.parse(iso) / 60_000);

  it('keeps non-Draft cases created or closed in the window, dates closes from resolutionDate or statusSeen, newest activity first', () => {
    const rows = [
      row('new-open'),
      row('old-open', { createdAt: daysAgo(45), firstSeenAt: daysAgo(45) }),                       // out of window, still open → dropped
      row('old-closed-yesterday', { createdAt: daysAgo(45), firstSeenAt: daysAgo(45), status: 'Resolved', detail: { resolutionDate: daysAgo(1), resolution: 'Filled.' } }),
      row('watched-close', { createdAt: daysAgo(10), firstSeenAt: daysAgo(10), status: 'Closed', statusSeen: { Assigned: daysAgo(10), Closed: daysAgo(2) } }),
      row('draft', { status: 'Draft' }),
      row('DRAFT-caps', { status: 'DRAFT' }),
    ];
    const f = mapFeed(rows, { days: 30, now: NOW });
    expect(f.items.map((i) => i[0])).toEqual(['old-closed-yesterday', 'watched-close', 'new-open']);
    const byId = Object.fromEntries(f.items.map((i) => [i[0], i])) as Record<string, MapItem>;
    expect(byId['old-closed-yesterday'][3]).toBe(minutes(daysAgo(45)));   // createdMin
    expect(byId['old-closed-yesterday'][4]).toBe(minutes(daysAgo(1)));    // closedMin from detail.resolutionDate
    expect(byId['watched-close'][4]).toBe(minutes(daysAgo(2)));           // closedMin from the statusSeen close we watched
    expect(byId['new-open'][4]).toBe(0);                                  // open → 0
    expect(f).toMatchObject({ v: 1, days: 30, at: new Date(NOW).toISOString(), total: 3, located: 3, truncated: false });
  });

  it('keeps unlocated rows (counted in total, not located), rounds coords to 5 dp, uses the exact tuple column order', () => {
    const rows = [
      row('placed', { lat: 41.828349999, lng: -71.400612345, street: '10 Angell St', status: 'Resolved', detail: { resolutionDate: daysAgo(1), resolution: '  Bulb replaced.  ' } }),
      row('unplaced', { lat: null, lng: null, street: '', caseType: 'Street Light Out', category: 'street_light' }),
      row('half-geo', { lat: 41.8, lng: undefined }),
    ];
    const f = mapFeed(rows, { days: 30, now: NOW });
    expect(f.total).toBe(3);
    expect(f.located).toBe(1);
    const placed = f.items.find((i) => i[0] === 'placed')!;
    expect(placed).toEqual(['placed', 0, f.statuses.indexOf('Resolved'), minutes(daysAgo(3)), minutes(daysAgo(1)), 41.82835, -71.40061, '10 Angell St', 'Bulb replaced.']);
    const unplaced = f.items.find((i) => i[0] === 'unplaced')!;
    expect(unplaced.slice(1)).toEqual([1, f.statuses.indexOf('Assigned'), minutes(daysAgo(3)), 0, null, null, '', 0]);
    expect(f.items.find((i) => i[0] === 'half-geo')!.slice(5, 7)).toEqual([null, null]);
  });

  it('builds the types table by caseType (first-seen category wins, unsure when absent) and seeds statuses with the eight known values', () => {
    const rows = [
      row('a', { caseType: 'Pothole', category: 'pothole' }),
      row('b', { caseType: 'Pothole', category: 'sidewalk' }),              // same caseType, different category → first wins
      row('c', { caseType: 'Mystery', category: undefined, status: 'Weird State' }),
      row('d', { caseType: 'Street Light Out', category: 'street_light', status: 'Resolved', detail: { resolutionDate: daysAgo(1) } }),
      row('e', { caseType: 'Mystery', category: '', status: 'Weird State' }),
    ];
    const f = mapFeed(rows, { days: 30, now: NOW });
    expect(f.types).toEqual([['Pothole', 'pothole'], ['Mystery', 'unsure'], ['Street Light Out', 'street_light']]);
    expect(f.statuses).toEqual([...KNOWN_STATUSES, 'Weird State']);
    expect(f.statuses.slice(0, 8)).toEqual(['Submitted', 'Assigned', 'In Progress', 'Department Responded', 'Resolved', 'Closed', 'Cancelled', 'Merged']);
    const byId = Object.fromEntries(f.items.map((i) => [i[0], i])) as Record<string, MapItem>;
    expect([byId.a[1], byId.b[1], byId.c[1], byId.d[1], byId.e[1]]).toEqual([0, 0, 1, 2, 1]);
    expect([byId.a[2], byId.c[2], byId.d[2], byId.e[2]]).toEqual([1, 8, 4, 8]);
  });

  it('cuts the resolution to 300 chars, sends 0 when absent or blank, and passes truncated through', () => {
    const long = 'x'.repeat(450);
    const rows = [
      row('long', { status: 'Resolved', detail: { resolutionDate: daysAgo(1), resolution: long } }),
      row('blank', { status: 'Resolved', detail: { resolutionDate: daysAgo(1), resolution: '   ' } }),
      row('none', { status: 'Resolved', detail: { resolutionDate: daysAgo(1) } }),
      row('open'),
    ];
    const f = mapFeed(rows, { days: 30, now: NOW, truncated: true });
    const res = (id: string) => f.items.find((i) => i[0] === id)![8];
    expect(res('long')).toBe('x'.repeat(300));
    expect(res('blank')).toBe(0);
    expect(res('none')).toBe(0);
    expect(res('open')).toBe(0);
    expect(f.truncated).toBe(true);
    expect(mapFeed(rows, { days: 30, now: NOW }).truncated).toBe(false);
  });

  it('is empty but well-formed when nothing is in the window', () => {
    const f = mapFeed([row('old', { createdAt: daysAgo(40) })], { days: 7, now: NOW });
    expect(f).toMatchObject({ v: 1, days: 7, total: 0, located: 0, types: [], items: [] });
    expect(f.statuses).toEqual([...KNOWN_STATUSES]);
  });
});

describe('GET /api/street/case/:guid', () => {
  const GUID = 'ab400112-05c8-f111-a3d0-001dd804b975';
  const store = (doc: Record<string, unknown> | null) => ({ getCityCase: vi.fn(async () => doc) } as unknown as Store);

  it('returns the one case in the /my list shape (no followedAt), cacheable, from a single doc read', async () => {
    const s = store({ caseType: 'Sidewalk', category: 'sidewalk', street: '5 Elm St', status: 'Resolved', createdAt: '2026-06-01T12:00:00Z', statusAt: '2026-10-20T09:00:00Z', lat: 41.83, lng: -71.41, detail: { resolutionDate: '2026-10-19T00:00:00Z', resolution: ' Repaired. ' }, followerUids: ['u1'] });
    const r = await handleStreetCase(GUID, s);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('public, max-age=300');
    expect(await r.json()).toEqual({
      id: GUID, caseType: 'Sidewalk', category: 'sidewalk', street: '5 Elm St', status: 'Resolved', open: false,
      createdAt: '2026-06-01T12:00:00.000Z', closedAt: '2026-10-19T00:00:00.000Z', resolution: 'Repaired.', lat: 41.83, lng: -71.41, updatedAt: '2026-10-20T09:00:00.000Z',
      detail: { address: null, timeline: { reported: '2026-06-01T12:00:00.000Z', received: null, routed: null, workCompleted: null, resolved: '2026-10-19T00:00:00.000Z' }, answers: [], statusHistory: [] },
    });
    expect((s.getCityCase as any).mock.calls).toEqual([[GUID]]);
  });

  it('adds the pin overlay detail: address, timeline, labelled answers minus private ones, status history oldest first', async () => {
    const s = store({
      caseType: 'Substandard Housing', category: 'substandard_housing', street: '10 Example St', status: 'Resolved',
      createdAt: '2026-10-16T12:58:01Z', firstSeenAt: '2026-10-16T13:00:00Z', statusAt: '2026-10-22T15:00:00Z', lat: 41.8, lng: -71.4,
      // Firestore hands map keys back in its own order; the history is sorted by time, not by key.
      statusSeen: { Resolved: '2026-10-22T15:00:00Z', Draft: '2026-10-16T12:59:00Z', Submitted: '2026-10-16T13:00:00Z', In_Progress: '2026-10-18T09:30:00Z', Assigned: '2026-10-17T10:00:00Z' },
      detail: {
        status: 'Resolved', address: ' 10 Example St, Providence, RI, 02908, USA ',
        receivedOn: '2026-10-16T12:58:18.0000000Z', routedOn: '2026-10-16T12:58:33.0000000Z', workCompletedOn: '2026-10-21T16:00:00.0000000Z',
        resolutionDate: '2026-10-22T14:45:00.0000000Z', resolution: 'Inspected; notice issued.',
        answers: { cop_typeofproperty: "Residential (someone else's property)", cop_nameandnumberoflandlord: 'Jane Doe 401-555-0100', cop_ispropertyabandoned: true, cop_typeofviolation: 'No heat', cop_unlabelled: 'x' },
        labels: { cop_typeofproperty: 'Type of Property', cop_nameandnumberoflandlord: 'Name and Number of Landlord', cop_ispropertyabandoned: 'Is Property Abandoned', cop_typeofviolation: 'Type of Violation' },
        kinds: { cop_typeofproperty: 'choice', cop_nameandnumberoflandlord: 'text', cop_ispropertyabandoned: 'yes', cop_typeofviolation: 'choice', cop_unlabelled: 'text' },
      },
    });
    const j = await (await handleStreetCase(GUID, s)).json() as Record<string, unknown>;
    expect(j).toMatchObject({ id: GUID, status: 'Resolved', open: false, closedAt: '2026-10-22T14:45:00.000Z', resolution: 'Inspected; notice issued.' });
    expect(j.detail).toEqual({
      address: '10 Example St, Providence, RI, 02908, USA',
      timeline: { reported: '2026-10-16T12:58:01.000Z', received: '2026-10-16T12:58:18.000Z', routed: '2026-10-16T12:58:33.000Z', workCompleted: '2026-10-21T16:00:00.000Z', resolved: '2026-10-22T14:45:00.000Z' },
      answers: [
        { label: 'Type of Property', value: "Residential (someone else's property)" },
        { label: 'Is Property Abandoned', value: 'Yes' },
        { label: 'Type of Violation', value: 'No heat' },
      ],
      statusHistory: [
        { status: 'Submitted', at: '2026-10-16T13:00:00.000Z' },
        { status: 'Assigned', at: '2026-10-17T10:00:00.000Z' },
        { status: 'In Progress', at: '2026-10-18T09:30:00.000Z' },
        { status: 'Resolved', at: '2026-10-22T15:00:00.000Z' },
      ],
    });
    expect(JSON.stringify(j)).not.toMatch(/Jane|555-0100/);
  });

  it('omits detail when no detail form has been read yet', async () => {
    const j = await (await handleStreetCase(GUID, store({ caseType: 'Pothole', street: '1 Main St', status: 'Submitted', createdAt: '2026-10-26T12:00:00Z', statusSeen: { Submitted: '2026-10-26T12:10:00Z' } }))).json() as Record<string, unknown>;
    expect(j).toMatchObject({ id: GUID, status: 'Submitted', open: true });
    expect('detail' in j).toBe(false);
    expect(streetCaseDetail({ status: 'Submitted', detail: null })).toBeNull();
  });

  it('404 for a vanished or draft case, 400 off the GUID shape (no read)', async () => {
    expect((await handleStreetCase(GUID, store(null))).status).toBe(404);
    expect((await handleStreetCase(GUID, store({ status: 'Draft', caseType: 'Pothole' }))).status).toBe(404);
    const s = store({ status: 'Assigned' });
    expect((await handleStreetCase('c1', s)).status).toBe(400);
    expect((await handleStreetCase('../users/x', s)).status).toBe(400);
    expect((s.getCityCase as any).mock.calls).toHaveLength(0);
  });
});

describe('streetCaseDetail', () => {
  const doc = (o: Record<string, unknown> = {}, d: Record<string, unknown> = {}) => ({
    id: 'g', caseType: 'Abandoned Vehicle to Report', status: 'Assigned', createdAt: '2026-10-20T12:00:00Z', firstSeenAt: '2026-10-20T12:10:00Z',
    ...o, detail: { status: null, address: null, receivedOn: null, routedOn: null, workCompletedOn: null, resolutionDate: null, resolution: null, answers: {}, labels: {}, ...d },
  });

  it('turns a "Yes" radio into "Yes", skips unlabelled fields, and leaves out plates, landlord names, phone and email', () => {
    const got = streetCaseDetail(doc({}, {
      answers: {
        cop_vehicledetails: 'Silver Civic RI ABC-123', cop_licenseplate: 'ABC123', cop_hatespeech: true, cop_surfacetype: ' Brick ',
        cop_nameandnumberoflandlord: 'Jane 401-555-0100', cop_contactphone: '401-555-0100', cop_email: 'a@b.test', cop_nolabel: 'kept out', cop_blank: '  ',
      },
      labels: {
        cop_vehicledetails: 'Vehicle Details', cop_licenseplate: 'License Plate', cop_hatespeech: 'Hate Speech', cop_surfacetype: 'Surface Type',
        cop_nameandnumberoflandlord: 'Name and Number of Landlord', cop_contactphone: 'Best number to reach you', cop_email: 'E-mail', cop_blank: 'Location',
      },
    }))!;
    // A read from before kinds were stored: only the "Yes" radio — the typed "Brick" waits for the re-read.
    expect(got.answers).toEqual([{ label: 'Hate Speech', value: 'Yes' }]);
  });

  it('publicAnswer is an allowlist: a dropdown choice, a Yes radio, or a hand-read box — never a typed box, a lookup, or a private field', () => {
    const kinds = {
      cop_surfacetype: 'choice', cop_hatespeech: 'yes', cop_polenumberrequested: 'text', cop_numbermissed: 'text', cop_neededparts: 'text',
      cop_additionaldetails: 'text', cop_deviceowner_name: 'text', cop_licenseplate: 'choice', cop_vehicledetails: 'text',
    } as const;
    const got = streetCaseDetail(doc({}, {
      answers: {
        cop_surfacetype: 'Brick', cop_hatespeech: true, cop_polenumberrequested: 'P-1142', cop_numbermissed: '2', cop_neededparts: '2 bulbs',
        cop_additionaldetails: 'silver civic ABC123, owner Jane', cop_deviceowner_name: 'Bird', cop_licenseplate: 'RI', cop_vehicledetails: 'ABC123',
      },
      labels: {
        cop_surfacetype: 'Surface Type', cop_hatespeech: 'Hate Speech', cop_polenumberrequested: 'Pole Number Requested', cop_numbermissed: 'Number missed',
        cop_neededparts: 'Needed parts', cop_additionaldetails: 'Additional details', cop_deviceowner_name: 'Company', cop_licenseplate: 'Plate state', cop_vehicledetails: 'Vehicle Details',
      },
      kinds,
    }))!;
    expect(got.answers).toEqual([
      { label: 'Surface Type', value: 'Brick' }, { label: 'Hate Speech', value: 'Yes' }, { label: 'Pole Number Requested', value: 'P-1142' },
      { label: 'Number missed', value: '2' }, { label: 'Needed parts', value: '2 bulbs' },
    ]);
    expect(JSON.stringify(got)).not.toMatch(/ABC123|Jane|Bird|"RI"/);
    expect(publicAnswer('cop_x', 'Anything', 'typed', undefined)).toBe(false); // an older read's typed answer
    expect(publicAnswer('cop_x', 'Anything', true, undefined)).toBe(true);
    expect([...PUBLIC_TEXT_FIELDS].every((id) => !isPrivateCityField(id, ''))).toBe(true);
  });

  it('isPrivateCityField: plates, tags, registrations and anything naming or reaching a person; not the ordinary questions', () => {
    const hidden: [string, string][] = [
      ['cop_vehicledetails', 'Vehicle Details'], ['cop_licenseplate', 'License Plate'], ['cop_x1', 'Licence plate'], ['cop_x2', 'Plate #'],
      ['cop_tagnumber', 'Tag'], ['cop_x3', 'Tag #'], ['cop_x4', 'Tag Number'], ['cop_x5', 'Registration'], ['cop_vin', 'VIN'],
      ['cop_nameandnumberoflandlord', 'Name and Number of Landlord'], ['cop_x6', "Tenant's name"], ['cop_x7', 'Complainant'],
      ['cop_areyouthepropertyowner', 'Are you the Property Owner'], ['cop_x8', 'Contact'], ['cop_x9', 'Phone Number'],
      ['cop_x10', 'Email address'], ['cop_x11', 'E-mail'], ['cop_ownerdetails', 'Details'], ['cop_reporteremail', 'Where'],
    ];
    const shown: [string, string][] = [
      ['cop_typeofanimal', 'Type of Animal'], ['cop_servicerequestnumber', 'Service request number'], ['cop_polenumberrequested', 'Pole Number Requested'],
      ['cop_hatespeech', 'Hate Speech'], ['cop_presscharges', 'Would you like to press charges?'], ['cop_propertyoccupiedby', 'Property occupied by'],
      ['cop_typeofproperty', 'Type of Property'], ['cop_streetlightrepair', 'Street Light Repair'], ['cop_gangtag', 'Gang tag'],
      ['cop_paving', 'Paving'], ['cop_maintenance', 'Maintenance'],
    ];
    for (const [id, label] of hidden) expect(isPrivateCityField(id, label), `${id} / ${label}`).toBe(true);
    for (const [id, label] of shown) expect(isPrivateCityField(id, label), `${id} / ${label}`).toBe(false);
  });

  it('resolved falls back to the close we watched (closedAt) when the form has no resolution date; open cases have none', () => {
    const watched = streetCaseDetail(doc({ status: 'Resolved', statusSeen: { Assigned: '2026-10-20T12:10:00Z', Resolved: '2026-10-24T08:00:00Z' } }))!;
    expect(watched.timeline).toEqual({ reported: '2026-10-20T12:00:00.000Z', received: null, routed: null, workCompleted: null, resolved: '2026-10-24T08:00:00.000Z' });
    expect(streetCaseDetail(doc({ status: 'Assigned', statusSeen: { Assigned: '2026-10-20T12:10:00Z' } }))!.timeline.resolved).toBeNull();
    // The form's date wins over the watched close.
    expect(streetCaseDetail(doc({ status: 'Closed', statusSeen: { Closed: '2026-10-25T08:00:00Z' } }, { resolutionDate: '2026-10-23T17:00:00.0000000Z' }))!.timeline.resolved).toBe('2026-10-23T17:00:00.000Z');
  });

  it('statusHistory: oldest first, statusSeen keys back to the city strings, unparseable times and Draft dropped', () => {
    const got = streetCaseDetail(doc({ status: 'Department Responded', statusSeen: {
      Department_Responded: '2026-10-23T10:00:00Z', Assigned: '2026-10-21T09:00:00Z', Draft: '2026-10-20T11:59:00Z', Submitted: '2026-10-20T12:10:00Z', Weird_State: 'not a date',
    } }))!;
    expect(got.statusHistory).toEqual([
      { status: 'Submitted', at: '2026-10-20T12:10:00.000Z' },
      { status: 'Assigned', at: '2026-10-21T09:00:00.000Z' },
      { status: 'Department Responded', at: '2026-10-23T10:00:00.000Z' },
    ]);
    expect(streetCaseDetail(doc())!.statusHistory).toEqual([]);
  });
});

describe('GET /api/street/map', () => {
  beforeEach(() => { resetStreetCache(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
  afterEach(() => vi.useRealTimers());
  const store = (rows: Record<string, unknown>[]) => ({ listCityCasesSince: vi.fn(async () => rows) } as unknown as Store);

  it('snaps days so the caches hit', () => {
    expect(snapDays(null)).toBe(30);
    expect(snapDays('')).toBe(30);
    expect(snapDays('3')).toBe(7);
    expect(snapDays('7')).toBe(7);
    expect(snapDays('12')).toBe(30);
    expect(snapDays('30')).toBe(30);
    expect(snapDays('31')).toBe(90);
    expect(snapDays('400')).toBe(90);
    expect(snapDays('abc')).toBe(30);
    expect(snapDays('0')).toBe(30);
    expect(snapDays('-5')).toBe(30);
  });

  it('returns v:1 with the snapped window and a 5-minute public cache header', async () => {
    const s = store([row('a'), row('b', { lat: null, lng: null })]);
    const r = await handleStreetMap(new URL('https://api.test/api/street/map?days=12'), s);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/json');
    expect(r.headers.get('cache-control')).toBe('public, max-age=300');
    const j = await r.json() as { v: number; days: number; total: number; located: number; truncated: boolean; items: MapItem[] };
    expect(j).toMatchObject({ v: 1, days: 30, total: 2, located: 1, truncated: false });
    expect(j.items).toHaveLength(2);
    expect(j.items[0]).toHaveLength(9);
  });

  it('a case geocoded outside the city line is listed and counted, but not placed (2026-10-28: "150 Friendship St" in North Providence)', async () => {
    const s = store([row('in'), row('np', { street: '150 Friendship St', lat: 41.862, lng: -71.444 }), row('edge', { lat: 41.8372, lng: -71.3725 })]);
    const j = await (await handleStreetMap(new URL('https://api.test/api/street/map'), s, NOW)).json() as { total: number; located: number; items: MapItem[] };
    expect(j).toMatchObject({ total: 3, located: 2 });
    const byId = Object.fromEntries(j.items.map((x) => [x[0], x]));
    expect([byId.np[5], byId.np[6]]).toEqual([null, null]);
    expect(byId.edge[5]).toBe(41.8372);   // ~50 m past the simplified ring: still the city
  });

  it('firstDay: the New York day of the oldest case when the read reaches back past it; null when the read is full', async () => {
    const rows = [row('a'), row('first', { createdAt: '2026-10-10T14:00:00Z' })];
    const j = await (await handleStreetMap(new URL('https://api.test/api/street/map'), store(rows), NOW)).json() as { firstDay: string | null };
    expect(j.firstDay).toBe('2026-10-10');
    resetStreetCache();
    const full = Array.from({ length: LOAD_LIMIT }, (_, i) => row(`r${i}`));
    expect((await (await handleStreetMap(new URL('https://api.test/api/street/map'), store(full), NOW)).json() as { firstDay: string | null }).firstDay).toBeNull();
  });

  it('shares one listCityCasesSince read across two map calls and a following /api/street call for the same window', async () => {
    const s = store([row('a')]);
    await handleStreetMap(new URL('https://api.test/api/street/map'), s);
    await handleStreetMap(new URL('https://api.test/api/street/map?days=30'), s);
    await handleStreet(new URL(`https://api.test/api/street?lat=${HOME.lat}&lng=${HOME.lng}`), s);
    expect((s.listCityCasesSince as any).mock.calls).toHaveLength(1);
    // 90 days is a different window → its own read.
    await handleStreetMap(new URL('https://api.test/api/street/map?days=90'), s);
    expect((s.listCityCasesSince as any).mock.calls).toHaveLength(2);
    expect((s.listCityCasesSince as any).mock.calls[1][1]).toBe(LOAD_LIMIT);
  });

  it('reports truncated:true when the store returns a full page of rows', async () => {
    const full = Array.from({ length: LOAD_LIMIT }, (_, i) => row(`r${i}`));
    expect(LOAD_LIMIT).toBe(3000);
    const r = await handleStreetMap(new URL('https://api.test/api/street/map?days=90'), store(full));
    const j = await r.json() as { truncated: boolean; total: number };
    expect(j.truncated).toBe(true);
    expect(j.total).toBe(3000);
    resetStreetCache();                                         // same window → would otherwise be served from the isolate cache
    const r2 = await handleStreetMap(new URL('https://api.test/api/street/map?days=90'), store(full.slice(0, 2999)));
    expect(((await r2.json()) as { truncated: boolean }).truncated).toBe(false);
  });
});
