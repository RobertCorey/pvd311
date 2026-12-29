import { useEffect, useRef, useState } from 'react';
import { useI18n, useT } from '../i18n';
import { env } from './env';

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

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const got = new Map<string, Promise<unknown>>();
export type Mode = 'patrol' | 'freestyle';
const clipOf = (mode: Mode, lang: string) => `${env.base}${mode}${lang === 'es' ? '-es' : ''}`;
/** The five seconds before a patrol or freestyle, into the browser's cache while they choose, so it starts at once. */
export const readyClip = (mode: Mode, lang: string) => { const src = `${clipOf(mode, lang)}.mp4`; if (!calm() && !got.has(src)) got.set(src, fetch(src).then((r) => r.blob()).catch(() => got.delete(src))); };
/** Plays it: silent, a tap anywhere skips it, and a weak signal means no clip. Never for someone who asked for less motion. */
export function Clip({ mode, onDone }: { mode: Mode; onDone: () => void }) {
  const { t, lang } = useI18n();
  const box = useRef<HTMLDialogElement>(null), video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (calm()) { onDone(); return; }
    box.current?.showModal();
    video.current?.play().catch(onDone);
    const slow = setTimeout(() => { if (!video.current?.currentTime) onDone(); }, 2500);
    const stuck = setTimeout(onDone, 9000);
    return () => { clearTimeout(slow); clearTimeout(stuck); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <dialog ref={box} className="storm-film" aria-label={t(`storm.mode.${mode === 'patrol' ? 'patrol' : 'free'}`)} onClose={onDone} onClick={onDone}>
      <video ref={video} src={`${clipOf(mode, lang)}.mp4`} poster={`${clipOf(mode, lang)}.jpg`} muted playsInline preload="auto" onEnded={onDone} onError={onDone} />
      <div><button type="button" autoFocus onClick={onDone}>{t('storm.film.skip')}</button></div>
    </dialog>
  );
}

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
