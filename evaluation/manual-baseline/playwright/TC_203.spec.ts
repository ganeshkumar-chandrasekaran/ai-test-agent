// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
import { test, expect } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing ${k}`); return v; };

test('TC_203: Consent is required before booking', async ({ page }) => {
  await page.goto(`${BASE}/book.html`);
  await page.getByLabel('Patient name').fill('Ravi Kumar');
  await page.getByLabel('Department').selectOption('Orthopaedics');
  await page.getByRole('button', { name: 'Book appointment' }).click();
  await expect(page.getByRole('status')).toHaveText('Please accept the clinic terms');
});
