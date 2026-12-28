import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { authErrorKey, signInWithCode } from '../lib/auth';
import './SignInCode.css';

/** After the sign-in email went out: type its 6-digit code right here, so the walk or the report on this page is never
 *  left behind in another browser. Not a <form>: the gate sits inside the report's. */
export default function SignInCode({ email, focus, onSignedIn }: { email: string; /** The mail was asked for just now, not before the page came back. */ focus: boolean; onSignedIn?: () => void }) {
  const t = useT();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tried = useRef('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) input.current?.focus({ preventScroll: true }); }, [focus]);
  const go = async (c: string) => {
    if (c.length !== 6 || busy) return;
    tried.current = c; setBusy(true); setError(null);
    try { await signInWithCode(email, c); onSignedIn?.(); }
    catch (e) { setError(authErrorKey(e)); setBusy(false); input.current?.select(); }
  };
  return (
    <div className="sic" role="group" aria-label={t('code.label')}>
      <label className="label" htmlFor="sic-code">{t('code.label')}</label>
      <div className="sic-row">
        <input ref={input} id="sic-code" className="input" type="text" inputMode="numeric" autoComplete="one-time-code" enterKeyHint="go" placeholder="000000" value={code} aria-invalid={!!error} aria-describedby={error ? 'sic-error' : undefined}
          onChange={(e) => { const c = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(c); if (c.length === 6 && c !== tried.current) void go(c); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void go(code); } }} />
        <button type="button" className="btn btn-primary" disabled={code.length !== 6 || busy} onClick={() => { void go(code); }}>{t(busy ? 'code.busy' : 'code.go')}</button>
      </div>
      {error && <div id="sic-error" className="notice notice-error" role="alert">{t(`code.error.${error}`)}</div>}
    </div>
  );
}
