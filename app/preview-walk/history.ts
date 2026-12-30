// Makes history.json, the pretend month of walks, and checks the block matching against routes whose blocks are known.
import { readFileSync, writeFileSync } from 'node:fs';
import { loadGraph, planOffers, type Minutes, type Spot } from '../src/storm/route';
import { DAY, blocks, favor, lengthOf, metres, shortest, wear, type At, type Paint } from './paint';
const dir = process.argv[2], g = loadGraph(JSON.parse(readFileSync(`${dir}/walk.json`, 'utf8'))), spots = JSON.parse(readFileSync(`${dir}/spots.json`, 'utf8')) as Spot[];
const start = { lat: 41.81461, lng: -71.43047 }, now = 100 * DAY, paint: Paint = new Map();
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647), gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.73;
/** What a phone would say: a place every 10 m, off by `m` metres, drifting. */
const fixes = (p: At[], m: number): At[] => { const o: At[] = []; let dx = 0, dy = 0, left = 0; for (let i = 1; i < p.length; i++) { const l = metres(p[i - 1], p[i]); for (; left < l; left += 10) { dx = dx * 0.85 + gauss() * m * 0.53; dy = dy * 0.85 + gauss() * m * 0.53; const t = left / l; o.push([p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t + dy / 111080, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t + dx / 82900]); } left -= l; } return o; };
const plan: [number, Minutes, 'scenic' | 'winding' | 'new'][] = [[26, 60, 'scenic'], [23, 40, 'winding'], [18, 60, 'new'], [15, 40, 'scenic'], [11, 40, 'winding'], [9, 20, 'new'], [4, 40, 'new'], [2, 20, 'winding']];
for (const [ago, minutes, style] of plan) {
  const t = now - ago * DAY, back = favor(g, paint, t), t0 = performance.now(), o = planOffers(g, spots, start, { minutes, seed: ago }); back();
  const r = o[style] ?? o.winding ?? o.new ?? o.scenic; if (!r) { console.log('none', ago); continue; }
  const ms = performance.now() - t0, true_ = blocks(g, r.path);
  const err = (m: number) => { const s = blocks(g, fixes(r.path, m)); let ok = 0; for (const e of s) if (true_.has(e)) ok++; return `${m}m: found ${Math.round((100 * ok) / true_.size)}%, wrong ${s.size - ok}`; };
  const len = [...true_].reduce((a, e) => a + g.len[e], 0);
  console.log(ago, Math.round(ms) + 'ms', 'route', Math.round(r.meters), 'blocks', true_.size, 'm in blocks', Math.round(len), '|', err(5), '|', err(10), '| new', [...true_].filter((e) => wear(paint.get(e) ?? 0, t) > 3).length);
  for (const e of true_) paint.set(e, t);
}
const a = shortest(g, [41.81461, -71.43047], [41.80683, -71.42896]); console.log('shortest', Math.round(lengthOf(a)));
writeFileSync(new URL('./history.json', 'file://' + process.argv[3] + '/'), JSON.stringify([...paint].map(([e, t]) => [e, Math.round((now - t) / DAY)])));
