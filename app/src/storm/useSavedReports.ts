import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { submitReport } from '../api/client';
import { MAX_ATTEMPTS, flushOutbox, isOutboxPaused, outbox, resumeOutbox, type OutboxItem } from '../lib/outbox';

/**
 * Reports saved on this phone, sent from /storm too: someone who sends five problems in a row is on the storm map, not the
 * report form, while the server's minute between reports runs out. Same rules as the form (lib/outbox): one at a time,
 * only signed in and online, and a refused report stops the line.
 */
export function useSavedReports(signedIn: boolean, onSent: () => void) {
  const [items, setItems] = useState<OutboxItem[] | null>(null);
  const [turn, setTurn] = useState(0);
  const [refused, setRefused] = useState(isOutboxPaused);
  const told = useRef(onSent);
  told.current = onSent;
  const read = useCallback(() => outbox.all().then(setItems, () => setItems([])), []);
  useEffect(() => { void read(); }, [read]);
  const due = (items ?? []).filter((i) => i.attempts < MAX_ATTEMPTS).length;
  const again = useCallback(() => { resumeOutbox(); setRefused(false); setTurn((n) => n + 1); }, []);
  const timer = useRef(0), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; clearTimeout(timer.current); }; }, []);
  useEffect(() => {
    if (!due || !signedIn || !navigator.onLine || isOutboxPaused()) return;
    flushOutbox(submitReport, 1).then(async ({ sent, failed, waitMs }) => {
      if (!here.current) return;
      if (sent) told.current();
      if (failed) setRefused(true);
      if (waitMs) { clearTimeout(timer.current); timer.current = window.setTimeout(() => setTurn((n) => n + 1), waitMs); }
      await read(); // one fewer to send runs this again
    }).catch(() => {});
  }, [due, signedIn, turn, read]);
  useEffect(() => {
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [again]);
  return useMemo(() => {
    const ids = (stuck: boolean) => new Set((items ?? []).filter((i) => (i.attempts >= MAX_ATTEMPTS) === stuck).map((i) => i.clientId));
    return {
      /** False until the outbox was read: until then nobody is told that a report left. */
      known: items !== null,
      waiting: ids(false),
      /** Refused three times: it never goes by itself, so it is offered again as something to look over. */
      stuck: ids(true),
      /** Something was just added to the outbox. */
      reload: read,
      /** The server said no to one: nothing more goes until `again`. */
      refused, again,
      find: (clientId: string) => items?.find((i) => i.clientId === clientId) ?? null,
      forget: async (clientId: string) => { for (const i of await outbox.all().catch(() => [])) if (i.clientId === clientId && i.id != null) await outbox.remove(i.id).catch(() => undefined); again(); await read(); },
    };
  }, [items, read, refused, again]);
}
