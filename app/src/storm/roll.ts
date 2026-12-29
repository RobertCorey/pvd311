/**
 * What a walker did (/storm): routes patrolled and problems photographed (and corners checked in at, before patrols). A problem's photo is shrunk, and kept in
 * IndexedDB only until it is dealt with; the list itself (no photo, a 96 px thumbnail) is in localStorage.
 */
import { compressImage } from '../lib/geo';
import { idbTx, type StoreSpec } from '../lib/idb';
import { SPOT_METERS, samePhoto } from '@shared/stormPoints';

export interface Print {
  id: string;
  /** Problem only; empty for a check-in. */
  thumb: string;
  /** New York day it happened, and when. */
  day: string;
  t?: number;
  lat: number;
  lng: number;
  corner: string | null;
  /** The nearest named corner, in English as the city writes it; `near` when it is not the place itself. */
  place: string;
  near?: boolean;
  hood: string | null;
  kind: 'checkin' | 'problem';
  /** Check-in only: the shortest walk from the one before, empty when there is none. Never sent. */
  way?: [number, number][];
  /** Problem only: the report category. */
  what?: string;
  /** Blocked drain only: they are clearing it themselves; then the bonus they drew. Nothing goes to the city. */
  clearing?: boolean;
  cleared?: number;
  dhash: string | null;
  /** new: a check-in the server doesn't have yet · ok: it does · no: didn't count (`why`) · todo: a problem, on its way once it is in lib/draft's sentDrafts, otherwise still to send · done: a drain they cleared. */
  state: 'new' | 'ok' | 'no' | 'todo' | 'done';
  why?: string;
  /** Problem only: the last news about its report shown to the walker, so each is celebrated once. */
  told?: 'way' | 'city' | 'off';
  /** Goes up when a step is undone, so the undone copy in storage or in another tab doesn't win. */
  rev?: number;
}
/** A route walked and marked clear. The corners and the line stay on this phone: they say where someone lives. */
export interface Patrol { id: string; minutes: number; day: string; t: number; corners: { id: string; lat: number; lng: number }[]; path: [number, number][]; meters: number; state: 'new' | 'ok' | 'no'; why?: string }
export interface Shot { id: string; photo: Blob; thumb: string; gps: { lat: number; lng: number }; dhash: string | null }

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

const RANK = { new: 0, todo: 1, done: 2, ok: 2, no: 2 } as const;
/** Two tabs keep one list (email sign-in opens a second one): every print once, the one further along. */
export function merge<T extends { id: string; state: Print['state']; rev?: number }>(a: readonly T[], b: readonly T[]): T[] {
  const out = new Map(a.map((p) => [p.id, p]));
  for (const p of b) { const q = out.get(p.id); const later = (p.rev ?? 0) - (q?.rev ?? 0); if (!q || later > 0 || (!later && RANK[p.state] > RANK[q.state])) out.set(p.id, p); }
  return [...out.values()];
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

/** Read, shrink and thumbnail one photo. Null when it isn't a picture this browser can open. */
export async function develop(file: File): Promise<Omit<Shot, 'gps'> | null> {
  try {
    const photo = await compressImage(file, 300 * 1024, 1024);
    if (photo === file && file.type !== 'image/jpeg') return null;
    const bmp = await createImageBitmap(photo), c = document.createElement('canvas'), side = Math.min(bmp.width, bmp.height);
    c.width = c.height = 144;
    c.getContext('2d')!.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 144, 144);
    const dhash = dhashOf(bmp);
    bmp.close();
    return { id: crypto.randomUUID(), photo, thumb: c.toDataURL('image/jpeg', 0.6), dhash };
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
