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

async function world(page: Page, o: { guest?: boolean; gsi?: 'ok' | 'fail'; link?: { status: number; json: object }; idp?: object } = {}) {
  await page.route(/api\.fixmypvd\.org|arcgis\.com|openstreetmap\.org\/\d/, (r) => r.abort());
  await page.route(`${API}/**`, (r) => r.fulfill({ status: 404, json: {} }));
  await page.route('https://accounts.google.com/**', (r) => (o.gsi === 'fail' ? r.abort() : r.fulfill({ contentType: 'text/javascript', body: GSI })));
  // An anonymous login of its own; the real one above is asked for by address or credential.
  await page.route(`${API}/api/me`, (r) => (o.guest === false ? r.fulfill({ status: 429, json: { error: 'guest_limit' } }) : r.fulfill({ json: { uid: 'g1', email: null, prefs: {}, addresses: [], quota: null } })));
  await page.route(`${API}/api/auth/link`, (r) => r.fulfill(o.link ?? { json: { sent: true } }));
  await page.route(`${API}/api/auth/code`, (r) => r.fulfill({ json: { oobCode: 'oob' } }));
  await page.route(/identitytoolkit/, (r) => r.fulfill({ json: r.request().url().includes('accounts:signUp') ? { localId: 'g1', idToken: 'gtok', refreshToken: 'grt', expiresIn: '3600' } : o.idp ?? { localId: 'u1', email: 'wes@example.com', idToken: 'tok', refreshToken: 'rt', expiresIn: '3600' } }));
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
/** Both measured in the same frame: the card may still be scrolling into view. */
async function boxes(page: Page) {
  await expect(google(page)).toBeVisible();
  return page.evaluate(() => {
    const at = (el: Element) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; };
    return { g: at(document.querySelector('.gsi-btn button')!), e: at(document.querySelector('#gate-email, #account-email')!) };
  });
}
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
    const { g, e } = await boxes(page);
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
  await expect(page.locator('.gate').getByRole('alert')).toContainText('still send it as a guest');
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
  await page.locator('.storm-join').getByRole('button', { name: 'Make a free account' }).click(); // the offer under the score opens the card
  const { g, e } = await boxes(page);
  expect(g.y + g.height).toBeLessThan(e.y);
  await google(page).click();
  await expect(page.locator('.gate')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('fixmypvd.storm.v1'))).toContain('Cole Ave & Faunce Dr');
  await expect.poll(() => JSON.stringify(sent)).toContain('41.8443');
  await expect(page.locator('.storm-join')).toContainText("You're signed in.");
});

const REPORT = { id: 'abc123xyz0', category: 'missed_trash', categoryLabel: 'x', address: '25 Dorrance St', lat: null, lng: null, photoUrl: null, createdAt: '2026-12-29T17:00:00Z', status: 'received', portalCaseId: null, portalStatus: null, timeline: [], nextUpdateHint: null, mine: true, following: false, editable: true, description: 'bins' };

test('send as a guest: one tap from the gate, then the report page offers to claim it, and claiming moves the guest first', async ({ page }) => {
  await world(page);
  await page.route(`${API}/api/report`, (r) => r.fulfill({ status: 201, json: { id: REPORT.id, trackingUrl: `/r/${REPORT.id}`, category: 'missed_trash', createdAt: REPORT.createdAt } }));
  await page.route(`${API}/api/reports/${REPORT.id}`, (r) => r.fulfill({ json: REPORT }));
  const claims: { auth: string; body: unknown }[] = [];
  let up = false;
  await page.route(`${API}/api/me/claim`, (r) => { claims.push({ auth: r.request().headers()['authorization'], body: r.request().postDataJSON() }); return up ? r.fulfill({ json: { reports: 1 } }) : r.fulfill({ status: 500, json: {} }); });
  await toGate(page);
  const [req] = await Promise.all([page.waitForRequest(`${API}/api/report`), page.getByRole('button', { name: 'Send as a guest' }).click()]);
  expect(req.headers()['authorization']).toBe('Bearer gtok');
  await expect(page).toHaveURL(new RegExp(`/r/${REPORT.id}$`));
  await expect(page.locator('.gate-claim')).toContainText('Want to hear what the city does?');
  await expect(page.locator('.header-link', { hasText: 'Sign in' })).toBeVisible(); // a guest is not an account
  await google(page).click();
  await expect(page.locator('.gate')).toHaveCount(0);
  expect(claims).toEqual([{ auth: 'Bearer tok', body: { guestToken: 'gtok' } }]);
  // The server was down for it: the next visit tries again, then lets go of the guest.
  up = true;
  await page.reload();
  await expect.poll(() => claims.length, { timeout: 6000 }).toBe(2);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('fixmypvd.guest'))).toBeNull();
});

test('no more guests on this network: the gate says so and nothing is sent', async ({ page }) => {
  await world(page, { guest: false });
  let sent = false;
  page.on('request', (r) => { if (r.url() === `${API}/api/report`) sent = true; });
  await toGate(page);
  await page.getByRole('button', { name: 'Send as a guest' }).click();
  await expect(page.locator('.gate').getByRole('alert')).toContainText('Too many guests');
  expect(sent).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('fixmypvd.session'))).toBeNull();
});

test('a guest: /account asks to sign in, /my lists their reports with the claim card', async ({ page }) => {
  await world(page);
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ json: { items: [REPORT] } }));
  await page.addInitScript(() => { if (!localStorage.getItem('fixmypvd.session')) localStorage.setItem('fixmypvd.session', JSON.stringify({ uid: 'g1', email: null, idToken: 'gtok', refreshToken: 'grt', expiresAt: Date.now() + 3_600_000, provider: 'guest', guest: true })); });
  await page.goto('/account');
  await expect(google(page)).toBeVisible();
  await page.goto('/my');
  await expect(page.locator('.my-row')).toHaveCount(1);
  await expect(page.locator('.gate-claim')).toBeVisible();
  await expect(page.locator('.tabbar')).toBeVisible();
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
