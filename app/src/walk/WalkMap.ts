/** The walk map: the storm map's two prints (src/storm/map.ts) with the walker's own paint. Clear on most days; on storm days the
 *  city goes dark and it rains. */
import type { NeighborhoodTable } from '../lib/neighborhoods';
import type { CityJson } from '../storm/map';
import type { Street } from '../storm/streets';
import type { At } from './paint';

export interface Spot { id: string; at: At; open: boolean }
export interface Mark { id: string; at: At; kind: 'sent' | 'fixed' }
export interface Scene {
  /** Blocks by how worn they are: 0 fresh to 3 nearly gone. */
  paint: readonly (readonly At[])[][];
  route: readonly At[] | null;
  /** This walk so far, and the part of it that was only worked out. */
  trails: readonly (readonly At[])[]; guess: readonly (readonly At[])[];
  me: At | null; end: At | null; spots: readonly Spot[]; picked: string | null; marks: readonly Mark[];
  /** A storm day (shared/walkPoints.ts). */ storm: boolean;
}
const INK = '#1C1838', EMBER = '#FF5B1F', PAPER = '#F4EAD3', HOT = '#E8336D';
const DAY = { sea: '#A9DDD6', land: '#F4EAD3', slip: '#FF7F9C', park: '#BFCB6E', minor: '#DCC9A0', major: '#F0C04A', rail: '#8C7BD0', highway: '#B9A9E6', text: INK, worn: ['#F0668C', '#EE7C9B', '#D9869A'], line: INK };
const STORM: typeof DAY = { sea: '#1C1838', land: '#3F3670', slip: '#1C1838', park: '#332B5E', minor: '#564B8C', major: '#8C7BD0', rail: '#4A3F78', highway: '#6A5BB0', text: '#E6DFF7', worn: ['#E0517D', '#C04F80', '#9C4F86'], line: PAPER };
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
interface Cam { x: number; y: number; s: number }

export class WalkMap {
  moved = false;
  private readonly g: CanvasRenderingContext2D;
  private readonly paths: Record<'minor' | 'major' | 'path' | 'rail' | 'highway' | 'water' | 'river' | 'park' | 'land', Path2D>;
  private readonly hoods: { name: string; cx: number; cy: number }[] = [];
  private names: { name: string; pts: At[]; box: number[] }[] = [];
  private readonly kx: number; private readonly ky = 111_080; private readonly west: number; private readonly north: number;
  private w = 0; private h = 0; private dpr = 1;
  private cam: Cam = { x: 0, y: 0, s: 0.1 };
  private fly: { from: Cam; to: Cam; t0: number; ms: number } | null = null;
  private inset = { top: 0, bottom: 0 };
  private scene: Scene = { paint: [], route: null, trails: [], guess: [], me: null, end: null, spots: [], picked: null, marks: [], storm: false };
  private readonly drops = Array.from({ length: 150 }, () => ({ x: Math.random(), y: Math.random(), v: 0.75 + Math.random() * 0.6, l: 9 + Math.random() * 11 }));
  private last = 0;
  private wet: Path2D[] = [];
  private readonly base = document.createElement('canvas');
  private readonly words = document.createElement('canvas');
  private stale = true; private raf = 0; private dead = false;
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  private readonly canvas: HTMLCanvasElement;
  constructor(canvas: HTMLCanvasElement, city: CityJson, hoods: NeighborhoodTable) {
    this.canvas = canvas; this.g = canvas.getContext('2d')!;
    const [w, s, e, n] = city.bounds;
    this.kx = 111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180); this.west = w; this.north = n;
    this.cam = { x: ((e - w) * this.kx) / 2, y: ((n - s) * this.ky) / 2, s: 0.05 };
    const trace = (lines: number[][], close = false) => {
      const p = new Path2D(), [ox, oy] = city.o, q = city.q;
      for (const l of lines) {
        let x = l[0], y = l[1];
        p.moveTo(...this.xy([oy + y * q, ox + x * q]));
        for (let i = 2; i < l.length; i += 2) { x += l[i]; y += l[i + 1]; p.lineTo(...this.xy([oy + y * q, ox + x * q])); }
        if (close) p.closePath();
      }
      return p;
    };
    const land = new Path2D();
    for (const [name, rings] of Object.entries(hoods)) {
      let cx = 0, cy = 0, k = 0;
      for (const ring of rings) { ring.forEach(([lng, lat], i) => { const [x, y] = this.xy([lat, lng]); if (i) land.lineTo(x, y); else land.moveTo(x, y); cx += x; cy += y; k++; }); land.closePath(); }
      this.hoods.push({ name, cx: cx / k, cy: cy / k });
    }
    this.paths = { land, minor: trace(city.minor), major: trace(city.major), path: trace(city.path), rail: trace(city.rail), highway: trace(city.highway), river: trace(city.river), water: trace(city.water, true), park: trace(city.park, true) };
    this.resize();
    document.addEventListener('visibilitychange', this.kick);
    void document.fonts?.ready.then(() => { this.stale = true; this.kick(); });
  }
  destroy() { this.dead = true; cancelAnimationFrame(this.raf); document.removeEventListener('visibilitychange', this.kick); }

  private get P() { return this.scene.storm ? STORM : DAY; }
  private xy([lat, lng]: At): At { return [(lng - this.west) * this.kx, (this.north - lat) * this.ky]; }
  private get mid(): At { return [this.w / 2, (this.inset.top + this.h - this.inset.bottom) / 2]; }
  private px(at: At): At { const [x, y] = this.xy(at), [mx, my] = this.mid; return [(x - this.cam.x) * this.cam.s + mx, (y - this.cam.y) * this.cam.s + my]; }
  spotAt(px: number, py: number): string | null {
    let best: string | null = null, d = 26;
    for (const b of this.scene.spots) { const [x, y] = this.px(b.at), m = Math.hypot(x - px, y - py); if (m < d) { d = m; best = b.id; } }
    return best;
  }
  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.w = r.width; this.h = r.height; this.dpr = Math.min(2, devicePixelRatio || 1);
    for (const c of [this.canvas, this.base, this.words]) { c.width = Math.round(this.w * this.dpr); c.height = Math.round(this.h * this.dpr); }
    // Drawn at once: a resized canvas is empty until then, and the panel under it changes size often.
    this.stale = true; cancelAnimationFrame(this.raf); this.frame(performance.now());
  }
  insets(top: number, bottom: number) { this.inset = { top, bottom }; this.stale = true; this.kick(); }
  update(next: Partial<Scene>) {
    // The base print holds the paint; everything else is drawn over it each frame.
    if (next.paint && next.paint !== this.scene.paint) {
      this.wet = next.paint.map((lines) => { const p = new Path2D(); for (const l of lines) l.forEach((q, i) => { const [x, y] = this.xy(q); if (i) p.lineTo(x, y); else p.moveTo(x, y); }); return p; });
      this.stale = true;
    }
    if (next.storm != null && next.storm !== this.scene.storm) this.stale = true;
    this.scene = { ...this.scene, ...next }; this.kick();
  }
  setStreets(list: readonly Street[]) {
    this.names = list.map(({ name, line }) => { const pts = line.map((p) => this.xy(p)), x = pts.map((p) => p[0]), y = pts.map((p) => p[1]); return { name, pts, box: [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)] }; });
    this.stale = true; this.kick();
  }
  flyTo(at: At, s = 0.5, ms = 700) { const [x, y] = this.xy(at); this.go({ x, y, s }, ms); }
  flyFit(points: readonly At[], ms = 800, pad = 30) {
    if (!points.length) return;
    const q = points.map((p) => this.xy(p)), x = q.map((p) => p[0]), y = q.map((p) => p[1]);
    const a = Math.min(...x), b = Math.min(...y), c = Math.max(...x), d = Math.max(...y), w = this.w - 2 * pad, h = this.h - this.inset.top - this.inset.bottom - 2 * pad;
    this.go({ x: (a + c) / 2, y: (b + d) / 2, s: Math.min(0.6, w / Math.max(c - a, 100), h / Math.max(d - b, 100)) }, ms);
  }
  private go(to: Cam, ms: number) {
    this.moved = false;
    if (this.still || ms <= 0) { this.cam = to; this.fly = null; } else this.fly = { from: { ...this.cam }, to, t0: performance.now(), ms };
    this.stale = true; this.kick();
  }
  pan(dx: number, dy: number) { this.fly = null; this.moved = true; this.cam = { ...this.cam, x: this.cam.x - dx / this.cam.s, y: this.cam.y - dy / this.cam.s }; this.stale = true; this.kick(); }
  zoom(f: number, px = this.mid[0], py = this.mid[1]) {
    this.fly = null; this.moved = true;
    const [mx, my] = this.mid, s = clamp(this.cam.s * f, 0.03, 1.4), k = 1 / this.cam.s - 1 / s;
    this.cam = { x: this.cam.x + (px - mx) * k, y: this.cam.y + (py - my) * k, s };
    this.stale = true; this.kick();
  }

  private readonly kick = () => { if (!this.raf && !this.dead) this.raf = requestAnimationFrame(this.frame); };
  private readonly frame = (now: number) => {
    this.raf = 0;
    if (this.dead || document.hidden || !this.w) return;
    const rain = this.scene.storm && !this.still;
    if (rain && !this.fly && !this.stale && now - this.last < 32) { this.kick(); return; } // rain is fine at 30 a second
    const dt = Math.min(60, now - this.last); this.last = now;
    if (this.fly) {
      const { from, to, t0, ms } = this.fly, t = clamp((now - t0) / ms, 0, 1), e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2, s = from.s * (to.s / from.s) ** e;
      const k = Math.abs(to.s - from.s) < 1e-6 ? e : (1 / from.s - 1 / s) / (1 / from.s - 1 / to.s);
      this.cam = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, s };
      if (t >= 1) this.fly = null;
      this.stale = true;
    }
    if (this.stale) { this.stale = false; this.print(); }
    this.over(now, dt);
    if (this.fly || rain || (this.scene.route && !this.still)) this.kick();
  };

  private print() {
    const { P } = this;
    const g = this.base.getContext('2d')!, { s } = this.cam, [mx, my] = this.mid, ox = mx - this.cam.x * s, oy = my - this.cam.y * s, d = this.dpr;
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = P.sea; g.fillRect(0, 0, this.base.width, this.base.height);
    g.setTransform(d * s, 0, 0, d * s, d * ox, d * oy); g.lineJoin = 'round'; g.lineCap = 'round';
    // The neighborhoods' own outlines leave slivers between them: one outline around all, and the slivers closed.
    if (!this.scene.storm) { g.save(); g.translate(5 / s, 5 / s); g.fillStyle = g.strokeStyle = P.slip; g.lineWidth = 34; g.fill(this.paths.land); g.stroke(this.paths.land); g.restore(); } // the pink screen, a little off
    g.strokeStyle = INK; g.lineWidth = 34 + 4 / s; g.stroke(this.paths.land); g.strokeStyle = P.land; g.lineWidth = 34; g.stroke(this.paths.land);
    g.fillStyle = P.land; g.fill(this.paths.land);
    g.save(); g.clip(this.paths.land); g.fillStyle = P.park; g.fill(this.paths.park); g.restore();
    g.fillStyle = P.sea; g.fill(this.paths.water);
    const line = (p: Path2D, color: string, px: number, m = 0) => { g.strokeStyle = color; g.lineWidth = Math.max(px / s, m); g.stroke(p); };
    line(this.paths.river, P.sea, 1.6, 12);
    g.save(); g.clip(this.paths.land);
    line(this.paths.minor, P.minor, s > 0.12 ? 1.6 : 0.8, 7);
    if (s > 0.09) { g.setLineDash([5 / s, 4 / s]); line(this.paths.path, P.major, 1); g.setLineDash([]); }
    line(this.paths.major, P.major, 2, 11); line(this.paths.rail, P.rail, 0.8, 4); line(this.paths.highway, P.highway, 2.4, 14);
    g.restore();
    // Paint wears like road paint: outlined, then bare, then broken, then specks.
    const k = clamp(s / 0.2, 0.62, 1.5), [w0, w1, w2, w3] = this.wet;
    if (w3) { g.setLineDash([0.1 / s, (7 * k) / s]); line(w3, P.worn[2], 2.8 * k); g.setLineDash([]); }
    if (w2) { g.setLineDash([(7 * k) / s, (6.5 * k) / s]); line(w2, P.worn[1], 3.2 * k); g.setLineDash([]); }
    if (w1) line(w1, P.worn[0], 4 * k);
    if (w0) { line(w0, P.line, 7.6 * k); line(w0, HOT, 4.4 * k); }
    this.letter(ox, oy);
  }
  /** Names, on their own sheet: the walk's line goes under them. */
  private letter(ox: number, oy: number) {
    const g = this.words.getContext('2d')!, d = this.dpr, { s } = this.cam, { P } = this;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, this.words.width, this.words.height);
    g.setTransform(d, 0, 0, d, 0, 0);
    const used: number[][] = [];
    if (s < 0.28) {
      const size = clamp(9 + s * 26, 10, 15); g.font = `800 ${size}px "Bricolage Grotesque", system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
      for (const h of this.hoods) {
        const x = h.cx * s + ox, y = h.cy * s + oy, tw = g.measureText(h.name).width / 2 + 5, th = size * 0.75;
        if (x < tw || x > this.w - tw || y < this.inset.top || y > this.h || used.some(([a, b, c, e]) => x - tw < c && x + tw > a && y - th < e && y + th > b)) continue;
        used.push([x - tw, y - th, x + tw, y + th]);
        g.lineWidth = 4; g.strokeStyle = P.land; g.strokeText(h.name, x, y); g.fillStyle = P.text; g.fillText(h.name, x, y);
      }
    } else this.streetNames(g, ox, oy);
  }
  private streetNames(g: CanvasRenderingContext2D, ox: number, oy: number) {
    const { s } = this.cam, { P } = this, free: number[][] = [];
    g.font = '700 12px Inter, system-ui, sans-serif'; g.lineWidth = 4; g.lineJoin = 'round'; g.strokeStyle = P.land; g.fillStyle = P.text; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const { name, pts, box } of this.names) {
      if (box[2] * s + ox < 0 || box[0] * s + ox > this.w || box[3] * s + oy < this.inset.top || box[1] * s + oy > this.h) continue;
      const need = (g.measureText(name).width + 14) / s;
      let run = 0, last = -Infinity;
      for (let k = 1; k < pts.length; k++) {
        const [x0, y0] = pts[k - 1];
        run += Math.hypot(pts[k][0] - x0, pts[k][1] - y0);
        if (run - last < 260 / s) continue;
        let j = k, len = 0;
        while (j < pts.length && len < need) { len = Math.hypot(pts[j][0] - x0, pts[j][1] - y0); j++; }
        const [x1, y1] = pts[j - 1], d = Math.hypot(x1 - x0, y1 - y0);
        if (d < need) continue;
        const ux = (x1 - x0) / d, uy = (y1 - y0) / d;
        if (pts.slice(k, j - 1).some(([a, b]) => Math.abs((a - x0) * uy - (b - y0) * ux) * s > 4)) continue;
        const cx = (x0 + (ux * need) / 2) * s + ox, cy = (y0 + (uy * need) / 2) * s + oy, half = (need * s) / 2;
        if (cx - Math.abs(ux) * half < 2 || cx + Math.abs(ux) * half > this.w - 2 || cy - Math.abs(uy) * half < this.inset.top || cy + Math.abs(uy) * half > this.h - 2) continue;
        const parts: number[][] = [];
        for (let q = -half + 8; q < half; q += 14) parts.push([cx + ux * q - 9, cy + uy * q - 9, cx + ux * q + 9, cy + uy * q + 9]);
        if (parts.some(([a, b, c, e]) => free.some(([a2, b2, c2, e2]) => a < c2 && c > a2 && b < e2 && e > b2))) continue;
        free.push(...parts); last = run;
        let angle = Math.atan2(uy, ux);
        if (angle > Math.PI / 2 || angle <= -Math.PI / 2) angle += Math.PI;
        g.save(); g.translate(cx, cy); g.rotate(angle); g.strokeText(name, 0, 0); g.fillText(name, 0, 0); g.restore();
      }
    }
  }

  private over(now: number, dt: number) {
    const { g, dpr: d, scene } = this, edge = this.P.line;
    g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(this.base, 0, 0); g.setTransform(d, 0, 0, d, 0, 0); g.lineJoin = 'round'; g.lineCap = 'round';
    const path = (l: readonly At[], p = new Path2D()) => { l.forEach((q, i) => { const [x, y] = this.px(q); if (i) p.lineTo(x, y); else p.moveTo(x, y); }); return p; };
    const line = (p: Path2D, color: string, w: number) => { g.strokeStyle = color; g.lineWidth = w; g.stroke(p); };
    if (scene.route) { const p = path(scene.route); line(p, INK, 6.5); line(p, PAPER, 3.8); g.setLineDash([9, 7]); g.lineDashOffset = this.still ? 0 : -(now / 45) % 16; line(p, EMBER, 3.8); g.setLineDash([]); }
    for (const l of scene.trails) { const p = path(l); line(p, edge, 11); line(p, HOT, 6.5); }
    for (const l of scene.guess) { const p = path(l); line(p, edge, 11); line(p, PAPER, 6.5); g.setLineDash([3, 9]); line(p, HOT, 5); g.setLineDash([]); }
    g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(this.words, 0, 0); g.setTransform(d, 0, 0, d, 0, 0);
    if (scene.storm) {
      g.strokeStyle = 'rgba(169, 221, 214, 0.5)'; g.lineWidth = 1.3; g.beginPath();
      for (const r of this.drops) {
        if (!this.still) { r.y += (r.v * dt) / 900; if (r.y > 1.03) { r.y = -0.05; r.x = Math.random() * 1.1; } }
        const x = r.x * (this.w + 40) - r.y * 40, y = r.y * this.h;
        g.moveTo(x, y); g.lineTo(x - r.l * 0.24, y + r.l);
      }
      g.stroke();
    }
    const far = this.cam.s < 0.09;
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    for (const b of scene.spots) {
      const [x, y] = this.px(b.at), on = b.id === scene.picked, r = on ? 18 : far ? 6 : 12;
      g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath();
      if (on) { g.strokeStyle = PAPER; g.lineWidth = 8; g.stroke(); }
      g.fillStyle = b.open ? '#F3B61F' : '#FFFAEE'; g.fill(); g.strokeStyle = INK; g.lineWidth = far ? 1.4 : 2.2; g.stroke();
      if (!far) { g.fillStyle = INK; g.font = `800 ${Math.round(r * 1.15)}px "Bricolage Grotesque", system-ui, sans-serif`; g.fillText(b.open ? '!' : '?', x, y + r * 0.4); }
    }
    for (const m of scene.marks) {
      const [x, y] = this.px(m.at);
      g.beginPath(); g.arc(x, y, 11, 0, 7); g.fillStyle = m.kind === 'fixed' ? '#25B3A0' : EMBER; g.fill(); g.strokeStyle = INK; g.lineWidth = 2.4; g.stroke();
      g.beginPath(); if (m.kind === 'fixed') { g.moveTo(x - 5, y); g.lineTo(x - 1, y + 4); g.lineTo(x + 5, y - 4); } else { g.moveTo(x, y + 5); g.lineTo(x, y - 5); g.moveTo(x - 4, y - 1); g.lineTo(x, y - 5); g.lineTo(x + 4, y - 1); } g.stroke();
    }
    if (scene.end) {
      const [x, y] = this.px(scene.end);
      g.fillStyle = PAPER; g.fillRect(x, y - 34, 26, 18); g.fillStyle = INK; for (let i = 0; i < 6; i += 2) g.fillRect(x + (i % 3) * 8.7, y - 34 + (i > 2 ? 9 : 0), 8.7, 9);
      g.strokeStyle = INK; g.lineWidth = 2; g.strokeRect(x, y - 34, 26, 18); g.lineWidth = 3.4; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - 35); g.stroke();
    }
    if (scene.me) { const [x, y] = this.px(scene.me); g.beginPath(); g.arc(x, y, 9, 0, 7); g.fillStyle = EMBER; g.fill(); g.lineWidth = 3.5; g.strokeStyle = PAPER; g.stroke(); g.beginPath(); g.arc(x, y, 11.4, 0, 7); g.lineWidth = 1.8; g.strokeStyle = INK; g.stroke(); }
  }
}
