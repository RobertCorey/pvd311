import { Link } from 'react-router-dom';
import { stormPhase } from '@shared/storm';
import { etDay } from '@shared/stormPoints';
import { weatherOn } from '@shared/walkPoints';
import { useT } from '../i18n';
import { track } from '../lib/analytics';
import './WalkCard.css';

/** Home's way out to /walk: the crew, looking over the card. On storm days it says so, and links the event while it is on. */
export default function WalkCard() {
  const t = useT(), weather = weatherOn(etDay(Date.now()));
  return (
    <div className={`walk-card${weather ? ' is-storm' : ''}`}>
      <img src="/art/crew.webp" alt="" width="780" height="403" />
      <div>
        <Link to="/walk" className="walk-card-go" onClick={() => track('walk_card')}><strong>{t('walk.card')}</strong></Link>
        <span>{weather ? t('walk.card.double', { x: weather.x }) : t('walk.card.sub')}</span>
        {stormPhase(Date.now()) === 'on' && <Link to="/storm" className="walk-card-storm" onClick={() => track('storm_banner')}>{t('walk.card.storm')} ›</Link>}
      </div>
    </div>
  );
}
