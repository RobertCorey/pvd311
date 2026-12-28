import CategoryIcon from '../components/CategoryIcon';
import { useT } from '../i18n';
import { STORM_KINDS } from '@shared/storm';

/** What to look for besides clear drains, and which of it they have found. A photo fills a square; the city having the
 *  report finishes it. */
export default function Spotted({ found, city }: { found: ReadonlyMap<string, number>; city: ReadonlySet<string> }) {
  const t = useT(), n = STORM_KINDS.filter((k) => found.has(k)).length;
  return (
    <section className="storm-spotted" aria-labelledby="storm-spotted-h">
      <h2 id="storm-spotted-h" className="storm-h">{t('storm.spotted.title')}{n > 0 && <span>{t('storm.spotted.count', { n, of: STORM_KINDS.length })}</span>}</h2>
      <p className="storm-how">{t('storm.spotted.body')}</p>
      <ul>
        {STORM_KINDS.map((k) => (
          <li key={k} className={city.has(k) ? 'is-sent' : found.has(k) ? 'is-found' : ''}>
            <CategoryIcon k={k === 'storm_drain_damaged' ? 'storm_drain' : k} size={30} />
            <b>{t(`storm.what.${k}`)}</b>
            <span>{city.has(k) ? t('storm.spotted.city') : found.has(k) ? t('storm.spotted.found') : t('storm.spotted.worth')}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
