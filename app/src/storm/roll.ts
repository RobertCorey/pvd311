/**
 * The walker's roll of film (/storm): what one picked photo turns into. Photos are read one at a time, shrunk, and kept in
 * IndexedDB only until they are dealt with; the list of finished prints (no photo, a 96 px thumbnail) is in localStorage.
 */
import { compressImage, readExifGps } from '../lib/geo';
import { idbTx, type StoreSpec } from '../lib/idb';
import { SPOT_METERS, samePhoto } from '@shared/stormPoints';

export interface Print {
  id: string;
  thumb: string;
  /** New York day the photo was taken (or picked, when the photo doesn't say). */
  day: string;
  lat: number;
  lng: number;
  corner: string | null;
  /** The nearest named corner, in English as the city writes it; `near` when it is not the place itself. */
  place: string;
  near?: boolean;
  hood: string | null;
  /** Where the photo itself says it was, when `lat`/`lng` is the corner: what the city needs if it turns out to be a problem. */
  raw?: { lat: number; lng: number };
  /** The corner was only our guess: asked about before a report goes out. */
  guessed?: boolean;
  kind: 'clear' | 'problem';
  /** Problem only: the report category. */
  what?: string;
  dhash: string | null;
  /** new: photo not checked yet · ok: scored · no: didn't count (`why`) · todo: a problem still to report · done: its report form was opened and sent. */
  state: 'new' | 'ok' | 'no' | 'todo' | 'done';
  why?: string;
  /** Problem only: the last news about its report shown to the walker, so each is celebrated once. */
  told?: 'way' | 'city';
  /** Goes up when a step is undone, so the undone copy in storage or in another tab doesn't win. */
  rev?: number;
  /** The server's own time for the check: how its list and ours are matched. */
  at?: string;
}
export interface Shot { id: string; photo: Blob; thumb: string; takenAt: number | null; gps: { lat: number; lng: number } | null; dhash: string | null; /** We guessed its place and were wrong: no second guess, and it keeps its day. */ asked?: boolean; day?: string; /** Taken in the app, standing there. */ spot?: boolean }

const SPEC: StoreSpec = { db: 'fixmypvd-storm', store: 'photos' };
/** This visit's photos when the browser won't store them (private mode, full phone). */
const held = new Map<string, Blob>();
/** Bytes, not a Blob: on iPhones a Blob read back from IndexedDB can go dead (lost report, 2026-10-20). */
export const photos = {
  put: async (id: string, b: Blob) => { try { const bytes = await b.arrayBuffer(); await idbTx<IDBValidKey>(SPEC, 'readwrite', (s) => s.put(bytes, id)); } catch { held.set(id, b); } },
  /** Null when the photo is gone for good; throws when the store can't be read right now. */
  get: async (id: string): Promise<Blob | null> => {
    const h = held.get(id);
    if (h) return h;
    const b = await idbTx<ArrayBuffer | undefined>(SPEC, 'readonly', (s) => s.get(id));
    return b ? new Blob([b], { type: 'image/jpeg' }) : null;
  },
  drop: (id: string) => { held.delete(id); return idbTx<undefined>(SPEC, 'readwrite', (s) => s.delete(id)).catch(() => undefined); },
};

/** Photos picked but not sorted yet: they survive a reload, a call, or "later". */
const ROLL = 'fixmypvd.storm.roll';
type Kept = Omit<Shot, 'photo'>;
const kept = (): Kept[] => { try { const v: unknown = JSON.parse(localStorage.getItem(ROLL) ?? '[]'); return Array.isArray(v) ? v as Kept[] : []; } catch { return []; } };
const keep = (list: Kept[]) => { try { if (list.length) localStorage.setItem(ROLL, JSON.stringify(list)); else localStorage.removeItem(ROLL); } catch { /* full or private: they last as long as the page */ } };
export const roll = {
  // By id, on what is stored now: another tab may have a roll of its own.
  add: (shots: readonly Shot[]) => keep([...kept().filter((k) => !shots.some((s) => s.id === k.id)), ...shots.map(({ photo: _, ...s }) => s)]),
  remove: (id: string) => keep(kept().filter((k) => k.id !== id)),
  load: async (): Promise<Shot[]> => {
    try {
      const out: Shot[] = [];
      for (const s of kept()) { const photo = await photos.get(s.id); if (photo) out.push({ ...s, photo }); }
      return out;
    } catch { return []; }
  },
};

const RANK = { new: 0, todo: 1, done: 2, ok: 2, no: 2 } as const;
/** Two tabs keep one list (email sign-in opens a second one): every print once, the one further along. */
export function merge(a: readonly Print[], b: readonly Print[]): Print[] {
  const out = new Map(a.map((p) => [p.id, p]));
  for (const p of b) { const q = out.get(p.id); const later = (p.rev ?? 0) - (q?.rev ?? 0); if (!q || later > 0 || (!later && RANK[p.state] > RANK[q.state])) out.set(p.id, p); }
  return [...out.values()];
}

/** When the photo was taken, from its EXIF (local time, so it is read as Providence time); null when it doesn't say. */
export async function readTakenAt(file: Blob): Promise<number | null> {
  const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
  if (v.byteLength < 12 || v.getUint16(0) !== 0xffd8) return null;
  for (let off = 2; off < v.byteLength - 10; off += 2 + v.getUint16(off + 2)) {
    if (v.getUint16(off) !== 0xffe1 || v.getUint32(off + 4) !== 0x45786966) continue;
    const tiff = off + 10, le = v.getUint16(tiff) === 0x4949;
    const u16 = (p: number) => v.getUint16(p, le), u32 = (p: number) => v.getUint32(p, le);
    const find = (ifd: number, tag: number) => { for (let i = 0, n = u16(ifd); i < n; i++) { const e = ifd + 2 + i * 12; if (u16(e) === tag) return e; } return 0; };
    const exif = find(tiff + u32(tiff + 4), 0x8769), e = exif && find(tiff + u32(exif + 8), 0x9003);
    if (!e) return null;
    let s = '';
    for (let i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(tiff + u32(e + 8) + i));
    const m = /^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)$/.exec(s);
    return m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}-05:00`) || null : null;
  }
  return null;
}

/** 64-bit difference hash, 16 hex digits: the same picture re-saved keeps it. */
function dhashOf(src: CanvasImageSource): string | null {
  const c = document.createElement('canvas'); c.width = 9; c.height = 8;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(src, 0, 0, 9, 8);
  const d = g.getImageData(0, 0, 9, 8).data, lum = (x: number, y: number) => { const i = (y * 9 + x) * 4; return d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; };
  let hex = '';
  for (let y = 0; y < 8; y++) { let b = 0; for (let x = 0; x < 8; x++) b = (b << 1) | (lum(x, y) > lum(x + 1, y) ? 1 : 0); hex += b.toString(16).padStart(2, '0'); }
  return hex;
}

/** Read, shrink and thumbnail one picked file. Null when it isn't a picture this browser can open (HEIC on Android). */
export async function develop(file: File): Promise<Shot | null> {
  const [gps, takenAt] = await Promise.all([readExifGps(file).catch(() => null), readTakenAt(file).catch(() => null)]);
  try {
    const photo = await compressImage(file, 300 * 1024, 1024);
    if (photo === file && file.type !== 'image/jpeg') return null;
    const bmp = await createImageBitmap(photo), c = document.createElement('canvas'), side = Math.min(bmp.width, bmp.height);
    c.width = c.height = 144;
    c.getContext('2d')!.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 144, 144);
    const dhash = dhashOf(bmp);
    bmp.close();
    return { id: crypto.randomUUID(), photo, thumb: c.toDataURL('image/jpeg', 0.6), takenAt, gps, dhash };
  } catch { return null; }
}

/** Metres between two places, flat: exact enough across a neighborhood. */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  return Math.hypot((a.lng - b.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 110_540);
}
/** Why a new print can't count, checked on the phone first: the same photo again, or the same place the same day. */
export function repeats(prints: readonly Print[], p: Pick<Print, 'dhash' | 'day' | 'corner' | 'lat' | 'lng'>): 'same_photo' | 'same_place' | null {
  const live = prints.filter((x) => x.state !== 'no');
  if (live.some((x) => samePhoto(x.dhash, p.dhash))) return 'same_photo';
  if (live.some((x) => x.day === p.day && (x.corner && p.corner ? x.corner === p.corner : metres(x, p) <= SPOT_METERS))) return 'same_place';
  return null;
}
