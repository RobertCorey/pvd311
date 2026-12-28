import { loadNeighborhoods } from '../lib/neighborhoods';
import { printed, type Home } from './home';
import { STAMPS } from './stamps';

export interface Card { title: string; dates: string; lines: readonly string[]; home: Home; foot: string }
const INK = '#16213A', EMBER = '#F4652A', PAPER = '#F7F1E6', W = 1080, H = 1350;

const picture = (svg: string) => new Promise<HTMLImageElement>((ok, no) => {
  const i = new Image();
  i.onload = () => ok(i); i.onerror = no;
  i.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 96" width="480" height="384">${svg}</svg>`)}`;
});

/** The walk as a picture to keep or post: the city, the neighborhood they covered, its stamp as far as it has printed. Nothing smaller:
 *  no streets, corners or start, so it doesn't show where anyone lives. */
export async function postcard(c: Card): Promise<Blob> {
  const el = document.createElement('canvas'); el.width = W; el.height = H;
  const g = el.getContext('2d')!;
  const face = (px: number, w = 800) => `${w} ${px}px "Bricolage Grotesque", "Bricolage Fallback", system-ui, sans-serif`;
  await document.fonts?.load(face(80)).catch(() => {});
  const nb = await loadNeighborhoods();
  g.fillStyle = INK; g.fillRect(0, 0, W, H);

  // The city, right side; the storm over what is left.
  let a = Infinity, b = Infinity, x1 = -Infinity, y1 = -Infinity;
  const k = Math.cos((41.82 * Math.PI) / 180);
  for (const rings of Object.values(nb)) for (const r of rings) for (const [lng, lat] of r) { a = Math.min(a, lng * k); x1 = Math.max(x1, lng * k); b = Math.min(b, -lat); y1 = Math.max(y1, -lat); }
  const top = 350, box = 520, s = Math.min(980 / (x1 - a), box / (y1 - b)), ox = (W - (x1 - a) * s) / 2;
  g.lineJoin = 'round';
  for (const [name, rings] of Object.entries(nb)) {
    const on = name === c.home.hood;
    g.beginPath();
    for (const r of rings) { r.forEach(([lng, lat], i) => { const x = ox + (lng * k - a) * s, y = top + (-lat - b) * s; if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.closePath(); }
    if (on) { g.save(); g.translate(7, 7); g.fillStyle = EMBER; g.fill(); g.restore(); }
    g.fillStyle = on ? PAPER : '#2A3A5F'; g.fill(); g.strokeStyle = INK; g.lineWidth = 3; g.stroke();
  }
  g.strokeStyle = 'rgba(157,187,211,.55)'; g.lineWidth = 3; g.lineCap = 'round';
  g.save(); g.beginPath();
  for (const [name, rings] of Object.entries(nb)) if (name !== c.home.hood) for (const r of rings) { r.forEach(([lng, lat], i) => { const x = ox + (lng * k - a) * s, y = top + (-lat - b) * s; if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.closePath(); }
  g.clip(); g.beginPath();
  for (let y = top; y < top + box; y += 46) for (let x = 0; x < W; x += 52) { const dx = ((y * 7) % 52), dy = ((x * 3) % 31); g.moveTo(x + dx, y + dy); g.lineTo(x + dx - 7, y + dy + 24); }
  g.stroke(); g.restore();

  g.fillStyle = PAPER; g.textBaseline = 'alphabetic';
  let size = 96; g.font = face(size);
  while (g.measureText(c.title).width > W - 120) g.font = face(size -= 4);
  g.fillText(c.title, 60, 140);
  g.fillStyle = EMBER; g.font = face(38); g.fillText(c.dates, 60, 200);
  g.fillStyle = PAPER; let px = 48; g.font = face(px);
  while (Math.max(...c.lines.map((l) => g.measureText(l).width)) > W - 120) g.font = face(px -= 2);
  c.lines.forEach((l, i) => g.fillText(l, 60, 270 + i * px * 1.2));

  const sw = 420, sh = 336, x = (W - sw) / 2, y = H - 110 - sh, art = STAMPS[c.home.hood];
  g.fillStyle = PAPER; g.fillRect(x - 12, y - 12, sw + 24, sh + 24);
  const img = art && await picture(art.svg).catch(() => null);
  if (img) g.drawImage(img, x, y, sw, sh);
  g.globalAlpha = 0.86;
  printed(c.home.n, c.home.of).forEach((on, i) => { if (!on) g.fillRect(x + (i % 4) * (sw / 4), y + Math.floor(i / 4) * (sh / 3), sw / 4, sh / 3); });
  g.globalAlpha = 1;
  g.fillStyle = PAPER; g.font = face(34); g.textAlign = 'center'; g.fillText(c.foot, W / 2, H - 44);
  return new Promise((ok, no) => { el.toBlob((x) => (x ? ok(x) : no(new Error('no blob'))), 'image/png'); });
}
