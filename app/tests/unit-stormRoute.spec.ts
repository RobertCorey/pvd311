import { test } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadGraph, nearest, ownVia, parseVia, pathTo, planLoop, planOffers, planVia, type LatLng, type Minutes, type Route, type Spot, type Style } from '../src/storm/route';

// The /storm walk planner on the real street graph (public/storm). Pure module, no browser.
const read = (f: string) => JSON.parse(readFileSync(new URL(`../public/storm/${f}`, import.meta.url), 'utf8'));
const spots: Spot[] = read('spots.json'), g = loadGraph(read('walk.json'));
const metres = (a: readonly number[], b: readonly number[]) => Math.hypot((a[0] - b[0]) * 111080, (a[1] - b[1]) * 82970);
// fixed starts, spread over the quiet streets of the graph
const starts: LatLng[] = [];
for (let e = 17; e < g.M && starts.length < 60; e += 149) if (g.pen[e] === 0 && g.hood[g.A[e]]) starts.push({ lat: g.o[1] + (g.Y[g.A[e]] + g.Y[g.B[e]]) / 2 / g.ky, lng: g.o[0] + (g.X[g.A[e]] + g.X[g.B[e]]) / 2 / g.kx });

function sound(r: Route, s: LatLng, loop: boolean) {
  assert.ok(metres(r.path[0], [s.lat, s.lng]) < 1.5);
  if (loop) assert.ok(metres(r.path[r.path.length - 1], [s.lat, s.lng]) < 1.5);
  let len = 0; for (let i = 1; i < r.path.length; i++) len += metres(r.path[i - 1], r.path[i]);
  assert.ok(Math.abs(len - r.meters) < 20 + 0.03 * r.meters, `path ${len} says ${r.meters}`);
  assert.ok(Math.abs(r.steps.reduce((n, p) => n + p.meters, 0) - r.meters) <= r.steps.length + 2);
  assert.ok(Math.abs(r.minutes - (r.meters / 75 + r.stops.length)) < 0.2);
  assert.equal(new Set(r.stops.map((x) => x.id)).size, r.stops.length);
  for (let i = 0; i < r.stops.length; i++) {
    assert.ok(r.stops[i].at >= (i ? r.stops[i - 1].at : 0) && r.stops[i].at <= r.meters);
    assert.ok(Math.min(...r.path.map((p) => metres(p, [r.stops[i].lat, r.stops[i].lng]))) < 30);
    assert.ok(r.hoods.includes(r.stops[i].hood));
  }
  assert.ok(r.nice >= 0 && r.nice <= 100 && r.climb >= 0 && r.climb < 400);
  assert.ok(r.kind.park + r.kind.water + r.kind.quiet + r.kind.busy <= r.meters + 4);
}

test('every spot is on the graph', () => { for (const s of spots) { const v = g.spots.get(s.id); assert.ok(v !== undefined, s.n); assert.ok(metres([s.lat, s.lng], [g.o[1] + g.Y[v] / g.ky, g.o[0] + g.X[v] / g.kx]) < 30, s.n); } });

for (const [minutes, few, usual] of [[20, 1, 2], [40, 2, 4], [60, 4, 7], [120, 9, 13]] as [Minutes, number, number][])
  test(`${minutes} minute loops`, () => {
    const n: number[] = []; let late = 0, made = 0;
    for (const s of starts) for (const seed of [1, 2]) {
      const r = planLoop(g, spots, s, { minutes, seed });
      if (!r || r.longer) continue;
      made++; sound(r, s, true); n.push(r.stops.length);
      if (r.minutes > minutes * 1.05 || r.minutes < minutes * 0.75) late++;
    }
    n.sort((a, b) => a - b);
    assert.ok(made >= starts.length * 2 * 0.97, `made ${made}`);
    assert.ok(late <= made * 0.05, `${late} of ${made} miss the time`);
    assert.ok(n[Math.floor(n.length * 0.05)] >= few && n[n.length >> 1] >= usual, `stops ${n[Math.floor(n.length * 0.05)]} ${n[n.length >> 1]}`);
  });

const STYLES: Style[] = ['scenic', 'winding', 'new'];
/** share of the shorter walk that is also on the other */
function overlap(a: Route, b: Route): number {
  const lay = (r: Route) => { const m = new Map<string, number>(); for (let i = 1; i < r.path.length; i++) { const p = r.path[i - 1].join(), q = r.path[i].join(); m.set(p < q ? p + q : q + p, metres(r.path[i - 1], r.path[i])); } return m; };
  const x = lay(a), y = lay(b), sum = (m: Map<string, number>) => [...m.values()].reduce((p, q) => p + q, 0);
  let s = 0; for (const [k, l] of x) if (y.has(k)) s += l;
  return s / Math.min(sum(x), sum(y));
}

for (const minutes of [20, 40, 60, 120] as Minutes[]) test(`three different offers, ${minutes} minutes`, () => {
  let apart = 0, pairs = 0, all = 0; const nice = { scenic: 0, winding: 0, new: 0 }, quiet = { ...nice }, k = { ...nice };
  for (const s of starts) {
    const o = planOffers(g, spots, s, { minutes, seed: 1 }), got = STYLES.filter((x) => o[x]);
    assert.ok(got.length > 0); if (got.length === 3) all++;
    for (const x of got) { const r = o[x]!; sound(r, s, true); assert.equal(r.style, x); if (!r.longer) assert.ok(r.minutes < minutes * 1.12); nice[x] += r.nice; quiet[x] += r.kind.quiet / r.meters; k[x] += r.stops.reduce((n, p) => n + p.k + 0.5, 0); }
    for (let i = 0; i < got.length; i++) for (let j = i + 1; j < got.length; j++) { pairs++; if (overlap(o[got[i]]!, o[got[j]]!) < 0.4) apart++; }
  }
  assert.ok(all >= starts.length * 0.9, `three offers ${all}`); assert.ok(apart >= pairs * (minutes === 20 ? 0.75 : 0.9), `${apart} of ${pairs} apart`);
  assert.ok(nice.scenic > nice.new && quiet.winding > quiet.new && quiet.winding > quiet.scenic * 0.95, JSON.stringify({ nice, quiet, k }));
  if (minutes >= 40) assert.ok(k.new > k.winding && k.new > k.scenic, JSON.stringify(k));
});

test('a classic in reach is used', () => {
  for (const [lat, lng, minutes, name] of [[41.8469, -71.3961, 40, 'Blackstone Boulevard'], [41.8440, -71.3965, 40, 'Blackstone Boulevard'], [41.8440, -71.3965, 60, 'Blackstone Boulevard'], [41.8290, -71.4045, 40, 'Benefit Street|Riverwalk'], [41.7885, -71.4080, 60, 'Roger Williams Park']] as [number, number, Minutes, string][])
    for (const seed of [1, 2, 3]) { const r = planOffers(g, spots, { lat, lng }, { minutes, seed }).scenic; assert.ok(r?.landmark && name.split('|').includes(r.landmark), `${name}: ${r?.landmark}`); }
});

test('nice streets are nicer', () => {
  const mean = (n: string) => { let s = 0, l = 0; for (let e = 0; e < g.M; e++) if (g.names[g.name[e]] === n) { s += g.nice[e] * g.len[e]; l += g.len[e]; } assert.ok(l > 0, n); return s / l; };
  for (const a of ['Blackstone Blvd', 'Benefit St', 'Elmgrove Ave', 'Riverwalk', 'Woonasquatucket River Greenway', 'Frederick C Greene Memorial Blvd']) for (const b of ['Gano St', 'Allens Ave', 'Branch Ave', 'Huntington Ave']) assert.ok(mean(a) > mean(b) + 3, `${a} ${b}`);
});

test('where nothing fits, a longer walk that says so', () => { const r = planLoop(g, spots, { lat: 41.786031, lng: -71.382985 }, { minutes: 20, seed: 1 }); assert.ok(r); assert.equal(r.longer, true); assert.ok(r.stops.length > 0); });

test('same seed, same walk; another seed, usually another walk', () => {
  let differ = 0;
  for (const s of starts.slice(0, 20)) {
    const a = planLoop(g, spots, s, { minutes: 60, seed: 5 }), b = planLoop(g, spots, s, { minutes: 60, seed: 5 }), c = planLoop(g, spots, s, { minutes: 60, seed: 6 });
    assert.deepEqual(a, b); if (JSON.stringify(a?.path) !== JSON.stringify(c?.path)) differ++;
  }
  assert.ok(differ >= 14, String(differ));
});

test('visited spots are never stops, even when all are visited', () => {
  const s = starts[10], first = planLoop(g, spots, s, { minutes: 60, seed: 1 })!, visited = new Set(first.stops.map((x) => x.id));
  const next = planLoop(g, spots, s, { minutes: 60, seed: 1, visited })!;
  assert.ok(next.stops.length > 0 && next.stops.every((x) => !visited.has(x.id)));
  const all = planLoop(g, spots, s, { minutes: 40, visited: new Set(spots.map((x) => x.id)) });
  if (all) { assert.equal(all.stops.length, 0); sound(all, s, true); }
});

test('odd starts', () => {
  for (const [lat, lng] of [[41.70, -71.45], [41.88, -71.38], [41.8120, -71.3600], [0, 0], [NaN, -71.4], [Infinity, 1]]) for (const minutes of [20, 60] as Minutes[]) assert.equal(planLoop(g, spots, { lat, lng }, { minutes }), null);
  // Roger Williams Park, India Point Park, Swan Point Cemetery, Waterplace
  for (const [lat, lng] of [[41.7800, -71.4150], [41.8172, -71.3920], [41.8520, -71.3830], [41.8276, -71.4135]]) for (const minutes of [40, 60, 120] as Minutes[]) { const r = planLoop(g, spots, { lat, lng }, { minutes, seed: 1 }); assert.ok(r && !r.longer, `${lat} ${lng} ${minutes}`); sound(r, { lat, lng }, true); }
});

test('one spot', () => {
  for (let i = 0; i < 40; i++) { const s = starts[i % starts.length], t = spots[(i * 37) % spots.length], r = pathTo(g, s, t); assert.ok(r); sound(r, s, false); assert.equal(r.stops[0].id, t.id); assert.ok(r.meters >= metres([s.lat, s.lng], [t.lat, t.lng]) - 30); }
  assert.equal(pathTo(g, starts[0], { ...spots[0], id: 'nope' }), null);
  assert.equal(pathTo(g, { lat: 40, lng: -70 }, spots[0]), null);
});

test('nearest node', () => { const s = spots[0], r = nearest(g, s.lat, s.lng); assert.ok(r.distM < 5); assert.equal(r.node, g.spots.get(s.id)); });

test('quick enough for a phone', () => {
  const ms: number[] = [];
  for (const s of starts) { const t = performance.now(); planLoop(g, spots, s, { minutes: 120, seed: 3 }); ms.push(performance.now() - t); }
  ms.sort((a, b) => a - b); assert.ok(ms[ms.length >> 1] < 100, `median ${ms[ms.length >> 1]} ms`); // about 20 here; loose for a busy CI machine
});

test('a walk from a link goes through its points in turn, from anywhere near', () => {
  const via = parseVia('41.84431,-71.3892;41.84253,-71.39687;41.84431,-71.3892')!;
  assert.equal(via.length, 3);
  for (const s of [{ lat: 41.84333, lng: -71.39262 }, { lat: 41.8469, lng: -71.3961 }, { lat: 41.84431, lng: -71.3892 }]) {
    const r = planVia(g, spots, s, via)!;
    sound(r, s, true);
    let from = 0;
    for (const p of via) { const i = r.path.findIndex((q, k) => k >= from && metres(q, [p.lat, p.lng]) < 40); assert.ok(i >= 0, `${p.lat} in turn`); from = i; }
  }
  assert.equal(planVia(g, spots, { lat: 42.4, lng: -71.1 }, via), null); // not in the city
  for (const uid of [undefined, '', 'u1', 'g1']) assert.equal(ownVia(uid), null); // everyone else
  for (const bad of [null, '', 'x', '41.8,-71.4;x', Array(16).fill('41.84431,-71.38920').join(';')]) assert.equal(parseVia(bad), null);
});
