import { useEffect, useRef, useState } from 'react';
import { GOOGLE_CLIENT_ID, loadGsi, signInWithGoogleCredential, type Session } from '../lib/auth';
import { isInAppBrowser } from '../lib/inApp';
import './GoogleSignInButton.css';

/** Whether to offer Google at all: never inside another app's browser, where Google refuses. */
export const googleOffered = () => !!GOOGLE_CLIENT_ID && !isInAppBrowser();

/**
 * The GIS "Continue with Google" button → Firebase session, and the "or" line between it and the email box (`or`).
 * Renders nothing where Google can't work: no client id, another app's browser, or a GIS script that fails or hangs
 * (`onUnavailable`; email still works). Its space is held while it loads, so the email box doesn't jump under a finger.
 * Callbacks are read through refs so parent re-renders never re-initialize GIS.
 */
export default function GoogleSignInButton({ onSignedIn, onError, onUnavailable, or, label }: {
  onSignedIn?: (s: Session) => void; onError?: (e: unknown) => void; onUnavailable?: () => void; or?: string; label?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [off, setOff] = useState(() => !googleOffered());
  const [busy, setBusy] = useState(false);
  const cb = useRef({ onSignedIn, onError, onUnavailable });
  useEffect(() => { cb.current = { onSignedIn, onError, onUnavailable }; });
  useEffect(() => {
    if (off) return;
    let done = false;
    const none = () => { if (done) return; done = true; setOff(true); cb.current.onUnavailable?.(); };
    const slow = setTimeout(none, 8_000);
    loadGsi().then((g) => {
      if (done || !el.current) return;
      done = true; clearTimeout(slow);
      g.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID, ux_mode: 'popup', itp_support: true,
        callback: (r: { credential?: string }) => {
          if (!r.credential) return;
          setBusy(true);
          signInWithGoogleCredential(r.credential).then((s) => cb.current.onSignedIn?.(s)).catch((e: unknown) => cb.current.onError?.(e)).finally(() => setBusy(false));
        },
      });
      // Google takes 200 to 400 px.
      const width = Math.max(200, Math.min(400, Math.floor(el.current.clientWidth) || 300));
      g.accounts.id.renderButton(el.current, { type: 'standard', theme: 'outline', size: 'large', shape: 'pill', width, text: 'continue_with', logo_alignment: 'left', locale: document.documentElement.lang || undefined });
    }).catch(none);
    return () => { done = true; clearTimeout(slow); };
  }, [off]);
  if (off) return null;
  return (
    <div className="gsi">
      <div ref={el} className="gsi-btn" role="group" aria-label={label} aria-busy={busy} />
      {or && <span className="gsi-or">{or}</span>}
    </div>
  );
}
