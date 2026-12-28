import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { env } from './env';

const KEY = 'fixmypvd.storm.how';
/** Should the pictures come before the walk? Once per phone. */
export const howDue = () => { try { return !localStorage.getItem(KEY); } catch { return false; } };
const PAGES = [1, 2, 3, 4];

/** How to play, in four pictures to swipe through: the one place the game is explained. `walk`: they are on their way out,
 *  so the last button (and Skip) starts the walk; closing it with Back or Escape does not. */
export default function HowTo({ walk, onVideo, onDone }: { walk: boolean; onVideo: () => void; onDone: (go: boolean) => void }) {
  const { t, lang } = useI18n();
  const box = useRef<HTMLDialogElement>(null), list = useRef<HTMLOListElement>(null);
  const [at, setAt] = useState(0);
  useEffect(() => { box.current?.showModal(); }, []);
  const done = () => { try { localStorage.setItem(KEY, '1'); } catch { /* private mode */ } onDone(walk); };
  const last = at === PAGES.length - 1;
  const next = () => { const ol = list.current; if (last) done(); else ol?.scrollTo({ left: (at + 1) * ol.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
  return (
    <dialog ref={box} className="storm-cards" aria-label={t('storm.howto')} onClose={() => onDone(false)}>
      <ol ref={list} tabIndex={0} aria-label={t('storm.howto')} onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}>
        {PAGES.map((n) => <li key={n}><img src={`${env.base}how${n}.webp`} alt="" width="720" height="600" /><p>{t(`storm.how.${n}`)}</p></li>)}
      </ol>
      <div className="storm-cards-dots" aria-hidden="true">{PAGES.map((n, i) => <i key={n} className={i === at ? 'on' : ''} />)}</div>
      <button type="button" className="btn btn-primary" autoFocus onClick={next}>{t(!last ? 'storm.how.next' : walk ? 'storm.game.roam' : 'storm.how.close')}</button>
      <div className="storm-links">
        {lang !== 'es' && <button type="button" className="storm-x" onClick={onVideo}>{t('storm.how.video')}</button>}
        {!last && <button type="button" className="storm-x" onClick={done}>{t('storm.film.skip')}</button>}
      </div>
    </dialog>
  );
}
