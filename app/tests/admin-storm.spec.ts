import { test, expect } from '@playwright/test';
import { mockAdmin, stormWatch, API } from './admin-mocks';

// /admin → Storm: who is playing the storm event and what became of their reports (GET /api/admin/storm, mocked).
test.beforeEach(async ({ page }) => { await mockAdmin(page); });

test('storm: numbers leave Rob out, players show their reports and outcomes, picking one narrows the feed', async ({ page }) => {
  await page.goto('/admin#storm');
  const tab = page.locator('.admin-storm');
  await expect(tab.locator('.sw-tile').first()).toContainText('1Out now');
  await expect(tab.locator('.sw-tile').nth(3)).toContainText('2 since it opened');
  await expect(tab.locator('.sw-tile').nth(5)).toContainText('4 since it opened, 1 with the city');
  const players = tab.locator('.sw-player');
  await expect(players.locator('.sw-name')).toHaveText(['Guest 1', 'a.very.long.neighbor.address@example.com', 'You']);
  await expect(players.first().locator('.sw-pill')).toHaveText(['With the city', 'On its way', "Didn't go through"]);
  await expect(players.nth(1).locator('.sw-pill')).toHaveText('Waiting for you');
  const feed = tab.locator('.sw-events');
  await expect(feed).toContainText('Guest 1 checked in at Gano St & Wickenden St');
  await expect(feed).toContainText('Someone opened the page from Reddit');
  await expect(tab.locator('.sw-mapbox path.leaflet-interactive')).toHaveCount(9);
  await players.nth(1).locator('.sw-who').click();
  await expect(feed).not.toContainText('Guest 1');
  await expect(feed).not.toContainText('Someone');
  await expect(tab.locator('.sw-mapbox path.leaflet-interactive')).toHaveCount(2);
  await tab.getByRole('button', { name: 'Show everyone' }).click();
  await players.first().locator('.sw-report').first().click();
  await expect(page).toHaveURL(/#reports\?q=wwwwwwwwwww1$/);
});

test('storm: a failed refresh keeps the last numbers; no analytics and no players read as that', async ({ page }) => {
  let n = 0;
  await page.route(`${API}/api/admin/storm`, (r) => (n++ ? r.fulfill({ status: 500, body: '{}' }) : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...stormWatch(), players: [], page: null }) })));
  await page.goto('/admin#storm');
  const tab = page.locator('.admin-storm');
  await expect(tab).toContainText('Nobody has cleared a route or sent anything yet.');
  await expect(tab).toContainText('page visits unavailable');
  await tab.getByRole('button', { name: 'Refresh' }).click();
  await expect(tab.getByRole('alert')).toContainText("Couldn't refresh");
  await expect(tab.locator('.sw-tile')).toHaveCount(6);
});
