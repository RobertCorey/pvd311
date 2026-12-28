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
  place: string;
  hood: string | null;
  kind: 'clear' | 'problem';
  /** Problem only: the report category. */
  what?: string;
  dhash: string | null;
  /** new: photo not checked yet · ok: scored · no: didn't count (`why`) · todo: a problem still to report · done: its report form was opened and sent. */
  state: 'new' | 'ok' | 'no' | 'todo' | 'done';
  why?: string;
  /** The server's own time for the check: how its list and ours are matched. */
  at?: string;
}
export interface Shot { id: string; photo: Blob; thumb: string; takenAt: number | null; gps: { lat: number; lng: number } | null; dhash: string | null }

const SPEC: StoreSpec = { db: 'fixmypvd-storm', store: 'photos' };
/** Bytes, not a Blob: on iPhones a Blob read back from IndexedDB can go dead (lost report, 2026-10-20). */
export const photos = {
  put: async (id: string, b: Blob) => { const bytes = await b.arrayBuffer(); await idbTx<IDBValidKey>(SPEC, 'readwrite', (s) => s.put(bytes, id)); },
  get: async (id: string): Promise<Blob | null> => { const b = await idbTx<ArrayBuffer | undefined>(SPEC, 'readonly', (s) => s.get(id)).catch(() => undefined); return b ? new Blob([b], { type: 'image/jpeg' }) : null; },
  drop: (id: string) => idbTx<undefined>(SPEC, 'readwrite', (s) => s.delete(id)).catch(() => undefined),
};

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
