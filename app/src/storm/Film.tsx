import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';

const KEY = 'fixmypvd.storm.film';
const saw = () => { try { localStorage.setItem(KEY, '1'); } catch { /* private mode */ } };
const seen = () => { try { return !!localStorage.getItem(KEY); } catch { return true; } }; // can't remember it: don't play it on every visit
/** Links from places where they already saw it: the opening email, and the Reddit post that is the film itself. */
const SAW = ['storm_open', 'reddit_storm', 'reddit_open'];
/** Should the film open by itself? Once per phone, and never for someone who asked for less motion. */
export const filmDue = () => {
  if (SAW.includes(new URLSearchParams(location.search).get('utm_source') ?? '')) saw(); // so it doesn't start on their next visit either
  return !seen() && !matchMedia('(prefers-reduced-motion: reduce)').matches;
};

/** The opening film, over the whole screen until it ends or is skipped. If it can't play, it gets out of the way. */
export default function Film({ src, poster, onDone }: { src: string; poster: string; onDone: () => void }) {
  const t = useT();
  const box = useRef<HTMLDialogElement>(null), video = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true); // browsers only start a film by themselves without sound
  useEffect(() => {
    saw();
    box.current?.showModal();
    video.current?.play().catch(onDone);
    const slow = setTimeout(() => { if (!video.current?.currentTime) onDone(); }, 6000); // a weak signal: the game matters more
    return () => clearTimeout(slow);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <dialog ref={box} className="storm-film" aria-label={t('storm.film.label')} onClose={onDone}>
      <video ref={video} src={src} poster={poster} muted={muted} playsInline preload="auto" onEnded={onDone} onError={onDone} />
      <div>
        <button type="button" onClick={() => setMuted((m) => !m)}>{t(muted ? 'storm.film.sound' : 'storm.film.mute')}</button>
        <button type="button" autoFocus onClick={onDone}>{t('storm.film.skip')}</button>
      </div>
    </dialog>
  );
}
