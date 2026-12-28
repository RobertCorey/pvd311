import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { track } from '../lib/analytics';
import { env } from './env';
import type { Home } from './home';
import { postcard } from './postcard';

export default function PostcardView({ home, places, sent }: { home: Home; places: number; sent: number }) {
  const { t } = useI18n();
  const [img, setImg] = useState<{ url: string; file: File } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => { if (img) URL.revokeObjectURL(img.url); }, [img]);
  const lines = [t(places === 1 ? 'storm.card.lineOne' : 'storm.card.line', { n: places }), ...(sent ? [t(sent === 1 ? 'storm.card.sentOne' : 'storm.card.sent', { n: sent })] : [])];
  const make = async () => {
    setBusy(true); track('storm_postcard');
    try {
      const b = await postcard({ title: t('storm.title'), dates: t('storm.card.dates'), lines, home, foot: 'fixmypvd.org/storm' });
      setImg({ url: URL.createObjectURL(b), file: new File([b], 'what-cheer-providence.png', { type: 'image/png' }) });
    } catch { /* no canvas: the page still has it all in words */ }
    setBusy(false);
  };
  const can = !env.preview && img && typeof navigator.canShare === 'function' && navigator.canShare({ files: [img.file] });
  return (
    <section className="storm-card" aria-labelledby="storm-card-h">
      <h2 id="storm-card-h" className="storm-h">{t('storm.card.title')}</h2>
      <p className="storm-how">{t('storm.card.body')}</p>
      {!img ? <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { void make(); }}>{t('storm.card.make')}</button> : (
        <>
          <img className="storm-card-img" src={img.url} alt={`${t('storm.title')}. ${lines.join(' ')} ${home.hood}`} />
          {can ? <button type="button" className="btn btn-primary" onClick={() => { void navigator.share({ files: [img.file] }).catch(() => {}); }}>{t('storm.card.share')}</button>
            : env.preview ? <p className="storm-small">{t('storm.card.hold')}</p> : <a className="btn btn-primary" href={img.url} download="what-cheer-providence.png">{t('storm.card.save')}</a>}
        </>
      )}
    </section>
  );
}
