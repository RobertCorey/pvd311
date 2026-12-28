/**
 * stormopen.ts — "Email me when it opens" on /storm before the event, and that one email.
 *
 * POST /api/storm/notify { email, lang?, keep? } (public) puts the address in stormNotify/{hash}. From STORM_START the
 * minute cron sends each address one email and takes it off that list; whatever is left that night goes unsent.
 * Until the evening of 2026-12-28 the page said "Then we delete your address", and those are deleted. Later ones
 * (keep) move to stormKept.
 * Nothing else is ever sent to these addresses, and the email log leaves these emails out (UNLOGGED_KINDS).
 */
import { STORM_START, stormPhase } from '../../shared/storm.js';
import { EMAIL_RE, allow, sha } from './authmail.js';
import type { Env, Store, StormNotify } from './contracts.js';
import { logEvent } from './health.js';

const PER_IP = { n: 12, windowMs: 60 * 60_000 };
/** Stop trying after 15 hours: "it's open" at 3 AM helps nobody. */
const SEND_UNTIL = Date.parse(STORM_START) + 15 * 3_600_000;
const PER_TICK = 100;
/** Resend allows 10 requests a second; this leaves room for sign-in links. */
const AT_ONCE = 5;
/** Only Resend's free plan reports a daily count (100 a day). Sign-in links need the rest of it. */
const FREE_DAILY_MAX = 70;
const STATE = 'stormNotify';

interface State { pausedUntil?: number; sent?: number }

const COPY = {
  en: {
    subject: "It's open: the Providence Storm Cleanup Crew",
    lead: "The storm had its turn. Now it's ours.",
    body: 'Go for a walk. Photograph what the storm broke. Get points and patches for it.',
    btn: 'Clock in',
    safe: 'Stay out of standing water and well away from downed wires.',
    last: "You asked for this email on fixmypvd.org.",
    who: 'FixMyPVD is an independent community project, not affiliated with the City of Providence.',
  },
  es: {
    subject: 'Ya abrió: la cuadrilla postormenta de Providence',
    lead: 'La tormenta ya tuvo su turno. Ahora nos toca a nosotros.',
    body: 'Sal a caminar. Fotografía lo que rompió la tormenta. Gana puntos y parches.',
    btn: 'Empezar el turno',
    safe: 'No te metas en agua estancada y aléjate de los cables caídos.',
    last: 'Pediste este correo en fixmypvd.org.',
    who: 'FixMyPVD es un proyecto comunitario independiente, sin afiliación con la Ciudad de Providence.',
  },
};

export function openEmail(lang: 'en' | 'es', base: string): { subject: string; html: string; text: string } {
  const c = COPY[lang], link = `${base.replace(/\/+$/, '')}/storm?utm_source=storm_open&utm_medium=email`;
  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:32rem;margin:0 auto;padding:1.5rem 1rem;color:#1b1b1b">`
    + `<p style="font-size:1.35rem;font-weight:700;margin:0 0 .75rem">${c.lead}</p>`
    + `<p style="font-size:1.05rem">${c.body}</p>`
    + `<p style="margin:1.5rem 0"><a href="${link}" style="display:inline-block;padding:12px 20px;background:#E8622C;color:#fff;border-radius:10px;text-decoration:none;font-weight:600">${c.btn}</a></p>`
    + `<p>${c.safe}</p>`
    + `<p style="color:#666;font-size:.85rem;margin-top:2rem">${c.last}</p><p style="color:#666;font-size:.85rem">${c.who}</p></div>`;
  return { subject: c.subject, html, text: `${c.lead}\n\n${c.body}\n\n${c.btn}: ${link}\n\n${c.safe}\n\n${c.last}\n${c.who}` };
}

type Sent = 'sent' | 'refused' | 'later';
/** One email. The same key within a day never sends twice, so a tick that dies halfway can be run again. */
async function send(env: Env, to: string, lang: 'en' | 'es', key: string): Promise<{ is: Sent; usedToday: number | null }> {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify({ from: env.AUTH_FROM || 'FixMyPVD <updates@fixmypvd.org>', to: [to], ...openEmail(lang, env.APP_BASE_URL ?? 'https://fixmypvd.org') }),
  });
  const used = Number(r.headers.get('x-resend-daily-quota') ?? NaN);
  if (!r.ok) console.error('[stormopen] resend', r.status, (await r.text().catch(() => '')).slice(0, 200));
  // An address Resend calls invalid (400/422) will never work. Anything else is tried again.
  return { is: r.ok ? 'sent' : r.status === 400 || r.status === 422 ? 'refused' : 'later', usedToday: Number.isFinite(used) ? used : null };
}

export async function stormNotify(request: Request, env: Env, store: Store, ip: string): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { email?: unknown; lang?: unknown; keep?: unknown } | null;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email) || email.length > 200) return Response.json({ error: 'invalid_email', field: 'email' }, { status: 400 });
  if (stormPhase(Date.now()) !== 'before') return Response.json({ ok: true, open: true }); // nothing left to wait for
  if (!(await allow(store, `storm_${await sha(ip)}`, PER_IP))) return Response.json({ error: 'rate_limited', retryAfterSec: 900 }, { status: 429, headers: { 'retry-after': '900' } });
  const lang = body?.lang === 'es' ? 'es' : 'en', id = await sha(email);
  // Someone who was once told we would delete it keeps that promise, even if they sign up again.
  const before = await store.getStormNotify(id);
  await store.putStormNotify(id, { email, lang, at: new Date().toISOString(), keep: body?.keep === true && (!before || before.keep === true) });
  // The site's owner gets the email right away as well, which is how the real one is tested before the day.
  if (env.RESEND_API_KEY && (env.ADMIN_EMAILS ?? '').toLowerCase().split(',').some((a) => a.trim() === email)) {
    const r = await send(env, email, lang, `storm-test-${id}-${Date.now()}`);
    await logEvent(store, { level: r.is === 'sent' ? 'info' : 'error', kind: 'storm.open_test', msg: `Opening email, test to the owner: ${r.is}. Resend daily count: ${r.usedToday ?? 'none (no daily limit)'}` });
  }
  return Response.json({ ok: true });
}

/** Off the waiting list: kept where we may, else gone. */
async function done(store: Store, { id, ...who }: StormNotify & { id: string }, sentAt?: string): Promise<void> {
  if (who.keep) await store.keepStormNotify(id, { ...who, sentAt });
  await store.dropStormNotify(id);
}

/** Minute cron. Does nothing until the event opens, and nothing at all once the evening is over. */
export async function sendStormOpen(env: Env, store: Store, now = Date.now()): Promise<void> {
  if (now < Date.parse(STORM_START) || now > SEND_UNTIL + 60 * 60_000 || !env.RESEND_API_KEY) return;
  const state = (await store.getMeta<State>(STATE)) ?? {};
  const late = now > SEND_UNTIL;
  if (!late && (state.pausedUntil ?? 0) > now) return;
  const list = await store.listStormNotify(PER_TICK);
  if (!list.length) return;
  if (late) { for (const x of list) await done(store, x); return; }

  let sent = 0, stop = false;
  for (let i = 0; i < list.length && !stop; i += AT_ONCE) {
    const began = Date.now();
    await Promise.all(list.slice(i, i + AT_ONCE).map(async (x) => {
      const r = await send(env, x.email, x.lang, `storm-open-${x.id}`).catch(() => ({ is: 'later' as Sent, usedToday: null }));
      if (r.is === 'sent') await done(store, x, new Date(began).toISOString());
      if (r.is === 'refused') await store.dropStormNotify(x.id); // not a real address
      if (r.is === 'sent') sent++;
      if (r.is === 'later' || (r.usedToday ?? 0) >= FREE_DAILY_MAX) stop = true;
      if ((r.usedToday ?? 0) >= FREE_DAILY_MAX) state.pausedUntil = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1);
    }));
    const spare = 1000 - (Date.now() - began);
    if (!stop && i + AT_ONCE < list.length && spare > 0) await new Promise((ok) => setTimeout(ok, spare));
  }
  await store.setMeta(STATE, { sent: (state.sent ?? 0) + sent, ...(state.pausedUntil ? { pausedUntil: state.pausedUntil } : {}) });
  if (sent || state.pausedUntil) await logEvent(store, { level: state.pausedUntil ? 'warn' : 'info', kind: 'storm.open_sent', msg: `Opening emails sent: ${sent}${state.pausedUntil ? '. Paused until midnight UTC: near the free plan\'s daily limit' : ''}` });
}
