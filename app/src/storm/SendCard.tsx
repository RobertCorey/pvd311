import { useEffect, useState } from 'react';
import type { NearbyItem } from '../api/types';
import { useT } from '../i18n';
import { shortLabel } from '../lib/categories';
import { env } from './env';
import type { Print } from './roll';

/** What goes to the city, all of it, and one button: right after the find, while they still stand there. */
export default function SendCard({ p, onSend, onForm, onLater }: { p: Print; onSend: (address: string) => Promise<void>; /** The whole report form, to change or add something. */ onForm: () => void; onLater: () => void }) {
  const t = useT();
  const [address, setAddress] = useState<string | null>(null);
  const [near, setNear] = useState<NearbyItem | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setAddress(null); setNear(null); setBusy(false);
    void env.address(p).then((a) => { if (live) setAddress(a); });
    void env.nearby(p).then((n) => { if (live) setNear(n[0] ?? null); }).catch(() => {});
    return () => { live = false; };
  }, [p.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = p.what === 'unsure'; // the city can't act on "something else" without a sentence about it
  return (
    <section className="storm-send" aria-labelledby="storm-send-h">
      <h2 id="storm-send-h" className="storm-h3" tabIndex={-1}>{t('storm.send.title')}</h2>
      <div className="storm-send-what">
        <img src={p.thumb} alt={t('storm.roll.alt')} width="76" height="76" />
        <p><b>{t(`storm.what.${p.what ?? 'unsure'}`)}</b><span aria-busy={address === null}>{address ?? t('storm.send.where')}</span></p>
      </div>
      {near && <p className="storm-small" role="status">{t('storm.send.near', { what: shortLabel(near.category, t), street: near.address.replace(/,\s*Providence.*$/i, '') || t('storm.send.here') })}</p>}
      {words
        ? <button type="button" className="btn btn-primary" onClick={onForm}>{t('storm.send.words')}</button>
        : <button type="button" className="btn btn-primary" disabled={address === null || busy} onClick={() => { setBusy(true); void onSend(address!).catch(() => setBusy(false)); }}>{t('storm.send.go')}<small>{t('storm.send.ten')}</small></button>}
      {!words && <p className="storm-small">{t('storm.send.public')}</p>}
      <div className="storm-links">
        {!words && <button type="button" className="storm-x" onClick={onForm}>{t('storm.send.edit')}</button>}
        <button type="button" className="storm-x" onClick={onLater}>{t('storm.send.later')}</button>
      </div>
    </section>
  );
}
