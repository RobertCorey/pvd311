import { afterEach, expect, it, vi } from 'vitest';
import { createStore } from '../src/firestore';
import type { Env } from '../src/contracts';

afterEach(() => { vi.unstubAllGlobals(); });

it('the event log can be filtered: Firestore is never asked for a filter it has no index for', async () => {
  const { privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey))))}\n-----END PRIVATE KEY-----`;
  const doc = (i: number, kind: string, level: string, reportId: string | null) => ({ document: { name: `x/events/e${i}`, fields: {
    at: { timestampValue: `2026-12-30T10:0${i}:00Z` }, kind: { stringValue: kind }, level: { stringValue: level }, msg: { stringValue: 'm' }, reportId: reportId ? { stringValue: reportId } : { nullValue: null } } } });
  const all = [doc(5, 'promo.sent', 'info', null), doc(4, 'submit.ok', 'info', 'r1'), doc(3, 'submit.failed', 'error', 'r1'), doc(2, 'submit.ok', 'info', 'r2'), doc(1, 'submit.ok', 'info', 'r1')];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (!String(url).includes('runQuery')) return Response.json({ access_token: 't', expires_in: 3600 });
    const q = JSON.parse(String(init.body)).structuredQuery;
    if (q.where && q.where.fieldFilter?.field.fieldPath !== 'at') return Response.json({ error: { status: 'FAILED_PRECONDITION' } }, { status: 400 });
    return Response.json(all.slice(0, q.limit));
  }));
  const store = createStore({ FIREBASE_PROJECT_ID: 'p', FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'a@b', private_key: pem }) } as Env);
  const ids = async (o: object, limit = 10) => (await store.listEvents({ limit, ...o })).map((e) => e.id);
  expect(await ids({}, 2)).toEqual(['e5', 'e4']);
  expect(await ids({ kind: 'submit.ok' })).toEqual(['e4', 'e2', 'e1']);
  expect(await ids({ kind: 'submit.ok' }, 2)).toEqual(['e4', 'e2']);
  expect(await ids({ level: 'error' })).toEqual(['e3']);
  expect(await ids({ reportId: 'r1', kind: 'submit.ok', before: '2026-12-30T11:00:00Z' })).toEqual(['e4', 'e1']);
});
