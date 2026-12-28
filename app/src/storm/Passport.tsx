import { useState } from 'react';
import { useI18n } from '../i18n';
import { NEIGHBORHOOD_NAMES } from '../lib/neighborhoods';
import { STAMPS } from './stamps';

/** One stamp. Every drawing is ours (stamps.ts), never anyone's input. */
export function Stamp({ hood, earned, fact }: { hood: string; earned: boolean; fact?: boolean }) {
  const { lang, t } = useI18n();
  const s = STAMPS[hood], l = lang === 'es' ? 'es' : 'en';
  return (
    <figure className={`storm-stamp${earned ? ' is-earned' : ''}`}>
      <div className="storm-stamp-paper"><svg viewBox="0 0 120 96" aria-hidden="true" dangerouslySetInnerHTML={{ __html: s.svg }} /></div>
      <figcaption><b>{hood}</b>{fact ? <><span>{s.place[l]}</span><span className="storm-stamp-fact">{s.fact[l]}</span></> : <span className="storm-vh">{t(earned ? 'storm.pass.have' : 'storm.pass.not')}</span>}</figcaption>
    </figure>
  );
}

export default function Passport({ hoods, days, dayList, over }: { hoods: ReadonlySet<string>; days: ReadonlySet<string>; dayList: readonly string[]; over: boolean }) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const name = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00-05:00`).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { ...o, timeZone: 'America/New_York' });
  const order = [...NEIGHBORHOOD_NAMES].sort((a, b) => Number(hoods.has(b)) - Number(hoods.has(a)) || a.localeCompare(b));
  return (
    <section className="storm-pass" aria-labelledby="storm-pass-h">
      <h2 id="storm-pass-h" className="storm-h">{t('storm.pass.title')}</h2>
      {!over && <p className="storm-how">{t('storm.pass.body')}</p>}
      <ul className="storm-days" aria-label={t('storm.days.label')}>
        {dayList.map((d) => (
          <li key={d} className={days.has(d) ? 'is-earned' : ''}><span>{name(d, { weekday: 'short' })}</span><b>{name(d, { day: 'numeric' })}</b><span className="storm-vh">{t(days.has(d) ? 'storm.pass.have' : 'storm.pass.not')}</span></li>
        ))}
      </ul>
      <ul className="storm-stamps">
        {(all ? order : order.slice(0, hoods.size + 3 - (hoods.size % 3))).map((h) => (
          <li key={h}><button type="button" aria-expanded={open === h} onClick={() => setOpen(open === h ? null : h)}><Stamp hood={h} earned={hoods.has(h)} fact={open === h} /></button></li>
        ))}
      </ul>
      {!all && hoods.size < 23 && <button type="button" className="btn btn-ghost" onClick={() => setAll(true)}>{t('storm.pass.all', { n: order.length })}</button>}
    </section>
  );
}
