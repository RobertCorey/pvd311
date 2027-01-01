import { useState, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { PATCHES, earned, open, soFar, type Patch, type Tally } from './patchList';

const I = '#1C1838', P = '#FFF9EA', O = '#FF5B1F', T = '#25B3A0', M = '#F3B61F', K = '#FF7F9C', S = '#A9DDD6', L = '#8C7BD0', W = '#8A5A3C', H = '#E8336D';
const boot = (x: number, c: string) => <g key={x} transform={`translate(${x} 0)`}><path d="M0 24h12v18q8 1 8 8v3H0z" fill={c} /><path d="M0 48q4-4 8-1t12 1v6H0z" fill={W} /></g>;
/** Each patch's cloth and picture, in an 80 by 80 box with room for the edge. */
const ART: Record<string, [string, ReactNode]> = {
  boots: [T, <>{boot(18, O)}{boot(41, O)}</>],
  overtime: [M, <><circle cx="40" cy="41" r="19" fill={P} /><path d="M40 29v13l9 6" fill="none" /><path d="M25 20l-6 6M55 20l6 6" fill="none" /></>],
  double: [K, <><path d="M24 30h26v22q0 6-6 6H30q-6 0-6-6z" fill={P} /><path d="M50 34q11 0 11 8t-11 8" fill="none" /><path d="M31 24q-4-4 0-8M41 24q-4-4 0-8" fill="none" /><path d="M24 38h26v7H24z" fill={O} /></>],
  sit: [S, <><path d="M22 18h7v26h24v18h-6V52H29v10h-7z" fill={W} /><path d="M27 40h28v6H27z" fill={H} /></>],
  storm_drain: [L, <><rect x="18" y="38" width="44" height="20" rx="3" fill={I} /><path d="M27 43v10M36 43v10M45 43v10M54 43v10" stroke={P} fill="none" /><path d="M20 38q2-13 14-11q-1 11-14 11z" fill={O} /><path d="M35 38q0-16 14-18q3 14-14 18z" fill={M} /><path d="M46 39q4-12 16-9q-3 11-16 9z" fill={H} /></>],
  tree: [M, <><path d="M16 54L60 34l3 7-44 20z" fill={W} /><path d="M38 44l-4-18M48 39l8-15" fill="none" /><path d="M34 27q-13-2-12-13q13 1 12 13zM56 25q-3-12 8-14q4 11-8 14zM36 33q8-8 12 0q-6 6-12 0z" fill={T} /></>],
  traffic_sign: [S, <><path d="M38 40l5 24" strokeWidth="5" /><path d="M29 14l15-2 11 9 2 14-9 11-14 2-12-9-2-14z" fill={O} /><path d="M28 34l22-6" stroke={P} strokeWidth="6" /></>],
  sinkhole: [K, <><path d="M12 36h16l5 14h14l5-14h16v24H12z" fill={L} /><path d="M33 40l9-24 7 21z" fill={O} /><path d="M37 29l9-1" stroke={P} strokeWidth="4" /></>],
  storm_drain_damaged: [T, <><rect x="17" y="22" width="46" height="36" rx="4" fill={P} /><path d="M26 28v24M35 28v10M44 40v12M54 28v24" strokeWidth="6" /><path d="M31 44l8-6 5 5 8-7" stroke={H} fill="none" /></>],
  storm_property: [S, <><path d="M22 36h36v26H22z" fill={O} /><path d="M35 48h10v14H35z" fill={P} /><path d="M14 38l26-22 11 9-5 5 6 1-4 5 18 2z" fill={L} /><path d="M56 17l9-4 3 8-9 3z" fill={H} /></>],
  pothole: [O, <><path d="M12 42q26-12 56 0v18H12z" fill={L} /><path d="M24 47q8-8 18-4 12-3 15 5-7 8-17 5-12 3-16-6z" fill={I} /><path d="M41 47V17l15 6-15 7" fill={M} /></>],
  record: [P, <><rect x="22" y="17" width="36" height="46" rx="3" fill={M} /><rect x="27" y="24" width="26" height="34" fill={P} /><rect x="32" y="13" width="16" height="9" rx="2" fill={L} /><path d="M32 41l6 7 11-14" stroke={H} strokeWidth="5" fill="none" /></>],
  mile: [K, <><path d="M10 52q14-22 28-8t32-16" stroke={I} strokeWidth="13" fill="none" /><path d="M10 52q14-22 28-8t32-16" stroke={H} strokeWidth="7" fill="none" /><path d="M58 30l9-14 7 12z" fill={M} /></>],
  ten: [L, <><path d="M15 58V24l8-4v38z" fill={P} /><ellipse cx="48" cy="39" rx="16" ry="20" fill={P} /><ellipse cx="48" cy="39" rx="6" ry="10" fill={L} /><path d="M12 66q12-7 24 0t32-2" stroke={H} strokeWidth="5" fill="none" /></>],
  marathon: [M, <><path d="M12 48q12-1 18-15l14 3q6 12 22 13 5 2 4 9H13q-3-4-1-10z" fill={H} /><path d="M12 58h58v7H14z" fill={P} /><path d="M33 40l8-3M37 46l8-3" stroke={P} fill="none" /><path d="M6 30h12M4 38h10" fill="none" /><path d="M47 12l4 7 8 1-6 5 2 8-8-4-7 4 1-8-6-5 8-1z" fill={P} strokeWidth="2" /></>],
  trash_public: [T, <><path d="M24 30h32l-4 34H28z" fill={L} /><path d="M20 21l38-5 1 7-38 5z" fill={P} /><path d="M34 18l1-5 8-1 1 5" fill="none" /><path d="M34 37l1 20M40 37v20M46 37l-1 20" strokeWidth="2" fill="none" /><path d="M58 50l9-3 4 9-9 5z" fill={O} strokeWidth="2" /></>],
  street_light: [L, <><path d="M26 66V22q0-7 9-7h14" strokeWidth="6" fill="none" /><path d="M44 12h20l-3 9H46z" fill={O} /><path d="M49 28l-2 9M56 28v9M63 28l3 8" stroke={I} strokeDasharray="3 5" fill="none" /><path d="M46 46l8 8M54 46l-8 8M60 50l6 6M66 50l-6 6" stroke={M} fill="none" /></>],
  sidewalk_repair: [M, <><path d="M10 50l24-6 6 8-26 9z" fill={P} /><path d="M38 40l28-9 5 10-27 10z" fill={P} /><path d="M34 44l4-4M14 61l-1 5 27-9v-5M44 51v6l27-9v-7" fill={S} /><path d="M40 36q-4-12 2-20M40 28q-9-1-10-9 10 0 10 9zM41 23q2-8 11-8-1 9-11 8z" fill={T} /></>],
  graffiti: [S, <><path d="M30 31h20v33H30z" fill={H} /><path d="M33 22h14l3 9H30z" fill={P} /><path d="M36 14h8v8h-8z" fill={I} /><path d="M33 19l-9-5M32 15l-10 0M33 11l-8 4" stroke={O} fill="none" /><path d="M35 50q3-10 6 0t6-4" stroke={P} strokeWidth="4" fill="none" /></>],
  drains: [O, <><path d="M40 12v28" strokeWidth="6" /><path d="M31 12h18" strokeWidth="6" /><path d="M29 38h22l-3 18q-8 9-16 0z" fill={S} /><path d="M16 62q6-7 12 0 6 5 12 0 6-7 12 0 6 5 12 0" stroke={T} strokeWidth="5" fill="none" /></>],
  fixture: [T, <><path d="M14 46h52v7H14zM18 32h44v7H18z" fill={W} /><path d="M21 28v38M59 28v38" strokeWidth="5" /><path d="M34 32q-2-14 7-14 8 0 6 14z" fill={O} /><circle cx="40" cy="15" r="6" fill={P} /></>],
  soaked: [S, <><path d="M22 38q-10-1-9-9 1-7 9-7 3-10 14-9 9 1 11 9 11-2 13 7 1 9-9 9z" fill={L} /><path d="M25 46l-4 9M39 46l-5 13M53 46l-4 9" stroke={I} fill="none" /><path d="M44 40L34 55h8l-4 12 14-17h-8l5-10z" fill={M} /></>],
  back: [L, <><path d="M14 42Q17 18 40 18t26 24q-6-5-13 0-6-5-13 0-7-5-13 0-7-5-13 0z" fill={K} /><path d="M40 13v40q0 8-7 8t-6-6" fill="none" /></>],
  regular: [O, <><path d="M27 22h27l-4 41H31z" fill={P} /><path d="M29 36h23l-2 22H32z" fill={W} /><path d="M24 17h33v7H24z" fill={T} /><path d="M42 17l6-10" fill="none" /></>],
  perfect: [H, <path d="M40 13l8 17 19 3-14 13 4 19-17-9-17 9 4-19-14-13 19-3z" fill={M} />],
  captain: [M, <><path d="M22 24h36v40H22z" fill={T} /><path d="M18 17h44v8H18z" fill={P} /><path d="M22 38h36M22 51h36" /><path d="M28 28h7v7h-7zM45 28h7v7h-7zM28 41h7v7h-7zM45 41h7v7h-7zM28 54h7v7h-7z" fill={M} strokeWidth="2" /><path d="M45 54h7v10h-7z" fill={O} strokeWidth="2" /></>],
  crew25: [S, <><path d="M36 46L15 43q-6-7 2-12 0-9 9-9 4-8 11-4 8-4 11 4 9 1 8 10 7 5 1 11z" fill={P} /><path d="M36 46L23 41q0-7 5-9 4-6 9-2 6-4 9 3 5 3 4 9z" fill={M} strokeWidth="2" /><path d="M20 34l8 6M29 24l4 12M44 24l-4 12M53 33l-8 6" strokeWidth="2" fill="none" /><path d="M23 50q0-12 14-12 8 0 9-9 1-8 7-7 6 1 5 8l-2 14q-2 14-17 14-15 0-16-8z" fill={W} /><path d="M58 27l7 2-7 3z" fill={M} strokeWidth="2" /><path d="M56 32q4 4 1 9-4-1-3-7z" fill={O} strokeWidth="2" /><circle cx="53" cy="27" r="1.4" /><path d="M36 58v7M44 58v7" stroke={O} /></>],
  crew100: [O, <><path d="M20 40q-6-14 9-16 4-12 17-9 11 1 11 11 9 3 4 14z" fill={L} /><path d="M42 34L29 53h10l-5 15 18-22H42l6-12z" fill={M} /></>],
  crew250: [T, <><path d="M16 60V38h11V26h8V13h10v13h8v12h11v22z" fill={L} /><path d="M35 60V47h10v13" fill={M} /><path d="M37 21h6M32 33h16M21 45h5M54 45h5" stroke={M} /></>],
};
const EDGE = 'M40 3Q50 1 58 8T73 22T77 41T71 60T57 73T39 77T21 72T8 58T3 40T9 21T23 7T40 3Z';

export function PatchArt({ id, on = true, size = 72 }: { id: string; on?: boolean; size?: number }) {
  const [cloth, picture] = ART[id];
  return (
    <svg viewBox="-1 -1 88 88" width={size} height={size} className={`storm-patch${on ? '' : ' is-open'}`} aria-hidden="true">
      {on && <path d={EDGE} transform="translate(5 5)" fill={cloth === H ? M : H} />}
      <path d={EDGE} fill={on ? cloth : 'none'} stroke={I} strokeWidth="4" strokeDasharray={on ? undefined : '6 5'} />
      <g className="storm-patch-art" stroke={I} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" fill={I}>{picture}</g>
    </svg>
  );
}

/** How to get it, in a few words. */
export function usePatchText() {
  const { t, lang } = useI18n(), num = (n: number) => n.toLocaleString(lang === 'es' ? 'es-US' : 'en-US');
  return {
    name: (p: Patch) => t(`storm.patch.${p.id}`),
    how: (p: Patch) => (p.kind ? t('storm.patch.how.kind', { what: t(`storm.what.${p.kind}`) }) : p.of ? t(`storm.patch.how.${p.of}${p.n === 1 ? 'One' : ''}`, { n: num(p.of === 'minutes' ? p.n! / 60 : p.n!) }) : t(`storm.patch.how.${p.id}`)),
  };
}

/** The wall: the ones they have, then the next few up for grabs. The rest are one tap away. */
export default function Patches({ tally, over, list = PATCHES }: { tally: Tally; over: boolean; list?: readonly Patch[] }) {
  const { t } = useI18n(), { name, how } = usePatchText();
  const have = list.filter((p) => earned(p, tally)), rest = over ? [] : list.filter((p) => !earned(p, tally) && open(p, tally));
  const [all, setAll] = useState(false);
  // What they already found goes first, then in order, to the end of a row of three.
  const next = [...rest].sort((a, b) => Number(!!b.kind && tally.found.has(b.kind)) - Number(!!a.kind && tally.found.has(a.kind))).slice(0, 3 - (have.length % 3));
  if (over && !have.length) return null;
  const card = (p: Patch, on: boolean) => {
    const n = soFar(p, tally), half = !on && p.kind && tally.found.has(p.kind);
    return (
      <li key={p.id} className={on ? 'is-earned' : ''}>
        <PatchArt id={p.id} on={on} />
        <b>{name(p)}</b>
        <span>{half ? t('storm.patch.half') : how(p)}{!on && p.n && p.n > 1 && n > 0 ? `. ${t(p.of === 'minutes' ? 'storm.patch.sofarMin' : 'storm.patch.sofar', { n })}` : ''}</span>
      </li>
    );
  };
  return (
    <section className="storm-patches" aria-labelledby="storm-patches-h">
      <h2 id="storm-patches-h" className="storm-h">{t('storm.patch.title')}<span>{t('storm.patch.count', { n: have.length, of: list.length })}</span></h2>
      <ul>{have.map((p) => card(p, true))}{(all ? rest : next).map((p) => card(p, false))}</ul>
      {!all && rest.length > next.length && <button type="button" className="storm-x" onClick={() => setAll(true)}>{t('storm.patch.all', { of: list.length })}</button>}
    </section>
  );
}
