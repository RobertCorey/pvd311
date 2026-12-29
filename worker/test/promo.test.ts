import { describe, expect, it } from 'vitest';
import type { Env, Mailer, Store, UserDoc } from '../src/contracts.js';
import { redact } from '../src/emaillog.js';
import { CAMPAIGNS, handleUnsubscribe, newsOn, sendPromos, unsubscribeUrl, type Campaign } from '../src/promo.js';

const env = { RESEND_API_KEY: 'k', HITL_SECRET: 's', ADMIN_EMAILS: 'boss@example.com', APP_BASE_URL: 'https://fixmypvd.org', HITL_BASE_URL: 'https://api.test' } as unknown as Env;
const T = Date.parse('2026-12-30T15:00:00Z'), MIN = 60_000;
const go: Campaign = { ...CAMPAIGNS[0], id: 'x', sendAt: '2026-12-30T15:00:00Z', until: '2027-01-03T20:00:00Z' };
const user = (uid: string, o: Partial<UserDoc> = {}): UserDoc => ({ uid, email: `${uid}@example.com`, emailVerified: true, displayName: null, provider: 'password',
  createdAt: '2026-10-01', lastSeenAt: '', prefs: { emailUpdates: true }, addresses: [], following: [], ...o });

function world(users: UserDoc[], ok: (to: string) => boolean = () => true) {
  const meta: Record<string, any> = {}, sent: { to: string; html: string; o: any }[] = [], events: any[] = [];
  const store = {
    getMeta: async (k: string) => meta[k] ?? null, setMeta: async (k: string, d: object) => { meta[k] = { ...meta[k], ...structuredClone(d) }; },
    listUsers: async () => users, getUser: async (id: string) => users.find((u) => u.uid === id) ?? null,
    findUserByEmail: async (e: string) => users.find((u) => u.email === e) ?? null, addEvent: async (e: any) => { events.push(e); },
    patchUser: async (id: string, f: Record<string, unknown>) => { const u = users.find((x) => x.uid === id)!; for (const [k, v] of Object.entries(f)) (u.prefs as any)[k.replace('prefs.', '')] = v; },
  } as unknown as Store;
  const mailer = { sendTo: async (to: string, _s: string, html: string, o: any) => { sent.push({ to, html, o }); return ok(to); } } as unknown as Mailer;
  return { store, mailer, sent, meta, events, run: (at: number, c = go) => sendPromos(env, store, mailer, at, [c]), hit: (url: string, method = 'GET') => handleUnsubscribe(new Request(url, { method }), env, store) };
}
const to = (w: ReturnType<typeof world>) => w.sent.map((x) => x.to);

describe('news and event emails', () => {
  it('sends the owner one test, and nobody else anything until it is cleared and due', async () => {
    const w = world([user('boss'), user('ann')]);
    await w.run(T, { ...go, sendAt: null }); await w.run(T + 5 * MIN, { ...go, sendAt: null }); await w.run(T - MIN);
    expect(to(w)).toEqual(['boss@example.com']);
  });
  it('one email per address, only to verified people who have not opted out', async () => {
    const w = world([user('ann'), user('ann2', { email: 'Ann@example.com' }), user('guest', { email: null, provider: 'anonymous' }), user('unverified', { emailVerified: false }),
      user('off', { prefs: { emailUpdates: true, promoEmails: false } }), user('off2', { email: 'OFF@example.com' }), user('quiet', { prefs: { emailUpdates: false } })]);
    await w.run(T); await w.run(T + 5 * MIN);
    expect(to(w)).toEqual(['ann@example.com']);
    expect(w.meta.promo_x.finishedAt).toBeTruthy();
  });
  it('a big list goes out over several runs, each address once', async () => {
    const w = world(Array.from({ length: 120 }, (_, i) => user(`user${i}`)));
    for (let i = 0; i < 5; i++) await w.run(T + i * 5 * MIN);
    expect(w.sent.length).toBe(120); expect(new Set(to(w)).size).toBe(120);
  });
  it('a refused address is tried three times, then left', async () => {
    const w = world([user('bad'), user('ann')], (x) => x !== 'bad@example.com');
    for (let i = 0; i < 6; i++) await w.run(T + i * 5 * MIN);
    expect(to(w).filter((x) => x === 'bad@example.com').length).toBe(3); expect(to(w).filter((x) => x === 'ann@example.com').length).toBe(1);
    expect(w.meta.promo_x.finishedAt).toBeTruthy();
  });
  it('sends nothing after its end', async () => {
    const w = world([user('ann')]); await w.run(Date.parse(go.until)); expect(w.sent).toEqual([]);
  });
  it('the unsubscribe link: opening it changes nothing, the button (or the mail app) turns it off, a wrong one is refused', async () => {
    const w = world([user('annann')]);
    await w.run(T);
    const url = await unsubscribeUrl(env, 'annann'), { html, o } = w.sent[0];
    expect(html).toContain(url); expect(o.text).toContain(url);
    expect(o.headers).toEqual({ 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
    expect(redact(o.text)).not.toContain('/unsubscribe/');
    const u = (await w.store.getUser('annann'))!;
    expect((await w.hit(url))!.status).toBe(200); expect(newsOn(u)).toBe(true);
    expect((await w.hit(url.replace('annann', 'bobbob'), 'POST'))!.status).toBe(404); expect(newsOn(u)).toBe(true);
    expect((await w.hit(url, 'POST'))!.status).toBe(200); expect(newsOn(u)).toBe(false);
    expect(await w.hit('https://api.test/healthz')).toBeNull();
  });
});
