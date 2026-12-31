import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';

const API = 'https://pvd311-worker.pvd311-worker.workers.dev';
async function open(page: Page, up: boolean) {
  await page.clock.setFixedTime(new Date('2027-01-02T12:00:00-05:00'));
  await page.route(/api\.fixmypvd\.org/, (r) => r.abort());
  await page.route(`${API}/**`, (r) => {
    const path = new URL(r.request().url()).pathname;
    if (up && path === '/api/stats') return r.fulfill({ json: { filed: 41 } });
    if (up && path === '/api/storm/crew') return r.fulfill({ json: { day: '2027-01-02', today: 1, yesterday: 1, people: 7, clears: 4, sent: 21 } });
    return r.fulfill({ status: 503, json: {} });
  });
  await page.goto('/media');
}

test('media kit: live numbers with their time, and every download exists', async ({ page }) => {
  await open(page, true);
  await expect(page).toHaveTitle('Media kit · FixMyPVD');
  await expect(page.locator('.media-numbers dd')).toHaveText(['41', '21', '7']);
  await expect(page.locator('.media')).toContainText('January 2, 2027 at 12:00');
  const files = await page.locator('.media-save').evaluateAll((l) => l.map((a) => a.getAttribute('href')!));
  expect(files.length).toBe(35);
  for (const f of files) expect(existsSync(`public${f}`), f).toBe(true);
  await expect(page.locator('.media-badges figure')).toHaveCount(19);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('media kit: without the API, the numbers of the day it was written, dated so', async ({ page }) => {
  await open(page, false);
  await expect(page.locator('.media-numbers dd')).toHaveText(['30', '10', '3']);
  await expect(page.locator('.media')).toContainText('December 31, 2026 at 4:15');
});
