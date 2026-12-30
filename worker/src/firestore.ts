/**
 * firestore.ts — Cloudflare Workers port of automation/src/firestore.ts.
 *
 * Talks to Firestore over the REST API v1 and to Firebase Storage over the JSON API v0, authenticated
 * with a Google service-account JWT (RS256, signed via WebCrypto — no Node crypto). The OAuth access
 * token is cached in module scope until ~5 min before expiry and shared across every Store instance
 * (one service account). Firestore's typed value model is encoded/decoded here so callers see plain JS
 * objects, with timestamps decoded to the {seconds, nanoseconds, toDate()} shape shared/types.ts expects.
 */
import { TERMINAL_PORTAL_STATUS } from './contracts.js';
import type { Report, ReportStatus } from '../../shared/types.js';
import type { StormCheck, StormDrain, StormPatrol } from '../../shared/stormPoints.js';
import type { Store, AuthStore, Env, MailQueueDoc, ReportDoc, PortalDraft, StormNotify, UserDoc } from './contracts.js';
import type { CityQuestionsDoc } from './cityquestions.js';
import type { EmailRecord } from './emaillog.js';

// ── Service-account JWT → OAuth access token ───────────────────────────────
interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
  token_uri?: string;
}

const TOKEN_SCOPES = [
  'https://www.googleapis.com/auth/datastore',            // Firestore
  'https://www.googleapis.com/auth/devstorage.read_write', // Firebase Storage
  'https://www.googleapis.com/auth/identitytoolkit',       // Firebase Auth admin (mint sign-in links — authmail.ts)
].join(' ');

// Shared across Store instances (same service account per Worker).
let cachedToken: { token: string; expEpoch: number } | null = null;
let signingKey: { email: string; key: CryptoKey } | null = null;

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function base64urlFromBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64urlJson(obj: unknown): string {
  return base64urlFromBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
  return crypto.subtle.importKey(
    'pkcs8',
    base64ToBytes(b64),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

export async function getAccessToken(env: Env): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expEpoch - 300 > nowSec) return cachedToken.token;

  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT) as ServiceAccount;
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';

  if (!signingKey || signingKey.email !== sa.client_email) {
    signingKey = { email: sa.client_email, key: await importPrivateKey(sa.private_key) };
  }

  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: sa.client_email,
    scope: TOKEN_SCOPES,
    aud: tokenUri,
    iat: nowSec,
    exp: nowSec + 3600,
  };
  const signingInput = `${base64urlJson(header)}.${base64urlJson(claim)}`;
  const sig = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    signingKey.key,
    new TextEncoder().encode(signingInput),
  );
  const jwt = `${signingInput}.${base64urlFromBytes(new Uint8Array(sig))}`;

  const resp = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  if (!resp.ok) {
    throw new Error(`token exchange failed: ${resp.status} ${await resp.text()}`);
  }
  const json = (await resp.json()) as { access_token: string; expires_in: number };
  cachedToken = { token: json.access_token, expEpoch: nowSec + json.expires_in };
  return json.access_token;
}

// ── Firestore typed-value model ────────────────────────────────────────────
type FsValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { timestampValue: string }
  | { mapValue: { fields?: Record<string, FsValue> } }
  | { arrayValue: { values?: FsValue[] } }
  | { referenceValue: string }
  | { geoPointValue: { latitude: number; longitude: number } }
  | { bytesValue: string };

interface FsDocument {
  name: string;
  fields?: Record<string, FsValue>;
  createTime?: string;
  updateTime?: string;
}

interface DecodedTimestamp {
  seconds: number;
  nanoseconds: number;
  toDate(): Date;
}

function decodeTimestamp(iso: string): DecodedTimestamp {
  const ms = Date.parse(iso);
  const seconds = Math.floor(ms / 1000);
  let nanoseconds: number;
  const frac = iso.match(/\.(\d+)/);
  if (frac) {
    nanoseconds = parseInt((frac[1] + '000000000').slice(0, 9), 10);
  } else {
    nanoseconds = (ms - seconds * 1000) * 1_000_000;
  }
  return {
    seconds,
    nanoseconds,
    toDate: () => new Date(seconds * 1000 + Math.floor(nanoseconds / 1_000_000)),
  };
}

function decodeValue(v: FsValue): unknown {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return decodeTimestamp(v.timestampValue);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields ?? {});
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(decodeValue);
  if ('referenceValue' in v) return v.referenceValue;
  if ('geoPointValue' in v) return v.geoPointValue;
  if ('bytesValue' in v) return v.bytesValue;
  return null;
}

function decodeFields(fields: Record<string, FsValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = decodeValue(v);
  return out;
}

function isTimestampLike(val: object): val is { seconds: number; nanoseconds: number } {
  const t = val as { seconds?: unknown; nanoseconds?: unknown };
  return typeof t.seconds === 'number' && typeof t.nanoseconds === 'number';
}

function encodeValue(val: unknown): FsValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(encodeValue) } };
  if (typeof val === 'object') {
    // A decoded Firestore timestamp fed back in → re-encode as a timestamp.
    if (isTimestampLike(val)) {
      return {
        timestampValue: new Date(
          val.seconds * 1000 + Math.floor(val.nanoseconds / 1_000_000),
        ).toISOString(),
      };
    }
    return { mapValue: { fields: encodeFields(val as Record<string, unknown>) } };
  }
  return { nullValue: null };
}

function encodeFields(obj: Record<string, unknown>): Record<string, FsValue> {
  const out: Record<string, FsValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    out[k] = encodeValue(v);
  }
  return out;
}

// ── Firestore REST helpers ─────────────────────────────────────────────────
function docBase(env: Env): string {
  return `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
}

/** Full resource name, as :commit wants it. */
const docName = (env: Env, path: string) => `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`;

async function authedFetch(env: Env, url: string, init: RequestInit): Promise<Response> {
  const token = await getAccessToken(env);
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${token}`);
  return fetch(url, { ...init, headers });
}

async function getDoc(env: Env, path: string): Promise<FsDocument | null> {
  const resp = await authedFetch(env, `${docBase(env)}/${path}`, { method: 'GET' });
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`firestore GET ${path}: ${resp.status} ${await resp.text()}`);
  return (await resp.json()) as FsDocument;
}

/** Set a (possibly nested) leaf in a Firestore document `fields` body, creating intermediate maps. */
function setNestedField(root: Record<string, FsValue>, segments: string[], value: FsValue): void {
  const [head, ...rest] = segments;
  if (rest.length === 0) {
    root[head] = value;
    return;
  }
  let node = root[head];
  if (!node || !('mapValue' in node)) {
    node = { mapValue: { fields: {} } };
    root[head] = node;
  }
  const mv = node as { mapValue: { fields?: Record<string, FsValue> } };
  if (!mv.mapValue.fields) mv.mapValue.fields = {};
  setNestedField(mv.mapValue.fields, rest, value);
}

/**
 * PATCH with updateMask = the given keys. Firestore PATCH upserts, so this creates the doc if missing.
 * A key containing '.' is treated as a nested field path (e.g. 'review.decision'): only that leaf is
 * merged, sibling leaves of the parent map are preserved. A key with no '.' replaces that whole
 * top-level field. All our field names are simple identifiers, so no backtick escaping is needed.
 */
async function patchDoc(env: Env, path: string, fields: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
  if (keys.length === 0) return;
  const params = new URLSearchParams();
  const body: Record<string, FsValue> = {};
  for (const k of keys) {
    params.append('updateMask.fieldPaths', k);
    setNestedField(body, k.split('.'), encodeValue(fields[k]));
  }

  const resp = await authedFetch(env, `${docBase(env)}/${path}?${params.toString()}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fields: body }),
  });
  if (!resp.ok) throw new Error(`firestore PATCH ${path}: ${resp.status} ${await resp.text()}`);
}

/** Atomic multi-document write. null = a precondition failed or another writer got there first (re-read and try again). */
async function commit(env: Env, writes: unknown[]): Promise<{ transformResults?: FsValue[] }[] | null> {
  const resp = await authedFetch(env, `${docBase(env)}:commit`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ writes }),
  });
  if (resp.ok) return ((await resp.json()) as { writeResults?: { transformResults?: FsValue[] }[] }).writeResults ?? [];
  const text = await resp.text();
  if (/"(FAILED_PRECONDITION|ALREADY_EXISTS|ABORTED)"/.test(text)) return null;
  throw new Error(`firestore commit: ${resp.status} ${text}`);
}

interface StructuredQuery {
  from: { collectionId: string }[];
  where?: unknown;
  orderBy?: { field: { fieldPath: string }; direction: 'ASCENDING' | 'DESCENDING' }[];
  select?: { fields: { fieldPath: string }[] };
  limit?: number;
}

async function runQuery(env: Env, structuredQuery: StructuredQuery): Promise<FsDocument[]> {
  const resp = await authedFetch(env, `${docBase(env)}:runQuery`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!resp.ok) throw new Error(`firestore runQuery: ${resp.status} ${await resp.text()}`);
  const rows = (await resp.json()) as { document?: FsDocument }[];
  return rows.filter((r): r is { document: FsDocument } => !!r.document).map((r) => r.document);
}

async function runCount(env: Env, structuredQuery: StructuredQuery): Promise<number> {
  const resp = await authedFetch(env, `${docBase(env)}:runAggregationQuery`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      structuredAggregationQuery: {
        structuredQuery,
        aggregations: [{ alias: 'count', count: {} }],
      },
    }),
  });
  if (!resp.ok) throw new Error(`firestore runAggregationQuery: ${resp.status} ${await resp.text()}`);
  const rows = (await resp.json()) as { result?: { aggregateFields?: Record<string, FsValue> } }[];
  for (const row of rows) {
    const c = row.result?.aggregateFields?.count;
    if (c && 'integerValue' in c) return Number(c.integerValue);
  }
  return 0;
}

// Filter builders.
function fieldFilter(fieldPath: string, op: string, value: FsValue) {
  return { fieldFilter: { field: { fieldPath }, op, value } };
}
function andFilter(...filters: unknown[]) {
  return { compositeFilter: { op: 'AND', filters } };
}

function docToReport(doc: FsDocument): ReportDoc {
  const data = decodeFields(doc.fields ?? {}) as unknown as Report;
  const id = doc.name.split('/').pop() as string;
  return { ...data, id };
}

// ── Store ──────────────────────────────────────────────────────────────────
function emailFromDoc(doc: FsDocument): EmailRecord {
  const data = decodeFields(doc.fields ?? {}) as Record<string, unknown>;
  const ts = data.at as { toDate?: () => Date } | string | null;
  const at = !ts ? '' : typeof ts === 'string' ? ts : typeof ts.toDate === 'function' ? ts.toDate().toISOString() : '';
  return { ...(data as unknown as EmailRecord), id: doc.name.split('/').pop() as string, at };
}

/** What a stormWalks document holds; one from before patrols has none. */
function walkOf(d: { fields?: Record<string, FsValue> } | null) {
  const f = decodeFields(d?.fields ?? {});
  return { checks: (f.checks as StormCheck[] | undefined) ?? [], patrols: (f.patrols as StormPatrol[] | undefined) ?? [], drains: (f.drains as StormDrain[] | undefined) ?? [] };
}

/** How many events a filtered list looks through (listEvents). */
const EVENT_SCAN = 1000;

export function createStore(env: Env): Store {
  const reportPath = (id: string) => `reports/${id}`;

  return {
    async fetchPendingReports(): Promise<ReportDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: fieldFilter('status', 'EQUAL', { stringValue: 'pending' }),
      });
      const reports = docs.map(docToReport);
      // Oldest first (FIFO). statusUpdatedAt-style ordering is done client-side, matching the Admin SDK version.
      reports.sort((a, b) => (a.timestamp?.seconds ?? 0) - (b.timestamp?.seconds ?? 0));
      return reports;
    },

    async fetchReport(id: string): Promise<ReportDoc | null> {
      const doc = await getDoc(env, reportPath(id));
      return doc ? docToReport(doc) : null;
    },

    async updateReportStatus(id, status, detail, portalCaseId): Promise<void> {
      const fields: Record<string, unknown> = {
        status,
        statusDetail: detail || null,
        statusUpdatedAt: new Date(),
      };
      if (portalCaseId) fields.portalCaseId = portalCaseId;
      if (status === 'submitted') fields.portalDraft = null; // draft is now a real case
      await patchDoc(env, reportPath(id), fields);
    },

    async patchReport(id, fields): Promise<void> {
      await patchDoc(env, reportPath(id), fields);
    },

    async saveReportDraft(id, draft: PortalDraft): Promise<void> {
      await patchDoc(env, reportPath(id), { portalDraft: draft });
    },

    async requeueReport(id, retries, detail, retryAfterIso): Promise<void> {
      await patchDoc(env, reportPath(id), {
        status: 'pending',
        statusDetail: detail,
        statusUpdatedAt: new Date(),
        retries,
        retryAfter: retryAfterIso,
      });
    },

    async findStuckProcessing(minutes): Promise<ReportDoc[]> {
      const cutoff = new Date(Date.now() - minutes * 60_000);
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: andFilter(
          fieldFilter('status', 'EQUAL', { stringValue: 'processing' }),
          fieldFilter('statusUpdatedAt', 'LESS_THAN_OR_EQUAL', { timestampValue: cutoff.toISOString() }),
        ),
        orderBy: [{ field: { fieldPath: 'statusUpdatedAt' }, direction: 'ASCENDING' }],
      });
      return docs.map(docToReport);
    },

    async findRecentSubmissions(hours): Promise<ReportDoc[]> {
      const cutoff = new Date(Date.now() - hours * 3_600_000);
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: andFilter(
          fieldFilter('status', 'EQUAL', { stringValue: 'submitted' }),
          fieldFilter('statusUpdatedAt', 'GREATER_THAN_OR_EQUAL', { timestampValue: cutoff.toISOString() }),
        ),
        orderBy: [{ field: { fieldPath: 'statusUpdatedAt' }, direction: 'ASCENDING' }],
      });
      return docs.map(docToReport);
    },

    async findByClientId(clientId): Promise<ReportDoc | null> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: fieldFilter('clientId', 'EQUAL', { stringValue: clientId }),
        limit: 1,
      });
      return docs.length ? docToReport(docs[0]) : null;
    },

    async findByPortalCaseId(caseId): Promise<ReportDoc | null> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: fieldFilter('portalCaseId', 'EQUAL', { stringValue: caseId }),
        limit: 1,
      });
      return docs.length ? docToReport(docs[0]) : null;
    },

    async findByPortalCaseIdCandidate(caseId): Promise<ReportDoc | null> {
      // The city's confirmation mail can land seconds before the engine writes portalCaseId; the PVD number was
      // already read from the draft (portalDraft.caseId while the wizard runs, portalCaseIdCandidate right after).
      for (const field of ['portalCaseIdCandidate', 'portalDraft.caseId']) {
        const docs = await runQuery(env, {
          from: [{ collectionId: 'reports' }],
          where: fieldFilter(field, 'EQUAL', { stringValue: caseId }),
          limit: 1,
        });
        if (docs.length) return docToReport(docs[0]);
      }
      return null;
    },

    async findByStatus(status, limit): Promise<ReportDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: fieldFilter('status', 'EQUAL', { stringValue: status }),
        limit,
      });
      return docs.map(docToReport).sort((a, b) => (b.timestamp?.seconds ?? 0) - (a.timestamp?.seconds ?? 0));
    },

    async findReportsByLat(min, max, limit): Promise<ReportDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: andFilter(fieldFilter('lat', 'GREATER_THAN_OR_EQUAL', { doubleValue: min }), fieldFilter('lat', 'LESS_THAN_OR_EQUAL', { doubleValue: max })),
        orderBy: [{ field: { fieldPath: 'lat' }, direction: 'ASCENDING' }],
        limit,
      });
      return docs.map(docToReport);
    },

    async listSubmittedWithCaseId(): Promise<ReportDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: fieldFilter('status', 'EQUAL', { stringValue: 'submitted' }),
      });
      return docs.map(docToReport).filter((r) => r.portalCaseId != null);
    },

    async countByStatus(status: ReportStatus): Promise<number> {
      return runCount(env, {
        from: [{ collectionId: 'reports' }],
        where: fieldFilter('status', 'EQUAL', { stringValue: status }),
      });
    },

    async getCityQuestions(category) {
      const doc = await getDoc(env, `cityQuestions/${encodeURIComponent(category)}`);
      return doc ? (decodeFields(doc.fields ?? {}) as unknown as CityQuestionsDoc) : null;
    },

    async setCityQuestions(category, data): Promise<void> {
      await patchDoc(env, `cityQuestions/${encodeURIComponent(category)}`, data);
    },

    async patchCityCase(id, fields): Promise<void> {
      await patchDoc(env, `cityCases/${encodeURIComponent(id)}`, fields);
    },

    async listCityCases({ before, limit }) {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'cityCases' }],
        ...(before ? { where: fieldFilter('createdAt', 'LESS_THAN', { stringValue: before }) } : {}),
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit,
      });
      return docs.map((d) => ({ ...decodeFields(d.fields ?? {}), id: d.name.split('/').pop() as string }));
    },

    async listCityCasesSince(since, limit) {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'cityCases' }],
        where: fieldFilter('createdAt', 'GREATER_THAN_OR_EQUAL', { stringValue: since }),
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit,
      });
      return docs.map((d) => ({ ...decodeFields(d.fields ?? {}), id: d.name.split('/').pop() as string }));
    },

    async getCityCase(id) {
      const doc = await getDoc(env, `cityCases/${encodeURIComponent(id)}`);
      return doc ? { ...decodeFields(doc.fields ?? {}), id } : null;
    },

    async fetchCityCases(ids) {
      if (!ids.length) return [];
      const out: Record<string, unknown>[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const resp = await authedFetch(env, `${docBase(env)}:batchGet`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ documents: ids.slice(i, i + 100).map((id) => `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/cityCases/${encodeURIComponent(id)}`) }),
        });
        if (!resp.ok) throw new Error(`firestore batchGet: ${resp.status} ${await resp.text()}`);
        const rows = (await resp.json()) as { found?: FsDocument }[];
        for (const r of rows) if (r.found) out.push({ ...decodeFields(r.found.fields ?? {}), id: r.found.name.split('/').pop() as string });
      }
      return out;
    },

    async listStreetDigestUsers(limit): Promise<UserDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'users' }],
        where: fieldFilter('prefs.streetDigest', 'EQUAL', { booleanValue: true }),
        limit,
      });
      return docs.map((d) => ({ ...(decodeFields(d.fields ?? {}) as unknown as UserDoc), uid: d.name.split('/').pop() as string }));
    },

    async listWeekDigestUsers(limit): Promise<UserDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'users' }],
        where: fieldFilter('prefs.weekDigest', 'EQUAL', { booleanValue: true }),
        limit,
      });
      return docs.map((d) => ({ ...(decodeFields(d.fields ?? {}) as unknown as UserDoc), uid: d.name.split('/').pop() as string }));
    },

    async listCityQuestions() {
      const docs = await runQuery(env, { from: [{ collectionId: 'cityQuestions' }], limit: 500 });
      return docs.map((d) => ({ ...(decodeFields(d.fields ?? {}) as unknown as CityQuestionsDoc), category: d.name.split('/').pop() as string }));
    },

    async getMeta<T>(docId: string): Promise<T | null> {
      const doc = await getDoc(env, `meta/${docId}`);
      return doc ? (decodeFields(doc.fields ?? {}) as T) : null;
    },

    async setMeta(docId, data): Promise<void> {
      await patchDoc(env, `meta/${docId}`, data);
    },

    async bumpMeta(docId, fields) {
      for (let i = 0; i < 3; i++) {
        const r = await commit(env, [{
          update: { name: docName(env, `meta/${docId}`), fields: {} }, updateMask: { fieldPaths: [] },
          updateTransforms: fields.map((fieldPath) => ({ fieldPath, increment: { integerValue: '1' } })),
        }]);
        if (r) return (r[0]?.transformResults ?? []).map((v) => Number(decodeValue(v)));
      }
      throw new Error('firestore commit: meta counter contended');
    },

    async putStormNotify(id, who): Promise<void> {
      await patchDoc(env, `stormNotify/${id}`, { ...who });
    },
    async getStormNotify(id) {
      const doc = await getDoc(env, `stormNotify/${id}`);
      return doc ? (decodeFields(doc.fields ?? {}) as unknown as StormNotify) : null;
    },
    async keepStormNotify(id, who): Promise<void> {
      await patchDoc(env, `stormKept/${id}`, { ...who });
    },
    async listStormNotify(limit) {
      const docs = await runQuery(env, { from: [{ collectionId: 'stormNotify' }], limit });
      return docs.map((d) => ({ ...(decodeFields(d.fields ?? {}) as unknown as StormNotify), id: d.name.split('/').pop() as string }));
    },
    async dropStormNotify(id): Promise<void> {
      const token = await getAccessToken(env);
      const resp = await fetch(`${docBase(env)}/stormNotify/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
      if (!resp.ok && resp.status !== 404) throw new Error(`dropStormNotify: ${resp.status}`);
    },

    async getMailQueue(key) {
      const doc = await getDoc(env, `mailQueue/${key}`);
      return { doc: doc ? (decodeFields(doc.fields ?? {}) as unknown as MailQueueDoc) : null, rev: doc?.updateTime ?? null };
    },
    async saveMailQueue(key, q, rev): Promise<boolean> {
      return (await commit(env, [
        { update: { name: docName(env, `mailQueue/${key}`), fields: encodeFields({ ...q }) }, currentDocument: rev ? { updateTime: rev } : { exists: false } },
      ])) !== null;
    },
    async listDueMailQueues(now, limit) {
      // A null dueAt (nothing waiting) never matches a number range, so an idle queue costs no reads.
      const docs = await runQuery(env, { from: [{ collectionId: 'mailQueue' }], where: fieldFilter('dueAt', 'LESS_THAN_OR_EQUAL', { integerValue: String(now) }), select: { fields: [{ fieldPath: 'dueAt' }] }, limit });
      return docs.map((d) => d.name.split('/').pop() as string);
    },

    async putPhoto(id, bytes, contentType): Promise<void> {
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const token = await getAccessToken(env);
      const resp = await fetch(`${docBase(env)}/photos/${id}`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ fields: { data: { bytesValue: btoa(bin) }, contentType: { stringValue: contentType }, createdAt: { timestampValue: new Date().toISOString() } } }),
      });
      if (!resp.ok) throw new Error(`putPhoto ${id}: ${resp.status} ${(await resp.text()).slice(0, 200)}`);
    },

    async getPhoto(id): Promise<{ bytes: Uint8Array; contentType: string } | null> {
      const token = await getAccessToken(env);
      const resp = await fetch(`${docBase(env)}/photos/${id}`, { headers: { authorization: `Bearer ${token}` } });
      if (resp.status === 404) return null;
      if (!resp.ok) throw new Error(`getPhoto ${id}: ${resp.status}`);
      const d = (await resp.json()) as { fields?: { data?: { bytesValue?: string }; contentType?: { stringValue?: string } } };
      const b64 = d.fields?.data?.bytesValue; if (!b64) return null;
      const bin = atob(b64); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return { bytes: out, contentType: d.fields?.contentType?.stringValue ?? 'image/jpeg' };
    },

    async countResolved(): Promise<number> {
      const filters = [fieldFilter('status', 'EQUAL', { stringValue: 'submitted' }), fieldFilter('portalStatus', 'IN', { arrayValue: { values: ['Resolved', 'Closed', 'Completed'].map((s) => ({ stringValue: s })) } })];
      return runCount(env, { from: [{ collectionId: 'reports' }], where: andFilter(...filters) });
    },

    async tryAcquireEngineLock(untilMs): Promise<boolean> {
      const doc = await getDoc(env, 'meta/engine');
      const cur = doc ? (decodeFields(doc.fields ?? {}) as { lock?: { until?: number } | null }) : null;
      if (cur?.lock?.until && cur.lock.until > Date.now()) return false;
      // Precondition: the doc must not have changed since we read it (or must not exist). Firestore returns 412 otherwise.
      const params = new URLSearchParams();
      params.append('updateMask.fieldPaths', 'lock');
      if (doc?.updateTime) params.append('currentDocument.updateTime', doc.updateTime); else params.append('currentDocument.exists', 'false');
      const resp = await authedFetch(env, `${docBase(env)}/meta/engine?${params.toString()}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fields: { lock: encodeValue({ until: untilMs }) } }),
      });
      if (resp.status === 412 || resp.status === 409) return false;
      if (!resp.ok) throw new Error(`engine lock PATCH: ${resp.status} ${await resp.text()}`);
      return true;
    },

    async releaseEngineLock(): Promise<void> {
      await patchDoc(env, 'meta/engine', { lock: null });
    },

    async putProof(reportId, name, bytes, contentType): Promise<string> {
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const id = `${reportId}_${name}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200);
      const token = await getAccessToken(env);
      const resp = await fetch(`${docBase(env)}/proofs/${id}`, {
        method: 'PATCH', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ fields: { reportId: { stringValue: reportId }, name: { stringValue: name }, data: { bytesValue: btoa(bin) }, contentType: { stringValue: contentType }, createdAt: { timestampValue: new Date().toISOString() } } }),
      });
      if (!resp.ok) throw new Error(`putProof ${id}: ${resp.status} ${(await resp.text()).slice(0, 200)}`);
      return id;
    },

    async listProofs(reportId): Promise<{ name: string; createdAt: string | null; contentType: string }[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'proofs' }],
        where: fieldFilter('reportId', 'EQUAL', { stringValue: reportId }),
        select: { fields: [{ fieldPath: 'name' }, { fieldPath: 'createdAt' }, { fieldPath: 'contentType' }] },
        limit: 20,
      });
      return docs.map((d) => {
        const f = decodeFields(d.fields ?? {}) as { name?: string; createdAt?: { toDate?: () => Date } | string; contentType?: string };
        const c = f.createdAt; const createdAt = !c ? null : typeof c === 'string' ? c : typeof c.toDate === 'function' ? c.toDate().toISOString() : null;
        return { name: String(f.name ?? ''), createdAt, contentType: String(f.contentType ?? 'image/jpeg') };
      });
    },

    async getProof(reportId, name): Promise<{ bytes: Uint8Array; contentType: string } | null> {
      const id = `${reportId}_${name}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200);
      const token = await getAccessToken(env);
      const resp = await fetch(`${docBase(env)}/proofs/${id}`, { headers: { authorization: `Bearer ${token}` } });
      if (resp.status === 404) return null;
      if (!resp.ok) throw new Error(`getProof ${id}: ${resp.status}`);
      const doc = (await resp.json()) as FsDocument;
      const b64 = (doc.fields?.data as { bytesValue?: string } | undefined)?.bytesValue ?? '';
      const bin = atob(b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { bytes, contentType: (doc.fields?.contentType as { stringValue?: string } | undefined)?.stringValue ?? 'image/jpeg' };
    },

    async findSubmittedUnconfirmed(limit): Promise<ReportDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: andFilter(fieldFilter('status', 'EQUAL', { stringValue: 'submitted' }), fieldFilter('caseIdPending', 'EQUAL', { booleanValue: true })),
        limit,
      });
      return docs.map(docToReport);
    },

    async listReports({ status, category, before, since, limit }): Promise<ReportDoc[]> {
      const filters: unknown[] = [];
      if (status) filters.push(fieldFilter('status', 'EQUAL', { stringValue: status }));
      if (category) filters.push(fieldFilter('category', 'EQUAL', { stringValue: category }));
      if (before) filters.push(fieldFilter('timestamp', 'LESS_THAN', { timestampValue: before }));
      if (since) filters.push(fieldFilter('timestamp', 'GREATER_THAN_OR_EQUAL', { timestampValue: new Date(since).toISOString() }));
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        ...(filters.length ? { where: filters.length === 1 ? filters[0] : andFilter(...filters) } : {}),
        orderBy: [{ field: { fieldPath: 'timestamp' }, direction: 'DESCENDING' }],
        limit,
      });
      return docs.map(docToReport);
    },

    async listUsers({ before, limit }): Promise<UserDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'users' }],
        ...(before ? { where: fieldFilter('createdAt', 'LESS_THAN', { stringValue: before }) } : {}),
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit,
      });
      return docs.map((d) => ({ ...(decodeFields(d.fields ?? {}) as unknown as UserDoc), uid: d.name.split('/').pop() as string }));
    },

    async listEvents({ level, kind, reportId, before, limit }) {
      // Filtered here: a filter plus the newest-first order would need a composite index each, and none is deployed for
      // events. 14 days of them is a few hundred, so a filtered list reads the newest EVENT_SCAN.
      const filtered = !!(level || kind || reportId);
      const docs = await runQuery(env, {
        from: [{ collectionId: 'events' }],
        ...(before ? { where: fieldFilter('at', 'LESS_THAN', { timestampValue: before }) } : {}),
        orderBy: [{ field: { fieldPath: 'at' }, direction: 'DESCENDING' }],
        limit: filtered ? Math.max(limit, EVENT_SCAN) : limit,
      });
      return docs.map((d) => {
        const data = decodeFields(d.fields ?? {}) as Record<string, unknown>;
        const ts = data.at as { toDate?: () => Date; seconds?: number } | string | null;
        const at = !ts ? '' : typeof ts === 'string' ? ts : typeof ts.toDate === 'function' ? ts.toDate().toISOString() : typeof ts.seconds === 'number' ? new Date(ts.seconds * 1000).toISOString() : '';
        return { id: d.name.split('/').pop() as string, at, level: String(data.level ?? 'info'), kind: String(data.kind ?? ''), msg: String(data.msg ?? ''), reportId: (data.reportId as string | null) ?? null, data: (data.data as Record<string, unknown> | null) ?? null };
      }).filter((e) => (!level || e.level === level) && (!kind || e.kind === kind) && (!reportId || e.reportId === reportId)).slice(0, limit);
    },

    async countUsers(): Promise<number> {
      return runCount(env, { from: [{ collectionId: 'users' }] });
    },

    async addEvent(ev): Promise<void> {
      const rnd = Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, '0')).join('');
      const id = `${Date.parse(ev.at).toString(36).padStart(9, '0')}_${rnd}`; // time-sortable id
      await patchDoc(env, `events/${id}`, { ...ev, at: new Date(ev.at) });
    },

    async recentEvents(limit): Promise<({ id: string; at: string; level: string; kind: string; msg: string; reportId?: string | null; data?: Record<string, unknown> | null })[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'events' }],
        orderBy: [{ field: { fieldPath: 'at' }, direction: 'DESCENDING' }],
        limit,
      });
      return docs.map((d) => {
        const data = decodeFields(d.fields ?? {}) as Record<string, unknown>;
        const ts = data.at as { toDate?: () => Date; seconds?: number } | string | null;
        const at = !ts ? '' : typeof ts === 'string' ? ts : typeof ts.toDate === 'function' ? ts.toDate().toISOString() : typeof ts.seconds === 'number' ? new Date(ts.seconds * 1000).toISOString() : '';
        return { id: d.name.split('/').pop() as string, at, level: String(data.level ?? 'info'), kind: String(data.kind ?? ''), msg: String(data.msg ?? ''), reportId: (data.reportId as string | null) ?? null, data: (data.data as Record<string, unknown> | null) ?? null };
      });
    },

    async putEmail(r): Promise<void> {
      await patchDoc(env, `emails/${r.id}`, { ...r, at: new Date(r.at) });
    },

    async getEmail(id): Promise<EmailRecord | null> {
      const doc = await getDoc(env, `emails/${id}`);
      return doc ? emailFromDoc(doc) : null;
    },

    async patchEmail(id, fields): Promise<void> {
      await patchDoc(env, `emails/${id}`, { ...fields, ...(fields.at ? { at: new Date(fields.at) } : {}) });
    },

    async listEmails({ before, limit }): Promise<EmailRecord[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'emails' }],
        ...(before ? { where: fieldFilter('at', 'LESS_THAN', { timestampValue: before }) } : {}),
        orderBy: [{ field: { fieldPath: 'at' }, direction: 'DESCENDING' }],
        limit,
      });
      return docs.map(emailFromDoc);
    },

    async findEmails({ reportId, addr, limit }): Promise<EmailRecord[]> {
      const where = reportId ? fieldFilter('reportId', 'EQUAL', { stringValue: reportId })
        : addr ? fieldFilter('addrs', 'ARRAY_CONTAINS', { stringValue: addr.toLowerCase() }) : null;
      if (!where) return [];
      const docs = await runQuery(env, { from: [{ collectionId: 'emails' }], where, limit });
      return docs.map(emailFromDoc).sort((a, b) => b.at.localeCompare(a.at));
    },

    async findUserByEmail(email): Promise<UserDoc | null> {
      for (const v of [...new Set([email, email.toLowerCase()])]) {
        const docs = await runQuery(env, { from: [{ collectionId: 'users' }], where: fieldFilter('email', 'EQUAL', { stringValue: v }), limit: 1 });
        if (docs[0]) return { ...(decodeFields(docs[0].fields ?? {}) as unknown as UserDoc), uid: docs[0].name.split('/').pop() as string };
      }
      return null;
    },

    async deleteEmailsBefore(date, limit): Promise<number> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'emails' }],
        where: fieldFilter('at', 'LESS_THAN', { timestampValue: date.toISOString() }),
        select: { fields: [{ fieldPath: 'at' }] },
        limit,
      });
      const token = await getAccessToken(env);
      let n = 0;
      for (const d of docs) {
        const resp = await fetch(`${docBase(env)}/emails/${d.name.split('/').pop()}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
        if (resp.ok || resp.status === 404) n++;
      }
      return n;
    },

    async deleteEventsBefore(date, limit): Promise<number> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'events' }],
        where: fieldFilter('at', 'LESS_THAN', { timestampValue: date.toISOString() }),
        select: { fields: [{ fieldPath: 'at' }] },
        limit,
      });
      const token = await getAccessToken(env);
      let n = 0;
      for (const d of docs) {
        const resp = await fetch(`${docBase(env)}/events/${d.name.split('/').pop()}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
        if (resp.ok || resp.status === 404) n++;
      }
      return n;
    },

    async deletePhoto(id): Promise<void> {
      const token = await getAccessToken(env);
      const resp = await fetch(`${docBase(env)}/photos/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
      if (!resp.ok && resp.status !== 404) throw new Error(`deletePhoto ${id}: ${resp.status}`);
    },

    async findResolvedBefore(date, limit): Promise<ReportDoc[]> {
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: andFilter(
          fieldFilter('status', 'EQUAL', { stringValue: 'submitted' }),
          fieldFilter('portalStatusUpdatedAt', 'LESS_THAN_OR_EQUAL', { timestampValue: date.toISOString() }),
        ),
        limit,
      });
      return docs.map(docToReport).filter((r) => TERMINAL_PORTAL_STATUS.test(r.portalStatus ?? '') && !!r.photo);
    },

    // ── Accounts ──
    async getUser(uid): Promise<UserDoc | null> {
      const doc = await getDoc(env, `users/${uid}`);
      return doc ? ({ ...(decodeFields(doc.fields ?? {}) as unknown as UserDoc), uid }) : null;
    },

    async patchUser(uid, fields): Promise<void> {
      await patchDoc(env, `users/${uid}`, fields);
    },

    async getPushOwner(id): Promise<{ uid: string } | null> {
      const doc = await getDoc(env, `pushEndpoints/${id}`);
      const uid = doc ? (decodeFields(doc.fields ?? {}) as { uid?: unknown }).uid : null;
      return typeof uid === 'string' && uid ? { uid } : null;
    },

    async setPushOwner(id, uid): Promise<void> {
      await patchDoc(env, `pushEndpoints/${id}`, { uid, updatedAt: new Date().toISOString() });
    },

    // ── The After-Storm Walk (storm.ts) ──
    async getStormWalk(uid) {
      const doc = await getDoc(env, `stormWalks/${uid}`);
      return { ...walkOf(doc), rev: doc?.updateTime ?? null };
    },

    async saveStormWalk(uid, { checks, patrols, drains }, rev): Promise<boolean> {
      return (await commit(env, [
        { update: { name: docName(env, `stormWalks/${uid}`), fields: encodeFields({ checks, patrols, drains, updatedAt: new Date().toISOString() }) }, currentDocument: rev ? { updateTime: rev } : { exists: false } },
      ])) !== null;
    },

    async listStormWalks(limit) {
      const docs = await runQuery(env, { from: [{ collectionId: 'stormWalks' }], orderBy: [{ field: { fieldPath: 'updatedAt' }, direction: 'DESCENDING' }], limit });
      return docs.map((d) => ({ uid: d.name.split('/').pop() as string, ...walkOf(d) }));
    },

    async bumpStormCrew(day, person, n) {
      await commit(env, [{
        update: { name: docName(env, 'meta/stormCrew'), fields: {} }, updateMask: { fieldPaths: [] },
        updateTransforms: [{ fieldPath: `days.d${day.replaceAll('-', '')}.${person}`, increment: { integerValue: String(n) } }],
      }]);
    },

    async countSubmittedSince(iso) {
      return runCount(env, {
        from: [{ collectionId: 'reports' }],
        where: andFilter(
          fieldFilter('status', 'EQUAL', { stringValue: 'submitted' }),
          fieldFilter('statusUpdatedAt', 'GREATER_THAN_OR_EQUAL', { timestampValue: iso }),
        ),
      });
    },

    async findReportsByOwner(uid, limit): Promise<ReportDoc[]> {
      // Single equality filter → no composite index; sorted here.
      const docs = await runQuery(env, {
        from: [{ collectionId: 'reports' }],
        where: fieldFilter('ownerUid', 'EQUAL', { stringValue: uid }),
        limit,
      });
      return docs.map(docToReport).sort((a, b) => (b.timestamp?.seconds ?? 0) - (a.timestamp?.seconds ?? 0));
    },

    async fetchReports(ids): Promise<ReportDoc[]> {
      if (!ids.length) return [];
      const out: ReportDoc[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const resp = await authedFetch(env, `${docBase(env)}:batchGet`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ documents: ids.slice(i, i + 100).map((id) => `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/reports/${id}`) }),
        });
        if (!resp.ok) throw new Error(`firestore batchGet: ${resp.status} ${await resp.text()}`);
        const rows = (await resp.json()) as { found?: FsDocument }[];
        for (const r of rows) if (r.found) out.push(docToReport(r.found));
      }
      return out;
    },

    async countOwnerByStatus(uid, status): Promise<number> {
      return runCount(env, {
        from: [{ collectionId: 'reports' }],
        where: andFilter(
          fieldFilter('ownerUid', 'EQUAL', { stringValue: uid }),
          fieldFilter('status', 'EQUAL', { stringValue: status }),
        ),
      });
    },

  };
}

// ── AuthStore (Playwright storageState persisted as JSON in meta/portalAuth) ──
export function createAuthStore(store: Store): AuthStore {
  return {
    async load(): Promise<Record<string, unknown> | null> {
      const meta = await store.getMeta<{ json?: string }>('portalAuth');
      if (!meta?.json) return null;
      try {
        return JSON.parse(meta.json) as Record<string, unknown>;
      } catch {
        return null;
      }
    },
    async save(state): Promise<void> {
      // Stored as a JSON string to round-trip Playwright storageState verbatim, sidestepping
      // Firestore's nested-map field-name and depth constraints.
      await store.setMeta('portalAuth', { json: JSON.stringify(state), savedAt: new Date().toISOString() });
    },
  };
}
