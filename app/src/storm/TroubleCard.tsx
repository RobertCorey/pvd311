import { useI18n } from '../i18n';
import { shortLabel } from '../lib/categories';
import type { Trouble } from './trouble';

/** The mark on the map, for the words that go with it. Drawn the same way in map.ts. */
export const TroubleMark = ({ open, size = 30 }: { open: boolean; size?: number }) => (
  <svg viewBox="0 0 30 30" width={size} height={size} aria-hidden="true"><path d="M15 2 28 15 15 28 2 15Z" fill={open ? '#F3B61F' : '#FFFAEE'} stroke="#1C1838" strokeWidth="2.4" strokeLinejoin="round" /><text x="15" y="20.6" textAnchor="middle" fontSize="16" fontWeight="800" fill="#1C1838" fontFamily="'Bricolage Grotesque', system-ui, sans-serif">{open ? '!' : '?'}</text></svg>
);

/** What the city already knows about a spot, from any distance. `here`: they stand at it. `far`: how far away it is, when the phone knows. */
export default function TroubleCard({ spot, here, far, onClose }: { spot: Trouble; here: boolean; far: string; onClose: () => void }) {
  const { t, lang } = useI18n();
  const day = (iso: string) => new Date(iso).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { month: 'long', day: 'numeric', timeZone: 'America/New_York' });
  return (
    <section className="storm-trouble" aria-labelledby="storm-trouble-h">
      <TroubleMark open={spot.open} size={38} />
      <h3 id="storm-trouble-h" tabIndex={-1}>{spot.problems.map((p) => shortLabel(p.category, t)).join(' + ')}<span>{[spot.street, far].filter(Boolean).join(' · ')}</span></h3>
      <button type="button" aria-label={t('storm.how.shut')} onClick={onClose}>×</button>
      <div>
        {spot.problems.map((p) => (
          <p key={p.id}>
            {spot.problems.length > 1 && <b>{shortLabel(p.category, t)}. </b>}
            {t(p.n > 1 ? 'storm.trouble.many' : 'storm.trouble.one', { n: p.n, date: day(p.since) })} {t(p.open ? 'storm.trouble.open' : p.note ? 'storm.trouble.wrote' : 'storm.trouble.closed')}
            {p.note && <q lang="en">{p.note}</q>}
            {' '}<a href={`/street?case=${p.id}`} target="_blank" rel="noopener">{t('storm.trouble.case')}</a>
          </p>
        ))}
        {spot.problems.some((p) => !p.open) && <p><b>{t('storm.trouble.check')}</b></p>}
        {!here && <a className="storm-trouble-go" href={`https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${spot.lat.toFixed(5)},${spot.lng.toFixed(5)}`} target="_blank" rel="noopener">{t('storm.walk.way')}</a>}
      </div>
    </section>
  );
}
