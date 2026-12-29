import { Link } from 'react-router-dom';
import { useT } from '../i18n';
import { track } from '../lib/analytics';
import { env } from './env';
import { useInstallPrompt } from '../lib/useInstallPrompt';

/** The event is over on Sunday; FixMyPVD, which runs it, is not. One row after a walk. `mine`: they have an account. */
export default function AppCard({ mine }: { mine: boolean }) {
  const t = useT();
  const { canInstall, install } = useInstallPrompt();
  return (
    <section className="storm-app" aria-labelledby="storm-app-h">
      <img src={`${env.base}../icons/icon-192.png`} alt="" width="52" height="52" />
      <div>
        <h2 id="storm-app-h" className="storm-h3">{t('storm.app.title')}</h2>
        <div className="storm-links">
          <Link to="/">{t('storm.app.report')}</Link>
          {mine && <Link to="/my">{t('storm.app.mine')}</Link>}
          {canInstall && <button type="button" onClick={() => { track('street_install_tap', { via: 'storm' }); void install(); }}>{t('storm.app.install')}</button>}
        </div>
      </div>
    </section>
  );
}
