import { useEffect } from 'react';

/** Keeps the screen on while `on`: a phone that locks itself stops saying where it is. Not every browser can. */
export function useAwake(on: boolean): void {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null, live = true;
    // The browser lets go of it whenever the page is hidden, the camera included.
    const ask = () => { if (!document.hidden) navigator.wakeLock.request('screen').then((l) => { if (live) lock = l; else void l.release(); }).catch(() => {}); /* low battery */ };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => { live = false; document.removeEventListener('visibilitychange', ask); void lock?.release().catch(() => {}); };
  }, [on]);
}
