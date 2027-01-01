import { test, expect, type Page } from '@playwright/test';
import { API, SESSION } from './street-mocks';

// The Walk tab (/walk): patrol, freestyle, paint, points, and what someone finds on the way.
const QUIET = '2027-02-10T10:00:00-05:00', STORM = '2027-01-02T10:00:00-05:00';
const START = { latitude: 41.8282, longitude: -71.4005, accuracy: 8 };
type Kept = { paint: [number, number][]; patrols: unknown[]; out: { route: { path: [number, number][] } | null; line: { segs: { p: unknown[] }[]; last: { at: [number, number] } | null }; found: unknown[] } | null };
const kept = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('fixmypvd.walk.v1')!) as unknown) as Promise<Kept>;

async function open(page: Page, at = QUIET, o: { locate?: boolean; paint?: number } = {}) {
  const sent = { patrols: [] as { minutes: number; day: string }[], drains: 0, reports: [] as string[] };
  await page.clock.install({ time: new Date(at) });
  if (o.locate !== false) { await page.context().grantPermissions(['geolocation']); await page.context().setGeolocation(START); }
  await page.addInitScript((s) => localStorage.setItem('fixmypvd.session', JSON.stringify(s)), { ...SESSION, expiresAt: Date.parse('2027-06-01') });
  await page.route(/api\.fixmypvd\.org|arcgis\.com|openstreetmap\.org\/\d/, (r) => r.abort());
  await page.route(`${API}/**`, (r) => r.fulfill({ status: 404, json: {} }));
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [] } }));
  await page.route(`${API}/api/walk/me`, (r) => r.fulfill({ json: { checks: [], patrols: [], drains: [] } }));
  await page.route(`${API}/api/walk/patrol`, (r) => { const p = (r.request().postDataJSON() as { patrols: typeof sent.patrols }).patrols; sent.patrols.push(...p); return r.fulfill({ json: { checks: [], patrols: sent.patrols.map((x) => ({ ...x, at })), drains: [] } }); });
  await page.route(`${API}/api/walk/drain`, (r) => { sent.drains++; const id = /name="id"\r\n\r\n([\w-]+)/.exec(r.request().postDataBuffer()!.toString('latin1'))![1]; return r.fulfill({ json: { checks: [], patrols: [], drains: [{ id, day: at.slice(0, 10), at, x: 3 }] } }); });
  await page.route(`${API}/api/report`, (r) => { sent.reports.push(r.request().postDataBuffer()!.toString('latin1')); return r.fulfill({ status: 201, json: { id: 'r1', trackingUrl: '/r/r1', category: 'pothole', createdAt: at } }); });
  await page.goto('/walk');
  await expect(page.getByRole('button', { name: /^Patrol/ })).toBeEnabled();
  return sent;
}
/** Walk along places, a step every 25 s of the page's clock. */
async function go(page: Page, path: [number, number][]) {
  for (const [latitude, longitude] of path) {
    await page.clock.fastForward(25_000);
    await page.context().setGeolocation({ latitude, longitude, accuracy: 8 });
    await page.waitForTimeout(25);
  }
}
/** A point every 40 m of a path. */
function every(path: [number, number][], m = 40) { const out: [number, number][] = []; let left = m; for (let i = 1; i < path.length; i++) { let a = path[i - 1]; const b = path[i]; let d = Math.hypot((a[0] - b[0]) * 111_080, (a[1] - b[1]) * 82_900); while (d >= left) { a = [a[0] + ((b[0] - a[0]) * left) / d, a[1] + ((b[1] - a[1]) * left) / d]; out.push(a); d -= left; left = m; } left -= d; } return out; }
const pictures = (page: Page, n: number) => page.evaluate((n) => Array.from({ length: n }, (_, k) => {
  const c = document.createElement('canvas'); c.width = 320; c.height = 240;
  const g = c.getContext('2d')!;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) { g.fillStyle = `hsl(200 20% ${20 + ((x * 37 + y * 53 + k * 71 + x * y * (k + 3) * 11) % 60)}%)`; g.fillRect((x * 320) / 9, y * 30, 36, 30); }
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
}), n).then((l) => l.map((b, i) => ({ name: `p${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(b, 'base64') })));
const shutter = (page: Page) => page.getByLabel('Found something');

test('a patrol: pick a length, walk the route, get its points and the paint', async ({ page }) => {
  test.setTimeout(45_000);
  const sent = await open(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Walk a street, paint it');
  await expect(page.locator('.walk-storm')).toHaveCount(0);
  await page.getByRole('button', { name: /^Patrol/ }).click();
  await page.getByRole('radio', { name: '20 min' }).click();
  await expect(page.locator('.walk-route')).toContainText(/\d points · \d+ blocks? to paint/);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.locator('.walk-hint')).toHaveText("Follow the dashes, or don't.");
  const path = every((await kept(page)).out!.route!.path);
  await go(page, path.slice(0, 12));
  await page.reload(); // a call, a reload: the walk is still on
  await expect(page.getByRole('button', { name: 'End walk' })).toBeEnabled();
  await go(page, path.slice(12));
  await expect(page.locator('.walk-hint')).toHaveText("That's the whole route.");
  await page.getByRole('button', { name: 'End walk' }).click();
  await expect(page.locator('.walk-sub')).toContainText(/\d+ blocks painted\. \+(15|20|25) points/);
  await expect.poll(() => sent.patrols.length).toBe(1);
  expect(Object.keys(sent.patrols[0]).sort()).toEqual(['day', 'id', 'minutes']); // never where
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('miles painted');
  await expect(page.locator('.walk-sub')).toContainText(`${sent.patrols[0].minutes} points`);
  await expect.poll(async () => (await kept(page)).patrols.length).toBe(0);
  // Five weeks on, it has worn off.
  await page.clock.setSystemTime(new Date('2027-03-18T10:00:00-05:00'));
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Walk a street, paint it');
});

test('freestyle in a storm: one problem to the city, one drain cleared, double points', async ({ page }) => {
  const sent = await open(page, STORM);
  await expect(page.locator('.walk-storm')).toHaveText('Storm! 2× points until January 3');
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await expect(page.locator('.walk-hint')).toHaveText('Go anywhere.');
  const [a, b, c] = await pictures(page, 3);
  await shutter(page).setInputFiles(a);
  await page.getByRole('button', { name: 'Pothole' }).click();
  await page.getByRole('button', { name: 'Send to Providence 311' }).click({ timeout: 10_000 });
  await expect(page.locator('.walk-say')).toContainText("the city's problem now");
  await expect.poll(() => sent.reports.length).toBe(1);
  expect(sent.reports[0]).toContain('pothole');
  await shutter(page).setInputFiles(a); // the same photo again
  await expect(page.locator('.walk-say')).toHaveText('You already used that photo.');
  await shutter(page).setInputFiles(b);
  await page.getByRole('button', { name: 'Blocked storm drain' }).click();
  await page.getByRole('button', { name: "I'll do it" }).click();
  await page.getByLabel('Photograph it clear').setInputFiles(c);
  await expect(page.locator('.walk-say')).toContainText('The city never has to know');
  expect(sent.drains).toBe(1);
  await page.getByRole('button', { name: 'End walk' }).click();
  await expect(page.locator('.walk-found li')).toHaveCount(2);
  await expect(page.locator('.walk-sub')).toContainText('+160 points. Storm 2×.'); // (20 + 20 × 3) × 2
  expect(sent.reports).toHaveLength(1); // the cleared drain never went to the city
  expect(sent.patrols).toHaveLength(0);
});

test('without location it says so, and the phone’s Back returns to the first screen', async ({ page }) => {
  await open(page, QUIET, { locate: false });
  await page.getByRole('button', { name: /^Patrol/ }).click();
  await expect(page.locator('.walk-stop')).toContainText('Allow location');
  await page.goBack();
  await expect(page.getByRole('button', { name: /^Freestyle/ })).toBeVisible();
});

test('the bottom bar keeps Report in the middle, on one line, on the smallest phone in Spanish; Walk opens in Spanish', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('fixmypvd.lang', 'es'));
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.install({ time: new Date(QUIET) });
  await page.route(/api\.fixmypvd\.org/, (r) => r.abort());
  await page.route(`${API}/**`, (r) => r.fulfill({ status: 404, json: {} }));
  for (const path of ['/', '/walk', '/my']) {
    await page.goto(path);
    const button = (await page.locator('.tab-cam-btn').boundingBox())!;
    expect(Math.abs(button.x + button.width / 2 - 160)).toBeLessThan(2);
    for (const label of await page.locator('.tab > span:last-child').all()) expect((await label.boundingBox())!.height).toBeLessThan(24);
  }
  await page.goto('/walk');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Camina una calle y píntala');
});
