/** The boots by the door: one muddy pair for everyone on the crew who went out today, the reader's own in orange. */
const COLORS = ['#1B7A4B', '#46557F', '#F6C64B', '#9DBBD3', '#8A5A3C'];
const MOST = 9;

const Pair = ({ color, out }: { color: string; out: boolean }) => (
  <svg viewBox="0 0 44 44" width="44" height="44" className={out ? '' : 'is-in'}>
    {[0, 19].map((x) => (
      <g key={x} transform={`translate(${x} 0)`}>
        <path d="M5 5H17V26Q24 27 24 34V37H5Z" fill={out ? color : 'none'} stroke="#16213A" strokeWidth="2.4" strokeLinejoin="round" strokeDasharray={out ? undefined : '3.5 3'} />
        {out && <path d="M5 33q3-4 6-1t6-1 7 1V38H5Z" fill="#6B4A32" stroke="#16213A" strokeWidth="1.6" strokeLinejoin="round" />}
      </g>
    ))}
  </svg>
);

export default function Boots({ others, me }: { others: number; me: boolean }) {
  const shown = Math.min(others, MOST);
  return (
    <div className="storm-boots" aria-hidden="true">
      <Pair color="#F4652A" out={me} />
      {Array.from({ length: shown }, (_, i) => <Pair key={i} color={COLORS[i % COLORS.length]} out />)}
      {others > shown && <b>+{others - shown}</b>}
    </div>
  );
}
