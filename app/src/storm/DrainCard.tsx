import { useState } from 'react';
import { useT } from '../i18n';
import type { Print } from './roll';

/** A blocked drain, before it goes to the city: can they safely clear it themselves (Rob, 2026-12-29)? Then a second photo
 *  shows it clear and nothing is sent. The question comes before any word of points. */
export default function DrainCard({ p, step, place, onYes, onNo, onAfter, onBack }: { p: Print; step: 'ask' | 'wait'; place: string; onYes: () => void; /** It goes to the city as usual. */ onNo: () => void; /** The key of what to say when the photo won't do. */ onAfter: (f: File) => Promise<string | null>; onBack: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  const after = (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setBad(null);
    void onAfter(f).catch(() => 'storm.clear.failed').then((why) => { setBad(why); setBusy(false); });
  };
  return (
    <section className="storm-send" aria-labelledby="storm-send-h">
      <h2 id="storm-send-h" className="storm-h3" tabIndex={-1}>{t(step === 'ask' ? 'storm.clear.ask' : 'storm.clear.after')}</h2>
      <div className="storm-send-what">
        <img src={p.thumb} alt={t('storm.roll.alt')} width="76" height="76" />
        <p><b>{t('storm.what.storm_drain')}</b><span>{place}</span></p>
      </div>
      <p>{t('storm.clear.safe')}</p>
      {bad && <p className="storm-msg storm-stop" role="alert">{t(bad)}</p>}
      {step === 'ask' ? <>
        <button type="button" className="btn btn-primary" onClick={onYes}>{t('storm.clear.yes')}</button>
        <button type="button" className="btn btn-secondary" onClick={onNo}>{t('storm.clear.no')}</button>
        <div className="storm-links"><button type="button" className="storm-x" onClick={onBack}>{t('storm.back')}</button></div>
      </> : <>
        <label className="btn btn-primary" aria-disabled={busy}>{t(busy ? 'storm.clear.busy' : 'storm.clear.photo')}<input type="file" accept="image/*" capture="environment" className="storm-file" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; after(f); }} /></label>
        <div className="storm-links"><button type="button" className="storm-x" disabled={busy} onClick={onNo}>{t('storm.clear.couldnt')}</button></div>
      </>}
    </section>
  );
}
