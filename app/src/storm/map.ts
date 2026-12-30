/**
 * The storm map (/storm): Providence under rain, drawn on one canvas. Two prints of the same city are kept, one in the
 * storm and one in the clear; a mask of halftone dots cuts the second into the first wherever a walker found something.
 * Data: public/storm/city.json (OpenStreetMap through Overture). Nothing here knows about React, points or the network.
 */
import type { NeighborhoodTable } from '../lib/neighborhoods';
import type { Street } from './streets';

export interface CityJson { o: [number, number]; q: number; bounds: [number, number, number, number]; major: number[][]; minor: number[][]; path: number[][]; rail: number[][]; highway: number[][]; water: number[][]; river: number[][]; park: number[][] }
export interface Find { id: string; lat: number; lng: number; kind: 'checkin' | 'problem' | 'sent'; /** Radius of open sky in metres, when not the usual. */ r?: number }
export interface Scene {
  finds: readonly Find[];
  /** The neighborhood someone covers: the storm is thinner there. */
  hood: string | null;
  route: readonly [number, number][] | null;
  /** Today's ground covered, one line a patrol. */
  trail: readonly (readonly [number, number][])[];
  /** Where the route ends: that's where it gets marked clear. */
  end: { lat: number; lng: number } | null;
  start: { lat: number; lng: number } | null;
  /** Where someone already told the city about something (trouble.ts), and the one that is open below. */
  before: readonly { id: string; lat: number; lng: number; open: boolean }[];
  picked: string | null;
  /** The storm is gone (after Sunday): the whole city is in the clear. */
  over: boolean;
}
export interface Insets { top: number; right: number; bottom: number; left: number }

const INK = '#1C1838', EMBER = '#FF5B1F', PAPER = '#F4EAD3', SKY = '#A9DDD6';
interface Print { sea: string; land: string; hood: string; park: string; water: string; minor: string; major: string; highway: string; rail: string; line: string; text: string }
const STORM: Print = { sea: '#1C1838', land: '#3F3670', hood: '#6A5BB0', park: '#332B5E', water: '#1C1838', minor: '#564B8C', major: '#8C7BD0', highway: '#6A5BB0', rail: '#4A3F78', line: '#1C1838', text: '#E6DFF7' };
const CLEAR: Print = { sea: '#A9DDD6', land: '#F4EAD3', hood: '#F4EAD3', park: '#BFCB6E', water: '#A9DDD6', minor: '#DCC9A0', major: '#F3B61F', highway: '#FF7F9C', rail: '#8C7BD0', line: '#1C1838', text: INK };
/** How far the sky opens around a find, in metres, and never smaller on screen than this many px. */
const OPEN_M = { checkin: 210, problem: 260, sent: 300 } as const;
const OPEN_MIN_PX = 13;
const DOT = 6; // halftone pitch, px
const BURST_MS = 1100;

const ease = (t: number) => 1 - (1 - t) ** 3;
const pop = (t: number) => (t >= 1 ? 1 : 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export class StormMap {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly paths: Record<'minor' | 'major' | 'path' | 'rail' | 'highway' | 'water' | 'river' | 'park' | 'land', Path2D>;
  private readonly hoodPaths: { name: string; path: Path2D; cx: number; cy: number }[] = [];
  /** Named streets for close up, in metres like everything else, with the box around each. */
  private names: { name: string; pts: [number, number][]; box: [number, number, number, number] }[] = [];
  /** They moved the map themselves: it stays where they put it. */
  moved = false;
  private readonly kx: number;
  private readonly ky: number;
  private readonly west: number;
  private readonly north: number;
  /** City size in metres. */
  private readonly cw: number;
  private readonly ch: number;
  private w = 0; private h = 0; private dpr = 1;
  /** Camera: the metre at the middle of the free area, and px per metre. */
  private cam = { x: 0, y: 0, s: 0.04 };
  private fly: { from: { x: number; y: number; s: number }; to: { x: number; y: number; s: number }; t0: number; ms: number } | null = null;
  private inset: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private scene: Scene = { finds: [], hood: null, route: null, trail: [], end: null, start: null, before: [], picked: null, over: false };
  private readonly bursts = new Map<string, number>();
  private closing: { f: Find; t0: number } | null = null;
  private readonly dark = document.createElement('canvas');
  private readonly light = document.createElement('canvas');
  private readonly mask = document.createElement('canvas');
  private stale = true;
  private raf = 0; private last = 0; private visible = true; private dead = false;
  private readonly drops: { x: number; y: number; v: number; l: number }[] = [];
  private readonly io: IntersectionObserver | null;
  private readonly cloud = cloudSprite();

  private readonly canvas: HTMLCanvasElement;
  /** Reduced motion: nothing moves by itself, the camera jumps. */
  private readonly still: boolean;

  constructor(canvas: HTMLCanvasElement, city: CityJson, hoods: NeighborhoodTable, still: boolean) {
    this.canvas = canvas; this.still = still;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d canvas');
    this.ctx = ctx;
    const [w, s, e, n] = city.bounds;
    this.ky = 111_080; this.kx = 111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180);
    this.west = w; this.north = n; this.cw = (e - w) * this.kx; this.ch = (n - s) * this.ky;
    const trace = (lines: number[][], close = false) => {
      const p = new Path2D(), [ox, oy] = city.o, q = city.q;
      for (const l of lines) {
        let x = l[0], y = l[1];
        p.moveTo(...this.xy(oy + y * q, ox + x * q));
        for (let i = 2; i < l.length; i += 2) { x += l[i]; y += l[i + 1]; p.lineTo(...this.xy(oy + y * q, ox + x * q)); }
        if (close) p.closePath();
      }
      return p;
    };
    const land = new Path2D();
    for (const [name, rings] of Object.entries(hoods)) {
      const path = new Path2D(); let cx = 0, cy = 0, k = 0;
      for (const ring of rings) { ring.forEach(([lng, lat], i) => { const [x, y] = this.xy(lat, lng); if (i) path.lineTo(x, y); else path.moveTo(x, y); cx += x; cy += y; k++; }); path.closePath(); }
      land.addPath(path);
      this.hoodPaths.push({ name, path, cx: cx / k, cy: cy / k });
    }
    this.paths = { land, minor: trace(city.minor), major: trace(city.major), path: trace(city.path), rail: trace(city.rail), highway: trace(city.highway), river: trace(city.river), water: trace(city.water, true), park: trace(city.park, true) };
    this.cam = { x: this.cw / 2, y: this.ch / 2, s: 0.03 };
    for (let i = 0; i < 200; i++) this.drops.push({ x: Math.random(), y: Math.random(), v: 0.75 + Math.random() * 0.6, l: 9 + Math.random() * 11 });
    this.resize();
    this.io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(([x]) => { this.visible = x.isIntersecting; this.kick(); }) : null;
    this.io?.observe(canvas);
    document.addEventListener('visibilitychange', this.kick);
    void document.fonts?.ready.then(() => { this.stale = true; this.kick(); });
  }

  destroy() { this.dead = true; cancelAnimationFrame(this.raf); this.io?.disconnect(); document.removeEventListener('visibilitychange', this.kick); }

  private xy(lat: number, lng: number): [number, number] { return [(lng - this.west) * this.kx, (this.north - lat) * this.ky]; }
  private get mid(): [number, number] { const i = this.inset; return [(i.left + this.w - i.right) / 2, (i.top + this.h - i.bottom) / 2]; }
  private screen(x: number, y: number): [number, number] { const [mx, my] = this.mid; return [(x - this.cam.x) * this.cam.s + mx, (y - this.cam.y) * this.cam.s + my]; }
  /** The place under a point of the canvas (CSS px). */
  at(px: number, py: number): { lat: number; lng: number } {
    const [mx, my] = this.mid;
    return { lng: this.west + ((px - mx) / this.cam.s + this.cam.x) / this.kx, lat: this.north - ((py - my) / this.cam.s + this.cam.y) / this.ky };
  }
  /** The problem spot under a finger, at any zoom: the nearest one within reach. */
  spotAt(px: number, py: number): string | null {
    let best: string | null = null, d = 24;
    for (const b of this.scene.before) { const [x, y] = this.screen(...this.xy(b.lat, b.lng)), m = Math.hypot(x - px, y - py); if (m < d) { d = m; best = b.id; } }
    return best;
  }
  /** Bring a problem spot to the middle, close enough to read the streets around it, and stay there. */
  look(at: { lat: number; lng: number }) { this.flyTo(at.lat, at.lng, Math.max(this.cam.s, 0.3), 500); this.moved = true; }
  get metersPerPx() { return 1 / this.cam.s; }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const first = this.w === 0;
    this.w = r.width; this.h = r.height; this.dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const c of [this.canvas, this.dark, this.light, this.mask]) { c.width = Math.round(this.w * this.dpr); c.height = Math.round(this.h * this.dpr); }
    if (first) this.cam = this.fitCity();
    this.stale = true; this.kick();
  }
  setInsets(i: Insets) { this.inset = i; this.stale = true; this.kick(); }

  private fitCity() {
    const i = this.inset, w = this.w - i.left - i.right, h = this.h - i.top - i.bottom;
    return { x: this.cw * 0.47, y: this.ch * 0.49, s: Math.min(w / (this.cw * 0.92), h / (this.ch * 0.9)) };
  }
  private limit(c: { x: number; y: number; s: number }) { return { x: clamp(c.x, 0, this.cw), y: clamp(c.y, 0, this.ch), s: clamp(c.s, 0.02, 1.4) }; }

  update(next: Partial<Scene>) { this.scene = { ...this.scene, ...next }; this.stale = true; this.kick(); }
  /** Open the sky at a find, from nothing. */
  burst(id: string) { if (!this.still) this.bursts.set(id, performance.now()); this.stale = true; this.kick(); }

  /** The storm rolls back over a find that is no longer in the scene. */
  close(f: Find) { if (!this.still) this.closing = { f, t0: performance.now() }; this.stale = true; this.kick(); }

  setStreets(list: readonly Street[]) {
    this.names = list.map(({ name, line }) => {
      const pts = line.map(([lat, lng]) => this.xy(lat, lng)), x = pts.map((p) => p[0]), y = pts.map((p) => p[1]);
      return { name, pts, box: [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)] };
    });
    this.stale = true; this.kick();
  }

  flyCity(ms = 900) { this.go(this.fitCity(), ms); }
  flyTo(lat: number, lng: number, s = 0.3, ms = 900) { const [x, y] = this.xy(lat, lng); this.go({ x, y, s }, ms); }
  flyFit(points: readonly (readonly [number, number])[], ms = 900, pad = 26) {
    if (!points.length) return;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [lat, lng] of points) { const [x, y] = this.xy(lat, lng); a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
    const i = this.inset, w = Math.max(60, this.w - i.left - i.right - 2 * pad), h = Math.max(60, this.h - i.top - i.bottom - 2 * pad);
    this.go({ x: (a + c) / 2, y: (b + d) / 2, s: Math.min(0.6, w / Math.max(c - a, 120), h / Math.max(d - b, 120)) }, ms);
  }
  private go(to: { x: number; y: number; s: number }, ms: number) {
    to = this.limit(to); this.moved = false;
    if (this.still || ms <= 0) { this.cam = to; this.fly = null; } else this.fly = { from: { ...this.cam }, to, t0: performance.now(), ms };
    this.stale = true; this.kick();
  }
  pan(dx: number, dy: number) { this.fly = null; this.moved = true; this.cam = this.limit({ ...this.cam, x: this.cam.x - dx / this.cam.s, y: this.cam.y - dy / this.cam.s }); this.stale = true; this.kick(); }
  zoom(f: number, px = this.mid[0], py = this.mid[1]) {
    this.fly = null; this.moved = true;
    const [mx, my] = this.mid, s = clamp(this.cam.s * f, 0.02, 1.4), k = 1 / this.cam.s - 1 / s;
    this.cam = this.limit({ x: this.cam.x + (px - mx) * k, y: this.cam.y + (py - my) * k, s });
    this.stale = true; this.kick();
  }
  zoomBy(f: number) { this.go({ ...this.cam, s: this.cam.s * f }, 260); this.moved = true; }

  private readonly kick = () => { if (!this.raf && !this.dead) this.raf = requestAnimationFrame(this.frame); };

  private readonly frame = (now: number) => {
    this.raf = 0;
    if (this.dead || document.hidden || !this.visible || !this.w) return;
    const moving = !!this.fly || this.bursts.size > 0 || !!this.closing || this.stale;
    // Rain alone runs at 30 frames a second; a phone in the cold has better uses for its battery.
    if (!moving && now - this.last < 32) { this.kick(); return; }
    const dt = Math.min(60, now - this.last); this.last = now;
    if (this.fly) {
      const { from, to, t0, ms } = this.fly, t = clamp((now - t0) / ms, 0, 1), e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      const s = from.s * (to.s / from.s) ** e;
      // Keep the pan in step with the zoom, so flying out of a street doesn't slide sideways first.
      const k = Math.abs(to.s - from.s) < 1e-6 ? e : (1 / from.s - 1 / s) / (1 / from.s - 1 / to.s);
      this.cam = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, s };
      if (t >= 1) this.fly = null;
      this.stale = true;
    }
    for (const [id, t0] of this.bursts) { if (now - t0 > BURST_MS) this.bursts.delete(id); this.stale = true; }
    if (this.closing) { if (now - this.closing.t0 > BURST_MS) this.closing = null; this.stale = true; }
    if (this.stale) { this.compose(now); this.stale = this.bursts.size > 0 || !!this.closing; }
    this.paint(now, dt);
    if (!this.still && !this.scene.over) this.kick(); else if (this.fly || this.bursts.size || this.closing) this.kick();
  };

  /** One print of the city on its own canvas. */
  private print(c: HTMLCanvasElement, p: Print, storm: boolean) {
    const g = c.getContext('2d')!, { s } = this.cam, [ox, oy] = this.screen(0, 0), d = this.dpr;
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = p.sea; g.fillRect(0, 0, c.width, c.height);
    g.setTransform(d * s, 0, 0, d * s, d * ox, d * oy);
    g.lineJoin = 'round'; g.lineCap = 'round';
    if (!storm) { g.save(); g.translate(5 / s, 5 / s); g.fillStyle = '#FF7F9C'; g.fill(this.paths.land); g.restore(); } // the pink screen, a little off
    g.fillStyle = p.land; g.fill(this.paths.land);
    if (storm) { g.fillStyle = p.hood; for (const h of this.hoodPaths) if (this.scene.hood === h.name) g.fill(h.path); }
    g.save(); g.clip(this.paths.land);
    g.fillStyle = p.park; g.fill(this.paths.park);
    g.restore();
    g.fillStyle = p.water; g.fill(this.paths.water);
    const line = (path: Path2D, color: string, px: number, m: number) => { g.strokeStyle = color; g.lineWidth = Math.max(px / s, m); g.stroke(path); };
    line(this.paths.river, p.water, 1.6, 12);
    g.save(); g.clip(this.paths.land);
    if (s > 0.05) line(this.paths.minor, p.minor, s > 0.12 ? 1.4 : 0.7, 7);
    else { g.globalAlpha = 0.55; line(this.paths.minor, p.minor, 0.45, 0); g.globalAlpha = 1; }
    if (s > 0.09) { g.setLineDash([5 / s, 4 / s]); line(this.paths.path, p.major, 1, 0); g.setLineDash([]); }
    line(this.paths.major, p.major, s > 0.06 ? 1.8 : 0.9, 11);
    line(this.paths.rail, p.rail, 0.8, 4);
    line(this.paths.highway, p.highway, s > 0.06 ? 2.4 : 1.4, 14);
    g.restore();
    line(this.paths.land, p.line, storm ? 1.6 : 2.2, 0);
    // Neighborhood names, biggest gaps first; the ones that would overlap are left out.
    g.setTransform(d, 0, 0, d, 0, 0);
    if (s < 0.045 && !this.scene.route && s * this.cw < 300) return;
    const size = clamp(9 + s * 26, 10, 15);
    g.font = `800 ${size}px "Bricolage Grotesque", "Bricolage Fallback", system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    const used: [number, number, number, number][] = [];
    const marks = this.scene.finds.map((f) => this.screen(...this.xy(f.lat, f.lng))).sort((a, b) => a[1] - b[1]);
    for (const h of this.hoodPaths) {
      const [x, y0] = this.screen(h.cx, h.cy), tw = g.measureText(h.name).width / 2 + 5, th = size * 0.75;
      // Their own marks stay on top of nothing: a name under them moves below the lowest one, or goes.
      let y = y0;
      for (const [px, py] of marks) if (Math.abs(px - x) < tw + 11 && y + th > py - 24 && y - th < py + 11) y = py + 11 + th;
      if (y > y0 + 70) continue;
      if (x < -tw || x > this.w + tw || y < 0 || y > this.h) continue;
      if (used.some(([a, b, c2, e]) => x - tw < c2 && x + tw > a && y - th < e && y + th > b)) continue;
      used.push([x - tw, y - th, x + tw, y + th]);
      g.lineWidth = 3; g.lineJoin = 'round'; g.strokeStyle = p.land; g.globalAlpha = 0.85; g.strokeText(h.name, x, y);
      g.fillStyle = p.text; g.globalAlpha = storm ? 0.8 : 1; g.fillText(h.name, x, y); g.globalAlpha = 1;
    }
    if (s > 0.28 && !this.fly) this.streetNames(g, p, used);
  }

  /** Street names along their streets, where the street runs straight for as long as its name; none on top of another. */
  private streetNames(g: CanvasRenderingContext2D, p: Print, used: [number, number, number, number][]) {
    const { s } = this.cam, [ox, oy] = this.screen(0, 0), i = this.inset, free = used.slice();
    g.font = '700 12px Inter, system-ui, sans-serif'; g.lineWidth = 3.5; g.lineJoin = 'round'; g.strokeStyle = p.land; g.fillStyle = p.text;
    for (const { name, pts, box } of this.names) {
      if (box[2] * s + ox < 0 || box[0] * s + ox > this.w || box[3] * s + oy < i.top || box[1] * s + oy > this.h) continue;
      const need = (g.measureText(name).width + 14) / s;
      let run = 0, last = -Infinity; // metres along the street: here, and at the last name on it
      for (let k = 1; k < pts.length; k++) {
        const [x0, y0] = pts[k - 1];
        run += Math.hypot(pts[k][0] - x0, pts[k][1] - y0);
        if (run - last < 260 / s) continue;
        // From this point on, does it stay straight long enough?
        let j = k, len = 0;
        while (j < pts.length && len < need) { len += Math.hypot(pts[j][0] - x0, pts[j][1] - y0) - len; j++; }
        const [x1, y1] = pts[j - 1], d = Math.hypot(x1 - x0, y1 - y0);
        if (d < need) continue;
        const ux = (x1 - x0) / d, uy = (y1 - y0) / d;
        if (pts.slice(k, j - 1).some(([a, b]) => Math.abs((a - x0) * uy - (b - y0) * ux) * s > 4)) continue;
        // In the middle of what can be seen of it.
        const cx = (x0 + ux * need / 2) * s + ox, cy = (y0 + uy * need / 2) * s + oy, half = need * s / 2;
        if (cx - Math.abs(ux) * half < 2 || cx + Math.abs(ux) * half > this.w - 2 || cy - Math.abs(uy) * half < i.top || cy + Math.abs(uy) * half > this.h - 2) continue;
        const parts: [number, number, number, number][] = [];
        for (let q = -half + 8; q < half; q += 14) parts.push([cx + ux * q - 9, cy + uy * q - 9, cx + ux * q + 9, cy + uy * q + 9]);
        if (parts.some(([a, b, c, e]) => free.some(([a2, b2, c2, e2]) => a < c2 && c > a2 && b < e2 && e > b2))) continue;
        free.push(...parts); last = run;
        let angle = Math.atan2(uy, ux);
        if (angle > Math.PI / 2 || angle <= -Math.PI / 2) angle += Math.PI;
        g.save(); g.translate(cx, cy); g.rotate(angle); g.strokeText(name, 0, 0); g.fillText(name, 0, 0); g.restore();
      }
    }
  }

  private compose(now: number) {
    if (this.scene.over) { this.print(this.light, CLEAR, false); return; }
    this.print(this.dark, STORM, true);
    const holes: { x: number; y: number; r: number }[] = [];
    const end = this.closing;
    for (const f of end ? [...this.scene.finds, end.f] : this.scene.finds) {
      const [x, y] = this.screen(...this.xy(f.lat, f.lng)), t0 = this.bursts.get(f.id);
      const r = Math.max(OPEN_MIN_PX, (f.r ?? OPEN_M[f.kind]) * this.cam.s) * (f === end?.f ? 1 - ease(clamp((now - end.t0) / BURST_MS, 0, 1)) : t0 == null ? 1 : pop(clamp((now - t0) / (BURST_MS * 0.7), 0, 1)));
      if (r > 0.5 && x > -r * 1.4 && x < this.w + r * 1.4 && y > -r * 1.4 && y < this.h + r * 1.4) holes.push({ x, y, r });
    }
    const m = this.mask.getContext('2d')!;
    m.setTransform(1, 0, 0, 1, 0, 0); m.clearRect(0, 0, this.mask.width, this.mask.height);
    if (!holes.length) { const l = this.light.getContext('2d')!; l.setTransform(1, 0, 0, 1, 0, 0); l.clearRect(0, 0, this.light.width, this.light.height); return; }
    m.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); m.fillStyle = '#000';
    const [ox, oy] = this.screen(0, 0), gx = ((ox % DOT) + DOT) % DOT, gy = ((oy % DOT) + DOT) % DOT;
    m.beginPath();
    for (const { x, y, r } of holes) {
      const core = r * 0.8, rim = r * 1.18;
      m.moveTo(x + core, y); m.arc(x, y, core, 0, 7);
      for (let row = Math.floor((y - rim - gy) / DOT); row <= (y + rim - gy) / DOT; row++) {
        const py = gy + row * DOT, shift = row & 1 ? DOT / 2 : 0;
        for (let col = Math.floor((x - rim - gx) / DOT); col <= (x + rim - gx) / DOT; col++) {
          const px = gx + col * DOT + shift, dist = Math.hypot(px - x, py - y);
          if (dist < core - DOT || dist > rim) continue;
          const q = DOT * 0.78 * Math.sqrt(1 - clamp((dist - core) / (rim - core), 0, 1));
          if (q > 0.5) { m.moveTo(px + q, py); m.arc(px, py, q, 0, 7); }
        }
      }
    }
    m.fill();
    this.print(this.light, CLEAR, false);
    const l = this.light.getContext('2d')!;
    l.setTransform(1, 0, 0, 1, 0, 0); l.globalCompositeOperation = 'destination-in'; l.drawImage(this.mask, 0, 0); l.globalCompositeOperation = 'source-over';
  }

  private paint(now: number, dt: number) {
    const g = this.ctx, { w, h, dpr: d, scene } = this;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (scene.over) g.drawImage(this.light, 0, 0);
    else {
      g.drawImage(this.dark, 0, 0);
      g.setTransform(d, 0, 0, d, 0, 0);
      if (!this.still) {
        // Clouds, printed in dots like the rest, sliding over the city.
        const cw = Math.max(w, 420), chh = cw * 0.5;
        for (let i = 0; i < 3; i++) g.drawImage(this.cloud, ((now * (0.008 + i * 0.003) + i * cw * 0.9) % (w + cw * 1.3)) - cw * 1.1, h * [0.02, 0.5, 0.24][i] - chh * 0.3, cw, chh);
      }
      g.strokeStyle = 'rgba(169, 221, 214, 0.55)'; g.lineWidth = 1.3; g.lineCap = 'round'; g.beginPath();
      const n = Math.round(clamp((w * h) / 1500, 70, 200));
      for (let i = 0; i < n; i++) {
        const r = this.drops[i];
        if (!this.still) { r.y += (r.v * dt) / 900; if (r.y > 1.03) { r.y = -0.05; r.x = Math.random() * 1.1; } }
        const x = r.x * (w + 40) - r.y * 40, y = r.y * h;
        g.moveTo(x, y); g.lineTo(x - r.l * 0.24, y + r.l);
      }
      g.stroke();
      if (scene.finds.length || this.closing) { g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(this.light, 0, 0); }
    }
    g.setTransform(d, 0, 0, d, 0, 0);
    this.earlier(g);
    this.route(g, now);
    this.marks(g, now);
  }

  /** Problem spots: a road-work diamond, ! still on the city's list, ? closed by the city. Far out, only a speck. */
  private earlier(g: CanvasRenderingContext2D) {
    const near = this.cam.s >= 0.09, list = this.scene.before, on = list.find((b) => b.id === this.scene.picked);
    g.lineJoin = 'round'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    for (const b of on ? [...list.filter((x) => x !== on), on] : list) {
      const [x, y] = this.screen(...this.xy(b.lat, b.lng)), r = b === on ? 19 : near ? 13 : 4.5;
      if (x < -20 || x > this.w + 20 || y < -20 || y > this.h + 20) continue;
      g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath();
      if (b === on) { g.strokeStyle = '#E8336D'; g.lineWidth = 9; g.stroke(); }
      g.fillStyle = b.open ? '#F3B61F' : '#FFFAEE'; g.fill(); g.strokeStyle = INK; g.lineWidth = r > 5 ? 2.2 : 1.2; g.stroke();
      if (r < 5) continue;
      g.fillStyle = INK; g.font = `800 ${Math.round(r * 1.15)}px "Bricolage Grotesque", "Bricolage Fallback", system-ui, sans-serif`; g.fillText(b.open ? '!' : '?', x, y + r * 0.4);
    }
  }

  private route(g: CanvasRenderingContext2D, now: number) {
    const { route, end, start } = this.scene;
    const been = new Path2D();
    for (const way of this.scene.trail) way.forEach(([lat, lng], i) => { const [x, y] = this.screen(...this.xy(lat, lng)); if (i) been.lineTo(x, y); else been.moveTo(x, y); });
    g.lineJoin = 'round'; g.lineCap = 'round';
    for (const [color, width] of [[INK, 9], ['#F3B61F', 5]] as const) { g.strokeStyle = color; g.lineWidth = width; g.stroke(been); }
    if (route && route.length > 1) {
      const p = new Path2D();
      route.forEach(([lat, lng], i) => { const [x, y] = this.screen(...this.xy(lat, lng)); if (i) p.lineTo(x, y); else p.moveTo(x, y); });
      g.lineJoin = 'round'; g.lineCap = 'round';
      g.strokeStyle = INK; g.lineWidth = 7.5; g.stroke(p);
      g.strokeStyle = PAPER; g.lineWidth = 4.5; g.stroke(p);
      g.strokeStyle = EMBER; g.lineWidth = 4.5; g.setLineDash([9, 7]); g.lineDashOffset = this.still ? 0 : -(now / 45) % 16; g.stroke(p); g.setLineDash([]);
    }
    if (start) {
      const [x, y] = this.screen(...this.xy(start.lat, start.lng));
      g.beginPath(); g.arc(x, y, 8, 0, 7); g.fillStyle = EMBER; g.fill(); g.lineWidth = 3; g.strokeStyle = PAPER; g.stroke(); g.beginPath(); g.arc(x, y, 9.8, 0, 7); g.lineWidth = 1.5; g.strokeStyle = INK; g.stroke();
    }
    if (end) { // a checkered flag, its pole on the spot
      const [x, y] = this.screen(...this.xy(end.lat, end.lng));
      g.lineJoin = 'round'; g.lineCap = 'round'; g.strokeStyle = INK; g.fillStyle = PAPER;
      g.beginPath(); g.rect(x, y - 34, 26, 18); g.fill();
      g.fillStyle = INK; for (let i = 0; i < 6; i++) g.fillRect(x + (i % 3) * 8.7, y - 34 + (i > 2 ? 9 : 0), i % 2 ? 0 : 8.7, 9);
      g.lineWidth = 2; g.strokeRect(x, y - 34, 26, 18);
      g.lineWidth = 5; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - 35); g.stroke();
      g.lineWidth = 2; g.strokeStyle = EMBER; g.stroke();
    }
  }

  private marks(g: CanvasRenderingContext2D, now: number) {
    const small = this.cam.s < 0.07;
    for (const f of this.scene.finds) {
      const [x, y] = this.screen(...this.xy(f.lat, f.lng)), t0 = this.bursts.get(f.id), t = t0 == null ? 1 : clamp((now - t0) / BURST_MS, 0, 1);
      if (t < 1) { // one ring runs out from the find
        g.beginPath(); g.arc(x, y, ease(t) * Math.max(60, (f.r ?? OPEN_M[f.kind]) * this.cam.s * 1.6), 0, 7); g.lineWidth = 3 * (1 - t) + 0.5; g.globalAlpha = 1 - t; g.strokeStyle = f.kind === 'checkin' ? SKY : EMBER; g.stroke(); g.globalAlpha = 1;
      }
      const r = (small ? 4 : 7.5) * pop(clamp(t * 1.6, 0, 1));
      if (r <= 0) continue;
      g.lineWidth = small ? 1.4 : 2; g.strokeStyle = INK;
      if (f.kind === 'checkin') drop(g, x, y, r * 0.95, '#25B3A0', INK);
      else { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = f.kind === 'sent' ? EMBER : PAPER; g.fill(); g.strokeStyle = f.kind === 'sent' ? INK : EMBER; g.lineWidth = small ? 1.8 : 3; g.stroke(); }
    }
  }
}

function drop(g: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string | null, stroke: string) {
  g.beginPath(); g.moveTo(x, y - r * 1.7); g.bezierCurveTo(x + r * 0.5, y - r * 0.9, x + r, y - r * 0.4, x + r, y + r * 0.2); g.arc(x, y + r * 0.2, r, 0, Math.PI); g.bezierCurveTo(x - r, y - r * 0.4, x - r * 0.5, y - r * 0.9, x, y - r * 1.7); g.closePath();
  if (fill) { g.fillStyle = fill; g.fill(); }
  g.strokeStyle = stroke; g.lineWidth = Math.max(1, r * 0.22); g.stroke();
}

/** One cloud, once, as halftone dots: big and touching in the middle, thinning to nothing at the edge. */
function cloudSprite(): HTMLCanvasElement {
  const c = document.createElement('canvas'), W = 840, H = 420, step = 11;
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  if (!g) return c;
  const puffs = [[190, 250, 110], [330, 180, 140], [500, 200, 150], [640, 260, 105], [420, 280, 150], [280, 290, 110], [560, 290, 110]];
  g.fillStyle = 'rgba(20, 15, 44, 0.46)'; g.beginPath();
  for (let row = 0; row * step < H; row++) for (let x = row & 1 ? step / 2 : 0, y = row * step; x < W; x += step) {
    let d = 0;
    for (const [a, b, r] of puffs) d = Math.max(d, 1 - Math.hypot(x - a, y - b) / r);
    const q = step * 0.62 * Math.sqrt(clamp(d * 1.7, 0, 1));
    if (q > 0.8) { g.moveTo(x + q, y); g.arc(x, y, q, 0, 7); }
  }
  g.fill();
  return c;
}
