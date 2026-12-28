import { test, expect, type Page } from '@playwright/test';
import { isInAppBrowser } from '../src/lib/inApp';
import { SESSION } from './street-mocks';

// Every way in (Google, the emailed code, the emailed link) from the report form, /account and the storm game, and that
// the report or walk is still there afterwards. Google's script, our Worker and Firebase are stubbed.
const API = 'https://pvd311-worker.pvd311-worker.workers.dev';
const DURING = '2026-12-29T13:00:00-05:00';
const UA = {
  chrome: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  webview: 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP1A.250505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36',
  safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  iosApp: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 380.0.0.28.104',
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.38 Mobile/15E148 Safari/604.1',
  ipadApp: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
};
/** Google's script, as far as we use it: a button that answers with a credential when tapped. */
const GSI = `window.google={accounts:{id:{initialize(o){window.__cb=o.callback},renderButton(el,o){const b=document.createElement('button');b.type='button';b.textContent='Continue with Google';b.style.cssText='height:44px;width:'+o.width+'px';b.onclick=()=>window.__cb({credential:'g'});el.replaceChildren(b)},prompt(){}}}}`;

async function world(page: Page, o: { gsi?: 'ok' | 'fail'; link?: { status: number; json: object }; idp?: object } = {}) {
  await page.route(/api\.fixmypvd\.org|arcgis\.com|openstreetmap\.org\/\d/, (r) => r.abort());
  await page.route(`${API}/**`, (r) => r.fulfill({ status: 404, json: {} }));
  await page.route('https://accounts.google.com/**', (r) => (o.gsi === 'fail' ? r.abort() : r.fulfill({ contentType: 'text/javascript', body: GSI })));
  await page.route(`${API}/api/auth/link`, (r) => r.fulfill(o.link ?? { json: { sent: true } }));
  await page.route(`${API}/api/auth/code`, (r) => r.fulfill({ json: { oobCode: 'oob' } }));
  await page.route(/identitytoolkit/, (r) => r.fulfill({ json: o.idp ?? { localId: 'u1', email: 'wes@example.com', idToken: 'tok', refreshToken: 'rt', expiresIn: '3600' } }));
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [] } }));
  await page.route(`${API}/api/storm/me`, (r) => r.fulfill({ json: { checks: [] } }));
}
/** A finished report, Send tapped while signed out. */
async function toGate(page: Page) {
  await page.goto('/');
  await page.click('.cat-tile[data-group="trash"]');
  await page.click('.type-row[data-category="missed_trash"]');
  await page.fill('#address', '25 Dorrance St');
  await page.fill('#description', 'bins not collected');
  await page.getByRole('button', { name: 'Send to Providence 311' }).click();
  await expect(page.locator('.gate')).toBeVisible();
}
const google = (page: Page) => page.getByRole('button', { name: 'Continue with Google' });
const email = (page: Page) => page.getByRole('textbox', { name: 'Email address' });
async function askCode(page: Page) {
  await email(page).fill('wes@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.locator('#sic-code')).toBeVisible();
}
/** Signed in, and the report is whole and one tap from being sent. */
async function sends(page: Page) {
  await expect(page.locator('.gate')).toHaveCount(0);
  await expect(page.locator('.submit-bar')).toContainText("You're signed in");
  await expect(page.locator('#address')).toHaveValue('25 Dorrance St');
  const [req] = await Promise.all([page.waitForRequest(`${API}/api/report`), page.getByRole('button', { name: 'Send to Providence 311' }).click()]);
  expect(req.postData()).toContain('bins not collected');
}

test("other apps' browsers are told from real ones", () => {
  for (const k of ['webview', 'iosApp', 'instagram'] as const) expect(isInAppBrowser({ userAgent: UA[k] }), k).toBe(true);
  for (const k of ['chrome', 'safari', 'chromeIos', 'mac'] as const) expect(isInAppBrowser({ userAgent: UA[k], maxTouchPoints: 5 }), k).toBe(false);
  expect(isInAppBrowser({ userAgent: UA.ipadApp, maxTouchPoints: 5 })).toBe(true);
  expect(isInAppBrowser({ userAgent: UA.iosApp, standalone: true }), 'our own app on the Home Screen').toBe(false);
});

for (const path of ['report', 'account'] as const) {
  test(`${path}: Google comes first, fits a small phone, and signs in`, async ({ page }) => {
    await world(page);
    await page.setViewportSize({ width: 320, height: 640 });
    if (path === 'report') await toGate(page); else await page.goto('/account?returnTo=%2Fabout');
    const g = (await google(page).boundingBox())!, e = (await email(page).boundingBox())!;
    expect(g.y + g.height).toBeLessThan(e.y);
    expect(g.x).toBeGreaterThanOrEqual(0);
    expect(g.x + g.width).toBeLessThanOrEqual(e.x + e.width + 1);
    await google(page).click();
    if (path === 'report') await sends(page); else await expect(page).toHaveURL(/\/about$/);
  });
}

for (const app of ['webview', 'iosApp'] as const) {
  test.describe(app, () => {
    test.use({ userAgent: UA[app] });
    test(`inside another app (${app}): no Google anywhere, and the code sends the report`, async ({ page }) => {
      await world(page);
      let asked = false;
      page.on('request', (r) => { if (r.url().includes('accounts.google.com')) asked = true; });
      await page.goto('/account');
      await expect(email(page)).toBeVisible();
      await toGate(page);
      await expect(page.locator('.gsi')).toHaveCount(0);
      await askCode(page);
      await expect(page.locator('.gsi')).toHaveCount(0);
      expect(asked).toBe(false);
      await page.locator('#sic-code').fill('204816');
      await sends(page);
    });
  });
}

test("Google's script blocked: its place goes away and email is still there", async ({ page }) => {
  await world(page, { gsi: 'fail' });
  await toGate(page);
  await expect(page.locator('.gsi')).toHaveCount(0);
  await askCode(page);
});

test('Google refusing an address says to use the code', async ({ page }) => {
  await world(page, { idp: { needConfirmation: true, email: 'wes@example.com' } });
  await toGate(page);
  await google(page).click();
  await expect(page.locator('.gate').getByRole('alert')).toContainText('needs the email code');
  await expect(email(page)).toBeVisible();
});

test("the day's emails used up: the gate says so, with Google and without", async ({ page }) => {
  await world(page, { link: { status: 503, json: { error: 'email_limit' } } });
  await toGate(page);
  await email(page).fill('wes@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.locator('.gate').getByRole('alert')).toContainText('Use Google instead');
  await page.unroute('https://accounts.google.com/**');
  await page.route('https://accounts.google.com/**', (r) => r.abort());
  await page.goto('/account');
  await expect(page.locator('.gsi')).toHaveCount(0);
  await email(page).fill('wes@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.locator('.account').getByRole('alert')).toContainText('try again tomorrow');
});

test('the phone drops the page while they read the code: it comes back at the code box, report and all', async ({ page }) => {
  await world(page);
  await toGate(page);
  await askCode(page);
  await page.reload();
  await expect(page.locator('#address')).toHaveValue('25 Dorrance St');
  await expect(google(page)).toBeVisible(); // no email? Google is still a way in
  await page.locator('#sic-code').fill('204816');
  await sends(page);
});

test('Back from a sign-in page that led nowhere: the report is still at its sign-in', async ({ page }) => {
  await world(page);
  await toGate(page);
  await page.goto('/about');
  await page.goBack();
  await expect(page.locator('.gate')).toBeVisible();
  await expect(page.locator('#address')).toHaveValue('25 Dorrance St');
});

test('coming back another time: the unsent report is offered on the first screen, and can be deleted', async ({ page }) => {
  await world(page);
  await toGate(page);
  await page.goto('/');
  await expect(page.getByText("This report isn't sent yet:")).toBeVisible();
  await page.getByRole('button', { name: 'Finish sending it' }).click();
  await expect(page.locator('.gate')).toBeVisible();
  await expect(page.locator('#description')).toHaveValue('bins not collected');
  await page.goto('/');
  await page.getByRole('button', { name: 'Delete it' }).click();
  await expect(page.getByText("This report isn't sent yet:")).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.cat-tile').first()).toBeVisible();
  await expect(page.getByText("This report isn't sent yet:")).toHaveCount(0);
});

test("the email's link in the same browser: its tab gets the report, and the first tab notices too", async ({ page, context }) => {
  await world(page);
  await toGate(page);
  await askCode(page);
  const two = await context.newPage();
  await world(two);
  await two.goto('/account?returnTo=%2F%3Fresume%3D1&mode=signIn&oobCode=x');
  await expect(two.locator('.submit-bar')).toContainText("You're signed in");
  await expect(two.locator('#address')).toHaveValue('25 Dorrance St');
  await sends(page); // the tab they started on
});

test('storm game: Google first on its sign-in card, and the walk is kept', async ({ page }) => {
  await page.clock.install({ time: new Date(DURING) });
  await page.addInitScript(() => {
    localStorage.setItem('fixmypvd.storm.film', '1'); localStorage.setItem('fixmypvd.storm.how', '1');
    if (!localStorage.getItem('fixmypvd.storm.v1')) localStorage.setItem('fixmypvd.storm.v1', JSON.stringify({ walk: null, prints: [{ id: 'p1', thumb: '', day: '2026-12-29', lat: 41.8443, lng: -71.3915, corner: 'x1', place: 'Cole Ave & Faunce Dr', hood: 'Blackstone', kind: 'checkin', dhash: null, state: 'new' }] }));
  });
  await world(page);
  let sent: unknown = null;
  await page.route(`${API}/api/storm/checkin`, (r) => { sent = r.request().postDataJSON(); return r.fulfill({ json: { checks: [] } }); });
  await page.goto('/storm');
  const g = (await google(page).boundingBox())!, e = (await email(page).boundingBox())!;
  expect(g.y + g.height).toBeLessThan(e.y);
  await google(page).click();
  await expect(page.locator('.gate')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('fixmypvd.storm.v1'))).toContain('Cole Ave & Faunce Dr');
  await expect.poll(() => JSON.stringify(sent)).toContain('41.8443');
});

test('signed out in one tab, signed out in the other', async ({ page, context }) => {
  await world(page);
  await page.goto('/about');
  await page.evaluate((s) => localStorage.setItem('fixmypvd.session', JSON.stringify(s)), { ...SESSION, expiresAt: Date.now() + 3_600_000 });
  await page.reload();
  const two = await context.newPage();
  await world(two);
  await two.goto('/about');
  await expect(two.locator('.header-link', { hasText: 'Account' })).toBeVisible();
  await page.evaluate(() => localStorage.removeItem('fixmypvd.session'));
  await expect(two.locator('.header-link', { hasText: 'Sign in' })).toBeVisible();
});
