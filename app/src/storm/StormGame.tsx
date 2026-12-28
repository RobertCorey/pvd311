import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type UIEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { STORM_KINDS, stormPhase, stormPhotosOpen } from '@shared/storm';
import { drainKind, etDay, stormLevel, stormScore, type StormCheck } from '@shared/stormPoints';
import { ApiError } from '../api/types';
import CategoryIcon from '../components/CategoryIcon';
import SignInGate from '../components/SignInGate';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { useSession } from '../lib/auth';
import { sentDrafts } from '../lib/draft';
import { useSavedReports } from './useSavedReports';
import { homeOf } from './home';
import { hoodOfSync, loadNeighborhoods, type NeighborhoodTable } from '../lib/neighborhoods';
import { env, type StormReportItem } from './env';
import type { CityJson, Corner, Find } from './map';
import Quiet from './Quiet';
import { develop, merge, metres, photos, repeats, roll, type Print, type Shot } from './roll';
import { loadGraph, planOffers, type Graph, type Minutes, type Offers, type Route, type Style } from './route';
import StormStage, { type StageHandle } from './StormStage';
import './StormGame.css';

const Passport = lazy(() => import('./Passport'));
const NewStamps = lazy(() => import('./NewStamps'));
const Spotted = lazy(() => import('./Spotted'));
const PostcardView = lazy(() => import('./PostcardView'));

const DAYS = ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
const MINUTES: Minutes[] = [20, 40, 60, 120];
const STYLES: Style[] = ['scenic', 'winding', 'new'];
/** What a problem photo can be, besides a drain: the walk's own list, then anything at all. */
const WHAT = [...STORM_KINDS, 'unsure'] as const;
const KEY = 'fixmypvd.storm.v1';

type LatLng = { lat: number; lng: number };
type Spot = Corner & { hood: string; w: number };
/** The chosen walk as kept on the phone. Never sent anywhere. */
interface Walk { route: Route; start: LatLng; day: string }
interface Saved { walk: Walk | null; /** When the walk was chosen: with two tabs open, the later one stands. */ at?: number; prints: Print[]; /** How much of the neighborhood's stamp was already shown. */ shown?: { hood: string; n: number } }
type View = 'home' | 'pick' | 'roam' | 'walk' | 'roll' | 'done';

/** A photo's place. `raw` is where the photo itself says it was, when that is not exactly the corner. */
interface Place { at: LatLng; raw?: LatLng; corner: string | null; name: string; near: boolean; /** We only think so: the photo doesn't say. */ guessed?: boolean }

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
const join = (mine: Saved): Saved => { const o = load(), later = (o.at ?? 0) > (mine.at ?? 0); return { walk: later ? o.walk : mine.walk, at: Math.max(o.at ?? 0, mine.at ?? 0), prints: merge(mine.prints, o.prints), shown: mine.shown ?? o.shown }; };
/** A walk that ends at the corner where it starts begins with that corner. */
const fromStart = (r: Route, at: LatLng): Route => { const st = r.stops, last = st[st.length - 1]; return st.length > 1 && metres(last, at) < 45 && metres(st[0], at) > 45 ? { ...r, stops: [last, ...st.slice(0, -1)] } : r; };
/** Answers from the photo check that will be the same next time. Everything else is tried again. */
const FINAL: Record<string, string> = { invalid_photo: 'unclear_photo', outside_providence: 'outside', storm_closed: 'closed' };
/** One hole in the storm, opened and closed for people who have none yet: the whole idea before a word of it. */
const DEMO: Find = { id: 'demo', lat: 41.8075, lng: -71.4135, kind: 'clear', r: 1500 };
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const json = async <T,>(name: string): Promise<T> => { const r = await fetch(`${env.base}${name}.json`); if (!r.ok) throw new Error(`${name} ${r.status}`); return (await r.json()) as T; };

/** Room the map leaves for what floats over it: the title at home, the hint and the zoom buttons elsewhere. */
const insets = (v: View) => ({ top: v === 'home' ? 34 : v === 'pick' || v === 'roll' || v === 'roam' ? 38 : 0, right: v === 'home' ? 0 : 46, bottom: 0, left: v === 'home' ? 20 : 0 });

/** The After-Storm Walk as a game: pick a walk, put the phone away, photograph what you pass, then develop the photos at
 *  home and watch the storm open over every place you looked. Rules: shared/stormPoints.ts. Design:
 *  a clear drain never reaches the city, a problem goes through the normal report form, nothing compares people. */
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

  const [view, setViewNow] = useState<View>(() => { const s = load(), sent = sentDrafts.all(); return s.walk && phase !== 'after' && !walked(s, today) && !s.prints.some((p) => p.kind === 'problem' && !p.told && sent.includes(p.id)) ? 'walk' : 'home'; });
  const over = !!walk && walked(saved, today);
  const show = useCallback((v: View) => {
    setViewNow(v); setMsg(null);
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
  /** Said out loud to screen readers, from a line that never leaves the page. */
  const [said, setSaid] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  // ── What the server knows: checked photos and sent reports ──
  const [checks, setChecks] = useState<StormCheck[]>([]);
  const [listed, setListed] = useState<StormReportItem[] | null>(null);
  const reports = useMemo(() => (listed ?? []).filter((x) => !!x.createdAt && stormPhotosOpen(Date.parse(x.createdAt)) && x.status !== 'rejected'), [listed]);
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
      else if (r.verdict === 'problem') { settle({ kind: 'problem', what: 'storm_drain', state: 'todo', why: 'looks_blocked', at: r.check.at, ...p.raw }); return; }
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
  const [handed] = useState(() => new Set(sentDrafts.all())); // sent from the form on this phone, maybe not on the server's list yet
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
    for (const p of prints) if (p.kind === 'problem' && p.state !== 'no') { add(p.what ?? 'storm_drain'); if (reportOf.get(p.id)?.status === 'sent') city.add(p.what ?? 'storm_drain'); }
    for (const x of reports) if (!prints.some((p) => p.id === x.clientId)) add(x.category);
    for (const x of reports) if (x.status === 'sent') city.add(x.category);
    return { found, city };
  }, [prints, reports, reportOf]);
  /** With the photos still waiting for their check: what they see add up while sorting. */
  const hoped = { ...scored, checks: [...scored.checks, ...waiting.map(asCheck)] }, tally = stormScore(hoped).points;
  const adds = (p: Print) => stormScore(p.kind === 'clear' ? { ...hoped, checks: [...hoped.checks, asCheck(p)] } : { ...hoped, found: [...hoped.found, p] }).points > tally;
  const { level, next } = stormLevel(score.points);
  const short = home ? home.of - home.n : 0, hoodLine = phase === 'on' && home && short > 0 ? t(short === 1 ? 'storm.hood.leftOne' : 'storm.hood.left', { n: num(short), hood: home.hood }) : '';
  const todo = prints.filter((p) => p.state === 'todo' && !reportOf.has(p.id) && !left(p.id));
  const coming = reports.filter((r) => r.status !== 'sent').length + prints.filter((p) => p.state === 'todo' && p.day === today && left(p.id) && !saves.waiting.has(p.id) && !reportOf.has(p.id)).length;
  const placeName = (p: { place: string; near?: boolean }) => (p.near ? t('storm.near', { place: p.place }) : p.place);

  /** Places, not photos: a clear drain and a pothole on one corner are one place. */
  const places = useMemo(() => finds.reduce<LatLng[]>((o, f) => (o.some((x) => metres(x, f) < 45) ? o : [...o, f]), []).length, [finds]);
  // News of a report since last time: it left this phone, or the city has it. Said once each, with the map going there.
  const [news, setNews] = useState<{ ps: Print[]; city: boolean } | null>(null);
  useEffect(() => {
    if (news || !saves.known || (view !== 'home' && view !== 'walk')) return;
    const mine = prints.filter((x) => x.kind === 'problem' && x.state !== 'no'), has = mine.filter((x) => x.told !== 'city' && reportOf.get(x.id)?.status === 'sent');
    const ps = has.length ? has : mine.filter((x) => !x.told && (reportOf.has(x.id) ? reportOf.get(x.id)!.status !== 'rejected' : left(x.id) && !saves.waiting.has(x.id)));
    if (!ps.length) return;
    setNews({ ps, city: has.length > 0 });
    setSaved((s) => ({ ...s, prints: s.prints.map((x) => (ps.some((p) => p.id === x.id) ? { ...x, told: has.length ? 'city' : 'way' } : x)) }));
  }, [prints, reportOf, saves, view, news]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { for (const id of reportOf.keys()) void photos.drop(id); }, [reportOf]);

  // ── Picking a walk ──
  const graph = useRef<Promise<Graph> | null>(null);
  const [start, setStart] = useState<LatLng | null>(null);
  const [minutes, setMinutes] = useState<Minutes>(40);
  const [seed, setSeed] = useState(0);
  const [offers, setOffers] = useState<Offers | null>(null);
  const [style, setStyle] = useState<Style | null>(null);
  const [planning, setPlanning] = useState(false);
  const [where, setWhere] = useState('');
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
  const begin = (at: LatLng) => { setSeed(0); setStart({ lat: at.lat, lng: at.lng }); setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) top.current?.querySelector<HTMLElement>('.storm-panel h2')?.focus({ preventScroll: true }); }, 60); };
  const useMine = () => { setMsg(t('storm.pick.finding')); env.locate().then(begin, () => setMsg(t('storm.pick.denied'))); };
  const search = (e: FormEvent) => {
    e.preventDefault();
    if (!where.trim()) return;
    setMsg(t('storm.pick.finding'));
    env.geocode(where.trim()).then((h) => { if (h) begin(h); else setMsg(t('storm.pick.notFound')); }).catch(() => setMsg(t('storm.pick.notFound')));
  };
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
  const take = (r: Route) => { track('storm_walk', { category: r.style ?? 'new', meta: String(Math.round(r.minutes)) }); setSaved((s) => ({ ...s, walk: { route: r, start: start!, day: today }, at: Date.now() })); setView('walk'); };

  // ── Developing the roll ──
  const [shots, setShots] = useState<Shot[]>([]);
  const [me, setMe] = useState<LatLng | null>(null); // where they are, in free roam
  const [bad, setBad] = useState(0);
  useEffect(() => { let live = true; void roll.load().then((l) => { if (live && l.length) setShots((now) => (now.length ? now : l)); }); return () => { live = false; }; }, []);
  const [progress, setProgress] = useState<{ n: number; of: number } | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [asking, setAsking] = useState(false); // "There's a problem" was tapped: what kind?
  const shot = shots[0] ?? null;
  const url = useMemo(() => (shot ? URL.createObjectURL(shot.photo) : null), [shot]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const nameAt = useCallback((at: LatLng): Place => {
    let best: Spot | null = null, d = Infinity;
    for (const s of spots) { const m = metres(s, at); if (m < d) { d = m; best = s; } }
    if (!best) return { at, corner: null, name: '', near: false };
    return d <= 45 ? { at: { lat: best.lat, lng: best.lng }, raw: at, corner: best.id, name: best.n, near: false } : { at, corner: null, name: best.n, near: true };
  }, [spots]);
  const lastShot = useRef<{ takenAt: number | null; corner: string | null } | null>(null);
  /** Where a photo was probably taken: what the photo says, else the next corner of the walk not used yet. */
  const guess = useCallback((s: Shot, used: ReadonlySet<string>): Place | null => {
    if (s.asked) return null;
    if (s.gps && hoodsGeo && hoodOfSync(hoodsGeo, s.gps.lat, s.gps.lng)) return nameAt(s.gps);
    // Two photos within a minute and a half were taken at one corner.
    const same = lastShot.current, near = same?.takenAt && s.takenAt && Math.abs(s.takenAt - same.takenAt) < 90_000 ? spots.find((x) => x.id === same.corner) : null;
    const stop = near ?? (over ? null : walk?.route.stops.find((x) => !used.has(x.id)));
    return stop ? { at: { lat: stop.lat, lng: stop.lng }, corner: stop.id, name: stop.n, near: false, guessed: true } : null;
  }, [hoodsGeo, nameAt, walk, over, spots]);
  const lastPlace = useRef<LatLng | null>(null);
  useEffect(() => {
    if (!shot || view !== 'roll' || !spots.length) return;
    const g = guess(shot, visited);
    setPlace(g); setAsking(false); setMsg(null);
    const m = stage.current?.map, near = g?.at ?? lastPlace.current;
    if (near) m?.flyTo(near.lat, near.lng, 0.22, 700); else if (walk) m?.flyFit(walk.route.path, 700); else m?.flyCity(500);
  }, [shot, view, spots]); // eslint-disable-line react-hooks/exhaustive-deps
  const placeDay = shot?.day ?? (shot?.takenAt && DAYS.includes(etDay(shot.takenAt)) && etDay(shot.takenAt) <= today ? etDay(shot.takenAt) : DAYS.includes(today) ? today : DAYS[DAYS.length - 1]);
  /** Already checked: said before they tap, not after. */
  const mine = shot && place ? { dhash: shot.dhash, day: placeDay, corner: place.corner, ...place.at } : null;
  // A broken sign here says nothing about the drain, so only drains repeat a drain.
  const again = mine && (repeats(prints, mine) === 'same_photo' ? 'same_photo' : repeats(prints.filter((p) => p.kind === 'clear' || drainKind(p.what) === 'storm_drain'), mine));

  const sorted = useRef(0); // photos that counted since the last pick
  const pickPhotos = async (files: File[]) => {
    if (!files.length) return;
    track('storm_roll', { category: String(files.length) });
    setBad(0); setView('roll'); if (!shots.length) sorted.current = 0;
    const out: Shot[] = [];
    let failed = 0;
    for (const [i, f] of files.entries()) { // one at a time: twenty 12-megapixel photos at once would end the page
      setProgress({ n: i + 1, of: files.length });
      const s = await develop(f);
      if (s && [...shots, ...out].some((x) => x.dhash && x.dhash === s.dhash && x.takenAt === s.takenAt)) continue; // the same file picked twice
      if (s) { await photos.put(s.id, s.photo); out.push(s); } else failed++;
    }
    out.sort((a, b) => (a.takenAt ?? Infinity) - (b.takenAt ?? Infinity) || 0);
    setProgress(null); setBad(failed); setShots([...shots, ...out]); roll.add(out);
    if (!out.length && !shots.length) { setViewNow('home'); setMsg(t('storm.roll.bad')); }
  };
  /** One photo taken in the app, standing at the drain: it knows where and when, and goes straight to its question. */
  const spotFrom = useRef<View>('walk');
  const spotPhoto = async (f: File | undefined) => {
    if (!f) return;
    spotFrom.current = view;
    track('storm_roll', { category: 'spot' });
    setBad(0); setProgress({ n: 1, of: 1 }); setView('roll'); sorted.current = 0;
    const [s, at] = await Promise.all([develop(f), env.preview ? me : env.locate(true).catch(() => null)]);
    setProgress(null);
    if (!s) { setViewNow(spotFrom.current); setMsg(t('storm.roll.bad')); return; }
    const now: Shot = { ...s, gps: s.gps ?? at, takenAt: s.takenAt ?? env.now(), spot: true };
    await photos.put(now.id, now.photo);
    roll.add([now]); setShots([now, ...shots]);
  };
  const focusAsk = () => setTimeout(() => top.current?.querySelector<HTMLElement>('.storm-ask .label')?.focus({ preventScroll: true }), 60);
  const nextShot = (added?: Print) => {
    const left = shots.slice(1), seen: LatLng[] = [...finds, ...(added ? [added] : [])];
    setShots(left);
    if (shot?.spot && added) {
      const more = walk && !over && walk.route.stops.some((x) => x.id !== added.corner && !visited.has(x.id));
      setView(spotFrom.current === 'roam' ? 'roam' : more ? 'walk' : 'done');
      if (added.kind === 'problem') void report(added); // still standing there: the form, with the photo and the place in it
      return;
    }
    if (left.length) { top.current?.scrollIntoView({ block: 'start' }); focusAsk(); return; }
    if (!seen.length) { setView('home'); return; }
    if (!sorted.current) { setViewNow('home'); setMsg(t('storm.done.none')); return; }
    setView('done'); stage.current?.map?.flyFit(seen.map((f): [number, number] => [f.lat, f.lng]), 1400, 60);
  };
  const skip = () => { if (shot) { roll.remove(shot.id); void photos.drop(shot.id); } nextShot(); };
  const nearest = useMemo(() => {
    const at = place?.at ?? lastPlace.current;
    return at && shot ? spots.filter((s) => !walk?.route.stops.some((x) => x.id === s.id)).map((s) => ({ s, d: metres(s, at) })).sort((a, b) => a.d - b.d).slice(0, 8).map((x) => x.s) : [];
  }, [spots, place, shot, walk]);
  const byName = useMemo(() => [...spots].sort((a, b) => a.n.localeCompare(b.n)), [spots]);
  const [developing, setDeveloping] = useState(false);
  const [plus, setPlus] = useState(false); // this one adds points
  /** No idea where it was taken: the closest corners to the last photo, or to where the walk began. */
  const maybe = useMemo(() => {
    const at = (shot?.spot && me) || lastPlace.current || finds[finds.length - 1] || walk?.start;
    return shot && !place && at ? spots.map((s) => ({ s, d: metres(s, at) })).sort((a, b) => a.d - b.d).slice(0, 4).map((x) => x.s) : [];
  }, [shot, place, spots, finds, walk, me]);
  const pickCorner = (s: Spot) => { setPlace({ at: { lat: s.lat, lng: s.lng }, corner: s.id, name: s.n, near: false }); setMsg(null); stage.current?.map?.flyTo(s.lat, s.lng, 0.22, 500); };
  const commit = (kind: 'clear' | 'problem', what?: string) => {
    if (!shot || !place || developing) return;
    // A clear drain is scored by its corner; a problem keeps the photo's own spot, which is what the city needs.
    const at = kind === 'problem' && place.raw ? place.raw : place.at;
    const p: Print = { id: shot.id, thumb: shot.thumb, day: placeDay, lat: at.lat, lng: at.lng, corner: place.corner, place: place.name, near: place.near, hood: hoodsGeo && hoodOfSync(hoodsGeo, at.lat, at.lng), kind, what, ...(kind === 'clear' && place.raw ? { raw: place.raw } : {}), ...(kind === 'clear' && place.guessed ? { guessed: true } : {}), dhash: shot.dhash, state: kind === 'clear' ? 'new' : 'todo' };
    const why = kind === 'clear' ? again : prints.some((x) => x.kind === 'problem' && x.what === what && repeats([x], p)) ? 'same_place' : null;
    if (why) { setMsg(t(`storm.why.${why}`)); return; }
    track('storm_find', { category: what ?? 'clear', meta: shot.spot ? 'spot' : 'home' }); sorted.current++;
    setPlus(adds(p)); setDeveloping(true); lastPlace.current = at; lastShot.current = { takenAt: shot.takenAt, corner: place.corner };
    setSaved((s) => ({ ...s, prints: [...s.prints, p] })); roll.remove(shot.id);
    setSaid(`${t(kind === 'clear' ? 'storm.roll.clear' : `storm.what.${what}`)}. ${t('storm.roll.left', { n: num(shots.length - 1) })}`);
    stage.current?.map?.burst(p.id);
    if (navigator.vibrate) try { navigator.vibrate(18); } catch { /* not allowed */ }
    setTimeout(() => { setDeveloping(false); nextShot(p); }, 950);
  };
  const [unsure, setUnsure] = useState<string | null>(null); // the to-do whose corner was only our guess, being asked about
  const [gone, setGone] = useState<Print | null>(null); // the to-do just removed: one step back
  /** Not at that corner after all: the photo goes back to be sorted, with no guess this time. */
  const moveIt = async (p: Print) => {
    const photo = await photos.get(p.id).catch(() => null);
    if (!photo) { setMsg(t('storm.why.lost')); return; }
    const s: Shot = { id: crypto.randomUUID(), photo, thumb: p.thumb, takenAt: null, day: p.day, gps: null, dhash: p.dhash, asked: true };
    await photos.put(s.id, photo);
    setPrint(p.id, { state: 'no', why: 'removed' }); void photos.drop(p.id);
    roll.add([s]); setShots([s, ...shots]); setView('roll');
  };
  const report = async (p: Print) => {
    const kept = saves.stuck.has(p.id) ? saves.find(p.id)?.report : null;
    const photo = kept ? await kept.photo?.arrayBuffer().then((b) => new Blob([b], { type: 'image/jpeg' }), () => photos.get(p.id)) ?? null : await photos.get(p.id).catch(() => null);
    if (await env.toForm(p, photo, kept)) {
      if (kept) { sentDrafts.remove(p.id); await saves.forget(p.id); }
      nav(`/?resume=1&c=${kept?.category ?? p.what ?? 'storm_drain'}`);
    } else setMsg(t('storm.roll.formFailed'));
  };

  // ── Free roam: no route, just every corner and the closest ones ──
  const [following, setFollowing] = useState(false);
  const [target, setTarget] = useState<Spot | null>(null);
  useEffect(() => { void navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') setFollowing(true); }).catch(() => {}); }, []);
  const seenMe = useRef(false);
  useEffect(() => {
    if (view !== 'roam' || !following) return;
    seenMe.current = false;
    return env.watch((at) => {
      setMe(at);
      if (!seenMe.current) { seenMe.current = true; if (hoodsGeo && hoodOfSync(hoodsGeo, at.lat, at.lng)) stage.current?.map?.flyTo(at.lat, at.lng, 0.2, 900); }
    }, () => { if (!seenMe.current) { setFollowing(false); setMsg(t('storm.roam.denied')); } });
  }, [view, following, hoodsGeo]); // eslint-disable-line react-hooks/exhaustive-deps
  const around = me ?? finds[finds.length - 1] ?? null;
  const closest = useMemo(() => (view === 'roam' && around ? spots.filter((s) => !visited.has(s.id)).map((s) => ({ s, d: metres(s, around) })).sort((a, b) => a.d - b.d).slice(0, 4).map((x) => x.s) : []), [view, around, spots, visited]);
  const going = target ?? (me ? closest[0] ?? null : null);
  const choose = (s: Spot) => { setTarget(s); stage.current?.map?.flyTo(s.lat, s.lng, 0.2, 500); };
  const far = (s: LatLng) => { if (!me) return ''; const ft = metres(s, me) * 3.281; return ft < 1000 ? t('storm.roam.ft', { n: num(Math.max(50, Math.round(ft / 50) * 50)) }) : t('storm.offer.mi', { n: miles(ft / 3.281) }); };

  const startName = start ? nameAt(start).name : '';

  // ── The map's scene ──
  const [demo, setDemo] = useState(false);
  const showDemo = view === 'home' && !finds.length && phase !== 'after';
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!ready || !showDemo || calm()) return;
    const on = setTimeout(() => { setDemo(true); stage.current?.map?.burst(DEMO.id); }, 900);
    const off = setTimeout(() => { setDemo(false); stage.current?.map?.close(DEMO); }, 4200);
    return () => { clearTimeout(on); clearTimeout(off); setDemo(false); };
  }, [ready, showDemo]);
  /** What floats over the map right now, for the camera and the names printed on it. */
  const room = (v: View) => { const el = poster.current?.querySelector('p'); return { ...insets(v), title: v === 'home' && el ? { w: poster.current!.offsetLeft + poster.current!.querySelector('h1')!.offsetWidth, h: poster.current!.offsetTop + el.offsetTop + el.offsetHeight + 4 } : undefined }; };
  const offer = view === 'pick' && style ? offers?.[style] ?? null : null;
  const drawn = view === 'pick' ? offer : view === 'walk' ? walk?.route ?? null : null;
  const scene = useMemo(() => ({
    finds: demo ? [...finds, DEMO] : finds, hood: home?.hood ?? null, corners: spots, over: phase === 'after',
    route: drawn?.path ?? (view === 'roll' && shot && !place ? walk?.route.path ?? null : null), stops: drawn?.stops ?? [], start: view === 'pick' ? start : view === 'walk' ? walk?.start ?? null : view === 'roam' ? me : null, target: view === 'roam' ? going : null,
    ...(view === 'roll' && place ? { stops: [], start: place.at } : {}),
  }), [finds, demo, home, spots, phase, drawn, view, start, walk, place, shot, me, going]);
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
    if (view === 'walk' && walk) m.flyFit(walk.route.path); else if (view === 'home') m.flyCity(); else if (view === 'roam') { const at = target ?? around; if (at) m.flyTo(at.lat, at.lng, 0.2, 700); else m.flyCity(); }
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const tap = view === 'pick' ? begin : view === 'roll' && shot ? (at: LatLng) => { if (hoodsGeo && hoodOfSync(hoodsGeo, at.lat, at.lng)) { setPlace({ ...nameAt(at), raw: at }); setMsg(null); const m = stage.current?.map; if (m && m.metersPerPx > 7) m.flyTo(at.lat, at.lng, 0.2, 600); } else setMsg(t('storm.why.outside')); } : view === 'roam' ? (at: LatLng) => {
    const m = stage.current?.map, near = spots.map((s) => ({ s, d: metres(s, at) })).sort((a, b) => a.d - b.d)[0];
    if (m && near && near.d < m.metersPerPx * 34) setTarget(near.s);
  } : undefined;

  const dayName = new Date(env.now()).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { weekday: 'long', timeZone: 'America/New_York' }).replace(/^./, (c) => c.toUpperCase());
  const miles = (m: number) => (m / 1609.34).toLocaleString(lang === 'es' ? 'es-US' : 'en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  /** Google Maps from wherever they are now, along our line: the corners, or on a long walk eight points of it. The start itself is never in the link. */
  const maps = useMemo(() => {
    if (!walk) return '';
    const path = walk.route.path, at = [0];
    for (let i = 1; i < path.length; i++) at.push(at[i - 1] + metres({ lat: path[i - 1][0], lng: path[i - 1][1] }, { lat: path[i][0], lng: path[i][1] }));
    const along = Array.from({ length: 9 }, (_, i) => path[at.findIndex((d) => d >= (at[at.length - 1] * (i + 1)) / 10)] ?? path[path.length - 1]);
    const pts = along.map(([a, b]) => `${a.toFixed(5)},${b.toFixed(5)}`);
    return `https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${pts[8]}&waypoints=${encodeURIComponent(pts.slice(0, 8).join('|'))}`;
  }, [walk]);
  const fromReddit = /reddit/i.test(`${navigator.userAgent} ${document.referrer} ${location.search}`);

  const fileButton = (label: string, cls: string) => (
    <>
      <label className={`btn ${cls}`}>{label}<input type="file" accept="image/*" multiple className="storm-file" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void pickPhotos(f); }} /></label>
      {env.preview && <button type="button" className="btn btn-ghost" onClick={() => { void env.preview!.photos().then(pickPhotos); }}>{env.preview.label}</button>}
    </>
  );
  const spotButton = (cls: string) => (
    <>
      <label className={`btn ${cls}`}>{t('storm.spot.go')}<input type="file" accept="image/*" capture="environment" className="storm-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void spotPhoto(f); }} /></label>
      {env.preview && <button type="button" className="btn btn-ghost" onClick={() => { void env.preview!.photos().then((l) => spotPhoto(l[prints.length % l.length])); }}>{env.preview.spot}</button>}
    </>
  );
  const scoreLine = score.points > 0 || waiting.length > 0 || coming > 0 ? (
    <div className="storm-score" role="status">
      <p><b className="storm-score-n">{num(!uid && !env.preview ? tally : score.points)}</b> {t(!uid && !env.preview && waiting.length ? 'storm.pointsWaiting' : 'storm.points')}{level && <span className="storm-level">{t(level.id)}</span>}</p>
      {next && adding && score.points > 0 && <p className="storm-next">{t('storm.level.next', { n: num(next.from - score.points), level: t(next.id) })}</p>}
      {coming > 0 && <p className="storm-next">{t('storm.coming', { n: num(coming) })}</p>}
      {waiting.length > 0 && <p className="storm-next">{checkNote && uid ? t(checkNote) : t(uid || env.preview ? 'storm.check.now' : 'storm.check.signIn', { n: num(waiting.length) })}</p>}
    </div>
  ) : null;
  /** Problems the city has, sent in time to score or not. */
  const cityHas = Math.max(score.problems, prints.filter((p) => p.kind === 'problem' && reportOf.get(p.id)?.status === 'sent').length);
  const thanks = `${t(places === 1 ? 'storm.end.one' : 'storm.end', { n: num(places) })} ${cityHas ? `${t(cityHas === 1 ? 'storm.end.sentOne' : 'storm.end.sent', { n: num(cityHas) })} ` : ''}${t('storm.end.thanks')}`;
  const newsBox = news && (
    <div className={`storm-news${todo.length ? ' is-short' : ''}`} role="status">
      <h2 className="storm-big" tabIndex={-1}>{news.city && !adding ? t('storm.news.late') : news.ps.length === 1 ? t(news.city ? 'storm.news.city' : 'storm.news.way') : t(news.city ? 'storm.news.cityMany' : 'storm.news.wayMany', { n: num(news.ps.length) })}</h2>
      {!(news.city && todo.length) && <p>{news.ps.length === 1 && `${t(`storm.what.${news.ps[0].what ?? 'storm_drain'}`)}, ${placeName(news.ps[0])}. `}{t(news.city ? 'storm.news.city.body' : 'storm.news.way.body')}</p>}
    </div>
  );
  const onPhone = prints.filter((p) => p.state === 'todo' && saves.waiting.has(p.id)).length;
  const savedLine = onPhone > 0 && <p className="storm-note" role="status">{t(!uid && !env.preview ? 'storm.saved.signIn' : saves.refused ? 'storm.saved.refused' : onPhone === 1 ? 'storm.saved.one' : 'storm.saved', { n: num(onPhone) })}{!!uid && saves.refused && <> <button type="button" className="storm-x" onClick={saves.again}>{t('storm.saved.again')}</button></>}</p>;
  const undo = gone && <p className="storm-small storm-undo" role="status">{t('storm.todo.removed')} <button type="button" className="storm-x" onClick={() => { setPrint(gone.id, { state: 'todo', why: gone.why, rev: (gone.rev ?? 0) + 1 }); setGone(null); }}>{t('storm.todo.undo')}</button></p>;
  const todoList = todo.length > 0 && (
    <section className="storm-todo" aria-labelledby="storm-todo-h">
      <h2 id="storm-todo-h" className="storm-h3">{t(todo.length === 1 ? 'storm.todo.titleOne' : 'storm.todo.title', { n: num(todo.length) })}</h2>
      {!news && <p className="storm-how">{t(!adding ? 'storm.todo.late' : todo.length === 1 ? 'storm.todo.bodyOne' : 'storm.todo.body')}</p>}
      <ul>
        {todo.map((p, i) => (
          <li key={p.id}>
            <img src={p.thumb} alt="" width="64" height="64" />
            <span><b>{t(`storm.what.${p.what ?? 'storm_drain'}`)}</b>{placeName(p)}{p.why === 'looks_blocked' && <em>{t('storm.todo.looks')}</em>}</span>
            <button type="button" className={`btn ${i ? 'btn-secondary' : 'btn-primary'}`} aria-label={`${t('storm.todo.go')}: ${t(`storm.what.${p.what ?? 'storm_drain'}`)}, ${placeName(p)}`} onClick={() => { if (p.guessed) setUnsure(p.id); else void report(p); }}>{t('storm.todo.go')}</button>
            <button type="button" className="storm-x" aria-label={`${t('storm.todo.remove')}: ${t(`storm.what.${p.what ?? 'storm_drain'}`)}, ${placeName(p)}`} onClick={() => { setPrint(p.id, { state: 'no', why: 'removed' }); if (gone) void photos.drop(gone.id); setGone(p); }}>{t('storm.todo.remove')}</button>
            {unsure === p.id && (
              <div className="storm-sure" role="alert">
                <b>{t('storm.roll.sure')}</b>
                <p>{t('storm.roll.sure.why', { place: placeName(p) })}</p>
                <button type="button" className="btn btn-primary" onClick={() => { setUnsure(null); setPrint(p.id, { guessed: false }); void report(p); }}>{t('storm.roll.yes')}</button>
                <button type="button" className="btn btn-ghost" onClick={() => { setUnsure(null); void moveIt(p); }}>{t('storm.todo.elsewhere')}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
  const gate = adding && !uid && !env.preview && (waiting.length > 0 || onPhone > 0) && <SignInGate storm returnTo="/storm" onSignedIn={() => setRetry((n) => n + 1)} />;
  const later = adding && shots.length > 0 && !progress && <button type="button" className="btn btn-primary" onClick={() => setView('roll')}>{t('storm.roll.resume', { n: num(shots.length) })}</button>;
  const refused = prints.filter((p) => p.state === 'no' && p.why !== 'removed');
  // The new part of the stamp prints once, at the end of a roll, however many sittings the roll took.
  const [from, setFrom] = useState<number | null>(null);
  useEffect(() => {
    if (view !== 'done') { setFrom(null); return; }
    const had = saved.shown?.hood === home?.hood ? saved.shown?.n ?? 0 : 0;
    if (home && home.n > had) { setFrom((f) => f ?? had); setSaved((s) => ({ ...s, shown: { hood: home.hood, n: home.n } })); }
  }, [view, home]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`storm-game is-${view}${view === 'roll' || view === 'pick' ? ' is-busy' : ''}${newsBox && todo.length ? ' is-next' : ''}${phase === 'after' ? ' is-over' : ''}`} ref={top} tabIndex={-1}>
      <StormStage ref={stage} city={city} scene={scene} onTap={tap} picking={!!tap && view !== 'roam'} onFail={onFail} onReady={() => { setReady(true); stage.current?.map?.setInsets(room(view)); if (view === 'walk' && walk) stage.current?.map?.flyFit(walk.route.path, 0); else stage.current?.map?.flyCity(0); }}>
        <header className="storm-poster" ref={poster}>
          <h1>{t('storm.title')}</h1>
          <p>{t('storm.dates')}</p>
        </header>
        {view === 'home' && phase !== 'after' && !finds.length && (
          <div className="storm-cheers" aria-hidden="true"><b>{t('storm.cheer.ask')}</b><b>{t('storm.cheer.bad')}</b><b>{t('storm.cheer.good')}</b></div>
        )}
        {tap && <p className="storm-taphint">{t(view === 'pick' ? 'storm.pick.tap' : view === 'roam' ? 'storm.roam.tap' : 'storm.roll.tap')}</p>}
      </StormStage>

      <p className="storm-vh" role="status">{said}</p>
      <div className="storm-panel">
        {view === 'home' && (
          <>
            {newsBox ?? <p className="storm-lede">{phase === 'on' && finds.length ? (days.has(today) ? t(today === DAYS[5] ? 'storm.day.last.done' : 'storm.day.done', { day: dayName }) : t(today === DAYS[5] ? 'storm.day.last' : 'storm.day.open', { day: dayName, n: num(DAYS.length - DAYS.indexOf(today)) })) : phase === 'after' && places > 0 ? thanks : t(phase === 'after' ? 'storm.after' : phase === 'before' ? 'storm.game.soon' : 'storm.game.lede')}{hoodLine && ` ${hoodLine}`}</p>}
            {phase === 'before' && <p className="storm-note">{t('storm.before')}</p>}
            {msg && <p className="storm-msg" role="status">{msg}</p>}
            {later}
            {undo}{todoList}{savedLine}
            {phase !== 'after' && <button type="button" className={`btn ${later || todoList ? 'btn-secondary' : 'btn-primary'}`} onClick={() => setView('roam')}>{t(phase === 'before' ? 'storm.game.look' : 'storm.game.roam')}</button>}
            {phase !== 'after' && <button type="button" className="btn btn-secondary" onClick={() => { setStart(null); setOffers(null); setView('pick'); }}>{t(phase === 'before' ? 'storm.game.plan' : finds.length ? 'storm.game.next' : 'storm.game.pick')}</button>}
            {adding && fileButton(t('storm.game.develop'), 'btn-ghost')}
            {phase !== 'after' && !finds.length && <p className="storm-small storm-free">{t('storm.game.free')}</p>}
            {walk && !over && phase !== 'after' && <button type="button" className="btn btn-ghost" onClick={() => setView('walk')}>{t('storm.game.mine')}</button>}
            {scoreLine}
            {gate}
            {phase !== 'after' && !finds.length && (
              <ol className="storm-steps">
                {[1, 2, 3].map((i) => <li key={i}><b>{t(`storm.step.${i}`)}</b><span>{t(`storm.step.${i}.body`)}</span></li>)}
              </ol>
            )}
            {safety}
          </>
        )}

        {view === 'roam' && (
          <>
            <div className="storm-bar"><h2 tabIndex={-1}>{t('storm.roam.title')}</h2><button type="button" className="storm-x" onClick={() => setView('home')}>{t('storm.back')}</button></div>
            {newsBox}
            {msg && <p className="storm-msg" role="status">{msg}</p>}
            {going && (
              <div className="storm-going">
                <span className="storm-kind">{t(target ? 'storm.roam.picked' : 'storm.roam.closest')}</span>
                <strong>{going.n}</strong>
                <span>{[far(going), t(visited.has(going.id) ? 'storm.walk.seen' : `storm.corner.${going.k}`)].filter(Boolean).join(' · ')}</span>
                <a href={`https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${going.lat.toFixed(5)},${going.lng.toFixed(5)}`} target="_blank" rel="noopener">{t('storm.roam.way')}</a>
              </div>
            )}
            <div className="storm-acts">
              {!following && <button type="button" className={`btn ${adding ? 'btn-secondary' : 'btn-primary'}`} onClick={() => { setMsg(null); setTarget(null); setFollowing(true); }}>{t('storm.roam.near')}</button>}
              {adding && spotButton('btn-primary')}
            </div>
            <p className="storm-how">{t(adding ? 'storm.roam.body' : 'storm.walk.wait')}</p>
            {later}
            {scoreLine}
            {undo}{todoList}{savedLine}
            {gate}
            {closest.length > 1 && <><h3 className="storm-h3">{t('storm.roam.more')}</h3><ul className="storm-maybe">{closest.filter((s) => s.id !== going?.id).slice(0, 4).map((s) => <li key={s.id}><button type="button" className="btn btn-secondary" onClick={() => choose(s)}>{s.n}{me && <small>{far(s)}</small>}</button></li>)}</ul></>}
            <p className="storm-small">{t('storm.roam.dots', { n: num(spots.length) })}</p>
            {safety}
          </>
        )}

        {view === 'pick' && (
          <>
            <div className="storm-bar"><h2 tabIndex={-1}>{t(start ? 'storm.game.pick' : 'storm.pick.title')}</h2><button type="button" className="storm-x" onClick={() => setView(walk && !over ? 'walk' : 'home')}>{t('storm.back')}</button></div>
            {start ? <p className="storm-from">{t('storm.pick.from', { place: startName })} <button type="button" className="storm-x" onClick={() => { setStart(null); setOffers(null); }}>{t('storm.pick.change')}</button></p> : <><form className="storm-where" onSubmit={search}>
              {walk && <button type="button" className="btn btn-primary" onClick={() => begin(walk.start)}>{t('storm.pick.same')}</button>}
              <button type="button" className="btn btn-secondary" onClick={useMine}>{t('storm.pick.mine')}</button>
              <label className="storm-vh" htmlFor="storm-where">{t('storm.pick.where')}</label>
              <input id="storm-where" className="input" value={where} onChange={(e) => setWhere(e.target.value)} placeholder={t('storm.pick.where')} autoComplete="street-address" enterKeyHint="search" />
              <button type="submit" className="btn btn-ghost">{t('storm.pick.go')}</button>
            </form>
            <p className="storm-small">{t('storm.pick.private')}</p></>}
            <fieldset className="storm-mins"><legend className="storm-vh">{t('storm.pick.long')}</legend>
              {MINUTES.map((m) => <label key={m} className={minutes === m ? 'is-on' : ''}><input type="radio" name="storm-min" checked={minutes === m} onChange={() => { setMinutes(m); setSeed(0); }} />{t(`storm.min.${m}`)}</label>)}
            </fieldset>
            <p className="storm-msg" role="status">{planning ? t('storm.pick.planning') : msg}</p>
            {offers && start && !planning && (
              <>
                <ul className="storm-offers" key={`${seed}-${minutes}`} onScroll={onSlide}>
                  {STYLES.filter((s) => offers[s]).map((s) => {
                    // Cut so that one card in ten around the city gets five dots.
                    const r = offers[s]!, pips = 1 + [22, 36, 47, 62].filter((x) => r.nice >= x).length, near = home ? r.stops.filter((x) => spots.find((y) => y.id === x.id)?.hood === home.hood).length : 0; // the planner leaves out corners already checked
                    const most = Math.max(...STYLES.map((x) => offers[x]?.stops.length ?? 0)), kind = (s === 'new' && r.stops.length < most) || (s === 'scenic' && pips < 3) ? 'other' : s;
                    const name = s === 'scenic' && r.landmark ? r.landmark : minutes >= 60 && r.hoods.length > 1 ? t('storm.offer.two', { a: r.hoods[0], b: r.hoods[1] }) : r.main ? t('storm.offer.around', { street: r.main }) : t(`storm.style.${s}`);
                    return (
                      <li key={s} data-style={s} className={style === s ? 'is-on' : ''}>
                        <button type="button" className="storm-offer" aria-pressed={style === s} onClick={(e) => { preview(s); e.currentTarget.parentElement!.scrollIntoView({ inline: 'center', block: 'nearest', behavior: calm() ? 'auto' : 'smooth' }); }}>
                          <span className="storm-kind">{t(`storm.style.${kind}`)}</span>
                          <strong>{name}</strong>
                          <span className="storm-facts"><b>{t('storm.offer.min', { n: num(Math.round(r.minutes)) })}</b><b>{t('storm.offer.mi', { n: miles(r.meters) })}</b><b>{t(r.stops.length === 1 ? 'storm.offer.corner' : 'storm.offer.corners', { n: num(r.stops.length) })}</b>{r.climb > 18 * (r.meters / 1000) && <b>{t('storm.offer.hilly')}</b>}</span>
                          <span className="storm-nice"><span className="storm-pips" aria-hidden="true">{[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= pips ? 'on' : ''} />)}</span>{t(`storm.nice.${pips}`)}</span>
                          {near > 0 && <span className="storm-worth">{t(near === 1 ? 'storm.offer.nearOne' : 'storm.offer.near', { n: num(near), hood: home!.hood })}</span>}
                          {r.stops.length < 3 && <span className="storm-worth">{t('storm.offer.any')}</span>}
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

        {view === 'walk' && walk && (
          <>
            <div className="storm-bar"><h2 tabIndex={-1}>{t(phase === 'before' ? 'storm.walk.saved' : 'storm.walk.title')}</h2><button type="button" className="storm-x" onClick={() => setView('pick')}>{t('storm.walk.other')}</button></div>
            {newsBox}
            <p className="storm-how">{walk.route.stops.some((x) => visited.has(x.id)) ? `${t('storm.walk.any')} ${hoodLine}` : t(phase === 'before' ? 'storm.walk.wait' : 'storm.walk.body')}</p>
            {msg && <p className="storm-msg" role="status">{msg}</p>}
            {later}
            <div className="storm-acts">
              {adding && spotButton('btn-primary')}
              {adding && fileButton(t('storm.walk.back'), 'btn-secondary')}
              {phase !== 'before' && <a className="btn btn-secondary" href={maps} target="_blank" rel="noopener">{t('storm.walk.maps')}</a>}
            </div>
            {scoreLine}
            {undo}{todoList}{savedLine}
            {gate}
            {safety}
            {fromReddit && <p className="storm-small">{t('storm.walk.reddit')}</p>}
            <h3 className="storm-h3">{t('storm.walk.corners')}</h3>
            <ol className="storm-stops">
              {walk.route.stops.map((s) => <li key={s.id} className={visited.has(s.id) ? 'is-done' : ''}><b>{s.n}</b><span>{visited.has(s.id) ? t('storm.walk.seen') : t(`storm.corner.${s.k}`)}</span></li>)}
            </ol>
            <details className="storm-turns"><summary>{t('storm.walk.turns')}</summary><ol>{walk.route.steps.filter((s) => s.meters > 25).map((s, i) => <li key={i}>{s.street || t('storm.walk.path')} <span>{t('storm.offer.mi', { n: miles(Math.max(161, s.meters)) })}</span></li>)}</ol></details>
          </>
        )}

        {view === 'roll' && (
          <>
            <div className="storm-bar storm-bar-slim"><h2 tabIndex={-1}>{progress ? t('storm.roll.progress', { n: num(progress.n), of: num(progress.of) }) : t('storm.roll.title')}</h2>{shot && !progress && <button type="button" className="storm-x" onClick={() => setView(finds.length ? 'done' : 'home')}>{t('storm.roll.later')}</button>}</div>
            {bad > 0 && !progress && <p className="storm-small" role="status">{t('storm.roll.someBad', { n: num(bad) })}</p>}
            {shot && url && !progress && (
              <div className={`storm-print${developing ? ' is-done' : ''}`} key={shot.id}>
                <div className="storm-photo"><img src={url} alt={t('storm.roll.alt')} /><span>{t('storm.roll.left', { n: num(shots.length) })}{tally > 0 && ` · ${num(tally)} ${t('storm.points')}`}</span></div>
                {developing && plus && <b className="storm-plus" aria-hidden="true">+10</b>}
                <div className={`storm-at${place ? '' : ' is-empty'}`}>
                  <label className={place?.guessed && asking ? 'storm-vh' : 'label'} htmlFor="storm-at">{t(place?.guessed && !asking ? 'storm.roll.isIt' : 'storm.roll.where')}</label>
                  {place && <strong className="storm-place">{placeName({ place: place.name, near: place.near })}</strong>}
                  <span className={place ? 'storm-change' : ''}>
                    {place && <span aria-hidden="true">{t('storm.pick.change')}</span>}
                    <select id="storm-at" className="select" value={place?.corner ?? (place ? 'here' : '')} onChange={(e) => { const s = spots.find((x) => x.id === e.target.value); if (s) pickCorner(s); }}>
                      {!place && <option value="">{t('storm.roll.choose')}</option>}
                      {place && !place.corner && <option value="here">{placeName({ place: place.name, near: place.near })}</option>}
                      {walk && <optgroup label={t('storm.roll.walk')}>{walk.route.stops.map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.n}</option>)}</optgroup>}
                      {nearest.length > 0 && <optgroup label={t('storm.roll.near')}>{nearest.map((s) => <option key={s.id} value={s.id}>{s.n}</option>)}</optgroup>}
                      <optgroup label={t('storm.roll.all')}>{byName.filter((s) => !nearest.includes(s) && !walk?.route.stops.some((x) => x.id === s.id)).map((s) => <option key={s.id} value={s.id}>{s.n}</option>)}</optgroup>
                    </select>
                  </span>
                  <p className="storm-small">{t('storm.roll.move')}</p>
                </div>
                <div className="storm-ask">
                  {!place && !developing ? (
                    <>
                      <p className="label" tabIndex={-1}>{t('storm.roll.first')}</p>
                      {msg && <p className="storm-msg" role="status">{msg}</p>}
                      {maybe.length > 0 && <ul className="storm-maybe">{maybe.map((s) => <li key={s.id}><button type="button" className="btn btn-secondary" onClick={() => { pickCorner(s); focusAsk(); }}>{s.n}</button></li>)}</ul>}
                      <button type="button" className="btn btn-ghost storm-skip" onClick={skip}>{t('storm.roll.skip')}</button>
                    </>
                  ) : !asking ? (
                    <>
                      {place && !place.guessed
                        ? <p className="label storm-cheer" tabIndex={-1}>{t('storm.cheer.corner', { place: place.name })}<span className="storm-vh"> {t('storm.roll.what')}</span></p>
                        : <p className="label" tabIndex={-1}>{t('storm.roll.what')}</p>}
                      <p className="storm-msg" role="status">{msg ?? (again && !developing ? t(`storm.why.${again}`) : null)}</p>
                      <div className="storm-two">
                        <button type="button" className="btn storm-clear" aria-disabled={!place || (!!again && !developing)} disabled={developing} onClick={() => { if (place) commit('clear'); else setMsg(t('storm.roll.first')); }}>{t('storm.roll.clear')}<small aria-hidden="true">+10</small><span className="storm-vh">{t('storm.roll.ten')}</span></button>
                        <button type="button" className="btn btn-primary" aria-disabled={!place || (again === 'same_photo' && !developing)} disabled={developing} onClick={() => { if (place && again === 'same_photo') setMsg(t('storm.why.same_photo')); else if (place) { setAsking(true); setMsg(null); focusAsk(); } else setMsg(t('storm.roll.first')); }}>{t('storm.roll.problem')}<small>{t('storm.roll.twenty')}</small></button>
                      </div>
                      <button type="button" className="btn btn-ghost storm-skip" disabled={developing} onClick={skip}>{t('storm.roll.skip')}</button>
                    </>
                  ) : place?.guessed ? (
                    <>
                      <p className="label" tabIndex={-1}>{t('storm.roll.sure')}</p>
                      <p className="storm-how">{t('storm.roll.sure.why', { place: place.name })}</p>
                      <button type="button" className="btn btn-primary" onClick={() => { setPlace({ ...place, guessed: false }); focusAsk(); }}>{t('storm.roll.yes')}</button>
                      <button type="button" className="btn btn-ghost storm-skip" onClick={() => { setAsking(false); setPlace(null); setMsg(t('storm.roll.first')); top.current?.scrollIntoView({ block: 'start' }); focusAsk(); }}>{t('storm.todo.elsewhere')}</button>
                    </>
                  ) : (
                    <>
                      <p className="label" tabIndex={-1}>{t('storm.roll.kind')}</p>
                      {msg && <p className="storm-msg storm-stop" role="alert">{msg}</p>}
                      <ul className="storm-what">{WHAT.map((k) => <li key={k}><button type="button" disabled={developing} onClick={() => { commit('problem', k); }}><CategoryIcon k={k === 'storm_drain_damaged' ? 'storm_drain' : k} size={30} />{t(`storm.what.${k}`)}</button></li>)}</ul>
                      <div className="storm-links"><button type="button" className="storm-x" onClick={() => { setAsking(false); setMsg(null); focusAsk(); }}>{t('storm.back')}</button>{msg && <button type="button" className="storm-x" onClick={skip}>{t('storm.roll.skip')}</button>}</div>
                    </>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {view === 'done' && (
          <>
            <h2 className="storm-big" tabIndex={-1}>{t(places === 1 ? 'storm.done.titleOne' : 'storm.done.title', { n: num(places) })}</h2>
            {scoreLine}
            {later}
            {undo}{todoList}{savedLine}
            {home && from !== null && home.n > from && <Quiet><Suspense fallback={null}><NewStamps home={home} from={from} /></Suspense></Quiet>}
            {phase === 'on' && <p className="storm-how">{hoodLine}{hoodLine && today !== DAYS[5] && ' '}{today !== DAYS[5] && t('storm.done.next')}</p>}
            {gate}
            <div className="storm-acts">
              {adding && fileButton(t('storm.done.more'), 'btn-secondary')}
              <button type="button" className="btn btn-ghost" onClick={() => setView('home')}>{t('storm.done.home')}</button>
            </div>
          </>
        )}
        {(view === 'home' || view === 'walk' || view === 'roam' || view === 'done') && (
          <>
            {phase !== 'after' && <Quiet><Suspense fallback={null}><Spotted found={spotted.found} city={spotted.city} /></Suspense></Quiet>}
            {refused.length > 0 && (view === 'done' || view === 'home') && (
              <section aria-labelledby="storm-no-h"><h2 id="storm-no-h" className="storm-h">{t('storm.no.title')}</h2>
                <ul className="storm-nos">{refused.map((p) => <li key={p.id}><img src={p.thumb} alt="" width="48" height="48" /><span>{t(`storm.why.${p.why ?? 'unclear_photo'}`)}</span></li>)}</ul></section>
            )}
            {home && <Quiet><Suspense fallback={null}><PostcardView home={home} places={places} sent={cityHas} /></Suspense></Quiet>}
            {msg && view !== 'home' && <p className="storm-msg" role="status">{msg}</p>}
            <Quiet><Suspense fallback={null}><Passport home={from === null ? home : null /* already on this screen, printing */} days={days} dayList={DAYS} over={phase === 'after'} /></Suspense></Quiet>
          </>
        )}
      </div>
    </div>
  );
}
