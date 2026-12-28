/**
 * The storm's lost and found: what turns up with a check-in where nothing is broken. All made up and drawn, one new thing
 * each time until the shelf is full, so a corner with nothing wrong still has something in it. No points, nothing stored
 * on the server: which thing it is follows from the corner and the day.
 */
export const JUNK = ['umbrella', 'mitten', 'cone', 'lid', 'coffee', 'flipflop', 'flamingo', 'hat', 'lights', 'pizza', 'chair', 'paper', 'duck', 'kite', 'feather', 'fry'] as const;
export type Junk = (typeof JUNK)[number];

const start = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) % JUNK.length; };
/** What each check-in turned up, in the order they were made; nothing once the shelf is full. The turkey's fry is always last. */
export function junkOf(ins: readonly { day: string; corner: string | null }[]): Junk[] {
  const out: Junk[] = [], seen = new Set<string>();
  for (const { day, corner } of ins) {
    const key = `${day} ${corner}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (out.length === JUNK.length) break;
    if (out.length === JUNK.length - 1) { out.push('fry'); continue; }
    let i = start(key);
    while (JUNK[i] === 'fry' || out.includes(JUNK[i])) i = (i + 5) % JUNK.length; // 5 and 16 share no factor: it gets everywhere
    out.push(JUNK[i]);
  }
  return out;
}
