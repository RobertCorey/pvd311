import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BRAND } from '../brand';
import { useI18n } from '../i18n';
import { getStats } from '../api/client';
import { getCrew } from '../storm/env';
import { usePatchText } from '../storm/Patches';
import { PROBLEM_POINTS } from '@shared/stormPoints';
import { PATCHES } from '../storm/patchList';
import './Prose.css';
import './Media.css';

/** /media: what a reporter can quote, check and download. Every count is read live from the API and labeled so (Rob,
 *  2026-12-31): none is ever written here, and when the API doesn't answer the page says so. No places and nothing about players: with a few people
 *  out, any detail points at someone (docs/api.md, GET /api/storm/crew). */
interface Live { at: string; filed: number; people: number; sent: number }
const FACTS = ['cost', 'where', 'who', 'start', 'lang', 'public', 'ai', 'code'] as const;
const STORM_FACTS = ['when', 'patrol', 'free', 'points', 'place'] as const;
const RIGHT = ['fix', 'city', 'resolved', 'corners', 'cast', 'emergency'] as const;
const SCREENS = ['home', 'form', 'tracking', 'map', 'storm-home', 'storm-routes', 'storm-patrol', 'storm-found'] as const;
const FILMS = [
  { id: 'film', file: 'film.mp4', poster: 'film.jpg', w: 720, h: 1280 },
  { id: 'howto', file: 'howto.mp4', poster: 'howto.jpg', w: 720, h: 900 },
] as const;
const ART = [
  { id: 'crew', src: '/media/storm-crew.jpg', preview: '/storm/crew.webp', wide: true },
  { id: 'logo', src: '/media/logo.png' },
  { id: 'logoLight', src: '/media/logo-light.png', dark: true },
  { id: 'mark', src: '/media/mark.png' },
  { id: 'turkey', src: '/media/turkey.png', preview: '/art/turkey.svg' },
] as const;

/** Two the game explains elsewhere, so its own few words aren't enough here. */
const HOW = new Set(['storm_drain', 'captain']);
/** The pictures are the game's own patches (storm/Patches.tsx PatchArt), printed at 1000 px. Redo them when a patch changes. */
const badge = (id: string) => `/media/badge-${id.replaceAll('_', '-')}`;

function Copy({ text }: { text: string }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-secondary media-copy" onClick={() => { void navigator.clipboard?.writeText(text).then(() => setDone(true), () => {}); }}>
      <span aria-live="polite">{t(done ? 'media.copied' : 'media.copy')}</span>
    </button>
  );
}

export default function Media() {
  const { t, lang } = useI18n();
  const patch = usePatchText();
  const [n, setN] = useState<Live | 'failed' | null>(null);
  useEffect(() => {
    let on = true;
    void Promise.all([getStats(), getCrew().catch(() => null)]).then(([s, c]) => {
      if (on) setN(s && c ? { at: new Date().toISOString(), filed: s.filed, people: c.people, sent: c.sent } : 'failed');
    });
    return () => { on = false; };
  }, []);
  const live = n && n !== 'failed' ? n : null;
  const at = live && new Date(live.at).toLocaleString(lang === 'es' ? 'es-US' : 'en-US', { timeZone: 'America/New_York', dateStyle: 'long', timeStyle: 'short' });
  const save = (href: string, name: string) => <a className="media-save" href={href} download aria-label={`${t('media.save')}: ${name}`}>{t('media.save')}</a>;

  return (
    <article className="prose section media" aria-labelledby="media-title">
      <h1 id="media-title">{t('media.title')}</h1>
      <p className="lede">{t('media.lede')}</p>
      <p>{t('media.contact')} <a href={`mailto:${BRAND.contactEmail}`}>{BRAND.contactEmail}</a></p>

      <h2>{t('media.short.h')}</h2>
      {(['app', 'storm'] as const).map((k) => (
        <section key={k} className="card media-short">
          <h3>{t(`media.short.${k}.h`)}</h3>
          <p>{t(`media.short.${k}.b`)}</p>
          <Copy text={t(`media.short.${k}.b`)} />
        </section>
      ))}

      <h2>{t('media.numbers.h')}</h2>
      {n === 'failed' ? <p role="status">{t('media.numbers.failed')}</p> : <>
        <dl className="media-numbers" aria-busy={!live}>
          {(['filed', 'sent', 'people'] as const).map((k) => <div key={k}><dt>{t(`media.numbers.${k}`)}</dt><dd>{live ? live[k].toLocaleString(lang) : '…'}</dd></div>)}
        </dl>
        <p className="lede">{live ? t('media.numbers.source', { at: at! }) : t('media.numbers.loading')}</p>
      </>}
      <p>{t('media.numbers.city')} <Link to="/week">{t('week.title')}</Link></p>

      <h2>{t('media.facts.h')}</h2>
      <dl className="media-facts">
        {FACTS.map((k) => <div key={k}><dt>{t(`media.fact.${k}.t`)}</dt><dd>{t(`media.fact.${k}.b`)}{k === 'code' && <> <a href="https://github.com/RobertCorey/pvd311" target="_blank" rel="noopener">github.com/RobertCorey/pvd311</a></>}</dd></div>)}
      </dl>

      <h2>{t('media.storm.h')}</h2>
      <dl className="media-facts">
        {STORM_FACTS.map((k) => <div key={k}><dt>{t(`media.storm.${k}.t`)}</dt><dd>{t(`media.storm.${k}.b`, { n: PROBLEM_POINTS })}</dd></div>)}
      </dl>
      <p><Link to="/storm">{t('media.storm.play')}</Link></p>

      <h2>{t('media.right.h')}</h2>
      <ul>{RIGHT.map((k) => <li key={k}>{t(`media.right.${k}`)}</li>)}</ul>

      <h2>{t('media.films.h')}</h2>
      <p className="lede">{t('media.films.note')}</p>
      <div className="media-grid">
        {FILMS.map((f) => (
          <figure key={f.id}>
            <video controls playsInline preload="none" poster={`/storm/${f.poster}`} width={f.w} height={f.h} src={`/storm/${f.file}`} aria-label={t(`media.films.${f.id}`)} />
            <figcaption>{t(`media.films.${f.id}`)} {save(`/storm/${f.file}`, t(`media.films.${f.id}`))}</figcaption>
          </figure>
        ))}
      </div>

      <h2>{t('media.screens.h')}</h2>
      <p className="lede">{t('media.screens.note')}</p>
      <div className="media-grid">
        {SCREENS.map((s) => (
          <figure key={s}>
            <img src={`/media/thumb-${s}.webp`} width={390} height={844} loading="lazy" alt="" />
            <figcaption>{t(`media.screen.${s}`)} {save(`/media/screen-${s}.png`, t(`media.screen.${s}`))}</figcaption>
          </figure>
        ))}
      </div>

      <h2>{t('media.badges.h')}</h2>
      <p className="lede">{t('media.badges.note')}</p>
      <p>{t('media.badges.all', { n: PATCHES.length })} {save('/media/badges-all.png', t('media.badges.all', { n: PATCHES.length }))}</p>
      <div className="media-grid media-badges">
        {PATCHES.map((p) => (
          <figure key={p.id}>
            <img src={`${badge(p.id)}.webp`} width={216} height={216} loading="lazy" alt="" />
            <figcaption><b>{patch.name(p)}</b> {HOW.has(p.id) ? t(`media.badges.${p.id}`) : patch.how(p)} {save(`${badge(p.id)}.png`, patch.name(p))}</figcaption>
          </figure>
        ))}
      </div>

      <h2>{t('media.art.h')}</h2>
      <p className="lede">{t('media.art.note')}</p>
      <div className="media-grid">
        {ART.map((a) => (
          <figure key={a.id} className={'wide' in a ? 'is-wide' : undefined}>
            <img className={`media-art${'dark' in a ? ' is-dark' : ''}`} src={'preview' in a ? a.preview : a.src} loading="lazy" alt="" />
            <figcaption>{t(`media.art.${a.id}`)} {save(a.src, t(`media.art.${a.id}`))}</figcaption>
          </figure>
        ))}
      </div>
    </article>
  );
}
