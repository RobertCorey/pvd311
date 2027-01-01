import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { EXTRA_QUESTIONS, GROUPS, byKey, catchAllFor, facetLabel, groupRows, inSeason, lastCategory, rememberCategory, rowFor, rowLabel, searchTypes, shortLabel, type GroupKey } from '../lib/categories';
import { compressImage, decodeImage, forwardGeocode, inProvidence, readExifGps, reverseGeocode } from '../lib/geo';
import { getNearby, intake, submitReport } from '../api/client';
import { ensureGuest, signOut, signedIn, useSession } from '../lib/auth';
import { track } from '../lib/analytics';
import { useLocation } from 'react-router-dom';
import { draftStore, sentDrafts, type Draft } from '../lib/draft';
import { ApiError, type IntakeResult, type NearbyItem, type Quota, type ReportSubmission } from '../api/types';
import { getMe } from '../api/me';
import { flushOutbox, isOutboxPaused, outbox, resumeOutbox, retryIn } from '../lib/outbox';
import { BRAND } from '../brand';
import { useI18n, useT } from '../i18n';
import CategoryIcon from '../components/CategoryIcon';
import HomeWeekStrip from '../components/HomeWeekStrip';
import StormBanner from '../components/StormBanner';
import WalkCard from '../components/WalkCard';
import SavedAddresses from '../components/SavedAddresses';
import './Report.css';

const MapView = lazy(() => import('../components/MapView'));

const SignInGate = lazy(() => import('../components/SignInGate'));

type Loc = { lat: number; lng: number } | null;

// Description cap (#12): hard max, plus the point where the live counter appears.
const DESC_MAX = 2000;
const DESC_COUNTER_AT = 1800;

// Client-side emergency keyword check (#13) — independent of the AI intake result.
// Short and precise: whole-word matches (so "firehouse"/"armario" don't hit), and
// "fire" is excluded before the common civic non-emergencies (hydrant, lane, …).
const EMERGENCY_RE = /\b(fuego|incendio|injured|herid[oa]s?|unconscious|inconsciente|bleeding|sangrando|gunshot|guns?|armas?)\b|\bgas leak\b|\bfuga de gas\b|\bescape de gas\b|someone('?s| is) hurt|alguien (est[aá] )?herid[oa]|hay un herid[oa]/i;
const FIRE_RE = /\bfire\b(?!\s+(hydrant|lane|escape|station|department|dept|truck|alarm|extinguisher))/i;
function isEmergencyText(text: string): boolean {
  const s = text.toLowerCase();
  return FIRE_RE.test(s) || EMERGENCY_RE.test(s);
}


/** Types the city mostly closes by telling the reporter to call police (public feed Oct 9–30 2026: parking 7 of 13 closes,
 *  noise 4 of 6 said "Instructed to call PPD Non-Emergency Line"). Filing still works; the notice just says so up front. */
const PPD_FIRST = new Set(['parking', 'noise']);
const PPD_PHONE = '401-272-3121';

export default function Report() {
  const navigate = useNavigate();
  const location = useLocation();
  const t = useT();
  const { lang } = useI18n();
  const session = useSession();

  // --- Phase A: category (browse-then-disambiguate: group → object row → facet question; or search) ---
  // Group, object and category live in the URL (?g=<group>, ?o=<object>, ?c=<key>) so the phone's Back button walks
  // facet question → rows → groups instead of leaving the app; compose state stays in memory.
  const [params, setParams] = useSearchParams();
  const category = params.get('c');
  const groupParam = params.get('g') as GroupKey | null;
  const objectParam = params.get('o');
  const setCategory = useCallback((key: string | null, opts?: { replace?: boolean }) => {
    setParams((prev) => { const n = new URLSearchParams(prev); if (key) n.set('c', key); else n.delete('c'); n.delete('g'); n.delete('o'); return n; }, { replace: opts?.replace });
  }, [setParams]);
  const setGroup = useCallback((g: GroupKey | null) => {
    setParams((prev) => { const n = new URLSearchParams(prev); if (g) n.set('g', g); else n.delete('g'); n.delete('o'); return n; }, { replace: !g });
  }, [setParams]);
  const setObject = useCallback((o: string | null) => {
    setParams((prev) => { const n = new URLSearchParams(prev); if (o) n.set('o', o); else n.delete('o'); return n; }, { replace: !o });
  }, [setParams]);
  const openGroup = groupParam && groupParam !== 'other' && GROUPS.some((g) => g.key === groupParam) ? groupParam : null;
  const rows = useMemo(() => (openGroup ? groupRows(openGroup) : []), [openGroup]);
  const openRow = useMemo(() => (objectParam ? rowFor(objectParam) : null), [objectParam]);
  const [query, setQuery] = useState('');
  const hits = useMemo(() => searchTypes(query, t), [query, t]);
  // One "Last used" chip for repeat reporters; nothing else above the grid (Rob, 2026-10-01: the entry point was
  // crowded — subheader, trust paragraph and seasonal chips cut so the tiles start above the fold).
  const last = useMemo(() => { const c = byKey(lastCategory()); return c && inSeason(c) ? c : null; }, []);
  const cat = byKey(category);

  // --- photo ---
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoHasGps, setPhotoHasGps] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [compressing, setCompressing] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);

  // --- location ---
  const [address, setAddress] = useState('');
  const [loc, setLoc] = useState<Loc>(null);
  const [locMsg, setLocMsg] = useState<string>('');
  const [outside, setOutside] = useState(false);
  // Inline feedback for the typed-address path (geocode missed / landed outside),
  // re-evaluated on every blur against the current address.
  const [addrFeedback, setAddrFeedback] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const geocodedFor = useRef<string | null>(null);

  // --- details ---
  const [extra, setExtra] = useState<Record<string, string>>({});
  const [description, setDescription] = useState('');
  const [intakeRes, setIntakeRes] = useState<IntakeResult | null>(null);
  const [intakeBusy, setIntakeBusy] = useState(false);
  const [wordingApplied, setWordingApplied] = useState<string | null>(null); // original text when applied
  const intakeKey = useRef<string | null>(null);

  // --- dedupe (spec §3.4): once a location is known, ask for similar reports nearby ---
  const [nearby, setNearby] = useState<NearbyItem[]>([]);
  const [nearbyDismissed, setNearbyDismissed] = useState(false);
  const nearbyKey = useRef<string | null>(null);
  useEffect(() => {
    if (!loc || !category) { setNearby([]); return; }
    const key = `${category}:${loc.lat.toFixed(4)}:${loc.lng.toFixed(4)}`;
    if (key === nearbyKey.current) return;
    nearbyKey.current = key;
    let cancelled = false;
    getNearby(loc.lat, loc.lng, category, 75).then((r) => { if (!cancelled) { setNearby(r.items); setNearbyDismissed(false); } });
    return () => { cancelled = true; };
  }, [loc, category]);

  // --- submit ---
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);

  // --- reporter quota (docs/quota.md): the server is the authority; we only display it ---
  const [quota, setQuota] = useState<Quota | null>(null);
  const [ipLimited, setIpLimited] = useState(false); // 429 reason 'ip' (shared-network backstop)
  useEffect(() => {
    if (!session) { setQuota(null); return; }
    let live = true;
    getMe().then((m) => { if (live) setQuota(m.quota ?? null); }).catch(() => { /* offline / older Worker: stay silent */ });
    return () => { live = false; };
  }, [session]);
  const quotaOut: 'week' | 'day' | 'ip' | null = quota && quota.weekUsed >= quota.weekLimit ? 'week'
    : quota && quota.dayUsed >= quota.dayLimit ? 'day'
    : ipLimited ? 'ip' : null;
  const dayLeft = quota ? quota.dayLimit - quota.dayUsed : Infinity;
  const weekLeft = quota ? quota.weekLimit - quota.weekUsed : Infinity;
  const left = Math.min(dayLeft, weekLeft);
  // Silent at 3+ left; one quiet line at 1–2 (naming whichever limit runs out first).
  const quotaLine = quotaOut || !(left >= 1 && left <= 2) ? null
    : weekLeft < dayLeft ? t(left === 1 ? 'report.quota.leftWeekOne' : 'report.quota.leftWeek', { n: left })
    : t(left === 1 ? 'report.quota.leftTodayOne' : 'report.quota.leftToday', { n: left });

  // Idempotency key for this draft: a retried submit (timeout, flaky network) can't file twice.
  const draftId = useRef<string>(crypto.randomUUID());
  const keepId = useRef(false); // the draft came with its key (a problem from /storm): changing its type is still the same report

  // --- sign-in gate (accounts are required to SEND; composing stays open) ---
  const [gated, setGated] = useState(false);
  const [resumeSend, setResumeSend] = useState(false);
  const [draftUnsaved, setDraftUnsaved] = useState(false);
  const [restored, setRestored] = useState(false); // reload restored an autosaved draft (#11)
  const [parked, setParked] = useState<Draft | null>(null); // Send was tapped, sign-in never finished: offered on the grid
  const hydratedRef = useRef(false);
  const restoreDraft = useCallback(async (d: Draft, resume: boolean) => {
    // Copy the photo out of IndexedDB into memory first. On WebKit (iOS Safari) a Blob read from IDB stays
    // backed by the stored record, and the compose autosave below rewrites that record
    // ~800 ms later — after which that Blob can be unreadable and Send fails with a bare TypeError ("Load failed").
    // Lost report 2026-10-20. Unreadable already → drop it; the photo step re-asks.
    const photoBytes = d.photo ? await d.photo.arrayBuffer().catch(() => null) : null;
    if (d.clientId) { draftId.current = d.clientId; keepId.current = true; }
    setCategory(d.category, { replace: true }); setAddress(d.address); setLoc(d.lat != null && d.lng != null ? { lat: d.lat, lng: d.lng } : null);
    setExtra(d.extra); setDescription(d.description);
    if (d.descriptionOriginal != null) setWordingApplied(d.descriptionOriginal);
    if (d.photo && photoBytes) { const f = new File([photoBytes], 'photo.jpg', { type: d.photo.type || 'image/jpeg' }); setPhoto(f); setPhotoUrl(URL.createObjectURL(f)); }
    geocodedFor.current = d.address;
    // They had tapped Send and were signing in when the page went away (reading the code in the mail app): open the
    // sign-in card again, at the code. Signed in by now → they just tap Send once more (no auto-submit: intent).
    if (d.reason === 'sign_in' && !signedIn()) setGated(true);
    else if (resume || d.reason === 'sign_in') setResumeSend(true);
    else setRestored(true); // reload: tell the user we brought their draft back
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    const q = new URLSearchParams(location.search);
    // "Report something here" on the map (lib/streetMap reportHref): the place comes filled in — its address, or the
    // nearest one for a point without.
    const at = { lat: Number(q.get('lat')), lng: Number(q.get('lng')) };
    if (q.get('lat') && q.get('lng') && inProvidence(at.lat, at.lng)) {
      const label = q.get('q')?.trim() ?? '';
      setLoc(at);
      if (label) { setAddress(label); geocodedFor.current = label; }
      else reverseGeocode(at.lat, at.lng).then((l) => { if (l) { setAddress(l); geocodedFor.current = l; } }).catch(() => {});
    }
    const resume = q.has('resume');
    const composing = !!q.get('c');
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const isReload = nav?.type === 'reload';
    // Restore on the sign-in round trip (email link → /account → '/?resume=1'), on an accidental reload mid-compose
    // (?c= still in the URL), and on any way back to a report that was waiting for its sign-in: a phone that dropped the
    // page, or Back from a sign-in page that led nowhere. On the bare grid that report is offered, not opened.
    // Any other entry — a fresh visit, or a reload of the bare grid — starts clean and drops the draft.
    void draftStore.load().then((d) => {
      if (!d) return;
      const waiting = d.reason === 'sign_in';
      if (resume || (composing && (isReload || (waiting && d.category === q.get('c'))))) return restoreDraft(d, resume);
      if (waiting && !composing) setParked(d);
      else if (!waiting) void draftStore.clear();
    });
  }, [restoreDraft]);
  // Autosave the in-progress report while composing, so an accidental reload doesn't
  // lose it (#11) — photo included (already compressed to ≤300 KB). Stops while gated/queued so it can't clobber the sign-in
  // park (which keeps the photo) or resurrect an already-queued report.
  useEffect(() => {
    if (!cat || gated || queued) return;
    const hasContent = !!photo || address.trim() !== '' || description.trim() !== '' || Object.keys(extra).length > 0;
    if (!hasContent) return;
    const delay = (window as unknown as { __DRAFT_AUTOSAVE_MS__?: number }).__DRAFT_AUTOSAVE_MS__ ?? 800;
    const id = window.setTimeout(() => {
      void draftStore.save({
        category: cat.key, address: address.trim(), lat: loc?.lat ?? null, lng: loc?.lng ?? null,
        extra, description, descriptionOriginal: wordingApplied, photo, clientId: draftId.current, reason: 'autosave',
      });
    }, delay);
    return () => window.clearTimeout(id);
  }, [cat, gated, queued, photo, address, loc, extra, description, wordingApplied]);
  useEffect(() => { if (session && gated) { setGated(false); if (!session.guest) setResumeSend(true); } }, [session, gated]);
  const closeGate = useCallback(() => { setGated(false); void draftStore.clear(); }, []);
  // Signed in on this page: the report is still a tap away from being sent, so say so.
  const signedInHere = useCallback(() => { setResumeSend(true); closeGate(); }, [closeGate]);

  // --- online state + offline outbox ---
  const [online, setOnline] = useState(() => navigator.onLine);
  const [pending, setPending] = useState(0);
  const [outboxNotice, setOutboxNotice] = useState<string | null>(null);
  // After a failed flush we stop until the next 'online' event / app open, so a
  // report the server keeps rejecting can't loop.
  const [flushPaused, setFlushPaused] = useState(false);
  // Set while the next saved report only has to wait (the gap between reports, a weak signal): it goes by itself then.
  const [waitMs, setWaitMs] = useState(0);
  useEffect(() => {
    if (!waitMs) return;
    const id = setTimeout(() => setWaitMs(0), waitMs);
    return () => clearTimeout(id);
  }, [waitMs]);
  const refreshPending = useCallback(() => outbox.pending().then((p) => setPending(p.length)).catch(() => {}), []);
  useEffect(() => { refreshPending(); }, [refreshPending]);
  useEffect(() => {
    if (!pending || !online || flushPaused || waitMs || isOutboxPaused() || !session) return; // signed out: stay queued
    // One queued item per pass; `pending` changing re-runs this for the next one. No cancellation flag: a report
    // that was sent must always get its notice, even when a dependency (the session object after a token
    // refresh) re-runs this effect mid-flush — a cancelled-guard would drop the "Sent a saved report" line in that
    // race. A concurrent re-run finds the outbox already empty and reports nothing. setState after unmount is a
    // no-op in React 18+.
    flushOutbox(async (r, clientId) => {
      await submitReport(r, clientId);
    }, 1).then(({ sent, failed, remaining, waitMs: wait }) => {
      if (wait) setWaitMs(wait);
      if (failed) setFlushPaused(true);
      setPending(remaining);
      if (sent) setOutboxNotice(t('report.outbox.sent'));
    }).catch(() => {});
  }, [pending, online, flushPaused, waitMs, session, t]);
  useEffect(() => {
    const onOnline = () => { setOnline(true); resumeOutbox(); setFlushPaused(false); refreshPending(); };
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline); window.addEventListener('offline', onOffline);
    return () => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); };
  }, [refreshPending]);

  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl); }, [photoUrl]);

  const pick = (key: string) => { track('select_category', { category: key }); setCategory(key); rememberCategory(key); setExtra({}); setQuery(''); if (!keepId.current) draftId.current = crypto.randomUUID(); window.scrollTo({ top: 0 }); };

  const onPhoto = useCallback(async (file: File | null) => {
    setPhotoError(null);
    setPhotoHasGps(false);
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    if (!file) { setPhoto(null); setPhotoUrl(null); return; }
    // Confirm it's a real image before accepting it (a renamed/other file is rejected).
    if (!(await decodeImage(file))) {
      setPhoto(null); setPhotoUrl(null); setPhotoError(t('report.photo.notImage'));
      return;
    }
    // Pull GPS from the ORIGINAL (compression strips EXIF) before re-encoding.
    let hasGps = false;
    try {
      const gps = await readExifGps(file);
      if (gps && inProvidence(gps.lat, gps.lng)) {
        hasGps = true;
        // A photo from somewhere else is another problem, not the one /storm handed over: it gets its own key.
        if (keepId.current && loc && Math.hypot((gps.lat - loc.lat) * 111_000, (gps.lng - loc.lng) * 83_000) > 60) { draftId.current = crypto.randomUUID(); keepId.current = false; }
        setPhotoHasGps(true);
        setLoc(gps); setOutside(false); setAddrFeedback(null);
        setLocMsg(t('report.location.foundInPhoto'));
        const label = await reverseGeocode(gps.lat, gps.lng).catch(() => null);
        if (label) { setAddress(label); geocodedFor.current = label; }
      } else if (gps) {
        setLocMsg(t('report.photo.outside'));
      } else if (!loc) {
        setLocMsg(t('report.photo.noExif'));
      }
    } catch { /* no EXIF */ }
    // Compress large files now, with a visible state, so the upload stays ≤300 KB
    // and EXIF rotation is baked into the pixels (the Worker stores the blob as-is).
    let out: Blob = file;
    if (file.size > 300 * 1024) {
      setCompressing(true);
      out = await compressImage(file).catch(() => file);
      setCompressing(false);
    }
    const finalFile = out instanceof File ? out : new File([out], 'photo.jpg', { type: 'image/jpeg' });
    setPhoto(finalFile);
    setPhotoUrl(URL.createObjectURL(finalFile));
    track('photo_added', { has_gps: hasGps });
  }, [photoUrl, loc, t]);

  const detect = useCallback(() => {
    if (!navigator.geolocation) { setLocMsg(t('report.location.unsupported')); return; }
    setDetecting(true); setLocMsg(t('report.location.finding'));
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const { latitude: lat, longitude: lng } = pos.coords;
      setDetecting(false); setAddrFeedback(null);
      if (!inProvidence(lat, lng)) { setOutside(true); setLoc(null); setLocMsg(t('report.location.youOutside')); return; }
      setLoc({ lat, lng }); setOutside(false); setLocMsg(t('report.location.found'));
      const label = await reverseGeocode(lat, lng).catch(() => null);
      if (label) { setAddress(label); geocodedFor.current = label; } else setLocMsg(t('report.location.addNearest'));
    }, () => { setDetecting(false); setLocMsg(t('report.location.denied')); }, { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 });
  }, [t]);

  const geocodeAddress = useCallback(async () => {
    const text = address.trim();
    if (!text || text === geocodedFor.current || photoHasGps) return;
    geocodedFor.current = text;
    try {
      const hit = await forwardGeocode(text);
      if (!hit) { setAddrFeedback(t('report.location.notFound')); setOutside(false); setLoc(null); return; }
      if (!inProvidence(hit.lat, hit.lng)) { setOutside(true); setLoc(null); setAddrFeedback(t('report.location.youOutside')); return; }
      setOutside(false); setLoc({ lat: hit.lat, lng: hit.lng }); setAddrFeedback(null);
    } catch { /* ignore */ }
  }, [address, photoHasGps, t]);

  // Draggable pin: the reporter corrects the spot; address follows (reverse geocode).
  const pinTimer = useRef<number | null>(null);
  const onPinMove = useCallback((lat: number, lng: number) => {
    setAddrFeedback(null);
    if (!inProvidence(lat, lng)) { setOutside(true); setLoc({ lat, lng }); setLocMsg(t('report.location.pinOutside')); return; }
    setOutside(false); setLoc({ lat, lng }); setLocMsg(t('report.location.pinMoved'));
    if (pinTimer.current) window.clearTimeout(pinTimer.current);
    pinTimer.current = window.setTimeout(async () => {
      const label = await reverseGeocode(lat, lng).catch(() => null);
      if (label) { setAddress(label); geocodedFor.current = label; }
    }, 400);
  }, [t]);

  // Intake (moderation + optional polish) after a pause in typing.
  useEffect(() => {
    const text = description.trim();
    if (!text || wordingApplied !== null) return;
    const key = JSON.stringify([category, text]);
    if (key === intakeKey.current) return;
    const timer = setTimeout(async () => {
      intakeKey.current = key;
      setIntakeBusy(true);
      const r = await intake({ category, description: text, address: address.trim(), extra, hasPhoto: !!photo });
      if (intakeKey.current === key) { setIntakeRes(r); setIntakeBusy(false); }
    }, 1200);
    return () => clearTimeout(timer);
  }, [description, category, address, extra, photo, wordingApplied]);

  const applyWording = () => {
    if (!intakeRes?.polishedDescription) return;
    if (wordingApplied === null) { setWordingApplied(description); setDescription(intakeRes.polishedDescription); }
    else { setDescription(wordingApplied); setWordingApplied(null); }
  };

  const emergency = !!intakeRes?.flags.includes('emergency');
  // Independent of the AI check: a client-side keyword scan (#13).
  const emergencyKeyword = useMemo(() => isEmergencyText(description), [description]);
  const photoRequired = cat ? cat.photoRequired : true;
  const needWords = !!cat?.describe && description.trim().length < 4;
  const canSubmit = !!cat && address.trim().length >= 3 && (!!photo || !photoRequired) && !needWords && !submitting && !outside && !quotaOut;
  // First unmet requirement, shown under the disabled Send so nobody sits on a grey button.
  const blockReason = !cat ? null
    : quotaOut === 'week' ? t('report.quota.outWeek', { limit: quota!.weekLimit })
    : quotaOut === 'day' ? t('report.quota.outDay', { limit: quota!.dayLimit })
    : quotaOut === 'ip' ? t('report.quota.outIp')
    : photoRequired && !photo ? t('report.block.photo')
    : address.trim().length < 3 ? t('report.block.address')
    : outside ? t('report.block.outside')
    : needWords ? t('report.block.words')
    : null;

  // Which requirement a tap on the grey Send hit (report_abandon's `blocked=`), as a stable key rather than copy.
  const blockKey = !cat ? '' : quotaOut ? `quota_${quotaOut}` : photoRequired && !photo ? 'photo' : address.trim().length < 3 ? 'address' : outside ? 'outside' : needWords ? 'words' : '';

  // report_abandon: a compose that ends (back to the grid, another route, tab closed) without Send or the sign-in gate —
  // with which parts were filled, so the Usage numbers say where people stop (27 of 34 who picked a type in Oct–Nov 2026
  // never reached Send). Counts and flags only, no text.
  const compose = useRef<{ key: string; at: number; done: boolean; blocked: string }>({ key: '', at: 0, done: true, blocked: '' });
  const latest = useRef({ photo: false, address: false, pin: false, desc: false, extra: 0 });
  latest.current = { photo: !!photo, address: address.trim().length >= 3, pin: !!loc, desc: description.trim().length > 0, extra: Object.values(extra).filter((v) => v.trim()).length };
  const endCompose = useCallback((how: string) => {
    const c = compose.current;
    if (c.done) return;
    c.done = true;
    const f = latest.current;
    track('report_abandon', { category: c.key, how, photo: +f.photo, address: +f.address, pin: +f.pin, desc: +f.desc, extra: f.extra, blocked: c.blocked || 'none', secs: Math.round((Date.now() - c.at) / 1000) });
  }, []);
  useEffect(() => {
    if (!cat) return;
    compose.current = { key: cat.key, at: Date.now(), done: gated, blocked: '' }; // gated: a restored report that Send was already tapped on
    return () => endCompose('closed'); // back to the grid, another type, or another route
  }, [cat?.key, endCompose]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const leave = () => endCompose('tab');
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, [endCompose]);

  /** Keep the report on the phone; the outbox effect above sends it. */
  async function saveForLater(report: ReportSubmission) {
    await outbox.add(report, draftId.current);
    sentDrafts.add(draftId.current); keepId.current = false;
    draftId.current = crypto.randomUUID();
    setPending((n) => n + 1);
    void draftStore.clear();
    setSubmitting(false); setQueued(true); window.scrollTo({ top: 0 });
    track('report_submitted', { category: report.category, has_photo: !!report.photo, queued: true });
  }

  /** They tapped Send, then "Send as a guest": that is the yes, so it goes. */
  const formRef = useRef<HTMLFormElement>(null);
  const sendAsGuest = useCallback(async () => { await ensureGuest(); formRef.current?.requestSubmit(); }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit || !cat) { if (blockKey) compose.current.blocked = blockKey; return; }
    compose.current.done = true; // Send tapped with everything in place: the gate/submit events take it from here
    const offline = !online || !navigator.onLine;
    if (!signedIn() && !offline) {
      // Park the whole draft (photo included) so the sign-in round trip loses nothing.
      const saved = await draftStore.save({
        category: cat.key, address: address.trim(), lat: loc?.lat ?? null, lng: loc?.lng ?? null, extra, description,
        descriptionOriginal: wordingApplied, photo: photo ?? null, clientId: draftId.current, reason: 'sign_in',
      });
      setDraftUnsaved(!saved);
      setGated(true);
      track('sign_in_gate_shown', { category: cat.key });
      return;
    }
    // Photos are decoded + compressed at selection, so the stored File is already
    // ≤300 KB and upright — send it as-is.
    const report: ReportSubmission = {
      category: cat.key, description: description.trim(), address: address.trim(),
      lat: loc?.lat ?? null, lng: loc?.lng ?? null, extra: Object.keys(extra).length ? extra : null,
      descriptionOriginal: wordingApplied !== null && wordingApplied.trim() !== description.trim() ? wordingApplied.trim() : undefined,
      intakeFlags: intakeRes?.flags.length ? intakeRes.flags : undefined, photo: photo ?? null,
    };
    setSubmitting(true); setError(null);
    try {
      if (offline) { await saveForLater(report); return; }
      const created = await submitReport(report, draftId.current);
      track('report_submitted', { category: cat.key, has_photo: !!photo, queued: false });
      void draftStore.clear();
      sentDrafts.add(draftId.current); keepId.current = false;
      draftId.current = crypto.randomUUID();
      navigate(`/r/${created.id}`, { state: { justSubmitted: true } });
    } catch (err) {
      // Too soon after the last one, or the signal dropped: keep it and send it by itself. The same clientId means a
      // report that did get through before the timeout is not filed twice.
      const wait = retryIn(err);
      if (wait !== null && await saveForLater(report).then(() => true, () => false)) { setWaitMs(wait); return; }
      setSubmitting(false);
      track('report_error', { code: err instanceof ApiError ? (err.code ?? String(err.status)) : ((err as Error)?.name ?? 'unknown') });
      if (err instanceof ApiError) {
        if (err.status === 401 || err.code === 'auth_required') {
          signOut();
          const saved = await draftStore.save({
            category: cat.key, address: address.trim(), lat: loc?.lat ?? null, lng: loc?.lng ?? null, extra, description,
            descriptionOriginal: wordingApplied, photo: photo ?? null, clientId: draftId.current, reason: 'sign_in',
          });
          setDraftUnsaved(!saved); setError(t('report.error.sessionExpired')); setGated(true);
          return;
        }
        if (err.code === 'rate_limited') {
          if (err.quota) setQuota(err.quota);
          if (err.reason === 'ip') setIpLimited(true);
          // day / week / ip → the submit bar shows the limit state (draft kept); a gap (or an older Worker) → the short wait message.
          if (err.reason !== 'day' && err.reason !== 'week' && err.reason !== 'ip') setError(err.retryAfterSec ? t('report.error.rateLimitedIn', { minutes: Math.max(1, Math.ceil(err.retryAfterSec / 60)) }) : t('report.error.rateLimited'));
        }
        else if (err.code === 'photo_unreadable') { setPhoto(null); setPhotoUrl(null); setError(t('report.error.photoUnreadable')); }
        else if (err.status === 400) setError(err.field ? t('report.error.field', { field: err.field }) : t('report.error.badRequest'));
        else setError(t('report.error.generic'));
      } else if ((err as Error)?.name === 'AbortError') setError(t('report.error.timeout'));
      else setError(t('report.error.generic'));
    }
  }

  // ---------- Queued (offline) ----------
  if (queued) {
    // Back online on this screen, the flush effect above sends the saved report from here: say so on this screen too
    // (the line used to render only on the form, so the screen kept saying "Saved on your phone" after it was sent).
    const allSent = outboxNotice != null && pending === 0;
    return (
      <section className="section queued" aria-live="polite">
        <div className="notice notice-ok"><strong>{t('report.queued.title')}</strong></div>
        {outboxNotice && <div className="notice notice-ok" role="status">{outboxNotice}</div>}
        {!allSent && <p>{t(session ? 'report.queued.auto' : 'report.queued.body', { name: BRAND.name })}</p>}
        <button type="button" className="btn btn-primary" onClick={() => window.location.assign('/')}>{t('report.queued.another')}</button>
      </section>
    );
  }

  // ---------- Phase A ----------
  if (!cat) {
    // Search: every reportable city type by our label, synonyms or the city's own name — the shortcut past browsing.
    const searchBox = (
        <div className="type-search">
          <label className="sr-only" htmlFor="type-search">{t('report.search.label')}</label>
          <input id="type-search" type="search" className="type-search-input" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t('report.search.placeholder')} autoComplete="off" enterKeyHint="search" />
        </div>
    );
    return (
      <section className="section">
        {outboxNotice && <div className="notice notice-ok" role="status">{outboxNotice}</div>}
        {pending > 0 && (
          <div className="card outbox-card" role="status">
            <p className="hint">{t(pending === 1 ? 'report.outbox.pending' : 'report.outbox.pendingPlural', { count: pending })}</p>
            {!session && (
              <>
                <p className="hint">{t('report.outbox.signInPending')}</p>
                <Link className="btn btn-ghost" to="/account?returnTo=%2F">{t('report.outbox.signIn')}</Link>
                <button type="button" className="btn btn-ghost" onClick={() => { void ensureGuest().catch(() => {}); }}>{t('gate.guest')}</button>
              </>
            )}
          </div>
        )}
        {parked && !openGroup && (
          <div className="card outbox-card" role="status">
            <p><strong>{t('report.parked.title')}</strong> {shortLabel(byKey(parked.category)?.key ?? parked.category, t)}{parked.address && `, ${parked.address}`}</p>
            <button type="button" className="btn btn-primary" onClick={() => { const d = parked; setParked(null); void restoreDraft(d, false); }}>{t('report.parked.go')}</button>
            <button type="button" className="btn btn-ghost" onClick={() => { void draftStore.clear().then(() => setParked(null)); }}>{t('report.parked.drop')}</button>
          </div>
        )}
        {/* The level-1 hero and the search box sit OUTSIDE the branch below so their DOM nodes persist across
            idle → results: a remount would blur the input and dismiss the phone keyboard mid-word. */}
        {!openGroup && <><StormBanner /><WalkCard /></>}
        {!openGroup && (
          <div className="home-hero home-hero--front">
            <img className="home-bird" src="/art/turkey.svg" alt="" width={72} height={54} />
            <h1>{t('report.whatsWrong')}</h1>
          </div>
        )}
        {searchBox}
        {query.trim().length >= 2 ? (
          <div className="type-results" aria-live="polite">
            {hits.length ? (
              <ul className="type-list" aria-label={t('report.search.results')}>
                {hits.map((c) => (
                  <li key={c.key}>
                    <button type="button" className="type-row type-row--text" data-category={c.key} onClick={() => pick(c.key)}>
                      <span className="type-text">
                        <span className="type-label">{shortLabel(c.key, t)}</span>
                        <span className="type-city">{c.cityName}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint type-none">{t('report.search.none')}</p>
            )}
            <button type="button" className="type-row type-row--unsure type-row--text" data-category="unsure" onClick={() => pick('unsure')}>
              <span className="type-text"><span className="type-label">{shortLabel('unsure', t)}</span><span className="type-city">{t('report.notSure.sub')}</span></span>
            </button>
          </div>
        ) : openRow && openGroup ? (
          <>
            {/* Level 3: the siblings differ by one facet — ask it as cards. */}
            <div className="home-hero home-hero--group">
              <button type="button" className="back-link" onClick={() => setObject(null)}>‹ {t(`group.${openGroup}`)}</button>
              <h1>{rowLabel(openRow, t)}</h1>
              <p className="hero-sub">{openRow.facetQ ? t(`facet.${openRow.facetQ}`) : t('report.pickIn')}</p>
            </div>
            <ul className="facet-list" aria-label={openRow.facetQ ? t(`facet.${openRow.facetQ}`) : rowLabel(openRow, t)}>
              {openRow.cats.map((c) => (
                <li key={c.key}>
                  <button type="button" className="facet-card" data-category={c.key} onClick={() => pick(c.key)}>
                    <span className="type-label">{facetLabel(c, t)}</span>
                    <span className="type-city">{c.cityName}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : openGroup ? (
          <>
            {/* Level 2: one text row per object; rows with siblings open the facet question. */}
            <div className="home-hero home-hero--group">
              <button type="button" className="back-link" onClick={() => setGroup(null)}>‹ {t('report.backToGroups')}</button>
              <h1>{t(`group.${openGroup}`)}</h1>
              <p className="hero-sub">{t('report.pickIn')}</p>
            </div>
            <ul className="type-list" aria-label={t(`group.${openGroup}`)}>
              {rows.map((r) => r.cats.length === 1 ? (
                <li key={r.key}>
                  <button type="button" className="type-row type-row--text" data-category={r.cats[0].key} onClick={() => pick(r.cats[0].key)}>
                    <span className="type-text">
                      <span className="type-label">{shortLabel(r.cats[0].key, t)}</span>
                      <span className="type-city">{r.cats[0].cityName}</span>
                    </span>
                    {r.cats[0].seasonal === 'winter' && <span className="cat-season">{t('report.seasonWinter')}</span>}
                  </button>
                </li>
              ) : (
                <li key={r.key}>
                  <button type="button" className="type-row type-row--text type-row--more" data-object={r.key} onClick={() => setObject(r.key)}>
                    <span className="type-text">
                      <span className="type-label">{rowLabel(r, t)}</span>
                      <span className="type-city">{t('report.options', { n: r.cats.length })}</span>
                    </span>
                    <span className="type-chevron" aria-hidden="true">›</span>
                  </button>
                </li>
              ))}
              <li>
                <button type="button" className="type-row type-row--unsure type-row--text" data-category={catchAllFor(openGroup)} onClick={() => pick(catchAllFor(openGroup))}>
                  <span className="type-text">
                    <span className="type-label">{t('report.otherIn', { group: t(`group.${openGroup}`) })}</span>
                    <span className="type-city">{byKey(catchAllFor(openGroup))?.cityName}</span>
                  </span>
                </button>
              </li>
            </ul>
          </>
        ) : (
          <>
            {/* Level 1: the group grid (the only level with icons) + the wide Not-sure tile. */}
            {last && (
              <div className="quick-row" role="group" aria-label={t('report.quick')}>
                <button type="button" className="quick-chip quick-chip--last" data-category={last.key} onClick={() => pick(last.key)}>
                  <span className="quick-icon" aria-hidden="true"><CategoryIcon k={last.key} size={22} /></span>
                  <span>{`${t('report.lastUsed')}: ${shortLabel(last.key, t)}`}</span>
                </button>
              </div>
            )}
            <div className="cat-grid" role="group" aria-label={t('report.whatsWrong')}>
              {GROUPS.map((g) => (
                <button key={g.key} type="button" className="cat-tile" data-group={g.key} onClick={() => setGroup(g.key)}>
                  <img className="cat-pic" src={`/art/${g.key}.svg`} alt="" width={204} height={82} />
                  <span className="cat-text">{t(`group.${g.key}`)}<span className="cat-sub">{t(`group.${g.key}.sub`)}</span></span>
                </button>
              ))}
              <button type="button" className="cat-tile cat-tile--wide" data-group="other" data-category="unsure" onClick={() => pick('unsure')}>
                <img className="cat-pic cat-pic--round" src="/art/other.svg" alt="" width={56} height={56} />
                <span className="cat-text">{t('report.notSure')}<span className="cat-sub">{t('report.notSure.sub')}</span></span>
              </button>
            </div>
            {/* The one pointer at the check-in pages, under the grid only (not in a group, not over search results, never
                while composing): its fetch starts after the picker has painted. */}
            <HomeWeekStrip />
          </>
        )}
      </section>
    );
  }

  // ---------- Phase B ----------
  return (
    <form ref={formRef} className="report" onSubmit={onSubmit} noValidate>
      <div className="chosen">
        <button type="button" className="chip" onClick={() => setCategory(null)} aria-label={`${shortLabel(cat.key, t)} — ${t('report.change')}`}>
          <CategoryIcon k={cat.key} size={24} />{shortLabel(cat.key, t)}<span className="chip-change">{t('report.change')}</span>
        </button>
      </div>
      {PPD_FIRST.has(cat.key) && (
        <div className="notice notice-warn ppd-notice" role="note">
          <span>{t(`report.ppd.${cat.key}`)} <a href={`tel:${PPD_PHONE}`}>{t('report.ppd.call', { phone: PPD_PHONE })}</a></span>
        </div>
      )}
      {restored && (
        <div className="notice notice-ok restored-notice" role="status">
          <span>{t('report.restored')}</span>
          <button type="button" className="notice-dismiss" onClick={() => setRestored(false)} aria-label={t('report.restored.dismiss')}>×</button>
        </div>
      )}

      {/* Photo */}
      <section className="section">
        <h1 className="compose-title">{photo ? t('report.photo.titleDone') : photoRequired ? t('report.photo.titleRequired') : t('report.photo.titleOptional')}</h1>
        <p className="hint">{photoRequired ? t('report.photo.hintRequired') : t('report.photo.hintOptional')}</p>
        <input ref={cameraRef} id="photo" type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={(e) => onPhoto(e.target.files?.[0] ?? null)} />
        <input ref={libraryRef} id="photoLibrary" type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => onPhoto(e.target.files?.[0] ?? null)} />
        {compressing ? (
          <div className="photo-card photo-compressing" aria-live="polite"><p className="hint">{t('report.photo.compressing')}</p></div>
        ) : !photoUrl ? (
          <div className="photo-hero">
            <button type="button" className="btn btn-primary" onClick={() => cameraRef.current?.click()}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z" /><circle cx="12" cy="13" r="4" /></svg>
              {t('report.photo.take')}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => libraryRef.current?.click()}>{t('report.photo.library')}</button>
          </div>
        ) : (
          <div className="photo-preview">
            <img src={photoUrl} alt="" />
            <div className="photo-actions">
              <span className={photoHasGps ? 'ok' : 'muted'}>{photoHasGps ? t('report.photo.attachedGps') : t('report.photo.attached')}</span>
              <button type="button" className="btn btn-ghost" onClick={() => { onPhoto(null); cameraRef.current?.click(); }}>{t('report.photo.retake')}</button>
            </div>
          </div>
        )}
        {photoError && <div className="notice notice-error" role="alert">{photoError}</div>}
      </section>

      {/* Location */}
      <section className="section">
        <h2>{t('report.location.title')}</h2>
        {locMsg && <p className="hint" aria-live="polite">{locMsg}</p>}
        {!loc && (
          <button type="button" className="chip detect-chip" onClick={detect} disabled={detecting}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg>
            {detecting ? t('report.location.finding') : t('report.location.useMine')}
          </button>
        )}
        <label className="label" htmlFor="address">{t('report.location.label')}</label>
        <SavedAddresses onPick={(a) => {
          setAddress(a.address); geocodedFor.current = a.address;
          // Account accepts any address: one saved outside the city is refused like a typed one.
          if (a.lat != null && a.lng != null && !inProvidence(a.lat, a.lng)) { setOutside(true); setLoc(null); setAddrFeedback(t('report.location.savedOutside')); return; }
          setOutside(false); setAddrFeedback(null);
          if (a.lat != null && a.lng != null) setLoc({ lat: a.lat, lng: a.lng });
        }} />
        <input id="address" className="input" value={address} placeholder={t('report.location.placeholder')}
          autoComplete="street-address" onChange={(e) => { setAddress(e.target.value); setAddrFeedback(null); if (!photoHasGps) { setLoc(null); setOutside(false); } }} onBlur={geocodeAddress} />
        {addrFeedback && <div className="notice notice-warn" role="alert">{addrFeedback}</div>}
        {nearby.length > 0 && !nearbyDismissed && <NearbyCard items={nearby} onDismiss={() => setNearbyDismissed(true)} />}
        {loc && (
          <div className="mini-map">
            <Suspense fallback={<div className="mini-map-skeleton" aria-hidden="true" />}>
              <MapView center={[loc.lat, loc.lng]} zoom={17} height={200} draggablePin={loc} onPinMove={onPinMove} ariaLabel={t('report.location.mapLabel')} />
            </Suspense>
            <p className="hint">{t('report.location.dragHint')}</p>
          </div>
        )}
      </section>

      {/* Details */}
      <section className="section">
        <h2>{t('report.details.title')}</h2>
        {cat.extra.map((k) => {
          const q = EXTRA_QUESTIONS[k]; if (!q) return null;
          const id = `extra_${k}`;
          return (
            <div key={k} className="field">
              <label className="label" htmlFor={id}>{t(`extra.${k}`)}</label>
              {q.type === 'choice' ? (
                <select id={id} className="select" value={extra[k] ?? ''} onChange={(e) => setExtra({ ...extra, [k]: e.target.value })}>
                  <option value="">{t('report.details.choose')}</option>
                  {q.options!.map((o) => { const lk = `extra.${k}.opt.${o}`; const l = t(lk); return <option key={o} value={o}>{l === lk ? o : l}</option>; })}
                </select>
              ) : (
                <input id={id} className="input" placeholder={t(`extra.${k}.placeholder`)} value={extra[k] ?? ''} onChange={(e) => setExtra({ ...extra, [k]: e.target.value })} />
              )}
            </div>
          );
        })}
        {emergencyKeyword && (
          <div className="notice notice-error emergency-banner" role="alert">
            <span>{t('report.emergency.text')}</span>
            <a href="tel:911" className="btn btn-emergency">{t('report.emergency.call')}</a>
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor="description">{t(cat.describe === 'request' ? 'report.description.labelRequest' : cat.describe ? 'report.description.labelNeeded' : 'report.description.label')}</label>
          <textarea id="description" className="textarea" rows={3} aria-required={!!cat.describe || undefined} maxLength={DESC_MAX} placeholder={t('report.description.placeholder')} value={description}
            onChange={(e) => { setDescription(e.target.value); if (wordingApplied !== null && e.target.value !== intakeRes?.polishedDescription) setWordingApplied(null); }} />
          {description.length >= DESC_COUNTER_AT && (
            <p className="char-count" aria-live="polite">{t('report.description.counter', { count: new Intl.NumberFormat(lang).format(description.length), max: new Intl.NumberFormat(lang).format(DESC_MAX) })}</p>
          )}
        </div>
        {intakeBusy && <p className="hint" aria-live="polite">{t('report.intake.checking')}</p>}
        {intakeRes && (
          <div className="intake" aria-live="polite">
            {emergency && <div className="notice notice-error" role="alert"><strong>{t('report.intake.emergencyTitle')}</strong> <span>{intakeRes.note ?? t('report.intake.emergencyBody')}</span></div>}
            {!emergency && intakeRes.flags.includes('not_311') && <div className="notice notice-warn">{intakeRes.note ?? t('report.intake.not311')}</div>}
            {intakeRes.polishedDescription && (wordingApplied !== null || intakeRes.polishedDescription !== description.trim()) && (
              <div className="card intake-card">
                <span className="label">{t('report.intake.wordingLabel')}</span>
                <p className="intake-quote">“{intakeRes.polishedDescription}”</p>
                <button type="button" className={`btn btn-ghost${wordingApplied !== null ? ' applied' : ''}`} onClick={applyWording}>{wordingApplied !== null ? t('report.intake.undoWording') : t('report.intake.useWording')}</button>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="section">
        <p className="public-record">{t('report.publicRecord')}</p>
        {error && <div className="notice notice-error" role="alert">{error}</div>}
      </section>
      {gated && !session ? (
        <section className="section gate-slot" aria-live="polite">
          {draftUnsaved && <div className="notice notice-warn" role="alert">{t('report.gate.unsaved')}</div>}
          <Suspense fallback={<p className="hint">{t('report.gate.loading')}</p>}>
            <SignInGate category={cat.key} returnTo="/?resume=1" onBack={closeGate} onSignedIn={signedInHere} onGuest={sendAsGuest} />
          </Suspense>
        </section>
      ) : null}
      <div className="submit-bar" hidden={gated && !session}>
        {resumeSend && session && <p className="hint center">{t('report.gate.resumed')}</p>}
        <button type="submit" className="btn btn-primary" aria-disabled={!canSubmit}
          aria-describedby={!submitting && blockReason ? 'submit-hint' : undefined}>{submitting ? t('report.sending') : t('report.submit')}</button>
        {!submitting && blockReason && <p id="submit-hint" className={`hint center${quotaOut ? ' quota-out' : ''}`} aria-live="polite">{blockReason}</p>}
        {!submitting && !blockReason && quotaLine && <p className="hint center quota-line">{quotaLine}</p>}
        {!online && <p className="hint center">{t('report.offlineHint')}</p>}
      </div>
    </form>
  );
}

function ageLabel(t: (k: string, v?: Record<string, string | number>) => string, iso: string | null): string {
  if (!iso) return '';
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return t('report.nearby.today');
  if (days === 1) return t('report.nearby.dayAgo');
  return t('report.nearby.daysAgo', { n: days });
}

function NearbyCard({ items, onDismiss }: { items: NearbyItem[]; onDismiss: () => void }) {
  const t = useT();
  const first = items[0];
  const street = first.address.replace(/,\s*Providence.*$/i, '');
  return (
    <div className="card nearby-card" role="status" aria-live="polite">
      <span className="label">{t('report.nearby.title')}</span>
      <p className="nearby-body">{t('report.nearby.body', { label: byKey(first.category) ? shortLabel(first.category, t) : first.categoryLabel, street, age: ageLabel(t, first.createdAt), distance: Math.round(first.distanceM) })}</p>
      {items.length > 1 && <p className="hint">{t('report.nearby.bodyMore', { count: items.length, radius: 75 })}</p>}
      <div className="nearby-actions">
        {first.source !== 'city' && !first.id.startsWith('city:') && <Link className="btn btn-ghost" to={`/r/${first.id}`}>{t('report.nearby.track')}</Link>}
        <button type="button" className="btn btn-secondary" onClick={onDismiss}>{t('report.nearby.dismiss')}</button>
      </div>
    </div>
  );
}
