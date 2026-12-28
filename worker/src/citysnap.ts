/**
 * citysnap.ts — one ready-made copy of the city case list, so a page load costs one Firestore read.
 *
 * /api/street/*, /api/week and the Monday digests all need every recent case. Reading them from cityCases took one read
 * per case (~1,900 on 2026-12-28, and growing), per window, per isolate, every 5 minutes: a handful of visitors used
 * most of the free 50,000 reads a day. meta/citySnap1 holds the same rows, cut to the fields those pages use (slim),
 * gzipped, in one document.
 *
 * Written by the 30-minute sync after it stored its changes (refreshCitySnap: re-reads only the cases it touched) and
 * rebuilt in full once a day (rebuildCitySnap), so anything a run missed heals by itself. Readers never write it. A copy
 * that is missing, unreadable or older than STALE_MS is ignored, and street.ts reads the cases one by one as before.
 */
import type { Store } from './contracts.js';

export const SNAP_META = 'citySnap1';
/** Deeper than any window asked for: 90 days + the 60-day close lookback, and room for the day between rebuilds. */
export const SNAP_DAYS = 153;
export const SNAP_ROWS = 6000;
export const STALE_MS = 36 * 3_600_000;
/** Firestore's limit is 1 MiB a document. 1,900 cases take about 0.15 MB. */
const MAX_CHARS = 1_000_000;

type Row = Record<string, unknown>;
interface SnapDoc { at?: string; gz?: string }

/** What street.ts and week.ts read from a case. The city's answers stay out: only one case's own page shows them. */
function slim(c: Row): Row {
  const d = (c.detail ?? null) as { resolution?: unknown; resolutionDate?: unknown } | null;
  const out: Row = { id: c.id, caseType: c.caseType, category: c.category, street: c.street, status: c.status, createdAt: c.createdAt,
    firstSeenAt: c.firstSeenAt, statusSeen: c.statusSeen, lat: c.lat, lng: c.lng };
  if (d) out.detail = { resolution: d.resolution ?? null, resolutionDate: d.resolutionDate ?? null };
  return out;
}

const day = (now: number) => new Date(now - SNAP_DAYS * 86_400_000).toISOString().slice(0, 10);
const created = (c: Row) => (typeof c.createdAt === 'string' ? c.createdAt : '');

async function pack(rows: Row[]): Promise<string> {
  const bytes = new Uint8Array(await new Response(new Blob([JSON.stringify(rows)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function unpack(gz: string): Promise<Row[]> {
  const bytes = Uint8Array.from(atob(gz), (ch) => ch.charCodeAt(0));
  return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json() as Row[];
}

/** The stored rows, newest first, or null when there is no copy to trust. Never throws. */
export async function readCitySnap(store: Store, now = Date.now()): Promise<Row[] | null> {
  try {
    const doc = await store.getMeta<SnapDoc>(SNAP_META);
    if (!doc?.gz || !doc.at || now - Date.parse(doc.at) > STALE_MS) return null;
    return await unpack(doc.gz);
  } catch (e) { console.error('[citysnap] read failed:', e instanceof Error ? e.message : e); return null; }
}

async function write(store: Store, rows: Row[], now: number): Promise<void> {
  const since = day(now);
  const kept = rows.filter((c) => created(c) >= since).sort((a, b) => created(b).localeCompare(created(a))).slice(0, SNAP_ROWS);
  const gz = await pack(kept);
  if (gz.length > MAX_CHARS) throw new Error(`snapshot too big: ${gz.length}`);
  await store.setMeta(SNAP_META, { at: new Date(now).toISOString(), n: kept.length, gz });
}

/** Everything, read case by case. */
export async function rebuildCitySnap(store: Store, now = Date.now()): Promise<void> {
  await write(store, (await store.listCityCasesSince(day(now), SNAP_ROWS)).map(slim), now);
}

/** After a sync: the cases it touched, read again and put in place. With no copy to start from, everything. */
export async function refreshCitySnap(store: Store, touched: Iterable<string>, now = Date.now()): Promise<void> {
  const ids = [...new Set(touched)];
  const rows = await readCitySnap(store, now);
  if (!rows) return rebuildCitySnap(store, now);
  if (!ids.length) return;
  const byId = new Map(rows.map((c) => [String(c.id), c]));
  for (const c of await store.fetchCityCases(ids)) byId.set(String(c.id), slim(c));
  await write(store, [...byId.values()], now);
}
