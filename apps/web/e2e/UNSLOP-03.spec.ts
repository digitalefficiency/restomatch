import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { he } from '../lib/i18n/messages/automations/he';
import { en } from '../lib/i18n/messages/automations/en';

/**
 * UNSLOP-03 · item 19: the automations are one list. Every row is a name, one sentence and one
 * grey line; the switch says on / off by itself (44 × 26, a 44 px touch area); a reader who has
 * no switch still sees the state. The role names are the area, not the person.
 */
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const PATH = '/dashboard/settings/automations';

async function signIn(context: BrowserContext, page: Page, role: string, locale: 'he' | 'en' = 'he') {
  const base = test.info().project.use.baseURL!;
  await context.addCookies([
    { name: 'rm_cookie_consent', value: 'necessary', url: base },
    { name: 'rm_locale', value: locale, url: base },
  ]);
  const csrf = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
  const res = await page.request.post('/api/auth/callback/credentials', {
    form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
    maxRedirects: 0,
  });
  expect(res.status(), `password sign-in for ${role}`).toBeLessThan(400);
}

test('owner: the switch is the only on / off sign, and the grey line says when, to whom and the last run', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(context, page, 'owner');
  await page.goto(PATH);

  const row = page.locator('[data-automation=priceAlerts]');
  await expect(row).toContainText(`${he.items.priceAlerts.when}, לבעלים ולניהול, ${he.row.withIls}. `);
  await expect(row.getByText(he.row.on, { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-automation=receiverBrief]').getByText(he.row.off, { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-automation=matchAlerts]')).toContainText(he.row.always);
  await expect(page.locator('[data-automation=eveningDigest]')).toContainText('סיכום יומי');

  const sw = row.getByRole('switch');
  const area = (await sw.boundingBox())!;
  const track = (await sw.locator('> span').boundingBox())!;
  expect(area.height).toBeGreaterThanOrEqual(44);
  expect([Math.round(track.width), Math.round(track.height)]).toEqual([44, 26]);
});

test('a row that never ran shows no count of this week', async ({ context, page }) => {
  await signIn(context, page, 'owner');
  await page.goto(PATH);
  const rows = page.locator('[data-automation]').filter({ hasText: he.row.neverRan });
  await expect(rows.first()).toBeVisible();
  for (const text of await rows.allInnerTexts()) expect(text).not.toContain('השבוע:');
});

test('manager (no switch): the state stays readable', async ({ context, page }) => {
  await signIn(context, page, 'manager');
  await page.goto(PATH);
  await expect(page.locator('[data-automation=priceAlerts]').getByText(he.row.on, { exact: true })).toBeVisible();
  await expect(page.locator('[data-automation=receiverLateNotice]').getByText(he.row.off, { exact: true })).toBeVisible();
  await expect(page.getByRole('switch')).toHaveCount(0);
});

test('English says the same', async ({ context, page }) => {
  await signIn(context, page, 'owner', 'en');
  await page.goto(PATH);
  await expect(page.locator('[data-automation=priceAlerts]')).toContainText(
    `${en.items.priceAlerts.when}, to the owner and manager, ${en.row.withIls}. `,
  );
});
