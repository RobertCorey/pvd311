import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApi } from '../src/api.js';
import type { Env, Store } from '../src/contracts.js';

vi.mock('../src/firestore.js', async (real) => ({ ...(await real<object>()), getAccessToken: async () => 'tok' }));

const env = { RESEND_API_KEY: 'k', APP_BASE_URL: 'https://fixmypvd.org', FIREBASE_PROJECT_ID: 'p' } as unknown as Env;
const NOW = Date.parse('2026-12-29T15:00:00Z'), MIN = 60_000;

function mem() {
  const meta = new Map<string, Record<string, unknown>>();
  return {
    getMeta: async (id: string) => meta.get(id) ?? null,
    setMeta: async (id: string, d: Record<string, unknown>) => { meta.set(id, { ...meta.get(id), ...d }); },
    bumpMeta: async (id: string, fields: string[]) => { const d = { ...meta.get(id) }; for (const f of fields) d[f] = Number(d[f] ?? 0) + 1; meta.set(id, d); return fields.map((f) => d[f] as number); },
    addEvent: async () => {}, meta,
  } as unknown as Store & { meta: typeof meta };
}
const mails: { to: string[]; subject: string; text: string; html: string }[] = [];
let minted = 0;
const post = async (store: Store, path: string, body: unknown, ip = '203.0.113.7') => {
  const r = (await handleApi(new Request(`https://api.test/api/auth/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'cf-connecting-ip': ip } }), env, { store }))!;
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
/** Ask for the email and read the code out of it, as a person would. */
const mailed = async (store: Store, email = 'wes@example.com') => { expect((await post(store, 'link', { email })).status).toBe(200); return mails.at(-1)!.subject.match(/^\d{6}/)![0]; };
const not = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); mails.length = 0; minted = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
    if (url.includes('resend.com')) { mails.push(JSON.parse(init.body)); return Response.json({ id: 'm' }); }
    return Response.json({ oobLink: `https://p.firebaseapp.com/__/auth/action?mode=signIn&oobCode=oob${++minted}` });
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the code in the sign-in email', () => {
  it('signs in on the page they started on, once, and is never stored', async () => {
    const store = mem(), code = await mailed(store, ' Wes@Example.com');
    expect(mails[0].text).toContain(code); expect(mails[0].html).toContain(code); expect(mails[0].html).toContain('oobCode=oob1');
    expect(JSON.stringify([...store.meta])).not.toContain(code);
    expect(await post(store, 'code', { email: 'wes@example.com', code: `${code.slice(0, 3)} ${code.slice(3)}` })).toEqual({ status: 200, body: { oobCode: 'oob2' } });
    expect((await post(store, 'code', { email: 'wes@example.com', code })).body.error).toBe('invalid_code');
  });
  it('is only for that address, only the newest, and only for 20 minutes', async () => {
    const store = mem(), old = await mailed(store); let code = await mailed(store);
    while (code === old) code = await mailed(store);
    expect((await post(store, 'code', { email: 'sal@example.com', code })).status).toBe(400);
    expect((await post(store, 'code', { email: 'wes@example.com', code: old })).status).toBe(400);
    vi.setSystemTime(NOW + 21 * MIN);
    expect((await post(store, 'code', { email: 'wes@example.com', code })).body.error).toBe('invalid_code');
  });
  it('stops guessing: five tries a code, twenty a day for an address from anywhere', async () => {
    const store = mem(); let ip = 0;
    const guess = (code: string) => post(store, 'code', { email: 'wes@example.com', code }, `203.0.113.${++ip}`);
    let code = await mailed(store);
    for (let i = 0; i < 5; i++) expect((await guess(not(code))).status).toBe(400);
    expect((await guess(code)).status).toBe(429); // the right one, too late
    for (let k = 1; k < 4; k++) { vi.setSystemTime(NOW + k * 16 * MIN); code = await mailed(store); for (let i = 0; i < 5; i++) await guess(not(code)); }
    vi.setSystemTime(NOW + 70 * MIN); code = await mailed(store);
    expect((await guess(code)).status).toBe(429);
    vi.setSystemTime(NOW + 25 * 60 * MIN); code = await mailed(store);
    expect((await guess(code)).status).toBe(200);
  });
  it('turns away what is not a code without looking anything up', async () => {
    const store = mem();
    for (const code of ['', '12345', 123456, undefined]) expect((await post(store, 'code', { email: 'wes@example.com', code })).status).toBe(400);
    expect((await post(store, 'code', { email: 'nope', code: '123456' })).body.error).toBe('invalid_email');
    expect(store.meta.size).toBe(0);
  });
});

describe('when the email service says no', () => {
  const answers = (...rs: (() => Response)[]) => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('resend.com') ? rs[Math.min(n++, rs.length - 1)]() : Response.json({ oobLink: 'https://p.firebaseapp.com/__/auth/action?oobCode=x' })));
    return () => n;
  };
  const refusal = (name: string) => () => Response.json({ statusCode: 429, name, message: 'no' }, { status: 429 });

  it('says the emails are used up, so the page can offer another way in', async () => {
    const sent = answers(refusal('daily_quota_exceeded'));
    expect(await post(mem(), 'link', { email: 'wes@example.com' })).toEqual({ status: 503, body: { error: 'email_limit' } });
    expect(sent()).toBe(1);
  });
  it('waits a second and tries again when it was only too many at once', async () => {
    const sent = answers(refusal('rate_limit_exceeded'), () => Response.json({ id: 'm' }));
    expect(await post(mem(), 'link', { email: 'wes@example.com' })).toEqual({ status: 200, body: { sent: true } });
    expect(sent()).toBe(2);
  });
});
