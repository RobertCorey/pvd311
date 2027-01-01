/** What the Walk tab keeps, on this phone only: the paint, the walk under way, and patrols on their way to the server. */
import { apiFetch, parseError, withTimeout } from '../api/client';
import { authHeaders } from '../lib/auth';
import type { Route } from '../storm/route';
import type { StormCheck, StormDrain, StormPatrol } from '@shared/stormPoints';
import type { Junk } from '../storm/junk';
import type { Line } from './line';
import { LASTS, wear, type At, type Paint } from './paint';

export interface Found { id: string; what: string; at: At; place: string; how: 'sent' | 'fixed'; day: string; thumb: string; /** A cleared drain's bonus. */ x?: number }
/** The walk under way. `route` is null on a freestyle. */
export interface Out { route: Route | null; t: number; line: Line; found: Found[]; /** Points when they set out, to notice a new rank. */ from?: number }
export interface Done { id: string; minutes: number; day: string }
interface Kept { /** The street map the paint's block numbers belong to. */ map?: string; paint: [number, number][]; out: Out | null; patrols: Done[];
  /** Metres on foot, ever. */ meters?: number; /** Days out, as this phone saw them. */ days?: string[]; /** Patches already shown. */ patches?: string[]; /** What turned up on walks (storm/junk.ts). */ junk?: Junk[];
  /** Been through the cards; the day each mode's clip last played. */ how?: boolean; clip?: Partial<Record<'patrol' | 'freestyle', string>> }

const KEY = 'fixmypvd.walk.v1';
export function load(): Kept {
  try { const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null; if (k && Array.isArray(k.paint)) return { ...k, out: k.out ?? null, patrols: k.patrols ?? [] }; } catch { /* private mode */ }
  return { paint: [], out: null, patrols: [] };
}
/** Only the given parts change, so a second tab's paint isn't lost. */
export function save(part: Partial<Kept>): void {
  try { localStorage.setItem(KEY, JSON.stringify({ ...load(), ...part })); } catch { /* full or private: this visit still works */ }
}
export function loadPaint(map: string, now: number): Paint {
  const k = load();
  return new Map(k.map === map ? k.paint.filter(([, t]) => wear(t, now) < LASTS / 7) : []);
}

export interface Mine { checks: StormCheck[]; patrols: StormPatrol[]; drains: StormDrain[] }
async function ask(path: string, init: RequestInit = {}, ms = 20_000): Promise<Mine> {
  const t = withTimeout(ms);
  try {
    const r = await apiFetch(`/api/walk/${path}`, { ...init, signal: t.signal, headers: { ...init.headers, ...(await authHeaders()) } });
    if (!r.ok) throw await parseError(r);
    return (await r.json()) as Mine;
  } finally { t.done(); }
}
export const getMine = () => ask('me');
/** How long and which day. Never where. */
export const sendPatrols = (patrols: readonly Done[]) => ask('patrol', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ patrols: patrols.slice(0, 50) }) });
/** A drain they cleared: both photos for the check, never the place. */
export function sendDrain(id: string, day: string, before: Blob, after: Blob): Promise<Mine> {
  const body = new FormData();
  body.set('id', id); body.set('day', day); body.set('before', before, 'before.jpg'); body.set('after', after, 'after.jpg');
  return ask('drain', { method: 'POST', body }, 45_000);
}
