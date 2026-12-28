/**
 * authmail.ts — sign-in links minted by the Worker and delivered by Resend.
 * Firebase's own sender (noreply@<project>.firebaseapp.com) is silently dropped by Gmail for this project, so the
 * client asks us instead: POST /api/auth/link { email, returnTo? }. We mint the email-link oobCode through the
 * Identity Toolkit admin API (service account, returnOobLink) and mail it from AUTH_FROM. The link itself is the
 * standard Firebase action URL → redirects to APP_BASE_URL/account?oobCode=… → client completes signInWithEmailLink.
 * The same email carries a 6-digit code for the page they started on: in-app browsers (Reddit, Instagram) open the link
 * somewhere else, where their walk or report is not. POST /api/auth/code { email, code } → { oobCode }, a fresh one-time
 * code that the client completes exactly like the link. We keep only the code's hash, for 20 minutes, and one try spends it
 * when it is right; 5 wrong ones end it, and an address takes 20 tries a day whoever makes them.
 * Rate-limited per email (3 / 15 min) and per IP (40 / hour). Always answers 200 {sent:true} for a well-formed email
 * so the endpoint can't be used to enumerate accounts.
 */
import { markOk, markError, logEvent } from './health.js';
import type { Env, Store } from './contracts.js';
import { getAccessToken } from './firestore.js';

const PER_EMAIL = { n: 3, windowMs: 15 * 60_000 };
/** Loose: phones on one carrier or one café's wifi share an address (2026-12-28; it was 12). */
const PER_IP = { n: 40, windowMs: 60 * 60_000 };
/** Tries at codes, per IP. */
const PER_IP_CODE = { n: 40, windowMs: 60 * 60_000 };
const CODE_MS = 20 * 60_000, TRIES = 5, TRIES_A_DAY = 20;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function sha(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Sliding-window counter in meta/. Returns false when over the limit; commits the hit otherwise. */
export async function allow(store: Store, key: string, lim: { n: number; windowMs: number }): Promise<boolean> {
  const id = `authlink_${key}`;
  const now = Date.now();
  const rec = (await store.getMeta<{ hits?: number[] }>(id)) ?? {};
  const hits = (rec.hits ?? []).filter((t) => now - t < lim.windowMs);
  if (hits.length >= lim.n) return false;
  await store.setMeta(id, { hits: [...hits, now] });
  return true;
}

function safeReturnTo(v: unknown): string {
  return typeof v === 'string' && /^\/[A-Za-z0-9_\-./?=&%]*$/.test(v) && !v.startsWith('//') ? v.slice(0, 200) : '/';
}

/** Mint a one-time email sign-in link through the Identity Toolkit admin API; null when Google refuses. */
async function mintLink(env: Env, email: string, continueUrl: string): Promise<string | null> {
  const token = await getAccessToken(env);
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-goog-user-project': env.FIREBASE_PROJECT_ID },
    body: JSON.stringify({ requestType: 'EMAIL_SIGNIN', email, continueUrl, canHandleCodeInApp: true, returnOobLink: true, targetProjectId: env.FIREBASE_PROJECT_ID }),
  });
  const d = (await r.json().catch(() => ({}))) as { oobLink?: string; error?: { message?: string } };
  if (r.ok && d.oobLink) return d.oobLink;
  console.error('[authmail] mint failed', r.status, d.error?.message);
  return null;
}

/** Six digits, every one equally likely. */
function newCode(): string {
  const b = new Uint32Array(1);
  do crypto.getRandomValues(b); while (b[0] >= 4_294_000_000);
  return String(b[0] % 1_000_000).padStart(6, '0');
}
const codeDoc = async (email: string) => `authcode_${await sha(email)}`;

/** POST /api/auth/code: the code from the email, typed on the page they started on. */
export async function signInWithCode(request: Request, env: Env, store: Store): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { email?: unknown; code?: unknown } | null;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const code = typeof body?.code === 'string' ? body.code.replace(/\D/g, '') : '';
  if (!EMAIL_RE.test(email) || email.length > 200) return Response.json({ error: 'invalid_email', field: 'email' }, { status: 400 });
  const wrong = () => Response.json({ error: 'invalid_code', field: 'code' }, { status: 400 });
  if (code.length !== 6) return wrong();
  const limited = () => Response.json({ error: 'rate_limited', retryAfterSec: 900 }, { status: 429, headers: { 'retry-after': '900' } });
  const ip = request.headers.get('cf-connecting-ip') ?? '0.0.0.0';
  if (!(await allow(store, `codeip_${await sha(ip)}`, PER_IP_CODE))) return limited();

  // Counted before the code is looked at, so guesses made at the same moment can't share one try.
  const id = await codeDoc(email), day = `d${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`;
  const [tries, today] = await store.bumpMeta(id, ['tries', day]);
  if (tries > TRIES || today > TRIES_A_DAY) return limited();
  const rec = await store.getMeta<{ hash?: string | null; exp?: number }>(id);
  if (!rec?.hash || !rec.exp || rec.exp < Date.now() || rec.hash !== await sha(`${email}:${code}`)) return wrong();

  const link = await mintLink(env, email, `${(env.APP_BASE_URL ?? 'https://fixmypvd.org').replace(/\/+$/, '')}/account`);
  const oobCode = link && new URL(link).searchParams.get('oobCode');
  if (!oobCode) return Response.json({ error: 'internal' }, { status: 500 });
  await store.setMeta(id, { hash: null });
  await logEvent(store, { level: 'info', kind: 'auth.code_used', msg: `Signed in with a code (@${email.split('@')[1]})` });
  return Response.json({ oobCode });
}

export async function sendSignInLink(request: Request, env: Env, store: Store): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { email?: unknown; returnTo?: unknown; lang?: unknown } | null;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email) || email.length > 200) return Response.json({ error: 'invalid_email', field: 'email' }, { status: 400 });
  const ip = request.headers.get('cf-connecting-ip') ?? '0.0.0.0';
  const lang = body?.lang === 'es' ? 'es' : 'en';

  if (!(await allow(store, `ip_${await sha(ip)}`, PER_IP)) || !(await allow(store, `em_${await sha(email)}`, PER_EMAIL))) {
    return Response.json({ error: 'rate_limited', retryAfterSec: 900 }, { status: 429, headers: { 'retry-after': '900' } });
  }

  // Send the reporter back to the origin they were on (pvdsnow.org today, fixmypvd.org once connected) — any
  // https origin on our domains or Firebase Hosting; otherwise APP_BASE_URL.
  const origin = request.headers.get('origin') ?? '';
  const ours = /^https:\/\/(www\.)?(fixmypvd\.org|fixmypvd\.com|pvdsnow\.org|snappvd\.org)$|^https:\/\/pvd-snow-report\.(web\.app|firebaseapp\.com)$|^http:\/\/localhost(:\d+)?$/.test(origin);
  const appBase = (ours ? origin : (env.APP_BASE_URL ?? 'https://fixmypvd.org')).replace(/\/+$/, '');
  const continueUrl = `${appBase}/account?returnTo=${encodeURIComponent(safeReturnTo(body?.returnTo))}`;
  const link = await mintLink(env, email, continueUrl);
  if (!link) return Response.json({ error: 'internal' }, { status: 500 });
  const code = newCode();
  await store.setMeta(await codeDoc(email), { hash: await sha(`${email}:${code}`), exp: Date.now() + CODE_MS, tries: 0 });

  const from = (env as unknown as { AUTH_FROM?: string }).AUTH_FROM || 'FixMyPVD <updates@fixmypvd.org>';
  const copy = lang === 'es'
    ? { subject: `${code} es tu código de FixMyPVD`, lead: 'Escribe este código en la página donde empezaste:', until: 'Funciona durante 20 minutos.', or: 'O toca el botón, si empezaste en este mismo navegador.', btn: 'Entrar a FixMyPVD', note: 'El código y el enlace funcionan una sola vez. Si no los pediste, ignora este correo y no le des el código a nadie.', alt: 'Si el botón no funciona, copia este enlace en tu navegador:' }
    : { subject: `${code} is your FixMyPVD code`, lead: 'Type this code on the page where you started:', until: 'It works for 20 minutes.', or: 'Or tap the button, if you started in this same browser.', btn: 'Sign in to FixMyPVD', note: "The code and the link each work once. If you didn't ask for them, ignore this email and don't give the code to anyone.", alt: "If the button doesn't work, paste this link into your browser:" };
  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:32rem;margin:0 auto;padding:1.5rem 1rem;color:#1b1b1b">`
    + `<p style="font-size:1.05rem">${copy.lead}</p>`
    + `<p style="margin:1rem 0;font-size:2.2rem;font-weight:800;letter-spacing:.18em">${code}</p>`
    + `<p>${copy.until} ${copy.or}</p>`
    + `<p style="margin:1.25rem 0"><a href="${link}" style="display:inline-block;padding:12px 20px;background:#E8622C;color:#fff;border-radius:10px;text-decoration:none;font-weight:600">${copy.btn}</a></p>`
    + `<p style="color:#555">${copy.note}</p>`
    + `<p style="color:#888;font-size:.85rem">${copy.alt}<br><a href="${link}" style="color:#888;word-break:break-all">${link}</a></p>`
    + `<p style="color:#999;font-size:.8rem;margin-top:2rem">FixMyPVD is an independent community project, not affiliated with the City of Providence.</p></div>`;
  const text = `${copy.lead}\n\n${code}\n\n${copy.until} ${copy.or}\n\n${link}\n\n${copy.note}`;

  if (!env.RESEND_API_KEY) { console.log(`[authmail] (no RESEND_API_KEY) code for ${email}: ${code}, link: ${link}`); return Response.json({ sent: true }); }
  const mail = () => fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to: [email], subject: copy.subject, html, text }),
  });
  // 429 is either too many this second (wait, try again) or the plan's day or month used up (say so: asking again won't help).
  const usedUp = async (r: Response) => r.status === 429 && /(daily|monthly)_quota_exceeded/.test(await r.clone().text().catch(() => ''));
  let m = await mail();
  if (m.status === 429 && !(await usedUp(m))) { await new Promise((ok) => setTimeout(ok, 1100)); m = await mail(); }
  if (await usedUp(m)) {
    console.error('[authmail] resend quota used up');
    await markError(store, 'auth_mail', 'Resend: the plan\'s email limit is used up');
    return Response.json({ error: 'email_limit' }, { status: 503 });
  }
  // Not in the email log: sign-in link emails are left out on purpose (emaillog.ts UNLOGGED_KINDS).
  if (!m.ok) { console.error('[authmail] resend failed', m.status, await m.text().catch(() => '')); await markError(store, 'auth_mail', `Resend ${m.status}`); return Response.json({ error: 'internal' }, { status: 500 }); }
  await markOk(store, 'auth_mail', `link sent (${email.split('@')[1]})`);
  await logEvent(store, { level: 'info', kind: 'auth.link_sent', msg: `Sign-in link sent (@${email.split('@')[1]})` });
  return Response.json({ sent: true });
}
