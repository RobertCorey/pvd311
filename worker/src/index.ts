/**
 * PVD311 Worker — entry point.
 *
 * Cron triggers (wrangler.toml [triggers]):
 *   every minute  → runTick    (submit one pending report, with reaper + HITL gate); every 5th also sends combined mail (mailqueue.ts) and news emails (promo.ts)
 *   every 30 min  → runWatcher  (diff My Requests vs submitted reports), then runCityCases (public-feed record, plain HTTP)
 *   daily 11:00Z  → runDaily    (digest + selector canary; 11:00 UTC = 06:00 EST / 07:00 EDT — crons are UTC-only)
 *
 * HTTP:
 *   GET /healthz                         → { ok, paused, pending, awaiting, locked, processing, deployHold }
 *   POST /api/deploy-hold?seconds=N (x-canary-token) → hold new submissions N s (0 = release) for a deploy; returns engine busy state
 *   GET /canary            (x-canary-token) → portal.canary()  (read-only, zero-draft)
 *   GET /admin/controls?entityId=[&page=1] (x-canary-token) → an existing record's Step-3 controls + options; page=1 adds validators/scripts/form HTML (read-only)
 *   GET /api/status        (x-canary-token) → engine state + status counts
 *   GET /hitl/approve/:id/:exp/:sig      → verify HMAC + expiry, approve, tiny HTML page
 *   GET|POST /unsubscribe/:uid/:sig     → stop news and event emails (promo.ts)
 *   GET /hitl/reject/:id/:exp/:sig       → verify HMAC + expiry, reject, tiny HTML page
 */
import type { Env } from './contracts.js';
import { hitlBaseUrl, runTick, runWatcher, runDaily, runCityCases, type EngineState } from './engine.js';
import { deployHoldActive } from './deployhold.js';
import { createStore, createAuthStore } from './firestore.js';
import { createPortal } from './portal.js';
import { handleApi } from './api.js';
import { signAction, timingSafeEqualHex, createMailer } from './email.js';
import { approve, reject, sendReviews } from './hitl.js';
import { flushMailQueue } from './mailqueue.js';
import { relayEmail } from './relay.js';
import { syncEmailLog } from './adminapi.js';
import { handleResendWebhook } from './emaillog.js';
import { logEvent } from './health.js';
import { sendStormOpen } from './stormopen.js';
import { handleUnsubscribe, sendPromos } from './promo.js';

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    switch (controller.cron) {
      case '* * * * *':
        ctx.waitUntil(sendStormOpen(env, createStore(env)).catch((e) => console.error('[stormopen]', e)));
        if (new Date(controller.scheduledTime).getUTCMinutes() % 5 === 0) {
          ctx.waitUntil(sendCombinedMail(env).catch((e) => console.error('[mailqueue]', e)));
          ctx.waitUntil(sendPromos(env, createStore(env), createMailer(env)).catch((e) => console.error('[promo]', e)));
        }
        await runTick(env, ctx);
        break;
      case '*/30 * * * *':
      case '0 */6 * * *':
        ctx.waitUntil(runWatcher(env).finally(() => runCityCases(env)));
        break;
      case '0 11 * * *':
        ctx.waitUntil(runDaily(env));
        break;
      default:
        // Unknown schedule — run the submit tick as the safe default.
        await runTick(env, ctx);
    }
  },

  /** Cloudflare Email Routing → cases@fixmypvd.org (the portal account's contact address). See relay.ts. */
  async email(message: ForwardableEmailMessage, env: Env, _ctx: ExecutionContext): Promise<void> {
    const store = createStore(env);
    const outcome = await relayEmail(message, env, { store, mailer: createMailer(env) });
    console.log(`[email] ${message.from} → ${message.to}: ${outcome ? outcome.kind : 'failed'}`);
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Public app API (the client's only backend)
    const apiResp = await handleApi(request, env, { store: createStore(env) });
    if (apiResp) return apiResp;

    const unsubscribed = await handleUnsubscribe(request, env, createStore(env));
    if (unsubscribed) return unsubscribed;

    // Admin: run the watcher / daily jobs on demand (token-gated)
    if ((url.pathname === '/admin/watch' || url.pathname === '/admin/daily') && request.method === 'POST') {
      if (request.headers.get('x-canary-token') !== env.CANARY_TOKEN) return new Response('unauthorized', { status: 401 });
      const t0 = Date.now();
      try {
        if (url.pathname === '/admin/watch') await runWatcher(env).finally(() => runCityCases(env)); else await runDaily(env);
        return Response.json({ ok: true, ms: Date.now() - t0 });
      } catch (e) { return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 }, { status: 500 }); }
    }

    // Admin: read an existing record's Step-3 controls (with every dropdown's options). Read-only: the drift
    // canary's Edit-Request → Next → Next path — no new draft, Submit never clicked.
    if (url.pathname === '/admin/controls') {
      if (request.headers.get('x-canary-token') !== env.CANARY_TOKEN) return new Response('unauthorized', { status: 401 });
      const entityId = url.searchParams.get('entityId');
      if (!entityId || !/^[0-9a-f-]{36}$/i.test(entityId)) return Response.json({ error: 'entityId (GUID) required' }, { status: 400 });
      const portal = createPortal(env, { auth: createAuthStore(createStore(env)) });
      try {
        await portal.launch();
        // ?page=1 adds the page's own validators + scripts + form HTML (which questions are required, and when).
        const dump = url.searchParams.get('page') === '1'
          ? await portal.inspectStep3Page(entityId)
          : await portal.resumeAndDumpControls(entityId).then((controls) => (controls ? { controls } : null));
        return Response.json(dump ? { ok: true, ...dump } : { ok: false, error: 'could not resume the record to Step 3' }, { status: dump ? 200 : 502 });
      } catch (e) {
        return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
      } finally {
        await portal.close().catch(() => {});
      }
    }

    // Admin: the portal account's profile — read the form, or set the contact email (token-gated; see relay.ts).
    if (url.pathname === '/admin/portal/profile') {
      if (request.headers.get('x-canary-token') !== env.CANARY_TOKEN) return new Response('unauthorized', { status: 401 });
      const store = createStore(env);
      const portal = createPortal(env, { auth: createAuthStore(store) });
      try {
        await portal.launch();
        if (request.method === 'POST') {
          const body = (await request.json().catch(() => ({}))) as { email?: string; firstname?: string; lastname?: string; confirmEmail?: boolean };
          if (body.confirmEmail) return Response.json(await portal.confirmProfileEmail());
          if (!body.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) return Response.json({ error: 'email required' }, { status: 400 });
          const result = await portal.setProfile({ email: body.email, firstname: body.firstname, lastname: body.lastname });
          await logEvent(store, { level: result.ok ? 'info' : 'warn', kind: 'portal.profile_email', msg: `Portal contact email ${result.before ?? '?'} → ${result.after ?? '?'}${result.ok ? '' : ' (FAILED)'}`, data: result });
          return Response.json(result, { status: result.ok ? 200 : 500 });
        }
        return Response.json(await portal.readProfile());
      } catch (e) {
        return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
      } finally {
        await portal.close().catch(() => {});
      }
    }

    // Resend delivery events (svix-signed) → the email log's delivery state.
    if (url.pathname === '/hooks/resend' && request.method === 'POST') return handleResendWebhook(request, env, createStore(env));

    // Ops: one full email-log sync (Resend's sent mail + stored city mail → emails/*). Writes only our own log.
    if (url.pathname === '/admin/emails/sync' && request.method === 'POST') {
      if (request.headers.get('x-canary-token') !== env.CANARY_TOKEN) return new Response('unauthorized', { status: 401 });
      return Response.json(await syncEmailLog(env, createStore(env)));
    }

    if (url.pathname === '/healthz') {
      const store = createStore(env);
      const [state, pending, awaiting, processing] = await Promise.all([
        store.getMeta<EngineState>('engine').catch(() => null),
        store.countByStatus('pending').catch(() => -1),
        store.countByStatus('awaiting_review').catch(() => -1),
        store.countByStatus('processing').catch(() => -1),
      ]);
      // locked/processing/deployHold let the deploy guard (scripts/deploy-guard.mjs) see an in-flight submission.
      const now = Date.now();
      return Response.json({ ok: true, paused: !!state?.paused, pending, awaiting, processing,
        locked: !!(state?.lock && state.lock.until > now), deployHold: deployHoldActive(state, now) });
    }

    if (url.pathname === '/api/deploy-hold' && request.method === 'POST') {
      if (request.headers.get('x-canary-token') !== env.CANARY_TOKEN) return new Response('unauthorized', { status: 401 });
      const store = createStore(env);
      const seconds = Math.max(0, Math.min(900, Number(url.searchParams.get('seconds') ?? 300) || 0));
      const now = Date.now();
      await store.setMeta('engine', { deployHoldUntil: seconds ? now + seconds * 1000 : null });
      const [state, processing] = await Promise.all([
        store.getMeta<EngineState>('engine').catch(() => null),
        store.countByStatus('processing').catch(() => -1),
      ]);
      return Response.json({ ok: true, deployHoldUntil: state?.deployHoldUntil ?? null, processing,
        locked: !!(state?.lock && state.lock.until > now) });
    }

    if (url.pathname === '/canary') {
      if (request.headers.get('x-canary-token') !== env.CANARY_TOKEN) return new Response('unauthorized', { status: 401 });
      const store = createStore(env);
      const auth = createAuthStore(store);
      const portal = createPortal(env, { auth });
      try {
        await portal.launch();
        const report = await portal.canary();
        return Response.json(report, { status: report.ok ? 200 : 500 });
      } catch (e) {
        return Response.json({ ok: false, missing: [], notes: [], error: e instanceof Error ? e.message : String(e) }, { status: 500 });
      } finally {
        await portal.close().catch(() => {});
      }
    }

    if (url.pathname === '/api/status') {
      if (request.headers.get('x-canary-token') !== env.CANARY_TOKEN) return new Response('unauthorized', { status: 401 });
      const store = createStore(env);
      const [state, submitted, pending, awaiting, failed, processing, rejected] = await Promise.all([
        store.getMeta<EngineState>('engine').catch(() => null),
        store.countByStatus('submitted').catch(() => -1),
        store.countByStatus('pending').catch(() => -1),
        store.countByStatus('awaiting_review').catch(() => -1),
        store.countByStatus('failed').catch(() => -1),
        store.countByStatus('processing').catch(() => -1),
        store.countByStatus('rejected').catch(() => -1),
      ]);
      const oneHourAgo = Date.now() - 60 * 60_000;
      return Response.json({
        engine: {
          paused: !!state?.paused,
          consecutiveFailures: state?.consecutiveFailures ?? 0,
          submissionsThisHour: (state?.submissionTimestamps ?? []).filter((t) => t > oneHourAgo).length,
          lastSubmissionTime: state?.lastSubmissionTime ? new Date(state.lastSubmissionTime).toISOString() : null,
          locked: !!(state?.lock && state.lock.until > Date.now()),
        },
        counts: { submitted, pending, awaiting_review: awaiting, failed, processing, rejected },
      });
    }

    const hitlPath = url.pathname.match(/^\/hitl\/(approve|reject)\/([^/]+)\/(\d{1,12})\/([0-9a-f]{64})\/?$/);
    if (hitlPath) {
      const action = hitlPath[1] as 'approve' | 'reject';
      const id = decodeURIComponent(hitlPath[2]);
      const exp = Number(hitlPath[3]);
      const sig = hitlPath[4];
      if (exp * 1000 < Date.now()) return htmlPage('Link expired', 'This approval link has expired. Use the admin page instead.', 410);
      const expected = await signAction(env.HITL_SECRET, action, id, exp);
      if (!timingSafeEqualHex(sig, expected)) return htmlPage('Invalid link', 'This approval link is invalid.', 401);
      const store = createStore(env);
      try {
        if (action === 'approve') {
          const rep = await store.fetchReport(id);
          // The email shows the words as they were when it was sent; a later edit has to be read in /admin.
          if (rep?.editedAt && rep.review?.requestedAt && rep.editedAt > rep.review.requestedAt) {
            return htmlPage('Changed since this email', 'The reporter edited this report after the email was sent. Open it in /admin to read and approve it.', 409);
          }
          if (rep && rep.status !== 'awaiting_review' && rep.status !== 'pending') return htmlPage('Nothing to approve', `This report is already ${rep.status}.`, 409);
          await approve(store, id, 'email');
          return htmlPage('Approved', 'Approved — will submit on the next tick.');
        }
        await reject(store, id, 'email', { mailer: createMailer(env), env });
        return htmlPage('Rejected', 'Rejected — this report will not be submitted.');
      } catch (e) {
        return htmlPage('Error', `Could not record the decision: ${e instanceof Error ? e.message : String(e)}`, 500);
      }
    }

    return new Response('pvd311-worker', { status: 200 });
  },
} satisfies ExportedHandler<Env>;

/** Emails held back so that several updates go out as one (mailqueue.ts). */
async function sendCombinedMail(env: Env): Promise<void> {
  const store = createStore(env), mailer = createMailer(env);
  await flushMailQueue(env, store, mailer, (reports) => sendReviews(mailer, env, reports, hitlBaseUrl(env)));
}

function htmlPage(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>${esc(title)}</title>`
    + `<div style="font-family:system-ui,sans-serif;max-width:32rem;margin:16vh auto;padding:0 1.25rem;text-align:center">`
    + `<h1 style="font-size:1.4rem">${esc(title)}</h1><p style="color:#444;font-size:1.05rem">${esc(body)}</p></div>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
