// To report, someone has an account or is a guest (ensureGuest); browsing needs neither. Identity = Firebase Auth driven over its REST API (no SDK); the Worker verifies the ID token.
// Providers: email link (Worker-minted, sent via Resend) and Google (GIS credential → signInWithIdp, when VITE_GOOGLE_CLIENT_ID is set).
// Session = { idToken, refreshToken, expiresAt, uid, email } in localStorage; refreshed ~5 min before expiry.
import { useEffect, useState } from 'react';
import { track } from './analytics';

const API_KEY: string = (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined) ?? 'AIzaSyCPT2YK0Pkao-oj6rvDDdpcZLNhqf_Ga2Q';
export const GOOGLE_CLIENT_ID: string = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? '224841506687-4jjb1vnse4b7t567ur7apd8pahn82kc2.apps.googleusercontent.com';
const IDP = 'https://identitytoolkit.googleapis.com/v1';
const SESSION_KEY = 'fixmypvd.session';
const PENDING_EMAIL_KEY = 'fixmypvd.pendingEmail';
const CODE_AT_KEY = 'fixmypvd.codeAt';
const RETURN_TO_KEY = 'fixmypvd.returnTo';

export interface Session { uid: string; email: string | null; idToken: string; refreshToken: string; expiresAt: number; provider: 'email' | 'google' | 'guest';
  /** An anonymous login: it can check in and report, and has no address. A real sign-in takes its things over. */
  guest?: true }

export class AuthError extends Error { code: string; constructor(code: string) { super(code); this.code = code; } }
/** Map an auth failure to the i18n suffix both sign-in surfaces use (`account.error.*` / `gate.error.*`). */
export function authErrorKey(e: unknown): 'email' | 'link' | 'code' | 'rate' | 'limit' | 'useEmail' | 'guest' | 'generic' {
  const code = e instanceof AuthError ? e.code : '';
  if (/INVALID_EMAIL|MISSING_EMAIL/.test(code)) return 'email';
  if (code === 'INVALID_CODE') return 'code';
  if (code === 'EMAIL_LIMIT') return 'limit'; // the day's emails are used up: trying again won't help
  if (code === 'GUEST_LIMIT') return 'guest';
  if (code === 'NEED_CONFIRMATION') return 'useEmail';
  if (/INVALID_OOB_CODE|EXPIRED_OOB_CODE|INVALID_LOGIN_CREDENTIALS/.test(code)) return 'link';
  if (/TOO_MANY_ATTEMPTS|QUOTA|RATE/.test(code)) return 'rate';
  return 'generic';
}

let session: Session | null = load();
let stored = !!session; // the session we hold is the one in localStorage (it can't be in private mode)
const listeners = new Set<(s: Session | null) => void>();
function load(): Session | null {
  try { const s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null; return s && s.refreshToken ? s : null; } catch { return null; }
}
function set(s: Session | null) {
  session = s; stored = false;
  try { if (s) { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); stored = true; } else localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
  listeners.forEach((fn) => fn(s));
}

/** The email's link signs in on a tab of its own; the tab with the report or the walk must notice, at once or when it is
 *  looked at again (a phone freezes the tabs behind). */
function syncTabs() {
  const s = load();
  if (s ? s.refreshToken === session?.refreshToken && s.idToken === session?.idToken : !session || !stored) return;
  session = s; stored = !!s;
  listeners.forEach((fn) => fn(s));
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => { if (e.key === SESSION_KEY || e.key === null) syncTabs(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncTabs(); });
}

export function onAuthChange(fn: (s: Session | null) => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
export const signedIn = (): boolean => !!session;
export function useSession(): Session | null {
  const [s, setS] = useState(session);
  useEffect(() => onAuthChange(setS), []);
  return s;
}

/** The signed-in account; a guest is none. For everything that needs an address, or asks people to sign in. */
export function useAccount(): Session | null { const s = useSession(); return s?.guest ? null : s; }

async function idp<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const resp = await fetch(`${IDP}/accounts:${method}?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await resp.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!resp.ok) throw new AuthError((data.error?.message ?? `http_${resp.status}`).split(' ')[0].split(':')[0]);
  return data;
}

function fromTokens(d: { localId?: string; email?: string; idToken: string; refreshToken: string; expiresIn: string }, provider: Session['provider']): Session {
  return { uid: d.localId ?? session?.uid ?? '', email: d.email ?? session?.email ?? null, idToken: d.idToken, refreshToken: d.refreshToken, expiresAt: Date.now() + Number(d.expiresIn) * 1000, provider };
}

// ── Email link ──
/** Step 1: the Worker mints the link and emails it (Resend) — it lands on /account?returnTo=…&oobCode=…
 *  (Firebase's own sender is dropped by Gmail for this project, so we never call sendOobCode from the client.) */
export async function sendSignInLink(email: string, returnTo = '/'): Promise<void> {
  const e = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new AuthError('INVALID_EMAIL');
  const { apiFetch } = await import('../api/client');
  const resp = await apiFetch('/api/auth/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: e, returnTo, lang: document.documentElement.lang || 'en' }) });
  if (!resp.ok) {
    const d = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new AuthError(resp.status === 429 ? 'TOO_MANY_ATTEMPTS' : d.error === 'invalid_email' ? 'INVALID_EMAIL' : d.error === 'email_limit' ? 'EMAIL_LIMIT' : 'SEND_FAILED');
  }
  try { localStorage.setItem(PENDING_EMAIL_KEY, e); localStorage.setItem(CODE_AT_KEY, String(Date.now())); localStorage.setItem(RETURN_TO_KEY, returnTo); } catch { /* ignore */ }
}
export function pendingEmail(): string | null { try { return localStorage.getItem(PENDING_EMAIL_KEY); } catch { return null; } }
/** The address a code went to in the last 20 minutes (as long as it works): a phone often drops this page while they
 *  read the mail, and coming back must show the box for the code, not the first step again. */
export function codeSentTo(): string | null {
  try { const age = Date.now() - Number(localStorage.getItem(CODE_AT_KEY)); return age >= 0 && age < 20 * 60_000 ? pendingEmail() : null; } catch { return null; }
}
export function forgetCode(): void { try { localStorage.removeItem(CODE_AT_KEY); } catch { /* ignore */ } }
/** Finish here with the 6-digit code from the email, whatever browser the mail app opens links in. */
export async function signInWithCode(email: string, code: string): Promise<Session> {
  const { apiFetch } = await import('../api/client');
  const resp = await apiFetch('/api/auth/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email.trim().toLowerCase(), code }) });
  const d = (await resp.json().catch(() => ({}))) as { oobCode?: string; error?: string };
  if (!resp.ok || !d.oobCode) throw new AuthError(resp.status === 429 ? 'TOO_MANY_ATTEMPTS' : d.error === 'invalid_code' ? 'INVALID_CODE' : 'CODE_FAILED');
  return finishEmail(email, d.oobCode, 'code');
}
/** A returnTo we will navigate to: a same-origin path (no scheme, no `//`) in URL characters. `+` (a space in a
 *  URLSearchParams query such as /street's `q=481+Angell+St`), `,` `:` `@` `*` `~` are allowed; anything else falls back. */
export function isSafeReturnTo(v: string | null | undefined): v is string {
  return !!v && /^\/(?!\/)[A-Za-z0-9_\-./?=&%+,:@*~]*$/.test(v);
}
/** Where to go after sign-in: the URL's returnTo (survives a link opened in another tab) → the remembered one → fallback. Same-origin paths only. */
export function takeReturnTo(fallback = '/my'): string {
  let v: string | null = null;
  try { v = new URL(location.href).searchParams.get('returnTo'); } catch { /* ignore */ }
  if (!v) { try { v = localStorage.getItem(RETURN_TO_KEY); localStorage.removeItem(RETURN_TO_KEY); } catch { /* ignore */ } }
  return isSafeReturnTo(v) ? v : fallback;
}
/** True when the current URL carries an email-link oobCode. */
export function isSignInLink(url = location.href): boolean {
  const q = new URL(url).searchParams; return q.get('mode') === 'signIn' && !!q.get('oobCode');
}
/** Step 2: complete the link. Needs the email it was sent to (stored on this device, or asked from the user). */
export async function completeSignInLink(email: string, url = location.href): Promise<Session> {
  const oobCode = new URL(url).searchParams.get('oobCode');
  if (!oobCode) throw new AuthError('INVALID_OOB_CODE');
  return finishEmail(email, oobCode, 'email');
}
async function finishEmail(email: string, oobCode: string, method: 'email' | 'code'): Promise<Session> {
  const d = await idp<{ localId: string; email: string; idToken: string; refreshToken: string; expiresIn: string }>('signInWithEmailLink', { oobCode, email: email.trim().toLowerCase() });
  try { localStorage.removeItem(PENDING_EMAIL_KEY); if (method === 'code') localStorage.removeItem(RETURN_TO_KEY); /* already there */ } catch { /* ignore */ }
  forgetCode();
  return adopt(fromTokens(d, 'email'), method);
}

// ── Google (GIS) ──
type Gsi = { accounts: { id: { initialize: (o: Record<string, unknown>) => void; renderButton: (el: HTMLElement, o: Record<string, unknown>) => void; prompt: () => void } } };
let gsiLoading: Promise<Gsi> | null = null;
export function loadGsi(): Promise<Gsi> {
  const w = window as unknown as { google?: Gsi };
  if (w.google?.accounts?.id) return Promise.resolve(w.google);
  if (!gsiLoading) gsiLoading = new Promise<Gsi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.defer = true;
    s.onload = () => (w.google ? resolve(w.google) : reject(new AuthError('GSI_LOAD')));
    s.onerror = () => reject(new AuthError('GSI_LOAD'));
    document.head.appendChild(s);
  });
  return gsiLoading;
}
/** Exchange a Google ID token (from the GIS button) for a Firebase session. */
export async function signInWithGoogleCredential(credential: string): Promise<Session> {
  const d = await idp<{ localId: string; email: string; idToken: string; refreshToken: string; expiresIn: string }>('signInWithIdp', {
    postBody: `id_token=${encodeURIComponent(credential)}&providerId=google.com`, requestUri: location.origin, returnSecureToken: true, returnIdpCredential: false,
  });
  // No tokens: the address already belongs to an account that Google alone can't vouch for.
  if (!d.idToken || !d.refreshToken) throw new AuthError('NEED_CONFIRMATION');
  forgetCode();
  return adopt(fromTokens(d, 'google'), 'google');
}

// ── Guests ──
const GUEST_KEY = 'fixmypvd.guest';
let guesting: Promise<Session> | null = null;
/** Whoever is signed in; otherwise makes this phone a guest, without a word on the screen. Rejects when it can't (offline,
 *  or too many new guests on this network: GUEST_LIMIT), and nothing has changed then. */
export function ensureGuest(): Promise<Session> {
  if (session) return Promise.resolve(session);
  return (guesting ??= newGuest().finally(() => { guesting = null; }));
}
async function newGuest(): Promise<Session> {
  const d = await idp<{ localId: string; idToken: string; refreshToken: string; expiresIn: string }>('signUp', { returnSecureToken: true });
  // Our server has to take the guest in before we count on it.
  const { apiFetch, withTimeout } = await import('../api/client');
  const t = withTimeout(10_000);
  const resp = await apiFetch('/api/me', { headers: { Authorization: `Bearer ${d.idToken}` }, signal: t.signal }).catch(() => null).finally(t.done);
  if (session || !resp?.ok) void idp('delete', { idToken: d.idToken }).catch(() => { /* an empty login, never used */ });
  if (session) return session; // signed in meanwhile
  if (!resp?.ok) throw new AuthError(resp?.status === 429 ? 'GUEST_LIMIT' : 'GUEST_FAILED');
  const s: Session = { uid: d.localId, email: null, idToken: d.idToken, refreshToken: d.refreshToken, expiresAt: Date.now() + Number(d.expiresIn) * 1000, provider: 'guest', guest: true };
  set(s); track('login', { method: 'guest' }); return s;
}
/** A real sign-in. The guest's reports and check-ins move over first, so every list is whole when the page learns of it. */
async function adopt(s: Session, method: 'email' | 'code' | 'google'): Promise<Session> {
  if (session?.guest) { try { localStorage.setItem(GUEST_KEY, JSON.stringify(session)); } catch { /* ignore */ } }
  await claimGuest(s, session?.guest ? session : null);
  set(s); track('login', { method }); return s;
}
/** The guest stays noted on the phone until the server has moved its things: a lost connection is tried again next visit. */
async function claimGuest(to: Session, guest: Session | null): Promise<void> {
  let g = guest;
  if (!g) { try { g = JSON.parse(localStorage.getItem(GUEST_KEY) ?? 'null') as Session | null; } catch { /* ignore */ } }
  if (!g) return;
  const { apiFetch, withTimeout } = await import('../api/client');
  const t = withTimeout(12_000);
  try {
    if (g.expiresAt - Date.now() < 60_000) g = await refreshed(g, t.signal);
    const done = !g || await apiFetch('/api/me/claim', { method: 'POST', signal: t.signal, headers: { Authorization: `Bearer ${to.idToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ guestToken: g.idToken }) })
      .then((r) => r.ok || r.status === 400 || r.status === 409);
    if (done) localStorage.removeItem(GUEST_KEY);
  } catch { /* next visit */ } finally { t.done(); }
}
if (typeof window !== 'undefined' && session && !session.guest) {
  let left = false;
  try { left = !!localStorage.getItem(GUEST_KEY); } catch { /* ignore */ }
  if (left) setTimeout(() => { void getIdToken().then(() => (session && !session.guest ? claimGuest(session, null) : undefined)); }, 2000);
}

// ── Tokens ──
/** The same session with fresh tokens; null when its refresh token is dead; throws when Google can't be reached. */
async function refreshed(s: Session, signal?: AbortSignal): Promise<Session | null> {
  const resp = await fetch(`https://securetoken.googleapis.com/v1/token?key=${API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal,
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: s.refreshToken }),
  });
  if (resp.status === 400 || resp.status === 401) return null; // revoked/expired
  if (!resp.ok) throw new AuthError(`http_${resp.status}`);
  const d = (await resp.json()) as { id_token: string; refresh_token: string; expires_in: string; user_id: string };
  return { ...s, idToken: d.id_token, refreshToken: d.refresh_token, expiresAt: Date.now() + Number(d.expires_in) * 1000, uid: d.user_id || s.uid };
}
let refreshing: Promise<string | null> | null = null;
/** A fresh ID token for the Worker, or null when signed out. Refreshes when within 5 min of expiry; signs out on a dead refresh token. */
export async function getIdToken(): Promise<string | null> {
  const s = session;
  if (!s) return null;
  if (s.expiresAt - Date.now() > 5 * 60_000) return s.idToken;
  if (!refreshing) refreshing = (async () => {
    try {
      const next = await refreshed(s);
      if (session?.refreshToken !== s.refreshToken) return session?.idToken ?? null; // someone else signed in meanwhile
      if (!next) { signOut(); return null; }
      set(next);
      return next.idToken;
    } catch { return s.idToken; /* transient: keep using the current token */ } finally { refreshing = null; }
  })();
  return refreshing;
}
/** `{ Authorization }` for authenticated calls; `{}` when signed out. Never throws. */
export async function authHeaders(): Promise<Record<string, string>> {
  const t = await getIdToken().catch(() => null);
  return t ? { Authorization: `Bearer ${t}` } : {};
}
/** Sign out: the session is dropped at once (sync for the callers), and this phone's web-push subscription, if there
 *  is one, is taken off the account with the bearer that was just valid and dropped from the browser — so the next
 *  account on a shared or handed-down phone does not keep getting the previous one's "This week near Home" and
 *  followed-case pushes, and PushCard's "off" is true. Best effort, bounded, never throws. */
export function signOut(): void {
  const s = session;
  set(null);
  if (s) void forgetPushOnThisPhone(s.idToken);
}
async function forgetPushOnThisPhone(idToken: string): Promise<void> {
  try {
    const push = await import('./push');
    if (push.pushSupport() !== 'ready') return; // no PushManager, or blocked (a denied permission already ended any subscription)
    const reg = push.swRegistration(4_000);
    const sub = await push.currentSubscription(reg);
    if (!sub?.endpoint) return;
    const { apiFetch } = await import('../api/client');
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 5_000);
    try {
      await apiFetch('/api/me/push', { method: 'DELETE', headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }), signal: c.signal });
    } catch { /* the Worker prunes a dead endpoint on its next 410 */ } finally { clearTimeout(t); }
    await push.unsubscribePush(reg);
  } catch { /* best effort */ }
}
