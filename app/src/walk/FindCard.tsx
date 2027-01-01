/** One thing found on a walk: a photo, what it is, then the city or (a blocked drain) their own foot. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { NearbyItem } from '../api/types';
import { ApiError } from '../api/types';
import CategoryIcon from '../components/CategoryIcon';
import { useT } from '../i18n';
import { ensureGuest } from '../lib/auth';
import { shortLabel } from '../lib/categories';
import { track } from '../lib/analytics';
import { env, type Fix } from '../storm/env';
import { develop, type Print } from '../storm/roll';
import { etDay, samePhoto } from '@shared/stormPoints';
import { metres, type At } from './paint';
import { sendDrain, type Found, type Mine } from './store';

/** What a photo can be, and what the city reads when nobody writes more. */
const SAYS: [string, string][] = [['pothole', 'Pothole.'], ['trash_public', 'Trash on the street.'], ['storm_drain', 'Blocked storm drain.'], ['street_light', 'Street light out.'], ['traffic_sign', 'Damaged street sign.'], ['sidewalk_repair', 'Broken sidewalk.'], ['graffiti', 'Graffiti.'], ['unsure', '']];
export const useKind = () => { const t = useT(); return (k: string) => (k === 'unsure' ? t('walk.else') : shortLabel(k, t)); };
/** The after photo has to be taken this close to the first (m): a phone can be off both times. */
const SAME_DRAIN = 80;
interface Shot { id: string; photo: Blob; thumb: string; dhash: string | null; at: At }

export default function FindCard({ file, last, hashes, placeAt, onRetake, onCancel, onFound }: {
  file: File; /** The walk's last place, for when asking again fails. */ last: () => Fix | null; /** Photos this walk already used. */ hashes: string[];
  placeAt: (at: At) => { name: string; near: boolean }; /** Why the photo won't do. */ onRetake: (why: string) => void; onCancel: () => void;
  onFound: (f: Found, mine?: Mine) => void;
}) {
  const t = useT(), kind = useKind();
  const [shot, setShot] = useState<Shot | null>(null);
  const [step, setStep] = useState<'what' | 'who' | 'after' | 'send'>('what');
  const [what, setWhat] = useState('');
  const [bad, setBad] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [near, setNear] = useState<NearbyItem | null>(null);
  const [words, setWords] = useState('');
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus({ preventScroll: true }); }, [step, shot]);

  /** Where they stand now; failing that, where the walk last was. */
  const here = async (): Promise<At | null> => {
    const now = await env.locate().catch(() => null), l = last(), f = now ?? (l && env.now() - l.t < 180_000 ? l : null);
    return f && [f.lat, f.lng];
  };
  useEffect(() => {
    let live = true;
    void Promise.all([develop(file), here()]).then(([s, at]) => {
      if (!live) return;
      if (!s) onRetake('walk.photo.bad');
      else if (!at) onRetake('walk.photo.lost');
      else if (hashes.some((h) => samePhoto(h, s.dhash))) onRetake('walk.photo.same');
      else { if (s.dhash) hashes.push(s.dhash); setShot({ ...s, at }); }
    });
    return () => { live = false; };
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps

  const place = useMemo(() => shot && placeAt(shot.at), [shot, placeAt]);
  const placeName = place ? (place.near ? t('walk.near', { place: place.name }) : place.name) : '';
  const print = (k: string): Print => ({ id: shot!.id, thumb: shot!.thumb, day: etDay(env.now()), lat: shot!.at[0], lng: shot!.at[1], corner: null, place: place!.name, near: place!.near, hood: null, kind: 'problem', what: k, dhash: shot!.dhash, state: 'todo' });
  const found = (how: Found['how']): Found => ({ id: shot!.id, what, at: shot!.at, place: placeName, how, day: etDay(env.now()), thumb: shot!.thumb });

  useEffect(() => {
    if (step !== 'send' || !shot) return;
    let live = true;
    void env.address(print(what)).then((a) => { if (live) setAddress(a); });
    void env.nearby(print(what)).then((n) => { if (live) setNear(n[0] ?? null); }).catch(() => {});
    return () => { live = false; };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (k: string) => { setWhat(k); setStep(k === 'storm_drain' ? 'who' : 'send'); };
  const toCity = () => { setBad(null); setStep('send'); };
  const send = async () => {
    setBusy(true); setBad(null);
    try { await env.send(print(what), shot!.photo, address!, words.trim() || SAYS.find(([k]) => k === what)![1]); } catch { setBad('walk.send.failed'); setBusy(false); return; }
    track('report_submitted', { category: what, has_photo: true, queued: true });
    onFound(found('sent'));
  };
  const after = async (f: File | undefined) => {
    if (!f || !shot) return;
    setBusy(true); setBad(null);
    const why = await (async () => {
      const [s, at] = await Promise.all([develop(f), here()]);
      if (!s) return 'walk.photo.bad';
      if (!at) return 'walk.photo.lost';
      if (metres(at, shot.at) > SAME_DRAIN) return 'walk.after.far';
      if (samePhoto(s.dhash, shot.dhash)) return 'walk.photo.same';
      try {
        await ensureGuest();
        const mine = await sendDrain(shot.id, etDay(env.now()), shot.photo, s.photo);
        onFound({ ...found('fixed'), thumb: s.thumb, x: mine.drains.find((d) => d.id === shot.id)?.x ?? 2 }, mine);
        return null;
      } catch (e) { return e instanceof ApiError && e.status === 422 ? 'walk.after.not' : 'walk.after.failed'; }
    })();
    if (why) { setBad(why); setBusy(false); }
  };

  if (!shot) return <section className="walk-shot"><h2 tabIndex={-1} ref={head}>{t('walk.reading')}</h2></section>;
  const ask = what === 'unsure'; // the city can't act on "something else" without a sentence about it
  return (
    <section className="walk-shot">
      <div className="walk-bar"><h2 tabIndex={-1} ref={head}>{t(`walk.${step}`)}</h2><button type="button" className="walk-link" disabled={busy} onClick={onCancel}>{t('walk.cancel')}</button></div>
      {step !== 'what' && <div className="walk-photo"><img src={shot.thumb} alt={t('walk.photo.alt')} /><p><b>{kind(what)}</b><span aria-busy={step === 'send' && address === null}>{step === 'send' ? address ?? t('walk.send.address') : placeName}</span></p></div>}
      {bad && <p className="walk-bad" role="alert">{t(bad)}</p>}
      {step === 'what' && <div className="walk-kinds">{SAYS.map(([k]) => <button key={k} type="button" onClick={() => pick(k)}><CategoryIcon k={k} size={30} />{kind(k)}</button>)}</div>}
      {step === 'who' && <>
        <p className="walk-small">{t('walk.who.safe')}</p>
        <button type="button" className="btn btn-primary" onClick={() => setStep('after')}>{t('walk.who.me')}</button>
        <button type="button" className="btn btn-secondary" onClick={toCity}>{t('walk.who.city')}</button>
      </>}
      {step === 'after' && <>
        <label className="btn btn-primary" aria-disabled={busy}>{t(busy ? 'walk.after.busy' : 'walk.after.go')}<input type="file" accept="image/*" capture="environment" className="walk-file" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void after(f); }} /></label>
        <button type="button" className="walk-link" disabled={busy} onClick={toCity}>{t('walk.after.city')}</button>
      </>}
      {step === 'send' && <>
        {near && <p className="walk-small" role="status">{t('walk.send.dupe', { what: shortLabel(near.category, t), street: near.address.replace(/,\s*Providence.*$/i, '') || placeName })}</p>}
        {ask && <><label className="label" htmlFor="walk-words">{t('walk.send.words')}</label><textarea id="walk-words" className="textarea" rows={2} maxLength={500} value={words} onChange={(e) => setWords(e.target.value)} /></>}
        <button type="button" className="btn btn-primary" disabled={address === null || busy || (ask && words.trim().length < 4)} onClick={() => void send()}>{t('walk.send.go')}</button>
      </>}
    </section>
  );
}
