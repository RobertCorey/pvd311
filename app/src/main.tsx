import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import './print-frames.css';
import './print.css';
import App from './App';
import { I18nProvider } from './i18n';
import { registerSW } from 'virtual:pwa-register';
import { initAnalytics } from './lib/analytics';

initAnalytics();

// autoUpdate: the virtual module reloads the page when a new service worker
// takes control; we also poll for updates hourly so long-lived installed PWAs
// don't sit on a stale shell.
// Never under someone who is out on a storm walk, or in its tutorial or film: it waits until they are back on the first
// screen (2026-12-28: a release would have thrown players out mid-photo).
const PLAYING = '.storm-game:is(.is-walk, .is-pick, .is-shot), .storm-cards, .storm-film';
/** Nor with something half typed: an email address, a code, a description. */
const typing = () => { const at = document.activeElement; return (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) && at.value !== ''; };
const reload = () => { if (typing() || document.querySelector(PLAYING)) setTimeout(reload, 1000); else window.location.reload(); };
registerSW({
  immediate: true,
  onNeedReload: reload,
  onRegisteredSW(_url, reg) { if (reg) setInterval(() => { void reg.update(); }, 60 * 60 * 1000); },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <I18nProvider>
        <App />
      </I18nProvider>
    </BrowserRouter>
  </StrictMode>,
);
