/** Walk: the fourth tab. Someone out for a walk, by themselves (freestyle) or on streets we pick (patrol). The preview's world is world.ts. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CategoryIcon from '../src/components/CategoryIcon';
import { loadNeighborhoods } from '../src/lib/neighborhoods';
import type { CityJson } from '../src/storm/map';
import { loadGraph, planOffers, type Graph, type Minutes, type Route, type Spot as Corner } from '../src/storm/route';
import { streets } from '../src/storm/streets';
import { LASTS, blocks, favor, lengthOf, lineOf, metres, shortest, wear, type At, type Paint } from './paint';
import { WalkMap, type Mark } from './WalkMap';
import * as world from './world';
import './Walk.css';

type View = 'home' | 'plan' | 'out' | 'end';
type Mode = 'patrol' | 'freestyle';
interface Found { id: string; what: string; at: At; place: string; how: 'sent' | 'fixed' }
/** What a photo can be. The first two are safe to deal with by hand. */
const KINDS: [string, string][] = [['storm_drain', 'Blocked drain'], ['trash_public', 'Litter'], ['pothole', 'Pothole'], ['street_light', 'Street light'], ['traffic_sign', 'Street sign'], ['sidewalk_repair', 'Sidewalk'], ['graffiti', 'Graffiti'], ['unsure', 'Something else']];
const HANDY = new Set(['storm_drain', 'trash_public']);
const label = (k: string) => KINDS.find(([x]) => x === k)?.[1] ?? k;
const MINUTES: Minutes[] = [20, 40, 60, 120];
const mi = (m: number) => (m / 1609.34).toFixed(1);
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const Camera = () => <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" aria-hidden="true"><path d="M3 8h4l1.6-2.6h6.8L17 8h4v11H3Z" /><circle cx="12" cy="13" r="3.6" /></svg>;

interface Data { g: Graph; corners: Corner[] }

export default function Walk({ now, first, asApp }: { now: number; first: boolean; asApp: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [ready, setReady] = useState(false);
  const [paint, setPaint] = useState<Paint>(() => world.history(first));
  const [view, setView] = useState<View>('home');
  const [mode, setMode] = useState<Mode>('freestyle');
  const canvas = useRef<HTMLCanvasElement>(null), map = useRef<WalkMap | null>(null), panel = useRef<HTMLDivElement>(null);

  // ── The map ──
  useEffect(() => {
    let live = true, ro: ResizeObserver | null = null;
    const el = canvas.current!, get = (n: string) => fetch(`./storm/${n}.json`).then((r) => r.json());
    void Promise.all([get('city') as Promise<CityJson>, get('walk').then(loadGraph), get('spots') as Promise<Corner[]>, loadNeighborhoods()]).then(([city, g, corners, hoods]) => {
      if (!live) return;
      const m = new WalkMap(el, city, hoods);
      map.current = m; m.setStreets(streets(g));
      ro = new ResizeObserver(() => m.resize()); ro.observe(el);
      setData({ g, corners }); setReady(true);
    });
    const pts = new Map<number, At>(); let moved = 0, pinch = 0;
    const at = (e: PointerEvent): At => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const down = (e: PointerEvent) => { el.setPointerCapture(e.pointerId); pts.set(e.pointerId, at(e)); if (pts.size === 1) moved = 0; pinch = 0; };
    const move = (e: PointerEvent) => {
      const was = pts.get(e.pointerId), m = map.current; if (!was || !m) return;
      const p = at(e); pts.set(e.pointerId, p);
      if (pts.size === 1) { moved += Math.hypot(p[0] - was[0], p[1] - was[1]); if (moved > 6) m.pan(p[0] - was[0], p[1] - was[1]); return; }
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      m.pan((p[0] - was[0]) / 2, (p[1] - was[1]) / 2); if (pinch) m.zoom(d / pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); pinch = d; moved = 99;
    };
    const up = (e: PointerEvent) => { const p = pts.get(e.pointerId); pts.delete(e.pointerId); pinch = 0; if (p && moved <= 6 && !pts.size && e.type === 'pointerup') tapped.current(map.current?.spotAt(...p) ?? null); };
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); map.current?.zoom(Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top); };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('wheel', wheel, { passive: false });
    return () => { live = false; ro?.disconnect(); map.current?.destroy(); map.current = null; };
  }, []);

  const lines = useMemo(() => {
    const out: At[][][] = [[], [], [], []];
    if (data) for (const [e, t] of paint) { const w = wear(t, now); if (w < 4) out[w].push(lineOf(data.g, e)); }
    return out;
  }, [data, paint, now]);
  const sum = useMemo(() => {
    let all = 0, soon = 0;
    if (data) for (const [e, t] of paint) if (wear(t, now) < 4) { all += data.g.len[e]; if (wear(t, now) === 3) soon += data.g.len[e]; }
    return { all, soon };
  }, [data, paint, now]);
  const home = useCallback((ms = 800) => { const pts = lines.flat(2); map.current?.flyFit(pts.length ? pts : [[41.823, -71.441], [41.806, -71.42]], ms); }, [lines]);

  // ── Patrol: one route at a time, over bare and worn streets first ──
  const [minutes, setMinutes] = useState<Minutes>(40);
  const [turn, setTurn] = useState(0);
  const [route, setRoute] = useState<{ r: Route; bare: number; spots: number } | null>(null);
  const [none, setNone] = useState(false);
  useEffect(() => {
    if (view !== 'plan' || !data) return;
    setRoute(null); setNone(false);
    const id = setTimeout(() => {
      const { g, corners } = data, back = favor(g, paint, now);
      const o = planOffers(g, corners, { lat: world.START[0], lng: world.START[1] }, { minutes, seed: Math.floor(turn / 3) }); back();
      const all = [o.new, o.winding, o.scenic].filter((r): r is Route => !!r).map((r) => {
        const on = blocks(g, r.path); let bare = 0;
        for (const e of on) if (wear(paint.get(e) ?? 0, now) > 0) bare++;
        return { r, bare, spots: world.SPOTS.filter((s) => r.path.some((p) => metres(p, s.at) < 45)).length };
      }).sort((a, b) => b.bare - a.bare);
      const pick = all[turn % Math.max(1, all.length)];
      setRoute(pick ?? null); setNone(!pick);
      if (pick) map.current?.flyFit(pick.r.path, 700);
    }, 40);
    return () => clearTimeout(id);
  }, [view, data, minutes, turn, paint, now]);

  // ── Out walking ──
  const [trail, setTrail] = useState<At[]>([]);
  const [guess, setGuess] = useState<At[][]>([]);
  const [found, setFound] = useState<Found[]>([]);
  const [locked, setLocked] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [shut, setShut] = useState<string | null>(null);
  const [say, setSay] = useState<string | null>(null);
  useEffect(() => { if (!say) return; const id = setTimeout(() => setSay(null), 3600); return () => clearTimeout(id); }, [say]);
  const [shot, setShot] = useState<{ step: 'what' | 'who' | 'send' | 'after'; what?: string } | null>(null);
  const way = useRef<At[]>([]), gone = useRef(0), lockedAt = useRef(0);
  const me = trail[trail.length - 1] ?? null;
  const total = useMemo(() => lengthOf(way.current), [trail.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const [seen, setSeen] = useState(0); // metres the phone knows about
  const arrived = gone.current >= total - 1 && total > 0;

  const start = (m: Mode) => {
    if (!data) return;
    way.current = m === 'patrol' && route ? route.r.path : world.wander(data.g, data.corners, turn);
    gone.current = 0;
    setMode(m); setTrail([way.current[0]]); setGuess([]); setFound([]); setSeen(0); setPicked(null); setShut(null); setSay(null); setView('out');
  };
  /** The pretend walker goes on by so many metres; what the phone hears of it depends on the phone. */
  const step = useCallback((m: number, heard: boolean) => {
    const from = gone.current, to = Math.min(lengthOf(way.current), from + m), bit = world.between(way.current, from, to);
    gone.current = to;
    if (heard) { setTrail((t) => [...t, ...bit]); setSeen((s) => s + (to - from)); }
    return to - from;
  }, []);
  useEffect(() => {
    if (view !== 'out' || shot || locked) return;
    const id = setInterval(() => step(4.5, true), 100);
    return () => clearInterval(id);
  }, [view, shot, locked, step]);
  const lock = () => { setPicked(null); lockedAt.current = gone.current; setLocked(true); };
  useEffect(() => { if (!locked) return; const id = setInterval(() => { if (gone.current < lockedAt.current + 900) step(30, asApp); }, 100); return () => clearInterval(id); }, [locked, asApp, step]);
  const unlock = () => {
    setLocked(false);
    const went = gone.current - lockedAt.current;
    if (went < 20 || !data) return;
    if (asApp) { setSay('It kept drawing in your pocket.'); return; }
    const here = world.between(way.current, gone.current, gone.current)[0], filled = shortest(data.g, trail[trail.length - 1], here), knew = lengthOf(filled);
    setGuess((g) => [...g, filled]); setTrail((t) => [...t, here]); setSeen((s) => s + knew);
    setSay(`You walked ${mi(went)} mi. A website can’t see that, so it drew the shortest way: ${mi(knew)} mi.`);
  };

  const near = me && view === 'out' ? world.SPOTS.find((s) => metres(s.at, me) < 40) : undefined;
  const spot = world.SPOTS.find((s) => s.id === (picked ?? (near && near.id !== shut ? near.id : null)));
  const tapped = useRef((_: string | null) => {});
  tapped.current = (id) => { if (view === 'home' || view === 'out') { setPicked(id); if (!id && near) setShut(near.id); } };
  const place = () => { if (!data || !me) return ''; let n = '', d = Infinity; for (const c of data.corners) { const m = metres([c.lat, c.lng], me); if (m < d) { d = m; n = c.n; } } return (d < 45 ? '' : 'Near ') + n; };
  const keep = (how: 'sent' | 'fixed') => {
    setFound((f) => [...f, { id: `f${f.length}`, what: shot!.what!, at: me!, place: place(), how }]);
    setShot(null); setSay(how === 'fixed' ? 'Fixed. The city never has to know.' : 'Sent. It’s the city’s problem now.');
  };
  const end = () => {
    if (!data) return;
    const next = new Map(paint);
    for (const l of [trailOnly(trail, guess), ...guess.map((x) => [x])].flat()) for (const e of blocks(data.g, l)) next.set(e, now);
    done.current = [...next].filter(([e, t]) => t === now && paint.get(e) !== now).length;
    setPaint(next); setPicked(null); setSay(null); setView('end');
  };
  const done = useRef(0);

  // ── What the map shows ──
  const marks: Mark[] = [...(view === 'home' && !first ? [{ id: 'news', at: world.NEWS_AT, kind: 'fixed' as const }] : []), ...(view === 'out' || view === 'end' ? found.map((f) => ({ id: f.id, at: f.at, kind: f.how })) : [])];
  useEffect(() => {
    const segs = trailOnly(trail, guess);
    map.current?.update({
      paint: lines, me: view === 'home' ? null : view === 'plan' ? world.START : view === 'out' ? me : null, guess: view === 'out' || view === 'end' ? guess : [],
      route: view === 'plan' ? route?.r.path ?? null : view === 'out' && mode === 'patrol' ? way.current : null, end: view === 'out' && mode === 'patrol' ? way.current[way.current.length - 1] : null,
      spots: view === 'end' ? [] : view === 'home' ? [] : view === 'plan' || mode === 'patrol' ? world.SPOTS.filter((s) => (view === 'plan' ? route?.r.path ?? [] : way.current).some((p) => metres(p, s.at) < 45)) : world.SPOTS,
      picked: spot?.id ?? null, marks,
      trails: view === 'out' || view === 'end' ? segs : [],
    });
  }); // every change of anything on it
  useEffect(() => { if (ready && view === 'home') home(0); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (view === 'home') home(); if (view === 'end') map.current?.flyFit([...trail, ...guess.flat()], 800); if (view === 'out' && me) map.current?.flyTo(me, 0.42); }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const framed = useRef(0);
  useEffect(() => { if (view !== 'out' || !me || locked || map.current?.moved || Date.now() - framed.current < 700) return; framed.current = Date.now(); map.current?.flyTo(me, 0.42, 690); }, [me, view, locked]);
  useEffect(() => { panel.current?.querySelector<HTMLElement>('h1,h2')?.focus({ preventScroll: true }); }, [view, shot?.step]);

  const sent = found.filter((f) => f.how === 'sent').length, fixed = found.length - sent;
  return (
    <div className={`walk is-${view}`}>
      <div className="walk-stage">
        <canvas ref={canvas} role="img" aria-label="Map of the streets you walked" />
        {view === 'out' && !shot && <>
          <button type="button" className="walk-pill" onClick={end}>End walk</button>
          <p className="walk-pill is-count"><b>{mi(seen)}</b> mi</p>
          <button type="button" className="walk-pill is-me" aria-label="Show where I am" onClick={() => map.current?.flyTo(me!, 0.42, 400)}><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg></button>
        </>}
        {say && <p className="walk-say" role="status">{say}</p>}
        <a className="walk-osm" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>
      </div>

      <div className="walk-panel" ref={panel}>
        {view === 'home' && <>
          <h1 tabIndex={-1}>{sum.all > 0 ? <>{mi(sum.all)} miles painted</> : 'Walk a street, paint it'}</h1>
          <p className="walk-sub">{sum.all > 0 ? (sum.soon > 80 ? `${mi(sum.soon)} wear off this week.` : 'Nothing wears off this week.') : `It wears off in ${LASTS / 7} weeks. Only you see it.`}</p>
          <div className="walk-two">
            <button type="button" className="btn btn-primary" onClick={() => { setTurn(0); setView('plan'); }}><b>Patrol</b><small>We pick the streets</small></button>
            <button type="button" className="btn btn-secondary" onClick={() => start('freestyle')}><b>Freestyle</b><small>You pick</small></button>
          </div>
          {!first && <button type="button" className="walk-news" onClick={() => map.current?.flyTo(world.NEWS_AT, 0.5, 700)}><CategoryIcon k="pothole" size={26} /><span>{world.NEWS}</span></button>}
        </>}

        {view === 'plan' && <>
          <div className="walk-bar"><h2 tabIndex={-1}>Patrol</h2><button type="button" className="walk-link" onClick={() => setView('home')}>Back</button></div>
          <div className="walk-mins" role="radiogroup" aria-label="How long">{MINUTES.map((m) => <button key={m} type="button" role="radio" aria-checked={m === minutes} onClick={() => { setMinutes(m); setTurn(0); }}>{m < 120 ? `${m} min` : '2 hr'}</button>)}</div>
          <p className="walk-route" aria-live="polite">{none ? 'No route from here.' : route ? <><b>{route.r.style === 'scenic' && route.r.landmark ? route.r.landmark : route.r.main}</b>{mi(route.r.meters)} mi · {many(route.bare, 'block')} to paint{route.spots > 0 && ` · ${many(route.spots, 'known problem')}`}</> : <>Finding streets…</>}</p>
          <button type="button" className="btn btn-primary" disabled={!route} onClick={() => start('patrol')}>Start</button>
          <button type="button" className="walk-link" disabled={!route} onClick={() => setTurn((n) => n + 1)}>Another route</button>
        </>}

        {view === 'out' && !shot && (spot ? (
          <section className="walk-spot">
            <CategoryIcon k={spot.what} size={34} /><h2 tabIndex={-1}>{label(spot.what)}<span>{spot.place}</span></h2>
            <button type="button" className="walk-x" aria-label="Close" onClick={() => { setPicked(null); if (near) setShut(near.id); }}>×</button>
            <p>{spot.open ? `Told the city ${spot.since}. Still on its list.` : `The city closed this one ${spot.since}. If it’s still there, photograph it.`}</p>
          </section>) : <p className="walk-hint">{arrived ? 'That’s the whole route.' : mode === 'patrol' ? 'Follow the dashes, or don’t.' : 'Go anywhere.'}</p>)}
        {view === 'out' && !shot && <div className="walk-actions">
          <button type="button" className="walk-shutter" onClick={() => { setPicked(null); setSay(null); setShot({ step: 'what' }); }}><i><Camera /></i>Found something</button>
        </div>}
        {view === 'out' && !shot && <p className="walk-pv">Preview: <button type="button" onClick={lock}>Pocket the phone</button><button type="button" disabled={arrived} onClick={() => step(400, true)}>Skip ahead</button></p>}

        {view === 'out' && shot && <section className="walk-shot">
          <div className="walk-bar"><h2 tabIndex={-1}>{shot.step === 'what' ? 'What is it?' : shot.step === 'who' ? 'Who fixes it?' : shot.step === 'after' ? 'Show it fixed' : 'Send to the city?'}</h2><button type="button" className="walk-link" onClick={() => setShot(null)}>Cancel</button></div>
          {shot.step !== 'what' && <div className="walk-photo"><img src="./art/streets.svg" alt="Stand-in for your photo" /><p><b>{label(shot.what!)}</b>{place()}</p></div>}
          {shot.step === 'what' && <div className="walk-kinds">{KINDS.map(([k, n]) => <button key={k} type="button" onClick={() => setShot({ what: k, step: HANDY.has(k) ? 'who' : 'send' })}><CategoryIcon k={k} size={30} />{n}</button>)}</div>}
          {shot.step === 'who' && <><button type="button" className="btn btn-primary" onClick={() => setShot({ ...shot, step: 'after' })}>I’ll do it</button><button type="button" className="btn btn-secondary" onClick={() => setShot({ ...shot, step: 'send' })}>The city</button><p className="walk-small">Leaves and litter only. Not needles, wires or anything in traffic.</p></>}
          {shot.step === 'after' && <><button type="button" className="btn btn-primary" onClick={() => keep('fixed')}>Take the after photo</button><button type="button" className="walk-link" onClick={() => setShot({ ...shot, step: 'send' })}>Too much. Send it to the city</button></>}
          {shot.step === 'send' && <><button type="button" className="btn btn-primary" onClick={() => keep('sent')}>Send to 311</button><p className="walk-small">Files a real city request. In this preview it goes nowhere.</p></>}
        </section>}

        {view === 'end' && <>
          <h1 tabIndex={-1}>{mi(seen)} miles</h1>
          <p className="walk-sub">{[many(done.current, 'block') + ' painted', sent && `${sent} sent to the city`, fixed && `${fixed} fixed by you`].filter(Boolean).join('. ')}.</p>
          {found.length > 0 && <ul className="walk-found">{found.map((f) => <li key={f.id}><CategoryIcon k={f.what} size={26} /><span><b>{label(f.what)}</b>{f.place}</span><em className={`is-${f.how}`}>{f.how === 'sent' ? 'Sent' : 'Fixed'}</em></li>)}</ul>}
          <button type="button" className="btn btn-primary" onClick={() => { setTrail([]); setGuess([]); setView('home'); }}>Done</button>
        </>}
      </div>

      {locked && <button type="button" className="walk-lock" onClick={unlock}>
        <span className="walk-clock">10:42</span>
        {asApp ? <span className="walk-notif"><b>FixMyPVD</b>On a walk · {mi(seen)} mi</span> : <span className="walk-none">Nothing is running.<br />Websites stop when the screen does.</span>}
        <span className="walk-tap">Tap to unlock</span>
      </button>}
    </div>
  );
}

/** The walked line, cut where a guess fills it in. */
function trailOnly(trail: readonly At[], guess: readonly At[][]): At[][] {
  const out: At[][] = []; let from = 0;
  for (const g of guess) { const last = g[0], i = trail.findIndex((p, k) => k >= from && p === last); if (i < 0) continue; out.push(trail.slice(from, i + 1)); from = i + 1; }
  out.push(trail.slice(from));
  return out.filter((l) => l.length > 1);
}
