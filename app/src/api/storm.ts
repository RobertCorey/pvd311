// The After-Storm Walk's shared count: GET /api/storm (worker/src/api.ts). Null on any failure; the page then leaves the line out.
import { STORM_KINDS, type StormKind, type StormTally } from '@shared/storm';
import { apiFetch, withTimeout } from './client';

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export async function getStorm(): Promise<StormTally | null> {
  const t = withTimeout(8_000);
  try {
    const resp = await apiFetch('/api/storm', { signal: t.signal });
    if (!resp.ok) return null;
    const d = (await resp.json()) as Partial<StormTally>;
    const kinds = Object.fromEntries(STORM_KINDS.map((k) => [k, n(d.kinds?.[k])])) as Record<StormKind, number>;
    return { sent: n(d.sent), people: n(d.people), kinds };
  } catch { return null; } finally { t.done(); }
}
