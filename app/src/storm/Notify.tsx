import { useEffect, useState, type FormEvent } from 'react';
import { STORM_START } from '@shared/storm';
import { ApiError } from '../api/types';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { env } from './env';

const KEY = 'fixmypvd.storm.notify';
const kept = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

/** /storm before it opens: when it opens, and one email address to be told. No account, one email (worker/src/stormopen.ts). */
export default function Notify() {
  const { t, lang } = useI18n();
  const [now, setNow] = useState(env.now());
  useEffect(() => { const id = setInterval(() => setNow(env.now()), 15_000); return () => clearInterval(id); }, []);
  const left = Math.max(1, Math.ceil((Date.parse(STORM_START) - now) / 60_000)), h = Math.floor(left / 60), m = left % 60;

  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(kept);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(e: FormEvent) {
    e.preventDefault();
    const to = email.trim();
    if (busy) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { setError('storm.notify.bad'); return; }
    setBusy(true); setError(null);
    try {
      await env.notify(to, lang);
      try { localStorage.setItem(KEY, to); } catch { /* private mode */ }
      setSent(to); track('storm_notify');
    } catch (err) { setError(err instanceof ApiError && err.status === 400 ? 'storm.notify.bad' : 'storm.notify.failed'); }
    setBusy(false);
  }

  return (
    <section className="storm-lock" aria-labelledby="storm-lock-h">
      <h2 id="storm-lock-h">{t('storm.lock.title')}</h2>
      <p className="storm-lock-left">{h ? t('storm.lock.hours', { h, m }) : t('storm.lock.minutes', { m })}</p>
      <p>{t('storm.lock.body')}</p>
      {sent ? (
        <div role="status"><p><b>{t('storm.notify.done')}</b> {t('storm.notify.doneBody', { email: sent })}</p>
          <button type="button" className="storm-x" onClick={() => { setEmail(''); setSent(null); }}>{t('storm.notify.other')}</button></div>
      ) : (
        <form onSubmit={(e) => { void send(e); }} noValidate>
          <label htmlFor="storm-email">{t('storm.notify.label')}</label>
          <div><input id="storm-email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!error} aria-describedby={error ? 'storm-email-e storm-email-d' : 'storm-email-d'} />
            <button type="submit" className="btn btn-primary" disabled={busy}>{t(busy ? 'storm.notify.busy' : 'storm.notify.go')}</button></div>
          {error && <p id="storm-email-e" className="storm-lock-e" role="alert">{t(error)}</p>}
          <p id="storm-email-d" className="storm-small">{t('storm.notify.small')}</p>
        </form>
      )}
    </section>
  );
}
