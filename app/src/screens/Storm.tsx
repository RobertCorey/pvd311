import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { STORM_KINDS, inStorm, stormPhase } from '@shared/storm';
import { myReports } from '../api/me';
import CategoryIcon from '../components/CategoryIcon';
import Skyline from '../components/Skyline';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { useSession } from '../lib/auth';
import './Storm.css';

/** Rhode Island Energy's outage and downed-wire line (rienergy.com, providenceri.gov/pema; checked 2026-12-28). */
const RIE_PHONE = '1-855-743-1102';

/** /storm, "The After-Storm Walk": what to look for, what makes a good report and the walker's own count. Dates and
 *  kinds: shared/storm.ts. Only a report that was sent to the city adds to the count. No points, no ranking of people. */
export default function Storm() {
  const { t, lang } = useI18n();
  const session = useSession();
  const phase = stormPhase(Date.now());
  /** Null until loaded, and when it can't be: the count is a bonus, so the page just leaves it out. */
  const [mine, setMine] = useState<{ sent: number; waiting: number } | null>(null);
  const uid = session?.uid;

  useEffect(() => {
    if (!uid || phase === 'before') return;
    let live = true;
    myReports().then(({ items }) => {
      const walk = items.filter((r) => inStorm(r.createdAt) && r.status !== 'rejected');
      const sent = walk.filter((r) => r.status === 'sent').length;
      if (live) setMine({ sent, waiting: walk.length - sent });
    }).catch(() => {});
    return () => { live = false; };
  }, [uid, phase]);

  const num = (n: number) => n.toLocaleString(lang === 'es' ? 'es' : 'en-US');

  return (
    <section className="section storm">
      <header className="storm-hero">
        <h1>{t('storm.title')}</h1>
        <p className="storm-dates">{t('storm.dates')}</p>
        <p className="storm-lede">{t(phase === 'after' ? 'storm.after' : 'storm.lede')}</p>
        {phase === 'before' && <p className="storm-note">{t('storm.before')}</p>}
        <Skyline className="storm-skyline" />
      </header>

      {mine && mine.sent + mine.waiting > 0 && (
        <p className="storm-mine" role="status">
          <b className="storm-mine-n">{num(mine.sent)}</b> {t(mine.sent === 1 ? 'storm.mine.sentOne' : 'storm.mine.sent')}
          {mine.waiting > 0 && <span className="storm-mine-wait">{t('storm.mine.waiting', { n: num(mine.waiting) })}</span>}
        </p>
      )}

      {phase !== 'after' && (
        <>
          <h2 className="storm-h">{t('storm.how.title')}</h2>
          <p className="storm-how">{t('storm.how.body')}</p>
        </>
      )}
      {phase !== 'before' && <Link to="/" className="btn btn-primary" onClick={() => track('storm_pick', { category: 'any' })}>{t('storm.report')}</Link>}

      {phase !== 'after' && (
        <>
          <div className="notice notice-warn storm-wires" role="note">
            <p><strong>{t('storm.wires.title')}</strong> {t('storm.wires.body')} <a href={`tel:${RIE_PHONE}`}>{t('storm.wires.call', { phone: RIE_PHONE })}</a></p>
          </div>

          <h2 className="storm-h">{t('storm.find.title')}</h2>
          <ul className="storm-list">
            {STORM_KINDS.map((k) => {
              const body = (
                <>
                  <span className="storm-icon"><CategoryIcon k={k === 'storm_drain_damaged' ? 'storm_drain' : k} size={40} /></span>
                  <span className="storm-text">
                    <span className="storm-name">{t(`storm.kind.${k}`)}</span>
                    <span className="storm-tip">{t(`storm.kind.${k}.tip`)}</span>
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
          <p className="storm-any">{t('storm.find.any')}</p>

          <h2 className="storm-h">{t('storm.good.title')}</h2>
          <ul className="storm-good">
            {[1, 2, 3, 4, 5].map((i) => <li key={i}>{t(`storm.good.${i}`)}</li>)}
          </ul>
        </>
      )}
    </section>
  );
}
