import { useI18n } from '../i18n';
import { STAMPS } from './stamps';
import { covered, printed, type Home } from './home';

/** The stamp of the neighborhood someone covers, printed piece by piece. The drawing is ours (stamps.ts), never anyone's input.
 *  `from` is how many places it had before: what is new since then prints now. */
export function Stamp({ home, from }: { home: Home; from?: number }) {
  const { lang, t } = useI18n();
  const s = STAMPS[home.hood], l = lang === 'es' ? 'es' : 'en', now = printed(home.n, home.of), was = printed(from ?? home.n, home.of), full = covered(home);
  if (!s) return null;
  return (
    <figure className="storm-stamp">
      <div className="storm-stamp-paper">
        <svg viewBox="0 0 120 96" aria-hidden="true">
          <g dangerouslySetInnerHTML={{ __html: s.svg }} />
          {now.map((on, i) => (on && was[i] ? null : <rect key={i} className={on ? 'is-new' : ''} style={on ? { animationDelay: `${300 + 140 * now.slice(0, i).filter((x, k) => x && !was[k]).length}ms` } : undefined} x={(i % 4) * 30} y={Math.floor(i / 4) * 32} width="30" height="32" />))}
        </svg>
      </div>
      <figcaption>
        <b>{home.hood}</b>
        <span>{full ? t('storm.hood.full', { n: home.n }) : t('storm.hood.count', { n: home.n, of: home.of })}</span>
        <span className="storm-stamp-fact">{s.place[l]}. {full && s.fact[l]}</span>
      </figcaption>
    </figure>
  );
}

export default function Passport({ home, days, dayList, over }: { home: Home | null; days: ReadonlySet<string>; dayList: readonly string[]; over: boolean }) {
  const { t, lang } = useI18n();
  const name = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00-05:00`).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { ...o, timeZone: 'America/New_York' });
  return (
    <section className="storm-pass" aria-labelledby="storm-pass-h">
      <h2 id="storm-pass-h" className="storm-h">{t('storm.pass.title')}</h2>
      {!over && <p className="storm-how">{t('storm.pass.body')}</p>}
      {home && <Stamp home={home} />}
      {days.size > 0 && <ul className="storm-days" aria-label={t('storm.days.label')}>
        {dayList.map((d) => (
          <li key={d} className={days.has(d) ? 'is-earned' : ''}><span>{name(d, { weekday: 'short' })}</span><b>{name(d, { day: 'numeric' })}</b><span className="storm-vh">{t(days.has(d) ? 'storm.pass.have' : 'storm.pass.not')}</span></li>
        ))}
      </ul>}
    </section>
  );
}
