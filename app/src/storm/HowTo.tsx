import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { env } from './env';

const KEY = 'fixmypvd.storm.how';
let done1 = false; // private mode: once a visit
/** Has this phone been through it? Nobody walks before they have. */
export const howDue = () => { if (done1) return false; try { return !localStorage.getItem(KEY); } catch { return true; } };
const PAGES = [1, 2, 3, 4];
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How to play, as four pictures to swipe through: the one place the game is explained. `walk`: they are on their way out
 *  and have to finish them (Rob, 2026-12-28), so the button that starts is at the end and nowhere else; Back or Escape
 *  returns to the first screen. (The video taught check-ins, which are gone.) */
export default function HowTo({ walk, onDone }: { walk: boolean; onDone: (go: boolean) => void }) {
  const { t } = useI18n();
  const box = useRef<HTMLDialogElement>(null), list = useRef<HTMLOListElement>(null);
  const [at, setAt] = useState(0);
  useEffect(() => { box.current?.showModal(); }, []);
  const done = () => { done1 = true; try { localStorage.setItem(KEY, '1'); } catch { /* private mode */ } onDone(walk); };
  const last = at === PAGES.length - 1;
  const next = () => { const ol = list.current; if (last) done(); else ol?.scrollTo({ left: (at + 1) * ol.clientWidth, behavior: calm() ? 'auto' : 'smooth' }); };
  const finish = t(walk ? 'storm.game.roam' : 'storm.how.close');
  return (
    <dialog ref={box} className="storm-cards is-slides" aria-label={t('storm.howto')} onClose={() => onDone(false)}>
      <ol ref={list} tabIndex={0} aria-label={t('storm.howto')} onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}>
        {PAGES.map((n) => <li key={n}><img src={`${env.base}how${n}.webp`} alt="" width="720" height="600" /><p>{t(`storm.how.${n}`)}</p></li>)}
      </ol>
      <div className="storm-cards-dots" aria-hidden="true">{PAGES.map((n, i) => <i key={n} className={i === at ? 'on' : ''} />)}</div>
      <button type="button" className="btn btn-primary" autoFocus onClick={next}>{last ? finish : t('storm.how.next')}</button>
      {!walk && <div className="storm-links"><button type="button" className="storm-x" onClick={() => box.current?.close()}>{t('storm.how.shut')}</button></div>}
    </dialog>
  );
}
