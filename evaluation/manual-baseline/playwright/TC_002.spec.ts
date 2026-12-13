// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
import { test, expect } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing ${k}`); return v; };

test('TC_002: Login fails with wrong password', async ({ page }) => {
  await page.goto(`${BASE}/login.html`);
  await page.getByLabel('Username').fill(env('DEMO_USERNAME'));
  await page.getByLabel('Password').fill(env('DEMO_INVALID_PASSWORD'));
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.locator('#loginError')).toHaveText('Invalid username or password');
});
