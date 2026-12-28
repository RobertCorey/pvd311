import { useEffect } from 'react';
import { useT } from '../i18n';
import { track } from '../lib/analytics';
import { Stamp } from './Passport';

/** The stamps this roll earned, big, with what each picture shows. */
export default function NewStamps({ hoods }: { hoods: readonly string[] }) {
  const t = useT();
  useEffect(() => { track('storm_stamp', { category: String(hoods.length) }); }, [hoods.length]);
  return (
    <section className="storm-new" aria-labelledby="storm-new-h">
      <h2 id="storm-new-h" className="storm-h">{t(hoods.length === 1 ? 'storm.new.one' : 'storm.new.many')}</h2>
      <ul>{hoods.map((h, i) => <li key={h} style={{ animationDelay: `${i * 160}ms` }}><Stamp hood={h} earned fact /></li>)}</ul>
    </section>
  );
}
