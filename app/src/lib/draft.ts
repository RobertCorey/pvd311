// One composed-but-unsent report, persisted across the sign-in round trip
// (email-link opens a new page) and across an accidental reload. Photo is stored
// as a Blob in both cases, so a reload keeps it.
import { idbTx, type StoreSpec } from './idb';

const SPEC: StoreSpec = { db: 'fixmypvd-draft', store: 'draft' };
const KEY = 'current';

export interface Draft {
  savedAt: number;
  category: string;
  address: string;
  lat: number | null;
  lng: number | null;
  extra: Record<string, string>;
  description: string;
  descriptionOriginal: string | null;
  photo: Blob | null;
  /** The report's idempotency key, so a draft opened twice (a reload, the storm map's list) can't file twice. */
  clientId?: string;
  /**
   * Why it was parked. 'sign_in' = the send round trip (photo kept);
   * 'autosave' = debounced while composing, restored on reload (photo kept).
   */
  reason: 'sign_in' | 'autosave';
}

const SENT = 'fixmypvd.sent';
/** Keys of the last drafts sent (or queued to send) from this phone, for whoever opened the form with one (/storm). */
export const sentDrafts = {
  all: (): string[] => { try { const v: unknown = JSON.parse(localStorage.getItem(SENT) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } },
  add: (id: string) => { try { localStorage.setItem(SENT, JSON.stringify([...sentDrafts.all(), id].slice(-100))); } catch { /* private mode */ } },
  remove: (id: string) => { try { localStorage.setItem(SENT, JSON.stringify(sentDrafts.all().filter((x) => x !== id))); } catch { /* private mode */ } },
};

const tx = <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => idbTx<T>(SPEC, mode, fn);

const DAY_MS = 24 * 60 * 60 * 1000;
/** A report someone tapped Send on and couldn't sign in for is worth keeping longer than one still being written. */
const maxAge = (d: Draft) => (d.reason === 'sign_in' ? 7 * DAY_MS : DAY_MS);

export const draftStore = {
  /** Resolves true when the draft is durably stored; false when IndexedDB is unavailable (private mode, quota). */
  save: (d: Omit<Draft, 'savedAt'>): Promise<boolean> => tx<IDBValidKey>('readwrite', (s) => s.put({ ...d, savedAt: Date.now() } satisfies Draft, KEY)).then(() => true).catch(() => false),
  load: async (): Promise<Draft | null> => {
    try {
      const d = await tx<Draft | undefined>('readonly', (s) => s.get(KEY));
      if (!d) return null;
      if (Date.now() - d.savedAt > maxAge(d)) { await draftStore.clear(); return null; }
      return d;
    } catch { return null; }
  },
  clear: () => tx<undefined>('readwrite', (s) => s.delete(KEY)).then(() => undefined).catch(() => undefined),
};
