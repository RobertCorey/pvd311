import { NavLink } from 'react-router-dom';
const S = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
/** The phone tabs with Walk between Map and Report. */
export default function TabBar() {
  return (
    <nav className="tabbar" aria-label="Main"><div className="tabbar-inner">
      <NavLink to="/street" className="tab"><S d="M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10zM12 8.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4" /><span>Map</span></NavLink>
      <NavLink to="/walk" className="tab"><S d="M13 3.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6M12 9l-1.5 6 4 2.5L16 22M10.5 15 8 21.5M12 9l-4 2-1 3.5M12.5 9l2 3 3.5 1" /><span>Walk</span></NavLink>
      <NavLink to="/" end className="tab tab-cam"><span className="tab-cam-btn"><S d="M12 5v14M5 12h14" /></span><span>Report</span></NavLink>
      <NavLink to="/my" className="tab"><S d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h6" /><span>My reports</span></NavLink>
    </div></nav>
  );
}
