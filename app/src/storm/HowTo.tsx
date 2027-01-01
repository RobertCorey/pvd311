import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { env } from './env';

const KEY = 'fixmypvd.storm.how';
let done1 = false; // private mode: once a visit
/** Has this phone been through it? Nobody walks before they have. */
export const howDue = () => { if (done1) return false; try { return !localStorage.getItem(KEY); } catch { return true; } };
/** The how-to-play video, silent, with English words on it. */
export const HOW_TO = { src: 'howto.mp4', poster: 'howto.jpg' };
const PAGES = [1, 2, 3, 4];
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How to play, as a video or as four pictures to swipe through: the one place the game is explained. `walk`: they are on
 *  their way out and have to finish one of the two (Rob, 2026-12-28), so the button that starts the walk is at the end of
 *  both and nowhere else; Back or Escape returns to the first screen. */
export default function HowTo({ walk, pages, onDone }: { walk: boolean; /** Other pictures, and the keys of their words: then there is no video. */ pages?: readonly (readonly [string, string])[]; onDone: (go: boolean) => void }) {
  const { t, lang } = useI18n(), cards = pages ?? PAGES.map((n) => [`how${n}.webp`, `storm.how.${n}`] as const);
  const box = useRef<HTMLDialogElement>(null), list = useRef<HTMLOListElement>(null), video = useRef<HTMLVideoElement>(null);
  const [way, setWay] = useState<'ask' | 'video' | 'slides'>(pages || lang === 'es' ? 'slides' : 'ask');
  const [at, setAt] = useState(0);
  const [ended, setEnded] = useState(false);
  useEffect(() => { box.current?.showModal(); }, []);
  useEffect(() => {
    if (way !== 'video') return;
    const slides = () => setWay('slides'); // a weak signal, or a phone that won't play it
    video.current?.play().catch(slides);
    const slow = setTimeout(() => { if (!video.current?.currentTime) slides(); }, 8000);
    return () => clearTimeout(slow);
  }, [way]);
  const done = () => { if (!pages) { done1 = true; try { localStorage.setItem(KEY, '1'); } catch { /* private mode */ } } onDone(walk); };
  const last = at === cards.length - 1;
  /** The card they are on, or on their way to: a second tap while it slides counts too. */
  const to = useRef(0), rest = useRef(0);
  const next = () => { const ol = list.current; if (last) { done(); return; } to.current = Math.min(to.current + 1, cards.length - 1); ol?.scrollTo({ left: to.current * ol.clientWidth, behavior: calm() ? 'auto' : 'smooth' }); };
  const finish = t(walk ? 'storm.game.roam' : 'storm.how.close');
  return (
    <dialog ref={box} className={`storm-cards is-${way}`} aria-label={t('storm.howto')} onClose={() => onDone(false)}>
      {way === 'ask' && (
        <>
          <img src={`${env.base}${HOW_TO.poster}`} alt="" width="720" height="900" />
          <h2>{t('storm.how.ask')}</h2>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => setWay('slides')}>{t('storm.how.slides')}</button>
          <button type="button" className="btn btn-secondary" onClick={() => setWay('video')}>{t('storm.how.video')}</button>
        </>
      )}
      {way === 'video' && (
        <>
          <video ref={video} src={env.base + HOW_TO.src} poster={env.base + HOW_TO.poster} aria-label={t('storm.howto')} width="720" height="900" muted playsInline preload="auto" onEnded={() => setEnded(true)} onError={() => setWay('slides')} />
          {ended ? <button type="button" className="btn btn-primary" autoFocus onClick={done}>{finish}</button>
            : <div className="storm-links"><button type="button" className="storm-x" onClick={() => setWay('slides')}>{t('storm.how.instead')}</button></div>}
        </>
      )}
      {way === 'slides' && (
        <>
          <ol ref={list} tabIndex={0} aria-label={t('storm.howto')} onScroll={(e) => { const n = Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)); setAt(n); clearTimeout(rest.current); rest.current = window.setTimeout(() => { to.current = n; }, 150); }}>
            {cards.map(([src, words]) => <li key={src}><img src={env.base + src} alt="" width="720" height="600" /><p>{t(words)}</p></li>)}
          </ol>
          <div className="storm-cards-dots" aria-hidden="true">{cards.map(([src], i) => <i key={src} className={i === at ? 'on' : ''} />)}</div>
          <button type="button" className="btn btn-primary" autoFocus onClick={next}>{last ? finish : t('storm.how.next')}</button>
        </>
      )}
      {!walk && <div className="storm-links"><button type="button" className="storm-x" onClick={() => box.current?.close()}>{t('storm.how.shut')}</button></div>}
    </dialog>
  );
}
