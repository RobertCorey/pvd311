import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { STORM_KINDS, STORM_MARKS, inStorm, isStormKind, stormPhase, type StormKind, type StormTally } from '@shared/storm';
import { getStorm } from '../api/storm';
import { myReports } from '../api/me';
import CategoryIcon from '../components/CategoryIcon';
import Skyline from '../components/Skyline';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { useSession } from '../lib/auth';
import './Storm.css';

/** Rhode Island Energy's outage and downed-wire line (rienergy.com, providenceri.gov/pema; checked 2026-12-28). */
const RIE_PHONE = '1-855-743-1102';

interface Mine { sent: number; waiting: number; kinds: Partial<Record<StormKind, number>> }

/** /storm, "The After-Storm Walk": what to look for, the walker's own count and everyone's. Dates and kinds: shared/storm.ts.
 *  The count is the reward, and only a report the city received adds to it. No ranking of people. */
export default function Storm() {
  const { t, lang } = useI18n();
  const session = useSession();
  const phase = stormPhase(Date.now());
  /** undefined = loading; null = no count to show (failed, or an older Worker). */
  const [tally, setTally] = useState<StormTally | null | undefined>(undefined);
  /** undefined = loading; null = failed. */
  const [mine, setMine] = useState<Mine | null | undefined>(undefined);
  const uid = session?.uid;

  useEffect(() => {
    if (phase === 'before') return;
    let live = true;
    void getStorm().then((d) => { if (live) setTally(d); });
    return () => { live = false; };
  }, [phase]);
  useEffect(() => {
    if (!uid || phase === 'before') return;
    let live = true;
    setMine(undefined);
    myReports().then(({ items }) => {
      const m: Mine = { sent: 0, waiting: 0, kinds: {} };
      for (const r of items) {
        if (!isStormKind(r.category) || !inStorm(r.createdAt)) continue;
        if (r.status === 'sent') { m.sent += 1; m.kinds[r.category] = (m.kinds[r.category] ?? 0) + 1; }
        else if (r.status !== 'rejected') m.waiting += 1;
      }
      if (live) setMine(m);
    }).catch(() => { if (live) setMine(null); });
    return () => { live = false; };
  }, [uid, phase]);

  const num = (n: number) => n.toLocaleString(lang === 'es' ? 'es' : 'en-US');
  const tallyLine = !tally ? null
    : tally.sent === 0 ? (phase === 'on' ? t('storm.tally.none') : null)
    : tally.sent === 1 ? t('storm.tally.one')
    : t(tally.people === 1 ? 'storm.tally.onePerson' : 'storm.tally', { n: num(tally.sent), p: num(tally.people) });

  return (
    <section className="section storm">
      <header className="storm-hero">
        <h1>{t('storm.title')}</h1>
        <p className="storm-dates">{t('storm.dates')}</p>
        <p className="storm-lede">{t(phase === 'after' ? 'storm.after' : 'storm.lede')}</p>
        {phase === 'before' ? <p className="storm-note">{t('storm.before')}</p> : <p className="storm-note" aria-live="polite">{tallyLine}</p>}
        <Skyline className="storm-skyline" />
      </header>

      {phase === 'after' && <Link to="/" className="btn btn-primary">{t('storm.report')}</Link>}

      {phase !== 'before' && (session || phase === 'on') && (
        <section className="storm-mine" aria-labelledby="storm-mine-h">
          <h2 id="storm-mine-h">{t('storm.mine.title')}</h2>
          {!session ? (
            <>
              <p className="storm-mine-line">{t('storm.mine.signedOut')}</p>
              <Link to="/account?returnTo=%2Fstorm" className="storm-signin">{t('storm.mine.signIn')}</Link>
            </>
          ) : mine === null ? <p className="storm-mine-line">{t('storm.mine.error')}</p> : (
            <p className="storm-mine-line" aria-busy={mine === undefined || undefined}>
              <b className="storm-mine-n">{mine ? num(mine.sent) : '–'}</b> {t(mine?.sent === 1 ? 'storm.mine.sentOne' : 'storm.mine.sent')}
              {mine && mine.waiting > 0 && <span className="storm-mine-wait">{t('storm.mine.waiting', { n: num(mine.waiting) })}</span>}
            </p>
          )}
          <ol className="storm-marks">
            {STORM_MARKS.map((m) => {
              const got = !!mine && mine.sent >= m;
              return <li key={m} className={`storm-mark${got ? ' is-got' : ''}`}><span aria-hidden="true">{m}</span><span className="visually-hidden">{t(got ? 'storm.mine.reached' : 'storm.mine.mark', { n: m })}</span></li>;
            })}
          </ol>
        </section>
      )}

      {phase !== 'after' && (
        <>
          <div className="notice notice-warn storm-wires" role="note">
            <p><strong>{t('storm.wires.title')}</strong> {t('storm.wires.body')} <a href={`tel:${RIE_PHONE}`}>{t('storm.wires.call', { phone: RIE_PHONE })}</a></p>
          </div>

          <h2 className="storm-h">{t('storm.find.title')}</h2>
          <ul className="storm-list">
            {STORM_KINDS.map((k) => {
              const yours = mine?.kinds[k] ?? 0;
              const body = (
                <>
                  <span className="storm-icon"><CategoryIcon k={k} size={40} /></span>
                  <span className="storm-text">
                    <span className="storm-name">{t(`storm.kind.${k}`)}</span>
                    <span className="storm-tip">{t(`storm.kind.${k}.tip`)}</span>
                    {yours > 0 && <span className="storm-yours">{t('storm.kind.yours', { n: num(yours) })}</span>}
                  </span>
                </>
              );
              return (
                <li key={k}>
                  {phase === 'on'
                    // The picker is skipped, so its funnel step (select_category) is sent from here too.
                    ? <Link to={`/?c=${k}`} className="storm-row" data-category={k} onClick={() => { track('storm_pick', { category: k }); track('select_category', { category: k }); }}>{body}<span className="storm-go" aria-hidden="true">›</span></Link>
                    : <div className="storm-row">{body}</div>}
                </li>
              );
            })}
          </ul>

          <h2 className="storm-h">{t('storm.counts.title')}</h2>
          <ul className="storm-counts">
            {[1, 2, 3, 4].map((i) => <li key={i}>{t(`storm.counts.${i}`)}</li>)}
          </ul>
        </>
      )}
    </section>
  );
}
