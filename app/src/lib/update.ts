/**
 * A new release on a page that is already open. The service worker asks the network for the page itself (src/sw.ts), so a
 * page that just opened is nearly always the new one and nothing happens. One that still runs an older version reloads,
 * but never in sight: on 2026-12-28 every returning visitor saw the page draw twice after each release.
 */
import { registerSW } from 'virtual:pwa-register';

/** Out on a walk (the camera hides the page too), in its tutorial or film, or filling in a report. */
const BUSY = '.storm-game:is(.is-walk, .is-pick, .is-shot), .walk:is(.is-plan, .is-out), .storm-cards, .storm-film, #address';
const own = () => document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute('src');

async function current(): Promise<boolean> {
  const src = own();
  try { return !src || (await (await fetch('/index.html')).text()).includes(src); } catch { return true; } // no network: nothing newer to load
}
/** Half an email address or a description, with the cursor still in it. */
const typing = () => { const el = document.activeElement; return (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !!el.value; };
const busy = () => !!document.querySelector(BUSY) || typing();
const quietly = () => { if (document.hidden && !busy()) location.reload(); };

export function keepCurrent(): void {
  registerSW({
    immediate: true,
    onNeedReload() { void current().then((ok) => { if (ok) return; quietly(); document.addEventListener('visibilitychange', quietly); }); },
    onRegisteredSW(_url, reg) { if (reg) setInterval(() => { void reg.update(); }, 60 * 60 * 1000); }, // long-lived installed apps
  });
  // A screen of the old version that is gone from the server: the new version has it. Once, so it can't loop.
  window.addEventListener('vite:preloadError', () => {
    if (!navigator.onLine || busy()) return;
    try { const k = 'fixmypvd.reloaded', last = Number(sessionStorage.getItem(k)); if (Date.now() - last < 60_000) return; sessionStorage.setItem(k, String(Date.now())); } catch { return; }
    location.reload();
  });
}
