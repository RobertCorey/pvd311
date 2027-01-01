import { test } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadGraph, planOffers, type Spot } from '../src/storm/route';
import { NONE, hear, walked, type Line } from '../src/walk/line';
import { walkLevel, weatherOn } from '@shared/walkPoints';
import { STORM_LEVELS } from '@shared/stormPoints';
import { WALK_PATCHES, earned, type Tally } from '../src/storm/patchList';
import { DAY, blocks, favor, lengthOf, metres, wear, type At } from '../src/walk/paint';

// The Walk tab's line and paint on the real street graph. Pure modules, no browser.
const read = (f: string) => JSON.parse(readFileSync(new URL(`../public/storm/${f}`, import.meta.url), 'utf8'));
const spots: Spot[] = read('spots.json'), g = loadGraph(read('walk.json')), T = Date.parse('2027-02-10T15:00:00Z');
const START = { lat: 41.8282, lng: -71.4005 };
const route = (seed = 0) => planOffers(g, spots, START, { minutes: 20, seed }).new!;
/** The path as a phone hears it: a place every `m` metres at walking speed. */
function steps(path: readonly At[], m = 14): At[] { const out: At[] = [path[0]]; let left = m; for (let i = 1; i < path.length; i++) { let [a, b] = [path[i - 1], path[i]], d = metres(a, b); while (d >= left) { a = [a[0] + ((b[0] - a[0]) * left) / d, a[1] + ((b[1] - a[1]) * left) / d]; out.push(a); d -= left; left = m; } left -= d; } return out; }
const listen = (ps: readonly At[], from: Line = NONE, t = T, each = 11_000) => ps.reduce((l, [lat, lng], i) => hear(l, { lat, lng, t: t + i * each, acc: 8 }, g), from);

test('a walk heard all the way is one line, as long as the walk, and paints its blocks', () => {
  const r = route(), l = listen(steps(r.path));
  assert.equal(l.segs.length, 1);
  assert.ok(Math.abs(walked(l) - lengthOf(r.path)) < lengthOf(r.path) * 0.06, `${walked(l)} of ${lengthOf(r.path)}`);
  const want = blocks(g, r.path), got = blocks(g, l.segs[0].p);
  assert.ok([...want].filter((e) => got.has(e)).length > want.size * 0.9);
});

test('standing still adds nothing', () => {
  const l = listen(Array.from({ length: 60 }, (_, i): At => [START.lat + (i % 2 ? 4 : -2) / 111_080, START.lng]));
  assert.equal(walked(l), 0);
});

test('a phone that slept gets the shortest way, marked as a guess; a bus ride gets nothing', () => {
  const ps = steps(route().path), a = ps.slice(0, 15), b = ps[50], before = listen(a), t = T + 14 * 11_000;
  const slept = hear(before, { lat: b[0], lng: b[1], t: t + 12 * 60_000 }, g);
  assert.deepEqual(slept.segs.map((s) => s.g), [0, 1, 0]);
  assert.ok(walked(slept) > walked(before) + metres(a[14], b) * 0.95);
  const far: At = [41.8, -71.43], bus = hear(before, { lat: far[0], lng: far[1], t: t + 4 * 60_000 }, g);
  assert.deepEqual(bus.segs.map((s) => s.g), [0, 0]);
  assert.equal(Math.round(walked(bus)), Math.round(walked(before)));
});

test('one wild place is dropped, and the walk goes on', () => {
  const ps = steps(route().path), l = listen(ps.slice(0, 10)), wild = hear(l, { lat: 41.81, lng: -71.42, t: T + 101_000 }, g);
  assert.equal(wild, l);
  assert.equal(hear(wild, { lat: ps[10][0], lng: ps[10][1], t: T + 110_000 }, g).segs.length, 1);
});

test('paint wears off in four weeks, and routes go around fresh paint', () => {
  assert.deepEqual([0, 6, 7, 20, 27, 28].map((d) => wear(T, T + d * DAY)), [0, 0, 1, 2, 3, 4]);
  const paint = new Map([...blocks(g, route().path)].map((e) => [e, T] as const)), before = g.costs.new.slice();
  const fresh = (p: readonly At[]) => { const on = [...blocks(g, p)]; return on.filter((e) => paint.has(e)).length / on.length; };
  const back = favor(g, paint, T), again = route();
  back();
  assert.ok(fresh(again.path) < 0.6, `${fresh(again.path)}`);
  assert.deepEqual(g.costs.new, before);
});

test('no rank is lost coming from the storm, whose points count double here', () => {
  for (const l of STORM_LEVELS) assert.equal(walkLevel(weatherOn('2026-12-30')!.x * l.from).level!.id, l.id);
  assert.equal(walkLevel(0).level, null); assert.equal(walkLevel(5000).next, null);
});

test('patches: miles, days, drains and storm days earn theirs; one already shown is never taken back', () => {
  const t: Tally = { out: true, minutes: 59, days: 2, daysLeft: 99, stamp: false, found: new Set(['graffiti']), city: new Set(), reports: 0, crew: 0, miles: 10.4, fixed: 2, storm: true };
  const ids = (x: Tally) => WALK_PATCHES.filter((p) => earned(p, x)).map((p) => p.id);
  assert.deepEqual(ids(t), ['boots', 'mile', 'back', 'ten', 'soaked']); // found isn't enough: the city has to have it
  assert.ok(ids({ ...t, fixed: 3, had: new Set(['graffiti']) }).includes('graffiti'));
});

test('every patch, rank and find has its words in both languages', () => {
  for (const f of ['en', 'es']) {
    const s = JSON.parse(readFileSync(new URL(`../src/i18n/strings.${f}.json`, import.meta.url), 'utf8')) as Record<string, string>;
    for (const p of WALK_PATCHES) for (const k of [`storm.patch.${p.id}`, `storm.patch.${p.id}.say`, ...(p.kind ? [`storm.what.${p.kind}`, `storm.find.${p.kind}`] : p.of ? [`storm.patch.how.${p.of}`] : [`storm.patch.how.${p.id}`])]) assert.ok(s[k], `${f} ${k}`);
  }
});
