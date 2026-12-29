import { useCallback, useEffect, useMemo, useState } from 'react';
import L from 'leaflet';
import { useT } from '../i18n';
import { adminStorm, type StormPlayer, type StormWatch, type StormWatchReport } from '../api/admin';
import CategoryIcon from '../components/CategoryIcon';
import MapView, { type MapFit } from '../components/MapView';
import { shortLabel } from '../lib/categories';
import { When } from './adminUtil';
import './AdminStorm.css';

type Tr = ReturnType<typeof useT>;
const REFRESH_MS = 60_000;
/** Someone who finished a patrol or sent something this recently is still out. */
const OUT_MS = 20 * 60_000;
const FEED = 60;
const LINES = ['#E8336D', '#25B3A0', '#8C7BD0', '#C98A00', '#1D5C99', '#1C1838'];

type Stop = { at: string; lat: number; lng: number; report?: StormWatchReport; corner?: string };
const stopsOf = (p: StormPlayer): Stop[] => [
  ...p.checks.map((c) => ({ at: c.at, lat: c.lat, lng: c.lng, corner: c.corner })),
  ...p.reports.filter((r) => r.lat != null && r.lng != null).map((r) => ({ at: r.createdAt, lat: r.lat!, lng: r.lng!, report: r })),
].sort((a, b) => a.at.localeCompare(b.at));
const isOut = (p: StormPlayer) => Date.now() - Date.parse(p.last) < OUT_MS;
const nameOf = (p: StormPlayer, t: Tr) => (p.you ? t('admin.storm.you') : p.email ?? t('admin.storm.guest', { n: p.guest ?? '' }));
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** Every address ends the same way: the street is enough here. */
const street = (a: string) => a.replace(/,\s*Providence\b.*$/i, '');

/** What became of a report, in Rob's words rather than the engine's. */
function outcome(r: StormWatchReport): { key: string; tone: 'ok' | 'wait' | 'bad' | 'off' } {
  switch (r.status) {
    case 'submitted': return { key: 'filed', tone: 'ok' };
    case 'awaiting_review': return { key: 'review', tone: 'bad' };
    case 'failed': return { key: 'failed', tone: 'bad' };
    case 'rejected': case 'auto-rejected': return { key: 'dropped', tone: 'off' };
    default: return { key: 'sending', tone: 'wait' };
  }
}

/**
 * Storm tab: the storm event as it happens. Who is out, a map of where each player went, their reports and what the city
 * did with them, and one feed of everything. One GET /api/admin/storm a minute while the tab is on screen.
 * Phone: numbers, map, players, feed. Laptop: map and feed on the left, players on the right.
 */
export default function AdminStorm({ go }: { go: (hash: string) => void }) {
  const t = useT();
  const [d, setD] = useState<StormWatch | null>(null);
  const [err, setErr] = useState(false);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [corners, setCorners] = useState<ReadonlyMap<string, string>>(new Map());
  const load = useCallback(async () => {
    setLoading(true);
    try { setD(await adminStorm()); setErr(false); } catch { setErr(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => {
    void load();
    const tick = () => { if (document.visibilityState === 'visible') void load(); };
    const iv = window.setInterval(tick, REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(iv); document.removeEventListener('visibilitychange', tick); };
  }, [load]);
  useEffect(() => {
    let live = true;
    fetch('/storm/spots.json').then((r) => r.json()).then((s: { id: string; n: string }[]) => { if (live) setCorners(new Map(s.map((x) => [x.id, x.n]))); }).catch(() => { /* corners stay unnamed */ });
    return () => { live = false; };
  }, []);

  const players = useMemo(() => d?.players ?? [], [d]);
  // A color stays with its player as others move up and down the list.
  const color = useMemo(() => new Map([...players].sort((a, b) => a.first.localeCompare(b.first)).map((p, i) => [p.uid, LINES[i % LINES.length]])), [players]);
  const shown = useMemo(() => (picked && players.some((p) => p.uid === picked) ? players.filter((p) => p.uid === picked) : players), [players, picked]);
  const open = (r: StormWatchReport) => go(`#reports?q=${encodeURIComponent(r.id)}`);

  if (!d) return err ? <div className="notice notice-error" role="alert">{t('admin.storm.loadError')} <button type="button" className="btn btn-ghost" onClick={load}>{t('account.retry')}</button></div> : <p className="muted" aria-busy="true">{t('account.loading')}</p>;

  const real = players.filter((p) => !p.you), today = (iso: string) => dayOf(iso) === d.day;
  const patrols = real.flatMap((p) => p.patrols ?? []), reports = real.flatMap((p) => p.reports);
  const played = real.filter((p) => [...[...(p.patrols ?? []), ...(p.drains ?? [])].map((x) => x.at), ...p.checks.map((c) => c.at), ...p.reports.map((r) => r.createdAt)].some(today)).length;
  return (
    <div className="admin-storm">
      <div className="admin-filters">
        <p className="admin-meta sw-asof">{t('admin.storm.asOf')} <When iso={d.at} t={t} />{d.truncated && ` · ${t('admin.storm.truncated')}`}</p>
        <button type="button" className="btn btn-ghost admin-refresh" onClick={load} disabled={loading}>{t('admin.refresh')}</button>
      </div>
      {err && <div className="notice notice-error" role="alert">{t('admin.storm.stale')}</div>}
      <div className="sw-tiles">
        <Tile n={real.filter(isOut).length} label={t('admin.storm.tile.out')} sub={t('admin.storm.tile.outWhat')} live />
        <Tile n={d.page?.now ?? '—'} label={t('admin.storm.tile.page')} sub={t('admin.storm.tile.pageWhat')} live />
        <Tile n={d.page?.today ?? '—'} label={t('admin.storm.tile.opened')} sub={d.page ? t('admin.storm.inAll', { n: d.page.total }) : t('admin.storm.noPage')} />
        <Tile n={played} label={t('admin.storm.tile.played')} sub={t('admin.storm.inAll', { n: real.length })} />
        <Tile n={patrols.filter((x) => today(x.at)).length} label={t('admin.storm.tile.patrols')} sub={t('admin.storm.inAll', { n: patrols.length })} />
        <Tile n={reports.filter((r) => today(r.createdAt)).length} label={t('admin.storm.tile.reports')} sub={t('admin.storm.tile.reportsWhat', { n: reports.length, filed: reports.filter((r) => r.status === 'submitted').length })} />
      </div>

      <div className="sw-cols">
        <section className="admin-section sw-map" aria-label={t('admin.storm.map')}>
          <WalkMap players={shown} color={color} picked={picked} corners={corners} t={t} />
          <p className="admin-meta">{t('admin.storm.mapWhat')}{picked && <> <button type="button" className="sw-link" onClick={() => setPicked(null)}>{t('admin.storm.showAll')}</button></>}</p>
        </section>

        <section className="admin-section sw-players">
          <h2>{t('admin.storm.players')} <span className="admin-count">{players.length}</span></h2>
          {players.length === 0 ? <p className="admin-empty">{t('admin.storm.none')}</p> : (
            <ul>
              {players.map((p) => (
                <li key={p.uid} className="card sw-player">
                  <button type="button" className="sw-who" aria-pressed={picked === p.uid} onClick={() => setPicked((x) => (x === p.uid ? null : p.uid))}>
                    <span className="sw-line" style={{ background: color.get(p.uid) }} aria-hidden="true" />
                    <span className="sw-name">{nameOf(p, t)}</span>
                    {isOut(p) ? <span className="sw-out">{t('admin.storm.out')}</span> : <span className="admin-meta"><When iso={p.last} t={t} /></span>}
                    <span className="admin-meta sw-sum">{[p.hood, p.patrols?.length && t('admin.storm.nPatrols', { n: p.patrols.length }), p.drains?.length && t('admin.storm.nDrains', { n: p.drains.length }), p.checks.length && t('admin.storm.nCheckins', { n: p.checks.length }), t('admin.storm.nReports', { n: p.reports.length }), t('admin.storm.nPoints', { n: p.points })].filter(Boolean).join(' · ')}</span>
                  </button>
                  {p.reports.length > 0 && (
                    <ul className="sw-reports">
                      {p.reports.map((r) => { const o = outcome(r); return (
                        <li key={r.id}>
                          <button type="button" className="sw-report" onClick={() => open(r)}>
                            {r.photoUrl ? <img src={r.photoUrl} alt="" loading="lazy" width={52} height={52} /> : <span className="sw-nophoto"><CategoryIcon k={r.category} size={24} /></span>}
                            <span className="sw-what"><b>{shortLabel(r.category, t)}</b><span className="admin-meta">{street(r.address)}</span></span>
                            <span className={`sw-pill sw-pill--${o.tone}`}>{t(`admin.storm.outcome.${o.key}`)}</span>
                            {r.portalCaseId && <span className="admin-meta sw-case">{r.portalCaseId}{r.portalStatus ? ` · ${r.portalStatus}` : ''}</span>}
                          </button>
                        </li>
                      ); })}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="admin-section sw-feed">
          <h2>{t('admin.storm.feed')}</h2>
          <Feed d={d} players={shown} all={!picked} color={color} corners={corners} t={t} />
        </section>
      </div>
    </div>
  );
}

const Tile = ({ n, label, sub, live }: { n: number | string; label: string; sub: string; live?: boolean }) => (
  <div className={`card sw-tile${live && Number(n) > 0 ? ' is-live' : ''}`}><b>{n}</b><span className="sw-tile-label">{label}</span><span className="admin-meta">{sub}</span></div>
);

/** Everything in one list, newest first. With one player picked, only theirs: page visits can't be tied to a player. */
function Feed({ d, players, all, color, corners, t }: { d: StormWatch; players: StormPlayer[]; all: boolean; color: ReadonlyMap<string, string>; corners: ReadonlyMap<string, string>; t: Tr }) {
  const rows: { at: string; key: string; text: string; uid?: string }[] = [];
  for (const p of players) {
    const who = nameOf(p, t);
    for (const x of p.patrols ?? []) rows.push({ at: x.at, key: `p${x.id}`, uid: p.uid, text: t('admin.storm.feed.patrol', { who, n: x.minutes }) });
    for (const x of p.drains ?? []) rows.push({ at: x.at, key: `d${x.id}`, uid: p.uid, text: t('admin.storm.feed.drain', { who, x: x.x }) });
    for (const c of p.checks) rows.push({ at: c.at, key: `c${p.uid}${c.at}`, uid: p.uid, text: t('admin.storm.feed.checkin', { who, where: corners.get(c.corner) ?? t('admin.storm.aCorner') }) });
    for (const r of p.reports) {
      const what = shortLabel(r.category, t);
      rows.push({ at: r.createdAt, key: `r${r.id}`, uid: p.uid, text: t('admin.storm.feed.report', { who, what, where: street(r.address) }) });
      if (r.filedAt) rows.push({ at: r.filedAt, key: `f${r.id}`, uid: p.uid, text: t('admin.storm.feed.filed', { who, what, id: r.portalCaseId ?? '' }) });
    }
  }
  if (all && d.page) {
    for (const [i, a] of d.page.arrivals.entries()) {
      const from = /reddit/.test(a.source) ? 'Reddit' : a.source === 'storm_open' || a.source === 'storm_news' ? t('admin.storm.from.email') : a.source;
      rows.push({ at: a.at, key: `a${a.at}${i}`, text: from ? t('admin.storm.feed.openedFrom', { from }) : t('admin.storm.feed.opened') });
    }
    for (const [i, a] of d.page.acts.entries()) rows.push({ at: a.at, key: `x${a.at}${i}`, text: t(a.event === 'storm_walk' ? 'admin.storm.feed.walk' : 'admin.storm.feed.photo') });
  }
  rows.sort((a, b) => b.at.localeCompare(a.at));
  if (!rows.length) return <p className="admin-empty">{t('admin.storm.quiet')}</p>;
  return (
    <ol className="sw-events">
      {rows.slice(0, FEED).map((r) => (
        <li key={r.key} className={r.uid ? '' : 'is-page'}>
          <When iso={r.at} t={t} compact />
          <span className="sw-dot" style={r.uid ? { background: color.get(r.uid) } : undefined} aria-hidden="true" />
          <span>{r.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** Straight lines from stop to stop, one color a player and one line a day: nobody's phone is followed between corners. */
function WalkMap({ players, color, picked, corners, t }: { players: StormPlayer[]; color: ReadonlyMap<string, string>; picked: string | null; corners: ReadonlyMap<string, string>; t: Tr }) {
  const [map, setMap] = useState<L.Map | null>(null);
  useEffect(() => {
    if (!map) return;
    const group = L.layerGroup().addTo(map);
    const tip = (p: StormPlayer, s: Stop) => {
      const el = document.createElement('span'); // text only: addresses and emails come from strangers
      el.textContent = [nameOf(p, t), s.report ? shortLabel(s.report.category, t) : t('admin.storm.checkin'), (s.report && street(s.report.address)) ?? corners.get(s.corner ?? ''), new Date(s.at).toLocaleTimeString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(' · ');
      return el;
    };
    for (const p of [...players].reverse()) { // last active on top
      const stops = stopsOf(p), c = color.get(p.uid)!;
      for (const day of new Set(stops.map((s) => dayOf(s.at)))) L.polyline(stops.filter((s) => dayOf(s.at) === day).map((s) => [s.lat, s.lng]), { color: c, weight: 4, opacity: 0.8, interactive: false }).addTo(group);
      for (const s of stops) L.circleMarker([s.lat, s.lng], s.report ? { radius: 9, color: '#1C1838', weight: 2, fillColor: '#FF5B1F', fillOpacity: 1 } : { radius: 6, color: '#FFFAEE', weight: 2, fillColor: c, fillOpacity: 1 }).bindTooltip(tip(p, s)).addTo(group);
      const end = stops[stops.length - 1];
      if (end && isOut(p)) L.circleMarker([end.lat, end.lng], { radius: 16, color: c, weight: 3, fill: false, interactive: false }).addTo(group);
    }
    return () => { group.remove(); };
  }, [map, players, color, corners, t]);
  // Frame the walks once there are some, and again when a player is picked; never on a refresh, which would undo a pan.
  const points = players.flatMap(stopsOf);
  const fit: MapFit | null = points.length ? {
    bounds: [[Math.min(...points.map((p) => p.lat)), Math.min(...points.map((p) => p.lng))], [Math.max(...points.map((p) => p.lat)), Math.max(...points.map((p) => p.lng))]],
    paddingTop: 32, paddingBottom: 32, maxZoom: 16, key: picked ?? 'all',
  } : null;
  return <div className="sw-mapbox"><MapView ariaLabel={t('admin.storm.map')} onReady={setMap} fit={fit} /></div>;
}
