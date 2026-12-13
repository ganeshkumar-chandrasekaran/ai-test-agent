// MANUAL BASELINE – hand-written the way a QA engineer would automate this case (no agent involved).
import { test, expect } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Missing ${k}`); return v; };

test('TC_201: Patient can book an appointment', async ({ page }) => {
  await page.goto(`${BASE}/book.html`);
  await page.getByLabel('Patient name').fill('Asha Rao');
  await page.getByLabel('Department').selectOption('Cardiology');
  await page.getByLabel('Preferred date').fill('2027-01-15');
  await page.getByLabel('I agree to the clinic terms').check();
  await page.getByRole('button', { name: 'Book appointment' }).click();
  await expect(page.getByRole('status')).toHaveText('Appointment confirmed for Asha Rao in Cardiology on 2027-01-15');
});
