import { useEffect } from 'react';
import { useT } from '../i18n';
import { track } from '../lib/analytics';
import { covered, type Home } from './home';
import { Stamp } from './Passport';

/** What this roll added to the neighborhood's stamp, printing as you look. */
export default function NewStamps({ home, from }: { home: Home; from: number }) {
  const t = useT(), done = covered(home) && from < home.of;
  useEffect(() => { track('storm_stamp', { category: done ? 'full' : 'part' }); }, [done]);
  return (
    <section className="storm-new" aria-labelledby="storm-new-h">
      <h2 id="storm-new-h" className="storm-h">{t(done ? 'storm.new.full' : home.n - from === 1 ? 'storm.new.one' : 'storm.new.many', { n: home.n - from, hood: home.hood })}</h2>
      <Stamp home={home} from={from} />
    </section>
  );
}
