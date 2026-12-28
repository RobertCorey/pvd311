import { test, expect, type Page } from '@playwright/test';
import { SESSION } from './street-mocks';

// The After-Storm Walk (shared/storm.ts): /storm, the home banner, and reports that go out by themselves one after another.
const API = 'https://pvd311-worker.pvd311-worker.workers.dev';
const DURING = '2026-12-29T13:00:00-05:00';

async function open(page: Page, path: string, at: string, o: { items?: object[]; signedIn?: boolean } = {}) {
  await page.clock.install({ time: new Date(at) });
  if (o.signedIn) await page.addInitScript((s) => localStorage.setItem('fixmypvd.session', JSON.stringify(s)), { ...SESSION, expiresAt: Date.parse('2027-06-01') });
  await page.route(/api\.fixmypvd\.org|arcgis\.com|openstreetmap\.org\/\d/, (r) => r.abort());
  await page.route(`${API}/**`, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: o.items ?? [] }) }));
  await page.goto(path);
}
const item = (n: number, status: string, createdAt = '2026-12-29T17:00:00Z', category = 'graffiti') => ({ id: `r${n}`, category, categoryLabel: 'x', address: 'x', createdAt, status });

test('the home banner shows only during the walk and opens /storm; a kind opens the report form', async ({ page }) => {
  await open(page, '/', DURING);
  await page.locator('.storm-banner').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('What Cheer, Providence?');
  await page.locator('.storm-part summary', { hasText: 'What to look for' }).click();
  await expect(page.locator('.storm-row')).toHaveCount(6);
  await page.locator('.storm-row[data-category="storm_drain"]').click();
  await expect(page).toHaveURL(/\/\?c=storm_drain$/);
  await expect(page.locator('#address')).toBeVisible();
});

test('no banner before or after; the page says when it starts and thanks people afterwards', async ({ page }) => {
  await open(page, '/', '2026-12-28T20:00:00-05:00');
  await expect(page.locator('.cat-tile').first()).toBeVisible();
  await expect(page.locator('.storm-banner')).toHaveCount(0);
  await page.goto('/storm');
  await expect(page.locator('.storm-note')).toContainText('Starts Tuesday at 7 AM');
  await expect(page.locator('a.storm-row')).toHaveCount(0);
  await page.clock.setFixedTime(new Date('2027-01-04T08:00:00-05:00'));
  await page.goto('/storm');
  await expect(page.locator('.storm-lede')).toContainText('The walk is over');
  await expect(page.locator('.storm-list')).toHaveCount(0);
});

/** Different little pictures, so no two are "the same photo". */
const pictures = (page: Page, n: number) => page.evaluate((n) => Array.from({ length: n }, (_, k) => {
  const c = document.createElement('canvas'); c.width = 320; c.height = 240;
  const g = c.getContext('2d')!;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) { g.fillStyle = `hsl(200 20% ${20 + ((x * 37 + y * 53 + k * 71 + x * y * (k + 3) * 11) % 60)}%)`; g.fillRect((x * 320) / 9, y * 30, 36, 30); }
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
}), n).then((l) => l.map((b, i) => ({ name: `p${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(b, 'base64') })));
const saved = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('fixmypvd.storm.v1') ?? '{"prints":[]}') as { prints: { id: string; kind: string; state: string; why?: string }[] }).prints);
const box = (page: Page) => page.locator('.storm-stage canvas');

/** Pick a walk from Elmgrove Avenue and add n photos. */
async function roll(page: Page, n: number) {
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 41.8443, longitude: -71.3915 });
  await page.getByRole('button', { name: 'Suggest a route' }).click();
  await page.getByRole('button', { name: 'Use my location' }).click();
  await page.locator('.storm-offers .btn').first().click();
  await expect(page.getByRole('heading', { name: 'Go. It all counts' })).toBeFocused();
  await page.locator('.storm-acts input[type=file]:not([capture])').setInputFiles(await pictures(page, n));
  await expect(page.locator('.storm-print')).toBeVisible();
}

test('a walk, signed out: three offers, photos sorted at home, reload keeps the rest, then sign in to have them checked', async ({ page }) => {
  await open(page, '/storm', DURING);
  await expect(box(page)).toBeVisible();
  await roll(page, 3);
  await expect(page.locator('.storm-photo')).toContainText('3 to go');
  await page.locator('.storm-clear').click();
  await expect(page.locator('.storm-photo')).toContainText('2 to go');
  await page.reload();
  await page.getByRole('button', { name: 'Finish sorting photos: 2' }).click();
  await page.locator('.storm-clear').click();
  await expect(page.locator('.storm-photo')).toContainText('1 to go');
  await page.locator('.storm-clear').click();
  await expect(page.locator('.storm-big')).toHaveText('The storm opened over 3 places.');
  await expect(page.locator('.storm-new')).toContainText('3 new places in Blackstone');
  await expect(page.locator('#gate-title')).toHaveText('Keep your points');
  await expect(page.locator('.storm-score')).toContainText('30 points waiting');
  await page.getByRole('button', { name: 'Done' }).click(); // the next walk needs one tap, not the address again
  await page.getByRole('button', { name: 'Suggest a route' }).click();
  await page.getByRole('button', { name: 'Start where I did last time' }).click();
  await expect(page.locator('.storm-offers')).toBeVisible();
});

test('signed in: a clear drain is checked and scored, a blocked one goes to the list, an outage is not a refusal', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  let n = 0;
  await page.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks: [] } }));
  await page.route(`${API}/api/storm/check`, (r) => {
    const at = `2026-12-29T18:00:0${n}Z`, check = { corner: `c${n}`, lat: 41.84 + n / 100, lng: -71.39, day: '2026-12-29', at };
    n++;
    if (n === 1) return r.fulfill({ json: { verdict: 'clear', points: 10, reason: null, problem: null, check: { ...check, verdict: 'clear' } } });
    if (n === 2) return r.fulfill({ json: { verdict: 'problem', points: 0, reason: null, problem: 'covered in leaves', check: { ...check, verdict: 'problem' } } });
    return r.fulfill({ status: 503, json: { error: 'ai_unavailable', retryAfterSec: 3600 } });
  });
  await roll(page, 3);
  for (const left of [2, 1]) { await page.locator('.storm-clear').click(); await expect(page.locator('.storm-photo')).toContainText(`${left} to go`); }
  await page.locator('.storm-clear').click();
  await expect(page.locator('.storm-score')).toContainText('20 points'); // the clear one, and the blocked one before the city has it
  await expect(page.locator('.storm-todo')).toContainText('This drain looked blocked in your photo.');
  await page.getByRole('button', { name: /^Remove/ }).click();
  await expect(page.locator('.storm-todo')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: /Check and send/ }).click(); // its corner was our guess, so it asks before the form opens
  await expect(page.locator('.storm-sure')).toContainText('Was it at this corner?');
  await expect(page.locator('.storm-score')).toContainText("We can't check photos right now");
  await page.clock.fastForward(20 * 60_000);
  expect(n).toBe(3); // told to come back in an hour, so nothing is uploaded again before
  expect((await saved(page)).map((p) => p.state).sort()).toEqual(['new', 'ok', 'todo']);
});

test('a problem goes through the report form with its photo and its own key, once, and the map says when the city has it', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await page.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks: [] } }));
  await roll(page, 2);
  for (const kind of ['Pothole', 'Branch or tree down']) {
    await page.locator('.storm-two .btn-primary').click();
    await page.getByRole('button', { name: "Yes, that's it" }).click(); // the photo has no place of its own, so it asks
    await page.locator('.storm-what').getByRole('button', { name: kind }).click();
    if (kind === 'Pothole') await expect(page.locator('.storm-photo')).toContainText('1 to go');
  }
  await expect(page.locator('.storm-todo')).toContainText('2 problems still need you');
  const pothole = (await saved(page))[0].id;
  let sent = '';
  await page.route(`${API}/api/report`, (r) => { sent = r.request().postData() ?? ''; return r.fulfill({ status: 201, json: { id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'pothole', createdAt: DURING } }); });
  await page.getByRole('button', { name: /Check and send: Pothole/ }).click();
  await expect(page.locator('#address')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Send to Providence 311' }).click();
  await expect.poll(() => sent).toContain(pothole);
  expect(sent).toContain('name="photo"');

  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [{ ...item(1, 'sent', '2026-12-29T18:05:00Z', 'pothole'), clientId: pothole, lat: 41.845, lng: -71.392 }] } }));
  await page.goto('/storm');
  await page.goto('/storm'); // the news is told once
  await expect(page.locator('.storm-todo')).toContainText('One problem still needs you');
  await expect(page.locator('.storm-todo')).not.toContainText('Pothole');
  await expect(page.locator('.storm-score')).toContainText('30 points'); // 20 with the city, 10 for the one still to send
});

test('on the spot: one drain checked mid-walk is kept, a problem opens the report with its photo and place', async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 41.8443, longitude: -71.3915, accuracy: 8 });
  await page.getByRole('button', { name: 'Suggest a route' }).click();
  await page.getByRole('button', { name: 'Use my location' }).click();
  await page.locator('.storm-offers .btn').first().click();
  const camera = page.locator('.storm-acts input[capture]'), [a, b] = await pictures(page, 2);
  await camera.setInputFiles(a);
  await expect(page.locator('.storm-place')).toBeVisible();
  await expect(page.locator('.storm-at .label')).toHaveText('Where was this?'); // the phone knows, so it doesn't ask
  await page.locator('.storm-clear').click();
  await expect(page.locator('.storm-score')).toContainText('10 points waiting');
  await expect(page.locator('#gate-title')).toBeVisible();
  await expect(camera).toBeAttached(); // back on the walk, ready for the next one
  await page.context().setGeolocation({ latitude: 41.8463, longitude: -71.3915, accuracy: 8 });
  await camera.setInputFiles(b);
  await page.locator('.storm-two .btn-primary').click();
  await page.locator('.storm-what').getByRole('button', { name: 'Pothole' }).click();
  await expect(page.locator('#address')).not.toHaveValue('');
  expect((await saved(page)).map((p) => [p.kind, p.state])).toEqual([['clear', 'new'], ['problem', 'todo']]);
});

test('free roam: no route, the closest corner, and a clear drain and a broken sign on one corner both count', async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 41.84333, longitude: -71.39262, accuracy: 8 });
  await page.getByRole('button', { name: 'Start walking' }).click();
  await page.getByRole('button', { name: "Show what's near me" }).or(page.locator('.storm-going')).first().waitFor();
  const near = page.getByRole('button', { name: "Show what's near me" });
  if (await near.count()) await near.click();
  await expect(page.locator('.storm-going')).toContainText('Closest to you');
  const closest = await page.locator('.storm-going strong').innerText();
  const camera = page.locator('.storm-acts input[capture]'), [a, b] = await pictures(page, 2);
  await camera.setInputFiles(b);
  await page.locator('.storm-two .btn-primary').click();
  await page.locator('.storm-what').getByRole('button', { name: 'Broken street sign' }).click();
  await expect(page.locator('#address')).not.toHaveValue('');
  await page.goBack();
  await page.getByRole('button', { name: 'Start walking' }).click();
  await camera.setInputFiles(a);
  await page.locator('.storm-clear').click();
  await expect(page.locator('.storm-score')).toContainText('20 points waiting');
  await expect(page.locator('.storm-spotted .is-found')).toContainText('Broken street sign');
  await expect(page.locator('.storm-going strong')).not.toHaveText(closest); // checked, so the next one is up
});

test('a second problem sent too soon goes out from the storm map, and only then is it on its way', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await page.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks: [] } }));
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [] } }));
  await roll(page, 1);
  await page.locator('.storm-two .btn-primary').click();
  await page.getByRole('button', { name: "Yes, that's it" }).click();
  await page.locator('.storm-what').getByRole('button', { name: 'Pothole' }).click();
  await expect(page.locator('.storm-new')).toContainText('Blackstone'); // looking earns the stamp, whatever was found
  let n = 0;
  await page.route(`${API}/api/report`, (r) => (++n <= 2
    ? r.fulfill({ status: 429, json: { error: 'rate_limited', reason: 'gap', retryAfterSec: 40 } })
    : r.fulfill({ status: 201, json: { id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'pothole', createdAt: DURING } })));
  await page.getByRole('button', { name: /Check and send: Pothole/ }).click();
  await expect(page.locator('#address')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Send to Providence 311' }).click();
  await expect(page.locator('.queued')).toContainText('It sends by itself');
  await page.goto('/storm');
  await expect(page.getByText('One report is saved on this phone')).toBeVisible();
  await expect(page.locator('.storm-news')).toHaveCount(0);
  await expect(page.locator('.storm-todo')).toHaveCount(0);
  await expect.poll(() => n).toBe(2);
  await page.clock.fastForward(45_000);
  await expect(page.locator('.storm-news')).toContainText('Your report is on its way');
  await expect(page.getByText('One report is saved on this phone')).toHaveCount(0);
});

/** A problem of the storm map whose report is still in this phone's outbox. */
const savedReport = (page: Page, attempts = 0) => page.evaluate((attempts) => new Promise<void>((ok) => {
  localStorage.setItem('fixmypvd.sent', '["p1"]');
  localStorage.setItem('fixmypvd.storm.v1', JSON.stringify({ walk: null, prints: [{ id: 'p1', thumb: '', day: '2026-12-29', lat: 41.8443, lng: -71.3915, corner: null, place: 'Cole Ave & Faunce Dr', hood: 'Blackstone', kind: 'problem', what: 'pothole', dhash: null, state: 'todo' }] }));
  const r = indexedDB.open('fixmypvd', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
  r.onsuccess = () => {
    const tx = r.result.transaction('outbox', 'readwrite');
    tx.objectStore('outbox').add({ queuedAt: Date.now(), clientId: 'p1', attempts, report: { category: 'pothole', description: 'By the bus stop', address: '99 Corrected St', lat: 41.8443, lng: -71.3915, extra: null, photo: null } });
    tx.oncomplete = () => { r.result.close(); ok(); };
  };
}), attempts);

test('a saved report: signed out it asks to sign in', async ({ page }) => {
  await open(page, '/storm', DURING);
  await savedReport(page);
  await page.reload();
  await expect(page.getByText('Reports saved on this phone: 1. Sign in')).toBeVisible();
  await expect(page.locator('#gate-title')).toBeVisible();
});

test('two tabs send a saved report once; a refusal says so', async ({ page, context }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await savedReport(page);
  const two = await context.newPage();
  await open(two, '/about', DURING, { signedIn: true });
  let n = 0;
  await context.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks: [] } }));
  for (const p of [page, two]) {
    await p.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [] } }));
    await p.route(`${API}/api/report`, async (r) => { n++; await new Promise((ok) => setTimeout(ok, 1500)); await r.fulfill({ status: 400, json: { error: 'invalid_field' } }); });
  }
  await Promise.all([page.goto('/storm'), two.goto('/storm')]);
  await expect.poll(() => n).toBe(1);
  await page.waitForTimeout(800);
  expect(n).toBe(1);
  await expect.poll(async () => (await Promise.all([page, two].map((p) => p.getByText("We couldn't send a saved report").count()))).some(Boolean)).toBe(true);
});

test('a report refused three times comes back as it was written', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await savedReport(page, 3);
  await page.reload();
  await page.getByRole('button', { name: /Check and send: Pothole/ }).click();
  await expect(page.locator('#address')).toHaveValue('99 Corrected St');
});

test("the phone's Back button goes back to the map, not off the site", async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.getByRole('button', { name: 'Suggest a route' }).click();
  await expect(page.locator('.storm-where')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/storm$/);
  await expect(page.getByRole('button', { name: 'Suggest a route' })).toBeVisible();
});

test('without the map the page still says what to look for', async ({ page }) => {
  await page.route('**/storm/city.json', (r) => r.fulfill({ status: 500, body: '' }));
  await open(page, '/storm', DURING);
  await expect(page.locator('.storm-row')).toHaveCount(6);
  await expect(page.locator('.storm-wires')).toBeVisible();
  await expect(box(page)).toHaveCount(0);
});

test('too soon after the last one: the report is kept and goes by itself, with the same id', async ({ page }) => {
  const ids: string[] = [];
  await open(page, '/?c=missed_trash', DURING, { signedIn: true });
  await page.route(`${API}/api/report`, (r) => {
    ids.push(/name="clientId"\r\n\r\n([^\r]+)/.exec(r.request().postData() ?? '')?.[1] ?? '');
    return ids.length === 1
      ? r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'rate_limited', reason: 'gap', retryAfterSec: 40 }) })
      : r.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'missed_trash', createdAt: DURING }) });
  });
  await page.fill('#address', '25 Dorrance St');
  await page.getByRole('button', { name: 'Send to Providence 311' }).click();
  await expect(page.locator('.queued')).toContainText('It sends by itself');
  await page.clock.fastForward(20_000);
  expect(ids).toHaveLength(1);
  await page.clock.fastForward(25_000);
  await expect(page.locator('.queued [role="status"]')).toContainText('Sent a saved report');
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);
});
