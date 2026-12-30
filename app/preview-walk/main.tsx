import './quiet';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import '../src/index.css';
import '../src/print-frames.css';
import '../src/print.css';
import { I18nProvider } from '../src/i18n';
import Layout from '../src/components/Layout';
import Report from '../src/screens/Report';
import { DAY } from './paint';
import { TODAY } from './world';
import Walk from './Walk';

function App() {
  const [weeks, setWeeks] = useState(0), [first, setFirst] = useState(false), [asApp, setAsApp] = useState(true), [n, setN] = useState(0), [open, setOpen] = useState(false);
  const nav = useNavigate();
  const go = (f: () => void) => { f(); setOpen(false); nav('/walk'); };
  return <>
    <details className="pv-bar" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Preview. Nothing gets sent. <u>Options</u></summary>
      <div>
        <button onClick={() => go(() => setWeeks((w) => w + 1))}>Jump a week ahead and watch the paint wear</button>
        <button onClick={() => go(() => { setFirst(!first); setWeeks(0); setN(n + 1); })}>{first ? 'Show it after a month of walks' : 'Show the very first day'}</button>
        <button onClick={() => go(() => setAsApp(!asApp))}>{asApp ? 'Now: Android app. Switch to website' : 'Now: website. Switch to Android app'}</button>
        <button onClick={() => go(() => { setFirst(false); setWeeks(0); setAsApp(true); setN(n + 1); })}>Start over</button>
      </div>
    </details>
    <Layout><Routes>
      <Route path="/walk" element={<Walk key={n} now={TODAY + weeks * 7 * DAY} first={first} asApp={asApp} />} />
      <Route path="/" element={<Report />} />
      <Route path="*" element={<section className="pv-stop"><h1>Same as today</h1><p>This page doesn’t change, so the preview leaves it out.</p><Link className="btn btn-primary" to="/walk">Back to Walk</Link></section>} />
    </Routes></Layout>
  </>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><I18nProvider><MemoryRouter initialEntries={['/walk']}><App /></MemoryRouter></I18nProvider></StrictMode>);
