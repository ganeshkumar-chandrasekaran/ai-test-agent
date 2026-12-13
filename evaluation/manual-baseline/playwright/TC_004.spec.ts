// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
import { test, expect } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing ${k}`); return v; };

test('TC_004: Search returns matching products', async ({ page }) => {
  await page.goto(`${BASE}/products.html`);
  await page.getByPlaceholder('Search products').fill('Laptop');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('#resultSummary')).toHaveText('2 products found');
});
