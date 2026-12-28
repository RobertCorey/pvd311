import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n';
import { track } from '../lib/analytics';
import { currentEnv, isIOS } from '../lib/push';
import { useInstallPrompt } from '../lib/useInstallPrompt';

/** The event is over on Sunday; FixMyPVD, which runs it, is not. One card after a walk: get the app, keep an eye on what you
 *  sent, report the next thing. `account`: no sign-up card of its own is on the screen already. */
export default function AppCard({ signedIn, account }: { signedIn: boolean; account: boolean }) {
  const t = useT();
  const { canInstall, install } = useInstallPrompt();
  const [here] = useState(() => currentEnv());
  const phone = canInstall ? 'prompt' : isIOS(here) && !here.standalone ? 'ios' : null;
  return (
    <section className="storm-app" aria-labelledby="storm-app-h">
      <img src="/icons/icon-192.png" alt="" width="64" height="64" />
      <h2 id="storm-app-h" className="storm-h3">{t('storm.app.title')}</h2>
      <p>{t('storm.app.body')}</p>
      {phone === 'prompt' && <button type="button" className="btn btn-primary" onClick={() => { track('street_install_tap', { via: 'storm' }); void install(); }}>{t('storm.app.install')}</button>}
      {phone === 'ios' && <p className="storm-small">{t('storm.app.ios')}</p>}
      {!signedIn && account && <Link className={`btn ${phone === 'prompt' ? 'btn-secondary' : 'btn-primary'}`} to="/account">{t('storm.app.join')}</Link>}
      <div className="storm-links">{signedIn && <Link to="/my">{t('storm.app.mine')}</Link>}<Link to="/">{t('storm.app.report')}</Link><Link to="/street">{t('storm.app.street')}</Link></div>
    </section>
  );
}
