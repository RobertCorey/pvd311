/**
 * portal.ts — the Providence 311 wizard driver, ported to Cloudflare Browser Run
 * (@cloudflare/playwright). One instance per cron tick; always close().
 *
 * Faithful port of automation/src/portal.ts (submit wizard), automation/src/canary.ts
 * (zero-draft selector canary) and the read-only My Requests scrape from
 * automation/src/watcher.ts. Differences forced by the Workers runtime:
 *   - No fs/os/tmpdir: photos are fetched into a buffer and pushed via setInputFiles({buffer}).
 *   - No process.env: all config comes from `env` / module constants.
 *   - Auth state (Playwright storageState) is persisted through the injected AuthStore,
 *     not a JSON file on disk.
 *   - Proof screenshots are handed to opts.saveProof(name, png) instead of written to a PROOF_DIR.
 *
 * `document` / `window` / `location` below are the browser-page globals referenced inside
 * page.evaluate()/waitForFunction() callbacks. The Worker's tsconfig has no DOM lib, so they are
 * declared as ambient `any` purely for type-checking; the declarations are erased at build and the
 * identifiers resolve to the real browser globals when the serialized callback runs in the page.
 */
import { launch, type Browser, type BrowserContext, type Page } from '@cloudflare/playwright';
import { CATEGORIES, resolveField } from '../../shared/categories.js';
import type {
  Step3PageDump,
  AuthStore,
  CaseDetailRaw,
  Env,
  Portal,
  PortalDraft,
  ReportDoc,
  Store,
  SubmitMode,
  SubmitOptions,
  SubmitResult,
} from './contracts.js';
import type { PortalControl } from './scout.js';
import { chooseStep2Source, buildDescription, photoId } from './address.js';
import { SEED } from './cityquestions.js';

declare const document: any;
declare const window: any;
declare const location: any;

const STEP_TIMEOUT = 45_000; // Portal postbacks observed at 5–18s; wizard+modal measured ~37s in the spike.
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** How the city should send updates (#cop_methodofupdate). '585680002' Email → the account's contact address, which is the
 *  relay inbox (relay.ts) once PORTAL_NOTIFY_METHOD is set; default '585680003' No Contact Necessary. */
const DEFAULT_NOTIFICATION_METHOD = '585680003';
/** Scout confidence below this leaves the unsure questions blank (named in the description) rather than guessing. */

const STEP1_SELECTORS: Record<string, string> = {
  requestType: '#casetypecode',
  caseTypeLaunch: 'button[aria-label*="Case Type" i][aria-label*="lookup modal" i]',
  notificationMethod: '#cop_methodofupdate',
  nextButton: '#NextButton',
  honeypot: 'input[id^="frm_pref_"]',
};

type StorageStateOpt = NonNullable<Parameters<Browser['newContext']>[0]>['storageState'];
type SetInputFilesArg = Parameters<Page['setInputFiles']>[1];

export interface PortalDeps {
  auth: AuthStore;
  /** Our stored photos, by report id. */
  photo?: Store['getPhoto'];
}

export function createPortal(env: Env, deps: PortalDeps): Portal {
  return new WorkerPortal(env, deps);
}

class WorkerPortal implements Portal {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private loggedIn = false;

  constructor(private readonly env: Env, private readonly deps: PortalDeps) {}

  private get portal(): string {
    return this.env.PORTAL_BASE_URL;
  }

  async launch(): Promise<void> {
    // Browser Run closes a session after 60 s with no CDP traffic. A Submit postback wait (60 s) can
    // sit that long, so keep the session up to the 10-min max; close() still ends it as soon as the tick is done.
    this.browser = await launch(this.env.BROWSER, { keep_alive: 600_000 });
    const state = await this.deps.auth.load();
    this.context = await this.browser.newContext({
      viewport: { width: 1280, height: 900 },
      userAgent: UA,
      ...(state ? { storageState: state as StorageStateOpt } : {}),
    });
    this.page = await this.context.newPage();
  }

  async close(): Promise<void> {
    // Only persist storage state if we actually logged in, mirroring the Node submitter.
    if (this.context && this.loggedIn) {
      try {
        const state = await this.context.storageState();
        await this.deps.auth.save(state as unknown as Record<string, unknown>);
      } catch {
        /* non-fatal */
      }
    }
    await this.browser?.close().catch(() => {});
    this.browser = null;
    this.context = null;
    this.page = null;
    this.loggedIn = false;
  }

  private getPage(): Page {
    if (!this.page) throw new Error('Browser not launched');
    return this.page;
  }

  // ── Login ──────────────────────────────────────────────────

  async ensureLoggedIn(force = false): Promise<void> {
    const page = this.getPage();
    if (!force) {
      try {
        await page.goto(`${this.portal}/my-requests/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
        if (await page.$('.username')) {
          this.loggedIn = true;
          return;
        }
      } catch {
        /* fall through to login */
      }
    }
    await page.goto(`${this.portal}/SignIn?returnUrl=%2F`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.fill('#Username', this.env.PORTAL_EMAIL);
    await page.fill('#PasswordValue', this.env.PORTAL_PASSWORD);
    await page.click('#submit-signin-local');
    await page.waitForURL('**/', { timeout: 20_000 });
    if (!(await page.$('.username'))) throw new Error('Portal login failed — no username element after sign-in');
    this.loggedIn = true;
  }

  /** True when the portal bounced us to the sign-in page mid-flow. */
  private async sessionLost(): Promise<boolean> {
    return /\/SignIn/i.test(this.getPage().url());
  }

  // ── Submit a single report ─────────────────────────────────

  async submitReport(report: ReportDoc, opts: SubmitOptions = {}): Promise<SubmitResult> {
    await this.ensureLoggedIn();
    try {
      return await this.runWizard(report, opts);
    } catch (err) {
      // One re-auth retry if the session died mid-wizard.
      if (await this.sessionLost()) {
        await this.ensureLoggedIn(true);
        return await this.runWizard(report, opts);
      }
      throw err;
    }
  }

  private async runWizard(report: ReportDoc, opts: SubmitOptions): Promise<SubmitResult> {
    const page = this.getPage();
    const mode: SubmitMode = opts.mode ?? 'live';
    const cat = CATEGORIES[report.category];
    if (!cat) throw new Error(`Unknown category: ${report.category}`);

    // Check-before-create: a previous attempt may have SUBMITTED the draft and died before we recorded it
    // (timeout after the final click, reaper, retry). The draft's GUID is the record's GUID, so if My
    // Requests shows it with a real status, it's already filed — never run the wizard again for it.
    if (report.portalDraft?.caseId && mode === 'live') {
      const row = await this.findMyRequestByCaseId(report.portalDraft.caseId, 3).catch(() => null);
      if (row && row.status && !/^draft$/i.test(row.status)) {
        const proofPath = await this.saveProof(opts, report.id, row.caseId ?? 'already-filed');
        return { mode, caseId: row.caseId ?? undefined, proofPath, entityId: report.portalDraft.entityId ?? undefined, caseIdConfirmed: true, alreadyFiled: true, caseIdCandidate: report.portalDraft.caseId };
      }
    }

    // Draft-resume: if a previous attempt already created the draft, jump back into it.
    let resumedAt: 2 | 3 | null = null;
    if (report.portalDraft?.url) {
      resumedAt = await this.tryResumeDraft(report.portalDraft);
    }

    if (!resumedAt) {
      await page.goto(`${this.portal}/my-requests/New-Request/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForSelector('#casetypecode', { timeout: 20_000 });
      await this.fillStep1(report.category);
      await this.saveDraft(opts, 2, report);
    }
    if (!resumedAt || resumedAt === 2) {
      await this.fillStep2(report.address, report.lat, report.lng);
      await this.saveDraft(opts, 3, report);
    }
    return this.fillStep3(report, mode, opts);
  }

  private async saveDraft(opts: SubmitOptions, step: 2 | 3, report: ReportDoc): Promise<void> {
    const page = this.getPage();
    const entityId = await page
      .$eval('#EntityFormView_EntityID', (el: any) => el.value as string)
      .catch(() => null);
    const caseId = await this.readDraftCaseId(entityId || null);
    const draft: PortalDraft = { url: page.url(), entityId: entityId || null, step, savedAt: new Date().toISOString(), caseId };
    // The in-memory draft must describe THIS record: when a resume fails and a fresh draft is created, the stale
    // entityId otherwise rides into the result → portalEntityId → the watcher matches the abandoned Draft (2026-10-16).
    report.portalDraft = draft;
    if (opts.onDraft) await opts.onDraft(draft).catch(() => {});
  }

  /**
   * The portal assigns the PVD number when the draft is created. The running New-Request wizard does not
   * show it, but Edit-Request/?id=<GUID> does (input#title = "PVD2026-87687 Pothole Report"). Read it from a
   * side tab so the wizard page is untouched. Read-only; creates nothing.
   */
  private async readDraftCaseId(entityId: string | null): Promise<string | null> {
    const page = this.getPage();
    const fromInputs = () => Array.from(document.querySelectorAll('input')).map((i) => /PVD\d{4}-\d+/.exec((i as any).value || '')?.[0] ?? null).find(Boolean) ?? null;
    const inPage = await page.evaluate(fromInputs).catch(() => null);
    if (inPage) return inPage;
    if (!entityId || !this.context) return null;
    const side = await this.context.newPage();
    try {
      await side.goto(`${this.portal}/my-requests/Edit-Request/?id=${encodeURIComponent(entityId)}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await side.waitForSelector('input#title, input[name="title"]', { timeout: 15_000 }).catch(() => {});
      return (await side.evaluate(fromInputs).catch(() => null)) ?? null;
    } catch {
      return null;
    } finally {
      await side.close().catch(() => {});
    }
  }

  private async tryResumeDraft(draft: PortalDraft): Promise<2 | 3 | null> {
    const page = this.getPage();
    try {
      await page.goto(draft.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      if (await this.sessionLost()) return null;
      if (draft.step === 2 && (await page.$('#addressIn'))) return 2;
      if (draft.step === 3 && (await page.$('#description'))) return 3;
    } catch {
      /* fall through */
    }
    return null;
  }

  // ── Step 1 ─────────────────────────────────────────────────

  private async fillStep1(category: string): Promise<void> {
    const page = this.getPage();
    const cat = CATEGORIES[category];
    if (!cat) throw new Error(`Unknown category: ${category}`);

    await page.selectOption('#casetypecode', cat.requestType ?? '2'); // Problem
    await page.waitForTimeout(400);

    // Open the case-type lookup. The aria-label drifted once already ("Case Type" → "Choose an Issue
    // (Case Type)"), so match loosely.
    const launchBtn = page.locator('button[aria-label*="Case Type" i][aria-label*="lookup modal" i]').first();
    await launchBtn.click();
    await page.waitForSelector('.modal.in .query.form-control', { timeout: 15_000 });
    await page.waitForTimeout(400);

    // Narrow the (13-page) list with a wildcard search, then select by GUID — never by text.
    const searchInput = page.locator('.modal.in .query.form-control');
    await searchInput.clear();
    await searchInput.pressSequentially(cat.portalSearchTerm, { delay: 60 });
    await page.click('.modal.in button[aria-label="Search Results"]');
    await page.waitForTimeout(1_200);

    let row = page.locator(`.modal.in table tbody tr[data-id="${cat.portalCaseTypeGuid}"]`).first();
    if (!(await row.isVisible().catch(() => false))) {
      // Fallback: search by the exact name.
      await searchInput.clear();
      await searchInput.pressSequentially(cat.portalCaseTypeName, { delay: 40 });
      await page.click('.modal.in button[aria-label="Search Results"]');
      await page.waitForTimeout(1_200);
      row = page.locator(`.modal.in table tbody tr[data-id="${cat.portalCaseTypeGuid}"]`).first();
    }
    await row.waitFor({ timeout: 10_000 }).catch(() => {
      throw new Error(
        `Case type GUID ${cat.portalCaseTypeGuid} ("${cat.portalCaseTypeName}") not found in lookup — census may be stale`,
      );
    });
    await row.locator('span[role="checkbox"]').click();
    await page.waitForTimeout(300);
    await page
      .locator('.modal.in .primary.btn.btn-primary, .modal.in button[aria-label="Select"]')
      .first()
      .click();
    await page.waitForSelector('.modal.in', { state: 'detached', timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(400);

    await page.selectOption('#cop_methodofupdate', this.env.PORTAL_NOTIFY_METHOD || DEFAULT_NOTIFICATION_METHOD);

    await page.click('#NextButton');
    await page.waitForURL(/stepid/, { timeout: STEP_TIMEOUT });
  }

  // ── Step 2 ─────────────────────────────────────────────────

  private async fillStep2(address: string, lat: number | null, lng: number | null): Promise<void> {
    const page = this.getPage();
    await page.waitForSelector('#addressIn', { timeout: 20_000 });

    const arcgisAddr = lat && lng ? await this.arcgisReverseGeocode(lat, lng) : null;
    const fillFromPin = async () => {
      if (!arcgisAddr) return false;
      await page.fill('#addressIn', arcgisAddr.full);
      await page.evaluate((a) => {
        const set = (id: string, val: string) => {
          const el = document.getElementById(id);
          if (el) el.value = val;
        };
        set('cop_address', JSON.stringify(a.full));
        set('cop_street1', a.street);
        set('cop_city', a.city);
        set('cop_stateorprovidence', a.state);
        set('cop_zipofpostalcode', a.zip);
        set('cop_countryorregion', a.country);
        set('cop_latitude', a.lat);
        set('cop_longitude', a.lng);
      }, arcgisAddr);
      return true;
    };

    switch (chooseStep2Source(address, arcgisAddr?.street ?? null)) {
      case 'pin':
        await fillFromPin();
        break;
      case 'typed-then-pin':
        // The pin reverse-geocoded to a bare street (no house number) but the reporter typed one:
        // PVD2026-89374 went to the city as "India St" when Rob typed "201 India street". Let the
        // portal's own autocomplete resolve the typed address; if it offers nothing, fall back to the pin.
        try {
          await this.fillStep2Autocomplete(address);
        } catch (e) {
          console.warn(`[portal] autocomplete found nothing for "${address}"; using the pin address`, e);
          await fillFromPin();
        }
        break;
      default:
        await this.fillStep2Autocomplete(address);
    }

    const before = page.url();
    await page.click('#NextButton');
    await page.waitForFunction((u) => location.href !== u, before, { timeout: STEP_TIMEOUT });
    await page.waitForSelector('#description', { timeout: 20_000 });
  }

  private async fillStep2Autocomplete(address: string): Promise<void> {
    const page = this.getPage();
    await page.locator('#addressIn').pressSequentially(address, { delay: 50 });
    await page.waitForSelector('tr.suggestRow', { timeout: 10_000 });
    await page.click('tr.suggestRow td.suggestData');
    await page.waitForTimeout(1_000);
  }

  private async arcgisReverseGeocode(
    lat: number,
    lng: number,
  ): Promise<{
    full: string;
    street: string;
    city: string;
    state: string;
    zip: string;
    country: string;
    lat: string;
    lng: string;
  } | null> {
    try {
      const url = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode?location=${lng},${lat}&featureTypes=StreetAddress,StreetName,StreetInt&f=pjson`;
      const resp = await fetch(url);
      const data = (await resp.json()) as any;
      if (!data.address) return null;
      const a = data.address;
      return {
        full: a.LongLabel || a.Match_addr || `${a.Address}, ${a.City}, ${a.RegionAbbr}, ${a.Postal}, USA`,
        street: a.Address || a.ShortLabel || '',
        city: a.City || 'Providence',
        state: a.RegionAbbr || 'RI',
        zip: a.Postal || '',
        country: a.CountryCode || 'USA',
        lat: String(lat),
        lng: String(lng),
      };
    } catch {
      return null;
    }
  }

  // ── Step 3 ─────────────────────────────────────────────────

  /** Dump the Step-3 conditional controls — visible AND hidden, each flagged `visible` (excluding the
   * always-present description/address/case-type and the honeypot). The drift canary watches the whole
   * set; only the visible ones are filled at submit time. */
  private async dumpControls(): Promise<PortalControl[]> {
    return this.getPage().evaluate(collectStep3Controls);
  }

  /**
   * Drift canary (read-only): resume ONE designated EXISTING record via its Edit-Request form and
   * re-dump the Step-3 controls WITHOUT ever submitting — so it creates no new (permanent, undeletable)
   * draft. Editing an existing record reuses its GUID; walking Step 1→3 re-posts steps 1–2 of that same
   * record and stops at Step 3 (identified by #description, whose button is "Submit" — never clicked).
   * Returns null if the record can't be resumed to Step 3 (session lost / form changed).
   *
   * Verified live 2026-08 against PVD2026-87687: Edit-Request opens at Step 1 with fields set; each
   * Next is a FULL navigation (URL gains &stepid=…) so waitForNavigation resolves; two Next hops reach
   * Step 3 (43 controls, #NextButton value "Submit"); My Requests row count unchanged — no draft created.
   */
  async resumeAndDumpControls(entityId: string): Promise<PortalControl[] | null> {
    const page = this.getPage();
    await this.ensureLoggedIn();
    await page
      .goto(`${this.portal}/my-requests/Edit-Request/?id=${encodeURIComponent(entityId)}`, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT })
      .catch(() => {});
    if (await this.sessionLost()) return null;
    // Advance to Step 3 without submitting. Only click Next while on Step 1/2 (#casetypecode / #addressIn);
    // Step 3 has #description and its button is Submit — never click there.
    for (let i = 0; i < 3 && !(await page.$('#description')); i++) {
      const onStep12 = (await page.$('#casetypecode')) || (await page.$('#addressIn'));
      const next = onStep12 ? await page.$('#NextButton') : null;
      if (!next) break;
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT }).catch(() => {}),
        next.click().catch(() => {}),
      ]);
      await page.waitForTimeout(800); // settle after the full-nav postback (800ms verified sufficient live)
    }
    if (!(await page.$('#description'))) return null;
    return this.dumpControls();
  }

  async inspectStep3Page(entityId: string): Promise<Step3PageDump | null> {
    const controls = await this.resumeAndDumpControls(entityId);
    if (!controls) return null;
    const extra = await this.getPage().evaluate(async () => {
      const g = globalThis as any;
      const doc = g.document;
      const validators = (g.Page_Validators || []).map((v: any) => ({
        id: String(v.id ?? ''), control: String(v.controltovalidate ?? ''),
        fn: v.evaluationfunction ? String(v.evaluationfunction.name || v.evaluationfunction).slice(0, 80) : '',
        enabled: v.enabled !== false && v.enabled !== 'False', message: String(v.errormessage ?? ''),
      }));
      const inlineScripts = Array.from(doc.querySelectorAll('script:not([src])') as ArrayLike<any>).map((s: any) => String(s.textContent || '')).filter((t) => t.trim());
      const scripts: { src: string; text: string | null }[] = [];
      for (const s of Array.from(doc.querySelectorAll('script[src]') as ArrayLike<any>)) {
        const src = String(s.src);
        // Same-origin only (the city's own form logic); CDN libraries are listed but not fetched.
        const text = src.startsWith(g.location.origin) ? await fetch(src).then((r: any) => r.text()).then((t: string) => t.slice(0, 300_000)).catch(() => null) : null;
        scripts.push({ src, text });
      }
      const form = doc.querySelector('#EntityFormView') || doc.querySelector('form');
      return { validators, inlineScripts, scripts, formHtml: String(form?.outerHTML ?? '').slice(0, 600_000) };
    });
    return { controls, ...extra };
  }

  private async setControl(c: PortalControl, value: string): Promise<void> {
    const page = this.getPage();
    const sel = `#${c.domId ?? c.id}`;
    if (c.tag === 'select') {
      await page.selectOption(sel, { label: value }).catch(async () => {
        await page.selectOption(sel, value);
      });
    } else if (c.type === 'radio') {
      const radios = page.locator(`input[type="radio"][name="${c.name}"]`);
      const n = await radios.count();
      const want = value.trim().toLowerCase();
      for (let i = 0; i < n; i++) {
        const r = radios.nth(i);
        const lab = ((await r.getAttribute('aria-label')) || '').trim().toLowerCase();
        // exact option text, or "<group label> <option text>" as the portal composes aria-labels
        if (lab === want || lab.endsWith(' ' + want) || (c.label && lab === `${c.label.toLowerCase()} ${want}`)) {
          await r.check();
          await r.dispatchEvent('change').catch(() => {});
          return;
        }
      }
      throw new Error(`NEEDS_REVIEW: no radio option matches "${value}" for ${c.id} (options: ${(c.options ?? []).join(' | ')})`);
    } else if (c.type === 'checkbox') {
      if (/^(yes|true|1|on)$/i.test(value)) await page.check(sel);
      else await page.uncheck(sel);
    } else {
      await page.fill(sel, value);
    }
    // The portal marks fields dirty via onchange; make sure it fires.
    await page.dispatchEvent(sel, 'change').catch(() => {});
  }

  private async fillStep3(report: ReportDoc, mode: SubmitMode, opts: SubmitOptions): Promise<SubmitResult> {
    const page = this.getPage();
    const cat = CATEGORIES[report.category];
    if (!cat) throw new Error(`Unknown category: ${report.category}`);

    // Description
    const description = buildDescription(report, this.env.APP_NAME);
    await page.fill('#description', description);

    // Conditional fields: the reporter's answers / fixed defaults (cat.fields); anything else is left blank.
    // dumpControls() now returns hidden controls too (for the drift canary); only fill the ones the
    // portal is actually SHOWING for this case type — a hidden control is not applicable here.
    const controls = await this.dumpControls();
    const filled: Record<string, string> = {};
    const unmapped: PortalControl[] = [];
    for (const c of controls) {
      if (!c.visible) continue;
      const src = cat.fields?.[c.id];
      const v = src ? resolveField(src, report as unknown as Record<string, unknown>) : undefined;
      if (v !== undefined) {
        await this.setControl(c, v);
        filled[c.id] = v;
      } else {
        unmapped.push(c);
      }
    }

    const photo = report.photo ? await this.loadPhoto(report.photo) : null;

    // No AI fill (Rob, 2026-10-17: "I really don't like the AI automatically filling things in"): a city question
    // gets the reporter's answer (or a fixed default) from `cat.fields`, else it is left blank and named in the
    // description. The city marks none of its Step-3 questions required; if one ever is, park the report
    // (NEEDS_MAPPING) rather than submit a form the city would reject.
    let leftBlank: string[] | undefined;
    if (unmapped.length && mode === 'live') {
      // A question we ask in the app is gone AND the form shows one we've never seen: most likely the city renamed
      // it. Park rather than drop the reporter's answer (the city-questions audit names the drift).
      const seedIds = new Set((SEED.categories[report.category] ?? []).map((q) => q.id));
      const lost = Object.keys(cat.fields ?? {}).filter((id) => !controls.some((c) => c.visible && c.id === id));
      const unknown = unmapped.filter((c) => !seedIds.has(c.id));
      if (lost.length && unknown.length) throw new Error(`NEEDS_MAPPING: ${lost.join(', ')} no longer on the form; new: ${unknown.map((c) => c.id).join(', ')}`);
      const required = unmapped.filter((c) => c.required);
      if (required.length) throw new Error(`NEEDS_MAPPING: required city question(s) with no answer: ${required.map((c) => c.id).join(', ')}`);
      leftBlank = unmapped.map((c) => c.label || c.id);
      await page.fill('#description', `${description}\n\nNot specified by the reporter: ${leftBlank.join(', ')}.`);
    }

    // Capture the PVD number from the wizard BEFORE submitting (also in inspect mode, so the capture path is exercised without a submit) (input#title carries it once the draft exists).
    if (!report.portalDraft?.caseId) {
      const eid = report.portalDraft?.entityId ?? (await page.$eval('#EntityFormView_EntityID', (el: any) => el.value as string).catch(() => null)) ?? null;
      const fromPage = await this.readDraftCaseId(eid);
      if (fromPage) {
        report.portalDraft = { ...(report.portalDraft ?? { url: page.url(), entityId: null, step: 3, savedAt: new Date().toISOString() }), caseId: fromPage };
        if (opts.onDraft) await opts.onDraft(report.portalDraft).catch(() => {});
      }
    }

    const attached = !!photo && await this.uploadPhoto(photo);
    const photoMissing = !!report.photo && !attached;

    if (mode === 'inspect') {
      const proofPath = await this.saveProof(opts, report.id, 'inspect');
      return { mode, controls, proofPath };
    }

    // Submit, distinguishing validation failure (button stays "Submit") from a slow postback ("Processing...").
    const before = page.url();
    // Swallow the navigation waiter's own rejection: on the throw paths below the page gets closed and this
    // promise would otherwise surface as an unhandled "Target closed" rejection.
    const navPromise = page.waitForFunction((u) => location.href !== u, before, { timeout: 60_000 }).then(() => true, () => false);
    // A slow postback makes the click itself time out: Playwright dispatched it ("click action done") and then
    // waited past 10 s for the navigation it started. The city already has the case — on 2026-10-16 PVD2026-90089
    // and -90090 were filed this way, logged as failures and queued to retry (= file twice). Only a click that
    // never dispatched may fail here.
    let clickTimedOut = false;
    try {
      await page.click('#NextButton', { timeout: 10_000 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const btnValue = await page.$eval('#NextButton', (el: any) => el.value).catch(() => '');
      if (!/click action done|scheduled navigations/i.test(msg) && btnValue !== 'Processing...') throw e;
      clickTimedOut = true;
    }
    const outcome = clickTimedOut
      ? ((await navPromise) ? ('navigated' as const) : ('nav_timeout' as const))
      : await Promise.race([
          navPromise.then((ok) => (ok ? 'navigated' : 'nav_timeout') as 'navigated' | 'nav_timeout'),
          page.waitForTimeout(5_000).then(async () => {
            // No button to read means the page is changing under us (2026-12-29, 9:00: that was called a refusal). Look twice.
            const readButton = () => page.$eval('#NextButton', (el: any) => el.value as string).catch(() => null);
            const btnValue = (await readButton()) ?? (await page.waitForTimeout(3_000).then(readButton));
            if (btnValue == null || btnValue === 'Processing...') return (await navPromise) ? ('navigated' as const) : ('nav_timeout' as const);
            const errorText = await page
              .$eval('.validation-summary-errors', (el: any) => el.textContent?.trim())
              .catch(() => '');
            // The city says why when it refuses. Silence may just be a slow page, so give it 15 s more before giving up.
            if (!errorText && await Promise.race([navPromise, page.waitForTimeout(15_000).then(() => false, () => false)])) return 'navigated' as const;
            return { validation: errorText || '' } as const;
          }),
        ]);
    if (typeof outcome === 'object') {
      throw new Error(`Portal form validation failed${outcome.validation ? ': ' + outcome.validation : ' (button still shows "Submit")'}`);
    }

    const entityId = report.portalDraft?.entityId ?? null;
    const candidate = report.portalDraft?.caseId ?? null;
    if (outcome === 'nav_timeout') {
      // The click went through but the postback never answered in 60 s. Record it as filed with the case number
      // unconfirmed (engine: submitted + caseIdPending); the watcher confirms it by the draft's PVD number, and
      // requeues it if the portal still shows a Draft. Throwing here would retry and could file it twice.
      const proofPath = await this.saveProof(opts, report.id, 'submit-unconfirmed');
      return { mode, proofPath, controls, leftBlank, photoMissing, entityId: entityId ?? undefined, caseIdConfirmed: false, caseIdCandidate: candidate ?? undefined };
    }
    const caseId = await this.extractCaseId(candidate);
    const proofPath = await this.saveProof(opts, report.id, caseId ?? 'submitted');
    return { mode, caseId, proofPath, controls, leftBlank, photoMissing, entityId: entityId ?? undefined, caseIdConfirmed: !!caseId, caseIdCandidate: candidate ?? undefined };
  }

  // ── Proof ──────────────────────────────────────────────────

  private async saveProof(opts: SubmitOptions, reportId: string, tag: string): Promise<string | undefined> {
    if (!opts.saveProof) return undefined;
    try {
      // JPEG of the viewport (not full page): Firestore docs cap at 1 MiB and the receipt is what matters.
      const jpg = await this.getPage().screenshot({ type: 'jpeg', quality: 60 });
      const name = `${tag}-${Date.now()}`.replace(/[^A-Za-z0-9_-]/g, '_');
      const res = await opts.saveProof(name, jpg);
      return typeof res === 'string' ? res : undefined;
    } catch (e) {
      console.error(`[portal] proof save failed for ${reportId} (${tag}):`, e instanceof Error ? e.message : e);
      return undefined;
    }
  }

  // ── Photo upload ───────────────────────────────────────────

  /** The report photo as base64 (data: URL or our /api/photos URL); null when unreadable — never throws. */
  private async loadPhoto(photoSource: string): Promise<{ base64: string; mimeType: string; name: string } | null> {
    try {
      // Our own photos come straight from the store. Never over the web: Cloudflare answers a Worker that fetches its own
      // workers.dev address with a 404, so three reports of 2026-12-29 reached the city without their photo and it sent
      // all three back.
      const own = photoId(photoSource);
      if (own && this.deps.photo) {
        const p = await this.deps.photo(own).catch(() => this.deps.photo!(own)); // one retry
        if (!p) return null;
        return { base64: (nodeBufferFrom(p.bytes) as { toString(enc: string): string }).toString('base64'), mimeType: p.contentType || 'image/jpeg', name: 'report-photo.jpg' };
      }
      if (photoSource.startsWith('data:')) {
        const matches = photoSource.match(/^data:image\/(\w+);base64,(.+)$/);
        if (!matches) return null; // invalid data URL — skip photo
        return { base64: matches[2], mimeType: `image/${matches[1]}`, name: `report-photo.${matches[1] === 'jpeg' ? 'jpg' : matches[1]}` };
      }
      const resp = await fetch(photoSource);
      if (!resp.ok) return null; // fetch failed — skip photo
      const buf = nodeBufferFrom(new Uint8Array(await resp.arrayBuffer())) as { toString(enc: string): string };
      return { base64: buf.toString('base64'), mimeType: resp.headers.get('content-type') || 'image/jpeg', name: 'report-photo.jpg' };
    } catch {
      return null;
    }
  }

  private async uploadPhoto(photo: { base64: string; mimeType: string; name: string }): Promise<boolean> {
    const page = this.getPage();
    try {
      const buffer = nodeBufferFrom(photo.base64, 'base64');
      await page.setInputFiles('#AttachFile', { name: photo.name, mimeType: photo.mimeType, buffer } as unknown as SetInputFilesArg);
      // The portal stages the chosen file via a page hook before the postback picks it up.
      await page.evaluate(() => {
        if (typeof window.chooseAttachment === 'function') window.chooseAttachment();
      });
      await page.waitForTimeout(500);
      return true;
    } catch {
      return false; // non-fatal: the description links the photo, and the engine logs that it is missing
    }
  }

  // ── Case ID extraction ─────────────────────────────────────

  /**
   * Case number after submit. Order of trust: (1) the page the wizard landed on (confirmation / record view
   * often prints "PVD2026-12345"); (2) the My Requests row whose data-id equals OUR draft's entity GUID —
   * never "the first row" (another submission, or a grid re-sort, makes that wrong); (3) nothing → the
   * engine records the submission as unconfirmed and the watcher resolves it later by GUID.
   */
  private async extractCaseId(candidate: string | null): Promise<string | undefined> {
    const page = this.getPage();
    try {
      if (candidate) {
        // We know the number; confirm the record left Draft. Exact row match — never "the first row".
        const row = await this.findMyRequestByCaseId(candidate, 3);
        if (row && row.status && !/^draft$/i.test(row.status)) return candidate;
        return undefined; // still Draft (or not visible yet) → engine records unconfirmed; watcher reconciles
      }
      const landing = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
      const onPage = landing.match(/PVD\d{4}-\d+/g) ?? [];
      if (onPage.length === 1) return onPage[0]; // legacy path: a single unambiguous id on the landing page
    } catch {
      /* non-fatal */
    }
    return undefined;
  }

  // ── Read-only: My Requests grid (watcher / canary) ─────────

  async readMyRequests(opts: { maxPages?: number } = {}): Promise<MyRequestRow[]> {
    return (await this.readMyRequestsPaged(opts)).rows;
  }

  /**
   * Like readMyRequests, but also reports whether the pager was exhausted. `complete` is false when the
   * scan stopped because it hit the page cap (MAX_PAGES) while more pages remained.
   * Live 2026-10-30: 12 rows with 17 cases tracked, and `complete: true`. gotoNextGridPage only knows the
   * legacy entity-list `.pagination` pager; the Fluent grid's paging (if any) is not matched, so "no pager
   * found" reads as "last page". Not fixed blind (no live DOM to write a selector against). So `complete`
   * is advisory: reconcile treats every scan as a window, and the watcher reads cases past it through the
   * grid's search box (readCaseDetail → applyOffGridStatuses).
   */
  async readMyRequestsPaged(opts: { maxPages?: number } = {}): Promise<{ rows: MyRequestRow[]; complete: boolean }> {
    const page = this.getPage();
    await page.goto(`${this.portal}/my-requests/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForSelector('[role="grid"] [role="row"], table tbody tr', { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(3_000); // lazy grid render

    const byId = new Map<string, MyRequestRow>();
    const MAX_PAGES = opts.maxPages ?? 20;
    let complete = false; // set true when the pager runs out; stays false if we stop at the cap with pages left
    for (let p = 0; p < MAX_PAGES; p++) {
      const { headers, rows, ids } = await this.dumpGrid();
      rows.forEach((row, i) => {
        const parsed = parseRow(headers, row);
        const entityId = ids[i];
        // Drafts have no PVD number yet: key them by GUID so check-before-create can still see them.
        const key = parsed?.caseId ?? (entityId ? `draft:${entityId}` : null);
        if (!key || byId.has(key)) return;
        byId.set(key, {
          caseId: parsed?.caseId ?? null,
          entityId,
          status: parsed?.status ?? (/\bdraft\b/i.test(row.join(' ')) ? 'Draft' : ''),
          street: parsed?.street ?? '',
          createdOn: parsed?.createdOn ?? '',
        });
      });
      if (!(await this.gotoNextGridPage())) { complete = true; break; }
      await page.waitForTimeout(1_500);
    }
    return { rows: [...byId.values()], complete };
  }

  /** Find one record in My Requests by its PVD number (first N pages). Null if absent. */
  async findMyRequestByCaseId(caseId: string, maxPages = 3): Promise<MyRequestRow | null> {
    const rows = await this.readMyRequests({ maxPages });
    return rows.find((r) => r.caseId === caseId) ?? null;
  }

  /** Find one record in My Requests by its entity GUID (first N pages). Null if absent. (The current grid does not expose GUIDs; kept for when it does.) */
  async findMyRequestByEntityId(entityId: string, maxPages = 3): Promise<MyRequestRow | null> {
    const want = entityId.toLowerCase();
    const rows = await this.readMyRequests({ maxPages });
    return rows.find((r) => r.entityId === want) ?? null;
  }

  /**
   * Case detail (read-only). The My Requests grid opens a record in a modal whose body is an iframe
   * (/_portal/modal-form-template-path/…): the case form (mostly read-only) + a `.notes` timeline that
   * holds the constituent's comments AND the city's outbound dispatch emails ("PVD 311 → RI Energy").
   * Finds the row via the grid's own search box (one request, any age — no paging), reads the row's Status
   * Reason, clicks the title button, dumps the iframe, closes the modal, clears the search. Touches nothing
   * else: the modal's Submit / Add comment / Upload are never clicked.
   * Null means the search ran and found no such case — reconcile trusts it once repeated (portalSearchMisses) — so a grid
   * that never rendered or a modal that never loaded throws instead (watcher.detail_failed).
   */
  async readCaseDetail(caseId: string): Promise<CaseDetailRaw | null> {
    const page = this.getPage();
    // Always a fresh grid: a detail modal (or its backdrop) the previous read could not close stays over the
    // grid, and the next row click times out at 30 s with the row "visible, enabled and stable" (2026-10-16:
    // each watcher run read its first case, then failed every later one — PVD2026-90089/90092).
    await page.goto(`${this.portal}/my-requests/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // The grid is a Fluent DetailsList: the header row is in the DOM at once, the data rows and the usable
    // search box render ~2-3 s later. Being on /my-requests/ already (ensureLoggedIn lands there without
    // waiting) therefore proves nothing — wait for the row we want OR the search box, whichever first.
    // (Before this, the daily refresh logged "not found in My Requests" for a case the watcher could see.)
    // `:visible` matters: a legacy hidden Bootstrap search (#q) precedes the Fluent one in the DOM.
    const search = page.locator('input[placeholder="Search"]:visible, input[type="text"][role="menuitem"]:visible, input.entitylist-search:visible').first();
    const rowBtn = () => page.locator('[role="grid"] [role="row"] button, [role="grid"] [role="gridcell"] a, table tbody tr a', { hasText: caseId }).first();
    const rowOrSearch = page.locator('[role="grid"] [role="row"] button, [role="grid"] [role="gridcell"] a, table tbody tr a, input[placeholder="Search"]:visible, input[type="text"][role="menuitem"]:visible').first();
    await rowOrSearch.waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1_000); // the rest of page 1 settles
    const hasSearch = await search.isVisible().catch(() => false);
    let filtered = false;
    if (!(await rowBtn().isVisible().catch(() => false)) && hasSearch) {
      await search.fill(caseId);
      await search.press('Enter');
      // Wait for the row itself, not a fixed 3 s: a null below is reconcile's evidence the case is gone, and the grid
      // takes ~2-3 s to render, so a slow search must run out the wait before it counts as "no such case".
      await rowBtn().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
      filtered = true;
    }
    const clearSearch = async () => {
      if (!filtered) return;
      await search.fill('').catch(() => {});
      await search.press('Enter').catch(() => {});
      await page.waitForTimeout(1_500);
    };
    const btn = rowBtn();
    if (!(await btn.isVisible().catch(() => false))) {
      await clearSearch();
      if (!filtered) throw new Error(`${caseId}: My Requests showed neither the row nor its search box`);
      return null;
    }
    // The row's own Status Reason, through the same grid parser as readMyRequestsPaged: for a case past the grid's
    // 12-row window this search result is the only place its CASE status shows (2026-10-30, PVD2026-90092).
    const rowStatus = await this.dumpGrid()
      .then(({ headers, rows }) => rows.map((r) => parseRow(headers, r)).find((p) => p?.caseId === caseId)?.status || null)
      .catch(() => null);
    await btn.click();
    const closeModal = async () => {
      await page.locator('.modal.in button.close, .modal.in .close, .modal button[aria-label="Close"]').first().click({ timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(500);
    };
    try {
      const inFrame = page.frameLocator('iframe[src*="modal-form"]');
      await inFrame.locator('.notes .note, .notes-empty, .notes-access-denied, .notes-error, #title').first().waitFor({ state: 'visible', timeout: 25_000 }).catch(() => {});
      await page.waitForTimeout(1_500); // notes load async after the form
      const frame = page.frames().find((f) => /modal-form/.test(f.url()));
      if (!frame) throw new Error(`${caseId}: the case-detail modal did not load`);
      const dump = await frame.evaluate(() => {
        const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
        const fields: Record<string, { label: string; value: string; readonly: boolean }> = {};
        const radios: Record<string, { label: string; value: string; readonly: boolean }> = {};
        for (const e of Array.from(document.querySelectorAll('input, select, textarea')) as any[]) {
          const id: string = e.id || '';
          const type: string = (e.type || '').toLowerCase();
          if (!id || /^(hidden|submit|button|file|image|reset)$/.test(type) || /^frm_pref_/.test(id)) continue; // honeypot never read
          const labEl = document.querySelector(`label[for="${id}"]`) || e.closest('.form-group, .control, td, .field')?.querySelector('label');
          const label = norm(labEl?.textContent).replace(/^\*\s*/, '');
          const readonly = !!(e.readOnly || e.disabled);
          if (type === 'radio') {
            const key = e.name || id.replace(/_\d+$/, '');
            if (!radios[key]) radios[key] = { label: norm(document.querySelector(`label[for="${key}"]`)?.textContent) || label, value: '', readonly };
            if (e.checked) radios[key].value = norm(document.querySelector(`label[for="${id}"]`)?.textContent) || String(e.value);
            continue;
          }
          let value = '';
          if (e.tagName === 'SELECT') value = norm(e.options?.[e.selectedIndex]?.textContent) || String(e.value ?? '');
          else if (type === 'checkbox') value = e.checked ? 'Yes' : 'No';
          else value = String(e.value ?? '');
          fields[id] = { label, value: value.slice(0, 2_000), readonly };
        }
        Object.assign(fields, radios);
        const notes = (Array.from(document.querySelectorAll('.notes .note')) as any[]).slice(0, 40).map((n) => {
          const fromEl = n.querySelector('.from');
          let from = '';
          let to: string | null = null;
          if (fromEl) {
            const clone = fromEl.cloneNode(true) as any;
            for (const g of Array.from(clone.querySelectorAll('.glyphicon, .fa, svg')) as any[]) g.replaceWith(document.createTextNode(' → '));
            const parts = norm(clone.textContent).split('→').map((s: string) => norm(s)).filter(Boolean);
            from = parts[0] || '';
            to = parts.length > 1 ? parts.slice(1).join(' → ') : null;
          }
          const posted = n.querySelector('.postedon, .timeago');
          const postedOn = norm(posted?.getAttribute?.('title') || posted?.querySelector?.('[title]')?.getAttribute('title') || posted?.textContent);
          const modifiedOn = norm(n.querySelector('.modifiedon')?.textContent).replace(/^modified on\s*/i, '') || null;
          const createdBy = norm(n.querySelector('.createdby')?.textContent).replace(/^created by\s*/i, '') || null;
          const text = norm(n.querySelector('.description')?.textContent).slice(0, 6_000);
          const attachments = (Array.from(n.querySelectorAll('.attachment a, .attachment-outer-border a')) as any[])
            .map((a) => norm(a.textContent)).filter((t) => t && !/^load more$/i.test(t)).slice(0, 10);
          return { postedOn, modifiedOn, from, to, createdBy, text, attachments };
        });
        return { fields, notes };
      });
      return { ...dump, rowStatus };
    } finally {
      await closeModal();
      await clearSearch();
    }
  }

  /** Read the grid's header labels and every data row's cell text in-page. */
  private async dumpGrid(): Promise<{ headers: string[]; rows: string[][]; ids: (string | null)[] }> {
    return this.getPage().evaluate(() => {
      const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
      const grid = document.querySelector('[role="grid"]') || document.querySelector('table');
      if (!grid) return { headers: [] as string[], rows: [] as string[][], ids: [] as (string | null)[] };
      const headers = Array.from(grid.querySelectorAll('[role="columnheader"], thead th')).map((h: any) =>
        norm(h.textContent),
      );
      const rows: string[][] = [];
      const ids: (string | null)[] = [];
      for (const r of Array.from(grid.querySelectorAll('[role="row"], tbody tr')) as any[]) {
        const cellEls = r.querySelectorAll('[role="gridcell"], td');
        if (!cellEls.length) continue; // header / empty row
        rows.push(Array.from(cellEls).map((c: any) => norm(c.textContent)));
        // Power Pages entity lists stamp the record GUID on the row — the only positional-independent key we have.
        const id = (r.getAttribute('data-id') || r.dataset?.id || r.querySelector('[data-id]')?.getAttribute('data-id') || '').toLowerCase();
        ids.push(id || null);
      }
      return { headers, rows, ids };
    });
  }

  /** Advance to the next page of the entity list via its own pager link. Never touches #NextButton. */
  private async gotoNextGridPage(): Promise<boolean> {
    const page = this.getPage();
    // Power Pages entity-list pagers render a rel="next" / aria-label="Next" anchor inside .pagination.
    const next = page
      .locator(
        '.entitylist .pagination a[rel="next"], [role="grid"] a[aria-label="Next"], .pagination li:not(.disabled) a[aria-label*="Next" i]',
      )
      .first();
    if (!(await next.isVisible().catch(() => false))) return false;
    if (await next.evaluate((el: any) => el.closest('li')?.classList.contains('disabled') ?? false).catch(() => false))
      return false;
    await next.click().catch(() => {});
    await page.waitForSelector('[role="grid"] [role="row"], table tbody tr', { timeout: 15_000 }).catch(() => {});
    return true;
  }

  // ── Profile (contact email = where the city sends case notifications) ────────

  async readProfile() {
    const page = this.getPage();
    await this.ensureLoggedIn();
    await page.goto(`${this.portal}/profile/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForTimeout(2_000);
    const controls = await page.evaluate(() => Array.from(document.querySelectorAll('input, select, textarea')).map((el) => {
      const e = el as any;
      const lab = e.id ? document.querySelector(`label[for="${e.id}"]`)?.textContent : null;
      return { id: e.id, name: e.name, type: e.type, value: e.type === 'password' ? '***' : String(e.value ?? '').slice(0, 200), label: (lab ?? '').trim().slice(0, 100), visible: !!(e.offsetWidth || e.offsetHeight) };
    }).filter((c) => c.id || c.name));
    const buttons = await page.evaluate(() => Array.from(document.querySelectorAll('button, input[type=submit]')).map((b) => ({ id: (b as any).id, text: ((b as any).textContent || (b as any).value || '').trim().slice(0, 60) })));
    return { url: page.url(), controls, buttons };
  }

  async setProfile(fields: { email: string; firstname?: string; lastname?: string }) {
    const email = fields.email;
    const page = this.getPage();
    const notes: string[] = [];
    await this.ensureLoggedIn();
    await page.goto(`${this.portal}/profile/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForTimeout(2_000);
    const sel = '#emailaddress1';
    const before = await page.inputValue(sel).catch(() => null);
    if (before === null) return { ok: false, before, after: null, notes: ['#emailaddress1 not found on /profile/ — use readProfile() to see the form'] };
    if (fields.firstname) await page.fill('#firstname', fields.firstname);
    if (fields.lastname) await page.fill('#lastname', fields.lastname);
    if (before.trim().toLowerCase() === email.toLowerCase() && !fields.firstname && !fields.lastname) return { ok: true, before, after: before, notes: ['already set'] };
    await page.fill(sel, email);
    // Power Pages profile: the real submit is an input[type=button] labelled Update (NextButton is the form's own, not what a user clicks).
    const btn = page.locator('#ContentContainer_MainContent_MainContent_ContentBottom_SubmitButton, input[value="Update"]').first();
    if (!(await btn.count())) return { ok: false, before, after: null, notes: ['no submit button found'] };
    await btn.click();
    await page.waitForTimeout(4_000);
    const msg = await page.locator('.alert, .validation-summary-errors, .notification, [role=alert]').allTextContents().catch(() => [] as string[]);
    for (const m of msg) if (m.trim()) notes.push(m.trim().replace(/\s+/g, ' ').slice(0, 300));
    await page.goto(`${this.portal}/profile/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForTimeout(2_000);
    const after = await page.inputValue(sel).catch(() => null);
    return { ok: (after ?? '').trim().toLowerCase() === email.toLowerCase(), before, after, notes };
  }

  async confirmProfileEmail() {
    const page = this.getPage();
    const notes: string[] = [];
    await this.ensureLoggedIn();
    await page.goto(`${this.portal}/profile/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForTimeout(2_000);
    const link = page.locator('a:has-text("Confirm Email"), button:has-text("Confirm Email"), input[value="Confirm Email"]').first();
    if (!(await link.count())) return { ok: false, notes: ['no Confirm Email control on /profile/ (already confirmed?)'] };
    await link.click();
    await page.waitForTimeout(4_000);
    const msg = await page.locator('.alert, .notification, [role=alert], .message').allTextContents().catch(() => [] as string[]);
    for (const m of msg) if (m.trim()) notes.push(m.trim().replace(/\s+/g, ' ').slice(0, 300));
    notes.push(`url: ${page.url()}`);
    return { ok: true, notes };
  }

  // ── Canary ─────────────────────────────────────────────────

  /**
   * Read the full case-type list from the Step-1 lookup modal (every page), read-only: no selection, no Next,
   * so no draft is created. Rows carry data-id (GUID) + data-name.
   *
   * Pager (live, 13 pages × 10): `.modal.in ul.pagination` with numbered `a[data-page="N"]` links, `li.active`
   * on the current page, and prev/next anchors. Clicking a page link flips `li.active` at once and EMPTIES the
   * table until the page's rows arrive (~0.3 s locally, longer on Browser Rendering) — a fixed sleep raced that
   * on 2026-10-04 and read 50 of 128 types ("78 removed"). The next/prev anchors also lose their aria-label +
   * class after the first flip, so we key on the numbered link for active+1 and wait for the rows to land.
   * A page that never renders is a stalled read → throw; the census never rolls forward on a partial list.
   */
  async listCaseTypes(): Promise<{ id: string; name: string }[]> {
    const page = this.getPage();
    await this.ensureLoggedIn();
    await page.goto(`${this.portal}/my-requests/New-Request/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForTimeout(3_000);
    await page.locator(STEP1_SELECTORS['caseTypeLaunch']).first().click();
    await page.waitForSelector('.modal.in table tbody tr[data-id]', { timeout: 20_000 });
    const out = new Map<string, string>();
    const readPage = async () => page.$$eval('.modal.in table tbody tr[data-id]', (rows) => rows.map((r) => ({
      id: (r.getAttribute('data-id') ?? '').replace(/[{}]/g, '').toLowerCase(),
      name: r.getAttribute('data-name') ?? (r.querySelector('td')?.textContent ?? '').trim(),
    })));
    const activePage = () => page.$eval('.modal.in ul.pagination li.active a[data-page]', (a) => Number(a.getAttribute('data-page'))).catch(() => null);
    for (let i = 0; i < 30; i++) {
      const rows = await readPage();
      for (const r of rows) if (r.id) out.set(r.id, r.name);
      const active = await activePage();
      if (active == null) break; // no pager (single page)
      const want = active + 1;
      const next = page.locator(`.modal.in ul.pagination li:not(.disabled) a[data-page="${want}"]`).first();
      if (!(await next.count())) break; // last page
      const before = rows[0]?.id ?? '';
      await next.click();
      await page
        .waitForFunction(
          ({ want, before }) => {
            const a = document.querySelector('.modal.in ul.pagination li.active a[data-page]');
            const r = document.querySelector('.modal.in table tbody tr[data-id]');
            return Number(a?.getAttribute('data-page')) === want && !!r && (r.getAttribute('data-id') ?? '').replace(/[{}]/g, '').toLowerCase() !== before;
          },
          { want, before },
          { timeout: 20_000 },
        )
        .catch(() => { throw new Error(`case-type lookup pager stalled going to page ${want} (${out.size} types read so far)`); });
    }
    await page.locator('.modal.in .cancel.btn, .modal.in button[aria-label="Cancel"]').first().click().catch(() => {});
    return [...out].map(([id, name]) => ({ id, name }));
  }

  async canary(): Promise<{ ok: boolean; missing: string[]; notes: string[] }> {
    const page = this.getPage();
    const missing: string[] = [];
    const notes: string[] = [];
    await this.ensureLoggedIn();

    await page.goto(`${this.portal}/my-requests/New-Request/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForTimeout(4_000);
    for (const [nm, sel] of Object.entries(STEP1_SELECTORS)) {
      // Honeypot is intentionally not visible — presence is the check.
      const ok =
        nm === 'honeypot'
          ? (await page.locator(sel).count().catch(() => 0)) > 0
          : await page.locator(sel).first().isVisible().catch(() => false);
      if (!ok) missing.push(`step1.${nm} (${sel})`);
    }
    // Lookup modal opens and lists case types (no selection, no Next).
    try {
      await page.locator(STEP1_SELECTORS['caseTypeLaunch']).first().click();
      await page.waitForSelector('.modal.in table tbody tr[data-id]', { timeout: 20_000 });
      const n = await page.locator('.modal.in table tbody tr[data-id]').count();
      notes.push(`lookup modal: ${n} rows on page 1`);
      await page.locator('.modal.in .cancel.btn, .modal.in button[aria-label="Cancel"]').first().click().catch(() => {});
    } catch {
      missing.push('step1.lookupModalRows (.modal.in table tbody tr[data-id])');
    }

    await page.goto(`${this.portal}/my-requests/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const grid = await page.waitForSelector('[role="grid"] [role="row"]', { timeout: 30_000 }).catch(() => null);
    if (!grid) missing.push('myRequests.grid ([role="grid"] [role="row"])');

    return { ok: missing.length === 0, missing, notes };
  }
}

/**
 * In-page Step-3 control collector. Runs inside the browser via page.evaluate (Playwright
 * serializes it), so it is a top-level, self-contained function referencing only browser globals —
 * no closure over module scope. Exported so the golden generator (worker/test/golden) dumps controls
 * with the EXACT logic production uses, keeping goldens faithful to the live `dumpControls`.
 */
export function collectStep3Controls(): PortalControl[] {
  const SKIP = new Set(['cop_casetype_name', 'cop_address', 'description', 'PreviousButton', 'NextButton', 'AttachFile']);
  const out: any[] = [];
  // Ids that embed a per-session GUID (e.g. lookup-modal "filter-<uuid>" selects) would show as "renamed" on
  // every canary run. Normalize the GUID part so the dump is stable across sessions.
  const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const stableId = (id: string) => id.replace(GUID, '{guid}');
  document.querySelectorAll('select, input, textarea').forEach((el: any) => {
    if (!el.id || SKIP.has(el.id)) return;
    if (el.type === 'hidden' || el.type === 'button' || el.type === 'submit' || el.type === 'file') return;
    const label =
      el.getAttribute('aria-label') ||
      document.querySelector(`label[for="${el.id}"]`)?.textContent?.trim().replace(/\s+/g, ' ') ||
      el.id;
    if (/leave this field blank/i.test(label) || /^frm_pref_/.test(el.id)) return; // honeypot — never touch
    // Step 3 renders the WHOLE conditional control set and toggles per case type via display:none;
    // offsetParent is null when the element (or an ancestor) is display:none. We keep hidden controls too,
    // flagged visible:false, so the drift canary watches the shared set — not just this case type's fields.
    // (Only visible controls are filled at submit time — see fillStep3.)
    const visible = !!el.offsetParent;
    if (el.type === 'radio') {
      // Collapse a radio group into one control keyed by its group name (e.g. cop_cartrequesttype).
      const key = el.name.split('$').pop() || el.name;
      let g = out.find((x) => x.type === 'radio' && x.name === el.name);
      if (!g) {
        g = { id: key, label: label.replace(/\s+.*$/, '') || key, tag: 'input', type: 'radio', name: el.name, required: !!el.required, visible, options: [] };
        out.push(g);
      } else if (visible) {
        g.visible = true; // a radio group is shown if any of its members is shown
      }
      g.options.push(label.startsWith(g.label) ? label.slice(g.label.length).trim() || label : label);
      return;
    }
    const c: any = {
      id: stableId(el.id),
      domId: el.id,
      label,
      tag: el.tagName.toLowerCase(),
      type: el.type || null,
      required: !!el.required || el.getAttribute('aria-required') === 'true',
      visible,
    };
    if (el.tagName === 'SELECT')
      c.options = Array.from(el.options)
        .map((o: any) => o.textContent.trim())
        .filter((t: string) => t && t !== 'Select');
    out.push(c);
  });
  return out as PortalControl[];
}

// ── Pure grid parsers (ported from automation/src/watcher.ts) ──────────────────────────────────

const CASE_ID_RE = /PVD\d{4}-\d+/;

export interface MyRequestRow { caseId: string | null; entityId: string | null; status: string; street: string; createdOn: string }

/** Known Status Reason values the My Requests grid renders, used as a fallback column heuristic. */
const KNOWN_STATUSES = [
  'Draft', 'Submitted', 'Assigned', 'In Progress', 'Active', 'Resolved', 'Cancelled', 'Closed', 'New', 'Completed',
];

interface ParsedRow {
  caseId: string;
  caseType: string;
  street: string;
  status: string;
  createdOn: string;
}

function headerIndex(headers: string[], ...needles: string[]): number {
  return headers.findIndex((h) => needles.some((n) => h.toLowerCase().includes(n)));
}

/** Turn one grid row (its cell texts) into a ParsedRow, using header names when present, heuristics otherwise. */
export function parseRow(headers: string[], cells: string[]): ParsedRow | null {
  const rowText = cells.join(' ');
  const idMatch = rowText.match(CASE_ID_RE);
  if (!idMatch) return null;
  const caseId = idMatch[0];

  const iTitle = headerIndex(headers, 'title', 'name', 'request', 'case');
  const iStreet = headerIndex(headers, 'street', 'address', 'location');
  const iStatus = headerIndex(headers, 'status');
  const iCreated = headerIndex(headers, 'created', 'submitted on', 'date');

  // Title cell: "PVD2026-12345 <Case Type>" → strip the id to get the case type.
  const titleCell = iTitle >= 0 && cells[iTitle] ? cells[iTitle] : cells.find((c) => CASE_ID_RE.test(c)) ?? '';
  const caseType = titleCell.replace(CASE_ID_RE, '').replace(/^[\s|·—-]+/, '').trim();

  // Status: prefer the mapped column; else the first cell that is a known status word.
  let status = iStatus >= 0 && cells[iStatus] ? cells[iStatus].trim() : '';
  if (!status || !isStatusLike(status)) {
    const found = cells.find((c) => isStatusLike(c.trim()));
    if (found) status = found.trim();
  }

  const street =
    iStreet >= 0 && cells[iStreet]
      ? cells[iStreet].trim()
      : (
          cells.find(
            (c, i) =>
              i !== iTitle &&
              c &&
              !CASE_ID_RE.test(c) &&
              !isStatusLike(c) &&
              !looksLikeDate(c) &&
              !/action menu/i.test(c),
          ) ?? ''
        ).trim();

  const createdOn =
    iCreated >= 0 && cells[iCreated] ? cells[iCreated].trim() : (cells.find((c) => looksLikeDate(c)) ?? '').trim();

  return { caseId, caseType, street, status, createdOn };
}

function isStatusLike(s: string): boolean {
  return KNOWN_STATUSES.some((k) => k.toLowerCase() === s.toLowerCase());
}

function looksLikeDate(s: string): boolean {
  return /\d{1,4}[/-]\d{1,2}[/-]\d{1,4}/.test(s) || /\b\d{1,2}:\d{2}\b/.test(s);
}

// ── Node Buffer bridge ─────────────────────────────────────────────────────────────────────────
// setInputFiles({buffer}) needs a real Node Buffer at runtime (Playwright calls buffer.toString('base64'),
// which a plain Uint8Array does not implement). nodejs_compat provides a global Buffer at runtime, but its
// type is not in @cloudflare/workers-types — so reach it through globalThis, untyped.
function nodeBufferFrom(data: string | Uint8Array, encoding?: string): unknown {
  const B = (globalThis as { Buffer?: { from(d: string | Uint8Array, enc?: string): unknown } }).Buffer;
  if (!B) throw new Error('Buffer global unavailable (nodejs_compat required for photo upload)');
  return B.from(data, encoding);
}
