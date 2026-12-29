import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { STORM_KINDS, stormPhase } from '@shared/storm';
import CategoryIcon from '../components/CategoryIcon';
import Skyline from '../components/Skyline';
import { useT } from '../i18n';
import { track } from '../lib/analytics';
import { env } from '../storm/env';
import Quiet from '../storm/Quiet';
import './Storm.css';

const StormGame = lazy(() => import('../storm/StormGame'));

/** Rhode Island Energy's outage and downed-wire line (rienergy.com, providenceri.gov/pema; checked 2026-12-28). */
const RIE_PHONE = '1-855-743-1102';

/** A part of the guide: open on the plain page, folded under the game. */
const Part = ({ plain, title, children }: { plain: boolean; title: string; children: ReactNode }) => plain
  ? <><h2 className="storm-h">{title}</h2>{children}</>
  : <details className="storm-part"><summary>{title}</summary>{children}</details>;

/** /storm, "The After-Storm Walk": the storm map (src/storm/StormGame.tsx), and under it what to look for, how to stay safe
 *  and what makes a good report. Dates and kinds: shared/storm.ts. Without the map the page still does its job. */
export default function Storm() {
  const t = useT();
  const phase = stormPhase(env.now());
  // Someone waiting on the page when it opens sees it open by itself.
  const [, setTurn] = useState(0);
  useEffect(() => {
    if (phase !== 'before') return;
    const id = setInterval(() => { if (stormPhase(env.now()) !== 'before') setTurn((n) => n + 1); }, 2000);
    return () => clearInterval(id);
  }, [phase]);
  const [plain, setPlain] = useState(false);

  const wires = (
    <div className="notice notice-warn storm-wires" role="note">
      <p><strong>{t('storm.wires.title')}</strong> {t('storm.wires.body')} <a href={`tel:${RIE_PHONE}`}>{t('storm.wires.call', { phone: RIE_PHONE })}</a></p>
    </div>
  );

  return (
    <section className="section storm">
      {plain ? (
        <header className="storm-hero">
          <h1>{t('storm.title')}</h1>
          <p className="storm-dates">{t('storm.dates')}</p>
          <p className="storm-lede">{t(phase === 'after' ? 'storm.after' : 'storm.lede')}</p>
          {phase === 'before' && <p className="storm-note">{t('storm.before')}</p>}
          <Skyline className="storm-skyline" />
        </header>
      ) : (
        <Quiet onFail={() => setPlain(true)}><Suspense fallback={<div className="storm-wait" aria-hidden="true" />}><StormGame onFail={() => setPlain(true)} safety={phase !== 'after' && wires} /></Suspense></Quiet>
      )}

      <div className="storm-guide">
      {plain && phase !== 'after' && (
        <>
          <h2 className="storm-h">{t('storm.how.title')}</h2>
          <p className="storm-how">{t('storm.how.body')}</p>
        </>
      )}
      {(plain ? phase !== 'before' : phase === 'after') && <Link to="/" className="btn btn-primary" onClick={() => track('storm_pick', { category: 'any' })}>{t('storm.report')}</Link>}

      {phase !== 'after' && (
        <>
          {plain && wires}

          <Part plain={plain} title={t('storm.find.title')}>
          <ul className="storm-list">
            {STORM_KINDS.map((k) => {
              const body = (
                <>
                  <span className="storm-icon"><CategoryIcon k={k === 'storm_drain_damaged' ? 'storm_drain' : k === 'storm_property' ? 'property' : k} size={40} /></span>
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
          </Part>

          <Part plain={plain} title={t('storm.good.title')}>
          <ul className="storm-good">
            {[1, 2, 3, 4, 5].map((i) => <li key={i}>{t(`storm.good.${i}`)}</li>)}
          </ul>
          </Part>
        </>
      )}
      {!plain && (
        <p className="storm-small storm-credit">{t('storm.credit')} <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">ODbL</a></p>
      )}
      </div>
    </section>
  );
}
