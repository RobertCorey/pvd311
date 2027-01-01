import { Link } from 'react-router-dom';
import { stormPhase } from '@shared/storm';
import { track } from '../lib/analytics';
import { useT } from '../i18n';
import './StormBanner.css';

/** Home's one line about the After-Storm Walk, before it opens (shared/storm.ts dates). While it is on, WalkCard.tsx links it. */
export default function StormBanner() {
  const t = useT();
  const phase = stormPhase(Date.now());
  if (phase !== 'before') return null;
  return (
    <Link to="/storm" className="storm-banner" onClick={() => track('storm_banner')}>
      <span><strong>{t('storm.banner.title')}</strong><span className="storm-banner-sub">{t('storm.banner.soon')}</span></span>
      <span className="storm-banner-go" aria-hidden="true">›</span>
    </Link>
  );
}
