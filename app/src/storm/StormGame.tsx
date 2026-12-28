import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type UIEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { STORM_KINDS, stormPhase, stormPhotosOpen } from '@shared/storm';
import { CLEAR_POINTS, etDay, stormLevel, stormScore, type StormCheck } from '@shared/stormPoints';
import { ApiError } from '../api/types';
import CategoryIcon from '../components/CategoryIcon';
import SignInGate from '../components/SignInGate';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { useSession } from '../lib/auth';
import { hoodOfSync, loadNeighborhoods, type NeighborhoodTable } from '../lib/neighborhoods';
import { env, type StormReportItem } from './env';
import type { CityJson, Corner, Find } from './map';
import { develop, metres, photos, repeats, type Print, type Shot } from './roll';
import { loadGraph, planOffers, type Graph, type Minutes, type Offers, type Route, type Style } from './route';
import StormStage, { type StageHandle } from './StormStage';
import './StormGame.css';

const Passport = lazy(() => import('./Passport'));
const NewStamps = lazy(() => import('./NewStamps'));
const PostcardView = lazy(() => import('./PostcardView'));

const DAYS = ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
const MINUTES: Minutes[] = [20, 40, 60, 120];
const STYLES: Style[] = ['scenic', 'winding', 'new'];
/** What a problem photo can be, besides a drain: the walk's own list, then anything at all. */
const WHAT = [...STORM_KINDS, 'other'] as const;
const KEY = 'fixmypvd.storm.v1';

type LatLng = { lat: number; lng: number };
type Spot = Corner & { hood: string; w: number };
/** The chosen walk as kept on the phone. Never sent anywhere. */
interface Walk { route: Route; start: LatLng; day: string }
interface Saved { walk: Walk | null; prints: Print[] }
type View = 'home' | 'pick' | 'walk' | 'roll' | 'done';

function load(): Saved {
  try { const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null; if (s && Array.isArray(s.prints)) return { walk: s.walk ?? null, prints: s.prints }; } catch { /* private mode, or an old copy */ }
  return { walk: null, prints: [] };
}
const json = async <T,>(name: string): Promise<T> => { const r = await fetch(`${env.base}${name}.json`); if (!r.ok) throw new Error(`${name} ${r.status}`); return (await r.json()) as T; };

/** Room the map leaves for what floats over it: the title at home, the hint and the zoom buttons elsewhere. */
const insets = (v: View) => ({ top: v === 'home' ? 34 : v === 'pick' || v === 'roll' ? 38 : 0, right: v === 'home' ? 0 : 46, bottom: 0, left: v === 'home' ? 20 : 0 });

/** The After-Storm Walk as a game: pick a walk, put the phone away, photograph what you pass, then develop the photos at
 *  home and watch the storm open over every place you looked. Rules: shared/stormPoints.ts. Design:
 *  a clear drain never reaches the city, a problem goes through the normal report form, nothing compares people. */
export default function StormGame({ onFail }: { onFail: () => void }) {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const session = useSession();
  const phase = stormPhase(env.now());
  const today = etDay(env.now());
  const adding = stormPhotosOpen(env.now());
  const num = (n: number) => n.toLocaleString(lang === 'es' ? 'es' : 'en-US');

  const stage = useRef<StageHandle>(null);
  const top = useRef<HTMLDivElement>(null);
  const [city] = useState(() => json<CityJson>('city'));
  const [spots, setSpots] = useState<Spot[]>([]);
  const [hoodsGeo, setHoodsGeo] = useState<NeighborhoodTable | null>(null);
  useEffect(() => { json<Spot[]>('spots').then(setSpots).catch(() => {}); loadNeighborhoods().then(setHoodsGeo).catch(() => {}); }, []);

  const [saved, setSaved] = useState<Saved>(load);
  const { walk, prints } = saved;
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* full or private: this visit still works */ } }, [saved]);
  const setPrint = useCallback((id: string, p: Partial<Print>) => setSaved((s) => ({ ...s, prints: s.prints.map((x) => (x.id === id ? { ...x, ...p } : x)) })), []);

  const [view, setViewNow] = useState<View>(() => (load().walk ? 'walk' : 'home'));
  const setView = (v: View) => { setViewNow(v); setMsg(null); requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })); };
  const [msg, setMsg] = useState<string | null>(null);

  // ── What the server knows: checked photos and sent reports ──
  const [checks, setChecks] = useState<StormCheck[]>([]);
  const [reports, setReports] = useState<StormReportItem[]>([]);
  const uid = session?.uid;
  useEffect(() => {
    if ((!uid && !env.preview) || phase === 'before') return;
    let live = true;
    env.checks().then((c) => { if (live) setChecks(c); }).catch(() => {});
    env.reports().then((r) => { if (live) setReports(r.filter((x) => !!x.createdAt && stormPhotosOpen(Date.parse(x.createdAt)) && x.status !== 'rejected')); }).catch(() => {});
    return () => { live = false; };
  }, [uid, phase]);

  // ── Photos waiting for their check: one at a time, while signed in and online ──
  const busy = useRef(false);
  const [retry, setRetry] = useState(0);
  const [checkNote, setCheckNote] = useState<string | null>(null);
  const waiting = prints.filter((p) => p.state === 'new' && p.kind === 'clear');
  useEffect(() => {
    if (busy.current || !waiting.length || (!uid && !env.preview) || phase === 'before') return;
    const p = waiting[0];
    busy.current = true;
    (async () => {
      const photo = await photos.get(p.id);
      if (!photo) { setPrint(p.id, { state: 'no', why: 'lost' }); return; }
      const r = await env.check(p, photo);
      setCheckNote(null);
      track('storm_print', { category: r.verdict });
      if (r.verdict === 'clear' && r.reason !== 'photo_used') setPrint(p.id, { state: 'ok', at: r.check.at });
      else if (r.verdict === 'problem') { setPrint(p.id, { kind: 'problem', what: 'storm_drain', state: 'todo', why: 'looks_blocked', at: r.check.at }); return; }
      else setPrint(p.id, { state: 'no', why: r.reason ?? r.verdict });
      setChecks((c) => (c.some((x) => x.at === r.check.at) ? c : [...c, r.check]));
      void photos.drop(p.id);
    })().catch((e) => {
      const code = e instanceof ApiError ? e.code : '';
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && code !== 'rate_limited' && code !== 'unauthenticated') { setPrint(p.id, { state: 'no', why: code === 'storm_closed' ? 'closed' : code === 'outside_providence' ? 'outside' : 'unclear_photo' }); return; }
      setCheckNote(code === 'rate_limited' || code === 'busy' ? 'storm.check.later' : 'storm.check.offline');
      setTimeout(() => setRetry((n) => n + 1), Math.min(120, (e instanceof ApiError && e.retryAfterSec) || 30) * 1000);
      throw e;
    }).then(() => { busy.current = false; setRetry((n) => n + 1); }, () => { busy.current = false; });
  }, [waiting, uid, phase, retry, setPrint]);

  // ── What is on the map ──
  const sent = reports.filter((r) => r.lat != null && r.lng != null) as (StormReportItem & LatLng)[];
  const reportOf = (p: Print) => sent.find((r) => p.kind === 'problem' && metres(r, p) < 70 && etDay(Date.parse(r.createdAt!)) >= p.day);
  const finds = useMemo<Find[]>(() => {
    const out: Find[] = sent.map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, kind: r.status === 'sent' ? 'sent' : 'problem' }));
    for (const p of prints) if (p.state !== 'no' && !reportOf(p)) out.push({ id: p.id, lat: p.lat, lng: p.lng, kind: p.kind });
    for (const c of checks) if (c.verdict === 'clear' && c.lat != null && c.lng != null && !prints.some((p) => p.at === c.at)) out.push({ id: c.at, lat: c.lat, lng: c.lng, kind: 'clear' });
    return out;
  }, [prints, reports, checks]); // eslint-disable-line react-hooks/exhaustive-deps
  const { hoods, days } = useMemo(() => {
    const hoods = new Set<string>(), days = new Set<string>();
    const add = (at: LatLng, day: string) => { const h = hoodsGeo && hoodOfSync(hoodsGeo, at.lat, at.lng); if (h) hoods.add(h); days.add(day); };
    for (const p of prints) if (p.kind === 'clear' && p.state !== 'no') add(p, p.day);
    for (const r of sent) if (r.status === 'sent') add(r, etDay(Date.parse(r.createdAt!)));
    for (const c of checks) if (c.verdict === 'clear' && c.lat != null && c.lng != null) add({ lat: c.lat, lng: c.lng }, c.day);
    return { hoods, days };
  }, [prints, reports, checks, hoodsGeo]); // eslint-disable-line react-hooks/exhaustive-deps
  const score = stormScore({ checks: [...checks, ...prints.filter((p) => p.state === 'ok' && p.at && !checks.some((c) => c.at === p.at)).map((p): StormCheck => ({ corner: p.corner, lat: p.lat, lng: p.lng, day: p.day, verdict: 'clear', at: p.at! }))], reports });
  const { level, next } = stormLevel(score.points);
  const todo = prints.filter((p) => p.state === 'todo' && !reportOf(p));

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
      const first = STYLES.find((s) => o[s]) ?? null;
      setPlanning(false); setOffers(first ? o : null); setStyle(first);
      if (first) { stage.current?.map?.flyFit(o[first]!.path); track('storm_offer', { category: String(minutes) }); } else setMsg(t('storm.pick.none'));
    }).catch(() => { graph.current = null; if (live) { setPlanning(false); setMsg(t('storm.pick.failed')); } });
    return () => { live = false; };
  }, [view, start, minutes, seed, spots]); // eslint-disable-line react-hooks/exhaustive-deps
  const begin = (at: LatLng) => { setSeed(0); setStart({ lat: at.lat, lng: at.lng }); };
  const useMine = () => { setMsg(t('storm.pick.finding')); env.locate().then(begin, () => setMsg(t('storm.pick.denied'))); };
  const search = (e: FormEvent) => {
    e.preventDefault();
    if (!where.trim()) return;
    setMsg(t('storm.pick.finding'));
    env.geocode(where.trim()).then((h) => { if (h) begin(h); else setMsg(t('storm.pick.notFound')); }).catch(() => setMsg(t('storm.pick.notFound')));
  };
  const show = (s: Style) => { if (s === style) return; setStyle(s); const r = offers?.[s]; if (r) stage.current?.map?.flyFit(r.path, 600); };
  /** The offers slide sideways; the one in the middle is the one on the map. */
  const slide = useRef(0);
  const onSlide = (e: UIEvent<HTMLUListElement>) => {
    const ul = e.currentTarget;
    clearTimeout(slide.current);
    slide.current = window.setTimeout(() => {
      const mid = ul.getBoundingClientRect().left + ul.clientWidth / 2;
      const near = [...ul.children].map((li) => { const r = li.getBoundingClientRect(); return { s: (li as HTMLElement).dataset.style as Style, d: Math.abs(r.left + r.width / 2 - mid) }; }).sort((a, b) => a.d - b.d)[0];
      if (near && ul.scrollWidth > ul.clientWidth + 4) show(near.s);
    }, 90);
  };
  const take = (r: Route) => { track('storm_walk', { category: r.style ?? 'new', meta: String(Math.round(r.minutes)) }); setSaved((s) => ({ ...s, walk: { route: r, start: start!, day: today } })); setView('walk'); };

  // ── Developing the roll ──
  const [shots, setShots] = useState<Shot[]>([]);
  const [progress, setProgress] = useState<{ n: number; of: number } | null>(null);
  const [place, setPlace] = useState<{ at: LatLng; corner: string | null; name: string } | null>(null);
  const [asking, setAsking] = useState(false); // "There's a problem" was tapped: what kind?
  const [before, setBefore] = useState<ReadonlySet<string>>(new Set());
  const shot = shots[0] ?? null;
  const url = useMemo(() => (shot ? URL.createObjectURL(shot.photo) : null), [shot]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const nameAt = useCallback((at: LatLng): { at: LatLng; corner: string | null; name: string } => {
    let best: Spot | null = null, d = Infinity;
    for (const s of spots) { const m = metres(s, at); if (m < d) { d = m; best = s; } }
    if (!best) return { at, corner: null, name: '' };
    return d <= 45 ? { at: { lat: best.lat, lng: best.lng }, corner: best.id, name: best.n } : { at, corner: null, name: t('storm.near', { place: best.n }) };
  }, [spots, t]);
  /** Where a photo was probably taken: what the photo says, else the next corner of the walk not used yet. */
  const guess = useCallback((s: Shot, used: ReadonlySet<string>) => {
    if (s.gps && hoodsGeo && hoodOfSync(hoodsGeo, s.gps.lat, s.gps.lng)) return nameAt(s.gps);
    const stop = walk?.route.stops.find((x) => !used.has(x.id));
    return stop ? { at: { lat: stop.lat, lng: stop.lng }, corner: stop.id, name: stop.n } : null;
  }, [hoodsGeo, nameAt, walk]);
  useEffect(() => {
    if (!shot) return;
    const g = guess(shot, visited);
    setPlace(g); setAsking(false); setMsg(null);
    if (g) stage.current?.map?.flyTo(g.at.lat, g.at.lng, 0.22, 700); else if (walk) stage.current?.map?.flyFit(walk.route.path, 700); else stage.current?.map?.flyCity(500);
  }, [shot]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickPhotos = async (files: File[]) => {
    if (!files.length) return;
    track('storm_roll', { category: String(files.length) });
    setBefore(new Set(hoods)); setView('roll');
    const out: Shot[] = []; let bad = 0;
    for (const [i, f] of files.entries()) { // one at a time: twenty 12-megapixel photos at once would end the page
      setProgress({ n: i + 1, of: files.length });
      const s = await develop(f);
      if (s) out.push(s); else bad++;
    }
    out.sort((a, b) => (a.takenAt ?? Infinity) - (b.takenAt ?? Infinity) || 0);
    setProgress(null); setShots(out);
    if (!out.length) setViewNow('home');
    if (bad) setMsg(t(out.length ? 'storm.roll.someBad' : 'storm.roll.bad', { n: num(bad) }));
  };
  const nextShot = () => { const left = shots.slice(1); setShots(left); if (!left.length) { setView('done'); stage.current?.map?.flyFit([...finds.map((f): [number, number] => [f.lat, f.lng]), ...(place ? [[place.at.lat, place.at.lng] as [number, number]] : [])], 1400, 60); } };
  const [developing, setDeveloping] = useState(false);
  const commit = async (kind: 'clear' | 'problem', what?: string) => {
    if (!shot || !place || developing) return;
    const day = shot.takenAt && DAYS.includes(etDay(shot.takenAt)) && etDay(shot.takenAt) <= today ? etDay(shot.takenAt) : DAYS.includes(today) ? today : DAYS[DAYS.length - 1];
    const p: Print = { id: shot.id, thumb: shot.thumb, day, lat: place.at.lat, lng: place.at.lng, corner: place.corner, place: place.name, hood: hoodsGeo && hoodOfSync(hoodsGeo, place.at.lat, place.at.lng), kind, what, dhash: shot.dhash, state: kind === 'clear' ? 'new' : 'todo' };
    const why = kind === 'clear' ? repeats(prints, p) : prints.some((x) => x.kind === 'problem' && x.what === what && repeats([x], p)) ? 'same_place' : null;
    if (why) { setMsg(t(`storm.why.${why}`)); return; }
    setDeveloping(true);
    try { await photos.put(p.id, shot.photo); } catch { /* no storage: the check runs from memory below */ }
    setSaved((s) => ({ ...s, prints: [...s.prints, p] }));
    stage.current?.map?.burst(p.id);
    if (navigator.vibrate) try { navigator.vibrate(18); } catch { /* not allowed */ }
    setTimeout(() => { setDeveloping(false); nextShot(); }, 950);
  };
  const report = async (p: Print) => { if (await env.toForm(p, await photos.get(p.id))) nav(`/?resume=1&c=${p.what ?? 'storm_drain'}`); else setMsg(t('storm.roll.formFailed')); };

  const startName = start ? nameAt(start).name.replace(/^(Near|Cerca de) /, '') : '';

  // ── The map's scene ──
  const offer = view === 'pick' && style ? offers?.[style] ?? null : null;
  const drawn = view === 'pick' ? offer : view === 'walk' ? walk?.route ?? null : null;
  const scene = useMemo(() => ({
    finds, hoods, corners: spots, over: phase === 'after',
    route: drawn?.path ?? (view === 'roll' && shot && !place ? walk?.route.path ?? null : null), stops: drawn?.stops ?? [], start: view === 'pick' ? start : view === 'walk' ? walk?.start ?? null : null,
    ...(view === 'roll' && place ? { stops: [], start: place.at } : {}),
  }), [finds, hoods, spots, phase, drawn, view, start, walk, place, shot]);
  useEffect(() => {
    const m = stage.current?.map;
    if (!m) return;
    m.setInsets(insets(view));
    if (view === 'walk' && walk) m.flyFit(walk.route.path); else if (view === 'home') m.flyCity();
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const tap = view === 'pick' ? begin : view === 'roll' && shot ? (at: LatLng) => { if (hoodsGeo && hoodOfSync(hoodsGeo, at.lat, at.lng)) { setPlace(nameAt(at)); setMsg(null); const m = stage.current?.map; if (m && m.metersPerPx > 7) m.flyTo(at.lat, at.lng, 0.2, 600); } else setMsg(t('storm.why.outside')); } : undefined;

  const miles = (m: number) => (m / 1609.34).toLocaleString(lang === 'es' ? 'es' : 'en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const maps = walk && `https://www.google.com/maps/dir/?api=1&travelmode=walking&origin=${walk.start.lat.toFixed(5)},${walk.start.lng.toFixed(5)}&destination=${walk.start.lat.toFixed(5)},${walk.start.lng.toFixed(5)}&waypoints=${encodeURIComponent(walk.route.stops.slice(0, 9).map((s) => `${s.lat},${s.lng}`).join('|'))}`;
  const fromReddit = /reddit/i.test(`${navigator.userAgent} ${document.referrer} ${location.search}`);

  const fileButton = (label: string, cls: string) => (
    <>
      <label className={`btn ${cls}`}>{label}<input type="file" accept="image/*" multiple className="storm-file" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void pickPhotos(f); }} /></label>
      {env.preview && <button type="button" className="btn btn-ghost" onClick={() => { void env.preview!.photos().then(pickPhotos); }}>{env.preview.label}</button>}
    </>
  );
  const scoreLine = score.points > 0 || waiting.length > 0 || todo.length > 0 ? (
    <div className="storm-score" role="status">
      <p><b className="storm-score-n">{num(!uid && !env.preview && !score.points ? waiting.length * CLEAR_POINTS : score.points)}</b> {t(!uid && !env.preview && !score.points && waiting.length ? 'storm.pointsWaiting' : 'storm.points')}{level && <span className="storm-level">{t(level.id)}</span>}</p>
      {next && score.points > 0 && <p className="storm-next">{t('storm.level.next', { n: num(next.from - score.points), level: t(next.id) })}</p>}
      {waiting.length > 0 && <p className="storm-next">{checkNote && uid ? t(checkNote) : t(uid || env.preview ? 'storm.check.now' : 'storm.check.signIn', { n: num(waiting.length) })}</p>}
    </div>
  ) : null;
  const todoList = todo.length > 0 && (
    <section className="storm-todo" aria-labelledby="storm-todo-h">
      <h2 id="storm-todo-h" className="storm-h">{t('storm.todo.title')}</h2>
      <p className="storm-how">{t('storm.todo.body')}</p>
      <ul>
        {todo.map((p) => (
          <li key={p.id}>
            <img src={p.thumb} alt="" width="64" height="64" />
            <span><b>{t(`storm.what.${p.what ?? 'storm_drain'}`)}</b>{p.place}{p.why === 'looks_blocked' && <em>{t('storm.todo.looks')}</em>}</span>
            <button type="button" className="btn btn-primary" onClick={() => { void report(p); }}>{t('storm.todo.go')}</button>
          </li>
        ))}
      </ul>
    </section>
  );
  const refused = prints.filter((p) => p.state === 'no');
  const fresh = [...hoods].filter((h) => !before.has(h));

  return (
    <div className={`storm-game is-${view}${view === 'roll' || view === 'pick' ? ' is-busy' : ''}${phase === 'after' ? ' is-over' : ''}`} ref={top}>
      <StormStage ref={stage} city={city} scene={scene} onTap={tap} picking={!!tap} onFail={onFail} onReady={() => { stage.current?.map?.setInsets(insets(view)); if (walk) stage.current?.map?.flyFit(walk.route.path, 0); else stage.current?.map?.flyCity(0); }}>
        <header className="storm-poster">
          <h1>{t('storm.title')}</h1>
          <p>{t('storm.dates')}</p>
        </header>
        {tap && <p className="storm-taphint">{t(view === 'pick' ? 'storm.pick.tap' : 'storm.roll.tap')}</p>}
      </StormStage>

      <div className="storm-panel">
        {view === 'home' && (
          <>
            <p className="storm-lede">{t(phase === 'after' ? 'storm.after' : 'storm.game.lede')}</p>
            {phase === 'before' && <p className="storm-note">{t('storm.before')}</p>}
            {phase !== 'after' && <button type="button" className="btn btn-primary" onClick={() => setView('pick')}>{t(phase === 'before' ? 'storm.game.plan' : 'storm.game.pick')}</button>}
            {adding && fileButton(t('storm.game.develop'), 'btn-secondary')}
            {phase !== 'after' && (
              <ol className="storm-steps">
                {[1, 2, 3].map((i) => <li key={i}><b>{t(`storm.step.${i}`)}</b><span>{t(`storm.step.${i}.body`)}</span></li>)}
              </ol>
            )}
            {scoreLine}
          </>
        )}

        {view === 'pick' && (
          <>
            <div className="storm-bar"><h2>{t(start ? 'storm.game.pick' : 'storm.pick.title')}</h2><button type="button" className="storm-x" onClick={() => setView(walk ? 'walk' : 'home')}>{t('storm.back')}</button></div>
            {start ? <p className="storm-from">{t('storm.pick.from', { place: startName })} <button type="button" className="storm-x" onClick={() => { setStart(null); setOffers(null); }}>{t('storm.pick.change')}</button></p> : <><form className="storm-where" onSubmit={search}>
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
                    const r = offers[s]!, pips = Math.min(5, Math.max(1, Math.round(r.nice / 14))), fresh2 = r.hoods.filter((h) => !hoods.has(h)).length;
                    return (
                      <li key={s} data-style={s} className={style === s ? 'is-on' : ''}>
                        <button type="button" className="storm-offer" aria-pressed={style === s} onClick={(e) => { show(s); e.currentTarget.parentElement!.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); }}>
                          <span className="storm-kind">{t(`storm.style.${s}`)}</span>
                          <strong>{s === 'scenic' && r.landmark ? r.landmark : r.main ? t('storm.offer.around', { street: r.main }) : t(`storm.style.${s}`)}</strong>
                          <span className="storm-facts"><b>{t('storm.offer.min', { n: num(Math.round(r.minutes)) })}</b><b>{t('storm.offer.mi', { n: miles(r.meters) })}</b><b>{t(r.stops.length === 1 ? 'storm.offer.corner' : 'storm.offer.corners', { n: num(r.stops.length) })}</b>{r.climb > 18 * (r.meters / 1000) && <b>{t('storm.offer.hilly')}</b>}</span>
                          <span className="storm-nice"><span className="storm-pips" aria-hidden="true">{[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= pips ? 'on' : ''} />)}</span>{t(`storm.nice.${pips}`)}</span>
                          <span className="storm-worth">{t('storm.offer.worth', { n: num(r.stops.length * 10) })}{fresh2 > 0 && ` · ${t(fresh2 === 1 ? 'storm.offer.stamp' : 'storm.offer.stamps', { n: num(fresh2) })}`}</span>
                          {r.longer && <span className="storm-small">{t('storm.offer.longer')}</span>}
                        </button>
                        <button type="button" className={`btn ${style === s ? 'btn-primary' : 'btn-secondary'}`} onClick={() => take(r)}>{t('storm.offer.take')}</button>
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
            <div className="storm-bar"><h2>{t(phase === 'before' ? 'storm.walk.saved' : 'storm.walk.title')}</h2><button type="button" className="storm-x" onClick={() => setView('pick')}>{t('storm.walk.other')}</button></div>
            <p className="storm-how">{t(phase === 'before' ? 'storm.walk.wait' : 'storm.walk.body')}</p>
            <div className="storm-acts">
              {adding && fileButton(t('storm.walk.back'), 'btn-primary')}
              <a className="btn btn-secondary" href={maps!} target="_blank" rel="noopener">{t('storm.walk.maps')}</a>
            </div>
            {fromReddit && <p className="storm-small">{t('storm.walk.reddit')}</p>}
            <h3 className="storm-h3">{t('storm.walk.corners')}</h3>
            <ol className="storm-stops">
              {walk.route.stops.map((s) => <li key={s.id} className={visited.has(s.id) ? 'is-done' : ''}><b>{s.n}</b><span>{visited.has(s.id) ? t('storm.walk.seen') : t(`storm.corner.${s.k}`)}</span></li>)}
            </ol>
            <details className="storm-turns"><summary>{t('storm.walk.turns')}</summary><ol>{walk.route.steps.map((s, i) => <li key={i}>{s.street || t('storm.walk.path')} <span>{t('storm.offer.mi', { n: miles(s.meters) })}</span></li>)}</ol></details>
            {scoreLine}
          </>
        )}

        {view === 'roll' && (
          <>
            {progress && <p className="storm-msg" role="status">{t('storm.roll.progress', { n: num(progress.n), of: num(progress.of) })}</p>}
            {shot && url && (
              <div className={`storm-print${developing ? ' is-done' : ''}`} key={shot.id}>
                <div className="storm-photo"><img src={url} alt={t('storm.roll.alt')} /><span>{t('storm.roll.left', { n: num(shots.length) })}</span></div>
                <div className={`storm-at${place ? '' : ' is-empty'}`}>
                  <label className="label" htmlFor="storm-at">{t('storm.roll.where')}</label>
                  <select id="storm-at" className="select" value={place?.corner ?? (place ? 'here' : '')} onChange={(e) => { const s = spots.find((x) => x.id === e.target.value); if (s) { setPlace({ at: { lat: s.lat, lng: s.lng }, corner: s.id, name: s.n }); setMsg(null); stage.current?.map?.flyTo(s.lat, s.lng, 0.22, 500); } }}>
                    {!place && <option value="">{t('storm.roll.tap')}</option>}
                    {place && !place.corner && <option value="here">{place.name}</option>}
                    {place?.corner && !walk?.route.stops.some((s) => s.id === place.corner) && <option value={place.corner}>{place.name}</option>}
                    {walk?.route.stops.map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.n}</option>)}
                  </select>
                  <p className="storm-small">{t('storm.roll.move')}</p>
                </div>
                <div className="storm-ask">
                  {!asking ? (
                    <>
                      <p className="label">{t('storm.roll.what')}</p>
                      <div className="storm-two">
                        <button type="button" className="btn storm-clear" aria-disabled={!place} disabled={developing} onClick={() => { if (place) void commit('clear'); else setMsg(t('storm.roll.first')); }}>{t('storm.roll.clear')}<small>+10</small></button>
                        <button type="button" className="btn btn-primary" aria-disabled={!place} disabled={developing} onClick={() => { if (place) setAsking(true); else setMsg(t('storm.roll.first')); }}>{t('storm.roll.problem')}<small>+20</small></button>
                      </div>
                      <button type="button" className="btn btn-ghost storm-skip" disabled={developing} onClick={nextShot}>{t('storm.roll.skip')}</button>
                    </>
                  ) : (
                    <>
                      <p className="label">{t('storm.roll.kind')}</p>
                      <ul className="storm-what">{WHAT.map((k) => <li key={k}><button type="button" disabled={developing} onClick={() => { void commit('problem', k); }}><CategoryIcon k={k === 'storm_drain_damaged' ? 'storm_drain' : k} size={30} />{t(`storm.what.${k}`)}</button></li>)}</ul>
                      <button type="button" className="btn btn-ghost storm-skip" onClick={() => setAsking(false)}>{t('storm.back')}</button>
                    </>
                  )}
                  <p className="storm-msg" role="status">{msg}</p>
                </div>
              </div>
            )}
          </>
        )}

        {view === 'done' && (
          <>
            <h2 className="storm-big">{t(finds.length === 1 ? 'storm.done.titleOne' : 'storm.done.title', { n: num(finds.length) })}</h2>
            {fresh.length > 0 && <Suspense fallback={null}><NewStamps hoods={fresh} /></Suspense>}
            {scoreLine}
            {!uid && !env.preview && waiting.length > 0 && <SignInGate storm returnTo="/storm" onSignedIn={() => setRetry((n) => n + 1)} />}
            <div className="storm-acts">
              {adding && fileButton(t('storm.done.more'), 'btn-secondary')}
              <button type="button" className="btn btn-ghost" onClick={() => setView('home')}>{t('storm.done.home')}</button>
            </div>
          </>
        )}
        {(view === 'home' || view === 'walk' || view === 'done') && (
          <>
            {todoList}
            {refused.length > 0 && view === 'done' && (
              <section aria-labelledby="storm-no-h"><h2 id="storm-no-h" className="storm-h">{t('storm.no.title')}</h2>
                <ul className="storm-nos">{refused.map((p) => <li key={p.id}><img src={p.thumb} alt="" width="48" height="48" /><span>{t(`storm.why.${p.why ?? 'unclear_photo'}`)}</span></li>)}</ul></section>
            )}
            {hoods.size > 0 && <Suspense fallback={null}><PostcardView hoods={[...hoods]} places={finds.length} points={score.points} level={level ? t(level.id) : null} /></Suspense>}
            {msg && view !== 'done' && <p className="storm-msg" role="status">{msg}</p>}
            <Suspense fallback={null}><Passport hoods={hoods} days={days} dayList={DAYS} /></Suspense>
          </>
        )}
      </div>
    </div>
  );
}
