// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
import { test, expect } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing ${k}`); return v; };

test('TC_202: Patient name is required', async ({ page }) => {
  await page.goto(`${BASE}/book.html`);
  await page.getByLabel('Department').selectOption('Dermatology');
  await page.getByLabel('I agree to the clinic terms').check();
  await page.getByRole('button', { name: 'Book appointment' }).click();
  await expect(page.getByRole('status')).toHaveText('Patient name is required');
});
