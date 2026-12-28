import { useEffect, useState } from 'react';
import type { NearbyItem } from '../api/types';
import { useT } from '../i18n';
import { shortLabel } from '../lib/categories';
import { env } from './env';
import type { Print } from './roll';

/** What goes to the city, all of it, and one button, right after they said what it is. The points come with the tap. */
export default function SendCard({ p, fresh, plus, onSend, onForm, onLater }: { p: Print; /** Photographed a moment ago. */ fresh: boolean; /** What sending it adds. */ plus: number; onSend: (address: string, words: string) => Promise<void>; /** The whole report form, to change or add something. */ onForm: () => void; onLater: () => void }) {
  const t = useT();
  const [address, setAddress] = useState<string | null>(null);
  const [near, setNear] = useState<NearbyItem | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setAddress(null); setNear(null); setBusy(false); setWords('');
    void env.address(p).then((a) => { if (live) setAddress(a); });
    void env.nearby(p).then((n) => { if (live) setNear(n[0] ?? null); }).catch(() => {});
    return () => { live = false; };
  }, [p.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [words, setWords] = useState('');
  const ask = p.what === 'unsure'; // the city can't act on "something else" without a sentence about it
  return (
    <section className="storm-send" aria-labelledby="storm-send-h">
      <h2 id="storm-send-h" className="storm-h3" tabIndex={-1}>{t('storm.send.title')}</h2>
      <div className="storm-send-what">
        <img src={p.thumb} alt={t('storm.roll.alt')} width="76" height="76" />
        <p><b>{t(`storm.what.${p.what ?? 'unsure'}`)}</b><span aria-busy={address === null}>{address ?? t('storm.send.where')}</span></p>
      </div>
      {near && <p className="storm-small" role="status">{t('storm.send.near', { what: shortLabel(near.category, t), street: near.address.replace(/,\s*Providence.*$/i, '') || t('storm.send.here') })}</p>}
      {ask && <><label className="label" htmlFor="storm-send-words">{t('storm.send.words')}</label><textarea id="storm-send-words" className="textarea" rows={2} maxLength={500} value={words} onChange={(e) => setWords(e.target.value)} /></>}
      <button type="button" className="btn btn-primary" disabled={address === null || busy || (ask && words.trim().length < 4)} onClick={() => { setBusy(true); void onSend(address!, words.trim()).catch(() => setBusy(false)); }}>{t('storm.send.go')}{plus > 0 && <small>+{plus}</small>}</button>
      <p className="storm-small">{t('storm.send.public')}</p>
      <div className="storm-links">
        {!ask && <button type="button" className="storm-x" onClick={onForm}>{t('storm.send.edit')}</button>}
        <button type="button" className="storm-x" onClick={onLater}>{t(fresh ? 'storm.back' : 'storm.send.later')}</button>
      </div>
    </section>
  );
}
