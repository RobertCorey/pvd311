import { useEffect, useState } from 'react';
import { PROBLEM_POINTS } from '@shared/stormPoints';

const FACES = [2, 3, 5];
/** The drain clear bonus: the number spins, then lands on the one the server drew. */
export default function Bonus({ x }: { x: number }) {
  const [n, setN] = useState(() => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 99 : 0));
  useEffect(() => { if (n >= 14) return; const id = setTimeout(() => setN(n + 1), 50 + n * 12); return () => clearTimeout(id); }, [n]);
  const on = n >= 14, face = on ? x : FACES[n % FACES.length];
  return <div className={`storm-bonus${on ? ' is-on' : ''}`}><em aria-hidden="true">{PROBLEM_POINTS} × {face}</em><b aria-hidden="true">+{PROBLEM_POINTS * face}</b><small className="storm-vh">+{PROBLEM_POINTS * x}</small></div>;
}
