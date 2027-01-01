import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import { JUNK, type Junk } from './junk';

const I = '#1C1838', P = '#FFF9EA', O = '#FF5B1F', T = '#25B3A0', M = '#F3B61F', K = '#FF7F9C', S = '#A9DDD6', L = '#8C7BD0', W = '#8A5A3C', H = '#E8336D';
/** Each thing, in an 80 by 80 box. */
const ART: Record<Junk, ReactNode> = {
  umbrella: <><path d="M40 40V66q0 7-7 7t-6-7" fill="none" /><path d="M8 14q8 26 32 27Q64 40 72 14 62 22 55 14 48 24 40 15 32 24 25 14 18 22 8 14z" fill={H} /><path d="M25 14l15 27 15-27" fill="none" strokeWidth="2" /></>,
  mitten: <><path d="M24 50V24q0-14 14-14t14 14v10q10-8 14-1 2 5-6 11l-8 7z" fill={T} /><path d="M22 50h32v17H22z" fill={P} /><path d="M30 52v13M38 52v13M46 52v13" strokeWidth="2" /><path d="M30 28l8 7 8-7" fill="none" stroke={P} /></>,
  cone: <><path d="M12 62l56-6 2 9-57 6z" fill={O} /><path d="M24 60L43 10l7 0 8 47z" fill={O} /><path d="M36 29l17-2 2 11-23 2z" fill={P} /></>,
  lid: <><ellipse cx="40" cy="44" rx="32" ry="21" fill={L} /><ellipse cx="40" cy="41" rx="22" ry="13" fill={S} /><path d="M32 40q0-12 8-12t8 12" fill="none" strokeWidth="5" /><path d="M8 20l7 5M3 32l7 2" fill="none" /></>,
  coffee: <><path d="M45 5L41 24" strokeWidth="5" /><path d="M21 25h38l-5 47H26z" fill={P} /><path d="M23 36h34l-4 34H27z" fill={W} /><path d="M29 40l8-2 2 8-8 2zM43 45l8 2-2 8-8-2zM31 54l8 1-1 8-8-1z" fill={S} strokeWidth="2" /><path d="M18 19h44v8H18z" fill={O} /></>,
  flipflop: <><path d="M24 40Q18 10 38 9t20 26q-1 11-4 18 3 18-12 19T26 57q1-8-2-17z" fill={M} /><path d="M40 20Q30 26 28 42M40 20q12 5 13 20" fill="none" stroke={H} strokeWidth="6" /></>,
  flamingo: <><path d="M38 52l-3 22M47 52l2 22" fill="none" /><path d="M24 44q8-14 24-9 16 2 21-5 2 23-23 25-20 2-22-11z" fill={K} /><path d="M29 43Q14 32 27 22q8-8-2-11-8-1-9 7" fill="none" stroke={I} strokeWidth="10" /><path d="M29 43Q14 32 27 22q8-8-2-11-8-1-9 7" fill="none" stroke={K} strokeWidth="5" /><path d="M13 16l6 1-4 9-6-2z" fill={I} strokeWidth="2" /></>,
  hat: <><circle cx="40" cy="14" r="8" fill={P} /><path d="M14 54q-1-34 26-34t26 34z" fill={O} /><path d="M27 26l5 26M40 21v31M53 26l-5 26" strokeWidth="2" /><path d="M10 50h60v16H10z" fill={M} /></>,
  lights: <><path d="M4 22q18 26 38 8t34 6" fill="none" /><path d="M13 32q-7 13 1 17 9-3 3-16zM31 37q-6 13 2 17 8-4 3-17zM50 28q-5 14 3 17 8-5 1-18z" fill={M} /><path d="M66 32q-5 14 3 17 8-5 1-17z" fill={I} /><path d="M18 60l-3 7M36 63l0 8M56 55l4 7" fill="none" /></>,
  pizza: <><path d="M10 40l46-9 14 20-49 13z" fill={P} /><path d="M10 40L18 11l46-4-8 24z" fill={M} /><path d="M27 18l27-2-4 10-25 3z" fill={H} strokeWidth="2" /><circle cx="42" cy="48" r="4" fill={O} strokeWidth="2" /></>,
  chair: <><path d="M20 8h7l3 34h26v7l5 23h-7l-6-21H32l-6 21h-7l5-25z" fill={P} /><path d="M20 13h23l3 24H29" fill={T} /><path d="M28 21h16M29 29h16" strokeWidth="2" /></>,
  paper: <><path d="M13 19l43-7 11 47-46 9z" fill={P} /><path d="M20 27l33-6M24 47l14-3M26 55l14-3" fill="none" strokeWidth="4" /><path d="M42 40l13-2 3 14-13 2z" fill={L} strokeWidth="2" /><path d="M25 38l12-2" fill="none" /></>,
  duck: <><path d="M10 40q10 6 20 1-8-8-3-19 6-11 18-8 13 3 11 17-1 7-5 9 19 0 18 14-3 17-30 17-28 0-29-31z" fill={M} /><path d="M27 23l-15 3 3 6 12 1z" fill={O} /><circle cx="38" cy="24" r="2.5" /><path d="M36 51q9 9 21 0" fill="none" /></>,
  kite: <><path d="M44 5l22 27-26 23-19-28z" fill={L} /><path d="M44 5l-4 50M21 27l45 5" strokeWidth="2" /><path d="M40 55q-12 4-8 11t-15 9" fill="none" /><path d="M28 60l-8-2 3 8zM29 61l8 4-7 4z" fill={H} strokeWidth="2" /></>,
  feather: <><path d="M20 65Q8 30 55 7q22 34-20 55z" fill={W} /><path d="M12 74L52 18" fill="none" /><path d="M22 40l12 4M30 28l12 4M44 40l-13 8" fill="none" stroke={M} /><path d="M55 7q13 14 7 27" fill="none" stroke={P} strokeWidth="5" /></>,
  fry: <><path d="M26 71L42 8l12 3-16 63z" fill={M} /><path d="M33 65L46 15" fill="none" stroke={P} /><path d="M12 22l7 5M9 38l8 1M66 34l-8 3M69 52l-8-1" fill="none" stroke={O} /></>,
};
export const JunkArt = ({ id, size = 64 }: { id: Junk; size?: number }) => (
  <svg viewBox="0 0 80 80" width={size} height={size} className="storm-junk" aria-hidden="true"><g stroke={I} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" fill={I}>{ART[id]}</g></svg>
);

/** What this person has picked up, with a gap for each thing still out there. */
export default function Shelf({ have, title = 'storm.junk.title' }: { have: readonly Junk[]; title?: string }) {
  const { t } = useI18n();
  return (
    <section className="storm-patches storm-shelf" aria-labelledby="storm-shelf-h">
      <h2 id="storm-shelf-h" className="storm-h">{t(title)}<span>{t('storm.patch.count', { n: have.length, of: JUNK.length })}</span></h2>
      <ul>
        {have.map((id) => <li key={id}><JunkArt id={id} /><b>{t(`storm.junk.${id}`)}</b><span>{t(`storm.junk.${id}.say`)}</span></li>)}
        {JUNK.length > have.length && <li className="is-out" aria-hidden="true"><b>?</b></li>}
      </ul>
    </section>
  );
}
