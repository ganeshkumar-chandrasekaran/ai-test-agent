// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
import { test, expect } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing ${k}`); return v; };

test('TC_005: Add a product to the cart', async ({ page }) => {
  await page.goto(`${BASE}/products.html`);
  await page.getByRole('button', { name: 'Add to Cart' }).first().click();
  await expect(page.locator('#cartCount')).toHaveText('1');
});
