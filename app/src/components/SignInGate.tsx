import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n';
import { shortLabel } from '../lib/categories';
import { authErrorKey, codeSentTo, forgetCode, pendingEmail, sendSignInLink } from '../lib/auth';
import { track } from '../lib/analytics';
import GoogleSignInButton, { googleOffered } from './GoogleSignInButton';
import SignInCode from './SignInCode';
import CategoryIcon from './CategoryIcon';
import './SignInGate.css';

/**
 * Sign-in gate (accounts are required to report). Mounts at the SEND step: when a signed-out reporter taps
 * "Send to Providence 311", this card replaces the sticky submit bar while the composed report stays visible
 * above it — it reads as "one more step", not a wall. Visual contract: docs/design-direction.md § "Sign-in gate".
 * Logic/props owned by the accounts lead (bob persists the draft across the email-link round trip).
 *
 * `returnTo` is remembered so the email link (which lands on /account) can resume the report.
 */
export interface SignInGateProps {
  /** Category key of the draft — used for the small "step" header (omitted → no strip). */
  category?: string;
  /** Where to come back to after sign-in, e.g. `/`. Carried inside the email link, so it survives a new tab. */
  returnTo: string;
  /** Dismiss the gate (keeps the draft, shows the submit bar again). Omitted → no back button. */
  onBack?: () => void;
  /** Called once a sign-in completes in place, by code or Google (email links complete on /account and navigate to returnTo). */
  onSignedIn?: () => void;
  /** On /storm the gate keeps a walk's points ('send': the report they just sent; 'claim': what a guest did, here or on a report's page): other
   *  words, and it doesn't pull the page to itself. */
  storm?: boolean | 'send' | 'claim';
  /** "Send as a guest": resolves once it is on its way, rejects when this phone can't be a guest. Omitted → not offered. */
  onGuest?: () => Promise<unknown>;
}

type Phase = 'idle' | 'busy' | 'sent' | 'error';

export default function SignInGate({ category, returnTo, onBack, onSignedIn, storm, onGuest }: SignInGateProps) {
  const t = useT();
  const [email, setEmail] = useState(pendingEmail() ?? '');
  const [phase, setPhase] = useState<Phase>(() => (codeSentTo() ? 'sent' : 'idle'));
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [google, setGoogle] = useState(googleOffered);
  const [guestBusy, setGuestBusy] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  // Bring the card into view (it appears where the Send bar was). Focus its title, not the email box: the phone's
  // keyboard would cover the Google button.
  useEffect(() => { if (storm) return; cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); titleRef.current?.focus({ preventScroll: true }); }, [storm]);

  const fail = useCallback((err: unknown) => { setPhase('error'); setError(authErrorKey(err)); }, []);

  // Not a <form>: the gate mounts INSIDE the Report form, and nested forms make the browser submit the outer one
  // natively (observed live: GET /? and the draft reloads). Enter in the field and the button both call onSend.
  async function onSend(e?: { preventDefault?: () => void }) {
    e?.preventDefault?.();
    if (!email.trim() || phase === 'busy') return;
    setPhase('busy'); setError(null);
    try { await sendSignInLink(email, returnTo); setAsked(true); setPhase('sent'); track('sign_in_link_sent'); } catch (err) { fail(err); }
  }

  const errorBox = error && <div className="notice notice-error" role="alert">{t(error === 'limit' && onGuest ? 'gate.error.limitGuest' : error === 'limit' && !google ? 'gate.error.limitNoGoogle' : `gate.error.${error}`)}</div>;
  const googleButton = (or?: string) => <GoogleSignInButton label={t('gate.google')} or={or} onSignedIn={() => onSignedIn?.()} onError={(e) => setError(authErrorKey(e))} onUnavailable={() => setGoogle(false)} />;

  return (
    <section className={`gate rise${storm === 'claim' ? ' gate-claim' : ''}`} aria-labelledby="gate-title">
      <div className="gate-card" ref={cardRef}>
        {category && (
          <div className="gate-step">
            <span className="gate-step-icon" aria-hidden="true"><CategoryIcon k={category} size={28} /></span>
            <span className="gate-step-text">{t('gate.step', { category: shortLabel(category, t) })}</span>
          </div>
        )}

        {phase === 'sent' ? (
          <div className="gate-sent" role="status" aria-live="polite">
            <span className="gate-mail" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7l9 6 9-6" /><rect x="3" y="5" width="18" height="14" rx="2" /></svg>
            </span>
            <h2 id="gate-title" ref={titleRef} tabIndex={-1}>{t('gate.sent.title')}</h2>
            <p className="gate-sub">{t('gate.sent.body', { email: email.trim() })}</p>
            <SignInCode email={email} focus={asked} onSignedIn={onSignedIn} />
            <p className="hint">{t(storm ? 'storm.gate.sent.hint' : 'gate.sent.hint')}</p>
            <button type="button" className="btn btn-ghost" onClick={() => { forgetCode(); setError(null); setPhase('idle'); }}>{t('gate.sent.again')}</button>
            {google && <div className="gate-else"><p className="hint">{t('gate.sent.google')}</p>{googleButton()}</div>}
            {errorBox}
          </div>
        ) : (
          <>
            <h2 id="gate-title" ref={titleRef} tabIndex={-1}>{t(typeof storm === 'string' ? `storm.gate.${storm}.title` : storm ? 'storm.gate.title' : 'gate.title')}</h2>
            <p className="gate-sub">{t(typeof storm === 'string' ? `storm.gate.${storm}.why` : storm ? 'storm.gate.why' : 'gate.why')}</p>

            {googleButton(t('gate.or'))}
            <div className="gate-form" role="group" aria-labelledby="gate-title">
              <label className="label" htmlFor="gate-email">{t('gate.email.label')}</label>
              <input id="gate-email" className="input" type="email" inputMode="email" autoComplete="email" enterKeyHint="send"
                placeholder={t('gate.email.placeholder')} value={email} onChange={(e) => setEmail(e.target.value)} required
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void onSend(); } }} />
              <button type="button" className="btn btn-primary" disabled={!email.trim() || phase === 'busy'} onClick={() => { void onSend(); }}>
                {phase === 'busy' ? t('gate.email.sending') : t('gate.email.submit')}
              </button>
              <p className="hint gate-next">{t(storm ? 'storm.gate.email.next' : 'gate.email.next')}</p>
              {errorBox}
            </div>

          </>
        )}

        {onGuest && (
          <div className="gate-guest">
            <button type="button" className="btn btn-secondary" disabled={guestBusy} onClick={() => { setGuestBusy(true); setError(null); onGuest().catch((e: unknown) => setError(authErrorKey(e))).finally(() => setGuestBusy(false)); }}>{t(guestBusy ? 'gate.guest.busy' : 'gate.guest')}</button>
            <p className="hint">{t('gate.guest.hint')}</p>
          </div>
        )}

        <p className="gate-fine">{t('gate.fine')} <Link to="/privacy">{t('nav.privacy')}</Link></p>
      </div>
      {onBack && <button type="button" className="btn btn-ghost gate-back" onClick={onBack}>{t('gate.back')}</button>}
    </section>
  );
}
