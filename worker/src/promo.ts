/**
 * promo.ts — news and event emails to everyone with an account (Rob, 2026-12-29: "a marketing email system ... people
 * should be able to opt out").
 *
 * An email is an entry in CAMPAIGNS, so each one goes through a pull request. From the minute cron, every fifth minute:
 *   1. a test copy goes to ADMIN_EMAILS as soon as the entry is live;
 *   2. from `sendAt` (null = not cleared to go yet) until `until`, one email per address, 50 a run.
 * meta/promo_{id} remembers who had it, so it can stop and start anywhere without a second copy.
 *
 * Who gets it: accounts with a verified email that haven't opted out (newsOn). One opt-out covers every account on that
 * address. Opting out: the link in the email (no sign-in: GET shows a button, POST does it, which is also what mail apps'
 * own Unsubscribe calls, RFC 8058) or the switch under Account → Updates.
 */
import type { Env, Mailer, Store, UserDoc } from './contracts.js';
import { EMAIL_RE, sha } from './authmail.js';
import { timingSafeEqualHex } from './email.js';
import { logEvent } from './health.js';
import { updatesUrl } from './notify.js';

interface Copy { lead: string; body: string[]; btn: string; small: string }
export interface Campaign {
  id: string;             // never reuse: it is the record of who had it
  sendAt: string | null;
  until: string;          // nothing goes out after this
  subject: string;
  path: string;           // where the button goes
  en: Copy; es: Copy;     // no language is stored per account, so every email carries both
}

export const CAMPAIGNS: readonly Campaign[] = [{
  id: 'storm_2026',
  sendAt: '2026-12-30T10:00:00-05:00', // Rob, 2026-12-29: send it, without a mailing address
  until: '2027-01-03T15:00:00-05:00',
  subject: 'The storm broke some things. Come find them.',
  path: '/storm?utm_source=storm_news&utm_medium=email',
  en: {
    lead: "Storm chasers get the glory. We get what's left.",
    body: [
      'The Providence Storm Cleanup Crew is out until Sunday night, January 3. Go for a walk, photograph what the storm broke, and send it to Providence 311.',
      'Patrol a route or wander off on your own. You get points for the damage you report. The points are worth nothing. Get them anyway.',
    ],
    btn: 'Clock in',
    small: 'Stay out of standing water and well away from downed wires.',
  },
  es: {
    lead: 'Los cazadores de tormentas se llevan la gloria. Nosotros, lo que quedó.',
    body: [
      'La cuadrilla postormenta de Providence sale hasta el domingo 3 de enero por la noche. Sal a caminar, fotografía lo que rompió la tormenta y envíalo al 311 de Providence.',
      'Patrulla una ruta o ve por tu cuenta. Ganas puntos por los daños que reportas. Los puntos no valen nada. Consíguelos igual.',
    ],
    btn: 'Empezar el turno',
    small: 'No te metas en agua estancada y aléjate de los cables caídos.',
  },
}];

const PER_RUN = 50, MAX_TRIES = 3, PAGE = 300;
interface State { testedAt?: string; done?: string[]; tries?: Record<string, number>; finishedAt?: string }

/** News and event emails: on unless turned off. Someone who had already turned their report emails off starts with these off too. */
export const newsOn = (u: Pick<UserDoc, 'prefs'>): boolean => u.prefs?.promoEmails ?? u.prefs?.emailUpdates !== false;

// ── Opting out ───────────────────────────────────────────────────────────────────────

const PATH = /^\/unsubscribe\/([A-Za-z0-9_-]{6,128})\/([0-9a-f]{64})\/?$/;

async function sign(secret: string, uid: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`unsubscribe-news:${uid}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Never expires. In the path, not the query, for the reason given at email.ts actionUrl. */
export async function unsubscribeUrl(env: Env, uid: string): Promise<string> {
  return `${((env as unknown as { HITL_BASE_URL?: string }).HITL_BASE_URL ?? 'https://api.fixmypvd.org').replace(/\/+$/, '')}/unsubscribe/${uid}/${await sign(env.HITL_SECRET, uid)}`;
}

/** GET and POST /unsubscribe/:uid/:sig; null for any other path. A GET changes nothing: mail scanners open every link. */
export async function handleUnsubscribe(request: Request, env: Env, store: Store): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/unsubscribe/')) return null;
  const m = PATH.exec(path);
  if (!m || !env.HITL_SECRET || !timingSafeEqualHex(m[2], await sign(env.HITL_SECRET, m[1]))) {
    return page("This link doesn't work", 'Este enlace no funciona', 'Copy the whole link from the email, or write to rob@fixmypvd.org.', 404);
  }
  if (request.method !== 'POST') {
    return page('Stop news and event emails?', '¿Dejar de recibir noticias y eventos?',
      '<form method="post"><button style="font:inherit;font-weight:600;padding:12px 20px;border:0;border-radius:10px;background:#E8622C;color:#fff">Unsubscribe / Cancelar</button></form>');
  }
  const user = await store.getUser(m[1]);
  if (user && user.prefs?.promoEmails !== false) {
    await store.patchUser(user.uid, { 'prefs.promoEmails': false });
    await logEvent(store, { level: 'info', kind: 'promo.unsubscribed', msg: 'Someone turned off news and event emails from an email' });
  }
  return page("Done. You won't get these again.", 'Listo. No los recibirás más.',
    `Emails about your own reports still come. / Los correos sobre tus reportes siguen llegando.<br><br><a href="${esc(updatesUrl(env.APP_BASE_URL ?? 'https://fixmypvd.org'))}">Account → Updates</a>`);
}

function page(en: string, es: string, html: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>FixMyPVD</title>`
    + `<div style="font-family:system-ui,sans-serif;max-width:32rem;margin:14vh auto;padding:0 1.25rem;text-align:center;color:#1b1b1b">`
    + `<h1 style="font-size:1.4rem;margin:0 0 .3rem">${en}</h1><p lang="es" style="font-size:1.1rem;margin:0 0 1.5rem">${es}</p><div>${html}</div></div></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

// ── The email ────────────────────────────────────────────────────────────────────────

export function promoEmail(c: Campaign, o: { base: string; unsubscribe: string; address?: string }): { subject: string; html: string; text: string } {
  const link = o.base.replace(/\/+$/, '') + c.path;
  const block = (x: Copy, lang: string) => `<div lang="${lang}"><p style="font-size:1.35rem;font-weight:700;margin:0 0 .75rem">${esc(x.lead)}</p>`
    + x.body.map((p) => `<p style="font-size:1.05rem">${esc(p)}</p>`).join('')
    + `<p style="margin:1.5rem 0"><a href="${esc(link)}" style="display:inline-block;padding:12px 20px;background:#E8622C;color:#fff;border-radius:10px;text-decoration:none;font-weight:600">${esc(x.btn)}</a></p>`
    + `<p>${esc(x.small)}</p></div>`;
  const why = "You're getting this because you have a FixMyPVD account. / Recibes esto porque tienes una cuenta de FixMyPVD.";
  const still = 'Emails about your own reports still come either way. / Los correos sobre tus reportes siguen llegando.';
  const who = `FixMyPVD is an independent community project, not affiliated with the City of Providence.${o.address ? ` ${o.address}` : ''}`;
  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:32rem;margin:0 auto;padding:1.5rem 1rem;color:#1b1b1b">`
    + `${block(c.en, 'en')}<hr style="border:0;border-top:1px solid #ddd;margin:2rem 0">${block(c.es, 'es')}`
    + `<div style="color:#666;font-size:.85rem;margin-top:2rem"><p>${why}</p>`
    + `<p><a href="${esc(o.unsubscribe)}" style="color:#666">Unsubscribe from news and events / Cancelar noticias y eventos</a></p><p>${still}</p><p>${esc(who)}</p></div></div>`;
  const plain = (x: Copy) => [x.lead, ...x.body, `${x.btn}: ${link}`, x.small].join('\n\n');
  return { subject: c.subject, html, text: `${plain(c.en)}\n\n---\n\n${plain(c.es)}\n\n---\n\n${why}\n\nUnsubscribe / Cancelar: ${o.unsubscribe}\n\n${still}\n\n${who}` };
}

// ── Sending ──────────────────────────────────────────────────────────────────────────

/** One account per address that may be written to. */
async function audience(store: Store): Promise<Map<string, UserDoc>> {
  const all: UserDoc[] = [];
  for (let before: string | null = null; ;) {
    const users = await store.listUsers({ before, limit: PAGE });
    all.push(...users);
    if (users.length < PAGE) break;
    before = users[users.length - 1].createdAt;
  }
  const key = (u: UserDoc) => (u.email ?? '').trim().toLowerCase();
  const off = new Set(all.filter((u) => !newsOn(u)).map(key));
  const out = new Map<string, UserDoc>();
  for (const u of all) if (u.emailVerified && EMAIL_RE.test(key(u)) && !off.has(key(u)) && !out.has(key(u))) out.set(key(u), u);
  return out;
}

/** Every fifth minute, from the minute cron. Reads nothing once a campaign's `until` has passed. */
export async function sendPromos(env: Env, store: Store, mailer: Mailer, now = Date.now(), campaigns = CAMPAIGNS): Promise<void> {
  if (!env.RESEND_API_KEY || !env.HITL_SECRET) return;
  for (const c of campaigns) if (now < Date.parse(c.until)) await run(c, env, store, mailer, now);
}

async function run(c: Campaign, env: Env, store: Store, mailer: Mailer, now: number): Promise<void> {
  const meta = `promo_${c.id}`;
  const state = (await store.getMeta<State>(meta)) ?? {};
  const send = async (to: string, uid: string, idempotencyKey: string) => {
    const unsubscribe = await unsubscribeUrl(env, uid);
    const m = promoEmail(c, { base: env.APP_BASE_URL ?? 'https://fixmypvd.org', unsubscribe, address: env.POSTAL_ADDRESS });
    return mailer.sendTo(to, m.subject, m.html, {
      kind: 'promo', text: m.text, idempotencyKey, headers: { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    });
  };

  if (!state.testedAt) {
    await store.setMeta(meta, { testedAt: new Date(now).toISOString() });
    for (const to of (env.ADMIN_EMAILS ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean)) {
      const me = await store.findUserByEmail(to);
      if (me) await send(to, me.uid, `promo-test-${c.id}-${await sha(to)}`);
    }
  }
  if (!c.sendAt || now < Date.parse(c.sendAt) || state.finishedAt) return;

  const done = new Set(state.done ?? []), tries = { ...(state.tries ?? {}) };
  let sent = 0, left = 0;
  for (const [to, u] of await audience(store)) {
    const id = await sha(to);
    if (done.has(id) || (tries[id] ?? 0) >= MAX_TRIES) continue;
    if (sent >= PER_RUN) { left++; continue; }
    // The same key never sends twice within a day, so a run that dies before the save below can't cause a second copy.
    if (await send(to, u.uid, `promo-${c.id}-${id}`)) { done.add(id); sent++; }
    else { tries[id] = (tries[id] ?? 0) + 1; if (tries[id] < MAX_TRIES) left++; }
    await store.setMeta(meta, { done: [...done], tries });
  }
  if (!left) await store.setMeta(meta, { finishedAt: new Date(now).toISOString() });
  const failed = Object.keys(tries).filter((id) => !done.has(id)).length;
  await logEvent(store, { level: failed ? 'warn' : 'info', kind: 'promo.sent', msg: `"${c.subject}": ${sent} sent now, ${done.size} in all, ${left} to go, ${failed} failing`, data: { campaign: c.id, sent, total: done.size, left, failed } });
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
