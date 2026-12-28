import { Link } from 'react-router-dom';
import { stormPhase } from '@shared/storm';
import { track } from '../lib/analytics';
import { useT } from '../i18n';
import './StormBanner.css';

/** Home's one line about the After-Storm Walk, only while it is on (shared/storm.ts dates). */
export default function StormBanner() {
  const t = useT();
  if (stormPhase(Date.now()) !== 'on') return null;
  return (
    <Link to="/storm" className="storm-banner" onClick={() => track('storm_banner')}>
      <span><strong>{t('storm.banner.title')}</strong><span className="storm-banner-sub">{t('storm.banner.sub')}</span></span>
      <span className="storm-banner-go" aria-hidden="true">›</span>
    </Link>
  );
}
