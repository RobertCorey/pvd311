/**
 * portal.sim.test.ts — the REAL WorkerPortal driver, end-to-end, against the local
 * Power-Pages-shaped simulator (worker/test/sim/server.ts) with a real local Chromium.
 * Zero traffic to 311.providenceri.gov: PORTAL_BASE_URL points at 127.0.0.1.
 *
 * The seam: @cloudflare/playwright.launch() connects over a Browser Rendering binding and its
 * bundled playwright-core cannot spawn a local browser, so we mock the module and route launch()
 * to a real Playwright Chromium resolved from the repo (see ./sim/browser.ts). Everything else —
 * ensureLoggedIn, fillStep1 (incl. honeypot + case-type modal), fillStep2, fillStep3
 * (dumpControls/setControl), submit, extractCaseId, readMyRequests/parseRow, canary — is
 * the production code path unchanged.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

// Route the driver's `launch(env.BROWSER)` to a real local Chromium. The holder is populated in
// beforeAll; launch() is only invoked once tests run, so the null-at-hoist-time value is fine.
const h = vi.hoisted(() => ({ chromium: null as any }));
vi.mock('@cloudflare/playwright', () => ({
  launch: async () => h.chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] }),
}));

import { createPortal } from '../src/portal';
import { loadRealChromium } from './sim/browser';
import { startSim, type Sim } from './sim/server';
import { makeEnv, memAuthStore, makeReport } from './sim/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let sim: Sim;
let source: string;

beforeAll(async () => {
  const loaded = await loadRealChromium();
  h.chromium = loaded.chromium;
  source = loaded.source;
  sim = await startSim();
});
afterAll(async () => { await sim?.close(); });
beforeEach(() => { sim.reset(); });

describe('portal simulator — happy path', () => {
  it('resolves a real Playwright from the repo (documents the seam)', () => {
    expect(source).toMatch(/node_modules\/playwright(-core)?\/index\.js$/);
  });

  it('logs in, runs the full wizard, and returns a confirmed PVD case id', async () => {
    const auth = memAuthStore();
    const portal = createPortal(makeEnv(sim.url), { auth });
    await portal.launch();
    const drafts: any[] = [];
    const res = await portal.submitReport(makeReport(), { mode: 'live', onDraft: async (d) => { drafts.push(d); } });
    await portal.close();

    expect(res.mode).toBe('live');
    expect(res.caseId).toMatch(/^PVD2026-\d{5}$/);
    expect(res.caseIdConfirmed).toBe(true); // matched OUR draft's row in the grid, left Draft
    expect(res.leftBlank).toBeUndefined(); // pothole's only Step-3 control (cop_size) is asked in the app
    // Drafts were persisted after Step 1 (step 2) and Step 2 (step 3); the PVD is read off the draft
    // (Edit-Request input#title) so each carries the assigned case id.
    expect(drafts.some((d) => d.step === 2)).toBe(true);
    expect(drafts.some((d) => d.step === 3)).toBe(true);
    expect(drafts.find((d) => d.step === 2)?.entityId).toBeTruthy();
    expect(drafts.find((d) => d.step === 3)?.caseId).toMatch(/^PVD2026-\d{5}$/);

    const s = sim.snapshot();
    expect(s.casesCreated).toBe(1);
    expect(s.submitPosts).toBe(1);
    expect(s.signInPosts).toBe(1);
    // Our draft row converted to Submitted and now carries the returned PVD number.
    expect(s.cases.find((c) => c.pvd === res.caseId)).toMatchObject({ status: 'Submitted' });
  });

  it('pin whose reverse geocode is a bare street name → the typed house-number address goes to the city (PVD2026-89374 regression)', async () => {
    const realFetch = globalThis.fetch;
    const arcgis = vi.fn(async () => new Response(JSON.stringify({ address: { Address: 'Dorrance St', LongLabel: 'Dorrance St, Providence, RI, 02903, USA', City: 'Providence', RegionAbbr: 'RI', Postal: '02903', CountryCode: 'USA', Addr_type: 'StreetName' } })));
    globalThis.fetch = ((input: any, init?: any) => (String(input).includes('geocode.arcgis.com') ? arcgis() : realFetch(input, init))) as any;
    try {
      const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
      await portal.launch();
      const res = await portal.submitReport(makeReport({ address: '25 Dorrance St', lat: 41.8239, lng: -71.4128 }), { mode: 'live' });
      await portal.close();
      expect(arcgis).toHaveBeenCalledTimes(1);
      expect(res.caseId).toMatch(/^PVD2026-\d{5}$/);
      // The typed address was resolved through the portal's own autocomplete (street keeps the house number).
      expect(sim.snapshot().cases.find((c) => c.pvd === res.caseId)).toMatchObject({ status: 'Submitted', street: '25 Dorrance St' });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('pin whose reverse geocode has the house number the reporter kept → the pin address goes to the city', async () => {
    const realFetch = globalThis.fetch;
    const arcgis = vi.fn(async () => new Response(JSON.stringify({ address: { Address: '30 Dorrance St', LongLabel: '30 Dorrance St, Providence, RI, 02903, USA', City: 'Providence', RegionAbbr: 'RI', Postal: '02903', CountryCode: 'USA', Addr_type: 'PointAddress' } })));
    globalThis.fetch = ((input: any, init?: any) => (String(input).includes('geocode.arcgis.com') ? arcgis() : realFetch(input, init))) as any;
    try {
      const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
      await portal.launch();
      const res = await portal.submitReport(makeReport({ address: '30 Dorrance St', lat: 41.8239, lng: -71.4128 }), { mode: 'live' });
      await portal.close();
      expect(sim.snapshot().cases.find((c) => c.pvd === res.caseId)).toMatchObject({ status: 'Submitted', street: '30 Dorrance St' });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('reporter corrected the pin\'s house number (PVD2026-90139: typed 217, pin said 258) → the typed address goes to the city', async () => {
    const realFetch = globalThis.fetch;
    const arcgis = vi.fn(async () => new Response(JSON.stringify({ address: { Address: '30 Dorrance St', LongLabel: '30 Dorrance St, Providence, RI, 02903, USA', City: 'Providence', RegionAbbr: 'RI', Postal: '02903', CountryCode: 'USA', Addr_type: 'StreetAddress' } })));
    globalThis.fetch = ((input: any, init?: any) => (String(input).includes('geocode.arcgis.com') ? arcgis() : realFetch(input, init))) as any;
    try {
      const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
      await portal.launch();
      const res = await portal.submitReport(makeReport({ address: '25 Dorrance St', lat: 41.8239, lng: -71.4128 }), { mode: 'live' });
      await portal.close();
      expect(sim.snapshot().cases.find((c) => c.pvd === res.caseId)).toMatchObject({ status: 'Submitted', street: '25 Dorrance St' });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('check-before-create: a retry whose draft already converted returns alreadyFiled without re-running the wizard', async () => {
    // First: a clean submit produces a Submitted grid row with a real PVD number.
    const p1 = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await p1.launch();
    const first = await p1.submitReport(makeReport(), { mode: 'live' });
    await p1.close();
    const caseId = first.caseId!;
    const before = sim.snapshot();
    expect(before.casesCreated).toBe(1);

    // Then: a retry carrying that draft's caseId sees it already filed (non-Draft) and short-circuits.
    const p2 = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await p2.launch();
    const retry = await p2.submitReport(
      makeReport({ portalDraft: { url: `${sim.url}/my-requests/New-Request/?stepid=step3&id=x`, entityId: 'x', step: 3, savedAt: new Date().toISOString(), caseId } as any }),
      { mode: 'live' },
    );
    await p2.close();

    expect(retry.alreadyFiled).toBe(true);
    expect(retry.caseId).toBe(caseId);
    const after = sim.snapshot();
    expect(after.casesCreated).toBe(1); // no new case
    expect(after.submitPosts).toBe(before.submitPosts); // no wizard, no submit
    expect(after.step1Posts).toBe(before.step1Posts);
  });

  it('slow Submit postback (> 10 s; PVD2026-90089/90090 on 2026-10-16): the click times out but the case IS filed — return the confirmed PVD, never throw', async () => {
    sim.mutate('slow-postback', { ms: '12000' });
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    const res = await portal.submitReport(makeReport(), { mode: 'live' });
    await portal.close();

    expect(res.caseId).toMatch(/^PVD2026-\d{5}$/);
    expect(res.caseIdConfirmed).toBe(true);
    const s = sim.snapshot();
    expect(s.submitPosts).toBe(1);
    expect(s.casesCreated).toBe(1);
    expect(s.cases.find((c) => c.pvd === res.caseId)).toMatchObject({ status: 'Submitted' });
  });

  it('a slow page whose button still says "Submit" after 5 s, with no error from the city (2026-12-29): the case IS filed, never called a refusal', async () => {
    sim.mutate('slow-postback', { ms: '100', quiet: '8000' });
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    const res = await portal.submitReport(makeReport(), { mode: 'live' });
    await portal.close();
    expect(res.caseId).toMatch(/^PVD2026-\d{5}$/);
    expect(res.caseIdConfirmed).toBe(true);
    expect(sim.snapshot().casesCreated).toBe(1);
  });

  it('hung Submit postback (no answer in 60 s): recorded as filed with the case number unconfirmed (draft PVD as candidate) — a throw would retry and file it twice', async () => {
    sim.mutate('slow-postback', { ms: '75000' });
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    const drafts: any[] = [];
    const res = await portal.submitReport(makeReport(), { mode: 'live', onDraft: async (d) => { drafts.push(d); } });
    await portal.close();

    const draftPvd = drafts.find((d) => d.step === 3)?.caseId;
    expect(draftPvd).toMatch(/^PVD2026-\d{5}$/);
    expect(res.caseId).toBeUndefined();
    expect(res.caseIdConfirmed).toBe(false); // engine records submitted + caseIdPending; the watcher reconciles
    expect(res.caseIdCandidate).toBe(draftPvd);
    expect(sim.snapshot().casesCreated).toBe(1);
  });

  it('a stale draft that will not resume → a fresh draft is filed and the result describes the FRESH one (2026-10-16 duplicate root cause)', async () => {
    const stale = { url: `${sim.url}/my-requests/New-Request/?stepid=step2&id=gone`, entityId: 'stale-guid', step: 2, savedAt: new Date().toISOString(), caseId: null };
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    const drafts: any[] = [];
    const res = await portal.submitReport(makeReport({ portalDraft: stale as any }), { mode: 'live', onDraft: async (d) => { drafts.push(d); } });
    await portal.close();

    const fresh = drafts.find((d) => d.step === 3);
    expect(fresh.entityId).toBeTruthy();
    expect(fresh.entityId).not.toBe('stale-guid');
    expect(res.entityId).toBe(fresh.entityId);      // was 'stale-guid' → portalEntityId → watcher matched the abandoned Draft
    expect(res.caseIdCandidate).toBe(fresh.caseId);
    expect(res.caseId).toBe(fresh.caseId);
    expect(sim.snapshot().casesCreated).toBe(1);
  });

  it('draft-resume: a persisted Step-3 draft resumes without re-running Step 1/2, reusing the login', async () => {
    const auth = memAuthStore();
    const report = makeReport();

    // Pass 1: inspect mode drives the wizard to Step 3 (creating the draft entity) but never submits.
    const p1 = createPortal(makeEnv(sim.url), { auth });
    await p1.launch();
    const drafts: any[] = [];
    const r1 = await p1.submitReport(report, { mode: 'inspect', onDraft: async (d) => { drafts.push(d); } });
    await p1.close();

    expect(r1.mode).toBe('inspect');
    const step3Draft = drafts.find((d) => d.step === 3 && d.entityId);
    expect(step3Draft?.entityId).toBeTruthy();
    expect(step3Draft?.caseId).toMatch(/^PVD2026-\d{5}$/); // PVD read off the draft before any submit
    let s = sim.snapshot();
    expect(s.step1Posts).toBe(1);
    expect(s.step2Posts).toBe(1);
    expect(s.submitPosts).toBe(0); // inspect stops before Submit
    expect(s.signInPosts).toBe(1);

    // Pass 2: a new driver instance resumes from the persisted draft and submits.
    const p2 = createPortal(makeEnv(sim.url), { auth });
    await p2.launch();
    const r2 = await p2.submitReport({ ...report, portalDraft: step3Draft } as any, { mode: 'live' });
    await p2.close();

    expect(r2.caseId).toMatch(/^PVD2026-\d{5}$/);
    expect(r2.alreadyFiled).toBeFalsy(); // the draft was still Draft, so it genuinely resumed + submitted
    s = sim.snapshot();
    expect(s.step1Posts).toBe(1); // unchanged — resume skipped Step 1
    expect(s.step2Posts).toBe(1); // unchanged — resume skipped Step 2
    expect(s.submitPosts).toBe(1);
    expect(s.casesCreated).toBe(1);
    expect(s.signInPosts).toBe(1); // login reused via persisted storageState, not repeated
    expect(auth.peek()).toBeTruthy();
  });

  it('readMyRequests parses the grid: the Draft row (no PVD; keyed by GUID) and the converted (Submitted) row', async () => {
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    await portal.ensureLoggedIn();
    const rows = await portal.readMyRequests();
    await portal.close();

    expect(rows.length).toBeGreaterThanOrEqual(3);
    // The Draft row renders no PVD number → parseRow yields no case id → the driver keys it by its GUID.
    const draft = rows.find((r) => r.status === 'Draft');
    expect(draft).toBeTruthy();
    expect(draft!.caseId).toBeNull();
    expect(draft!.entityId).toBe('seed-draft-0001');
    // The numbered rows parse by case id.
    const byId = Object.fromEntries(rows.filter((r) => r.caseId).map((r) => [r.caseId, r]));
    expect(byId['PVD2026-00099']).toMatchObject({ status: 'Submitted', street: '22 Oak St' });
    expect(byId['PVD2026-00098']).toMatchObject({ status: 'Assigned' });
  });

  it('readCaseDetail: search → row → modal iframe → fields + timeline (routing emails); closes + clears; null for unknown', async () => {
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    await portal.ensureLoggedIn();
    const before = sim.snapshot();
    const detail = await portal.readCaseDetail('PVD2026-00098');
    expect(detail).toBeTruthy();
    expect(detail!.fields.title).toMatchObject({ label: 'Case Title', value: 'PVD2026-00098 Report Street Light Issue', readonly: true });
    expect(detail!.fields.casetypecode).toMatchObject({ label: 'Request Type', value: 'Problem', readonly: false });
    expect(detail!.fields.cop_workordercreated).toMatchObject({ value: 'No', readonly: true });
    expect(Object.keys(detail!.fields).some((k) => k.startsWith('frm_pref_'))).toBe(false); // honeypot never read
    expect(detail!.fields.UpdateButton).toBeUndefined();
    expect(detail!.notes.map((n) => [n.from, n.to])).toEqual([['PVD 311', 'RI Energy'], ['PVD 311', 'Verizon'], ['PVD 311', 'test@pvdsnow.org']]);
    expect(detail!.notes[0]).toMatchObject({ modifiedOn: '8/18/2026 11:35 AM' });
    expect(detail!.notes[0].text).toContain('PVD311:0100002');
    expect(detail!.rowStatus).toBe('Assigned'); // the row's Status Reason (the case's), read with the grid parser
    // Non-mutating: no posts, and the grid is back to its full, unfiltered state.
    const after = sim.snapshot();
    expect(after.submitPosts).toBe(before.submitPosts);
    expect((await portal.readMyRequests()).length).toBeGreaterThanOrEqual(3);
    expect(await portal.readCaseDetail('PVD2026-99999')).toBeNull();
    await portal.close();
  });

  it('readCaseDetail right after ensureLoggedIn (the daily path): the grid is still rendering, the case is still found', async () => {
    // runDaily calls ensureLoggedIn() — which lands on /my-requests/ and returns as soon as .username is there —
    // and then captureCaseDetails. The live grid (Fluent DetailsList) renders its rows ~2-3 s later, so a driver
    // that trusts "already on /my-requests/" sees an empty grid and logs "not found in My Requests" (2026-10-01/02,
    // PVD2026-89374). The second ensureLoggedIn below is the already-signed-in shape; the sim holds rows back.
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    await portal.ensureLoggedIn();
    await portal.ensureLoggedIn(); // signed in → goto /my-requests/, .username present, return immediately
    expect(new URL((portal as any).getPage().url()).pathname).toBe('/my-requests/');
    const detail = await portal.readCaseDetail('PVD2026-00098');
    expect(detail).toBeTruthy();
    expect(detail!.fields.title.value).toBe('PVD2026-00098 Report Street Light Issue');
    await portal.close();
  });

  it('a case past the grid\'s window (grid-window): not in the scan, which still reads complete; readCaseDetail finds it by search, with its status', async () => {
    // 2026-10-30: My Requests shows its newest 12 rows and readMyRequestsPaged calls that complete; 6 of 17 cases froze.
    sim.mutate('grid-window', { n: '2' }); // the Draft + PVD2026-00099 render; PVD2026-00098 only through the search box
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    await portal.ensureLoggedIn();
    const scan = await portal.readMyRequestsPaged();
    expect(scan.rows.map((r) => r.caseId)).toEqual([null, 'PVD2026-00099']);
    expect(scan.complete).toBe(true);
    const detail = await portal.readCaseDetail('PVD2026-00098');
    expect(detail?.fields.title.value).toBe('PVD2026-00098 Report Street Light Issue');
    expect(detail?.rowStatus).toBe('Assigned');
    expect(await portal.readCaseDetail('PVD2026-99999')).toBeNull(); // searched, no such case: the only null
    expect((await portal.readMyRequestsPaged()).rows).toHaveLength(2); // search cleared: back to the window
    await portal.close();
  });

  it('a slow search (slow-search, 5 s) still finds a case past the window: the driver waits for the row, not a fixed 3 s', async () => {
    // A null here is reconcile's evidence the case is gone; the old fixed 3 s wait turned a slow answer into one.
    sim.mutate('grid-window', { n: '2' });
    sim.mutate('slow-search', { ms: '5000' });
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    await portal.ensureLoggedIn();
    const detail = await portal.readCaseDetail('PVD2026-00098');
    expect(detail?.fields.title.value).toBe('PVD2026-00098 Report Street Light Issue');
    expect(detail?.rowStatus).toBe('Assigned');
    await portal.close();
  });

  it('readCaseDetail reads every case in a run even when a detail modal will not close (sticky-detail-modal)', async () => {
    // 2026-10-16: each watcher run read its first case, then every later row click timed out at 30 s ("visible,
    // enabled and stable") — the first case's modal was still over the grid. Each read now starts on a fresh grid.
    sim.mutate('sticky-detail-modal');
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    await portal.ensureLoggedIn();
    expect((await portal.readCaseDetail('PVD2026-00098'))?.fields.title.value).toBe('PVD2026-00098 Report Street Light Issue');
    expect((await portal.readCaseDetail('PVD2026-00099'))?.fields.title.value).toBe('PVD2026-00099 Missed Trash Day Pick-up Issue');
    await portal.close();
  });

  it('canary passes against the fresh contract and is non-mutating (no submit, no wizard advance)', async () => {
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    const c = await portal.canary();
    await portal.close();

    expect(c.ok).toBe(true);
    expect(c.missing).toEqual([]);
    expect(c.notes.join(' ')).toMatch(/lookup modal: \d+ rows/);

    const s = sim.snapshot();
    expect(s.submitPosts).toBe(0);
    expect(s.casesCreated).toBe(0);
    expect(s.step1Posts).toBe(0); // canary never clicks Next
  });

  it('listCaseTypes reads EVERY page of the lookup modal (126 types over 13 pages; the table empties while a page loads) and is non-mutating', async () => {
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    const types = await portal.listCaseTypes();
    await portal.close();

    expect(types.length).toBe(126); // the whole Aug-21 census, not just page 1 (2026-10-04: 50 of 128 → "78 removed")
    expect(new Set(types.map((t) => t.id)).size).toBe(126);
    expect(types.map((t) => t.name)).toContain('Zoning Violation Concerns'); // last page
    expect(types.map((t) => t.name)).toContain('Pothole Report');
    const s = sim.snapshot();
    expect(s.step1Posts).toBe(0);
    expect(s.casesCreated).toBe(0);
  });

  it('the photo comes from our store and reaches the form, whatever host its address names; a lost one is said, and linked', async () => {
    const photo = 'https://pvd311-worker.pvd311-worker.workers.dev/api/photos/abcdefghij';
    const file = async (got: { bytes: Uint8Array; contentType: string } | null) => {
      const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore(), photo: async (id) => (id === 'abcdefghij' ? got : null) });
      await portal.launch();
      const res = await portal.submitReport(makeReport({ photo }), { mode: 'live' });
      await portal.close();
      return { missing: res.photoMissing, ...sim.snapshot().lastSubmit! };
    };
    const ok = await file({ bytes: new Uint8Array(321), contentType: 'image/jpeg' });
    expect(ok.missing).toBe(false);
    expect(ok.files).toEqual([321]);
    const lost = await file(null);
    expect(lost.missing).toBe(true);
    expect(lost.files).toEqual([]);
    expect(lost.description).toContain('Photo: https://api.fixmypvd.org/api/photos/abcdefghij');
  });

  it('no AI fill (Rob, 2026-10-17): a city question the reporter skipped is left blank and named in the description; the report still files', async () => {
    const report = makeReport({ category: 'noise', extra: null, photo: null }); // noise asks "Where is the noise from" in the app; skipped here
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    const res = await portal.submitReport(report, { mode: 'live' });
    await portal.close();

    expect(res.caseId).toMatch(/^PVD2026-\d{5}$/);
    expect(res.scouted).toBeUndefined();
    expect(res.leftBlank).toHaveLength(1);
    const s = sim.snapshot();
    expect(s.casesCreated).toBe(1);
    expect(s.lastSubmit?.fields.cop_whereisthenoisefrom ?? '').toBe('');
    expect(s.lastSubmit?.description).toContain(`Not specified by the reporter: ${res.leftBlank![0]}.`);
  });

  it('the reporter\'s in-app answer goes to the city verbatim (noise → "Where is the noise from")', async () => {
    const report = makeReport({ category: 'noise', extra: { noiseSource: 'Car' }, photo: null });
    const portal = createPortal(makeEnv(sim.url), { auth: memAuthStore() });
    await portal.launch();
    const res = await portal.submitReport(report, { mode: 'live' });
    await portal.close();
    expect(res.caseId).toMatch(/^PVD2026-\d{5}$/);
    expect(res.leftBlank).toBeUndefined();
    expect(sim.snapshot().lastSubmit?.fields.cop_whereisthenoisefrom).toBeTruthy();
  });

  it('exposes the /_sim control endpoints over HTTP', async () => {
    const reset = await (await fetch(`${sim.url}/_sim/reset`)).json();
    expect(reset.ok).toBe(true);
    await fetch(`${sim.url}/_sim/mutate?name=submit-500`);
    const st = await (await fetch(`${sim.url}/_sim/state`)).json();
    expect(st.mutations).toContain('submit-500');
    expect(st).toMatchObject({ submitPosts: 0, casesCreated: 0 });
    sim.reset();
  });
});
