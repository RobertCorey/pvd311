import { NavLink } from 'react-router-dom';
import { useT } from '../i18n';

const ICON = {
  mine: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h6" /></svg>,
  street: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10z" /><circle cx="12" cy="11" r="2.2" /></svg>,
  walk: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="13" cy="5" r="1.8" /><path d="M12 9l-1.5 6 4 2.5L16 22M10.5 15 8 21.5M12 9l-4 2-1 3.5M12.5 9l2 3 3.5 1" /></svg>,
  report: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>,
};

/** Phone bottom tabs: Map · Walk · Report (ember) · My reports. Hidden by CSS while a report is in progress. */
export default function TabBar() {
  const t = useT();
  return (
    <nav className="tabbar" aria-label={t('nav.tabs')}>
      <div className="tabbar-inner">
        <NavLink to="/street" className="tab">{ICON.street}<span>{t('nav.street')}</span></NavLink>
        <NavLink to="/walk" className="tab">{ICON.walk}<span>{t('nav.walk')}</span></NavLink>
        <NavLink to="/" end className="tab tab-cam"><span className="tab-cam-btn">{ICON.report}</span><span>{t('nav.report')}</span></NavLink>
        <NavLink to="/my" className="tab">{ICON.mine}<span>{t('header.myReports')}</span></NavLink>
      </div>
    </nav>
  );
}
