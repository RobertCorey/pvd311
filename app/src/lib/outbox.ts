// Offline outbox: reports that can't go out yet (no signal, a send that timed out,
// or too soon after the last one) are stored in IndexedDB (photo Blob included)
// and sent from the Report screen while the app is open, online and signed in.
import { ApiError, type ReportSubmission } from '../api/types';

import { idbTx, type StoreSpec } from './idb';

const SPEC: StoreSpec = { db: 'fixmypvd', store: 'outbox', options: { keyPath: 'id', autoIncrement: true } };
export interface OutboxItem {
  id?: number;
  queuedAt: number;
  /** Idempotency key sent as `clientId` so a crash between send and delete can't double-file. */
  clientId: string;
  attempts: number;
  lastError?: string;
  report: ReportSubmission;
}
export const MAX_ATTEMPTS = 3;

const tx = <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => idbTx<T>(SPEC, mode, fn);

export const outbox = {
  add: (report: OutboxItem['report'], clientId: string = crypto.randomUUID()) => tx<IDBValidKey>('readwrite', (s) => s.add({ queuedAt: Date.now(), clientId, attempts: 0, report } satisfies OutboxItem)),
  put: (item: OutboxItem) => tx<IDBValidKey>('readwrite', (s) => s.put(item)),
  /** Items still eligible for sending. */
  pending: () => tx<OutboxItem[]>('readonly', (s) => s.getAll()).then((all) => all.filter((i) => (i.attempts ?? 0) < MAX_ATTEMPTS)),
  all: () => tx<OutboxItem[]>('readonly', (s) => s.getAll()),
  remove: (id: number) => tx<undefined>('readwrite', (s) => s.delete(id)),
  count: () => tx<number>('readonly', (s) => s.count()),
};

/** How long to wait before trying the same report again, or null when waiting won't fix it. A weak signal and the
 *  60-second gap between reports are not the report's fault: they must never use up its attempts, or a walk with 20
 *  saved reports would lose most of them. */
export function retryIn(e: unknown): number | null {
  if (e instanceof ApiError) return e.code === 'rate_limited' && e.reason === 'gap' ? ((e.retryAfterSec ?? 60) + 1) * 1000 : null;
  const name = (e as Error | null)?.name;
  return name === 'AbortError' || name === 'TypeError' ? 30_000 : null; // fetch(): timed out, or no connection
}

let flushing = false;
// After a failed send we pause until the app explicitly resumes (next 'online'
// event / next open), so a permanently-rejected item can't loop.
let paused = false;
export const resumeOutbox = () => { paused = false; };
export const isOutboxPaused = () => paused;
/**
 * Send eligible items oldest-first (at most `max`); stops at the first failure and
 * records the attempt so a permanently-rejected item is retried at most MAX_ATTEMPTS
 * times (then it stays in the store, flagged, instead of looping). `waitMs` is set when the stop was only a wait.
 */
type Flushed = { sent: number; failed: number; remaining: number; waitMs?: number };
type Send = (r: OutboxItem['report'], clientId: string) => Promise<unknown>;
export async function flushOutbox(send: Send, max = Infinity): Promise<Flushed> {
  const idle = async () => ({ sent: 0, failed: 0, remaining: (await outbox.pending().catch(() => [])).length });
  if (paused) return idle();
  // Another screen or another tab is sending right now: look again in a moment, never send beside it.
  if (flushing) return { ...(await idle()), waitMs: 2000 };
  flushing = true;
  try {
    if (!navigator.locks) return await flushNow(send, max);
    return await navigator.locks.request('fixmypvd.outbox', { ifAvailable: true }, async (lock) => (lock ? flushNow(send, max) : { ...(await idle()), waitMs: 2000 }));
  } finally { flushing = false; }
}
async function flushNow(send: Send, max: number): Promise<Flushed> {
  let sent = 0, failed = 0;
  const items = (await outbox.pending()).sort((a, b) => a.queuedAt - b.queuedAt);
  for (const it of items) {
    if (sent >= max) break;
    try {
      await send(it.report, it.clientId);
      await outbox.remove(it.id!);
      sent++;
    } catch (e) {
      const waitMs = retryIn(e);
      if (waitMs !== null) return { sent, failed, remaining: (await outbox.pending()).length, waitMs };
      failed++;
      paused = true;
      await outbox.put({ ...it, attempts: (it.attempts ?? 0) + 1, lastError: (e as Error)?.message?.slice(0, 120) }).catch(() => {});
      break;
    }
  }
  return { sent, failed, remaining: (await outbox.pending()).length };
}
