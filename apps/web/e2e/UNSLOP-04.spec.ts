import { expect, test, type Page } from '@playwright/test';
import { OWNER_STATE } from './env';
import { collectPageErrors } from './helpers';
import { explorerQuery, monthQuery, seededLeakMonth } from './seededMonth';

/**
 * UNSLOP-04 · the leak screen, the monthly report and the colour of asked-for money (items 11 and 15 of
 * docs/ux/unslop/AUDIT.he.md), on the seeded demo:
 *  - one title, one row of three controls, one card with the leak, and the list under it;
 *  - the controls work by keyboard, and nothing the old bar could do is lost;
 *  - the list adds up, and its changes are in shekels;
 *  - only money that came back is green, and nothing scrolls sideways at 390.
 * Amounts come from the seed (dated relative to today), so the spec checks invariants.
 */
test.use({ storageState: OWNER_STATE });
test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: baseURL! }]);
});

const agora = (n: number) => Math.round(n * 100);
const plain = (s: string) => s.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/[\s\u00a0\u202f]+/g, ' ').trim();

async function openLeaks(page: Page): Promise<string> {
  const q = explorerQuery(await seededLeakMonth(page.request));
  await page.goto(`/dashboard/leaks${q}`);
  await expect(page.getByTestId('leak-card')).toBeVisible();
  return q;
}

test('the number comes first: one title, three controls, one card in the home’s words', async ({ page }) => {
  const errors = collectPageErrors(page);
  await openLeaks(page);
  await expect(page.locator('main h1')).toHaveCount(1);
  await expect(page.locator('main')).not.toContainText('פילוח הדליפה');
  await expect(page.getByTestId('view-bar').locator('button')).toHaveCount(3);
  await expect(page.getByTestId('view-filter')).toHaveText(/^סינון/);
  await expect(page.locator('main a[href="/dashboard/leaks/claims"]')).toHaveCount(0);

  const card = page.getByTestId('leak-card');
  const exact = Number(await card.getByTestId('explorer-leak').getAttribute('data-amount'));
  expect(plain(await card.getByTestId('explorer-pct').innerText())).toMatch(/^[\d.]+% מהרכש שנבדק, מתוך [\d,]+ ₪ לפני מע״מ$/);
  await expect(card.getByTestId('explorer-checked')).toContainText('נבדק');

  // "איך הגענו לסכום?" opens in place, and holds the figures of the three cards that went.
  const toggle = card.getByTestId('explorer-why-toggle');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(card.getByTestId('hero-calc-total')).toBeVisible();
  const total = await card.locator('[data-money-sum-of="hero-calc"]').getAttribute('data-money-agorot');
  expect(Number(total), 'the calculation ends on the number').toBe(agora(exact));
  expect(errors).toEqual([]);
});

test('the list: rows add up to the total, a change is in shekels with one arrow, a group at zero stays', async ({ page }) => {
  const q = await openLeaks(page);
  const rows = await page.getByTestId('chart-row').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-amount'))));
  expect(rows.reduce((s, v) => s + agora(v), 0)).toBe(agora(Number(await page.getByTestId('chart-total').getAttribute('data-amount'))));
  const list = page.locator('tr:has([data-testid="chart-row"])');
  for (const row of await list.all()) {
    // The change stands in its own column, and under the amount where the table is narrow (DS3-08): one of the two shows.
    const change = row.locator('[data-delta]').filter({ visible: true });
    if ((await change.count()) === 0) continue;
    expect(plain(await change.innerText())).toMatch(/^(עלייה|ירידה) של [\d,]+ ₪$|^ללא שינוי/);
    await expect(change.locator('svg')).toHaveCount(1);
  }
  // A group that leaks nothing now is in the list only because it did before.
  const zeros = list.filter({ has: page.locator('[data-amount="0"]') });
  for (const row of await zeros.all()) expect(plain(await row.innerText())).toMatch(/ירידה של|ללא שינוי/);

  // Another cut of the same leak: the total does not move.
  const before = await page.getByTestId('chart-total').getAttribute('data-amount');
  await page.getByTestId('view-group').selectOption('type');
  await expect(page).toHaveURL(/[?&]g=type/);
  await expect(page.locator('[data-view-region][aria-busy]')).toHaveCount(0);
  expect(await page.getByTestId('chart-total').getAttribute('data-amount')).toBe(before);
  expect(q).toBeDefined();
});

test('by keyboard: the period, the filter and the menu open, close with Esc and give the focus back', async ({ page }) => {
  await openLeaks(page);
  for (const id of ['view-period', 'view-filter', 'view-more']) {
    const button = page.getByTestId(id);
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toBeFocused();
  }
});

test('nothing is lost: filters, compare and reset in "סינון"; export, saved views and full screen in "⋯"', async ({ page }) => {
  await openLeaks(page);
  await page.getByTestId('view-filter').click();
  const filter = page.getByRole('group', { name: 'סינון', exact: true });
  for (const name of ['ספק:', 'קטגוריה:', 'סוג פער:', 'חומרה:', 'סטטוס:']) await expect(filter.getByText(name, { exact: true })).toBeVisible();
  await filter.getByText('חומרה:', { exact: true }).click();
  await filter.getByRole('checkbox').first().check();
  await expect(page).toHaveURL(/[?&]sev=/);
  await expect(page.getByTestId('view-filter')).toHaveText('סינון · 1');
  await expect(page.getByTestId('leak-card')).toContainText('מוצג לפי הסינון');
  await page.getByRole('button', { name: 'איפוס תצוגה' }).click();
  await expect(page).toHaveURL(/\/dashboard\/leaks$/);
  await page.keyboard.press('Escape');

  await page.getByTestId('view-more').click();
  const menu = page.getByRole('group', { name: 'פעולות נוספות' });
  await expect(menu.getByRole('button', { name: 'מצב מסך מלא' })).toBeVisible();
  await menu.getByPlaceholder('שמירת התצוגה הנוכחית').fill('בדיקה');
  await menu.getByRole('button', { name: 'שמירה', exact: true }).click();
  await expect(menu.getByRole('link', { name: 'בדיקה' })).toBeVisible();
  const download = page.waitForEvent('download');
  await menu.getByRole('button', { name: 'ייצוא CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^restomatch-leaks-.*\.csv$/);
});

test('an empty month says so, and the controls stay', async ({ page }) => {
  await page.goto('/dashboard/leaks?p=custom&from=2020-01-01&to=2020-01-31');
  await expect(page.getByTestId('leak-state')).toHaveAttribute('data-state', 'noData');
  await expect(page.getByTestId('leak-card')).toHaveCount(0);
  await expect(page.getByTestId('view-period')).toContainText('01.01.2020 – 31.01.2020');
});

test('monthly report: the leak is named by its month, and money asked for is in ink', async ({ page }) => {
  const m = monthQuery(await seededLeakMonth(page.request));
  await page.goto(`/dashboard/reports/monthly${m}`);
  await expect(page.getByRole('heading', { name: /^דליפה ב[א-ת]+$/ })).toBeVisible();
  const color = (label: string) =>
    page
      .getByTestId('report-money-states')
      .locator('> *')
      .filter({ hasText: label })
      .first()
      .evaluate((tile) => {
        const figure = [...tile.querySelectorAll('*')].find((e) => e.children.length === 0 && /\d/.test(e.textContent ?? '')) ?? tile;
        const ink = document.querySelector('main h2')!;
        return { figure: getComputedStyle(figure).color, ink: getComputedStyle(ink).color };
      });
  const asked = await color('הוחלט לבקש');
  expect(asked.figure).toBe(asked.ink);
});

test.describe('phone 390×844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('no sideways scroll, in both languages, with each panel open', async ({ page, context, baseURL }) => {
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    for (const lang of ['he', 'en'] as const) {
      await context.addCookies([{ name: 'rm_locale', value: lang, url: baseURL! }]);
      await openLeaks(page);
      expect(await overflow(), lang).toBeLessThanOrEqual(0);
      for (const id of ['view-period', 'view-more']) {
        await page.getByTestId(id).click();
        const box = await page.getByTestId(id).locator('xpath=following-sibling::div').boundingBox();
        expect(box!.x, `${lang} ${id}`).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, `${lang} ${id}`).toBeLessThanOrEqual(390);
        expect(await overflow(), `${lang} ${id}`).toBeLessThanOrEqual(0);
        await page.getByTestId(id).click();
      }
      // Two whole dates fit beside the other two buttons: no name is cut.
      const why = page.url();
      await page.goto('/dashboard/leaks?p=custom&from=2020-10-10&to=2020-12-31');
      const cut = await page.getByTestId('view-bar').locator('button span.truncate').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).length);
      expect(cut, `${lang} a cut label`).toBe(0);
      await page.goto(why);
      await page.getByTestId('explorer-why-toggle').click();
      expect(await overflow(), `${lang} the calculation`).toBeLessThanOrEqual(0);
    }
  });
});
