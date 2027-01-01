/**
 * Walk, all year, with the storm crew (Rob, 2026-12-30 and 2027-01-01). Patrol: we pick the streets. Freestyle: they do. Streets
 * walked are painted on their own map and wear off in four weeks. What they find goes to the city as a normal report, or a
 * blocked drain gets cleared on the spot. Points: shared/walkPoints.ts, more of them on storm days.
 * The paint, the route and the line walked never leave this phone: together they show where someone lives.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import CategoryIcon from '../components/CategoryIcon';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { ensureGuest, useSession } from '../lib/auth';
import { hoodOfSync, loadNeighborhoods, type NeighborhoodTable } from '../lib/neighborhoods';
import { STREET, env, type Fix, type StormReportItem } from '../storm/env';
import type { CityJson } from '../storm/map';
import { loadGraph, planOffers, type Graph, type Minutes, type Route, type Spot as Corner } from '../storm/route';
import { streets } from '../storm/streets';
import { troubles, type Trouble } from '../storm/trouble';
import { useAwake } from '../storm/useAwake';
import { useSavedReports } from '../storm/useSavedReports';
import HowTo from '../storm/HowTo';
import Patches, { PatchArt, usePatchText } from '../storm/Patches';
import { WALK_PATCHES, earned, type Patch, type Tally } from '../storm/patchList';
import Shelf, { JunkArt } from '../storm/Shelf';
import { JUNK, chances, junkOf, type Junk } from '../storm/junk';
import Bonus from '../storm/Bonus';
import { Clip, readyClip, type Mode } from '../storm/Film';
import { PROBLEM_POINTS, etDay, patrolMinutes } from '@shared/stormPoints';
import { patrolWorth, walkLevel, walkScore, weatherOn, type WalkLevel } from '@shared/walkPoints';
import { ApiError } from '../api/types';
import FindCard, { useKind } from './FindCard';
import { NONE, hear, walked } from './line';
import { blocks, favor, lineOf, metres, wear, type At, type Paint } from './paint';
import { getMine, load, loadPaint, save, sendPatrols, type Found, type Mine, type Out } from './store';
import { WalkMap, type Mark } from './WalkMap';
import '../storm/StormGame.css';
import './Walk.css';

type View = 'home' | 'plan' | 'out' | 'end';
interface Data { g: Graph; map: string; corners: Corner[]; hoods: NeighborhoodTable }
const MINUTES: Minutes[] = [20, 40, 60, 120];
/** A walk nobody ended by now is over. */
const STALE_MS = 12 * 3_600_000;
/** Close enough to a problem to be standing at it. */
const NEAR = 40;
/** This close to a route, a problem is on it. */
const ON_ROUTE = 45;
const CLOSE_UP = 0.42;
/** The one place Walk is explained: three pictures, once. */
const HOW = [['how-paint.webp', 'walk.how.1'], ['how3.webp', 'walk.how.2'], ['how4.webp', 'walk.how.3']] as const;
/** Patches the storm game already showed on this phone aren't new. */
const stormPatches = (): string[] => { try { return (JSON.parse(localStorage.getItem('fixmypvd.storm.v1') ?? '{}') as { patches?: string[] }).patches ?? []; } catch { return []; } };
const CITY: At[] = [[41.852, -71.44], [41.795, -71.385]];
const mi = (m: number) => (m / 1609.34).toFixed(1);
const at = (p: { lat: number; lng: number }): At => [p.lat, p.lng];
const Camera = () => <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" aria-hidden="true"><path d="M3 8h4l1.6-2.6h6.8L17 8h4v11H3Z" /><circle cx="12" cy="13" r="3.6" /></svg>;
const Target = () => <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg>;

const file = async <T,>(name: string): Promise<T> => { const r = await fetch(`/storm/${name}.json`); if (!r.ok) throw new Error(`${name} ${r.status}`); return (await r.json()) as T; };
/** What the city has open or closed lately on the street itself, but nothing from the last day: with a few people out,
 *  today's reports on one map would draw somebody's walk. */
async function known(): Promise<Trouble[]> {
  const { getStreetMap } = await import('../api/street');
  return troubles((await getStreetMap(30)).cases.filter((c) => c.lat != null && c.lng != null && c.createdAt && Date.parse(c.createdAt) < env.now() - 86_400_000 && STREET.has(c.category))
    .map((c) => ({ id: c.id, lat: c.lat!, lng: c.lng!, category: c.category, at: c.createdAt!, status: c.status, open: c.open, street: c.street, note: c.resolution })));
}

export default function Walk() {
  const { t, lang } = useI18n(), kind = useKind(), nav = useNavigate(), loc = useLocation();
  const session = useSession(), uid = session?.uid;
  const now = env.now(), today = etDay(now), weather = weatherOn(today);
  const num = (n: number) => n.toLocaleString(lang === 'es' ? 'es-US' : 'en-US');
  const date = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00-05:00` : iso).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { month: 'long', day: 'numeric', timeZone: 'America/New_York' });
  const many = (n: number, key: string) => t(n === 1 ? `${key}.one` : key, { n: num(n) });

  // ── The map ──
  const canvas = useRef<HTMLCanvasElement>(null), map = useRef<WalkMap | null>(null), panel = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [paint, setPaint] = useState<Paint>(new Map());
  const tapped = useRef((_: string | null) => {});
  useEffect(() => {
    let live = true, ro: ResizeObserver | null = null;
    const el = canvas.current!;
    setFailed(false);
    Promise.all([file<CityJson>('city'), file<Parameters<typeof loadGraph>[0]>('walk').then(loadGraph), file<Corner[]>('spots'), loadNeighborhoods()]).then(([city, g, corners, hoods]) => {
      if (!live) return;
      const m = new WalkMap(el, city, hoods), id = `${g.N}-${g.M}`;
      map.current = m; m.setStreets(streets(g)); m.flyFit(CITY, 0);
      ro = new ResizeObserver(() => m.resize()); ro.observe(el);
      setPaint(loadPaint(id, env.now())); setData({ g, map: id, corners, hoods });
    }).catch(() => { if (live) setFailed(true); });
    const pts = new Map<number, At>(); let moved = 0, pinch = 0;
    const where = (e: PointerEvent): At => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const down = (e: PointerEvent) => { el.setPointerCapture(e.pointerId); pts.set(e.pointerId, where(e)); if (pts.size === 1) moved = 0; pinch = 0; };
    const move = (e: PointerEvent) => {
      const was = pts.get(e.pointerId), m = map.current; if (!was || !m) return;
      const p = where(e); pts.set(e.pointerId, p);
      if (pts.size === 1) { moved += Math.hypot(p[0] - was[0], p[1] - was[1]); if (moved > 6) m.pan(p[0] - was[0], p[1] - was[1]); return; }
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      m.pan((p[0] - was[0]) / 2, (p[1] - was[1]) / 2); if (pinch) m.zoom(d / pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); pinch = d; moved = 99;
    };
    const up = (e: PointerEvent) => { const p = pts.get(e.pointerId); pts.delete(e.pointerId); pinch = 0; if (p && moved <= 6 && !pts.size && e.type === 'pointerup') tapped.current(map.current?.spotAt(...p) ?? null); };
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); map.current?.zoom(Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top); };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      live = false; ro?.disconnect(); map.current?.destroy(); map.current = null;
      el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); el.removeEventListener('wheel', wheel);
    };
  }, [tries]);

  // ── The walk under way: kept on the phone, so a reload or a call doesn't end it ──
  const [out, setOut] = useState<Out | null>(() => load().out);
  const [view, setView] = useState<View>(out ? 'out' : 'home');
  const [photo, setPhoto] = useState<File | null>(null);
  const [end, setEnd] = useState<{ out: Out; painted: number; points: number; x: number; junk: Junk[]; up: WalkLevel | null } | null>(null);
  useEffect(() => { save({ out }); }, [out]);
  // Looking for a route is one step deeper, so the phone's Back button returns to the first screen.
  const deep = !!(loc.state as { plan?: boolean } | null)?.plan;
  useEffect(() => { if (!deep) setView((v) => (v === 'plan' ? 'home' : v)); }, [deep]);
  // Back can beat the router's own render, and then `deep` never changes: ask the browser.
  useEffect(() => {
    const back = () => { if (!(history.state as { usr?: { plan?: boolean } } | null)?.usr?.plan) setView((v) => (v === 'plan' ? 'home' : v)); };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const toPlan = () => { setTurn(0); setRoute(null); setStart(null); nav(loc.pathname, { state: { plan: true }, replace: deep }); setView('plan'); };

  // ── Where they are ──
  const [me, setMe] = useState<Fix | null>(null);
  const [lost, setLost] = useState<'denied' | 'lost' | null>(null);
  const [asked, setAsked] = useState(0);
  const fix = useRef<Fix | null>(null);
  const watching = (view === 'plan' || view === 'out') && !!data;
  const [say, setSay] = useState<string | null>(null);
  useEffect(() => { if (!say) return; const id = setTimeout(() => setSay(null), 3600); return () => clearTimeout(id); }, [say]);
  useEffect(() => {
    if (!watching) return;
    setLost(null);
    return env.watch((f) => {
      fix.current = f; setMe(f); setLost(null);
      setOut((o) => { if (!o) return o; const line = hear(o.line, f, data!.g); return line === o.line ? o : { ...o, line }; });
    }, (denied, gone) => { if (denied || gone) { fix.current = null; setMe(null); } if (!fix.current) setLost(denied ? 'denied' : 'lost'); });
  }, [watching, asked]); // eslint-disable-line react-hooks/exhaustive-deps
  useAwake(view === 'out');
  const outside = !!me && !!data && !hoodOfSync(data.hoods, me.lat, me.lng);
  const guesses = out?.line.segs.filter((s) => s.g).length ?? 0, told = useRef(guesses);
  useEffect(() => { if (guesses > told.current) setSay(t('walk.filled')); told.current = guesses; }, [guesses, t]);

  // ── Problems the city already knows ──
  const [spots, setSpots] = useState<Trouble[]>([]);
  const wants = view === 'plan' || view === 'out';
  useEffect(() => { if (wants && !spots.length) known().then(setSpots).catch(() => {}); }, [wants]); // eslint-disable-line react-hooks/exhaustive-deps
  const along = useCallback((path: readonly At[]) => spots.filter((s) => path.some((p) => metres(p, at(s)) < ON_ROUTE)), [spots]);

  // ── Patrol: one route at a time, over bare and worn streets first ──
  const [minutes, setMinutes] = useState<Minutes>(40);
  const [turn, setTurn] = useState(0);
  const [start, setStart] = useState<At | null>(null); // where they stood when they asked
  const [route, setRoute] = useState<{ r: Route; bare: number } | null>(null);
  const [none, setNone] = useState(false);
  useEffect(() => { if (view === 'plan' && !start && me && !outside) setStart(at(me)); }, [view, start, me, outside]);
  useEffect(() => {
    if (view !== 'plan' || !data || !start) return;
    setRoute(null); setNone(false);
    const id = setTimeout(() => { // paint first: planning can take a moment on an older phone
      const { g, corners } = data, when = env.now(), back = favor(g, paint, when);
      const o = planOffers(g, corners, { lat: start[0], lng: start[1] }, { minutes, seed: Math.floor(turn / 3) });
      back();
      const all = [o.new, o.winding, o.scenic].filter((r): r is Route => !!r)
        .map((r) => ({ r, bare: [...blocks(g, r.path)].filter((e) => wear(paint.get(e) ?? 0, when) > 0).length })).sort((a, b) => b.bare - a.bare);
      const pick = all[turn % Math.max(1, all.length)];
      setRoute(pick ?? null); setNone(!pick);
      if (pick) { track('walk_offer', { category: String(minutes) }); map.current?.flyFit(pick.r.path, 700); }
    }, 40);
    return () => clearTimeout(id);
  }, [view, data, minutes, turn, start]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Before setting out: the cards, once ever; then the crew's five seconds, once a day for each mode ──
  const [how, setHow] = useState<{ r: Route | null } | null>(null);
  const [clip, setClip] = useState<Mode | null>(null);
  useEffect(() => { if (view === 'plan') readyClip('patrol', lang); else if (view === 'home' && data) readyClip('freestyle', lang); }, [view, lang, data]);
  const go = (r: Route | null) => { if (load().how) setOutNow(r); else setHow({ r }); };
  const setOutNow = (r: Route | null) => {
    const mode = r ? 'patrol' : 'freestyle', was = load().clip;
    if (was?.[mode] !== today) { save({ clip: { ...was, [mode]: today } }); setClip(mode); }
    track('walk_start', { category: r ? 'patrol' : 'freestyle', ...(r ? { minutes: patrolMinutes(r.minutes) } : {}) });
    // From the route picker the phone already knows where they are, and won't say it again until they move.
    const f = view === 'plan' ? fix.current : null;
    told.current = 0; fix.current = f; setMe(f);
    setOut({ route: r, t: env.now(), line: f ? hear(NONE, { ...f, t: env.now() }, data!.g) : NONE, found: [], from: points }); setPicked(null); setShut(null); setSay(null); setView('out');
  };

  // ── Points and reports ──
  const [mine, setMine] = useState<Mine | null>(null);
  const [reports, setReports] = useState<StormReportItem[]>([]);
  const readReports = useCallback(() => { env.reports().then(setReports).catch(() => {}); }, []);
  useEffect(() => { if (!uid) { setMine(null); setReports([]); return; } getMine().then(setMine).catch(() => {}); readReports(); }, [uid, readReports]);
  const saves = useSavedReports(!!uid, readReports);
  const [patrols, setPatrols] = useState(() => load().patrols);
  useEffect(() => { save({ patrols }); }, [patrols]);
  const [noGuest, setNoGuest] = useState(false);
  const [later, setLater] = useState(0);
  const unsent = patrols.length + saves.waiting.size;
  // The first thing worth keeping makes this phone a guest; nobody signs in to walk.
  useEffect(() => { if (unsent && !uid && !noGuest && navigator.onLine) void ensureGuest().catch(() => setNoGuest(true)); }, [unsent, uid, noGuest, later]);
  useEffect(() => {
    if (!uid || !patrols.length || !navigator.onLine) return;
    let live = true, id = 0;
    const gone = new Set(patrols.slice(0, 50).map((p) => p.id)), drop = () => setPatrols((l) => l.filter((p) => !gone.has(p.id)));
    sendPatrols(patrols).then((m) => { setMine(m); drop(); }).catch((e) => {
      if (e instanceof ApiError && e.status === 400) drop(); // too old, or a clock that is days off: it will never go
      else if (live) id = window.setTimeout(() => setLater((n) => n + 1), 60_000);
    });
    return () => { live = false; clearTimeout(id); };
  }, [uid, patrols, later]);
  useEffect(() => { const back = () => setLater((n) => n + 1); window.addEventListener('online', back); return () => window.removeEventListener('online', back); }, []);
  const points = walkScore({ checks: mine?.checks, patrols: [...(mine?.patrols ?? []), ...patrols], drains: mine?.drains ?? [], reports });

  // ── Ranks, patches, and what turned up: the storm crew's, kept going ──
  const [meters, setMeters] = useState(() => load().meters);
  const [days, setDays] = useState(() => load().days ?? []);
  const [junk, setJunk] = useState(() => load().junk);
  const [shownPatches, setShownPatches] = useState(() => load().patches ?? stormPatches());
  useEffect(() => { save({ meters, days, junk, patches: shownPatches }); }, [meters, days, junk, shownPatches]);
  // Someone who walked before this was counted starts from their paint; a shelf starts with what the storm blew in.
  useEffect(() => { if (data && meters == null) setMeters([...paint.keys()].reduce((n, e) => n + data.g.len[e], 0)); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (mine?.patrols.length && !junk) setJunk(junkOf([...mine.patrols].sort((a, b) => a.at.localeCompare(b.at)).flatMap(chances))); }, [mine]); // eslint-disable-line react-hooks/exhaustive-deps
  const patch = usePatchText();
  const tally = useMemo<Tally>(() => {
    const done = [...new Map([...(mine?.patrols ?? []), ...patrols].map((p) => [p.id, p])).values()], drains = mine?.drains ?? [], filed = reports.filter((r) => r.status === 'sent');
    const out = new Set([...days, ...[...done, ...drains, ...(mine?.checks ?? [])].map((x) => x.day)]), cleared = drains.length ? ['storm_drain'] : [];
    return { out: out.size > 0, minutes: done.reduce((n, p) => n + p.minutes, 0), had: new Set(shownPatches), days: out.size, daysLeft: 999, stamp: false, crew: 0, miles: (meters ?? 0) / 1609.34, fixed: drains.length, storm: [...out].some((d) => !!weatherOn(d)),
      found: new Set([...reports.map((r) => r.category), ...cleared]), city: new Set([...filed.map((r) => r.category), ...cleared]), reports: filed.length };
  }, [mine, patrols, reports, days, meters, shownPatches]);
  const kept = WALK_PATCHES.filter((p) => earned(p, tally)), fresh = kept.filter((p) => !shownPatches.includes(p.id));
  const [cheer, setCheer] = useState<{ f: Found; plus: number } | null>(null);
  useEffect(() => { if (!cheer) return; const id = setTimeout(() => setCheer(null), cheer.f.x ? 5600 : 3200); return () => clearTimeout(id); }, [cheer]);
  const [award, setAward] = useState<Patch | null>(null);
  const due = fresh[0]?.id, quiet = !award && !cheer && !clip && !how && !photo && view !== 'plan' && !(uid && !mine);
  useEffect(() => {
    if (!due || !quiet) return;
    const id = setTimeout(() => {
      setAward(fresh[0]);
      setShownPatches((l) => [...l, ...fresh.slice(0, fresh.length > 3 ? undefined : 1).map((p) => p.id)]); // a new phone, signed in: one of many, not a parade
      if (navigator.vibrate) try { navigator.vibrate([40, 60, 40, 60, 120]); } catch { /* not allowed */ }
    }, 700);
    return () => clearTimeout(id);
  }, [due, quiet]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!award) return; const id = setTimeout(() => setAward(null), 3400); return () => clearTimeout(id); }, [award]);
  const [bag, setBag] = useState(false);

  const hashes = useRef<string[]>([]);
  const placeAt = useCallback((p: At) => { let name = '', d = Infinity; for (const c of data?.corners ?? []) { const m = metres(at(c), p); if (m < d) { d = m; name = c.n; } } return { name, near: d > ON_ROUTE }; }, [data]);
  const onFound = (f: Found, all?: Mine) => {
    if (all) setMine(all); else void saves.reload();
    setOut((o) => o && { ...o, found: [...o.found, f] }); setPhoto(null); setSay(null); setCheer({ f, plus: PROBLEM_POINTS * (f.x ?? 1) * (weather?.x ?? 1) });
  };

  // ── The end ──
  const finish = useCallback((o: Out, when: number) => {
    if (!data) return;
    const { g } = data, on = new Set<number>();
    for (const s of o.line.segs) for (const e of blocks(g, s.p)) on.add(e);
    const next = new Map(paint);
    for (const e of on) next.set(e, when);
    let all = 0, did = 0;
    if (o.route) for (const e of blocks(g, o.route.path)) { all += g.len[e]; if (on.has(e) || g.twin.subarray(g.T0[e], g.T0[e + 1]).some((f) => on.has(f))) did += g.len[e]; }
    const worth = o.route && all ? patrolWorth(patrolMinutes(o.route.minutes), did / all, (when - o.t) / 60_000) : 0, day = etDay(when), x = weatherOn(day)?.x ?? 1;
    if (worth) setPatrols((l) => [...l, { id: crypto.randomUUID(), minutes: worth, day }]);
    const finds = o.found.reduce((n, f) => n + PROBLEM_POINTS * (f.x ?? 1), 0);
    track('walk_end', { category: o.route ? 'patrol' : 'freestyle', minutes: Math.round((when - o.t) / 60_000), found: o.found.length });
    const dist = walked(o.line), plus = (worth + finds) * x, was = o.from == null ? null : walkLevel(o.from).level, now = walkLevel((o.from ?? 0) + plus).level;
    // Something turns up on any real walk, one for each 20 minutes; the turkey's fry is always last.
    const shelf = junk ?? [], left = JUNK.filter((j) => j !== 'fry' && !shelf.includes(j)).sort(() => Math.random() - 0.5), found = dist < 400 ? [] : [...left, ...(shelf.includes('fry') ? [] : ['fry' as const])].slice(0, Math.max(1, Math.min(4, Math.floor((when - o.t) / 1_200_000))));
    setMeters((m) => (m ?? 0) + dist); if (found.length) setJunk([...shelf, ...found]);
    if (dist >= 80 || worth || finds) setDays((l) => (l.includes(day) ? l : [...l, day]));
    save({ map: data.map, paint: [...next].filter(([, at]) => wear(at, when) < 4) });
    setPaint(next); setEnd({ out: o, painted: on.size, points: plus, x, junk: found, up: o.from != null && now !== was ? now : null }); setCheer(null); setOut(null); setPicked(null); setSay(null); setPhoto(null); setView('end');
  }, [data, paint, junk]);
  // Left open overnight: it ended where the phone last heard of it.
  useEffect(() => { if (data && out && env.now() - (out.line.last?.t ?? out.t) > STALE_MS) finish(out, out.line.last?.t ?? out.t); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── What the map shows ──
  const lines = useMemo(() => {
    const by: At[][][] = [[], [], [], []]; let all = 0, soon = 0;
    if (data) for (const [e, when] of paint) { const w = wear(when, now); if (w > 3) continue; by[w].push(lineOf(data.g, e)); all += data.g.len[e]; if (w === 3) soon += data.g.len[e]; }
    return { by, all, soon };
  }, [data, paint, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const [picked, setPicked] = useState<string | null>(null);
  const [shut, setShut] = useState<string | null>(null);
  const shown = useMemo(() => (view === 'plan' ? (route ? along(route.r.path) : []) : view === 'out' ? (out?.route ? along(out.route.path) : spots) : []), [view, route, out?.route, along, spots]);
  const near = me && view === 'out' ? shown.find((s) => metres(at(s), at(me)) < NEAR) : undefined;
  const spot = view === 'out' ? shown.find((s) => s.id === (picked ?? (near && near.id !== shut ? near.id : null))) : undefined;
  tapped.current = (id) => { if (view === 'out' && !photo) { setPicked(id); if (!id && near) setShut(near.id); } };
  const shownOut = view === 'out' ? out : view === 'end' ? end?.out ?? null : null;
  useEffect(() => {
    const segs = shownOut?.line.segs.filter((s) => s.p.length > 1) ?? [], path = view === 'plan' ? route?.r.path : view === 'out' ? out?.route?.path : undefined;
    map.current?.update({
      paint: lines.by, me: me && (view === 'out' || view === 'plan') ? at(me) : null, route: path ?? null, end: view === 'out' && path ? path[path.length - 1] : null,
      trails: segs.filter((s) => !s.g).map((s) => s.p), guess: segs.filter((s) => s.g).map((s) => s.p),
      spots: shown.map((s) => ({ id: s.id, at: at(s), open: s.open })), picked: spot?.id ?? null, marks: (shownOut?.found ?? []).map((f): Mark => ({ id: f.id, at: f.at, kind: f.how })), storm: !!weather,
    });
  });
  useEffect(() => {
    if (!data) return;
    map.current?.insets(view === 'home' ? 96 : 0, 0); // the title, over the map
    if (view === 'home') { const p = lines.by.flat(2); map.current?.flyFit(p.length ? p : CITY, 800); }
    if (view === 'end') { const p = end!.out.line.segs.flatMap((s) => s.p); if (p.length) map.current?.flyFit(p, 800); }
  }, [view, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const framed = useRef(0);
  useEffect(() => { if (view === 'out') framed.current = 0; }, [view]);
  useEffect(() => {
    if (view !== 'out' || !me || (framed.current && (map.current?.moved || Date.now() - framed.current < 700))) return;
    framed.current = Date.now(); map.current?.flyTo(at(me), CLOSE_UP, 690);
  }, [me, view]);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } (panel.current?.querySelector<HTMLElement>('h1,h2') ?? panel.current?.parentElement?.querySelector<HTMLElement>('h1'))?.focus({ preventScroll: true }); window.scrollTo(0, 0); }, [view]);

  const miles = out ? walked(out.line) : 0;
  const atEnd = !!out?.route && !!me && metres(at(me), out.route.path[out.route.path.length - 1]) < 60 && miles > out.route.meters * 0.6;
  const trouble = failed ? 'failed' : watching && lost ? lost : watching && outside ? 'outside' : null;
  const stop = trouble && <div className="walk-stop" role="alert"><p>{t(`walk.${trouble}`)}</p>{trouble !== 'outside' && <button type="button" className="btn btn-secondary" onClick={() => (failed ? setTries((n) => n + 1) : setAsked((n) => n + 1))}>{t('walk.again')}</button>}</div>;
  const unkept = unsent > 0 && noGuest && !uid ? <p className="walk-note"><Link to="/account">{t('walk.signIn')}</Link></p>
    : saves.stuck.size > 0 || saves.refused ? <p className="walk-note">{t('walk.stuck', { n: num(Math.max(1, saves.stuck.size + saves.waiting.size)) })} <Link to="/">{t('nav.report')}</Link></p> : null;

  const newcomer = view === 'home' && !tally.out && !lines.all && !points, rank = walkLevel(points);
  /** The scoreboard: points, rank and how far the next one is. */
  const board = (
    <div className="walk-score" role="status">
      <img src="/art/turkey.svg" alt="" width="84" height="63" />
      {view === 'end' && end && <>
        <h1 tabIndex={-1}>{t(walked(end.out.line) < 80 ? 'walk.shift.zero' : 'walk.shift')}</h1>
        <p>{walked(end.out.line) >= 80 && `${t('walk.footed', { n: mi(walked(end.out.line)) })} `}{many(end.painted, 'walk.blocks')}</p>
      </>}
      <p className="walk-score-n"><b>{view === 'end' && end?.points ? `+${num(end.points)}` : num(points)}</b> {t('storm.points')}{view === 'end' && !!end?.points && end.x > 1 && ` · ${t('walk.bonus', { x: end.x })}`}{rank.level && view === 'home' && <em>{t(rank.level.id)}</em>}</p>
      {view === 'end' && end?.up && <p className="walk-up">{t('walk.rank', { level: t(end.up.id) })}</p>}
      {rank.next && points > 0 && <><span className="walk-meter" aria-hidden="true"><i style={{ width: `${Math.max(4, (100 * (points - (rank.level?.from ?? 0))) / (rank.next.from - (rank.level?.from ?? 0)))}%` }} /></span><p>{t('storm.level.next', { n: num(rank.next.from - points), level: t(rank.next.id) })}</p></>}
      {view === 'home' && <p>{lines.all > 0 ? <>{t('walk.painted', { n: mi(lines.all) })} {lines.soon > 80 && t('walk.soon', { n: mi(lines.soon) })}</> : t('walk.painted.none')}</p>}
    </div>
  );

  return (
    <div className={`walk is-${view}${photo ? ' is-photo' : ''}${weather ? ' is-storm' : ''}${newcomer ? ' is-new' : ''}`}>
      {/* What makes an edge look cut by hand. */}
      <svg className="storm-vh" aria-hidden="true"><filter id="storm-cut" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="4" /><feDisplacementMap in="SourceGraphic" scale="5" xChannelSelector="R" yChannelSelector="G" /></filter></svg>
      <div className="walk-stage">
        <canvas ref={canvas} role="img" aria-label={t('walk.map')} />
        {view === 'home' && <header className="walk-poster">
          <h1 tabIndex={-1}>{t('walk.title')}</h1>
          {newcomer && <p>{t('walk.tag')}</p>}
          {weather && <p className="walk-storm">{t('walk.weather', { x: weather.x, date: date(weather.to) })}</p>}
        </header>}
        {newcomer && <img className="walk-crew" src="/storm/crew.webp" alt={t('walk.crew.alt')} width="1800" height="1200" />}
        {view === 'out' && !photo && <>
          <button type="button" className="walk-pill" disabled={!data} onClick={() => finish(out!, env.now())}>{t('walk.end')}</button>
          <p className="walk-pill is-count"><b>{mi(miles)}</b> mi</p>
          {me && <button type="button" className="walk-pill is-me" aria-label={t('walk.me')} onClick={() => map.current?.flyTo(at(me), CLOSE_UP, 400)}><Target /></button>}
        </>}
        {cheer && view === 'out' && <div className="storm-found" role="status"><i aria-hidden="true" /><div className="storm-found-photo"><img src={cheer.f.thumb} alt="" />{!cheer.f.x && <b>+{cheer.plus}</b>}</div><strong>{t(`storm.find.${cheer.f.what}`)}</strong>{cheer.f.x && <Bonus x={cheer.f.x} />}<span>{t(`walk.say.${cheer.f.how}`)}{weather && ` ${t('walk.bonus', { x: weather.x })}.`}</span></div>}
        {say && <p className="walk-say" role="status">{say}</p>}
        <a className="walk-osm" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>
      </div>

      {how && <HowTo walk pages={HOW} onDone={(ok) => { const h = how; setHow(null); if (ok) { save({ how: true }); setOutNow(h.r); } }} />}
      {clip && <Clip mode={clip} onDone={() => setClip(null)} />}
      {award && view !== 'plan' && <div className="storm-award" role="status" key={award.id}><PatchArt id={award.id} size={148} /><p><small>{t('storm.patch.new')}</small><b>{patch.name(award)}</b><span>{t(`storm.patch.${award.id}.say`)}</span></p></div>}
      <div className="walk-panel" ref={panel}>
        {view === 'home' && <>
          {!newcomer && board}
          {stop ?? <div className="walk-two">
            <button type="button" className="btn btn-primary" disabled={!data} onClick={toPlan}><b>{t('walk.patrol')}</b><small>{t('walk.patrol.sub')}</small></button>
            <button type="button" className="btn btn-secondary" disabled={!data} onClick={() => go(null)}><b>{t('walk.free')}</b><small>{t('walk.free.sub')}</small></button>
          </div>}
          {unkept}
          {!newcomer && (kept.length > 0 || !!junk?.length) && <details className="storm-bag" open={bag} onToggle={(e) => setBag(e.currentTarget.open)}>
            <summary><b>{t('storm.bag')}</b><span aria-hidden="true">{kept.slice(-3).map((p) => <PatchArt key={p.id} id={p.id} size={34} />)}</span></summary>
            {bag && <div><Patches tally={tally} over={false} list={WALK_PATCHES} />{!!junk?.length && <Shelf have={junk} title="walk.junk" />}</div>}
          </details>}
        </>}

        {view === 'plan' && <>
          <div className="walk-bar"><h2 tabIndex={-1}>{t('walk.patrol')}</h2><button type="button" className="walk-link" onClick={() => (deep ? nav(-1) : setView('home'))}>{t('walk.back')}</button></div>
          <div className="walk-mins" role="radiogroup" aria-label={t('walk.long')}>{MINUTES.map((m) => <button key={m} type="button" role="radio" aria-checked={m === minutes} onClick={() => { setMinutes(m); setTurn(0); }}>{m < 120 ? t('walk.min', { n: m }) : t('walk.hours')}</button>)}</div>
          {stop ?? <>
            <div className="walk-offer">
              <p className="walk-route" aria-live="polite">{!start ? t('walk.finding') : none ? t('walk.none') : !route ? t('walk.planning') : <>
                <small>{t(`storm.style.${route.r.style ?? 'new'}`)}</small>
                <b>{route.r.style === 'scenic' && route.r.landmark ? route.r.landmark : route.r.main}</b>
                {[t('walk.mi', { n: mi(route.r.meters) }), route.bare > 0 && many(route.bare, 'walk.bare'), shown.length > 0 && many(shown.length, 'walk.known')].filter(Boolean).join(' · ')}</>}</p>
              <button type="button" className="btn btn-primary" disabled={!route} onClick={() => go(route!.r)}>{t('walk.take')}{route && ` +${num(patrolMinutes(route.r.minutes) * (weather?.x ?? 1))}`}</button>
            </div>
            <button type="button" className="walk-link" disabled={!route} onClick={() => setTurn((n) => n + 1)}>{t('walk.another')}</button>
          </>}
        </>}

        {view === 'out' && !photo && <>
          {stop ?? (spot ? <section className="walk-spot">
            <CategoryIcon k={spot.problems[0].category} size={34} /><h2 tabIndex={-1}>{spot.problems.map((p) => kind(p.category)).join(' + ')}<span>{spot.street}</span></h2>
            <button type="button" className="walk-x" aria-label={t('walk.close')} onClick={() => { setPicked(null); if (near) setShut(near.id); }}>×</button>
            {spot.problems.map((p) => <p key={p.id}>{t(p.n > 1 ? 'storm.trouble.many' : 'storm.trouble.one', { n: p.n, date: date(p.since) })} {t(p.open ? 'storm.trouble.open' : 'storm.trouble.closed')} {!p.open && t('storm.trouble.check')} <a href={`/street?case=${p.id}`} target="_blank" rel="noopener">{t('storm.trouble.case')}</a></p>)}
          </section> : <p className="walk-hint"><small>{t(out?.route ? 'walk.onPatrol' : 'walk.free')}</small>{t(!me ? 'walk.finding' : atEnd ? 'walk.whole' : out?.route ? 'walk.follow' : 'walk.anywhere')}</p>)}
          <div className="walk-actions"><label className="walk-shutter"><i><Camera /></i>{t('walk.found')}<input type="file" accept="image/*" capture="environment" className="walk-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { track('walk_photo'); setPicked(null); setSay(null); setPhoto(f); } }} /></label></div>
        </>}
        {view === 'out' && photo && <FindCard key={`${photo.name}${photo.lastModified}${photo.size}`} file={photo} last={() => fix.current} hashes={hashes.current} placeAt={placeAt} onRetake={(why) => { setPhoto(null); setSay(t(why)); }} onCancel={() => setPhoto(null)} onFound={onFound} />}

        {view === 'end' && end && <>
          {board}
          {end.junk.length > 0 && <section className="walk-turned"><h2>{t('walk.turned')}</h2>{end.junk.map((id) => <div className="storm-blown" key={id}><JunkArt id={id} size={72} /><p><strong>{t(`storm.junk.${id}`)}</strong>{t(`storm.junk.${id}.say`)}</p></div>)}</section>}
          {end.out.found.length > 0 && <ul className="walk-found">{end.out.found.map((f) => <li key={f.id}><CategoryIcon k={f.what} size={26} /><span><b>{kind(f.what)}</b>{f.place}</span><em className={`is-${f.how}`}>{t(`walk.${f.how}`)}</em></li>)}</ul>}
          {unkept}
          <button type="button" className="btn btn-primary" onClick={() => { setEnd(null); if (deep) nav(-1); setView('home'); }}>{t('walk.done')}</button>
        </>}
      </div>
    </div>
  );
}
