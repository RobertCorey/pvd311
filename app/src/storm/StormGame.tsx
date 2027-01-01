import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { STORM_KINDS, stormPhase, stormPhotosOpen } from '@shared/storm';
import { PROBLEM_POINTS, etDay, patrolMinutes, samePhoto, stormLevel, stormOff, stormScore, type StormCheck, type StormDrain, type StormPatrol } from '@shared/stormPoints';
import { ApiError } from '../api/types';
import AppCard from './AppCard';
import CategoryIcon from '../components/CategoryIcon';
import Bonus from './Bonus';
import Boots from './Boots';
import DrainCard from './DrainCard';
import SignInGate from '../components/SignInGate';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { codeSentTo, ensureGuest, useSession } from '../lib/auth';
import { shortLabel } from '../lib/categories';
import { sentDrafts } from '../lib/draft';
import { useSavedReports } from './useSavedReports';
import { homeOf } from './home';
import { hoodOfSync, loadNeighborhoods, type NeighborhoodTable } from '../lib/neighborhoods';
import { env, type CrewCount, type Fix, type StormReportItem } from './env';
import Film, { Clip, filmDue, readyClip, type Mode } from './Film';
import HowTo, { howDue } from './HowTo';
import Notify from './Notify';
import type { CityJson, Find } from './map';
import Patches, { PatchArt, usePatchText } from './Patches';
import { PATCHES, earned, nextPatch, type Patch, type Tally } from './patchList';
import { chances, junkOf, type Junk } from './junk';
import Quiet from './Quiet';
import Shelf, { JunkArt } from './Shelf';
import SendCard from './SendCard';
import { streets } from './streets';
import TroubleCard, { TroubleMark } from './TroubleCard';
import type { Trouble } from './trouble';
import { useAwake } from './useAwake';
import { develop, merge, metres, photos, repeats, type Patrol, type Print, type Shot } from './roll';
import { loadGraph, ownVia, parseVia, planOffers, planVia, type Graph, type Minutes, type Offers, type Route, type Style } from './route';
import StormStage, { type StageHandle } from './StormStage';
import './StormGame.css';
import './StormPrint.css';

const Passport = lazy(() => import('./Passport'));

/** The opening film: it plays by itself the first time someone opens the event. */
const FILM = { src: 'film.mp4', poster: 'film.jpg' };
const DAYS = ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
const MINUTES: Minutes[] = [20, 40, 60, 120];
const STYLES: Style[] = ['scenic', 'winding', 'new'];
/** What a problem photo can be: the event's own list, then anything at all. */
const WHAT = [...STORM_KINDS, 'unsure'] as const;
const KEY = 'fixmypvd.storm.v1';

type LatLng = { lat: number; lng: number };
type Spot = { id: string; n: string; lat: number; lng: number; k: number; hood: string; w: number };
/** The patrol they are on, as kept on the phone. Never sent anywhere. */
interface Walk { route: Route; start: LatLng; day: string; /** When they took it. */ t?: number; /** The points it was made from, when it came from a link or the account. */ via?: string }
interface Saved { walk: Walk | null; /** When the walk last changed: with two tabs open, the later one stands. */ at?: number; prints: Print[]; /** Patrols marked clear on this phone. */ patrols?: Patrol[]; /** Patches already shown. */ patches?: string[] }
/** `words`: a sentence, not a score. `find`: a problem they found, with its photo. `junk`: what turned up on a patrol. */
interface Cheer { big: string; small: string; won?: boolean; words?: boolean; find?: { thumb: string; plus: number; /** The drain clear bonus. */ x?: number }; junk?: Junk; /** News of somebody else: a small line, out of the way. */ live?: boolean }
type View = 'home' | 'walk' | 'pick' | 'shot';

/** Close enough to a corner for a photo to be of it. */
const AT = 45;
/** Close enough to the end of a route to mark it clear: the line stops at the street, and they may be at their door. */
const END = 60;
/** Close enough to a problem spot to be standing at it. */
const NEAR = 60;
/** A patrol not marked clear by now was given up. */
const STALE_MS = 12 * 3_600_000;
/** A photo's place: the phone's own spot, and the corner it belongs to when that is right there. */
interface Place { at: LatLng; corner: string | null; name: string; near: boolean }

function load(): Saved {
  try { const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null; if (s && Array.isArray(s.prints)) return { ...s, walk: s.walk ?? null }; } catch { /* private mode, or an old copy */ }
  return { walk: null, prints: [] };
}
/** What this tab has, joined with what another tab saved meanwhile. */
const join = (mine: Saved): Saved => { const o = load(), later = (o.at ?? 0) > (mine.at ?? 0); return { walk: later ? o.walk : mine.walk, at: Math.max(o.at ?? 0, mine.at ?? 0), prints: merge(mine.prints, o.prints), patrols: merge(mine.patrols ?? [], o.patrols ?? []), patches: [...new Set([...(mine.patches ?? []), ...(o.patches ?? [])])] }; };
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const json = async <T,>(name: string): Promise<T> => { const r = await fetch(`${env.base}${name}.json`); if (!r.ok) throw new Error(`${name} ${r.status}`); return (await r.json()) as T; };

/** Room the map leaves for what floats over it: the title at home, the hint and the zoom buttons elsewhere. */
const insets = (v: View) => ({ top: v === 'home' ? 34 : v === 'walk' ? 56 : 0, right: v === 'home' ? 0 : 46, bottom: 0, left: v === 'home' ? 20 : 0 });

const CameraIcon = () => <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round"><path d="M3 8h4l1.6-2.6h6.8L17 8h4v11H3Z" /><circle cx="12" cy="13" r="3.6" /></svg>;

/** The After-Storm Walk as a game, two ways to play (Rob, 2026-12-29). Patrol: pick a route, longer ones worth more, walk
 *  it, mark it clear at its end. Freestyle: walk anywhere. On both they photograph what the storm broke. Nobody follows the
 *  phone in between: the button at the end needs them to stand there, no sooner than half the time the route takes.
 *  The phone says where a photo was taken; nobody places one by hand, and without location there is no game (the normal
 *  report form is still there). Rules: shared/stormPoints.ts. A patrol never reaches the city, and its route never leaves
 *  the phone; a problem goes as a normal report: a photo, what it is, one Send (SendCard), and the points come with that tap.
 *  If the AI check or a person calls it junk they are taken back, and the first screen says which and why.
 *  Nothing compares people. */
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

  const taken = walk?.t ?? saved.at ?? 0, over = !!walk && env.now() - taken > STALE_MS;
  const route = phase === 'on' && !over ? walk?.route ?? null : null;
  const [view, setViewNow] = useState<View>('home');
  const show = useCallback((v: View) => {
    setViewNow(v); setMsg(null); setSending(null); setPicked(null);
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
  /** The problem on the card right now: photographed a moment ago (`fresh`, kept only once it is sent), from the list, or sent from a phone that isn't signed in yet. */
  const [sending, setSending] = useState<{ p: Print; fresh?: boolean; sent?: boolean; /** A blocked drain: first, will they clear it themselves? */ drain?: 'ask' | 'wait' } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  /** The problem spot they tapped, and the one they closed while standing at it. */
  const [picked, setPicked] = useState<string | null>(null);
  const [shut, setShut] = useState<string | null>(null);

  // ── What the server knows: patrols, check-ins from before them, and sent reports ──
  const [checks, setChecks] = useState<StormCheck[]>([]);
  const [cleared, setCleared] = useState<StormPatrol[]>([]);
  const [dry, setDry] = useState<StormDrain[]>([]);
  const [listed, setListed] = useState<StormReportItem[] | null>(null);
  const inTime = useMemo(() => (listed ?? []).filter((x) => !!x.createdAt && stormPhotosOpen(Date.parse(x.createdAt))), [listed]);
  const reports = useMemo(() => inTime.filter((x) => !stormOff(x) && x.status !== 'rejected'), [inTime]);
  /** These lost their points. One they took back themselves needs no explaining. */
  const off = useMemo(() => inTime.filter((x) => stormOff(x) && x.notFiled?.code !== 'cancelled'), [inTime]);
  const [film, setFilm] = useState(() => phase !== 'after' && !load().prints.length && filmDue());
  /** How to play: before the first walk, with where it leads, or `look` when asked for. */
  const [how, setHow] = useState<'walk' | 'pick' | 'look' | null>(null);
  const head = (to: 'walk' | 'pick') => { if (to === 'pick') { setSeed(0); setUnlinked(false); setOffers(null); setStart(null); readyClip('patrol', lang); } else if (!saved.walk) setClip('freestyle'); setView(to); };
  /** The five seconds at the start of a patrol or freestyle, not on the way back to a route. */
  const [clip, setClip] = useState<Mode | null>(null);
  const clipped = useRef<Mode | null>(null);
  useEffect(() => { if (clipped.current && !clip) top.current?.querySelector<HTMLElement>('.storm-panel h2[tabindex]')?.focus({ preventScroll: true }); clipped.current = clip; }, [clip]); // it held the focus
  const go = (to: 'walk' | 'pick') => { if (howDue()) { readyClip(to === 'pick' ? 'patrol' : 'freestyle', lang); setHow(to); } else head(to); };
  const uid = session?.uid;
  /** A guest's offer to sign in, opened. A code that is on its way opens it again after a reload. */
  const [joining, setJoining] = useState(() => !!codeSentTo());
  /** Signed in on this page just now: say so, and whether everything came along (lib/auth keeps the guest until it did). */
  const [joined, setJoined] = useState<{ all: boolean } | null>(null);
  const account = !!uid && !session?.guest, had = useRef(account);
  useEffect(() => {
    if (account && !had.current) { let all = true; try { all = !localStorage.getItem('fixmypvd.guest'); } catch { /* private mode */ } setJoined({ all }); setJoining(false); }
    had.current = account;
  }, [account]);
  /** This phone couldn't be a guest (too many new ones on its network, or refused): then only signing in saves things. */
  const [noGuest, setNoGuest] = useState(false);
  useEffect(() => {
    if ((!uid && !env.preview) || phase === 'before') return;
    let live = true;
    env.mine().then((m) => { if (live) { setChecks(m.checks); setCleared(m.patrols); setDry(m.drains); } }).catch(() => {});
    env.reports().then((r) => { if (live) setListed(r); }).catch(() => {});
    return () => { live = false; };
  }, [uid, phase]);

  // ── Patrols (and old check-ins) the server doesn't have yet: all at once, while signed in and online ──
  const busy = useRef(false);
  const notBefore = useRef(0);
  const [retry, setRetry] = useState(0);
  const patrols = useMemo(() => saved.patrols ?? [], [saved.patrols]);
  const waiting = prints.filter((p) => p.state === 'new' && p.kind === 'checkin'), unsent = patrols.filter((p) => p.state === 'new');
  // Refused as too early while the opening time moved around that morning (Dec 29): they count now. Once a visit, so a server that
  // still says no is not asked forever.
  const reopened = useRef(false);
  useEffect(() => {
    if (phase !== 'on' || reopened.current) return;
    reopened.current = true;
    setSaved((s) => (s.prints.some((x) => x.why === 'closed') ? { ...s, prints: s.prints.map((x) => (x.why === 'closed' && x.kind === 'checkin' ? { ...x, state: 'new', why: undefined } : x)) } : s));
  }, [phase]);
  const nextUp = waiting[0]?.id ?? unsent[0]?.id;
  // The first thing they do makes this phone a guest, so nobody signs in to play or to send (Rob, 2026-12-28). Offline, the
  // next try is when the phone is back.
  const beGuest = useCallback(async (): Promise<boolean> => {
    if (uid || env.preview) return true;
    if (!navigator.onLine) return true; // it waits on this phone; nothing to ask
    return ensureGuest().then(() => true, () => { setNoGuest(true); return false; });
  }, [uid]);
  const canCheck = (!!uid || !!env.preview) && phase !== 'before';
  useEffect(() => {
    if (!nextUp || !canCheck || busy.current) return;
    const wait = notBefore.current - Date.now();
    if (wait > 0) { const id = setTimeout(() => setRetry((n) => n + 1), Math.min(wait + 50, 2 ** 31 - 1)); return () => clearTimeout(id); }
    busy.current = true;
    const ids = (waiting.length ? waiting.slice(0, 200) : unsent.slice(0, 50)).map((p) => p.id);
    const done = <T extends { id: string }>(l: T[], patch: object) => l.map((x) => (ids.includes(x.id) ? { ...x, ...patch } : x));
    const settle = (patch: { state: 'ok' | 'no'; why?: string }) => setSaved((s) => ({ ...s, prints: done(s.prints, patch), patrols: done(s.patrols ?? [], patch) }));
    (waiting.length ? env.checkIn(waiting).then(setChecks) : env.clear(unsent).then(setCleared)).then(() => settle({ state: 'ok' })).catch((e) => {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 403) settle({ state: 'no', why: 'closed' });
      else if (status === 400) settle({ state: 'no', why: 'outside' }); // the only thing wrong with a corner from our own map, or a clock that is days off
      else notBefore.current = Date.now() + Math.max(30, (e instanceof ApiError && e.retryAfterSec) || 60) * 1000;
    }).finally(() => { busy.current = false; setRetry((n) => n + 1); });
  }, [nextUp, canCheck, retry]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const back = () => { notBefore.current = 0; setRetry((n) => n + 1); }; window.addEventListener('online', back); return () => window.removeEventListener('online', back); }, []);

  // ── What is on the map ──
  const sent = reports.filter((r) => r.lat != null && r.lng != null) as (StormReportItem & LatLng)[];
  /** Which report a problem photo became: they share a key. */
  const reportOf = useMemo(() => new Map((listed ?? []).filter((r) => r.clientId).map((r) => [r.clientId!, r])), [listed]);
  const [handed, setHanded] = useState(() => new Set(sentDrafts.all())); // sent from the form on this phone, maybe not on the server's list yet
  /** Of those, the ones still in this phone's outbox: `waiting` go out by themselves from here, `stuck` need another look. */
  const later = useRef(0);
  const saves = useSavedReports(!!uid, () => {
    const read = () => { env.reports().then(setListed).catch(() => {}); };
    read();
    clearTimeout(later.current);
    later.current = window.setTimeout(read, 90_000); // the AI check has looked by then
  });
  useEffect(() => () => clearTimeout(later.current), []);
  const left = (id: string) => handed.has(id) && !saves.stuck.has(id);
  const finds = useMemo<Find[]>(() => {
    const out: Find[] = sent.map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, kind: r.status === 'sent' ? 'sent' : 'problem' }));
    for (const p of prints) if (p.state !== 'no' && !sent.some((r) => r.clientId === p.id)) out.push({ id: p.id, lat: p.lat, lng: p.lng, kind: reportOf.get(p.id)?.status === 'sent' ? 'sent' : p.cleared ? 'checkin' : p.kind }); // a report sent after the event still has its place
    for (const p of patrols) if (p.state !== 'no') for (const c of p.corners) out.push({ id: `${p.id} ${c.id}`, lat: c.lat, lng: c.lng, kind: 'checkin' });
    for (const c of checks) if (!prints.some((p) => p.kind === 'checkin' && p.corner === c.corner && p.day === c.day)) out.push({ id: c.at, lat: c.lat, lng: c.lng, kind: 'checkin' });
    return out;
  }, [prints, patrols, reports, checks]); // eslint-disable-line react-hooks/exhaustive-deps
  const { home, days } = useMemo(() => {
    const at: LatLng[] = [], days = new Set<string>();
    // Looking counts for the stamp and the postmark, whatever was found. Points for a problem wait until the city has it.
    for (const p of prints) if (p.state !== 'no') { at.push(p); days.add(p.day); }
    for (const r of sent) if (r.status === 'sent') { at.push(r); days.add(etDay(Date.parse(r.createdAt!))); }
    for (const c of checks) { at.push({ lat: c.lat, lng: c.lng }); days.add(c.day); }
    for (const p of patrols) if (p.state !== 'no') { at.push(...p.corners); days.add(p.day); }
    for (const p of [...cleared, ...dry]) days.add(p.day);
    return { home: hoodsGeo && spots.length > 0 ? homeOf(at, (lat, lng) => hoodOfSync(hoodsGeo, lat, lng), (h) => spots.filter((s) => s.hood === h).length) : null, days };
  }, [prints, patrols, cleared, dry, reports, checks, hoodsGeo, spots]); // eslint-disable-line react-hooks/exhaustive-deps
  const asCheck = (p: Print): StormCheck => ({ corner: p.corner!, lat: p.lat, lng: p.lng, day: p.day, at: p.id });
  /** Every patrol of theirs, the server's first, then what only this phone has. */
  const walks: Omit<StormPatrol, 'at'>[] = [...cleared, ...patrols.filter((p) => p.state !== 'no' && !cleared.some((c) => c.id === p.id))];
  const scored = { patrols: walks, drains: [...dry, ...prints.filter((p) => p.cleared && !dry.some((d) => d.id === p.id)).map((p) => ({ id: p.id, x: p.cleared! }))], checks: [...checks, ...prints.filter((p) => p.kind === 'checkin' && p.state !== 'no').map(asCheck)], reports: inTime, found: prints.filter((p) => p.state === 'todo' && !reportOf.has(p.id) && left(p.id)) };
  const score = stormScore(scored), tally = score.points;
  /** Kinds of problems found, and which of them the city has. */
  const spotted = useMemo(() => {
    const found = new Map<string, number>(), city = new Set<string>(), add = (k: string) => found.set(k, (found.get(k) ?? 0) + 1);
    for (const p of prints) if (p.kind === 'problem' && p.state !== 'no') { add(p.what ?? 'unsure'); if (p.cleared || reportOf.get(p.id)?.status === 'sent') city.add(p.what ?? 'unsure'); }
    for (const x of reports) if (!prints.some((p) => p.id === x.clientId)) add(x.category);
    if (dry.length) { city.add('storm_drain'); if (!found.has('storm_drain')) add('storm_drain'); }
    for (const x of reports) if (x.status === 'sent') city.add(x.category);
    return { found, city };
  }, [prints, dry, reports, reportOf]);
  const adds = (p: Print) => stormScore({ ...scored, found: [...scored.found, p] }).points - tally;
  const todo = prints.filter((p) => p.state === 'todo' && !reportOf.has(p.id) && !left(p.id));
  const coming = reports.filter((r) => r.status !== 'sent').length + prints.filter((p) => p.state === 'todo' && p.day === today && left(p.id) && !saves.waiting.has(p.id) && !reportOf.has(p.id)).length;
  /** Sent, and still on this phone: waiting for the account or for the minute between two reports. */
  const onPhone = prints.filter((p) => p.state === 'todo' && saves.waiting.has(p.id)).length;
  /** A report normally leaves in a second or two, under the cheer. Only one that doesn't is worth a line. */
  const [slow, setSlow] = useState(false);
  useEffect(() => { if (!onPhone) { setSlow(false); return; } const id = setTimeout(() => setSlow(true), 8000); return () => clearTimeout(id); }, [onPhone > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const unsaved = phase === 'on' && !uid && !noGuest && waiting.length + unsent.length + onPhone > 0;
  useEffect(() => { if (unsaved) void beGuest(); }, [unsaved, beGuest, retry]);
  const placeName = (p: { place: string; near?: boolean }) => (p.near ? t('storm.near', { place: p.place }) : p.place);

  /** Places: a corner on a patrol and a pothole there are one place. */
  const places = useMemo(() => finds.reduce<LatLng[]>((o, f) => (o.some((x) => metres(x, f) < 45) ? o : [...o, f]), []).length, [finds]);
  /** Have they done anything yet? */
  const played = finds.length + cleared.length + dry.length > 0;
  /** Today's shift. */
  const shift = { patrols: walks.filter((p) => p.day === today).length, found: prints.filter((p) => p.kind === 'problem' && p.day === today && p.state !== 'no').length };
  const todays = shift.patrols + shift.found;
  /** What the last tap or photo did, over the map for a moment. */
  const [cheer, setCheer] = useState<Cheer | null>(null);
  useEffect(() => { if (!cheer) return; const id = setTimeout(() => setCheer(null), cheer.find?.x ? 5600 : cheer.won ? 4200 : cheer.junk ? 3600 : 2600); return () => clearTimeout(id); }, [cheer]);
  const newsTitle = (n: number, city: boolean) => (city && !adding ? t('storm.news.late') : n === 1 ? t(city ? 'storm.news.city' : 'storm.news.way') : t(city ? 'storm.news.cityMany' : 'storm.news.wayMany', { n: num(n) }));
  // News of a report since last time: it left this phone, or the city has it. Said once each, with the map going there.
  const [news, setNews] = useState<{ ps: Print[]; city: boolean } | null>(null);
  useEffect(() => {
    if (news || cheer || !saves.known || (view !== 'home' && view !== 'walk')) return;
    const mine = prints.filter((x) => x.kind === 'problem' && x.state !== 'no'), has = mine.filter((x) => x.told !== 'city' && reportOf.get(x.id)?.status === 'sent');
    const lost = mine.filter((x) => x.told !== 'off' && off.some((r) => r.clientId === x.id));
    if (lost.length) {
      if (view === 'walk') setCheer({ big: `−${num(lost.length * PROBLEM_POINTS)}`, small: t('storm.off.title') });
      setSaved((s) => ({ ...s, prints: s.prints.map((x) => (lost.some((p) => p.id === x.id) ? { ...x, told: 'off' } : x)) }));
      return;
    }
    const ps = has.length ? has : mine.filter((x) => !x.told && (reportOf.has(x.id) ? reports.includes(reportOf.get(x.id)!) : left(x.id) && !saves.waiting.has(x.id)));
    if (!ps.length) return;
    const city = has.length > 0;
    // Out walking it is a word over the map, gone in a moment; at home it stays, to be read.
    // One that went the moment they tapped Send already had its cheer.
    const old = city ? ps : ps.filter((x) => env.now() - (x.t ?? 0) > 30_000);
    if (view === 'home') setNews({ ps, city }); else if (old.length) setCheer({ big: newsTitle(old.length, city), small: '', won: true, words: true });
    setSaved((s) => ({ ...s, prints: s.prints.map((x) => (ps.some((p) => p.id === x.id) ? { ...x, told: has.length ? 'city' : 'way' } : x)) }));
  }, [prints, reportOf, off, saves, view, news, cheer]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { for (const id of reportOf.keys()) void photos.drop(id); }, [reportOf]);

  // ── Picking a walk ──
  const graph = useRef<Promise<Graph> | null>(null);
  const [start, setStart] = useState<LatLng | null>(null); // where they stood when they asked
  const [minutes, setMinutes] = useState<Minutes>(40);
  const [seed, setSeed] = useState(0);
  const [offers, setOffers] = useState<Offers | null>(null);
  const [style, setStyle] = useState<Style | null>(null);
  const [planning, setPlanning] = useState(false);
  // A link (/storm?via=lat,lng;lat,lng) or the account (ownVia) can bring its own walk. It is the one route offered, from wherever they stand, until
  // they ask for others or have taken it.
  const linked = useMemo(() => new URLSearchParams(here.search).get('via') ?? ownVia(uid), [here.search, uid]);
  const [unlinked, setUnlinked] = useState(false);
  const via = useMemo(() => (unlinked || (!!route && walk?.via === linked) ? null : parseVia(linked)), [unlinked, route, walk, linked]);
  const visited = useMemo(() => new Set([...prints.filter((p) => p.state !== 'no' && p.corner).map((p) => p.corner!), ...patrols.flatMap((p) => p.corners.map((c) => c.id))]), [prints, patrols]);
  useEffect(() => {
    if (view !== 'pick' || !start || !spots.length) return;
    let live = true;
    setPlanning(true); setMsg(null);
    graph.current ??= json<Parameters<typeof loadGraph>[0]>('walk').then(loadGraph);
    graph.current.then(async (g) => {
      await new Promise((r) => setTimeout(r, 30)); // paint first: planning can take a moment on an older phone
      if (!live) return;
      const own = via && planVia(g, spots, start, via);
      if (via && (!own || own.minutes > 150)) { setUnlinked(true); return; } // too far from here to be meant
      const o: Offers = own ? { scenic: null, winding: null, new: own } : planOffers(g, spots, start, { minutes, visited, seed });
      const first = STYLES.find((s) => o[s]) ?? null;
      setPlanning(false); setOffers(first ? o : null); setStyle(first);
      if (first) track('storm_offer', { category: String(minutes) }); else setMsg(t('storm.pick.none'));
    }).catch(() => { graph.current = null; if (live) { setPlanning(false); setMsg(t('storm.pick.failed')); } });
    return () => { live = false; };
  }, [view, start, minutes, seed, spots, via]); // eslint-disable-line react-hooks/exhaustive-deps
  const preview = (s: Style) => { if (s !== style) setStyle(s); };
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
  const take = (r: Route) => { track('storm_walk', { category: r.style ?? 'new', meta: String(Math.round(r.minutes)) }); setSaved((s) => ({ ...s, walk: { route: r, start: start!, day: today, t: env.now(), ...(via && linked ? { via: linked } : {}) }, at: Date.now() })); setClip('patrol'); setView('walk'); };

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
    }, (denied, gone) => { if (denied || gone) { fix.current = null; setMe(null); } if (!fix.current) setLost(denied ? 'denied' : 'none'); });
  }, [playing, asked]);
  // A route is planned from where they stand, once the phone knows.
  useEffect(() => { if (view === 'pick' && !start && me && !outside && Date.now() - me.t < 60_000) setStart({ lat: me.lat, lng: me.lng }); }, [view, start, me, outside]);
  const viewNow = useRef(view);
  viewNow.current = view;

  useAwake(playing);

  // ── One photo, taken here ──
  const [shot, setShot] = useState<Shot | null>(null);
  const [reading, setReading] = useState(false);
  const url = useMemo(() => (shot ? URL.createObjectURL(shot.photo) : null), [shot]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const nameAt = useCallback((at: LatLng): Place => {
    let best: Spot | null = null, d = Infinity;
    for (const s of spots) { const m = metres(s, at); if (m < d) { d = m; best = s; } }
    if (!best) return { at, corner: null, name: '', near: false };
    return d <= AT ? { at, corner: best.id, name: best.n, near: false } : { at, corner: null, name: best.n, near: true };
  }, [spots]);
  const place = useMemo(() => (shot && spots.length ? nameAt(shot.gps) : null), [shot, spots, nameAt]);
  /** The same photo again: said before they tap, not after. */
  const again = !!shot && repeats(prints, { dhash: shot.dhash, day: today, corner: null, lat: 0, lng: 0 }) === 'same_photo';

  const spotPhoto = async (f: File | undefined) => {
    if (!f) return;
    track('storm_roll', { category: 'spot' });
    setReading(true); setShot(null); setView('shot');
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
  /** The rank these points would reach, if it is a new one. */
  const rankUp = (more: number) => { const { level } = stormLevel(tally + more); return level && tally > 0 && level.id !== stormLevel(tally).level?.id ? level : null; };
  const buzz = (p: number | number[]) => { if (navigator.vibrate) try { navigator.vibrate(p); } catch { /* not allowed */ } };
  /** What it is: then the card, with everything the city gets and one Send. */
  const name = (what: string) => {
    if (!shot || !place) return;
    // The photo's own spot, which is what the city needs, and the corner's name.
    const p: Print = { id: shot.id, thumb: shot.thumb, day: today, t: env.now(), ...place.at, corner: place.corner, place: place.name, near: place.near, hood: hoodsGeo && hoodOfSync(hoodsGeo, place.at.lat, place.at.lng), kind: 'problem', what, dhash: shot.dhash, state: 'todo' };
    const why = again ? 'same_photo' : prints.some((x) => x.kind === 'problem' && x.what === what && !off.some((r) => r.clientId === x.id) && repeats([x], p)) ? 'same_place' : null;
    if (why) { setMsg(t(`storm.why.${why}`)); return; }
    setMsg(null); setSending({ p, fresh: true, drain: what === 'storm_drain' ? 'ask' : undefined });
    focusSend();
  };
  const focusSend = () => requestAnimationFrame(() => document.getElementById('storm-send-h')?.focus());
  /** From here on the find is kept, sent or not. */
  const keep = (p: Print) => { track('storm_find', { category: p.what ?? 'unsure', meta: 'spot' }); setSaved((s) => ({ ...s, prints: [...s.prints, p] })); };
  /** Everything picked up so far: on old check-ins, then on patrols. */
  const luck = [...checks, ...prints.filter((p) => p.kind === 'checkin' && p.state !== 'no'), ...walks.flatMap(chances)], junk = junkOf(luck);

  // ── The patrol they are on ──
  const end = useMemo<LatLng | null>(() => { const p = route?.path[route.path.length - 1]; return p ? { lat: p[0], lng: p[1] } : null; }, [route]);
  const worth = route ? patrolMinutes(route.minutes) : 0;
  const atEnd = !!me && !!end && metres(me, end) <= END;
  /** Minutes before it can be marked clear: a route takes at least half its time, or nobody walked it. */
  const [, setTick] = useState(0);
  useEffect(() => { if (!route || view !== 'walk') return; const id = setInterval(() => setTick((n) => n + 1), 15_000); return () => clearInterval(id); }, [route, view]);
  const early = route ? Math.max(0, Math.ceil((taken + route.minutes * 30_000 - env.now()) / 60_000)) : 0;
  const ready = phase === 'on' && atEnd && !early && !lost && !outside;
  useEffect(() => { if (ready && viewNow.current === 'walk') buzz(60); }, [ready]);
  const markClear = () => {
    if (!route || !ready) return;
    const p: Patrol = { id: crypto.randomUUID(), minutes: worth, day: today, t: env.now(), corners: route.stops.map(({ id, lat, lng }) => ({ id, lat, lng })), path: route.path, meters: route.meters, state: 'new' };
    track('storm_find', { category: 'patrol', meta: String(worth) });
    const up = rankUp(worth), got = junkOf([...luck, ...chances(p)])[junk.length];
    setSaved((x) => ({ ...x, walk: null, at: Date.now(), patrols: [...(x.patrols ?? []), p] }));
    setMsg(null);
    stage.current?.map?.flyFit(route.path);
    for (const c of p.corners) stage.current?.map?.burst(`${p.id} ${c.id}`);
    buzz([30, 50, 30, 50, 90]);
    setCheer({ big: `+${num(worth)}`, small: up ? `${t('storm.cheer.rank')}: ${t(up.id)}` : t('storm.patrol.cleared'), won: true, junk: got });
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
  const sendIt = async (p: Print, address: string, words: string, fresh = false) => {
    const more = adds(p), up = rankUp(more);
    const photo = await photos.get(p.id).catch(() => null) ?? (fresh && shot?.id === p.id ? shot.photo : null);
    if (fresh) keep(p);
    if (!photo) { void report(p); return; }
    try { await env.send(p, photo, address, words); } catch { void report(p); return; } // no room on this phone: the form can still send it
    track('report_submitted', { category: p.what ?? 'unsure', has_photo: true, queued: true });
    setHanded((h) => new Set(h).add(p.id));
    await saves.reload();
    if (env.preview) env.reports().then(setListed).catch(() => {});
    setSending(null);
    if (fresh) {
      // A find is the best thing that happens on a walk.
      setShot(null); setView('walk');
      setCheer({ big: t(`storm.find.${p.what}`), small: up ? `${t('storm.cheer.rank')}: ${t(up.id)}` : placeName(p), won: true, find: { thumb: p.thumb, plus: more } });
      stage.current?.map?.burst(p.id);
      buzz([30, 50, 30, 50, 90]);
    }
    // Only when this phone can't be a guest, and once a visit: after that the line about saved reports is enough.
    const ask = !(await beGuest()) && !askedIn.current;
    if (ask) askedIn.current = true;
    if (ask) { setSending({ p, sent: true }); focusAsk(); }
  };
  /** The second photo of a drain they cleared. Null when it counts; nothing goes to the city then. */
  const dried = async (p: Print, f: File): Promise<string | null> => {
    // The walk already knows where they stand. Asking again can take seconds on a phone that isn't moving.
    const last = fix.current, known = last && Date.now() - last.t < 180_000 ? last : null;
    const [s, at] = await Promise.all([develop(f), known ?? env.locate().catch(() => null)]);
    if (!s) return 'storm.shot.bad';
    if (!at) return 'storm.shot.lost';
    if (metres(at, p) > 80) return 'storm.clear.far';
    if (samePhoto(s.dhash, p.dhash)) return 'storm.why.same_photo';
    const before = await photos.get(p.id).catch(() => null);
    if (!before || !(await beGuest())) return 'storm.clear.failed';
    let all: StormDrain[];
    try { all = await env.dry(p, before, s.photo); } catch (e) { return e instanceof ApiError && e.status === 422 ? 'storm.clear.not' : 'storm.clear.failed'; }
    const x = all.find((d) => d.id === p.id)?.x ?? 2, more = PROBLEM_POINTS * x, up = rankUp(more);
    track('storm_find', { category: 'drain_cleared', meta: String(x) });
    setDry(all); setPrint(p.id, { state: 'done', cleared: x, clearing: undefined }); void photos.drop(p.id);
    setView('walk');
    setCheer({ big: t('storm.clear.bonus'), small: up ? `${t('storm.cheer.rank')}: ${t(up.id)}` : placeName(p), won: true, find: { thumb: s.thumb, plus: more, x } });
    stage.current?.map?.burst(p.id);
    buzz([30, 50, 30, 50, 30, 50, 120]);
    return null;
  };
  const askedIn = useRef(false);
  useEffect(() => { if (uid) setSending((s) => (s?.sent ? null : s)); }, [uid]);

  const far = (s: LatLng) => { if (!me) return ''; const ft = metres(s, me) * 3.281; return ft < 1000 ? t('storm.roam.ft', { n: num(Math.max(50, Math.round(ft / 50) * 50)) }) : t('storm.offer.mi', { n: miles(ft / 3.281) }); };

  // ── The others: how many of the crew went out, and what the city was already told along the way ──
  const [crew, setCrew] = useState<CrewCount | null>(null);
  /** This account's part of those numbers: patrols and check-ins, and whether today's boots are already by the door. */
  const mine = new Set([...checks, ...prints.filter((p) => p.kind === 'checkin' && p.state === 'ok')].map((c) => `${c.day} ${c.corner}`).concat([...cleared, ...patrols.filter((p) => p.state === 'ok')].map((p) => `${p.day} ${p.id}`))), myChecks = mine.size;
  const counted = [...mine].some((k) => k.startsWith(today))
    || dry.some((d) => d.day === today) || reports.some((r) => etDay(Date.parse(r.createdAt!)) === today && (STORM_KINDS as readonly string[]).includes(r.category));
  const out = todays > 0 || counted, others = crew ? Math.max(0, crew.today - (counted ? 1 : 0)) : 0;
  const checksNow = useRef(myChecks), othersChecks = useRef<number | null>(null);
  checksNow.current = myChecks;
  const atHome = view === 'home';
  useEffect(() => {
    if (phase === 'before' || (phase === 'after' && !atHome)) return;
    let live = true;
    let soon = 0;
    const ask = () => {
      if (document.hidden) return;
      const wait = () => { clearTimeout(soon); soon = window.setTimeout(ask, 2000); }; // while ours is on its way, whose is the new one?
      if (busy.current) { wait(); return; }
      env.crew().then((c) => {
        if (!live) return;
        if (busy.current) { wait(); return; }
        setCrew(c);
        // Someone else, right now. The highest count seen stands, so an answer from before our own last one says nothing.
        const theirs = c.clears - checksNow.current, had = othersChecks.current;
        if (had != null && theirs > had && viewNow.current === 'walk') setCheer((now) => now ?? { big: t('storm.crew.live'), small: t(theirs - had === 1 ? 'storm.crew.liveOne' : 'storm.crew.liveMany', { n: num(theirs - had) }), live: true });
        othersChecks.current = Math.max(had ?? theirs, theirs);
      }).catch(() => {}); // no numbers, no card
    };
    ask();
    const id = phase === 'on' ? setInterval(ask, 90_000) : 0;
    return () => { live = false; clearInterval(id); clearTimeout(soon); };
  }, [phase, atHome]); // eslint-disable-line react-hooks/exhaustive-deps
  // Problem spots: on the map from the start of a walk, with or without a location, and open to a tap from any distance.
  const [earlier, setEarlier] = useState<Trouble[]>([]);
  const askedBefore = useRef(false);
  useEffect(() => {
    if (view !== 'walk' || phase !== 'on' || askedBefore.current) return;
    askedBefore.current = true;
    env.before().then(setEarlier).catch(() => { askedBefore.current = false; });
  }, [view, phase]);
  const nearest = useMemo(() => (me && !outside ? earlier.reduce<Trouble | null>((a, b) => (a && metres(a, me) <= metres(b, me) ? a : b), null) : null), [earlier, me, outside]);
  /** The one they stand at opens by itself, until they close it, and never over a route that can be marked clear. */
  const beenHere = nearest && me && metres(nearest, me) < NEAR ? nearest : null;
  const trouble = earlier.find((b) => b.id === picked) ?? (beenHere && !ready && beenHere.id !== shut ? beenHere : null);
  const pick = (id: string | null) => {
    setPicked(id);
    const b = earlier.find((x) => x.id === id);
    if (!b) return;
    stage.current?.map?.look(b);
    if (document.activeElement?.closest('.storm-panel')) requestAnimationFrame(() => document.getElementById('storm-trouble-h')?.focus()); // from the button, which is gone now
  };

  // ── Patches: what they collect as they go (patchList.ts) ──
  const patch = usePatchText();
  const got: Tally = { out: played, minutes: score.minutes, had: new Set(saved.patches), days: days.size, daysLeft: phase === 'on' ? DAYS.length - DAYS.indexOf(today) - (days.has(today) ? 1 : 0) : 0, stamp: !!home && home.n >= home.of, found: new Set(spotted.found.keys()), city: spotted.city, reports: score.problems, crew: crew ? crew.clears + crew.sent : 0 };
  const have = PATCHES.filter((p) => earned(p, got)).map((p) => p.id).join(' ');
  /** What they have collected, folded away under the score until they want it. */
  const [bag, setBag] = useState(false);
  const kept = PATCHES.filter((p) => earned(p, got));
  const upNext = nextPatch(got);
  /** The one landing on the screen now. Each is shown once, after whatever the photo itself did. */
  const [award, setAward] = useState<Patch | null>(null);
  useEffect(() => {
    if (award || cheer || film || clip || how || sending || (view !== 'home' && view !== 'walk')) return;
    const fresh = PATCHES.filter((p) => have.split(' ').includes(p.id) && !saved.patches?.includes(p.id));
    if (!fresh.length) return;
    const id = setTimeout(() => {
      setAward(fresh[0]);
      setSaved((s) => ({ ...s, patches: [...(s.patches ?? []), ...fresh.slice(0, fresh.length > 3 ? undefined : 1).map((p) => p.id)] })); // a new phone, signed in: one of many, not a parade
      if (navigator.vibrate) try { navigator.vibrate([40, 60, 40, 60, 120]); } catch { /* not allowed */ }
    }, 350);
    return () => clearTimeout(id);
  }, [have, saved.patches, award, cheer, film, clip, how, sending, view]);
  useEffect(() => { if (!award) return; const id = setTimeout(() => setAward(null), 3400); return () => clearTimeout(id); }, [award]);
  const crewCard = phase !== 'before' && crew && (phase === 'on' || crew.people > 0) && (
    <section className={`storm-crewcard${phase === 'on' ? ' is-row' : ''}`} aria-labelledby="storm-crew-h">
      <h2 id="storm-crew-h" className={phase === 'on' ? 'storm-vh' : 'storm-h3'}>{t(phase === 'on' ? 'storm.crew.title' : 'storm.crew.end')}</h2>
      {phase === 'on' ? <><Boots others={others} me={out} /><p>{t(`storm.crew.${out ? 'you' : 'in'}.${others === 0 ? 'none' : others === 1 ? 'one' : 'many'}`, { n: num(others) })}{!others && crew.yesterday > 0 && ` ${t(crew.yesterday === 1 ? 'storm.crew.yesterdayOne' : 'storm.crew.yesterday', { n: num(crew.yesterday) })}`}</p></>
        : crew.clears + crew.sent > 0 && <p className="storm-crewsum">{([['people', crew.people], ['clears', crew.clears], ['sent', crew.sent]] as const).map(([k, n]) => <span key={k}><b>{num(n)}</b> {t(`storm.crew.${k}${n === 1 ? 'One' : ''}`)}</span>)}</p>}
    </section>
  );

  // ── The ground covered today: drawn here, sent nowhere ──
  const trail = useMemo(() => [...prints.flatMap((p) => (p.kind === 'checkin' && p.day === today && p.state !== 'no' && p.way?.length ? [p.way] : [])), ...patrols.filter((p) => p.day === today && p.state !== 'no').map((p) => p.path)], [prints, patrols, today]);
  const covered = patrols.reduce((m, p) => (p.day === today && p.state !== 'no' ? m + p.meters : m), 0);

  // ── The map's scene ──
  const [mapReady, setReady] = useState(false);
  /** What floats over the map right now, for the camera and the names printed on it. */
  const room = (v: View) => ({ ...insets(v), ...(v === 'home' ? { top: (poster.current?.offsetHeight ?? 40) + 14 } : {}) });
  /** Home after a walk: their part of town, never so close that the picture gives away a block. The whole city before one. */
  const homeMap = (ms: number) => {
    const m = stage.current?.map;
    m?.setInsets(room('home'));
    if (finds.length) m?.flyFit(finds.flatMap((f) => [[f.lat + 0.009, f.lng + 0.012], [f.lat - 0.009, f.lng - 0.012]] as const), ms, 0); else m?.flyCity(ms);
  };
  const offer = view === 'pick' && style ? offers?.[style] ?? null : null;
  // The whole route in the picture, once the cards below have taken their room.
  useEffect(() => { if (!offer) return; const id = setTimeout(() => stage.current?.map?.flyFit(offer.path, 600), 200); return () => clearTimeout(id); }, [offer]);
  const drawn = view === 'pick' ? offer : view === 'walk' ? route : null;
  const scene = useMemo(() => ({
    finds, hood: home?.hood ?? null, over: phase === 'after',
    route: drawn?.path ?? null, trail: view === 'walk' ? trail : [], end: view === 'walk' ? end : offer ? { lat: offer.path[offer.path.length - 1][0], lng: offer.path[offer.path.length - 1][1] } : null, start: view === 'shot' ? place?.at ?? null : view === 'home' ? null : me, before: view === 'walk' ? earlier : [], picked: view === 'walk' ? trouble?.id ?? null : null,
  }), [finds, home, phase, drawn, offer, end, trail, view, place, me, earlier, trouble?.id]);
  useEffect(() => {
    if (!mapReady || !news || view !== 'home') return;
    const m = stage.current?.map, p = news.ps[0], id = reportOf.get(p.id)?.id ?? p.id;
    const go = setTimeout(() => { m?.flyTo(p.lat, p.lng, 0.09, 900); setTimeout(() => m?.burst(id), 700); }, 250);
    return () => clearTimeout(go);
  }, [news, mapReady, view]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const m = stage.current?.map;
    if (!m) return;
    m.setInsets(room(view)); if (view !== 'home' && view !== 'walk') setNews(null);
    if (view === 'home') { homeMap(900); const id = setTimeout(() => { if (viewNow.current === 'home' && !m.moved) homeMap(400); }, 950); return () => clearTimeout(id); } else if (view === 'walk') { framed.current = null; m.moved = false; }
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Out walking the map stays with them: close enough to read the street signs. */
  const framed = useRef<LatLng | null>(null);
  const frame = (ms: number) => {
    const m = stage.current?.map;
    if (!m || !me) return;
    framed.current = { lat: me.lat, lng: me.lng };
    m.flyTo(me.lat, me.lng, 0.5, ms);
  };
  useEffect(() => {
    const m = stage.current?.map, was = framed.current;
    if (!mapReady || !m || view !== 'walk' || !me || outside || (was && (m.moved || metres(was, me) < 8))) return;
    frame(was ? 600 : 900);
  }, [me, view, mapReady, outside]); // eslint-disable-line react-hooks/exhaustive-deps
  // The street names come with the walking graph, once there is a walk to need them.
  const named = useRef(false);
  useEffect(() => {
    if (!mapReady || !playing || named.current) return;
    named.current = true;
    graph.current ??= json<Parameters<typeof loadGraph>[0]>('walk').then(loadGraph);
    graph.current.then((g) => stage.current?.map?.setStreets(streets(g))).catch(() => { graph.current = null; named.current = false; });
  }, [mapReady, playing]);
  const dayName = new Date(env.now()).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { weekday: 'long', timeZone: 'America/New_York' }).replace(/^./, (c) => c.toUpperCase());
  const miles = (m: number) => (m / 1609.34).toLocaleString(lang === 'es' ? 'es-US' : 'en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  /** What a route is called: its landmark, its neighborhoods or its main street. */
  const routeName = (r: Route) => (r.style === 'scenic' && r.landmark ? r.landmark : r.minutes >= 50 && r.hoods.length > 1 ? t('storm.offer.two', { a: r.hoods[0], b: r.hoods[1] }) : r.main ? t('storm.offer.around', { street: r.main }) : t(`storm.style.${r.style ?? 'new'}`));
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
  /** They haven't done anything yet: the crew's poster covers the map until they start. */
  const fresh = view === 'home' && !played && phase !== 'after';
  const camera = (
      <label className="storm-shutter"><i aria-hidden="true"><CameraIcon /></i>{t('storm.spot.go')}<input type="file" accept="image/*" capture="environment" className="storm-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void spotPhoto(f); }} /></label>
  );
  const shown = tally, rank = stormLevel(shown);
  /** A guest's offer to keep what they have, on the scoreboard; then the word that it worked. */
  const claim = joined ? <div className="storm-join"><p><b>{t('storm.joined')}</b>{joined.all && tally > 0 && ` ${t('storm.joined.points', { n: num(tally) })}`}</p></div>
    : session?.guest && !joining && played && phase !== 'before' && <div className="storm-join"><p>{t('storm.gate.title')}</p><button type="button" className="btn btn-primary" onClick={() => { setJoining(true); focusAsk(); }}>{t('storm.app.join')}</button></div>;
  /** The scoreboard: the shift, points and how far the next rank is. */
  const board = (todays > 0 || shown > 0 || coming > 0) && (
    <div className="storm-score" role="status">
      {phase === 'on' && todays > 0 && <><h2 className="storm-big">{t('storm.goal.won')}</h2><p className="storm-next">{[shift.patrols && t('storm.goal.patrols', { n: num(shift.patrols) }), shift.found && t('storm.goal.problems', { n: num(shift.found) })].filter(Boolean).join(' ')}{covered > 80 && ` ${t('storm.goal.miles', { n: miles(covered) })}`}</p></>}
      <p><b className="storm-score-n">{num(shown)}</b> {t(!uid && !env.preview && waiting.length + unsent.length + onPhone > 0 ? 'storm.pointsWaiting' : 'storm.points')}{rank.level && <span className="storm-level">{t(rank.level.id)}</span>}</p>
      {rank.next && adding && shown > 0 && <><span className="storm-meter" aria-hidden="true"><i style={{ width: `${Math.max(4, (100 * (shown - (rank.level?.from ?? 0))) / (rank.next.from - (rank.level?.from ?? 0)))}%` }} /></span><p className="storm-next">{t('storm.level.next', { n: num(rank.next.from - shown), level: t(rank.next.id) })}</p></>}
      {coming > 0 && <p className="storm-next">{t('storm.coming', { n: num(coming) })}</p>}
      {!sending?.sent && claim}
    </div>
  );
  const links = <div className="storm-links"><button type="button" className="storm-x" onClick={() => setHow('look')}>{t('storm.howto')}</button><button type="button" className="storm-x" onClick={() => setFilm(true)}>{t('storm.film.again')}</button></div>;
  /** Problems the city has, sent in time to score or not. */
  const cityHas = Math.max(score.problems, prints.filter((p) => p.kind === 'problem' && reportOf.get(p.id)?.status === 'sent').length);
  const thanks = `${t(places === 1 ? 'storm.end.one' : 'storm.end', { n: num(places) })} ${cityHas ? `${t(cityHas === 1 ? 'storm.end.sentOne' : 'storm.end.sent', { n: num(cityHas) })} ` : ''}${t('storm.end.thanks')}`;
  const newsBox = news && (
    <div className={`storm-news${todo.length ? ' is-short' : ''}`} role="status">
      <h2 className="storm-big" tabIndex={-1}>{newsTitle(news.ps.length, news.city)}</h2>
      {news.city && !(todo.length) && reportOf.get(news.ps[0].id) && !env.preview && <Link to={news.ps.length === 1 ? `/r/${reportOf.get(news.ps[0].id)!.id}` : '/my'}>{t('storm.news.follow')}</Link>}
      {!(news.city && todo.length) && news.ps.length === 1 && <p>{t(`storm.what.${news.ps[0].what ?? 'unsure'}`)}, {placeName(news.ps[0])}.</p>}
    </div>
  );
  const savedLine = onPhone > 0 && (slow || saves.refused || noGuest || !navigator.onLine) && <p className="storm-note" role="status">{t(!uid && noGuest ? 'storm.saved.signIn' : saves.refused ? 'storm.saved.refused' : onPhone === 1 ? 'storm.saved.one' : 'storm.saved', { n: num(onPhone) })}{!!uid && saves.refused && <> <button type="button" className="storm-x" onClick={saves.again}>{t('storm.saved.again')}</button></>}{!uid && noGuest && view === 'walk' && <> <button type="button" className="storm-x" onClick={() => { const p = prints.find((x) => saves.waiting.has(x.id)); if (p) { setSending({ p, sent: true }); focusAsk(); } }}>{t('code.go')}</button></>}</p>;
  const undo = gone && <p className="storm-small storm-undo" role="status">{t('storm.todo.removed')} <button type="button" className="storm-x" onClick={() => { setPrint(gone.id, { state: 'todo', why: undefined, rev: (gone.rev ?? 0) + 1 }); setGone(null); }}>{t('storm.todo.undo')}</button></p>;
  const todoList = todo.length > 0 && (
    <section className="storm-todo" aria-labelledby="storm-todo-h">
      <h2 id="storm-todo-h" className="storm-h3">{t(todo.length === 1 ? 'storm.todo.titleOne' : 'storm.todo.title', { n: num(todo.length) })}</h2>
      {!news && <p className="storm-how">{t(!adding ? 'storm.todo.late' : todo.length === 1 ? 'storm.todo.bodyOne' : 'storm.todo.body')}</p>}
      <ul>
        {todo.map((p, i) => (
          <li key={p.id}>
            <img src={p.thumb} alt="" width="64" height="64" />
            <span><b>{t(`storm.what.${p.what ?? 'unsure'}`)}</b>{placeName(p)}</span>
            <button type="button" className={`btn ${i ? 'btn-secondary' : 'btn-primary'}`} aria-label={`${t('storm.todo.go')}: ${t(`storm.what.${p.what ?? 'unsure'}`)}, ${placeName(p)}`} onClick={() => { if (saves.stuck.has(p.id)) { void report(p); return; } setSending({ p, drain: p.what !== 'storm_drain' || phase !== 'on' ? undefined : p.clearing ? 'wait' : 'ask' }); requestAnimationFrame(() => document.getElementById('storm-send-h')?.focus()); }}>{t('storm.todo.go')}</button>
            <button type="button" className="storm-x" aria-label={`${t('storm.todo.remove')}: ${t(`storm.what.${p.what ?? 'unsure'}`)}, ${placeName(p)}`} onClick={() => { setPrint(p.id, { state: 'no', why: 'removed' }); if (gone) void photos.drop(gone.id); setGone(p); }}>{t('storm.todo.remove')}</button>
          </li>
        ))}
      </ul>
    </section>
  );
  const sendCard = sending && (sending.sent
    ? <div className="storm-sent"><SignInGate storm="send" returnTo="/storm" onSignedIn={() => setRetry((n) => n + 1)} /><button type="button" className="storm-x" onClick={() => setSending(null)}>{t(view === 'walk' ? 'storm.walk.again' : 'storm.send.later')}</button></div>
    : sending.drain ? <DrainCard key={sending.p.id} p={sending.p} step={sending.drain} place={placeName(sending.p)} onAfter={(f) => dried(sending.p, f)} onNo={() => { setSending({ ...sending, drain: undefined }); focusSend(); }} onBack={() => setSending(null)}
        onYes={() => { const { p, fresh } = sending; if (fresh) { keep({ ...p, clearing: true }); setShot(null); setView('walk'); } else setPrint(p.id, { clearing: true }); setSending({ p, drain: 'wait' }); focusSend(); }} />
    : <SendCard p={sending.p} fresh={!!sending.fresh} plus={adds(sending.p)} onSend={(a, w) => sendIt(sending.p, a, w, sending.fresh)} onForm={() => { if (sending.fresh) keep(sending.p); void report(sending.p); }} onLater={() => setSending(null)} />);
  /** What lost its points, and why. */
  const offList = off.length > 0 && (
    <section className="storm-todo" aria-labelledby="storm-off-h">
      <h2 id="storm-off-h" className="storm-h3">{t('storm.off.title')}: {num(off.length * PROBLEM_POINTS)}</h2>
      <ul>{off.map((r) => <li key={r.id} className="is-off"><span><b>{shortLabel(r.category, t)}</b>{r.address && `${r.address.replace(/,\s*Providence.*$/i, '')}. `}{t(r.status === 'rejected' ? 'storm.off.no' : r.junk === 'photo' ? 'storm.off.photo' : 'storm.off.spam')}</span>{' '}{!env.preview && <Link to={`/r/${r.id}`}>{t('storm.off.why')}</Link>}</li>)}</ul>
    </section>
  );
  const gate = session?.guest ? joining && played && phase !== 'before' && <SignInGate storm="claim" returnTo="/storm" />
    : adding && !uid && noGuest && waiting.length + unsent.length + onPhone > 0 && <SignInGate storm returnTo="/storm" onSignedIn={() => setRetry((n) => n + 1)} />;
  useEffect(() => { if (view !== 'home') setJoined(null); }, [view]);

  /** Something above the two ways to play wants its answer first. */
  const first = todoList || gate || (claim && !joined) ? 'btn-secondary' : 'btn-primary';
  const needs = phase !== 'on' ? <p className="storm-how">{t('storm.after')}</p> : lost ? (
              <div className="storm-need" role="alert">
                <h3 className="storm-h3">{t(`storm.need.${lost}`)}</h3>
                <p>{t(`storm.need.${lost}.body`)}</p>
                <button type="button" className="btn btn-primary" onClick={() => { setLost(null); setAsked((n) => n + 1); }}>{t('storm.need.again')}</button>
                {lost === 'denied' && <button type="button" className="btn btn-secondary" onClick={() => { navigator.clipboard?.writeText(`${location.origin}/storm`).then(() => setCopied(true), () => {}); }}>{t(copied ? 'storm.need.copied' : 'storm.need.copy')}</button>}
                <Link to="/">{t('storm.need.form')}</Link>
              </div>
            ) : !me ? <p className="storm-how" role="status">{t('storm.need.finding')}</p> : outside && <p className="storm-how" role="status">{t('storm.need.outside')}</p>;

  return (
    <div className={`storm-game is-${view}${view === 'pick' || view === 'shot' ? ' is-busy' : ''}${newsBox && todo.length ? ' is-next' : ''}${phase === 'after' ? ' is-over' : ''}${fresh ? ' is-fresh' : view === 'home' ? ' is-played' : ''}${phase === 'before' ? ' is-locked' : ''}`} ref={top} tabIndex={-1}>
      {/* What makes an edge look cut by hand (StormPrint.css). */}
      <svg className="storm-vh" aria-hidden="true"><filter id="storm-cut" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="4" /><feDisplacementMap in="SourceGraphic" scale="5" xChannelSelector="R" yChannelSelector="G" /></filter></svg>
      <StormStage ref={stage} city={city} scene={scene} onMe={view === 'walk' && me && !outside ? () => frame(500) : undefined} onSpot={view === 'walk' && !sending ? pick : undefined} onFail={onFail} onReady={() => { setReady(true); if (view === 'home') homeMap(0); else { stage.current?.map?.setInsets(room(view)); stage.current?.map?.flyCity(0); } }}>
        <header className="storm-poster" ref={poster}>
          <h1>{t('storm.title')}</h1>
          {fresh && <p className="storm-tag">{t('storm.tag')}</p>}
          {fresh && <p>{t('storm.dates')}</p>}
        </header>
        {fresh && <img className="storm-crew" src={`${env.base}crew.webp`} width="1800" height="1200" alt={t('storm.crew.alt')} />}
        {view === 'walk' && (
          <div className="storm-hud">
            <button type="button" className="storm-quit" onClick={() => setView('home')}>{t(phase === 'on' ? 'storm.walk.done' : 'storm.back')}</button>
            {phase === 'on' && <span className="storm-pts"><b>{num(tally)}</b> {t('storm.pts')}</span>}
          </div>
        )}
        {cheer && view === 'walk' && (cheer.find
          ? <div className="storm-found" role="status"><i aria-hidden="true" /><div className="storm-found-photo"><img src={cheer.find.thumb} alt="" />{!cheer.find.x && cheer.find.plus > 0 && <b>+{cheer.find.plus}</b>}</div><strong>{cheer.big}</strong>{cheer.find.x && <Bonus x={cheer.find.x} />}<span>{cheer.small}</span></div>
          : <div className={`storm-cheer${cheer.won ? ' is-won' : ''}${cheer.words ? ' is-words' : ''}${cheer.live ? ' is-live' : ''}`} role="status"><b>{cheer.big}</b><span>{cheer.small}</span>
              {cheer.junk && <div className="storm-blown"><JunkArt id={cheer.junk} size={92} /><p><strong>{t(`storm.junk.${cheer.junk}`)}</strong>{t(`storm.junk.${cheer.junk}.say`)}</p></div>}</div>)}
      </StormStage>

      {film && <Film src={env.base + FILM.src} poster={env.base + FILM.poster} onDone={() => setFilm(false)} />}
      {clip && <Clip mode={clip} onDone={() => setClip(null)} />}
      {how && !film && <HowTo walk={how !== 'look'} onDone={(ok) => { setHow(null); if (ok && how !== 'look') head(how); }} />}
      {award && (view === 'walk' || view === 'home') && (
        <div className="storm-award" role="status" key={award.id}><PatchArt id={award.id} size={148} /><p><small>{t('storm.patch.new')}</small><b>{patch.name(award)}</b><span>{t(`storm.patch.${award.id}.say`)}</span></p></div>
      )}
      <div className="storm-panel">
        {view === 'home' && (
          <>
            {newsBox ?? ((todays > 0 && phase === 'on') || fresh || phase === 'before' ? null : <p className="storm-lede">{phase === 'on' && played ? t(today === DAYS[5] ? 'storm.day.last' : 'storm.day.open', { day: dayName, n: num(DAYS.length - DAYS.indexOf(today)) }) : phase === 'after' && places > 0 ? thanks : t('storm.after')}</p>)}
            {phase === 'before' && <Notify />}
            {msg && <p className="storm-msg" role="status">{msg}</p>}
            {undo}{sendCard ?? <>{todoList}{savedLine}</>}
            {board}{!sending?.sent && gate}{offList}
            {phase === 'on' && !board && <p className="storm-mission">{upNext && <PatchArt id={upNext.id} size={56} />}<b>{t(played ? 'storm.goal.again' : 'storm.goal.today')}</b></p>}
            {phase === 'on' && <div className="storm-modes">
              {route && !via ? <button type="button" className={`btn ${first}`} onClick={() => go('walk')}>{t('storm.patrol.back')}</button> : <>
                <button type="button" className={`btn ${first}`} onClick={() => go('pick')}>{t('storm.mode.patrol')}<small>{t('storm.mode.patrol.what')}</small></button>
                <button type="button" className="btn btn-secondary" onClick={() => go('walk')}>{t('storm.mode.free')}<small>{t('storm.mode.free.what')}</small></button>
              </>}
            </div>}
            {phase === 'on' && !played && <p className="storm-small storm-free">{t('storm.game.free')}</p>}
            {phase === 'before' && <button type="button" className="btn btn-secondary" onClick={() => setFilm(true)}>{t('storm.film.again')}</button>}
            {fresh && phase === 'on' && links}
            {crewCard}
            {phase === 'before' && <button type="button" className="btn btn-secondary" onClick={() => setHow('look')}>{t('storm.howto')}</button>}
            {!played && safety}
          </>
        )}

        {view === 'walk' && (
          <>
            {!sending && <h2 className="storm-vh" tabIndex={-1}>{t('storm.walk.title')}</h2>}
            {msg && <p className="storm-msg" role="status">{msg}</p>}
            {sendCard ?? <>
            {savedLine}
            {needs}
            {/* A problem spot takes the route's place until they close it, so the camera stays on the screen. */}
            {route && end && !lost && !outside && !trouble && (
              <div className={`storm-going${ready ? ' is-here' : ''}`}>
                <span className="storm-kind">{t('storm.patrol.on')}</span>
                <strong>{routeName(route)}</strong>
                <b className="storm-far">{t('storm.offer.min', { n: num(Math.round(route.minutes)) })}, {t('storm.offer.mi', { n: miles(route.meters) })}</b>
                <button type="button" className="btn btn-primary storm-in" disabled={!ready} onClick={markClear}>{t('storm.patrol.clear')}<small>+{num(worth)}</small></button>
                {!ready && me && <span>{atEnd ? t(early === 1 ? 'storm.patrol.earlyOne' : 'storm.patrol.early', { n: num(early) }) : t('storm.patrol.end', { place: placeName({ place: nameAt(end).name, near: nameAt(end).near }), far: far(end) })}</span>}
              </div>
            )}
            {trouble && <TroubleCard key={trouble.id} spot={trouble} here={trouble === beenHere} far={me && trouble !== beenHere ? t('storm.trouble.away', { far: far(trouble) }) : ''} onClose={() => { setPicked(null); setShut(beenHere?.id ?? null); }} />}
            {playable && (
              <div className="storm-acts">
                {route ? <button type="button" className="storm-x" onClick={() => setSaved((s) => ({ ...s, walk: null, at: Date.now() }))}>{t('storm.walk.drop')}</button> : <button type="button" className="storm-x" onClick={() => go('pick')}>{t('storm.game.pick')}</button>}
                {camera}
                {route && !trouble ? <a href={maps} target="_blank" rel="noopener">{t('storm.walk.way')}</a> : <span />}
              </div>
            )}
            {playable && env.preview && <button type="button" className="btn btn-ghost" onClick={() => { void env.preview!.photo().then(spotPhoto); }}>{env.preview.label}</button>}
            {playable && !route && !trouble && (nearest
              ? <button type="button" className="storm-nearest" onClick={() => pick(nearest.id)}><TroubleMark open={nearest.open} /><span>{t('storm.trouble.nearest')}<b>{shortLabel(nearest.problems[0].category, t)}, {far(nearest)}</b></span></button>
              : !todays && <p className="storm-small">{t('storm.roam.body')}</p>)}
            </>}
          </>
        )}

        {view === 'pick' && (
          <>
            <div className="storm-bar"><h2 tabIndex={-1}>{t('storm.game.pick')}</h2><button type="button" className="storm-x" onClick={() => setView('home')}>{t('storm.back')}</button></div>
            {start ? null : needs}
            <fieldset className="storm-mins"><legend className="storm-vh">{t('storm.pick.long')}</legend>
              {MINUTES.map((m) => <label key={m} className={!via && minutes === m ? 'is-on' : ''}><input type="radio" name="storm-min" checked={!via && minutes === m} onChange={() => { setUnlinked(true); setMinutes(m); setSeed(0); }} />{t(`storm.min.${m}`)}</label>)}
            </fieldset>
            <p className="storm-msg" role="status">{planning ? t('storm.pick.planning') : msg}</p>
            {offers && start && !planning && (
              <>
                <ul className="storm-offers" key={`${seed}-${minutes}`} onScroll={onSlide}>
                  {STYLES.filter((s) => offers[s]).map((s) => {
                    // Cut so that one card in ten around the city is called one of the prettiest.
                    const r = offers[s]!;
                    const most = Math.max(...STYLES.map((x) => offers[x]?.stops.length ?? 0)), kind = via ? 'via' : (s === 'new' && r.stops.length < most) || (s === 'scenic' && r.nice < 36) ? 'other' : s;
                    const name = routeName(r);
                    return (
                      <li key={s} data-style={s} className={style === s ? 'is-on' : ''}>
                        <button type="button" className="storm-offer" aria-pressed={style === s} onClick={(e) => { preview(s); e.currentTarget.parentElement!.scrollIntoView({ inline: 'center', block: 'nearest', behavior: calm() ? 'auto' : 'smooth' }); }}>
                          <span className="storm-kind">{t(`storm.style.${kind}`)}</span>
                          <strong>{name}</strong>
                          <span className="storm-facts"><b>{t('storm.offer.min', { n: num(Math.round(r.minutes)) })}</b><b>{t('storm.offer.mi', { n: miles(r.meters) })}</b>{r.climb > 18 * (r.meters / 1000) && <b>{t('storm.offer.hilly')}</b>}</span>
                          {r.nice >= 62 && <span className="storm-nice">{t('storm.nice.5')}</span>}
                          {r.longer && <span className="storm-small">{t('storm.offer.longer')}</span>}
                        </button>
                        <button type="button" className={`btn ${style === s ? 'btn-primary' : 'btn-secondary'}`} aria-label={`${t('storm.offer.take')}: ${name}, +${num(patrolMinutes(r.minutes))}`} onClick={() => take(r)}>{t('storm.offer.take')} +{num(patrolMinutes(r.minutes))}</button>
                      </li>
                    );
                  })}
                </ul>
                <button type="button" className="btn btn-ghost" onClick={() => { if (via) setUnlinked(true); else setSeed((n) => n + 1); }}>{t('storm.pick.more')}</button>
              </>
            )}
          </>
        )}

        {view === 'shot' && (sendCard ??
          <>
            <div className="storm-bar storm-bar-slim"><h2 tabIndex={-1}>{t(reading || !shot ? 'storm.shot.reading' : 'storm.roll.what')}</h2></div>
            {shot && url && place && (
              <div className="storm-print" key={shot.id}>
                <div className="storm-photo"><img src={url} alt={t('storm.roll.alt')} /></div>
                <div className="storm-at">
                  <strong className="storm-place">{placeName({ place: place.name, near: place.near })}</strong>
                  <button type="button" className="storm-x" onClick={retake}>{t('storm.shot.retake')}</button>
                </div>
                <div className="storm-ask">
                  <p className="storm-vh label" tabIndex={-1}>{t('storm.roll.what')}</p>
                  <p className="storm-wire">{t('storm.roll.wire')}</p>
                  {(msg || again) && <p className="storm-msg storm-stop" role="alert">{msg ?? t('storm.why.same_photo')}</p>}
                  <ul className="storm-what">{WHAT.map((k) => <li key={k}><button type="button" onClick={() => name(k)}>{k === 'unsure' ? <CategoryIcon k={k} size={40} /> : <i className={`storm-kindpic is-${k}`} style={{ backgroundImage: `url(${env.base}${k === 'storm_property' ? 'kind-house' : 'kinds'}.webp)` }} aria-hidden="true" />}{t(`storm.what.${k}`)}</button></li>)}</ul>
                </div>
              </div>
            )}
          </>
        )}

        {view === 'home' && (
          <>
            {phase === 'before' ? <Patches tally={got} over={false} /> : played && (
              <details className="storm-bag" open={bag} onToggle={(e) => setBag(e.currentTarget.open)}>
                <summary><b>{t('storm.bag')}</b><span aria-hidden="true">{kept.slice(-3).map((p) => <PatchArt key={p.id} id={p.id} size={34} />)}</span></summary>
                {bag && <div>
                  <Patches tally={got} over={phase === 'after'} />
                  {junk.length > 0 && <Shelf have={junk} />}
                  {(home || days.size > 0) && <Quiet><Suspense fallback={null}><Passport home={home} days={days} dayList={DAYS} over={phase === 'after'} /></Suspense></Quiet>}
                </div>}
              </details>
            )}
            {phase !== 'before' && played && <AppCard mine={!!uid && !session?.guest} />}
            {!fresh && phase === 'on' && links}
          </>
        )}
      </div>
    </div>
  );
}
