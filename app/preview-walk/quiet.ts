// Imported first. The preview can't reach the city or our servers: every outside call gets an empty answer.
const real = window.fetch.bind(window), json = (o: unknown) => Promise.resolve(new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } }));
window.fetch = (u, o) => { const s = String(u instanceof Request ? u.url : u); return s.startsWith('./storm/') || s.startsWith(new URL('./storm/', location.href).href) ? real(u as RequestInfo, o) : json({ items: [], cases: [] }); };
navigator.sendBeacon = () => true;
// Pretend today (world.ts), so the storm event's banner is gone.
const off = Date.parse('2027-01-12T10:42:00-05:00') - Date.now(), clock = Date.now.bind(Date);
Date.now = () => clock() + off;
export {};
