import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { STORM_KINDS, stormPhase, stormPhotosOpen } from '@shared/storm';
import { etDay, stormLevel, stormScore, type StormCheck } from '@shared/stormPoints';
import { ApiError } from '../api/types';
import CategoryIcon from '../components/CategoryIcon';
import Boots from './Boots';
import SignInGate from '../components/SignInGate';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { useSession } from '../lib/auth';
import { shortLabel } from '../lib/categories';
import { sentDrafts } from '../lib/draft';
import { useSavedReports } from './useSavedReports';
import { homeOf } from './home';
import { hoodOfSync, loadNeighborhoods, type NeighborhoodTable } from '../lib/neighborhoods';
import { env, type Before, type CrewCount, type Fix, type StormReportItem } from './env';
import Film, { filmDue } from './Film';
import HowTo, { howDue } from './HowTo';
import Notify from './Notify';
import type { CityJson, Corner, Find } from './map';
import Patches, { PatchArt, usePatchText } from './Patches';
import { PATCHES, earned, nextCrew, nextPatch, soFar, type Patch, type Tally } from './patchList';
import Quiet from './Quiet';
import SendCard from './SendCard';
import { streets } from './streets';
import { useAwake } from './useAwake';
import { develop, merge, metres, photos, repeats, type Print, type Shot } from './roll';
import { loadGraph, planOffers, type Graph, type Minutes, type Offers, type Route, type Style } from './route';
import StormStage, { type StageHandle } from './StormStage';
import './StormGame.css';
import './StormPrint.css';

const Passport = lazy(() => import('./Passport'));
const NewStamps = lazy(() => import('./NewStamps'));
const PostcardView = lazy(() => import('./PostcardView'));

/** The opening film: it plays by itself the first time someone opens the event. */
const FILM = { src: 'film.mp4', poster: 'film.jpg' };
/** The how-to-play video, for whoever wants it. The game itself is taught by HowTo's four pictures, and nowhere else. */
const HOW_TO = { src: 'howto.mp4', poster: 'howto.jpg' };
const DAYS = ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
const MINUTES: Minutes[] = [20, 40, 60, 120];
const STYLES: Style[] = ['scenic', 'winding', 'new'];
/** What a problem photo can be: the event's own list, then anything at all. */
const WHAT = [...STORM_KINDS, 'unsure'] as const;
const KEY = 'fixmypvd.storm.v1';

type LatLng = { lat: number; lng: number };
type Spot = Corner & { hood: string; w: number };
/** The chosen walk as kept on the phone. Never sent anywhere. */
interface Walk { route: Route; start: LatLng; day: string }
interface Saved { walk: Walk | null; /** When the walk was chosen: with two tabs open, the later one stands. */ at?: number; prints: Print[]; /** How much of the neighborhood's stamp was already shown. */ shown?: { hood: string; n: number }; /** Patches already shown. */ patches?: string[] }
/** `words`: a sentence, not a score. `find`: a problem they found, with its photo. */
interface Cheer { big: string; small: string; won?: boolean; words?: boolean; find?: { thumb: string; plus: boolean } }
type View = 'home' | 'walk' | 'pick' | 'shot';

/** A photo's place. `raw` is where the photo itself says it was, when that is not exactly the corner. */
interface Place { at: LatLng; raw?: LatLng; corner: string | null; name: string; near: boolean }

function load(): Saved {
  try { const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null; if (s && Array.isArray(s.prints)) return { ...s, walk: s.walk ?? null }; } catch { /* private mode, or an old copy */ }
  return { walk: null, prints: [] };
}
/** A walk that is over: photos from it on an earlier day, or every corner checked. */
const walked = (s: Saved, today: string) => {
  const w = s.walk, mine = w ? s.prints.filter((p) => p.state !== 'no' && p.day >= w.day && w.route.stops.some((x) => x.id === p.corner)) : [];
  return !!w && (mine.some((p) => p.day < today) || (mine.length > 0 && w.route.stops.every((x) => mine.some((p) => p.corner === x.id))));
};
/** What this tab has, joined with what another tab saved meanwhile. */
const join = (mine: Saved): Saved => { const o = load(), later = (o.at ?? 0) > (mine.at ?? 0); return { walk: later ? o.walk : mine.walk, at: Math.max(o.at ?? 0, mine.at ?? 0), prints: merge(mine.prints, o.prints), shown: mine.shown ?? o.shown, patches: [...new Set([...(mine.patches ?? []), ...(o.patches ?? [])])] }; };
/** A walk that ends at the corner where it starts begins with that corner. */
const fromStart = (r: Route, at: LatLng): Route => { const st = r.stops, last = st[st.length - 1]; return st.length > 1 && metres(last, at) < 45 && metres(st[0], at) > 45 ? { ...r, stops: [last, ...st.slice(0, -1)] } : r; };
/** Answers from the photo check that will be the same next time. Everything else is tried again. */
const FINAL: Record<string, string> = { invalid_photo: 'unclear_photo', outside_providence: 'outside', storm_closed: 'closed' };
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const json = async <T,>(name: string): Promise<T> => { const r = await fetch(`${env.base}${name}.json`); if (!r.ok) throw new Error(`${name} ${r.status}`); return (await r.json()) as T; };

/** Room the map leaves for what floats over it: the title at home, the hint and the zoom buttons elsewhere. */
const insets = (v: View) => ({ top: v === 'home' ? 34 : v === 'walk' ? 56 : 0, right: v === 'home' ? 0 : 46, bottom: 0, left: v === 'home' ? 20 : 0 });

const CameraIcon = () => <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round"><path d="M3 8h4l1.6-2.6h6.8L17 8h4v11H3Z" /><circle cx="12" cy="13" r="3.6" /></svg>;

/** The After-Storm Walk as a game, one way to play: allow location, walk, take a photo here, say what it shows. The phone
 *  says where the photo was taken; nobody places one by hand, and without location there is no game (the normal report
 *  form is still there). Rules: shared/stormPoints.ts. An all clear never reaches the city; a problem goes as a normal
 *  report, from one card right after the find (SendCard) or from the form. Nothing compares people. */
export default function StormGame({ onFail, safety }: { onFail: () => void; safety: ReactNode }) {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const here = useLocation();
  const session = useSession();
  const phase = stormPhase(env.now());
  const today = etDay(env.now());
  const adding = stormPhotosOpen(env.now());
  const num = (n: number) => n.toLocaleString(lang === 'es' ? 'es-US' : 'en-US');

  const stage = useRef<StageHandle>(null);
  const top = useRef<HTMLDivElement>(null);
  const poster = useRef<HTMLElement>(null);
  const [city] = useState(() => json<CityJson>('city'));
  const [spots, setSpots] = useState<Spot[]>([]);
  const [hoodsGeo, setHoodsGeo] = useState<NeighborhoodTable | null>(null);
  useEffect(() => { json<Spot[]>('spots').then(setSpots, onFail); loadNeighborhoods().then(setHoodsGeo).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [saved, setSaved] = useState<Saved>(load);
  const { walk, prints } = saved;
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(join(saved))); } catch { /* full or private: this visit still works */ } }, [saved]);
  useEffect(() => {
    const other = (e: StorageEvent) => { if (e.key === KEY && e.newValue) setSaved((s) => { const all = join(s); return JSON.stringify(all) === JSON.stringify(s) ? s : all; }); };
    window.addEventListener('storage', other);
    return () => window.removeEventListener('storage', other);
  }, []);
  const setPrint = useCallback((id: string, p: Partial<Print>) => setSaved((s) => ({ ...s, prints: s.prints.map((x) => (x.id === id ? { ...x, ...p } : x)) })), []);

  const over = !!walk && walked(saved, today);
  const route = phase === 'on' && !over ? walk?.route ?? null : null;
  const [view, setViewNow] = useState<View>('home');
  const show = useCallback((v: View) => {
    setViewNow(v); setMsg(null); setSending(null);
    requestAnimationFrame(() => {
      top.current?.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
      (top.current?.querySelector<HTMLElement>('.storm-panel h2[tabindex]') ?? top.current)?.focus({ preventScroll: true });
    });
  }, []);
  // Everything past the first screen is one step deeper in the browser's history, so the phone's Back button returns to
  // the map instead of leaving the site.
  const deep = !!(here.state as { storm?: boolean } | null)?.storm;
  const deepNow = useRef(deep);
  deepNow.current = deep;
  const setView = (v: View) => {
    const deep = deepNow.current; // a photo's own second may have passed since this was made
    show(v);
    if (v !== 'home' && !deep) nav({ pathname: here.pathname, search: here.search }, { state: { storm: true } });
    if (v === 'home' && deep) nav(-1);
  };
  const wasDeep = useRef(deep);
  useEffect(() => { if (wasDeep.current && !deep) show('home'); wasDeep.current = deep; }, [deep, show]);
  // Back pressed before the router has drawn the step it just took: `deep` never turned true, so listen to the browser too.
  useEffect(() => {
    const back = () => { if (!(window.history.state as { usr?: { storm?: boolean } } | null)?.usr?.storm) show('home'); };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, [show]);
  /** The problem on the card right now: to send, or sent from a phone that isn't signed in yet. */
  const [sending, setSending] = useState<{ p: Print; sent?: boolean } | null>(null);
  /** Said out loud to screen readers, from a line that never leaves the page. */
  const [said, setSaid] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  // ── What the server knows: checked photos and sent reports ──
  const [checks, setChecks] = useState<StormCheck[]>([]);
  const [listed, setListed] = useState<StormReportItem[] | null>(null);
  const reports = useMemo(() => (listed ?? []).filter((x) => !!x.createdAt && stormPhotosOpen(Date.parse(x.createdAt)) && x.status !== 'rejected'), [listed]);
  const [film, setFilm] = useState(() => (phase !== 'after' && !load().prints.length && filmDue() ? FILM : null));
  /** The four pictures: `walk` before the first walk, `look` when asked for. */
  const [how, setHow] = useState<'walk' | 'look' | null>(null);
  const startWalking = () => { if (!prints.length && howDue()) setHow('walk'); else setView('walk'); };
  const uid = session?.uid;
  useEffect(() => {
    if ((!uid && !env.preview) || phase === 'before') return;
    let live = true;
    env.checks().then((c) => { if (live) setChecks(c); }).catch(() => {});
    env.reports().then((r) => { if (live) setListed(r); }).catch(() => {});
    return () => { live = false; };
  }, [uid, phase]);

  // ── Photos waiting for their check: one at a time, while signed in and online ──
  const busy = useRef(false);
  const notBefore = useRef(0), limited = useRef(false);
  const [retry, setRetry] = useState(0);
  const [checkNote, setCheckNote] = useState<string | null>(null);
  const waiting = prints.filter((p) => p.state === 'new' && p.kind === 'clear');
  const nextUp = waiting[0]?.id;
  const canCheck = (!!uid || !!env.preview) && phase !== 'before';
  useEffect(() => {
    const p = waiting[0];
    if (!p || !canCheck || busy.current) return;
    // One timer, and never before the server said to come back: every try uploads the photo again.
    const wait = notBefore.current - Date.now();
    if (wait > 0) { const id = setTimeout(() => setRetry((n) => n + 1), Math.min(wait + 50, 2 ** 31 - 1)); return () => clearTimeout(id); }
    busy.current = true;
    (async () => {
      const photo = await photos.get(p.id);
      // The page may be gone by now (they left for the report form): keep the answer in storage too, before the photo goes.
      const settle = (patch: Partial<Print>) => {
        setPrint(p.id, patch);
        const s = load();
        try { localStorage.setItem(KEY, JSON.stringify({ ...s, prints: s.prints.map((x) => (x.id === p.id ? { ...x, ...patch } : x)) })); } catch { /* private mode */ }
      };
      if (!photo) { settle({ state: 'no', why: 'lost' }); return; }
      const r = await env.check(p, photo);
      setCheckNote(null);
      track('storm_print', { category: r.verdict });
      if (r.verdict === 'clear' && r.reason !== 'photo_used') settle({ state: 'ok', at: r.check.at });
      else if (r.verdict === 'problem' && r.kind === 'wire') settle({ state: 'no', why: 'wire' }); // nobody goes back for a better photo of that
      else if (r.verdict === 'problem') { settle({ kind: 'problem', what: (STORM_KINDS as readonly string[]).includes(r.kind ?? '') ? r.kind! : 'unsure', state: 'todo', why: 'looks_wrong', at: r.check.at, ...p.raw }); return; }
      else settle({ state: 'no', why: r.reason ?? r.verdict });
      setChecks((c) => (c.some((x) => x.at === r.check.at) ? c : [...c, r.check]));
      void photos.drop(p.id);
    })().catch((e) => {
      const code = e instanceof ApiError ? e.code ?? '' : '';
      if (FINAL[code]) { setPrint(p.id, { state: 'no', why: FINAL[code] }); return; }
      const full = code === 'rate_limited' || code === 'busy';
      setCheckNote(full ? 'storm.check.later' : 'storm.check.offline'); limited.current = full;
      notBefore.current = Date.now() + Math.max(30, (e instanceof ApiError && e.retryAfterSec) || 60) * 1000;
    }).finally(() => { busy.current = false; setRetry((n) => n + 1); });
  }, [nextUp, canCheck, retry]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const back = () => { if (limited.current) return; notBefore.current = 0; setRetry((n) => n + 1); }; window.addEventListener('online', back); return () => window.removeEventListener('online', back); }, []);

  // ── What is on the map ──
  const sent = reports.filter((r) => r.lat != null && r.lng != null) as (StormReportItem & LatLng)[];
  /** Which report a problem photo became: they share a key. */
  const reportOf = useMemo(() => new Map((listed ?? []).filter((r) => r.clientId).map((r) => [r.clientId!, r])), [listed]);
  const [handed, setHanded] = useState(() => new Set(sentDrafts.all())); // sent from the form on this phone, maybe not on the server's list yet
  /** Of those, the ones still in this phone's outbox: `waiting` go out by themselves from here, `stuck` need another look. */
  const saves = useSavedReports(!!uid, () => { env.reports().then(setListed).catch(() => {}); });
  const left = (id: string) => handed.has(id) && !saves.stuck.has(id);
  const finds = useMemo<Find[]>(() => {
    const out: Find[] = sent.map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, kind: r.status === 'sent' ? 'sent' : 'problem' }));
    for (const p of prints) if (p.state !== 'no' && !sent.some((r) => r.clientId === p.id)) out.push({ id: p.id, lat: p.lat, lng: p.lng, kind: reportOf.get(p.id)?.status === 'sent' ? 'sent' : p.kind }); // a report sent after the event still has its place
    for (const c of checks) if (c.verdict === 'clear' && c.lat != null && c.lng != null && !prints.some((p) => p.at === c.at)) out.push({ id: c.at, lat: c.lat, lng: c.lng, kind: 'clear' });
    return out;
  }, [prints, reports, checks]); // eslint-disable-line react-hooks/exhaustive-deps
  const { home, days } = useMemo(() => {
    const at: LatLng[] = [], days = new Set<string>();
    // Looking counts for the stamp and the postmark, whatever was found. Points for a problem wait until the city has it.
    for (const p of prints) if (p.state !== 'no') { at.push(p); days.add(p.day); }
    for (const r of sent) if (r.status === 'sent') { at.push(r); days.add(etDay(Date.parse(r.createdAt!))); }
    for (const c of checks) if (c.verdict === 'clear' && c.lat != null && c.lng != null) { at.push({ lat: c.lat, lng: c.lng }); days.add(c.day); }
    return { home: hoodsGeo && spots.length > 0 ? homeOf(at, (lat, lng) => hoodOfSync(hoodsGeo, lat, lng), (h) => spots.filter((s) => s.hood === h).length) : null, days };
  }, [prints, reports, checks, hoodsGeo, spots]); // eslint-disable-line react-hooks/exhaustive-deps
  const asCheck = (p: Print): StormCheck => ({ corner: p.corner, lat: p.lat, lng: p.lng, day: p.day, verdict: 'clear', at: p.at ?? p.id });
  const scored = { checks: [...checks, ...prints.filter((p) => p.state === 'ok' && p.at && !checks.some((c) => c.at === p.at)).map(asCheck)], reports, found: prints.filter((p) => p.state === 'todo' && !['sent', 'rejected'].includes(reportOf.get(p.id)?.status ?? '')) };
  const score = stormScore(scored);
  /** Kinds of problems found, and which of them the city has. */
  const spotted = useMemo(() => {
    const found = new Map<string, number>(), city = new Set<string>(), add = (k: string) => found.set(k, (found.get(k) ?? 0) + 1);
    for (const p of prints) if (p.kind === 'problem' && p.state !== 'no') { add(p.what ?? 'unsure'); if (reportOf.get(p.id)?.status === 'sent') city.add(p.what ?? 'unsure'); }
    for (const x of reports) if (!prints.some((p) => p.id === x.clientId)) add(x.category);
    for (const x of reports) if (x.status === 'sent') city.add(x.category);
    return { found, city };
  }, [prints, reports, reportOf]);
  /** With the photos still waiting for their check: what they see add up while sorting. */
  const hoped = { ...scored, checks: [...scored.checks, ...waiting.map(asCheck)] }, tally = stormScore(hoped).points;
  const adds = (p: Print) => stormScore(p.kind === 'clear' ? { ...hoped, checks: [...hoped.checks, asCheck(p)] } : { ...hoped, found: [...hoped.found, p] }).points > tally;
  const todo = prints.filter((p) => p.state === 'todo' && !reportOf.has(p.id) && !left(p.id));
  const coming = reports.filter((r) => r.status !== 'sent').length + prints.filter((p) => p.state === 'todo' && p.day === today && left(p.id) && !saves.waiting.has(p.id) && !reportOf.has(p.id)).length;
  const placeName = (p: { place: string; near?: boolean }) => (p.near ? t('storm.near', { place: p.place }) : p.place);

  /** Places, not photos: an all clear and a pothole on one corner are one place. */
  const places = useMemo(() => finds.reduce<LatLng[]>((o, f) => (o.some((x) => metres(x, f) < 45) ? o : [...o, f]), []).length, [finds]);
  /** Of those, today's. One is a full shift: nobody is told they fell short. */
  const todays = useMemo(() => prints.reduce<Print[]>((o, p) => (p.day !== today || p.state === 'no' || o.some((x) => metres(x, p) < 45) ? o : [...o, p]), []).length, [prints, today]);
  /** What the last photo did, over the map for a moment. */
  const [cheer, setCheer] = useState<Cheer | null>(null);
  useEffect(() => { if (!cheer) return; const id = setTimeout(() => setCheer(null), cheer.won ? 4200 : 2600); return () => clearTimeout(id); }, [cheer]);
  const newsTitle = (n: number, city: boolean) => (city && !adding ? t('storm.news.late') : n === 1 ? t(city ? 'storm.news.city' : 'storm.news.way') : t(city ? 'storm.news.cityMany' : 'storm.news.wayMany', { n: num(n) }));
  // News of a report since last time: it left this phone, or the city has it. Said once each, with the map going there.
  const [news, setNews] = useState<{ ps: Print[]; city: boolean } | null>(null);
  useEffect(() => {
    if (news || cheer || !saves.known || (view !== 'home' && view !== 'walk')) return;
    const mine = prints.filter((x) => x.kind === 'problem' && x.state !== 'no'), has = mine.filter((x) => x.told !== 'city' && reportOf.get(x.id)?.status === 'sent');
    const ps = has.length ? has : mine.filter((x) => !x.told && (reportOf.has(x.id) ? reportOf.get(x.id)!.status !== 'rejected' : left(x.id) && !saves.waiting.has(x.id)));
    if (!ps.length) return;
    const city = has.length > 0;
    // Out walking it is a word over the map, gone in a moment; at home it stays, to be read.
    if (view === 'home') setNews({ ps, city }); else setCheer({ big: newsTitle(ps.length, city), small: city ? '' : t('storm.news.way.body'), won: true, words: true });
    setSaved((s) => ({ ...s, prints: s.prints.map((x) => (ps.some((p) => p.id === x.id) ? { ...x, told: has.length ? 'city' : 'way' } : x)) }));
  }, [prints, reportOf, saves, view, news, cheer]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { for (const id of reportOf.keys()) void photos.drop(id); }, [reportOf]);

  // ── Picking a walk ──
  const graph = useRef<Promise<Graph> | null>(null);
  const [start, setStart] = useState<LatLng | null>(null); // where they stood when they asked
  const [minutes, setMinutes] = useState<Minutes>(40);
  const [seed, setSeed] = useState(0);
  const [offers, setOffers] = useState<Offers | null>(null);
  const [style, setStyle] = useState<Style | null>(null);
  const [planning, setPlanning] = useState(false);
  const visited = useMemo(() => new Set(prints.filter((p) => p.state !== 'no' && p.corner).map((p) => p.corner!)), [prints]);
  useEffect(() => {
    if (view !== 'pick' || !start || !spots.length) return;
    let live = true;
    setPlanning(true); setMsg(null);
    graph.current ??= json<Parameters<typeof loadGraph>[0]>('walk').then(loadGraph);
    graph.current.then(async (g) => {
      await new Promise((r) => setTimeout(r, 30)); // paint first: planning can take a moment on an older phone
      if (!live) return;
      const o = planOffers(g, spots, start, { minutes, visited, seed });
      for (const s of STYLES) { const r = o[s]; if (r) o[s] = fromStart(r, start); }
      const first = STYLES.find((s) => o[s]) ?? null;
      setPlanning(false); setOffers(first ? o : null); setStyle(first);
      if (first) { stage.current?.map?.flyFit(o[first]!.path); track('storm_offer', { category: String(minutes) }); } else setMsg(t('storm.pick.none'));
    }).catch(() => { graph.current = null; if (live) { setPlanning(false); setMsg(t('storm.pick.failed')); } });
    return () => { live = false; };
  }, [view, start, minutes, seed, spots]); // eslint-disable-line react-hooks/exhaustive-deps
  const preview = (s: Style) => { if (s === style) return; setStyle(s); const r = offers?.[s]; if (r) stage.current?.map?.flyFit(r.path, 600); };
  /** The offers slide sideways; the one in the middle is the one on the map. */
  const slide = useRef(0);
  const onSlide = (e: UIEvent<HTMLUListElement>) => {
    const ul = e.currentTarget;
    clearTimeout(slide.current);
    slide.current = window.setTimeout(() => {
      const mid = ul.getBoundingClientRect().left + ul.clientWidth / 2;
      const near = [...ul.children].map((li) => { const r = li.getBoundingClientRect(); return { s: (li as HTMLElement).dataset.style as Style, d: Math.abs(r.left + r.width / 2 - mid) }; }).sort((a, b) => a.d - b.d)[0];
      if (near && ul.scrollWidth > ul.clientWidth + 4) preview(near.s);
    }, 90);
  };
  const take = (r: Route) => { track('storm_walk', { category: r.style ?? 'new', meta: String(Math.round(r.minutes)) }); setSaved((s) => ({ ...s, walk: { route: r, start: start!, day: today }, at: Date.now() })); setTarget(null); setView('walk'); };

  // ── Where they are: the game runs on it ──
  const [me, setMe] = useState<Fix | null>(null);
  const [lost, setLost] = useState<'denied' | 'none' | null>(null);
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState(0); // goes up when they try again
  const outside = !!me && !!hoodsGeo && !hoodOfSync(hoodsGeo, me.lat, me.lng);
  const fix = useRef<Fix | null>(null);
  const playing = phase === 'on' && view !== 'home';
  useEffect(() => {
    if (!playing) return;
    return env.watch((at) => {
      fix.current = at; setMe(at); setLost(null);
    }, (denied) => { if (denied) { fix.current = null; setMe(null); setLost('denied'); } else if (!fix.current) setLost('none'); });
  }, [playing, asked]);
  const viewNow = useRef(view);
  viewNow.current = view;

  useAwake(playing);

  // ── One photo, taken here ──
  const [shot, setShot] = useState<Shot | null>(null);
  const [reading, setReading] = useState(false);
  const [asking, setAsking] = useState(false); // "Something's wrong" was tapped: what kind?
  const url = useMemo(() => (shot ? URL.createObjectURL(shot.photo) : null), [shot]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const nameAt = useCallback((at: LatLng): Place => {
    let best: Spot | null = null, d = Infinity;
    for (const s of spots) { const m = metres(s, at); if (m < d) { d = m; best = s; } }
    if (!best) return { at, corner: null, name: '', near: false };
    return d <= 45 ? { at: { lat: best.lat, lng: best.lng }, raw: at, corner: best.id, name: best.n, near: false } : { at, corner: null, name: best.n, near: true };
  }, [spots]);
  const place = useMemo(() => (shot && spots.length ? nameAt(shot.gps) : null), [shot, spots, nameAt]);
  /** Already checked: said before they tap, not after. */
  const mine = shot && place ? { dhash: shot.dhash, day: today, corner: place.corner, ...place.at } : null;
  const again = mine && (repeats(prints, mine) === 'same_photo' ? 'same_photo' : repeats(prints.filter((p) => p.kind === 'clear'), mine));

  const spotPhoto = async (f: File | undefined) => {
    if (!f) return;
    track('storm_roll', { category: 'spot' });
    setReading(true); setAsking(false); setShot(null); setView('shot');
    // Where they stand now; failing that, the last good fix, from just before the camera opened.
    const [s, now] = await Promise.all([develop(f), env.locate().catch(() => null)]);
    const last = fix.current, at = now ?? (last && Date.now() - last.t < 180_000 ? last : null);
    setReading(false);
    const why = !s ? 'storm.shot.bad' : !at ? 'storm.shot.lost' : hoodsGeo && !hoodOfSync(hoodsGeo, at.lat, at.lng) ? 'storm.why.outside' : null;
    if (!s || !at || why) { setView('walk'); setMsg(t(why!)); return; }
    await photos.put(s.id, s.photo);
    setShot({ ...s, gps: { lat: at.lat, lng: at.lng } });
    stage.current?.map?.flyTo(at.lat, at.lng, 0.22, 600);
    focusAsk();
  };
  const focusAsk = () => setTimeout(() => top.current?.querySelector<HTMLElement>('.storm-ask .label, #gate-title')?.focus({ preventScroll: true }), 60);
  const retake = () => { if (shot) void photos.drop(shot.id); setShot(null); setView('walk'); };
  const [developing, setDeveloping] = useState(false);
  const [plus, setPlus] = useState(false); // this one adds points
  const commit = (kind: 'clear' | 'problem', what?: string) => {
    if (!shot || !place || developing) return;
    // An all clear is scored by its corner; a problem keeps the photo's own spot, which is what the city needs.
    const at = kind === 'problem' && place.raw ? place.raw : place.at;
    const p: Print = { id: shot.id, thumb: shot.thumb, day: today, lat: at.lat, lng: at.lng, corner: place.corner, place: place.name, near: place.near, hood: hoodsGeo && hoodOfSync(hoodsGeo, at.lat, at.lng), kind, what, ...(kind === 'clear' && place.raw ? { raw: place.raw } : {}), dhash: shot.dhash, state: kind === 'clear' ? 'new' : 'todo' };
    const why = kind === 'clear' ? again : prints.some((x) => x.kind === 'problem' && x.what === what && repeats([x], p)) ? 'same_place' : null;
    if (why) { setMsg(t(`storm.why.${why}`)); return; }
    track('storm_find', { category: what ?? 'clear', meta: 'spot' });
    const more = adds(p), rank = stormLevel(tally + (more ? 10 : 0)).level;
    const up = rank && rank.id !== stormLevel(tally).level?.id && tally > 0;
    setPlus(more); setDeveloping(true);
    setSaved((s) => ({ ...s, prints: [...s.prints, p] }));
    setSaid(t(kind === 'clear' ? 'storm.roll.clear' : `storm.what.${what}`));
    stage.current?.map?.burst(p.id);
    if (navigator.vibrate) try { navigator.vibrate(kind === 'clear' ? 18 : [30, 50, 30, 50, 90]); } catch { /* not allowed */ }
    setTimeout(() => { setDeveloping(false); setShot(null); setTarget(null); setView('walk');
      const at = placeName({ place: p.place, near: p.near });
      if (kind === 'clear') setCheer(up ? { big: t(rank.id), small: t('storm.cheer.rank'), won: true } : { big: more ? '+10' : t('storm.cheer.seen'), small: at });
      // A find is the best thing that happens on a walk: cheer first, then one card to send it while they still stand there.
      else { setCheer({ big: t(`storm.find.${what ?? 'unsure'}`), small: up ? `${t('storm.cheer.rank')}: ${t(rank.id)}` : at, won: true, find: { thumb: p.thumb, plus: more } }); setSending({ p }); }
    }, 950);
  };
  const [gone, setGone] = useState<Print | null>(null); // the to-do just removed: one step back
  const report = async (p: Print) => {
    const kept = saves.stuck.has(p.id) ? saves.find(p.id)?.report : null;
    const photo = kept ? await kept.photo?.arrayBuffer().then((b) => new Blob([b], { type: 'image/jpeg' }), () => photos.get(p.id)) ?? null : await photos.get(p.id).catch(() => null);
    if (await env.toForm(p, photo, kept)) {
      if (kept) { sentDrafts.remove(p.id); await saves.forget(p.id); }
      nav(`/?resume=1&c=${kept?.category ?? p.what ?? 'unsure'}`);
    } else setMsg(t('storm.roll.formFailed'));
  };

  /** Their tap on the card is their yes: it goes by itself from here, now or as soon as they sign in. */
  const sendIt = async (p: Print, address: string) => {
    const photo = await photos.get(p.id).catch(() => null);
    if (!photo) { void report(p); return; }
    try { await env.send(p, photo, address); } catch { void report(p); return; } // no room on this phone: the form can still send it
    track('report_submitted', { category: p.what ?? 'unsure', has_photo: true, queued: true });
    setHanded((h) => new Set(h).add(p.id));
    await saves.reload();
    if (env.preview) env.reports().then(setListed).catch(() => {});
    // Once a visit: after that the line about saved reports is enough.
    const ask = !uid && !env.preview && !askedIn.current;
    if (ask) askedIn.current = true;
    setSending(ask ? { p, sent: true } : null);
    if (ask) focusAsk();
  };
  const askedIn = useRef(false);
  useEffect(() => { if (uid) setSending((s) => (s?.sent ? null : s)); }, [uid]);

  // ── Where to next: the route's next corner, or just the closest one ──
  const [target, setTarget] = useState<Spot | null>(null);
  const next1 = useMemo(() => {
    const on = route?.stops.find((x) => !visited.has(x.id)), stop = on && spots.find((x) => x.id === on.id);
    if (stop || !me) return stop ?? null;
    return spots.reduce<{ s: Spot; d: number } | null>((b, s) => { const d = visited.has(s.id) ? Infinity : metres(s, me); return d < (b?.d ?? Infinity) ? { s, d } : b; }, null)?.s ?? null;
  }, [route, me, spots, visited]);
  const going = target ?? next1;
  const far = (s: LatLng) => { if (!me) return ''; const ft = metres(s, me) * 3.281; return ft < 1000 ? t('storm.roam.ft', { n: num(Math.max(50, Math.round(ft / 50) * 50)) }) : t('storm.offer.mi', { n: miles(ft / 3.281) }); };

  /** Close enough to look around. */
  const arrived = !!me && !!going && !visited.has(going.id) && metres(going, me) < 30;
  useEffect(() => { if (arrived && view === 'walk' && navigator.vibrate) try { navigator.vibrate(60); } catch { /* not allowed */ } }, [arrived, going?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── The others: how many of the crew went out, and what the city was already told along the way ──
  const [crew, setCrew] = useState<CrewCount | null>(null);
  /** This account's part of those numbers: all-clear corners, and whether today's boots are already by the door. */
  const myClears = new Set([...checks.filter((c) => c.verdict === 'clear').map((c) => c.at), ...prints.filter((p) => p.state === 'ok' && p.at).map((p) => p.at!)]).size;
  const counted = checks.some((c) => c.day === today && (c.verdict === 'clear' || c.verdict === 'problem')) || prints.some((p) => p.day === today && !!p.at)
    || reports.some((r) => etDay(Date.parse(r.createdAt!)) === today && (STORM_KINDS as readonly string[]).includes(r.category));
  const out = todays > 0 || counted, others = crew ? Math.max(0, crew.today - (counted ? 1 : 0)) : 0;
  const clearsNow = useRef(myClears), othersClears = useRef<number | null>(null);
  clearsNow.current = myClears;
  const atHome = view === 'home';
  useEffect(() => {
    if (phase === 'before' || (phase === 'after' && !atHome)) return;
    let live = true;
    let soon = 0;
    const ask = () => {
      if (document.hidden) return;
      const wait = () => { clearTimeout(soon); soon = window.setTimeout(ask, 2000); }; // while a photo of ours is being checked, whose is the new one?
      if (busy.current) { wait(); return; }
      env.crew().then((c) => {
        if (!live) return;
        if (busy.current) { wait(); return; }
        setCrew(c);
        // Someone else, right now. The highest count seen stands, so an answer from before our own last photo says nothing.
        const theirs = c.clears - clearsNow.current, had = othersClears.current;
        if (had != null && theirs > had && viewNow.current === 'walk') setCheer((now) => now ?? { big: t('storm.crew.live'), small: t(theirs - had === 1 ? 'storm.crew.liveOne' : 'storm.crew.liveMany', { n: num(theirs - had) }), won: true });
        othersClears.current = Math.max(had ?? theirs, theirs);
      }).catch(() => {}); // no numbers, no card
    };
    ask();
    const id = phase === 'on' ? setInterval(ask, 90_000) : 0;
    return () => { live = false; clearInterval(id); clearTimeout(soon); };
  }, [phase, atHome]); // eslint-disable-line react-hooks/exhaustive-deps
  const [earlier, setEarlier] = useState<Before[]>([]);
  const askedBefore = useRef(false);
  useEffect(() => {
    if (!me || askedBefore.current) return;
    askedBefore.current = true;
    env.before().then(setEarlier).catch(() => {});
  }, [me]);
  const beenHere = useMemo(() => (me ? earlier.map((b) => ({ b, d: metres(b, me) })).filter((x) => x.d < 60).sort((x, y) => x.d - y.d)[0]?.b ?? null : null), [earlier, me]);

  // ── Patches: what they collect as they go (patchList.ts) ──
  const patch = usePatchText();
  const got: Tally = { places, days: days.size, daysLeft: phase === 'on' ? DAYS.length - DAYS.indexOf(today) - (days.has(today) ? 1 : 0) : 0, stamp: !!home && home.n >= home.of, found: new Set(spotted.found.keys()), city: spotted.city, reports: score.problems, crew: crew ? crew.clears + crew.sent : 0 };
  const have = PATCHES.filter((p) => earned(p, got)).map((p) => p.id).join(' ');
  const upNext = nextPatch(got), crewNext = nextCrew(got);
  /** The one landing on the screen now. Each is shown once, after whatever the photo itself did. */
  const [award, setAward] = useState<Patch | null>(null);
  useEffect(() => {
    if (award || cheer || film || how || sending || (view !== 'home' && view !== 'walk')) return;
    const fresh = PATCHES.filter((p) => have.split(' ').includes(p.id) && !saved.patches?.includes(p.id));
    if (!fresh.length) return;
    const id = setTimeout(() => {
      setAward(fresh[0]);
      setSaved((s) => ({ ...s, patches: [...(s.patches ?? []), ...fresh.slice(0, fresh.length > 3 ? undefined : 1).map((p) => p.id)] })); // a new phone, signed in: one of many, not a parade
      if (navigator.vibrate) try { navigator.vibrate([40, 60, 40, 60, 120]); } catch { /* not allowed */ }
    }, 350);
    return () => clearTimeout(id);
  }, [have, saved.patches, award, cheer, film, how, sending, view]);
  useEffect(() => { if (!award) return; const id = setTimeout(() => setAward(null), 3400); return () => clearTimeout(id); }, [award]);
  const crewCard = phase !== 'before' && crew && (phase === 'on' || crew.people > 0) && (
    <section className="storm-crewcard" aria-labelledby="storm-crew-h">
      <h2 id="storm-crew-h" className="storm-h3">{t(phase === 'on' ? 'storm.crew.title' : 'storm.crew.end')}</h2>
      {phase === 'on' && <Boots others={others} me={out} />}
      {phase === 'on' && <p>{t(`storm.crew.${out ? 'you' : 'in'}.${others === 0 ? 'none' : others === 1 ? 'one' : 'many'}`, { n: num(others) })}{!others && crew.yesterday > 0 && ` ${t(crew.yesterday === 1 ? 'storm.crew.yesterdayOne' : 'storm.crew.yesterday', { n: num(crew.yesterday) })}`}</p>}
      {crew.clears + crew.sent > 0 && <p className="storm-crewsum">{([['people', crew.people], ['clears', crew.clears], ['sent', crew.sent]] as const).map(([k, n]) => <span key={k}><b>{num(n)}</b> {t(`storm.crew.${k}${n === 1 ? 'One' : ''}`)}</span>)}</p>}
      {phase === 'on' && crewNext && <div className="storm-crewgoal"><PatchArt id={crewNext.id} on={false} size={56} /><div><b>{patch.name(crewNext)}: {t('storm.patch.of', { n: num(got.crew), of: num(crewNext.n!) })}</b><span className="storm-meter" aria-hidden="true"><i style={{ width: `${(100 * got.crew) / crewNext.n!}%` }} /></span><span>{patch.how(crewNext)}</span></div></div>}
    </section>
  );

  // ── The map's scene ──
  const [ready, setReady] = useState(false);
  /** What floats over the map right now, for the camera and the names printed on it. */
  const room = (v: View) => { const el = poster.current?.querySelector('p'); return { ...insets(v), title: v === 'home' && el ? { w: poster.current!.offsetLeft + poster.current!.querySelector('h1')!.offsetWidth, h: poster.current!.offsetTop + el.offsetTop + el.offsetHeight + 4 } : undefined }; };
  const offer = view === 'pick' && style ? offers?.[style] ?? null : null;
  const drawn = view === 'pick' ? offer : view === 'walk' ? route : null;
  const scene = useMemo(() => ({
    finds, hood: home?.hood ?? null, corners: spots, over: phase === 'after',
    route: drawn?.path ?? null, stops: drawn?.stops ?? [], start: view === 'shot' ? place?.at ?? null : view === 'home' ? null : me, target: view === 'walk' ? going : null, before: view === 'walk' ? earlier : [],
  }), [finds, home, spots, phase, drawn, view, place, me, going, earlier]);
  useEffect(() => {
    if (!ready || !news || view !== 'home') return;
    const m = stage.current?.map, p = news.ps[0], id = reportOf.get(p.id)?.id ?? p.id;
    const go = setTimeout(() => { m?.flyTo(p.lat, p.lng, 0.09, 900); setTimeout(() => m?.burst(id), 700); }, 250);
    return () => clearTimeout(go);
  }, [news, ready, view]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const m = stage.current?.map;
    if (!m) return;
    m.setInsets(room(view)); if (view !== 'home' && view !== 'walk') setNews(null);
    if (view === 'home') m.flyCity(); else if (view === 'walk') { framed.current = null; m.moved = false; }
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Out walking the map stays with them: close enough to read the street signs, and the next corner in the picture. */
  const framed = useRef<{ at: LatLng; to?: string } | null>(null);
  const frame = (ms: number) => {
    const m = stage.current?.map;
    if (!m || !me) return;
    framed.current = { at: me, to: going?.id };
    if (going && metres(going, me) < 700) m.flyFit([[me.lat, me.lng], [going.lat, going.lng]], ms, 54); else m.flyTo(me.lat, me.lng, 0.5, ms);
  };
  useEffect(() => {
    const m = stage.current?.map, was = framed.current;
    if (!ready || !m || view !== 'walk' || !me || (was && (m.moved || (was.to === going?.id && metres(was.at, me) < 8)))) return;
    frame(was ? 600 : 900);
  }, [me, going?.id, view, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  // The street names come with the walking graph, once there is a walk to need them.
  const named = useRef(false);
  useEffect(() => {
    if (!ready || !playing || named.current) return;
    named.current = true;
    graph.current ??= json<Parameters<typeof loadGraph>[0]>('walk').then(loadGraph);
    graph.current.then((g) => stage.current?.map?.setStreets(streets(g))).catch(() => { graph.current = null; named.current = false; });
  }, [ready, playing]);
  /** A tap on a drop: that corner, as the next one to walk to. */
  const tap = view === 'walk' ? (at: LatLng) => {
    const m = stage.current?.map, near = spots.map((s) => ({ s, d: metres(s, at) })).sort((a, b) => a.d - b.d)[0];
    if (m && near && near.d < m.metersPerPx * 34) setTarget(near.s);
  } : undefined;

  const dayName = new Date(env.now()).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { weekday: 'long', timeZone: 'America/New_York' }).replace(/^./, (c) => c.toUpperCase());
  const miles = (m: number) => (m / 1609.34).toLocaleString(lang === 'es' ? 'es-US' : 'en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  /** Google Maps from wherever they are now, along our line: the corners, or on a long walk eight points of it. The start itself is never in the link. */
  const maps = useMemo(() => {
    if (!route) return '';
    const path = route.path, at = [0];
    for (let i = 1; i < path.length; i++) at.push(at[i - 1] + metres({ lat: path[i - 1][0], lng: path[i - 1][1] }, { lat: path[i][0], lng: path[i][1] }));
    const along = Array.from({ length: 9 }, (_, i) => path[at.findIndex((d) => d >= (at[at.length - 1] * (i + 1)) / 10)] ?? path[path.length - 1]);
    const pts = along.map(([a, b]) => `${a.toFixed(5)},${b.toFixed(5)}`);
    return `https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${pts[8]}&waypoints=${encodeURIComponent(pts.slice(0, 8).join('|'))}`;
  }, [route]);

  const playable = phase === 'on' && !lost && !!me && !outside;
  /** Nobody has checked anything yet: the crew's poster covers the map until they start. */
  const fresh = view === 'home' && !finds.length && phase !== 'after';
  const camera = (
      <label className="storm-shutter"><i aria-hidden="true"><CameraIcon /></i>{t('storm.spot.go')}<input type="file" accept="image/*" capture="environment" className="storm-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void spotPhoto(f); }} /></label>
  );
  const shown = !uid && !env.preview ? tally : score.points, rank = stormLevel(shown);
  /** The scoreboard: the shift, points and how far the next rank is, then the next patch. */
  const board = (todays > 0 || shown > 0 || waiting.length > 0 || coming > 0) && (
    <div className="storm-score" role="status">
      {phase === 'on' && todays > 0 && <><h2 className="storm-big">{t('storm.goal.won')}</h2><p className="storm-next">{t(todays === 1 ? 'storm.goal.wonOne' : 'storm.goal.wonBody', { n: num(todays) })}</p></>}
      <p><b className="storm-score-n">{num(shown)}</b> {t(!uid && !env.preview && waiting.length ? 'storm.pointsWaiting' : 'storm.points')}{rank.level && <span className="storm-level">{t(rank.level.id)}</span>}</p>
      {rank.next && adding && shown > 0 && <><span className="storm-meter" aria-hidden="true"><i style={{ width: `${Math.max(4, (100 * (shown - (rank.level?.from ?? 0))) / (rank.next.from - (rank.level?.from ?? 0)))}%` }} /></span><p className="storm-next">{t('storm.level.next', { n: num(rank.next.from - shown), level: t(rank.next.id) })}</p></>}
      {phase === 'on' && upNext && <p className="storm-upnext"><PatchArt id={upNext.id} size={44} /><span>{t('storm.patch.next', { name: patch.name(upNext) })} {t(upNext.n! - places === 1 ? 'storm.patch.moreOne' : 'storm.patch.more', { n: num(upNext.n! - places) })}</span></p>}
      {coming > 0 && <p className="storm-next">{t('storm.coming', { n: num(coming) })}</p>}
      {waiting.length > 0 && <p className="storm-next">{checkNote && uid ? t(checkNote) : t(uid || env.preview ? 'storm.check.now' : 'storm.check.signIn', { n: num(waiting.length) })}</p>}
    </div>
  );
  /** Problems the city has, sent in time to score or not. */
  const cityHas = Math.max(score.problems, prints.filter((p) => p.kind === 'problem' && reportOf.get(p.id)?.status === 'sent').length);
  const thanks = `${t(places === 1 ? 'storm.end.one' : 'storm.end', { n: num(places) })} ${cityHas ? `${t(cityHas === 1 ? 'storm.end.sentOne' : 'storm.end.sent', { n: num(cityHas) })} ` : ''}${t('storm.end.thanks')}`;
  const newsBox = news && (
    <div className={`storm-news${todo.length ? ' is-short' : ''}`} role="status">
      <h2 className="storm-big" tabIndex={-1}>{newsTitle(news.ps.length, news.city)}</h2>
      {!(news.city && todo.length) && <p>{news.ps.length === 1 && `${t(`storm.what.${news.ps[0].what ?? 'unsure'}`)}, ${placeName(news.ps[0])}. `}{!news.city && t('storm.news.way.body')}</p>}
    </div>
  );
  const onPhone = prints.filter((p) => p.state === 'todo' && saves.waiting.has(p.id)).length;
  const savedLine = onPhone > 0 && <p className="storm-note" role="status">{t(!uid && !env.preview ? 'storm.saved.signIn' : saves.refused ? 'storm.saved.refused' : onPhone === 1 ? 'storm.saved.one' : 'storm.saved', { n: num(onPhone) })}{!!uid && saves.refused && <> <button type="button" className="storm-x" onClick={saves.again}>{t('storm.saved.again')}</button></>}{!uid && !env.preview && view === 'walk' && <> <button type="button" className="storm-x" onClick={() => { const p = prints.find((x) => saves.waiting.has(x.id)); if (p) { setSending({ p, sent: true }); focusAsk(); } }}>{t('code.go')}</button></>}</p>;
  const undo = gone && <p className="storm-small storm-undo" role="status">{t('storm.todo.removed')} <button type="button" className="storm-x" onClick={() => { setPrint(gone.id, { state: 'todo', why: gone.why, rev: (gone.rev ?? 0) + 1 }); setGone(null); }}>{t('storm.todo.undo')}</button></p>;
  const todoList = todo.length > 0 && (
    <section className="storm-todo" aria-labelledby="storm-todo-h">
      <h2 id="storm-todo-h" className="storm-h3">{t(todo.length === 1 ? 'storm.todo.titleOne' : 'storm.todo.title', { n: num(todo.length) })}</h2>
      {!news && <p className="storm-how">{t(!adding ? 'storm.todo.late' : todo.length === 1 ? 'storm.todo.bodyOne' : 'storm.todo.body')}</p>}
      <ul>
        {todo.map((p, i) => (
          <li key={p.id}>
            <img src={p.thumb} alt="" width="64" height="64" />
            <span><b>{t(`storm.what.${p.what ?? 'unsure'}`)}</b>{placeName(p)}{p.why === 'looks_wrong' && <em>{t('storm.todo.looks')}</em>}</span>
            <button type="button" className={`btn ${i ? 'btn-secondary' : 'btn-primary'}`} aria-label={`${t('storm.todo.go')}: ${t(`storm.what.${p.what ?? 'unsure'}`)}, ${placeName(p)}`} onClick={() => { if (p.what === 'unsure' || saves.stuck.has(p.id)) { void report(p); return; } setSending({ p }); requestAnimationFrame(() => document.getElementById('storm-send-h')?.focus()); }}>{t('storm.todo.go')}</button>
            <button type="button" className="storm-x" aria-label={`${t('storm.todo.remove')}: ${t(`storm.what.${p.what ?? 'unsure'}`)}, ${placeName(p)}`} onClick={() => { setPrint(p.id, { state: 'no', why: 'removed' }); if (gone) void photos.drop(gone.id); setGone(p); }}>{t('storm.todo.remove')}</button>
          </li>
        ))}
      </ul>
    </section>
  );
  const sendCard = sending && (sending.sent
    ? <div className="storm-sent"><SignInGate storm="send" returnTo="/storm" onSignedIn={() => setRetry((n) => n + 1)} /><button type="button" className="storm-x" onClick={() => setSending(null)}>{t(view === 'walk' ? 'storm.walk.again' : 'storm.send.later')}</button></div>
    : <SendCard p={sending.p} onSend={(a) => sendIt(sending.p, a)} onForm={() => { void report(sending.p); }} onLater={() => setSending(null)} />);
  const gate = adding && !uid && !env.preview && (waiting.length > 0 || onPhone > 0) && <SignInGate storm returnTo="/storm" onSignedIn={() => setRetry((n) => n + 1)} />;
  const refused = prints.filter((p) => p.state === 'no' && p.why !== 'removed');
  // A photo that didn't count takes its drop back, so say why while they are still standing there.
  const noes = useRef(refused.length);
  useEffect(() => {
    const last = refused[refused.length - 1];
    if (refused.length > noes.current && viewNow.current === 'walk') setCheer({ big: t(last.why === 'wire' ? 'storm.cheer.wire' : 'storm.cheer.no'), small: t(`storm.why.${last.why ?? 'unclear_photo'}`), won: true });
    noes.current = refused.length;
  }, [refused.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const looks = todo.filter((p) => p.why === 'looks_wrong').length, looked = useRef(looks);
  useEffect(() => {
    if (looks > looked.current && viewNow.current === 'walk') setCheer({ big: t('storm.cheer.looks'), small: t('storm.cheer.looksBody'), won: true });
    looked.current = looks;
  }, [looks]); // eslint-disable-line react-hooks/exhaustive-deps
  // The new part of the stamp prints once, back on the first screen after a walk.
  const [from, setFrom] = useState<number | null>(null);
  useEffect(() => {
    if (view !== 'home') { setFrom(null); return; }
    const had = saved.shown?.hood === home?.hood ? saved.shown?.n ?? 0 : 0;
    if (home && home.n > had) { setFrom((f) => f ?? had); setSaved((s) => ({ ...s, shown: { hood: home.hood, n: home.n } })); }
  }, [view, home]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`storm-game is-${view}${view === 'pick' || view === 'shot' ? ' is-busy' : ''}${newsBox && todo.length ? ' is-next' : ''}${phase === 'after' ? ' is-over' : ''}${fresh ? ' is-fresh' : ''}${phase === 'before' ? ' is-locked' : ''}`} ref={top} tabIndex={-1}>
      {/* What makes an edge look cut by hand (StormPrint.css). */}
      <svg className="storm-vh" aria-hidden="true"><filter id="storm-cut" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="4" /><feDisplacementMap in="SourceGraphic" scale="5" xChannelSelector="R" yChannelSelector="G" /></filter></svg>
      <StormStage ref={stage} city={city} scene={scene} onTap={tap} onMe={view === 'walk' && me ? () => frame(500) : undefined} onFail={onFail} onReady={() => { setReady(true); stage.current?.map?.setInsets(room(view)); stage.current?.map?.flyCity(0); }}>
        <header className="storm-poster" ref={poster}>
          <h1>{t('storm.title')}</h1>
          {fresh && <p className="storm-tag">{t('storm.tag')}</p>}
          <p>{t('storm.dates')}</p>
        </header>
        {fresh && <img className="storm-crew" src={`${env.base}crew.webp`} width="1800" height="1200" alt={t('storm.crew.alt')} />}
        {view === 'walk' && (
          <div className="storm-hud">
            <button type="button" className="storm-quit" onClick={() => setView('home')}>{t(phase === 'on' ? 'storm.walk.done' : 'storm.back')}</button>
            {phase === 'on' && upNext && <span className="storm-upchip" role="img" aria-label={`${patch.name(upNext)}: ${t('storm.patch.of', { n: num(soFar(upNext, got)), of: num(upNext.n!) })}`}><PatchArt id={upNext.id} size={34} />{num(soFar(upNext, got))}/{num(upNext.n!)}</span>}
            {phase === 'on' && <span className="storm-pts"><b>{num(tally)}</b> {t('storm.pts')}</span>}
          </div>
        )}
        {tap && playable && !finds.length && !cheer && <p className="storm-taphint">{t('storm.roam.tap')}</p>}
        {cheer && view === 'walk' && (cheer.find
          ? <div className="storm-found" role="status"><i aria-hidden="true" /><div className="storm-found-photo"><img src={cheer.find.thumb} alt="" />{cheer.find.plus && <b>+10</b>}</div><strong>{cheer.big}</strong><span>{cheer.small}</span></div>
          : <div className={`storm-cheer${cheer.won ? ' is-won' : ''}${cheer.words ? ' is-words' : ''}`} role="status"><b>{cheer.big}</b><span>{cheer.small}</span></div>)}
      </StormStage>

      {film && <Film key={film.src} src={env.base + film.src} poster={env.base + film.poster} onDone={() => setFilm(null)} />}
      {how && !film && <HowTo walk={how === 'walk'} onVideo={() => setFilm(HOW_TO)} onDone={(go) => { setHow(null); if (go) setView('walk'); }} />}
      {award && (view === 'walk' || view === 'home') && (
        <div className="storm-award" role="status" key={award.id}><PatchArt id={award.id} size={148} /><p><small>{t('storm.patch.new')}</small><b>{patch.name(award)}</b><span>{t(`storm.patch.${award.id}.say`)}</span></p></div>
      )}
      <p className="storm-vh" role="status">{said}</p>
      <div className="storm-panel">
        {view === 'home' && (
          <>
            {newsBox ?? ((todays > 0 && phase === 'on') || fresh ? null : <p className="storm-lede">{phase === 'on' && finds.length ? t(today === DAYS[5] ? 'storm.day.last' : 'storm.day.open', { day: dayName, n: num(DAYS.length - DAYS.indexOf(today)) }) : phase === 'after' && places > 0 ? thanks : t(phase === 'after' ? 'storm.after' : 'storm.lock.body')}</p>)}
            {phase === 'before' && <Notify />}
            {msg && <p className="storm-msg" role="status">{msg}</p>}
            {undo}{sendCard ?? <>{todoList}{savedLine}</>}
            {board}
            {phase === 'on' && !board && <p className="storm-mission">{upNext && <PatchArt id={upNext.id} size={56} />}<b>{t(places ? 'storm.goal.again' : 'storm.goal.today')}</b></p>}
            {phase === 'on' && <button type="button" className={`btn ${todoList ? 'btn-secondary' : 'btn-primary'}`} onClick={startWalking}>{t(todays ? 'storm.walk.again' : 'storm.game.roam')}</button>}
            {phase === 'on' && !finds.length && <p className="storm-small storm-free">{t('storm.game.free')}</p>}
            {phase === 'before' ? <button type="button" className="btn btn-secondary" onClick={() => setFilm(FILM)}>{t('storm.film.again')}</button> : phase === 'on' && (
              <div className="storm-links"><button type="button" className="storm-x" onClick={() => setHow('look')}>{t('storm.howto')}</button><button type="button" className="storm-x" onClick={() => setFilm(FILM)}>{t('storm.film.again')}</button></div>
            )}
            {crewCard}
            {home && from !== null && home.n > from && <Quiet><Suspense fallback={null}><NewStamps home={home} from={from} /></Suspense></Quiet>}
            {!sending?.sent && gate}
            {/* Something to watch while they wait. Its words are English, so in Spanish the pictures take its place. */}
            {phase === 'before' && (lang === 'es' ? <button type="button" className="btn btn-secondary" onClick={() => setHow('look')}>{t('storm.howto')}</button> : (
              <section aria-labelledby="storm-howto-h"><h2 id="storm-howto-h" className="storm-h">{t('storm.howto')}</h2>
              <video className="storm-howto" src={env.base + HOW_TO.src} poster={env.base + HOW_TO.poster} width="720" height="900" controls muted loop playsInline autoPlay={!calm()} preload={calm() ? 'none' : 'metadata'} /></section>
            ))}
            {safety}
          </>
        )}

        {view === 'walk' && (
          <>
            {!sending && <h2 className="storm-vh" tabIndex={-1}>{t('storm.walk.title')}</h2>}
            {msg && <p className="storm-msg" role="status">{msg}</p>}
            {sendCard ?? <>
            {savedLine}
            {phase !== 'on' ? <p className="storm-how">{t('storm.after')}</p> : lost ? (
              <div className="storm-need" role="alert">
                <h3 className="storm-h3">{t(`storm.need.${lost}`)}</h3>
                <p>{t(`storm.need.${lost}.body`)}</p>
                <button type="button" className="btn btn-primary" onClick={() => { setLost(null); setAsked((n) => n + 1); }}>{t('storm.need.again')}</button>
                {lost === 'denied' && <button type="button" className="btn btn-secondary" onClick={() => { navigator.clipboard?.writeText(`${location.origin}/storm`).then(() => setCopied(true), () => {}); }}>{t(copied ? 'storm.need.copied' : 'storm.need.copy')}</button>}
                <Link to="/">{t('storm.need.form')}</Link>
              </div>
            ) : !me ? <p className="storm-how" role="status">{t('storm.need.finding')}</p> : outside && <p className="storm-how" role="status">{t('storm.need.outside')}</p>}
            {going && (
              <div className={`storm-going${arrived ? ' is-here' : ''}`}>
                <span className="storm-kind">{t(arrived ? 'storm.here' : target ? 'storm.roam.picked' : route ? 'storm.walk.next' : 'storm.roam.closest')}</span>
                <strong>{going.n}</strong>
                {(visited.has(going.id) || arrived || going.k > 0) && <span>{t(visited.has(going.id) ? 'storm.walk.seen' : arrived ? 'storm.here.body' : `storm.corner.${going.k}`)}</span>}
                {me && !arrived && <b className="storm-far">{far(going)}</b>}
              </div>
            )}
            {playable && beenHere && (
              <p className="storm-been"><svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true"><g fill="#F3B61F" stroke="#1C1838" strokeWidth="1.4"><ellipse cx="6" cy="9" rx="3" ry="4.6" /><ellipse cx="6" cy="16.5" rx="2.4" ry="2" /><ellipse cx="14" cy="5.5" rx="3" ry="4.6" /><ellipse cx="14" cy="13" rx="2.4" ry="2" /></g></svg>
                <span>{t(beenHere.open ? 'storm.been.open' : 'storm.been.closed', { what: shortLabel(beenHere.category, t), date: new Date(beenHere.at).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { month: 'long', day: 'numeric', timeZone: 'America/New_York' }) })}</span></p>
            )}
            {playable && (
              <div className="storm-acts">
                <button type="button" className="storm-x" onClick={() => { setSeed(0); setOffers(null); setStart({ lat: me.lat, lng: me.lng }); setView('pick'); }}>{t(route ? 'storm.walk.other' : 'storm.game.pick')}</button>
                {camera}
                {going ? <a href={route && !target ? maps : `https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${going.lat.toFixed(5)},${going.lng.toFixed(5)}`} target="_blank" rel="noopener">{t('storm.walk.way')}</a> : <span />}
              </div>
            )}
            {playable && env.preview && <button type="button" className="btn btn-ghost" onClick={() => { void env.preview!.photo().then(spotPhoto); }}>{env.preview.label}</button>}
            {playable && !todays && !beenHere && <p className="storm-small">{t('storm.roam.body')}</p>}
            </>}
          </>
        )}

        {view === 'pick' && (
          <>
            <div className="storm-bar"><h2 tabIndex={-1}>{t('storm.game.pick')}</h2><button type="button" className="storm-x" onClick={() => setView('walk')}>{t('storm.back')}</button></div>
            <fieldset className="storm-mins"><legend className="storm-vh">{t('storm.pick.long')}</legend>
              {MINUTES.map((m) => <label key={m} className={minutes === m ? 'is-on' : ''}><input type="radio" name="storm-min" checked={minutes === m} onChange={() => { setMinutes(m); setSeed(0); }} />{t(`storm.min.${m}`)}</label>)}
            </fieldset>
            <p className="storm-msg" role="status">{planning ? t('storm.pick.planning') : msg}</p>
            {route && <button type="button" className="storm-x" onClick={() => { setSaved((s) => ({ ...s, walk: null, at: Date.now() })); setView('walk'); }}>{t('storm.walk.drop')}</button>}
            {offers && start && !planning && (
              <>
                <ul className="storm-offers" key={`${seed}-${minutes}`} onScroll={onSlide}>
                  {STYLES.filter((s) => offers[s]).map((s) => {
                    // Cut so that one card in ten around the city is called one of the prettiest.
                    const r = offers[s]!;
                    const most = Math.max(...STYLES.map((x) => offers[x]?.stops.length ?? 0)), kind = (s === 'new' && r.stops.length < most) || (s === 'scenic' && r.nice < 36) ? 'other' : s;
                    const name = s === 'scenic' && r.landmark ? r.landmark : minutes >= 60 && r.hoods.length > 1 ? t('storm.offer.two', { a: r.hoods[0], b: r.hoods[1] }) : r.main ? t('storm.offer.around', { street: r.main }) : t(`storm.style.${s}`);
                    return (
                      <li key={s} data-style={s} className={style === s ? 'is-on' : ''}>
                        <button type="button" className="storm-offer" aria-pressed={style === s} onClick={(e) => { preview(s); e.currentTarget.parentElement!.scrollIntoView({ inline: 'center', block: 'nearest', behavior: calm() ? 'auto' : 'smooth' }); }}>
                          <span className="storm-kind">{t(`storm.style.${kind}`)}</span>
                          <strong>{name}</strong>
                          <span className="storm-facts"><b>{t('storm.offer.min', { n: num(Math.round(r.minutes)) })}</b><b>{t('storm.offer.mi', { n: miles(r.meters) })}</b><b>{t(r.stops.length === 1 ? 'storm.offer.corner' : 'storm.offer.corners', { n: num(r.stops.length) })}</b>{r.climb > 18 * (r.meters / 1000) && <b>{t('storm.offer.hilly')}</b>}</span>
                          {r.nice >= 62 && <span className="storm-nice">{t('storm.nice.5')}</span>}
                          {r.longer && <span className="storm-small">{t('storm.offer.longer')}</span>}
                        </button>
                        <button type="button" className={`btn ${style === s ? 'btn-primary' : 'btn-secondary'}`} aria-label={`${t('storm.offer.take')}: ${name}`} onClick={() => take(r)}>{t('storm.offer.take')}</button>
                      </li>
                    );
                  })}
                </ul>
                <button type="button" className="btn btn-ghost" onClick={() => setSeed((n) => n + 1)}>{t('storm.pick.more')}</button>
              </>
            )}
          </>
        )}

        {view === 'shot' && (
          <>
            <div className="storm-bar storm-bar-slim"><h2 tabIndex={-1}>{t(reading || !shot ? 'storm.shot.reading' : 'storm.roll.what')}</h2></div>
            {shot && url && place && (
              <div className={`storm-print${developing ? ' is-done' : ''}`} key={shot.id}>
                <div className="storm-photo"><img src={url} alt={t('storm.roll.alt')} /></div>
                {developing && plus && <b className="storm-plus" aria-hidden="true">+10</b>}
                <div className="storm-at">
                  <strong className="storm-place">{placeName({ place: place.name, near: place.near })}</strong>
                  {!developing && <button type="button" className="storm-x" onClick={retake}>{t('storm.shot.retake')}</button>}
                </div>
                <div className="storm-ask">
                  {!asking ? (
                    <>
                      <p className="storm-vh label" tabIndex={-1}>{t('storm.roll.what')}</p>
                      <p className="storm-msg" role="status">{msg ?? (again && !developing ? t(`storm.why.${again}`) : null)}</p>
                      <div className="storm-two">
                        <button type="button" className="btn storm-clear" aria-disabled={!!again && !developing} disabled={developing} onClick={() => commit('clear')}>{t('storm.roll.clear')}<small aria-hidden="true">+10</small><span className="storm-vh">{t('storm.roll.ten')}</span></button>
                        <button type="button" className="btn btn-primary" aria-disabled={again === 'same_photo' && !developing} disabled={developing} onClick={() => { if (again === 'same_photo') setMsg(t('storm.why.same_photo')); else { setAsking(true); setMsg(null); focusAsk(); } }}>{t('storm.roll.problem')}<small>{t('storm.roll.twenty')}</small></button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="label" tabIndex={-1}>{t('storm.roll.kind')}</p>
                      <p className="storm-wire">{t('storm.roll.wire')}</p>
                      {msg && <p className="storm-msg storm-stop" role="alert">{msg}</p>}
                      <ul className="storm-what">{WHAT.map((k) => <li key={k}><button type="button" disabled={developing} onClick={() => { commit('problem', k); }}>{k === 'unsure' ? <CategoryIcon k={k} size={40} /> : <i className={`storm-kindpic is-${k}`} style={{ backgroundImage: `url(${env.base}kinds.webp)` }} aria-hidden="true" />}{t(`storm.what.${k}`)}</button></li>)}</ul>
                      <div className="storm-links"><button type="button" className="storm-x" onClick={() => { setAsking(false); setMsg(null); focusAsk(); }}>{t('storm.back')}</button></div>
                    </>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {view === 'home' && (
          <>
            <Patches tally={got} over={phase === 'after'} />
            {refused.length > 0 && (
              <section aria-labelledby="storm-no-h"><h2 id="storm-no-h" className="storm-h">{t('storm.no.title')}</h2>
                <ul className="storm-nos">{refused.map((p) => <li key={p.id}><img src={p.thumb} alt="" width="48" height="48" /><span>{t(`storm.why.${p.why ?? 'unclear_photo'}`)}</span></li>)}</ul></section>
            )}
            {home && <Quiet><Suspense fallback={null}><PostcardView home={home} places={places} sent={cityHas} /></Suspense></Quiet>}
            {(home || days.size > 0) && <Quiet><Suspense fallback={null}><Passport home={from === null ? home : null /* already on this screen, printing */} days={days} dayList={DAYS} over={phase === 'after'} /></Suspense></Quiet>}
          </>
        )}
      </div>
    </div>
  );
}
