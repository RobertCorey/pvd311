/**
 * Auto-submission engine (Worker port of automation/src/auto.ts + watcher.ts + canary/digest).
 *
 * Cron-driven, stateless between invocations — engine state lives in Firestore meta/engine:
 *   { paused, consecutiveFailures, submissionTimestamps[], lastSubmissionTime, lock:{until} }
 *
 *   runTick(env, ctx)  — every minute: reaper, rate gates, one submission (with HITL gate)
 *   runWatcher(env)    — every 30 min: diff My Requests vs submitted reports, patch portalStatus (cases past the
 *                        grid's 12-row window: from the detail read's search row, applyOffGridStatuses)
 *   runDaily(env)      — daily: digest counts + selector canary (drift alert)
 */
import type { Page } from '@cloudflare/playwright';
import { deployHoldActive } from './deployhold.js';
import { TERMINAL_PORTAL_STATUS, type Env, type Portal, type ReportDoc, type Store } from './contracts.js';
import { appendStatusHistory } from './statushistory.js';
import type { ReportStatus } from '../../shared/types.js';
import { createStore, createAuthStore } from './firestore.js';
import { createPortal, type MyRequestRow } from './portal.js';
import { createMailer } from './email.js';
import { needsHumanApproval, requestReview } from './hitl.js';
import { cityMailCovers, notifyReport, statusChangeEmail, statusChangePush, updatesLine } from './notify.js';
import { logPushes, pushOwner } from './push.js';
import { markOk, markError, logEvent } from './health.js';
import { fetchCityFeed } from './cityfeed.js';
import { captureCaseDetails, cityResolutionMessage, pickWatchTargets, pickDailyTargets, DETAIL_PER_WATCH, DETAIL_PER_DAY, SEARCH_MISSES_TO_FLAG } from './casedetail.js';
import { syncCityAsks, ASK_SETTLE_MS } from './cityask.js';
import { EMAIL_RETENTION_DAYS, syncFromResend } from './emaillog.js';
import { CATEGORIES, isCategory } from '../../shared/categories.js';
import type { Mailer } from './contracts.js';
import type { PortalControl } from './scout.js';
import { diffCaseTypes, caseTypesChanged, summarizeCaseTypes, caseTypesHtml, assertCaseTypeListComplete, type CaseType } from './casetypes.js';
import { normalizeControls, diffControls, hasDrift, driftFieldCount, summarizeDrift, GOLDEN_SCHEMA, type GoldenSnapshot, type DriftDelta } from './drift.js';
import { GOLDEN_CONTROLS } from './golden-controls.js';
import { getEffectiveGolden, writeLiveGolden } from './canary-golden.js';
import { syncCityCases, followUpCityCases, backfillCityCaseGeo } from './citycases.js';
import { rebuildCitySnap } from './citysnap.js';
import { runStreetDigest } from './street.js';
import { runWeekDigest } from './week.js';
import { runWeek311 } from './week311.js';
import { auditCityQuestions, questionsDigest, type QuestionsDigestState } from './cityquestions.js';

// Providence bounding box (same as Node engine).
const PVD_BOUNDS = { minLat: 41.772, maxLat: 41.871, minLng: -71.473, maxLng: -71.370 };

// Tunables (Node config parity).
const MAX_PER_HOUR = 15;
/** Filed in the last 24 h before every further report waits for a person: a flood can't run on by itself all night. */
export const MAX_AUTO_PER_DAY = 40;
const MIN_GAP_MS = 45_000;
const STUCK_MINUTES = 20;
const MAX_RETRIES = 2;
const RETRY_BACKOFF_MS = 10 * 60_000;
const DUP_WINDOW_HOURS = 24;
const DUP_DISTANCE_M = 50;
const BREAKER_THRESHOLD = 3;
const LOCK_MS = 12 * 60_000; // must exceed the longest submission (login + wizard + photo); ticks skip while locked
const STRANDED_DRAFT_AGE_MS = 24 * 60 * 60_000; // a Draft older than this whose report is dead is "stranded" (undeletable)

export interface EngineState {
  paused?: boolean;
  consecutiveFailures?: number;
  submissionTimestamps?: number[];
  lastSubmissionTime?: number | null;
  lock?: { until: number } | null;
  /** Set by the deploy guard (scripts/deploy-guard.mjs → POST /api/deploy-hold): no new submission starts before this. */
  deployHoldUntil?: number | null;
}

/** Where signed HITL links point (the deployed Worker). */
export function hitlBaseUrl(env: Env): string {
  return (env as unknown as { HITL_BASE_URL?: string }).HITL_BASE_URL
    || 'https://pvd311-worker.pvd311-worker.workers.dev';
}

function blockedAddresses(env: Env): string[] {
  const raw = (env as unknown as { BLOCKED_ADDRESSES?: string }).BLOCKED_ADDRESSES || 'congdon st,congdon street';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

// ── One cron tick ────────────────────────────────────────────────────────────────────

export async function runTick(env: Env, _ctx?: ExecutionContext): Promise<void> {
  const store = createStore(env);
  const mailer = createMailer(env);
  const now = Date.now();

  // Atomic lock (compare-and-set on meta/engine) so two overlapping ticks can never both submit.
  if (!(await store.tryAcquireEngineLock(now + LOCK_MS))) {
    console.log('[tick] locked by a running tick, skipping');
    return;
  }
  const state = (await store.getMeta<EngineState>('engine')) ?? {};

  try {
    // Reaper — reports the engine abandoned mid-submit (crash/timeout). Draft bookkeeping is kept for resume.
    for (const stuck of await store.findStuckProcessing(STUCK_MINUTES).catch(() => [] as ReportDoc[])) {
      await store.updateReportStatus(stuck.id, 'failed', `Reaped: stuck in processing > ${STUCK_MINUTES}m`).catch(() => {});
      await logEvent(store, { level: 'warn', kind: 'tick.reaped', msg: `Stuck in processing > ${STUCK_MINUTES}m → failed`, reportId: stuck.id });
      await mailer.alert(`Reaped ${stuck.id}`, `<p>Report <b>${stuck.id}</b> was stuck in processing &gt; ${STUCK_MINUTES}m and was failed. Retry from the dashboard (draft will resume).</p>`, { reportId: stuck.id });
    }

    if (state.paused) {
      console.log('[tick] engine paused (circuit breaker) — skipping submissions');
      await markOk(store, 'tick', 'paused');
      return;
    }
    if (deployHoldActive(state, now)) {
      console.log('[tick] deploy hold — skipping submissions');
      await markOk(store, 'tick', 'deploy hold');
      return;
    }

    // Rate limits.
    const stamps = (state.submissionTimestamps ?? []).filter((t) => t > now - 24 * 60 * 60_000);
    if (stamps.filter((t) => t > now - 60 * 60_000).length >= MAX_PER_HOUR) { console.log('[tick] hourly cap reached'); await markOk(store, 'tick', 'hourly cap'); return; }
    if (state.lastSubmissionTime && now - state.lastSubmissionTime < MIN_GAP_MS) { console.log('[tick] min gap not elapsed'); await markOk(store, 'tick', 'min gap'); return; }

    // Oldest pending whose retryAfter has passed.
    const pending = (await store.fetchPendingReports())
      .filter((r) => !r.retryAfter || new Date(r.retryAfter).getTime() <= now);
    if (pending.length === 0) { await markOk(store, 'tick', 'idle'); return; }
    const report = pending[0];

    // Verification gates.
    const rejection = await verifyGates(store, env, report);
    if (rejection) {
      await store.updateReportStatus(report.id, 'auto-rejected', rejection);
      console.log(`[tick] auto-rejected ${report.id}: ${rejection}`);
      await logEvent(store, { level: 'warn', kind: 'tick.auto_rejected', msg: rejection, reportId: report.id });
      await markOk(store, 'tick', 'auto-rejected one');
      return;
    }

    // HITL gate.
    if (await needsHumanApproval(store, env, report) || (!report.approvedAt && stamps.length >= MAX_AUTO_PER_DAY)) {
      await requestReview(store, mailer, env, report, hitlBaseUrl(env));
      await logEvent(store, { level: 'info', kind: 'hitl.requested', msg: `Sent for review (${report.category} @ ${report.address})${report.intakeFlags?.length ? ` flags: ${report.intakeFlags.join(',')}` : ''}`, reportId: report.id });
      await markOk(store, 'tick', 'review requested');
      return;
    }

    await submitOne(store, env, mailer, report, stamps, state);
    await markOk(store, 'tick', 'submitted one');
  } catch (err) {
    console.error('[tick] error:', err);
    await markError(store, 'tick', err);
  } finally {
    await store.releaseEngineLock().catch(() => {});
  }
}

/** Returns a rejection reason, or null if the report passes every gate. */
async function verifyGates(store: Store, env: Env, report: ReportDoc): Promise<string | null> {
  if (!isCategory(report.category)) return `Invalid category: ${report.category}`;
  if (CATEGORIES[report.category].photoRequired !== false && !report.photo) return 'No photo attached';
  if (!report.address || !report.address.trim()) return 'No address';

  const addr = report.address.trim().toLowerCase();
  for (const blocked of blockedAddresses(env)) {
    if (addr.includes(blocked.toLowerCase())) return `Blocked address: "${report.address}" matches "${blocked}"`;
  }

  if (report.lat != null && report.lng != null) {
    if (report.lat < PVD_BOUNDS.minLat || report.lat > PVD_BOUNDS.maxLat ||
        report.lng < PVD_BOUNDS.minLng || report.lng > PVD_BOUNDS.maxLng) {
      return `Outside Providence (${report.lat}, ${report.lng})`;
    }
    const recent = await store.findRecentSubmissions(DUP_WINDOW_HOURS);
    for (const existing of recent) {
      if (existing.lat == null || existing.lng == null) continue;
      if (existing.category !== report.category) continue; // a pothole and a streetlight at one corner are two issues
      const dist = haversineMeters(report.lat, report.lng, existing.lat, existing.lng);
      if (dist < DUP_DISTANCE_M) return `Duplicate: within ${Math.round(dist)}m of submitted report ${existing.id}`;
    }
  }
  return null;
}

async function submitOne(
  store: Store,
  env: Env,
  mailer: ReturnType<typeof createMailer>,
  report: ReportDoc,
  stamps: number[],
  state: EngineState,
): Promise<void> {
  const auth = createAuthStore(store);
  const portal = createPortal(env, { auth, photo: (id) => store.getPhoto(id) });
  try {
    await store.updateReportStatus(report.id, 'processing', 'Auto-submission started');
    await portal.launch();
    const result = await portal.submitReport(report, {
      mode: 'live',
      onDraft: (draft) => store.saveReportDraft(report.id, draft),
      saveProof: async (name, bytes) => {
        try { return await store.putProof(report.id, name, bytes, 'image/jpeg'); }
        catch (e) { await logEvent(store, { level: 'warn', kind: 'proof.failed', msg: `Proof screenshot not saved: ${e instanceof Error ? e.message : String(e)}`, reportId: report.id }); throw e; }
      },
    });

    const detail = result.alreadyFiled
      ? `Already filed by an earlier attempt${result.caseId ? ` as ${result.caseId}` : ''} (found by draft GUID)`
      : result.caseId ? `Auto-submitted as ${result.caseId}` : 'Auto-submitted — case number pending (watcher reconciles by GUID)';
    await store.updateReportStatus(report.id, 'submitted', detail, result.caseId);
    await store.patchReport(report.id, { caseIdPending: !result.caseId, portalEntityId: result.entityId ?? report.portalDraft?.entityId ?? null, portalCaseIdCandidate: result.caseIdCandidate ?? report.portalDraft?.caseId ?? null });
    if (result.alreadyFiled) await logEvent(store, { level: 'warn', kind: 'submit.already_filed', msg: detail, reportId: report.id });
    if (result.leftBlank?.length) await logEvent(store, { level: 'warn', kind: 'submit.left_blank', msg: `Filed with city question(s) left blank (no answer from the reporter): ${result.leftBlank.join(', ')}`, reportId: report.id, data: { leftBlank: result.leftBlank } });
    if (result.photoMissing) await logEvent(store, { level: 'error', kind: 'submit.photo_missing', msg: 'Filed without its photo attached (the description links it)', reportId: report.id });
    if (!result.caseId) await logEvent(store, { level: 'warn', kind: 'submit.unconfirmed', msg: 'Portal accepted the submission but no case number was read; watcher will reconcile', reportId: report.id });
    await store.setMeta('engine', {
      submissionTimestamps: [...stamps, Date.now()].slice(-400),
      lastSubmissionTime: Date.now(),
      consecutiveFailures: 0, // `paused` is left alone: a pause pressed while this one was filing must stick
    });
    console.log(`[tick] submitted ${report.id}${result.caseId ? ` as ${result.caseId}` : ''}`);
    await markOk(store, 'submit', result.caseId ? `filed as ${result.caseId}` : 'filed (no case id captured)');
    await logEvent(store, { level: 'info', kind: 'submit.ok', msg: `Filed with the city${result.caseId ? ` as ${result.caseId}` : ''} (${report.category} @ ${report.address})`, reportId: report.id, data: { caseId: result.caseId ?? null } });
    // Opportunistic drift check (flagged): this submit already dumped Step-3 controls — snapshot + diff vs golden.
    if (isDriftCanaryEnabled(env) && result.controls?.length) {
      await recordControls(store, mailer, report.category, result.controls, 'submit')
        .catch((e) => console.error('[tick] control drift check failed:', e instanceof Error ? e.message : e));
    }
    // City-questions audit (read-only visibility, docs/city-questions.md phase 1): how this filing answered each
    // Step-3 question vs the committed seed → cityQuestions/{category}. Never throws, time-boxed.
    if (result.controls?.length) {
      await auditCityQuestions(store, { category: report.category, reportId: report.id, controls: result.controls, scouted: result.scouted, leftBlank: result.leftBlank });
    }
    {
      const base = env.APP_BASE_URL ?? 'https://fixmypvd.org';
      const track = `${base}/r/${report.id}`;
      await notifyReport(store, mailer, { ...report, portalCaseId: result.caseId ?? report.portalCaseId }, `Your report was filed with Providence 311${result.caseId ? ` (${result.caseId})` : ''}`,
        `<p>Your ${escHtml(report.category.replace(/_/g, ' '))} report at ${escHtml(report.address)} was filed with the city${result.caseId ? ` as case <b>${escHtml(result.caseId)}</b>` : ''}.</p><p><a href="${track}">Track it here</a> — we check the city's status every 30 minutes and will email you when it changes.</p><p style="color:#888">FixMyPVD is an independent project, not affiliated with the City of Providence. ${updatesLine(base)}</p>`,
        { kind: 'filed', news: { line: `Filed with the city${result.caseId ? ` as ${result.caseId}` : ''}.`, quote: null } });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[tick] failed ${report.id}:`, message);
    await markError(store, 'submit', message);
    await logEvent(store, { level: 'error', kind: 'submit.failed', msg: message, reportId: report.id });
    const humanNeeded = /^NEEDS_(REVIEW|MAPPING)/.test(message) || /validation failed/i.test(message);
    const retries = (report.retries ?? 0) + 1;
    if (!humanNeeded && retries <= MAX_RETRIES) {
      await store.requeueReport(report.id, retries, `Auto retry ${retries}/${MAX_RETRIES} after: ${message}`,
        new Date(Date.now() + RETRY_BACKOFF_MS).toISOString()).catch(() => {});
    } else {
      await store.updateReportStatus(report.id, 'failed', `Auto: ${message}`).catch(() => {});
    }

    const consecutiveFailures = (state.consecutiveFailures ?? 0) + 1;
    const paused = consecutiveFailures >= BREAKER_THRESHOLD;
    await store.setMeta('engine', { consecutiveFailures, ...(paused ? { paused } : {}) });

    if (/^NEEDS_(REVIEW|MAPPING)/.test(message)) {
      await mailer.alert(`Needs a human — report ${report.id}`, `<pre>${escHtml(message)}</pre>`, { reportId: report.id });
    }
    if (paused) {
      console.error(`[tick] circuit breaker tripped after ${consecutiveFailures} failures`);
      await logEvent(store, { level: 'error', kind: 'engine.breaker', msg: `Circuit breaker tripped after ${consecutiveFailures} consecutive failures — submissions paused` });
      await mailer.alert('Circuit breaker tripped', `<p>Paused after ${consecutiveFailures} consecutive failures.</p><p>Last: ${escHtml(message)}</p><p>Resume from the dashboard.</p>`);
    }
  } finally {
    await portal.close().catch(() => {});
  }
}

// ── Status watcher (every 30 min) ──────────────────────────────────────────────────────

/**
 * Submissions we could not read a case number for. Confirm from (1) the city's own receipt email (relay records
 * cityCaseId) or (2) a non-Draft My Requests row; re-queue ONLY when the row is still a Draft AND the city never
 * acknowledged the report. 2026-10-16: the street light was filed as PVD2026-90094, its record still pointed at an
 * abandoned earlier draft, the watcher saw that Draft and re-queued it → filed again as PVD2026-90098.
 * Returns the reports it confirmed (to be tracked this run).
 */
export async function resolveUnconfirmed(store: Store, unconfirmed: ReportDoc[], rows: MyRequestRow[]): Promise<ReportDoc[]> {
  const byId = new Map(rows.filter((r) => r.caseId).map((r) => [r.caseId as string, r]));
  const byEntity = new Map(rows.filter((r) => r.entityId).map((r) => [(r.entityId as string).toLowerCase(), r]));
  const confirmed: ReportDoc[] = [];
  for (const u of unconfirmed) {
    const cand = u.portalCaseIdCandidate ?? u.portalDraft?.caseId ?? null;
    const eid = ((u as unknown as { portalEntityId?: string | null }).portalEntityId ?? u.portalDraft?.entityId ?? '').toLowerCase();
    const row = (cand ? byId.get(cand) : undefined) ?? (eid ? byEntity.get(eid) : undefined);
    const live = row?.caseId && !/^draft$/i.test(row.status) ? row.caseId : null;
    const caseId = u.cityCaseId ?? live;
    if (caseId) {
      const how = u.cityCaseId ? 'the city\'s receipt email' : 'My Requests';
      await store.updateReportStatus(u.id, 'submitted', `Case number confirmed by ${how}: ${caseId}`, caseId);
      await store.patchReport(u.id, { caseIdPending: false });
      await logEvent(store, { level: 'info', kind: 'watcher.case_confirmed', msg: `Case number ${caseId} confirmed by ${how}`, reportId: u.id, data: { caseId } });
      confirmed.push({ ...u, portalCaseId: caseId });
    } else if (row && /^draft$/i.test(row.status)) {
      if (u.lastCityEmailAt) {
        // The city wrote to us about this report, so it was filed; the Draft is a different (abandoned) record.
        await logEvent(store, { level: 'warn', kind: 'watcher.draft_but_city_ack', msg: 'A Draft matched this report, but the city already acknowledged it — NOT re-queued', reportId: u.id });
        continue;
      }
      // The portal still shows it as a Draft and the city never acknowledged it: the submit did NOT take.
      await store.requeueReport(u.id, u.retries ?? 0, 'Watcher: portal still shows Draft — re-submitting', new Date().toISOString());
      await store.patchReport(u.id, { caseIdPending: false });
      await logEvent(store, { level: 'warn', kind: 'watcher.draft_not_submitted', msg: 'Portal still shows this as a Draft; re-queued', reportId: u.id });
    }
  }
  return confirmed;
}

export async function runWatcher(env: Env): Promise<void> {
  const store = createStore(env);
  const mailer = createMailer(env);
  const tracked = await store.listSubmittedWithCaseId();

  // City asks (cityask.ts) from what we already stored — relay mail + portal notes: record, mail the reporter, remind at
  // 48 h. No portal needed, so it runs even when the portal is down. Mail younger than ASK_SETTLE_MS is relay.ts's.
  await syncAsks(env, store, mailer, tracked);

  const auth = createAuthStore(store);
  const portal = createPortal(env, { auth });
  let changes = 0; let rowCount = 0; let offGridCount = 0;
  const changedIds = new Set<string>();
  const statusMail: { report: ReportDoc; caseId: string; to: string }[] = [];
  let detailNote = '';
  try {
    await portal.launch();
    await portal.ensureLoggedIn();

    // Reconcile: submissions we could not read a case number for — resolve by the record GUID.
    const unconfirmed = await store.findSubmittedUnconfirmed(20).catch(() => [] as ReportDoc[]);

    // My Requests status diff (skipped when we have nothing to watch, but the city feed below still runs).
    // Scan once and share with the reconcile pass below (avoids a second full scrape of the grid).
    let scan: { rows: MyRequestRow[]; complete: boolean } | null = null;
    if (tracked.length || unconfirmed.length) {
      scan = await portal.readMyRequestsPaged();
      const rows = scan.rows;
      rowCount = rows.length;
      tracked.push(...(await resolveUnconfirmed(store, unconfirmed, rows)));
      if (!rows.length) {
        console.warn('[watcher] My Requests returned 0 rows — skipping diff');
      } else {
        const byId = new Map(rows.filter((r) => r.caseId).map((r) => [r.caseId as string, r]));
        const offGrid: ReportDoc[] = []; // past the grid's 12-row window: status from the detail read below
        for (const report of tracked) {
          const caseId = report.portalCaseId;
          if (!caseId) continue;
          const row = byId.get(caseId);
          if (!row) { offGrid.push(report); continue; }
          const from = report.portalStatus ?? null;
          const to = row.status;
          if (!to) continue;
          // Seen live in the grid: if it later drops past the window, its first search-row read is an ordinary move,
          // not a backlog to catch up silently (applyOffGridStatuses). One write per report, ever.
          const live = report.portalStatusLiveAt ? null : { portalStatusLiveAt: new Date().toISOString() };
          if (to === from) { if (live) await store.patchReport(report.id, live); continue; }

          const seenAt = new Date();
          await store.patchReport(report.id, { portalStatus: to, portalStatusUpdatedAt: seenAt, portalStatusHistory: appendStatusHistory(report.portalStatusHistory, to, seenAt), ...live });
          console.log(`[watcher] ${caseId}: ${from ?? '—'} → ${to}`);
          changes++;
          changedIds.add(report.id);
          await logEvent(store, { level: 'info', kind: 'watcher.status', msg: `${caseId}: ${from ?? '—'} → ${to}`, reportId: report.id, data: { from, to, caseId } });
          statusMail.push({ report, caseId, to }); // sent after the detail read below, so a closure email can quote the city's note
        }
        offGridCount = offGrid.length;
        // Case detail (routing trail): first sighting + whoever changed status this run + a few off-grid open cases,
        // whose status comes from the read's search row. Bounded; non-fatal.
        const targets = pickWatchTargets(tracked, changedIds, offGrid);
        if (targets.length) {
          try {
            const offGridIds = new Set(offGrid.map((r) => r.id));
            const sum = await captureCaseDetails(store, portal, targets, {
              max: DETAIL_PER_WATCH, selfName: env.APP_NAME,
              reason: (r) => (changedIds.has(r.id) ? 'status_change' : offGridIds.has(r.id) ? 'off_grid' : 'first'),
            });
            const caught = await applyOffGridStatuses(store, targets.filter((t) => offGridIds.has(t.id)), sum.statuses);
            changes += caught.changed;
            statusMail.push(...caught.mail);
            // A city question can first show up as a portal note (relay missed the mail): pick it up now, not in 30 min.
            await syncAsks(env, store, mailer, (await Promise.all(targets.map((t) => store.fetchReport(t.id).catch(() => null)))).filter((x): x is ReportDoc => !!x));
            detailNote = `, detail ${sum.checked} read/${sum.changed} changed${sum.unavailable ? `/${sum.unavailable} missing` : ''}${sum.failed ? `/${sum.failed} failed` : ''}`;
            console.log(`[detail]${detailNote.slice(1)} (${targets.length} targets)`);
          } catch (e) {
            console.error('[detail] capture failed:', e instanceof Error ? e.message : e);
            await logEvent(store, { level: 'error', kind: 'watcher.detail_failed', msg: e instanceof Error ? e.message : String(e) });
          }
        }
        // Reporter status emails — after the detail read, so they carry the city's Resolution Message when it has one.
        await notifyStatusChanges(env, store, mailer, statusMail);
      }
    } else {
      console.log('[watcher] nothing to watch');
    }

    // Reconcile pass (flagged): full My Requests scan → adopt ref-marked rows we don't know as submitted,
    // list stranded Drafts, flag missing case numbers. Non-fatal; reuses this logged-in page.
    if (reconcileEnabled(env)) {
      try {
        const rec = await runReconcile(store, portal, scan ?? undefined);
        console.log(`[reconcile] ${rec.adopted.length} adopted, ${rec.stranded.length} stranded, ${rec.missing.length} missing (${rec.scanned} rows, ${rec.complete ? 'complete' : 'partial'} scan)`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[reconcile] failed:', msg);
        await logEvent(store, { level: 'error', kind: 'reconcile.failed', msg });
        // Surface into the health sync block (merges over the last-good counts/ids; cleared on the next clean pass).
        await store.setMeta('reconcile', { at: new Date().toISOString(), error: msg }).catch(() => {});
      }
    }

    // City-wide public feed (anonymous PCF grid) → meta/cityFeed. Non-fatal; reuses this page.
    try {
      await fetchCityFeed(env, portalPage(portal), store);
      const feed = await store.getMeta<{ items?: unknown[] }>('cityFeed').catch(() => null);
      await markOk(store, 'cityfeed', `${feed?.items?.length ?? 0} items`);
    } catch (e) {
      console.error('[watcher] city feed failed:', e instanceof Error ? e.message : e);
      await markError(store, 'cityfeed', e);
    }
    await markOk(store, 'watcher', `${tracked.length} tracked, ${rowCount} rows${offGridCount ? `, ${offGridCount} past them` : ''}, ${changes} change${changes === 1 ? '' : 's'}${detailNote}`);
  } catch (e) {
    await markError(store, 'watcher', e);
    throw e;
  } finally {
    await portal.close().catch(() => {});
  }
}

/**
 * Status for tracked cases past My Requests' window. The grid shows only its newest 12 rows (2026-10-30: 6 of our 17
 * cases froze — PVD2026-90092 still "Assigned" though the city resolved it 10-23). The detail read finds any case
 * through the grid's search box; `statuses` is the Status Reason of that search row — the CASE status, never the work
 * order's (casedetail.workOrderOf), never read from city emails. A move is patched like a grid move and logged as
 * `watcher.status` with data.via 'detail'. Only a case that froze past the window before this existed — never seen live
 * since (portalStatusLiveAt unset: the grid diff sets it on any grid sighting) — has a backlog: its first read catches
 * up silently, no status mail, no push. Every other move, including the first read of a case that just dropped off the
 * grid, is returned for notifyStatusChanges like a grid move.
 */
export async function applyOffGridStatuses(store: Store, reports: ReportDoc[], statuses: Record<string, string>, now = new Date()): Promise<{ changed: number; mail: { report: ReportDoc; caseId: string; to: string }[] }> {
  const mail: { report: ReportDoc; caseId: string; to: string }[] = [];
  let changed = 0;
  for (const report of reports) {
    const caseId = report.portalCaseId;
    const to = statuses[report.id];
    if (!caseId || !to) continue;
    const backlog = !report.portalStatusLiveAt;
    const marker = backlog ? { portalStatusLiveAt: now.toISOString() } : {};
    const from = report.portalStatus ?? null;
    if (to === from) {
      if (backlog) await store.patchReport(report.id, marker);
      continue;
    }
    await store.patchReport(report.id, { portalStatus: to, portalStatusUpdatedAt: now, portalStatusHistory: appendStatusHistory(report.portalStatusHistory, to, now), ...marker });
    console.log(`[watcher] ${caseId}: ${from ?? '—'} → ${to} (search row${backlog ? ', backlog' : ''})`);
    changed++;
    await logEvent(store, { level: 'info', kind: 'watcher.status', msg: `${caseId}: ${from ?? '—'} → ${to}${backlog ? ' (caught up from the search row, no mail)' : ' (search row)'}`, reportId: report.id, data: { from, to, caseId, via: 'detail', silent: backlog } });
    if (!backlog) mail.push({ report, caseId, to });
  }
  return { changed, mail };
}

/**
 * The watcher's status moves, told: the status email to the reporter + followers (notify.ts) — skipped when the
 * city's own email on this move was already forwarded (cityMailCovers) — then the same move on the
 * owner's phones (push.ts pushOwner — after the mail, never instead of it); one 'push.sent' log line (source
 * report_status) for the run. Each report is re-read first so the mail and push carry the city's Resolution Message
 * from this run's detail read.
 */
export async function notifyStatusChanges(env: Env, store: Store, mailer: Mailer, changes: { report: ReportDoc; caseId: string; to: string }[]): Promise<void> {
  const base = env.APP_BASE_URL ?? 'https://fixmypvd.org';
  const pushes = { users: 0, sent: 0 };
  for (const { report, caseId, to } of changes) {
    const fresh = (await store.fetchReport(report.id).catch(() => null)) ?? report;
    const trackUrl = `${base}/r/${report.id}`;
    const resolution = cityResolutionMessage(fresh);
    const mail = statusChangeEmail({ category: report.category, address: report.address, caseId, status: to, trackUrl, resolution, base });
    const followers = statusChangeEmail({ category: report.category, address: report.address, caseId, status: to, trackUrl, resolution, base, follower: true });
    const prevStatusAt = report.portalStatusHistory?.[report.portalStatusHistory.length - 1]?.at ?? null;
    if (cityMailCovers(fresh.cityMessages, prevStatusAt)) {
      await logEvent(store, { level: 'info', kind: 'watcher.status_mail_skipped', msg: `${caseId} → ${to}: the city's own email already went out`, reportId: report.id, data: { caseId, to } });
    } else {
      await notifyReport(store, mailer, fresh, mail.subject, mail.html, { kind: 'status', followers, news: { line: `The city changed its status to ${to}.${resolution ? " The city's note:" : ''}`, quote: resolution } });
    }
    const p = await pushOwner(store, fresh.ownerUid, statusChangePush({ reportId: report.id, category: report.category, address: report.address, status: to, trackUrl, resolution }));
    pushes.users += p.users; pushes.sent += p.sent;
  }
  await logPushes(store, 'report_status', pushes);
}

/** After the watcher (same 30-min cron): record every public-feed case over plain HTTP — no browser session. */
export async function runCityCases(env: Env): Promise<void> {
  await syncCityCases(env, createStore(env), { mailer: createMailer(env) });
}

async function syncAsks(env: Env, store: Store, mailer: Mailer, reports: ReportDoc[]): Promise<void> {
  let opened = 0; let reminded = 0;
  for (const r of reports) {
    const s = await syncCityAsks(env, { store, mailer }, r, { settleMs: ASK_SETTLE_MS });
    opened += s.opened; reminded += s.reminded;
  }
  if (opened || reminded) console.log(`[watcher] city asks: ${opened} new, ${reminded} reminded`);
}

// ── Reconcile pass (P1, flagged RECONCILE_ENABLED) ─────────────────────────────────────

/**
 * Written to `meta/reconcile`; read by /api/admin/health's sync block (adminapi.ts). That consumer is
 * shape-agnostic: `n(v)` derives a count from either an array or a number, and `ids(v)` surfaces the
 * PVD numbers only when the value is an array (capped at 50). So adopted/stranded/missing are ARRAYS
 * of PVD case numbers here — they feed BOTH the health block's counts and its `ids: {…}` output.
 */
export interface ReconcileSummary {
  at: string;              // ISO of this pass
  adopted: string[];       // PVD case numbers we bound to a report and set 'submitted' this pass
  stranded: string[];      // PVD case numbers (or GUID/report-id fallback) of stale Drafts tied to failed/rejected reports — undeletable
  missing: string[];       // PVD case numbers of 'submitted' reports the portal no longer has (see (c) in runReconcile)
  scanned: number;         // My Requests rows scanned this pass
  complete: boolean;       // false when the grid pager hit the page cap; advisory (readMyRequestsPaged) — 'missing' does not rely on it
  error: string | null;    // set when the pass threw (health shows it); null on a clean pass
}

function reconcileEnabled(env: Env): boolean {
  const v = (env as unknown as { RECONCILE_ENABLED?: string }).RECONCILE_ENABLED;
  return v === '1' || v === 'true';
}

const isDraftStatus = (s: string): boolean => /^draft$/i.test((s || '').trim());

/**
 * Reconcile the portal (source of truth) against our DB. Requires an already-launched, logged-in portal.
 *
 *   (a) ADOPT   — a report we don't know as submitted whose captured PVD number now shows as a live
 *                 (non-Draft) case in My Requests: bind the number, set 'submitted', record a `review`.
 *   (b) STRANDED — a Draft row > 24h old whose report is failed/rejected: list it (drafts are undeletable).
 *   (c) MISSING  — a 'submitted' case inside the grid's window that is not in it, or an older one the detail
 *                 read's search could not find either, twice running: flag it.
 *
 * Rows key on the PVD number, never a GUID (My Requests exposes none); the `ref:<report.id>` marker the
 * wizard stamps into every description is the guarantee a numbered row is ours, and each candidate report
 * already carries that number as `portalCaseIdCandidate`/`portalDraft.caseId`, so we join on it directly.
 *
 * NEVER writes `failed`. Idempotent across ticks: adopt leaves the candidate set once submitted; stranded/
 * missing per-report events fire only when a case first enters the set (diffed against the prior summary).
 *
 * `scan` reuses the watcher's already-fetched grid (rows + whether the pager was exhausted); when omitted
 * the pass fetches its own. Every scan is a WINDOW for the 'missing' check, complete or not — older cases
 * may simply have scrolled past it.
 */
export async function runReconcile(store: Store, portal: Portal, scan?: { rows: MyRequestRow[]; complete: boolean }): Promise<ReconcileSummary> {
  const at = new Date().toISOString();
  const { rows, complete } = scan ?? await portal.readMyRequestsPaged();
  const scanned = rows.length;

  const prev = (await store.getMeta<ReconcileSummary>('reconcile').catch(() => null))
    ?? { at: '', adopted: [], stranded: [], missing: [], scanned: 0 };
  const prevStranded = new Set(prev.stranded ?? []);
  const prevMissing = new Set(prev.missing ?? []);

  // A 0-row scrape is indistinguishable from a transient portal error — never conclude "everything vanished".
  if (scanned === 0) {
    await logEvent(store, { level: 'warn', kind: 'reconcile.empty_scan', msg: 'My Requests returned 0 rows — reconcile skipped this tick' });
    const summary: ReconcileSummary = { at, adopted: [], stranded: [...prevStranded], missing: [...prevMissing], scanned: 0, complete, error: null };
    await store.setMeta('reconcile', summary as unknown as Record<string, unknown>);
    return summary;
  }

  const byNumber = new Map<string, MyRequestRow>();
  const byEntity = new Map<string, MyRequestRow>();
  const numbersPresent = new Set<string>();
  for (const r of rows) {
    if (r.caseId) { byNumber.set(r.caseId, r); numbersPresent.add(r.caseId); }
    if (r.entityId) byEntity.set(r.entityId.toLowerCase(), r);
  }

  const adopted: string[] = [];
  const stranded: string[] = [];
  const missing: string[] = [];
  let newStranded = 0; let newMissing = 0;

  // (a) + (b): reports our DB does not hold as submitted, matched to a row by the PVD number we captured.
  // 'pending'/'processing' are deliberately excluded — the tick owns those and reconcile must not race a live submit.
  const candidateStatuses: ReportStatus[] = ['failed', 'rejected', 'auto-rejected', 'awaiting_review'];
  const seen = new Set<string>();
  for (const status of candidateStatuses) {
    for (const report of await store.findByStatus(status, 200).catch(() => [] as ReportDoc[])) {
      if (seen.has(report.id)) continue;
      seen.add(report.id);
      const number = report.portalCaseIdCandidate ?? report.portalDraft?.caseId ?? null;
      const entityId = report.portalDraft?.entityId ?? (report as unknown as { portalEntityId?: string | null }).portalEntityId ?? null;
      const row = (number ? byNumber.get(number) : undefined) ?? (entityId ? byEntity.get(entityId.toLowerCase()) : undefined);
      if (!row) continue;
      const bound = row.caseId ?? number;

      if (!isDraftStatus(row.status)) {
        // (a) ADOPT — live on the portal (left Draft) but our DB never recorded it submitted.
        if (report.cancelledByReporter) continue; // never resurrect a report the reporter explicitly cancelled
        if (!bound) continue;                      // nothing to bind → leave for a human
        await store.updateReportStatus(report.id, 'submitted',
          `Adopted by reconcile: found filed in My Requests as ${bound} (portal status ${row.status || 'unknown'})`, bound);
        await store.patchReport(report.id, {
          caseIdPending: false,
          portalStatus: row.status || null,
          portalStatusUpdatedAt: new Date(),
          portalStatusHistory: row.status ? appendStatusHistory(report.portalStatusHistory, row.status, new Date()) : report.portalStatusHistory ?? null,
          review: { requestedAt: at, telegramMessageId: null, mode: 'reconcile', decision: 'approved', by: 'reconcile', reason: `Adopted an already-filed city case (${bound}); local status was ${status}`, decidedAt: at },
        });
        await logEvent(store, { level: 'warn', kind: 'reconcile.adopted', msg: `Adopted ${bound} — was ${status} locally but live on the portal (${row.status})`, reportId: report.id, data: { caseId: bound, was: status, portalStatus: row.status } });
        adopted.push(bound);
      } else if ((status === 'failed' || status === 'rejected') && draftAgeMs(report, row, at) > STRANDED_DRAFT_AGE_MS) {
        // (b) STRANDED — an undeletable Draft, older than 24h, tied to a dead report. List only; no status write.
        const key = bound ?? entityId ?? report.id;
        stranded.push(key);
        if (!prevStranded.has(key)) {
          newStranded++;
          await logEvent(store, { level: 'warn', kind: 'reconcile.stranded', msg: `Stranded Draft on the portal (${key}) for a ${status} report — undeletable`, reportId: report.id, data: { caseId: bound, was: status } });
        }
      }
    }
  }

  // (c) MISSING: a case we hold as submitted that the portal no longer has. Flag only; never write 'failed'.
  // The grid is a WINDOW, not the whole list: live it shows the newest 12 rows and the scan still reads complete
  // (readMyRequestsPaged), so the 6 older of our 17 cases were flagged missing every run and held /admin's System
  // sync light red for 14 days (2026-10-30). So absence from the grid counts only for a case numbered after the
  // oldest numbered row (PVD numbers are given in order at draft creation, the order the grid lists; our filing time
  // is not comparable with its local-time Created On). An older case counts only when the detail read's search box,
  // which finds any age, could not find it either — twice running (portalSearchMisses, casedetail.ts): one slow
  // search is not proof.
  const horizon = Math.min(...rows.map((r) => caseSeq(r.caseId) ?? Infinity));
  let partialSkipped = 0;
  for (const report of await store.listSubmittedWithCaseId().catch(() => [] as ReportDoc[])) {
    const caseId = report.portalCaseId;
    if (!caseId || numbersPresent.has(caseId)) continue;
    if (!((caseSeq(caseId) ?? -Infinity) > horizon) && (report.portalSearchMisses ?? 0) < SEARCH_MISSES_TO_FLAG) { partialSkipped++; continue; }
    missing.push(caseId);
    if (!prevMissing.has(caseId)) {
      newMissing++;
      await logEvent(store, { level: 'warn', kind: 'reconcile.missing', msg: `${caseId} is no longer visible in My Requests (still 'submitted' locally)`, reportId: report.id, data: { caseId } });
    }
  }
  if (!complete && partialSkipped > 0) {
    await logEvent(store, { level: 'warn', kind: 'reconcile.partial_scan', msg: `My Requests grid truncated at the ${scanned}-row page cap; skipped ${partialSkipped} older 'submitted' case(s) for the missing check`, data: { scanned, skipped: partialSkipped } });
  }

  // Reappearances: anything flagged missing last tick that is back → note it once (it drops out of the summary below).
  for (const caseId of prevMissing) {
    if (numbersPresent.has(caseId)) {
      await logEvent(store, { level: 'info', kind: 'reconcile.reappeared', msg: `${caseId} is visible in My Requests again`, data: { caseId } });
    }
  }

  const summary: ReconcileSummary = { at, adopted, stranded, missing, scanned, complete, error: null };
  await store.setMeta('reconcile', summary as unknown as Record<string, unknown>);
  if (adopted.length || newStranded || newMissing) {
    await logEvent(store, { level: 'info', kind: 'reconcile.summary', msg: `Reconcile: ${adopted.length} adopted, ${stranded.length} stranded (${newStranded} new), ${missing.length} missing (${newMissing} new); ${scanned} rows${complete ? '' : ', partial scan'}`, data: { adopted, stranded, missing, scanned, complete } });
  }
  return summary;
}

/** PVD2026-90092 → a number that sorts in the city's own case order (year, then sequence); null if not a case number. */
function caseSeq(id: string | null | undefined): number | null {
  const m = /^PVD(\d{4})-(\d+)$/.exec(id ?? '');
  return m ? Number(m[1]) * 1e9 + Number(m[2]) : null;
}

/** Best available age of a Draft: the ISO we saved it at, else the grid's Created On, else the report's last update. */
function draftAgeMs(report: ReportDoc, row: MyRequestRow, nowIso: string): number {
  const now = Date.parse(nowIso);
  const saved = report.portalDraft?.savedAt ? Date.parse(report.portalDraft.savedAt) : NaN;
  if (!Number.isNaN(saved)) return now - saved;
  const created = row.createdOn ? Date.parse(row.createdOn) : NaN;
  if (!Number.isNaN(created)) return now - created;
  const upd = report.statusUpdatedAt?.seconds ? report.statusUpdatedAt.seconds * 1000 : NaN;
  if (!Number.isNaN(upd)) return now - upd;
  return Infinity; // unknown age → treat as old (never falsely "fresh")
}

/**
 * The city feed reuses the watcher's already-open (logged-in) page to avoid a second Browser Run
 * session. The Portal interface doesn't expose its page, so reach the WorkerPortal's private field
 * directly — cheaper than launching a browser just for the read-only /public-requests/ scrape.
 */
function portalPage(portal: Portal): Page {
  const p = (portal as unknown as { page?: Page | null }).page;
  if (!p) throw new Error('portal page unavailable (launch() not called?)');
  return p;
}

// ── Daily digest + selector canary ─────────────────────────────────────────────────────

const DIGEST_KEYS = ['submitted', 'pending', 'awaiting_review', 'failed', 'processing'] as const;
type DigestKey = (typeof DIGEST_KEYS)[number];
const DIGEST_LABEL: Record<DigestKey, string> = {
  submitted: 'submitted', pending: 'pending', awaiting_review: 'awaiting review', failed: 'failed', processing: 'processing',
};
/** meta/digest — last queue snapshot mailed; the digest only goes out when it changes (or city questions have news). */
interface DigestMeta extends QuestionsDigestState { counts?: Record<DigestKey, number>; sentAt?: string; checkedAt?: string }

async function snapshotCounts(store: Store): Promise<Record<DigestKey, number>> {
  const vals = await Promise.all(DIGEST_KEYS.map((k) => store.countByStatus(k)));
  return Object.fromEntries(DIGEST_KEYS.map((k, i) => [k, vals[i]])) as Record<DigestKey, number>;
}

export async function runDaily(env: Env): Promise<void> {
  const store = createStore(env);
  const mailer = createMailer(env);

  // Retention: photos are deleted 30 days after the city resolves/cancels the case (privacy promise).
  try {
    const cutoff = new Date(Date.now() - 30 * 24 * 3_600_000);
    for (const r of await store.findResolvedBefore(cutoff, 50)) {
      const id = r.photo?.match(/\/api\/photos\/([A-Za-z0-9_-]+)/)?.[1] ?? r.id;
      await store.deletePhoto(id).catch(() => {});
      await store.patchReport(r.id, { photo: null, photoDeletedAt: new Date().toISOString() });
      console.log(`[retention] deleted photo for ${r.id}`);
      await logEvent(store, { level: 'info', kind: 'retention.photo_deleted', msg: 'Photo deleted 30 days after the city closed the case', reportId: r.id });
    }
    const purged = await store.deleteEventsBefore(new Date(Date.now() - 14 * 24 * 3_600_000), 500).catch(() => 0);
    if (purged) console.log(`[retention] purged ${purged} old events`);
    const mails = await store.deleteEmailsBefore(new Date(Date.now() - EMAIL_RETENTION_DAYS * 24 * 3_600_000), 500).catch(() => 0);
    if (mails) console.log(`[retention] purged ${mails} old email-log records`);
    // Email log: delivery states for recent mail + anything Resend sent that the log missed (bounded: 2 pages).
    await syncFromResend(env, store, { maxPages: 2 }).then((r) => console.log(`[daily] email log: ${r.imported} imported, ${r.updated} delivery updates`))
      .catch((e) => console.error('[daily] email log sync failed:', e instanceof Error ? e.message : e));
  } catch (e) { console.error('[retention] failed:', e); await markError(store, 'daily', e); }

  // City cases (citycases.ts): one detail check for open cases that left the public feed's 7-day window.
  await followUpCityCases(env, store, { mailer }).catch((e) => console.error('[daily] city cases follow-up failed:', e instanceof Error ? e.message : e));
  // "My street" (street.ts): coordinates for cases stored before geocoding existed; Mondays, the weekly digests —
  // per-address "This week near …" first, then the citywide "This week in Providence" (week.ts).
  await backfillCityCaseGeo(store).catch((e) => console.error('[daily] city cases geo backfill failed:', e instanceof Error ? e.message : e));
  // The copy of the case list the public pages read (citysnap.ts), rebuilt whole now that the day's re-reads are in.
  await rebuildCitySnap(store).catch((e) => console.error('[daily] city snapshot failed:', e instanceof Error ? e.message : e));
  if (new Date().getUTCDay() === 1) {
    await runStreetDigest(env, store, mailer).catch((e) => console.error('[daily] street digest failed:', e instanceof Error ? e.message : e));
    await runWeekDigest(env, store, mailer).catch((e) => console.error('[daily] week digest failed:', e instanceof Error ? e.message : e));
    // "This week in 311" (week311.ts): the same week written up with weather and a case of the week — Rob only for now.
    await runWeek311(env, store, mailer);
  }

  // Digest: only mail when the queue snapshot differs from the last one we sent (meta/digest).
  // A month of identical "101 / 0 / 0 / 0 / 0" mails trains the inbox to ignore the real alerts.
  // Job liveness is tracked separately by markOk('daily') → /admin System "Daily job" light.
  try {
    const counts = await snapshotCounts(store);
    const prev = await store.getMeta<DigestMeta>('digest').catch(() => null);
    const now = new Date().toISOString();
    // City questions: categories with flags not mailed before, or more blank answers than at the last digest.
    const cq = questionsDigest(await store.listCityQuestions().catch(() => []), prev);
    const queueChanged = !prev?.counts || DIGEST_KEYS.some((k) => prev.counts![k] !== counts[k]);
    if (queueChanged || cq.lines.length) {
      const row = (k: DigestKey) => {
        const delta = prev?.counts ? counts[k] - (prev.counts[k] ?? 0) : 0;
        const d = delta === 0 ? '' : ` (${delta > 0 ? '+' : ''}${delta})`;
        return `<li>${DIGEST_LABEL[k]} ${counts[k]}${d}</li>`;
      };
      const base = env.APP_BASE_URL ?? 'https://fixmypvd.org';
      await mailer.alert(
        'Daily digest',
        `<p><b>Queue snapshot</b>${prev?.sentAt ? (queueChanged ? ` — changed since ${escHtml(prev.sentAt.slice(0, 10))}` : ' — unchanged') : ''}</p>`
        + `<ul>${DIGEST_KEYS.map(row).join('')}</ul>`
        + (cq.lines.length ? `<p><b>City questions</b> — new since the last digest (<a href="${base}/admin#questions">/admin → City questions</a>)</p><ul>${cq.lines.map((l) => `<li>${escHtml(l)}</li>`).join('')}</ul>` : ''),
      );
      await store.setMeta('digest', { counts, ...cq.state, sentAt: now, checkedAt: now }).catch(() => {});
    } else {
      console.log('[digest] queue unchanged since last digest — not mailing');
      await store.setMeta('digest', { ...prev, counts, ...cq.state, checkedAt: now }).catch(() => {});
    }
  } catch (e) { console.error('[digest] failed:', e); } // never skip the canary because the digest failed

  // Selector canary (zero-draft): alert only on drift.
  const auth = createAuthStore(store);
  const portal = createPortal(env, { auth });
  try {
    await portal.launch();
    const canary = await portal.canary();
    if (!canary.ok) {
      await mailer.alert('Portal drift', `<p>Selector canary failed.</p><p>Missing: ${escHtml(canary.missing.join(', '))}</p><p>Notes: ${escHtml(canary.notes.join('; '))}</p>`);
      await markError(store, 'canary', `Missing: ${canary.missing.join(', ')}`);
      await logEvent(store, { level: 'error', kind: 'canary.drift', msg: `Portal form changed — missing: ${canary.missing.join(', ')}`, data: { notes: canary.notes } });
    } else {
      console.log(`[daily] canary OK (${canary.notes.join('; ')})`);
      await markOk(store, 'canary', canary.notes.join('; '));
    }
    // Case-type census (read-only lookup modal): mail when the city adds/removes/renames a type; the snapshot
    // rolls forward so a change mails once. Registry drift (stale names / missing GUIDs) rides along in the event.
    await runCaseTypeCensus({ store, mailer, portal })
      .catch((e) => console.error('[daily] case-type census failed:', e instanceof Error ? e.message : e));
    // Golden-controls drift canary (flagged): resume the ONE designated record and re-dump Step-3, no submit.
    if (isDriftCanaryEnabled(env)) {
      await runDriftCanary(env, { store, mailer, portal })
        .catch((e) => console.error('[daily] drift canary failed:', e instanceof Error ? e.message : e));
    }
    // Case-detail refresh for OPEN cases (routing trail can change without a grid status change). Bounded by the open set.
    try {
      const open = pickDailyTargets(await store.listSubmittedWithCaseId(), (st) => TERMINAL_PORTAL_STATUS.test(st));
      if (open.length) {
        await portal.ensureLoggedIn();
        const sum = await captureCaseDetails(store, portal, open, { max: DETAIL_PER_DAY, selfName: env.APP_NAME, reason: 'daily' });
        console.log(`[daily] detail refresh: ${sum.checked} read, ${sum.changed} changed, ${sum.unavailable} missing, ${sum.failed} failed (${open.length} open)`);
      }
    } catch (e) {
      console.error('[daily] detail refresh failed:', e instanceof Error ? e.message : e);
      await logEvent(store, { level: 'error', kind: 'watcher.detail_failed', msg: `daily: ${e instanceof Error ? e.message : String(e)}` });
    }
    await markOk(store, 'daily');
  } catch (e) {
    await mailer.alert('Canary could not run', `<pre>${escHtml(e instanceof Error ? e.message : String(e))}</pre>`);
    await markError(store, 'canary', e);
  } finally {
    await portal.close().catch(() => {});
  }
}

// ── Golden-controls drift canary (P1, flagged DRIFT_CANARY_ENABLED) ────────────────────
/**
 * The canary NEVER creates a draft (drafts are permanent + undeletable). Two flagged paths:
 *
 *  (a) Nightly (runDriftCanary, from runDaily): resume ONE designated EXISTING record via
 *      Edit-Request and re-dump its Step-3 controls without submitting. Its GUID lives in
 *      meta/canaryDraft (self-seeded with the rejected test report PVD2026-87687, a Pothole). This
 *      validates the live Step-3 form on a real record with zero new drafts.
 *  (b) Opportunistic (recordControls, from submitOne): every REAL submission already dumped its
 *      Step-3 controls (SubmitResult.controls); we snapshot them to meta/controls_<category> and diff
 *      against the committed golden right there, emitting canary.drift immediately on change. Case
 *      types nobody has filed yet get no live check — their goldens stay sim/addendum until one lands.
 */

/** Seed for meta/canaryDraft: rejected test report 3vaiQigIhKHykhxIA-Yp2g → PVD2026-87687 (Pothole). */
const CANARY_DRAFT: CanaryDraftMeta = { entityId: '6892301e-939e-f111-a3d0-001dd8111525', category: 'pothole' };
interface CanaryDraftMeta { entityId: string; category: string }

export function isDriftCanaryEnabled(env: Env): boolean {
  const v = (env as unknown as { DRIFT_CANARY_ENABLED?: string }).DRIFT_CANARY_ENABLED;
  return v === '1' || v === 'true';
}

/**
 * Snapshot a fresh Step-3 control dump for one category to meta/controls_<category> and diff it
 * against the committed golden; emit canary.drift (+ alert + health) on any field-level change.
 * Shared by the nightly designated-draft re-dump and the opportunistic per-submission check.
 */
export async function recordControls(
  store: Store,
  mailer: Mailer,
  category: string,
  rawControls: PortalControl[],
  source: string,
  goldens: Record<string, GoldenSnapshot> = GOLDEN_CONTROLS,
): Promise<{ drift: boolean; delta?: DriftDelta; minted?: boolean }> {
  const controls = normalizeControls(rawControls);
  const eff = await getEffectiveGolden(store, category, goldens);
  // A stored live golden at an older schema captured a different control shape (e.g. no hidden controls
  // before GOLDEN_SCHEMA 2) — it is not comparable to this dump, so re-mint rather than diff across schemas.
  const staleSchema = !!eff && eff.source === 'live' && (eff.schema ?? 1) < GOLDEN_SCHEMA;

  // Two-tier goldens: never diff a LIVE dump against a SIM snapshot (or across schema versions). If the
  // effective baseline is the committed sim golden, nothing, or an older schema, MINT this dump as the
  // live baseline — no drift, no alert.
  if (!eff || eff.source === 'sim' || staleSchema) {
    await writeLiveGolden(store, category, controls);
    await store.setMeta(`controls_${category}`, { at: new Date().toISOString(), source, controls, drifted: false }).catch(() => {});
    const priorNote = staleSchema ? `schema ${eff?.schema ?? 1}→${GOLDEN_SCHEMA}` : `prior baseline: ${eff?.source ?? 'none'}`;
    await logEvent(store, { level: 'info', kind: 'canary.golden_minted', msg: `Minted live golden for ${category} from ${source} (${controls.length} controls; ${priorNote})`, data: { category, source, priorSource: eff?.source ?? null, priorSchema: eff?.schema ?? null, schema: GOLDEN_SCHEMA, remintReason: staleSchema ? 'schema' : 'baseline', controls } });
    return { drift: false, minted: true };
  }

  // Live-vs-live diff.
  const delta = diffControls(eff.controls, controls);
  const drift = hasDrift(delta);
  await store.setMeta(`controls_${category}`, { at: new Date().toISOString(), source, controls, drifted: drift }).catch(() => {});
  if (!drift) return { drift: false };

  const summary = summarizeDrift(category, delta);
  await logEvent(store, { level: 'error', kind: 'canary.drift', msg: `Step-3 controls drifted — ${summary}`, data: { category, source, goldenSource: eff.source, fieldCount: driftFieldCount(delta), delta } });
  await mailer.alert('Portal control drift', `<p>Step-3 controls changed for <b>${escHtml(category)}</b> (${escHtml(source)}) since the golden was captured.</p><p>${escHtml(summary)}</p>`).catch(() => {});
  await markError(store, 'canary', `control drift (${category}): ${summary}`);
  return { drift: true, delta };
}

export interface DriftCanaryDeps {
  store: Store;
  mailer: Mailer;
  portal: Portal;               // reuse the already-open, logged-in portal from runDaily
  goldens?: Record<string, GoldenSnapshot>;
}

/**
 * Nightly path (a): resume the designated canary record (meta/canaryDraft, self-seeding) via
 * Edit-Request, re-dump its Step-3 controls WITHOUT submitting, and diff vs its golden. Non-mutating:
 * no new draft, no Submit. Skips (warn, not error) if the record can't be resumed to Step 3.
 */
export async function runDriftCanary(env: Env, deps: DriftCanaryDeps): Promise<{ checked: boolean; drift: boolean }> {
  const { store, mailer, portal } = deps;
  const goldens = deps.goldens ?? GOLDEN_CONTROLS;

  let meta = await store.getMeta<CanaryDraftMeta>('canaryDraft').catch(() => null);
  if (!meta?.entityId) {
    meta = { entityId: CANARY_DRAFT.entityId, category: CANARY_DRAFT.category };
    await store.setMeta('canaryDraft', { ...meta, seededAt: new Date().toISOString() }).catch(() => {});
  }

  let raw: PortalControl[] | null;
  try {
    raw = await portal.resumeAndDumpControls(meta.entityId);
  } catch (e) {
    await logEvent(store, { level: 'warn', kind: 'canary.drift_skipped', msg: `Canary-draft re-dump failed: ${e instanceof Error ? e.message : String(e)}`, data: { entityId: meta.entityId } });
    return { checked: false, drift: false };
  }
  if (!raw) {
    await logEvent(store, { level: 'warn', kind: 'canary.drift_skipped', msg: `Canary draft ${meta.entityId} could not be resumed to Step 3`, data: { entityId: meta.entityId } });
    return { checked: false, drift: false };
  }

  const { drift } = await recordControls(store, mailer, meta.category, raw, 'canary-draft', goldens);
  if (!drift) await markOk(store, 'canary', `drift canary: ${meta.category} draft re-dumped, no drift`);
  console.log(`[daily] drift canary: ${meta.category} draft checked, drift=${drift}`);
  return { checked: true, drift };
}

// ── helpers ─────────────────────────────────────────────────────────────────────────

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ── Case-type census (daily, zero-draft) ─────────────────────────────────────────────────────────
export interface CaseTypeMeta { at: string; count: number; types: CaseType[] }

export async function runCaseTypeCensus(deps: { store: Store; mailer: Mailer; portal: Portal }): Promise<{ changed: boolean; count: number }> {
  const { store, mailer, portal } = deps;
  const live = await portal.listCaseTypes();
  const prev = await store.getMeta<CaseTypeMeta>('caseTypes').catch(() => null);
  assertCaseTypeListComplete(live.length, prev?.count ?? null); // never roll the snapshot forward on a partial read
  const delta = diffCaseTypes(prev?.types ?? null, live);
  const changed = caseTypesChanged(delta);
  const summary = summarizeCaseTypes(delta);
  await store.setMeta('caseTypes', { at: new Date().toISOString(), count: live.length, types: live } satisfies CaseTypeMeta).catch(() => {});
  if (!prev) {
    await logEvent(store, { level: 'info', kind: 'canary.casetypes_baseline', msg: `Case-type census baseline: ${live.length} types (${summary})`, data: { count: live.length, registryMissing: delta.registryMissing, registryRenamed: delta.registryRenamed } });
    if (delta.registryMissing.length || delta.registryRenamed.length) {
      await mailer.alert('Portal case types', `<p>First census: <b>${live.length}</b> types. Registry drift:</p>${caseTypesHtml(delta, escHtml)}`).catch(() => {});
    }
    return { changed: false, count: live.length };
  }
  if (changed) {
    await logEvent(store, { level: 'warn', kind: 'canary.casetypes', msg: `Portal case types changed — ${summary}`, data: { count: live.length, delta } });
    await mailer.alert('Portal case types changed', `<p>The city's case-type list changed since ${escHtml(prev.at.slice(0, 10))}: <b>${escHtml(summary)}</b> (${live.length} types now).</p>${caseTypesHtml(delta, escHtml)}`).catch(() => {});
  } else {
    console.log(`[daily] case-type census: ${live.length} types, no change (${summary})`);
  }
  return { changed, count: live.length };
}
