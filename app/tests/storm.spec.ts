import { test, expect, type Page } from '@playwright/test';
import { SESSION } from './street-mocks';

// The After-Storm Walk (shared/storm.ts): /storm, the home banner, and reports that go out by themselves one after another.
const API = 'https://pvd311-worker.pvd311-worker.workers.dev';
const DURING = '2026-12-29T13:00:00-05:00';

async function open(page: Page, path: string, at: string, o: { items?: object[]; signedIn?: boolean; guest?: boolean; film?: boolean; clips?: boolean } = {}) {
  await page.clock.install({ time: new Date(at) });
  if (!o.film) await page.addInitScript(() => { localStorage.setItem('fixmypvd.storm.film', '1'); localStorage.setItem('fixmypvd.storm.how', '1'); }); // seen already
  if (o.signedIn) await page.addInitScript((s) => localStorage.setItem('fixmypvd.session', JSON.stringify(s)), { ...SESSION, expiresAt: Date.parse('2027-06-01') });
  await page.route(/api\.fixmypvd\.org|arcgis\.com|openstreetmap\.org\/\d/, (r) => r.abort());
  await page.route(`${API}/**`, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: o.items ?? [] }) }));
  // A phone that can be a guest, or by default can't: then the sign-in card is what's left.
  await page.route(/identitytoolkit/, (r) => (o.guest ? r.fulfill({ json: { localId: 'g1', idToken: 'gtok', refreshToken: 'grt', expiresIn: '864000' } }) : r.fulfill({ status: 400, json: { error: { message: 'OPERATION_NOT_ALLOWED' } } })));
  if (o.guest) await page.route(`${API}/api/me`, (r) => r.fulfill({ json: { uid: 'g1', email: null, prefs: {}, addresses: [], quota: null } }));
  if (!o.clips) await page.route(/(patrol|freestyle)(-es)?\.mp4$/, (r) => r.abort()); // the five seconds before each mode have their own test
  await page.goto(path);
}
const item = (n: number, status: string, createdAt = '2026-12-29T17:00:00Z', category = 'graffiti') => ({ id: `r${n}`, category, categoryLabel: 'x', address: 'x', createdAt, status });

test('the card on home opens /storm while the event is on; a kind opens the report form', async ({ page }) => {
  await open(page, '/', DURING);
  await page.locator('.walk-card-storm').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Providence Storm Cleanup Crew');
  await page.locator('.storm-part summary', { hasText: 'What to look for' }).click();
  await expect(page.locator('.storm-row')).toHaveCount(7);
  await page.locator('.storm-row[data-category="storm_drain"]').click();
  await expect(page).toHaveURL(/\/\?c=storm_drain$/);
  await expect(page.locator('#address')).toBeVisible();
});

test('before it opens: locked, one email address to be told, and it opens by itself at 9 AM', async ({ page }) => {
  await open(page, '/', '2026-12-29T06:40:00-05:00');
  const asked: object[] = [];
  await page.route(`${API}/api/storm/notify`, (r) => { if (r.request().method() === 'POST') asked.push(r.request().postDataJSON() as object); return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '{"ok":true}' }); });
  await expect(page.locator('.storm-banner')).toContainText('Opens Tuesday at 9 AM');
  await page.locator('.storm-banner').click();
  const lock = page.locator('.storm-lock');
  for (const [width, height] of [[360, 640], [390, 664], [412, 780]]) { // the field is there without scrolling
    await page.setViewportSize({ width, height });
    await expect.poll(async () => { const f = (await page.getByLabel('Email me when it opens').boundingBox())!; return f.y + f.height < height; }).toBe(true);
  }
  await expect(lock).toContainText('20 min to go');
  await expect(page.getByRole('button', { name: /^Go on patrol/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Watch the film' })).toBeVisible();
  await expect(page.locator('a.storm-row')).toHaveCount(0);
  await page.getByLabel('Email me when it opens').fill('sal@');
  await page.getByRole('button', { name: 'Sign me up' }).click();
  await expect(lock.getByRole('alert')).toBeVisible();
  await page.getByLabel('Email me when it opens').fill('sal@example.com');
  await page.keyboard.press('Enter');
  await expect(lock.getByRole('status')).toContainText('sal@example.com');
  expect(asked).toEqual([{ email: 'sal@example.com', lang: 'en', keep: true }]);
  await page.clock.fastForward('21:00');
  await expect(page.getByRole('button', { name: /^Go on patrol/ })).toBeVisible();
  await expect(lock).toHaveCount(0);
});

test('afterwards: no way in from home, and the page thanks people', async ({ page }) => {
  await open(page, '/', '2027-01-04T08:00:00-05:00');
  await expect(page.locator('.cat-tile').first()).toBeVisible();
  await expect(page.locator('.storm-banner, .walk-card-storm')).toHaveCount(0);
  await page.goto('/storm');
  await expect(page.locator('.storm-lede')).toContainText("That's a wrap");
  await expect(page.locator('.storm-list')).toHaveCount(0);
});

/** Different little pictures, so no two are "the same photo". */
const pictures = (page: Page, n: number) => page.evaluate((n) => Array.from({ length: n }, (_, k) => {
  const c = document.createElement('canvas'); c.width = 320; c.height = 240;
  const g = c.getContext('2d')!;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) { g.fillStyle = `hsl(200 20% ${20 + ((x * 37 + y * 53 + k * 71 + x * y * (k + 3) * 11) % 60)}%)`; g.fillRect((x * 320) / 9, y * 30, 36, 30); }
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
}), n).then((l) => l.map((b, i) => ({ name: `p${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(b, 'base64') })));
/** The server's side of patrols and cleared drains: each once by its id, and every answer is everything. */
async function crewServer(page: Page, checks: object[] = []) {
  const patrols: { id: string; minutes: number }[] = [], posts: unknown[] = [];
  await page.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks, patrols, drains: [] } }));
  await page.route(`${API}/api/storm/patrol`, (r) => {
    const body = r.request().postDataJSON() as { patrols: { id: string; minutes: number }[] };
    posts.push(body.patrols);
    for (const p of body.patrols) if (!patrols.some((x) => x.id === p.id)) patrols.push({ ...p, at: '2026-12-29T19:00:00Z' } as typeof p);
    return r.fulfill({ json: { checks, patrols, drains: [] } });
  });
  return posts;
}
const saved = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('fixmypvd.storm.v1') ?? '{"prints":[]}') as { prints: { id: string; kind: string; state: string; why?: string; cleared?: number }[] }).prints);
const patrols = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('fixmypvd.storm.v1') ?? '{}') as { patrols?: { minutes: number; state: string }[] }).patrols ?? []);
const box = (page: Page) => page.locator('.storm-stage canvas');

/** Corners on the map around Elmgrove Avenue, and one place (SIDE) that is not a corner. */
const AT = [[41.84333, -71.39262], [41.84431, -71.3892], [41.84253, -71.39687], [41.83974, -71.39245], [41.84028, -71.39531]] as const;
const SIDE = [41.8458, -71.3921] as const;
const stand = (page: Page, i: number, accuracy = 8) => page.context().setGeolocation({ latitude: AT[i][0], longitude: AT[i][1], accuracy });
const camera = (page: Page) => page.locator('input[capture]');
async function walk(page: Page) {
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await expect(camera(page)).toBeAttached();
}
const clear = (page: Page) => page.getByRole('button', { name: /^Mark route clear/ });
/** Pick the first route offered, walk it, and come back to its end. */
async function patrol(page: Page) {
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  await page.getByRole('button', { name: /^(Go on patrol|Pick a route)/ }).click();
  await page.locator('.storm-offers .btn').first().click();
  await expect(clear(page)).toBeDisabled();
  await stand(page, 2);
  await page.clock.fastForward(30 * 60_000);
  await stand(page, 0);
  await clear(page).click();
}
/** Walk to a corner and photograph it. */
async function snap(page: Page, i: number, pic: Awaited<ReturnType<typeof pictures>>[number]) {
  await stand(page, i);
  await camera(page).setInputFiles(pic);
  await expect(page.locator('.storm-place')).toBeVisible();
}

test('a patrol: take a route, no button until it is walked and they stand at its end, then points for its length', async ({ page }) => {
  await open(page, '/storm', DURING);
  const posts = await crewServer(page);
  await expect(page.locator('.storm-crew')).toBeVisible(); // the crew's poster first, the map once they start
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  await page.getByRole('button', { name: /^Go on patrol/ }).click();
  const take = page.locator('.storm-offers .btn').first();
  const plus = Number(/\+(\d+)$/.exec((await take.textContent())!)![1]);
  expect(plus).toBeGreaterThanOrEqual(35); // the 40-minute choice, a point a minute
  await take.click();
  await expect(page.getByRole('heading', { name: 'Your walk' })).toBeFocused();
  await expect(box(page)).toBeVisible();
  await expect(clear(page)).toBeDisabled(); // a loop ends where it starts, but nobody walked it yet
  await expect(page.locator('.storm-going')).toContainText(/Walk it first\. Opens in \d+ min/);
  await stand(page, 2);
  await expect(page.locator('.storm-going')).toContainText(/Ends at Elmgrove Ave & Savoy St, .* away/);
  await page.clock.fastForward(30 * 60_000);
  await expect(clear(page)).toBeDisabled(); // long enough, but not at the end
  await page.getByRole('button', { name: "I'm done" }).click();
  await page.reload(); // the route is still theirs
  await page.getByRole('button', { name: 'Back to your route' }).click();
  await stand(page, 0);
  await clear(page).click();
  await expect(page.locator('.storm-cheer')).toContainText(`+${plus}`);
  await expect(page.locator('.storm-cheer .storm-blown strong')).not.toBeEmpty(); // nothing broken, but something blew in
  await expect(page.locator('.storm-pts')).toHaveText(`${plus} pts`);
  await expect(clear(page)).toHaveCount(0); // once
  expect(posts).toEqual([]); // nothing leaves the phone without an account
  await page.goto('/storm');
  await expect(page.locator('.storm-score')).toContainText(`${plus} points, not saved yet`);
  await expect(page.locator('.storm-score')).toContainText(/Routes cleared today: 1\. About \d\.\d mi on foot/);
  await expect(page.locator('#gate-title')).toHaveText('Keep your points with FixMyPVD');
  await page.locator('.storm-bag summary').click();
  await expect(page.locator('.storm-shelf .storm-h')).toContainText(/[12] of 16/);
});

test('freestyle, signed out: no route and nothing to tap, a photo is only for something broken', async ({ page }) => {
  await open(page, '/storm', DURING);
  await walk(page);
  await expect(page.locator('.storm-going')).toHaveCount(0);
  const pics = await pictures(page, 1);
  await snap(page, 0, pics[0]); // where a sign is down
  await expect(page.locator('.storm-place')).toHaveText('Elmgrove Ave & Savoy St');
  await expect(page.locator('.storm-panel select, .storm-panel input:not([capture])')).toHaveCount(0); // no placing by hand
  await page.getByRole('button', { name: 'Take it again' }).click();
  await snap(page, 0, pics[0]);
  await page.locator('.storm-what').getByRole('button', { name: 'Pothole' }).click(); // the wrong one
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.locator('.storm-what').getByRole('button', { name: 'Broken street sign' }).click();
  await expect(page.locator('.storm-send')).toContainText('Broken street signElmgrove Ave & Savoy St'); // the corner, as the city writes it
  expect(await saved(page)).toHaveLength(0); // nothing is found until it is sent
  await page.getByRole('button', { name: 'Send to Providence 311 +20' }).click();
  await expect(page.locator('.storm-found')).toContainText('+20');
  await expect(page.locator('.storm-pts')).toHaveText('20 pts'); // now, not when the city has it
  await page.goto('/storm');
  await expect(page.locator('.storm-score')).toContainText('Problems found today: 1.');
  await expect(page.locator('.storm-patches')).toHaveCount(0); // folded away until they want it
  await page.locator('.storm-bag summary').click();
  await expect(page.locator('.storm-patches li', { hasText: 'Bad Sign' })).toContainText('Found. Waiting on the city.');
  await expect(page.locator('.storm-app')).toContainText("Potholes don't");
});

test('five seconds of the crew at the start of each mode: a tap skips it, and it is not in the way back to a route', async ({ page }) => {
  await page.addInitScript(() => { HTMLMediaElement.prototype.play = () => new Promise(() => {}); Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { get: () => 1 }); });
  await open(page, '/storm', DURING, { clips: true });
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  const clip = page.locator('dialog.storm-film');
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await expect(clip.locator('video')).toHaveAttribute('src', /freestyle\.mp4$/);
  await clip.locator('video').click();
  await expect(clip).toHaveCount(0);
  await expect(camera(page)).toBeAttached();
  await page.getByRole('button', { name: "I'm done" }).click();
  await page.getByRole('button', { name: /^Go on patrol/ }).click();
  await page.locator('.storm-offers .btn').first().click();
  await expect(clip.locator('video')).toHaveAttribute('src', /patrol\.mp4$/);
  await clip.getByRole('button', { name: 'Skip' }).click();
  await expect(clear(page)).toBeVisible();
  await page.getByRole('button', { name: "I'm done" }).click();
  await page.getByRole('button', { name: 'Back to your route' }).click();
  await expect(clear(page)).toBeVisible();
  await expect(clip).toHaveCount(0);
});

test('a blocked drain they clear: is it safe, a second photo, a bonus, and never a report', async ({ page }) => {
  await open(page, '/storm', DURING, { guest: true });
  await crewServer(page);
  const calls: string[] = [];
  let no = true;
  await page.route(`${API}/api/report`, (r) => { calls.push('report'); return r.abort(); });
  await page.route(`${API}/api/storm/drain`, (r) => {
    const body = r.request().postDataBuffer()!.toString('latin1');
    calls.push(['before', 'after', 'lat', 'corner'].filter((k) => body.includes(`name="${k}"`)).join());
    if (no) return r.fulfill({ status: 422, json: { error: 'not_clear' } });
    return r.fulfill({ json: { checks: [], patrols: [], drains: [{ id: /name="id"\r\n\r\n([^\r]+)/.exec(body)![1], day: '2026-12-29', at: DURING, x: 3 }] } });
  });
  const pics = await pictures(page, 3);
  await walk(page);
  await snap(page, 0, pics[0]);
  await page.locator('.storm-what').getByRole('button', { name: 'Blocked drain' }).click();
  const card = page.locator('.storm-send'), second = card.locator('input[capture]');
  await expect(card).toContainText('Safe to clear it yourself?');
  await expect(card).not.toContainText(/point|bonus|\+\d/i); // safety first, no reward in sight
  await card.getByRole('button', { name: "Yes, I'll clear it" }).click();
  expect((await saved(page)).map((p) => p.state)).toEqual(['todo']); // kept, should the phone drop the page meanwhile
  await second.setInputFiles(pics[0]);
  await expect(card.getByRole('alert')).toContainText('already used this photo');
  await second.setInputFiles(pics[1]);
  await expect(card.getByRole('alert')).toContainText("can't see it clear");
  await expect(page.locator('.storm-pts')).toHaveText('0 pts');
  no = false;
  await second.setInputFiles(pics[2]);
  await expect(page.locator('.storm-found')).toContainText('Drain clear bonus!');
  await expect(page.locator('.storm-pts')).toHaveText('60 pts');
  expect((await saved(page)).map((p) => [p.state, p.cleared])).toEqual([['done', 3]]);
  await page.getByRole('button', { name: "I'm done" }).click();
  await page.clock.fastForward(70_000);
  await expect(page.locator('.storm-todo')).toHaveCount(0);
  expect(calls).toEqual(['before,after', 'before,after']); // no place, and no report
});

test('a blocked drain that is not safe to clear, or would not budge, goes to the city', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await crewServer(page);
  await page.route(`${API}/api/report`, (r) => r.fulfill({ status: 201, json: { id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'storm_drain', createdAt: DURING } }));
  const pics = await pictures(page, 1);
  await walk(page);
  await snap(page, 0, pics[0]);
  await page.locator('.storm-what').getByRole('button', { name: 'Blocked drain' }).click();
  await page.getByRole('button', { name: "Yes, I'll clear it" }).click();
  await page.reload();
  await page.getByRole('button', { name: /Check and send: Blocked drain/ }).click(); // where they left it
  await page.getByRole('button', { name: "Couldn't clear it? Send it to the city" }).click();
  await page.getByRole('button', { name: 'Send to Providence 311 +20' }).click();
  await expect(page.locator('.storm-score')).toContainText('20 points');
  expect((await saved(page)).map((p) => p.cleared)).toEqual([undefined]);
});

test('the first patrol earns a patch and an hour of them the next; each is shown once', async ({ page }) => {
  test.slow();
  await open(page, '/storm', DURING);
  await expect(page.locator('.storm-mission')).toContainText('Photograph storm damage');
  const award = page.locator('.storm-award');
  await patrol(page);
  await expect(award).toContainText('Muddy Boots');
  await expect(award).toHaveCount(0, { timeout: 8000 }); // it leaves by itself
  await patrol(page);
  await expect(award).toContainText('Overtime');
  await page.getByRole('button', { name: "I'm done" }).click();
  await expect(page.locator('.storm-score')).toContainText('Shift done!');
  await expect(page.locator('.storm-score')).toContainText('Routes cleared today: 2.');
  await page.reload();
  await page.locator('.storm-bag summary').click();
  await expect(page.locator('.storm-patches li.is-earned')).toHaveCount(2);
  await page.clock.fastForward(2000);
  await expect(award).toHaveCount(0);
});

test('points and patches from the check-ins of the first day stay', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await crewServer(page, [0, 1].map((i) => ({ corner: `c${i}`, lat: AT[i][0], lng: AT[i][1], day: '2026-12-29', at: `2026-12-29T15:0${i}:00Z` })));
  await page.evaluate(() => localStorage.setItem('fixmypvd.storm.v1', JSON.stringify({ walk: null, prints: [], patches: ['boots', 'overtime'] })));
  await page.reload();
  await expect(page.locator('.storm-score')).toContainText('10 points');
  await page.locator('.storm-bag summary').click();
  await expect(page.locator('.storm-patches li.is-earned')).toHaveCount(2);
  await expect(page.locator('.storm-shelf .storm-h')).toContainText('2 of 16');
});

test('the opening film plays once, can be skipped, and is a tap away after that', async ({ page }) => {
  await page.route('**/storm/film.mp4', () => {}); // never arrives: only the skip is tested, not the codec
  await open(page, '/storm', DURING, { film: true });
  const film = page.locator('.storm-film');
  await expect(film).toBeVisible();
  await film.getByRole('button', { name: 'Skip' }).click();
  await expect(film).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.storm-mission')).toBeVisible();
  await expect(film).toHaveCount(0);
  await page.getByRole('button', { name: 'Watch the film' }).click();
  await expect(film).toBeVisible();
});

test('the film leaves its buttons off the picture, and does not start for people who saw it on Reddit', async ({ page }) => {
  await page.route('**/storm/film.mp4', () => {});
  await open(page, '/storm?utm_source=reddit_storm', DURING, { film: true });
  await expect(page.locator('.storm-mission')).toBeVisible();
  const film = page.locator('.storm-film');
  await expect(film).toHaveCount(0);
  await page.getByRole('button', { name: 'Watch the film' }).click();
  const picture = (await film.locator('video').boundingBox())!, skip = (await film.getByRole('button', { name: 'Skip' }).boundingBox())!;
  expect(skip.y).toBeGreaterThanOrEqual(picture.y + picture.height);
  expect(skip.y + skip.height).toBeLessThanOrEqual(page.viewportSize()!.height);
});

test('nobody walks before the pictures or the video: no Skip, once per phone, then a tap away', async ({ page }) => {
  await open(page, '/storm', DURING, { film: true });
  await page.locator('.storm-film').getByRole('button', { name: 'Skip' }).click();
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  const cards = page.locator('.storm-cards'), start = cards.getByRole('button', { name: 'Start walking' });
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await page.keyboard.press('Escape'); // closing it is not finishing it
  await expect(cards).toHaveCount(0);
  await expect(camera(page)).toHaveCount(0);
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await cards.getByRole('button', { name: 'Swipe 4 pictures' }).click();
  await expect(cards).toContainText('Look for storm damage');
  for (let i = 0; i < 3; i++) {
    await expect(start).toHaveCount(0);
    await expect(cards.getByRole('button')).toHaveCount(1); // only Next
    await cards.getByRole('button', { name: 'Next' }).click(); await expect(cards.locator('.storm-cards-dots i').nth(i + 1)).toHaveClass('on');
  }
  await expect(cards.getByText('Call 911')).toBeInViewport();
  await expect(camera(page)).toHaveCount(0); // location is asked for after them
  await start.click();
  await expect(camera(page)).toBeAttached();
  await page.getByRole('button', { name: "I'm done" }).click();
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await expect(camera(page)).toBeAttached();
  await expect(cards).toHaveCount(0);
  await page.getByRole('button', { name: "I'm done" }).click();
  await page.getByRole('button', { name: 'How to play' }).click();
  await cards.getByRole('button', { name: 'Close' }).click();
  await expect(cards).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Freestyle/ })).toBeVisible();
});

test('the video instead: the walk starts once it has ended, and a video that will not play gives way to the pictures', async ({ page }) => {
  await page.addInitScript(() => { HTMLMediaElement.prototype.play = () => ((window as { broken?: boolean }).broken ? Promise.reject(new Error('no')) : Promise.resolve()); }); // the rules, not the codec
  await open(page, '/storm', DURING);
  await page.evaluate(() => localStorage.removeItem('fixmypvd.storm.how'));
  const cards = page.locator('.storm-cards');
  await page.getByRole('button', { name: /^Go on patrol/ }).click();
  await cards.getByRole('button', { name: /Watch the video/ }).click();
  await expect(cards.getByRole('button')).toHaveText(['Swipe the pictures instead']);
  await cards.locator('video').dispatchEvent('ended');
  await cards.getByRole('button', { name: 'Start walking' }).click();
  await expect(page.getByRole('heading', { name: 'Your walk' })).toHaveCount(0);
  await expect(page.locator('.storm-need')).toBeAttached();
  await page.goBack();
  await page.evaluate(() => { (window as { broken?: boolean }).broken = true; });
  await page.getByRole('button', { name: 'How to play' }).click();
  await cards.getByRole('button', { name: /Watch the video/ }).click();
  await expect(cards).toContainText('Look for storm damage');
});


test('the crew: real numbers only, a word when someone else clears a route, and what the city already knows nearby', async ({ page }) => {
  await open(page, '/storm', DURING);
  await expect(page.locator('.storm-mission')).toBeVisible();
  await expect(page.locator('.storm-crewcard')).toHaveCount(0); // no answer, no card
  let crew = { day: '2026-12-29', today: 0, yesterday: 0, people: 0, clears: 0, sent: 0 };
  await page.route(`${API}/api/storm/crew`, (r) => r.fulfill({ json: crew }));
  const min = Date.parse('2026-12-12T15:00:00Z') / 60_000;
  await page.route(`${API}/api/street/map*`, (r) => r.fulfill({ json: { v: 1, days: 30, at: DURING, total: 2, located: 2, truncated: false, firstDay: null, types: [['Pothole', 'pothole'], ['Abandoned Vehicle', 'abandoned_vehicle']], statuses: ['Submitted'],
    items: [['g1', 0, 0, min, 0, AT[0][0], AT[0][1] + 0.0002, 'Elmgrove Ave', null], ['g2', 1, 0, min, 0, SIDE[0], SIDE[1], 'Savoy St', null], ['g3', 0, 0, Date.parse('2026-12-29T17:30:00Z') / 60_000, 0, SIDE[0], SIDE[1], 'Savoy St', null]] } }));
  await page.reload();
  await expect(page.locator('.storm-crewcard')).toContainText('Nobody yet');
  await expect(page.locator('.storm-crewsum')).toHaveCount(0); // no row of zeros
  await walk(page);
  await expect(page.locator('.storm-trouble')).toContainText(/Pothole.*Reported December 12\. Still on the city's list\. No need to send it again\./);
  await expect(page.getByRole('link', { name: 'Directions' })).toHaveCount(0); // they stand at it
  await page.context().setGeolocation({ latitude: SIDE[0], longitude: SIDE[1], accuracy: 8 });
  await expect(page.locator('.storm-trouble')).toHaveCount(0); // a car is somebody's, and a report from today could be a player's: neither is shown
  crew = { ...crew, today: 2, people: 2, clears: 3 };
  await page.clock.fastForward(91_000);
  await expect(page.locator('.storm-cheer')).toContainText('The crew just cleared 3 more routes');
  await page.getByRole('button', { name: "I'm done" }).click();
  await expect(page.locator('.storm-crewcard')).toContainText('2 people so far');
});

test('problem spots: a tap opens one from any distance and zoom, with or without a location, and says what the city did', async ({ page }) => {
  await open(page, '/storm', DURING);
  const min = (d: string) => Date.parse(d) / 60_000, far = [AT[0][0] + 0.004, AT[0][1]]; // about 1,450 feet north
  await page.route(`${API}/api/street/map*`, (r) => r.fulfill({ json: { v: 1, days: 30, at: DURING, total: 3, located: 3, truncated: false, firstDay: null, types: [['Pothole', 'pothole'], ['Tree', 'tree']], statuses: ['Submitted', 'Resolved', 'Merged'],
    items: [['g1', 0, 1, min('2026-12-12T15:00:00Z'), min('2026-12-14T15:00:00Z'), far[0], far[1], '12 Elmgrove Ave', 'Filled.'], ['g2', 0, 2, min('2026-12-10T15:00:00Z'), 0, far[0], far[1], '12 Elmgrove Ave', null], ['g3', 1, 0, min('2026-12-20T15:00:00Z'), 0, 41.81806, -71.425, 'a branch fell and it is blocking the whole road here', null]] } }));
  await walk(page);
  const card = page.locator('.storm-trouble');
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: /Nearest problem spot\s*Pothole, 0\.3 mi|Nearest problem spot\s*Pothole, [\d,]+ ft/ }).click();
  await expect(page.locator('#storm-trouble-h')).toBeFocused();
  await expect(card).toContainText(/12 Elmgrove Ave/);
  await expect(card).toContainText('Reported 2 times since December 10. The city closed it and wrote:');
  await expect(card).toContainText('Filled.');
  await expect(card).toContainText('Still broken? Photograph it.');
  await expect(card.getByRole('link', { name: 'Directions' })).toHaveAttribute('href', new RegExp(`destination=${far[0].toFixed(5)},`));
  await expect(card.getByRole('link', { name: 'See the case' })).toHaveAttribute('href', '/street?case=g1');
  // The map went there: closed, then tapped in the middle of the map, then from far out.
  await card.getByRole('button', { name: 'Close' }).click();
  await expect(card).toHaveCount(0);
  await page.clock.runFor(1000);
  const middle = async () => { const b = (await page.locator('.storm-stage canvas').boundingBox())!; await page.mouse.click(b.x + (b.width - 46) / 2, b.y + (b.height + 56) / 2); };
  await middle();
  await expect(card).toContainText('12 Elmgrove Ave');
  await card.getByRole('button', { name: 'Close' }).click();
  for (let i = 0; i < 5; i++) { await page.getByRole('button', { name: 'Zoom out' }).click(); await page.clock.runFor(400); }
  await middle();
  await expect(card).toContainText('12 Elmgrove Ave');
  await page.addInitScript(() => { navigator.geolocation.watchPosition = (_ok, no) => { setTimeout(() => no?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError), 0); return 1; }; });
  await page.goto('/storm');
  await page.getByRole('button', { name: /Freestyle/ }).click();
  await expect(page.locator('.storm-need')).toBeVisible();
  await page.clock.runFor(1000);
  await middle(); // the whole city, and the tree in its middle
  await expect(card).toContainText("Reported December 20. Still on the city's list.");
  await expect(card).not.toContainText('a branch fell'); // a sentence is not an address
  await expect(card.getByRole('link', { name: 'Directions' })).toBeVisible();
});

test('without location there is no game: it says how to turn it on, and starts once it is', async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await expect(page.locator('.storm-need')).toContainText('Turn on location to play');
  await expect(camera(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Send one report without the game' })).toHaveAttribute('href', '/');
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(camera(page)).toBeAttached();
});

test('outside the city, or with a phone that is not sure where it is, there is no camera yet', async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0, 400);
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await expect(page.getByText('Finding you')).toBeVisible();
  await page.clock.fastForward(16_000);
  await expect(page.locator('.storm-need')).toContainText("We can't find you yet");
  await page.context().setGeolocation({ latitude: 42.36, longitude: -71.06, accuracy: 8 });
  await expect(page.getByText("You're outside Providence")).toBeVisible();
  await expect(camera(page)).toHaveCount(0);
  await expect(page.locator('.storm-going')).toHaveCount(0);
});

test('a phone that stops knowing where it is cannot mark the route clear until it knows again', async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  await page.getByRole('button', { name: /^Go on patrol/ }).click();
  await page.locator('.storm-offers .btn').first().click();
  await page.clock.fastForward(30 * 60_000);
  await expect(clear(page)).toBeEnabled();
  await stand(page, 1, 300);
  await page.waitForTimeout(300); // the vague answer has to arrive before its wait can be moved on
  await page.clock.fastForward(46_000);
  await expect(page.locator('.storm-need')).toContainText("We can't find you yet");
  await expect(clear(page)).toHaveCount(0);
  await stand(page, 0);
  await expect(clear(page)).toBeEnabled(); // and it is back by itself
});

test('a route can be given up, and a picked one without location says what is wrong', async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.getByRole('button', { name: /^Go on patrol/ }).click();
  await expect(page.locator('.storm-need')).toContainText('Turn on location to play');
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.locator('.storm-offers .btn').first().click();
  await page.getByRole('button', { name: 'Give up this route' }).click();
  await expect(page.locator('.storm-going')).toHaveCount(0);
  await expect(camera(page)).toBeAttached(); // freestyle from here
});

test('signed in: a finished patrol goes up by itself, with its minutes and nothing about where; an offline one waits', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  const posts = await crewServer(page);
  let tries = 0;
  await page.route(`${API}/api/storm/patrol`, (r) => { tries++; return r.abort(); });
  await patrol(page);
  await expect.poll(() => tries).toBe(1); // then it waits a minute
  expect((await patrols(page)).map((p) => p.state)).toEqual(['new']);
  await page.unroute(`${API}/api/storm/patrol`);
  const again = await crewServer(page);
  await page.clock.fastForward(61_000);
  await expect.poll(async () => (await patrols(page)).map((p) => p.state)).toEqual(['ok']);
  expect(posts).toEqual([]);
  const { minutes } = (await patrols(page))[0];
  expect(again).toEqual([[{ id: expect.any(String), minutes, day: '2026-12-29' }]]);
  await page.getByRole('button', { name: "I'm done" }).click();
  await expect(page.locator('.storm-score')).toContainText(`${minutes} points`);
  await expect(page.locator('.gate')).toHaveCount(0);
});

test('a problem opened in the form and not sent waits on the list, for no points, and can be taken off and put back', async ({ page }) => {
  await open(page, '/storm', DURING);
  await walk(page);
  await snap(page, 0, (await pictures(page, 1))[0]);
  await page.locator('.storm-what').getByRole('button', { name: 'Branch or tree down' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.locator('#address')).not.toHaveValue('');
  await page.goto('/storm');
  await expect(page.locator('.storm-todo')).toContainText('+20 when you send it.');
  await expect(page.locator('.storm-score')).not.toContainText(/[1-9]\d* points/);
  await page.getByRole('button', { name: /^Remove/ }).click();
  await expect(page.locator('.storm-todo')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: /Check and send/ })).toBeVisible();
});

test('two problems: 20 each on Send, with the photo and its own key; what the check calls junk loses them, and says why', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await page.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks: [] } }));
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [] } }));
  const sent: string[] = [];
  await page.route(`${API}/api/report`, (r) => { sent.push(r.request().postData() ?? ''); return r.fulfill({ status: 201, json: { id: `abc${sent.length}`, trackingUrl: '/r/abc', category: 'pothole', createdAt: DURING } }); });
  const pics = await pictures(page, 2);
  await walk(page);
  for (const [i, kind] of ['Pothole', 'Branch or tree down'].entries()) {
    await snap(page, i, pics[i]);
    await page.locator('.storm-what').getByRole('button', { name: kind }).click();
    await page.getByRole('button', { name: 'Send to Providence 311 +20' }).click();
    await expect(page.locator('.storm-found')).toContainText('+20');
    await expect(page.locator('.storm-pts')).toHaveText(`${20 * (i + 1)} pts`);
    await expect(camera(page)).toBeAttached(); // and the walk goes on
    await expect.poll(() => sent.length).toBe(i + 1);
  }
  const [pothole, tree] = (await saved(page)).map((p) => p.id);
  expect(sent[0]).toContain(pothole);
  expect(sent[0]).toContain('name="photo"');

  const at = '2026-12-29T18:05:00Z';
  await page.unroute(`${API}/api/me/reports*`);
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [
    { ...item(1, 'sent', at, 'pothole'), clientId: pothole, lat: 41.845, lng: -71.392, junk: null },
    { ...item(2, 'received', at, 'tree'), clientId: tree, lat: 41.8443, lng: -71.3915, junk: 'photo' },
  ] } }));
  await page.goto('/storm');
  await expect(page.locator('.storm-score')).toContainText('20 points');
  await expect(page.locator('.storm-todo')).toContainText('Points taken back: 20');
  await expect(page.locator('.storm-todo')).toContainText("The photo doesn't show it.");
  await expect(page.locator('.storm-todo').getByRole('link', { name: 'See why' })).toBeVisible();
});

test('a second problem sent too soon goes out from the storm map, and only then is it on its way', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await page.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks: [] } }));
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [] } }));
  await walk(page);
  await snap(page, 0, (await pictures(page, 1))[0]);
  let n = 0;
  await page.route(`${API}/api/report`, (r) => (++n <= 2
    ? r.fulfill({ status: 429, json: { error: 'rate_limited', reason: 'gap', retryAfterSec: 40 } })
    : r.fulfill({ status: 201, json: { id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'pothole', createdAt: DURING } })));
  await page.locator('.storm-what').getByRole('button', { name: 'Pothole' }).click();
  await page.getByRole('button', { name: 'Send to Providence 311' }).click();
  await expect(page.locator('.storm-found')).toBeVisible();
  await expect(page.getByText('1 report saved')).toHaveCount(0); // not while it may still leave by itself
  await page.clock.fastForward(9000);
  await expect(page.getByText('1 report saved')).toBeVisible();
  await expect(camera(page)).toBeAttached(); // and the walk goes on
  // The wait starts once the phone has read the answer, which may be after this line: move the clock until it is over.
  await expect(async () => {
    if (n < 3) await page.clock.fastForward(44_000);
    await expect.poll(() => n, { timeout: 1000 }).toBe(3);
  }).toPass({ timeout: 10_000 });
  await expect(page.locator('.storm-cheer')).toContainText('On its way'); // the clock stands still for it, however slow the answer
  expect(n).toBe(3);
  await expect(page.getByText('1 report saved')).toHaveCount(0);
  await page.clock.fastForward(5000);
  await expect(page.locator('.storm-cheer, .storm-news')).toHaveCount(0); // a word over the map, never a box that stays
});

test('signed out: a find is sent from its card, then a code on the same page, and it goes while the walk goes on', async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.route(`${API}/api/auth/link`, (r) => r.fulfill({ json: { sent: true } }));
  await page.route(`${API}/api/auth/code`, (r) => r.fulfill({ json: { oobCode: 'oob' } }));
  await page.route(/identitytoolkit/, (r) => r.fulfill({ json: { localId: 'u1', email: 'wes@example.com', idToken: 'x', refreshToken: 'y', expiresIn: '3600' } }));
  await page.route(`${API}/api/nearby*`, (r) => r.fulfill({ json: { items: [{ id: 'city:1', category: 'tree', categoryLabel: 'x', address: '12 Savoy St, Providence, RI', createdAt: '2026-12-29T15:00:00Z', distanceM: 12 }] } }));
  let sent = '';
  await page.route(`${API}/api/report`, (r) => { sent = r.request().postData() ?? ''; return r.fulfill({ status: 201, json: { id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'tree', createdAt: DURING } }); });
  await walk(page);
  await snap(page, 0, (await pictures(page, 1))[0]);
  await page.locator('.storm-what').getByRole('button', { name: 'Branch or tree down' }).click();
  await expect(page.locator('.storm-send')).toContainText('12 Savoy St. Same one');
  await page.getByRole('button', { name: 'Send to Providence 311' }).click();
  await page.getByLabel('Email address').fill('wes@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  expect(sent).toBe('');
  await page.locator('#sic-code').fill('204816');
  await expect.poll(() => sent).toContain('Elmgrove Ave');
  expect(sent).toContain('name="photo"');
  expect(sent).toContain('Branch or tree down.'); // the city sends back a report without a description
  await expect(camera(page)).toBeAttached();
  await expect(page.locator('.gate')).toHaveCount(0);
});

test('a guest: patrol and send without signing in, then the storm page offers to sign in and keep it', async ({ page }) => {
  await open(page, '/storm', DURING, { guest: true });
  const auth: string[] = [];
  await crewServer(page);
  await page.route(`${API}/api/storm/patrol`, (r) => { auth.push(r.request().headers().authorization); return r.fallback(); });
  await page.route(`${API}/api/report`, (r) => { auth.push(r.request().headers().authorization); return r.fulfill({ status: 201, json: { id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'tree', createdAt: DURING } }); });
  await patrol(page);
  await expect.poll(() => auth).toEqual(['Bearer gtok']);
  await snap(page, 0, (await pictures(page, 1))[0]);
  await page.locator('.storm-what').getByRole('button', { name: 'Branch or tree down' }).click();
  await page.getByRole('button', { name: 'Send to Providence 311 +20' }).click();
  await expect(page.locator('.storm-found')).toContainText('+20');
  await expect.poll(() => auth).toEqual(['Bearer gtok', 'Bearer gtok']);
  await expect(page.locator('.gate')).toHaveCount(0); // nothing asked while they walk
  await page.getByRole('button', { name: "I'm done" }).click();
  await expect(page.locator('.storm-score')).toContainText(`${20 + (await patrols(page))[0].minutes} points`);
  const offer = page.locator('.storm-score .storm-join'); // on the scoreboard
  await expect(offer).toContainText('Keep your points with FixMyPVD');
  expect((await page.locator('.storm-game').boundingBox())!.height).toBeLessThan(1000); // the whole page after a walk stays short
  await offer.getByRole('button', { name: 'Make a free account' }).click();
  await expect(page.locator('.gate-claim')).toContainText('Want to hear what the city does?');
  // Signed in on the same page: it says so.
  await page.unroute(/identitytoolkit/);
  await page.route(/identitytoolkit/, (r) => r.fulfill({ json: { localId: 'u1', email: 'wes@example.com', idToken: 'x', refreshToken: 'y', expiresIn: '3600' } }));
  await page.route(`${API}/api/auth/link`, (r) => r.fulfill({ json: { sent: true } }));
  await page.route(`${API}/api/auth/code`, (r) => r.fulfill({ json: { oobCode: 'oob' } }));
  await page.route(`${API}/api/me/claim`, (r) => r.fulfill({ json: { reports: 1 } }));
  await page.getByLabel('Email address').fill('wes@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.locator('#sic-code').fill('204816');
  await expect(offer).toContainText("You're signed in.");
  await expect(offer).toContainText('points are saved.');
  await expect(page.locator('.gate')).toHaveCount(0);
});

test('"something else" needs words, on the same card', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true });
  await walk(page);
  await snap(page, 1, (await pictures(page, 1))[0]);
  await page.locator('.storm-what').getByRole('button', { name: 'Something else' }).click();
  let sent = '';
  await page.route(`${API}/api/report`, (r) => { sent = r.request().postData() ?? ''; return r.fulfill({ status: 201, json: { id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'unsure', createdAt: DURING } }); });
  const go = page.getByRole('button', { name: 'Send to Providence 311 +20' });
  await expect(page.locator('.storm-send')).toContainText('Cole Ave');
  await expect(go).toBeDisabled();
  await page.getByLabel('What is it?').fill('A fence is lying across the sidewalk');
  await go.click();
  await expect.poll(() => sent).toContain('A fence is lying across the sidewalk');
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
  await expect(page.getByText('Saved on this phone: 1. Sign in')).toBeVisible();
  await expect(page.locator('#gate-title')).toBeVisible();
});

test('signing in with the code from the email: on this page, after the phone dropped it, and the saved report goes by itself', async ({ page }) => {
  await open(page, '/storm', DURING);
  await savedReport(page);
  await page.route(`${API}/api/auth/link`, (r) => r.fulfill({ json: { sent: true } }));
  await page.route(`${API}/api/auth/code`, (r) => (r.request().postDataJSON() as { code: string }).code === '204816' ? r.fulfill({ json: { oobCode: 'oob' } }) : r.fulfill({ status: 400, json: { error: 'invalid_code' } }));
  await page.route(/identitytoolkit/, (r) => r.fulfill({ json: { localId: 'u1', email: 'wes@example.com', idToken: 'x', refreshToken: 'y', expiresIn: '3600' } }));
  await page.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks: [] } }));
  let sent = '';
  await page.route(`${API}/api/report`, (r) => { sent = r.request().postData() ?? ''; return r.fulfill({ status: 201, json: { id: 'abc123xyz', trackingUrl: '/r/abc123xyz', category: 'pothole', createdAt: DURING } }); });
  await page.reload();
  await page.getByLabel('Email address').fill('wes@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByLabel('Code from the email').last()).toBeVisible();
  await page.reload(); // back from the mail app
  const code = page.locator('#sic-code');
  await code.fill('111111');
  await expect(page.locator('.sic').getByRole('alert')).toContainText('not the newest code');
  await code.fill('204 816');
  await expect(page.locator('.storm-news')).toContainText('On its way');
  expect(sent).toContain('99 Corrected St');
  await expect(page.locator('#gate-title')).toHaveCount(0);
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
  await expect.poll(async () => (await Promise.all([page, two].map((p) => p.getByText("Saved reports that didn't send").count()))).some(Boolean)).toBe(true);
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
  await page.getByRole('button', { name: /^Freestyle/ }).click();
  await expect(page.getByRole('heading', { name: 'Your walk' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/storm$/);
  await expect(page.getByRole('button', { name: /^Freestyle/ })).toBeVisible();
});

test('Back pressed the moment the walk opens still returns to the map', async ({ page }) => {
  await open(page, '/storm', DURING);
  await page.getByRole('button', { name: /^Freestyle/ }).evaluate((b: HTMLElement) => { b.click(); window.history.back(); });
  await expect(page).toHaveURL(/\/storm$/);
  await expect(page.getByRole('button', { name: /^Freestyle/ })).toBeVisible();
});

test('while it loads there is only blank paper: no footer in sight, no tab bar', async ({ page }) => {
  let go = () => {};
  const held = new Promise<void>((ok) => { go = ok; });
  await page.route(/assets\/StormGame-.*\.js/, async (r) => { await held; await r.continue(); });
  await open(page, '/storm', '2026-12-28T18:00:00-05:00');
  await expect(page.locator('.storm-wait')).toBeAttached();
  await expect(page.locator('.tabbar')).toBeHidden();
  await expect(page.locator('.app-footer')).not.toBeInViewport();
  go();
  await expect(page.locator('.storm-lock')).toBeVisible();
});

test('a check-in refused as too early is sent again on the next visit, once', async ({ page }) => {
  await page.addInitScript(() => { if (!localStorage.getItem('fixmypvd.storm.v1')) localStorage.setItem('fixmypvd.storm.v1', JSON.stringify({ walk: null, prints: [{ id: 'c1', thumb: '', day: '2026-12-29', lat: 41.8443, lng: -71.3915, corner: 'c-101', place: 'Cole Ave & Faunce Dr', hood: 'Blackstone', kind: 'checkin', dhash: null, state: 'no', why: 'closed' }] })); });
  let n = 0, shut = true;
  await open(page, '/', DURING, { signedIn: true });
  await crewServer(page);
  await page.route(`${API}/api/storm/checkin`, (r) => { n++; return shut ? r.fulfill({ status: 403, json: { error: 'storm_closed' } }) : r.fulfill({ json: { checks: [] } }); });
  await page.goto('/storm');
  await expect.poll(() => n).toBe(1);
  await expect.poll(async () => (await saved(page))[0]).toMatchObject({ state: 'no', why: 'closed' });
  await page.clock.runFor(5000);
  expect(n).toBe(1); // still no: not asked over and over
  shut = false;
  await page.reload();
  await expect.poll(async () => (await saved(page))[0].state).toBe('ok');
  expect(n).toBe(2);
});

test('without the map the page still says what to look for', async ({ page }) => {
  await page.route('**/storm/city.json', (r) => r.fulfill({ status: 500, body: '' }));
  await open(page, '/storm', DURING);
  await expect(page.locator('.storm-row')).toHaveCount(7);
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

test('a link brings its own route: the only one offered, kept once taken, and others when asked', async ({ page }) => {
  await open(page, '/storm?via=41.84431,-71.3892;41.84253,-71.39687', DURING);
  await page.context().grantPermissions(['geolocation']);
  await stand(page, 0);
  await page.getByRole('button', { name: /^Go on patrol/ }).click();
  await expect(page.locator('.storm-offers li')).toHaveCount(1);
  await expect(page.locator('.storm-offers .storm-kind')).toHaveText('Your route');
  await page.getByRole('button', { name: 'Show me three more' }).click();
  await expect(page.locator('.storm-offers li')).not.toHaveCount(1);
  await expect(page.locator('.storm-offers')).not.toContainText('Your route');
  await page.reload(); // back on the first screen, with the link's route again
  await page.getByRole('button', { name: /^Go on patrol/ }).click();
  await page.locator('.storm-offers .btn').click();
  await expect(clear(page)).toBeDisabled();
  await page.reload();
  await page.getByRole('button', { name: 'Back to your route' }).click();
  await page.clock.fastForward(60 * 60_000);
  await clear(page).click();
  await expect(page.locator('.storm-cheer')).toContainText('Route clear.');
});
