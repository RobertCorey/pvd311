import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORM_START } from '../../shared/storm.js';
import { handleApi } from '../src/api.js';
import type { Env, Store, StormNotify } from '../src/contracts.js';
import { UNLOGGED_KINDS, inferKind } from '../src/emaillog.js';
import { openEmail, sendStormOpen } from '../src/stormopen.js';

const env = { RESEND_API_KEY: 'k', APP_BASE_URL: 'https://fixmypvd.org', ADMIN_EMAILS: 'boss@example.com', NOTIFY_EMAIL: 'x@example.com' } as unknown as Env;
const OPEN = Date.parse(STORM_START), HOUR = 3_600_000;

function mem() {
  const list = new Map<string, StormNotify>(), saved: (StormNotify & { sentAt?: string })[] = [], meta = new Map<string, Record<string, unknown>>();
  const store = {
    getMeta: async (id: string) => meta.get(id) ?? null,
    setMeta: async (id: string, d: Record<string, unknown>) => { meta.set(id, { ...meta.get(id), ...d }); },
    putStormNotify: async (id: string, w: StormNotify) => { list.set(id, w); },
    listStormNotify: async (n: number) => [...list].slice(0, n).map(([id, w]) => ({ ...w, id })),
    getStormNotify: async (id: string) => list.get(id) ?? null,
    keepStormNotify: async (_id: string, w: StormNotify) => { saved.push(w); },
    dropStormNotify: async (id: string) => { list.delete(id); },
    addEvent: async () => {},
  } as unknown as Store;
  return { store, list, saved };
}
const mail = vi.fn();
const sentTo = () => mail.mock.calls.map((c) => (JSON.parse(c[1].body) as { to: string[] }).to[0]);
const ask = async (store: Store, body: unknown, ip = '203.0.113.7') => {
  const r = (await handleApi(new Request('https://api.test/api/storm/notify', { method: 'POST', body: JSON.stringify(body), headers: { 'cf-connecting-ip': ip } }), env, { store }))!;
  return { status: r.status, body: await r.json() };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN - 12 * HOUR);
  mail.mockReset(); mail.mockImplementation(async () => Response.json({ id: 'm' })); vi.stubGlobal('fetch', mail);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('told when the storm event opens', () => {
  it('keeps an address once, signed out, and sends nothing yet', async () => {
    const { store, list } = mem();
    expect(await ask(store, { email: ' Sal@Example.com ', lang: 'es' })).toEqual({ status: 200, body: { ok: true } });
    await ask(store, { email: 'sal@example.com', lang: 'es' });
    expect([...list.values()]).toEqual([expect.objectContaining({ email: 'sal@example.com', lang: 'es' })]);
    expect((await ask(store, { email: 'nope' })).status).toBe(400);
    await sendStormOpen(env, store, OPEN - 1000);
    expect(mail).not.toHaveBeenCalled();
  });
  it('limits one connection, and stores nothing once it is open', async () => {
    const { store, list } = mem();
    for (let i = 0; i < 12; i++) expect((await ask(store, { email: `a${i}@example.com` })).status).toBe(200);
    expect((await ask(store, { email: 'b@example.com' })).status).toBe(429);
    vi.setSystemTime(OPEN);
    expect((await ask(store, { email: 'late@example.com' }, '203.0.113.8')).body).toEqual({ ok: true, open: true });
    expect(list.size).toBe(12);
  });
  it('sends each address one email when it opens, and forgets the ones who were told it would', async () => {
    const { store, list, saved } = mem();
    await ask(store, { email: 'a@example.com' }); await ask(store, { email: 'b@example.com', lang: 'es' });
    await sendStormOpen(env, store, OPEN); await sendStormOpen(env, store, OPEN + 60_000);
    expect(sentTo().sort()).toEqual(['a@example.com', 'b@example.com']);
    expect(new Set(mail.mock.calls.map((c) => c[1].headers['idempotency-key'])).size).toBe(2);
    expect(list.size).toBe(0); expect(saved).toEqual([]);
  });
  it('keeps the address of someone who signed up on the newer page, but never of someone promised otherwise', async () => {
    const { store, list, saved } = mem();
    await ask(store, { email: 'new@example.com', keep: true }); await ask(store, { email: 'new@example.com', keep: true });
    await ask(store, { email: 'old@example.com' }); await ask(store, { email: 'old@example.com', keep: true });
    await sendStormOpen(env, store, OPEN);
    expect(sentTo().sort()).toEqual(['new@example.com', 'old@example.com']); expect(list.size).toBe(0);
    expect(saved).toEqual([expect.objectContaining({ email: 'new@example.com', sentAt: expect.any(String) })]);
  });
  it('tries again after a failure, drops an address that can never work, gives up at night', async () => {
    const { store, list } = mem();
    await ask(store, { email: 'a@example.com' });
    mail.mockImplementationOnce(async () => new Response('busy', { status: 429 }));
    await sendStormOpen(env, store, OPEN); expect(list.size).toBe(1);
    mail.mockImplementationOnce(async () => new Response('bad', { status: 422 }));
    await sendStormOpen(env, store, OPEN + 60_000); expect(list.size).toBe(0);
    vi.setSystemTime(OPEN - HOUR); await ask(store, { email: 'c@example.com' }); mail.mockClear();
    await sendStormOpen(env, store, OPEN + 16.5 * HOUR);
    expect(list.size).toBe(0); expect(mail).not.toHaveBeenCalled();
  });
  it('on the free plan, leaves room for sign-in links and goes on after midnight UTC', async () => {
    const { store, list } = mem();
    for (const x of ['a', 'b', 'c', 'd', 'e', 'f']) await ask(store, { email: `${x}@example.com` });
    mail.mockImplementation(async () => Response.json({ id: 'm' }, { headers: { 'x-resend-daily-quota': '70' } }));
    await sendStormOpen(env, store, OPEN); await sendStormOpen(env, store, OPEN + 60_000);
    expect(list.size).toBe(1);
    await sendStormOpen(env, store, Date.parse('2026-12-30T00:01:00Z'));
    expect(list.size).toBe(0);
  });
  it('sends the owner the real email at once, as a test', async () => {
    const { store, list } = mem();
    await ask(store, { email: 'boss@example.com' });
    expect(sentTo()).toEqual(['boss@example.com']); expect(list.size).toBe(1);
  });
  it('is left out of the email log, in both languages', () => {
    for (const l of ['en', 'es'] as const) {
      const m = openEmail(l, 'https://fixmypvd.org');
      expect(UNLOGGED_KINDS.has(inferKind(m.subject, ['a@example.com'], env))).toBe(true);
      expect(m.text).toContain('https://fixmypvd.org/storm?');
    }
  });
});
