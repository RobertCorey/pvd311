import { test, expect, type Page } from '@playwright/test';
import { SESSION } from './street-mocks';

// The After-Storm Walk (shared/storm.ts): /storm, the home banner, and reports that go out by themselves one after another.
const API = 'https://pvd311-worker.pvd311-worker.workers.dev';
const DURING = '2026-12-29T13:00:00-05:00';

async function open(page: Page, path: string, at: string, o: { items?: object[]; signedIn?: boolean } = {}) {
  await page.clock.install({ time: new Date(at) });
  if (o.signedIn) await page.addInitScript((s) => localStorage.setItem('fixmypvd.session', JSON.stringify(s)), { ...SESSION, expiresAt: Date.parse('2027-06-01') });
  await page.route('https://api.fixmypvd.org/**', (r) => r.abort());
  await page.route(`${API}/**`, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.route(`${API}/api/me/reports*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: o.items ?? [] }) }));
  await page.goto(path);
}
const item = (n: number, status: string, createdAt = '2026-12-29T17:00:00Z', category = 'graffiti') => ({ id: `r${n}`, category, categoryLabel: 'x', address: 'x', createdAt, status });

test('the home banner shows only during the walk and opens /storm; a kind opens the report form', async ({ page }) => {
  await open(page, '/', DURING);
  await page.locator('.storm-banner').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('The After-Storm Walk');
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

test('your count: every kind sent during the walk, not rejected or earlier ones', async ({ page }) => {
  await open(page, '/storm', DURING, { signedIn: true, items: [item(1, 'sent'), item(2, 'sent', undefined, 'pothole'), item(3, 'received'), item(4, 'rejected'), item(5, 'sent', '2026-12-20T12:00:00Z')] });
  await expect(page.locator('.storm-mine')).toHaveText('2 reports from your walk sent to the city1 more on the way');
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
