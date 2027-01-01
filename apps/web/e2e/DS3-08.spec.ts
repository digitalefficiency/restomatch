import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { OWNER_STATE } from './env';
import { collectPageErrors } from './helpers';
import { explorerQuery, monthQuery, seededLeakMonth } from './seededMonth';

/**
 * DS3-08 · the leak screens and the monthly report in the clean finish, on the seeded demo (dated relative to today, so
 * the spec checks invariants): one head row and one band; a table whose rows open the invoices behind them, by mouse,
 * keyboard and address; the money's path that adds up to the number; no serious finding of axe.
 */
test.use({ storageState: OWNER_STATE });
test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: baseURL! }]);
});

const agora = (n: number) => Math.round(n * 100);
const amount = async (page: Page, id: string) => Number(await page.getByTestId(id).first().getAttribute('data-amount'));
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

async function openLeaks(page: Page, extra = '') {
  await page.goto(`/dashboard/leaks${explorerQuery(await seededLeakMonth(page.request))}${extra}`);
  await expect(page.getByTestId('leak-table')).toBeVisible();
  await page.waitForLoadState('networkidle');
}
/** Controls of the page itself below 44 px; a link inside running text is exempt (WCAG 2.5.5). */
const small = (page: Page) =>
  page.locator('main a[href], main button, main select, [data-testid="leak-panel"] a[href], [data-testid="leak-panel"] button').evaluateAll((els) =>
    els
      .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).display !== 'inline')
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 1 && (r.width < 43.5 || r.height < 43.5))
      .map(({ el, r }) => `${Math.round(r.width)}×${Math.round(r.height)} ${el.outerHTML.slice(0, 110)}`),
  );
async function serious(page: Page): Promise<string[]> {
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } };
    const res = await w.axe.run({ exclude: [['nextjs-portal']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return res.violations.filter((v) => ['critical', 'serious'].includes(v.impact)).flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

test('the band: one line of controls, at most 170 px, and six months by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLeaks(page);
  expect((await page.getByTestId('leak-card').boundingBox())!.height).toBeLessThanOrEqual(170);
  const [title, bar] = [await page.locator('main h1').boundingBox(), await page.getByTestId('view-bar').boundingBox()];
  expect(Math.abs(title!.y + title!.height / 2 - (bar!.y + bar!.height / 2))).toBeLessThan(6);

  const months = page.getByTestId('leak-strip-month');
  await expect(months).toHaveCount(6);
  // The shown month's column is the number itself, and the line above the columns says the month in focus.
  expect(agora(Number(await months.last().getAttribute('data-amount')))).toBe(agora(await amount(page, 'explorer-leak')));
  const said = page.getByTestId('leak-strip-said');
  const resting = await said.innerText();
  await months.last().focus();
  await page.keyboard.press('ArrowLeft');
  await expect(months.nth(4)).toBeFocused();
  await expect(said).not.toHaveText(resting);
  await months.nth(4).blur();
  await expect(said).toHaveText(resting, { useInnerText: true });

  const why = page.getByTestId('explorer-why-toggle');
  await why.click();
  await expect(why).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('explorer-why')).toHaveAttribute('data-open', 'true');
});

for (const group of ['', '&g=type', '&g=product', '&g=category']) {
  test(`the lines behind each row add up to it (${group || 'supplier'})`, async ({ page }) => {
    await openLeaks(page, group);
    const rows = page.getByTestId('leak-row');
    for (let i = 0; i < Math.min(4, await rows.count()); i++) {
      const row = rows.nth(i);
      const button = row.locator('button');
      if ((await button.count()) === 0) continue;
      await button.click();
      const panel = page.getByTestId('leak-panel');
      const want = agora(Number(await row.getByTestId('chart-row').getAttribute('data-amount')));
      await expect.poll(async () => agora(Number(await panel.getByTestId('leak-panel-amount').getAttribute('data-amount')))).toBe(want);
      const lines = await panel.getByTestId('leak-panel-line').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-agorot'))));
      expect(lines.reduce((s, v) => s + v, 0)).toBe(want);
      await expect(panel.getByTestId('leak-panel-invoice')).toHaveCount(Number(await row.getByTestId('leak-row-invoices').textContent()));
    }
  });
}

test('a row by keyboard: Enter opens, the arrows move, Esc closes to the row, Back closes, the address reopens', async ({ page }) => {
  const errors = collectPageErrors(page);
  await openLeaks(page);
  const buttons = page.locator('[data-row-key]');
  const panel = page.getByTestId('leak-panel');
  await buttons.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading')).toBeFocused();
  await expect(page).toHaveURL(/[?&]row=/);
  await page.keyboard.press('ArrowDown');
  await expect(panel.getByRole('heading')).toHaveText(await buttons.nth(2).innerText());
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(buttons.nth(2)).toBeFocused();
  await expect(page).not.toHaveURL(/[?&]row=/);

  await buttons.first().click();
  await expect(panel).toBeVisible();
  const url = page.url();
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('leak-card')).toBeVisible();

  await page.goto(url);
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'סגירה' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('leak-card')).toBeVisible();

  // Another grouping has no such row: nothing opens.
  await buttons.first().click();
  await page.getByTestId('view-group').selectOption('type');
  await expect(page).toHaveURL(/[?&]g=type/);
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a line leads to its line on the invoice, and Back returns to the open panel', async ({ page }) => {
  await openLeaks(page);
  await page.locator('[data-row-key]').first().click();
  const line = page.getByTestId('leak-panel-line').first();
  await expect(line).toHaveAttribute('href', /^\/dashboard\/invoices\/[0-9a-f-]+\?from=leaks/);
  await line.click();
  await expect(page).toHaveURL(/\/dashboard\/invoices\//);
  await expect(page.locator('main h1')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('leak-panel')).toBeVisible();
});

test('the monthly report: the path adds up to the number, a 0 is not green, each part has its list', async ({ page }) => {
  await page.goto(`/dashboard/reports/monthly${monthQuery(await seededLeakMonth(page.request))}`);
  const number = Number(await page.getByTestId('report-number').getAttribute('data-agorot'));
  const parts = page.getByTestId('report-path-part');
  await expect(parts.first()).toBeVisible();
  const read = await parts.evaluateAll((els) =>
    els.map((e) => ({
      key: e.getAttribute('data-part'),
      agorot: Number(e.getAttribute('data-agorot')),
      href: e.querySelector('a')?.getAttribute('href') ?? null,
      color: getComputedStyle(e.querySelector('.text-metric-md')!).color,
      dot: getComputedStyle(e.querySelector('[aria-hidden="true"]')!).backgroundColor,
    })),
  );
  expect(read.map((p) => p.key).slice(0, 4)).toEqual(['undecided', 'decided', 'sent', 'returned']);
  expect(read.reduce((s, p) => s + p.agorot, 0)).toBe(number);
  for (const p of read.slice(0, 4)) expect((await page.request.get(p.href!)).status(), p.key!).toBe(200);
  const grey = (color: string) => {
    const [r, g, b] = color.match(/\d+/g)!.map(Number) as [number, number, number];
    return Math.max(r, g, b) - Math.min(r, g, b) < 24;
  };
  for (const p of read.filter((x) => x.agorot === 0)) expect([grey(p.color), grey(p.dot)], `${p.key} at 0 is grey: ${p.color}, ${p.dot}`).toEqual([true, true]);
});

test('a part that fails says so, and comes back by its own button', async ({ page }) => {
  await page.goto('/dashboard/reports/monthly?homeFail=path');
  await expect(page.getByTestId('report-number')).toBeVisible();
  await expect(page.getByTestId('report-path')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'נסו שוב' })).toBeVisible();
});

for (const [name, viewport] of [['desk', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`axe and no sideways scroll, with the panel open too (${name})`, async ({ page, context, baseURL }) => {
    await page.setViewportSize(viewport);
    const month = monthQuery(await seededLeakMonth(page.request));
    for (const lang of ['he', 'en'] as const) {
      await context.addCookies([{ name: 'rm_locale', value: lang, url: baseURL! }]);
      const fits = async (what: string) =>
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${lang} ${what}`).toBeLessThanOrEqual(0);
      await openLeaks(page);
      await fits('leaks');
      expect(await serious(page), `${lang} leaks`).toEqual([]);
      await page.locator('[data-row-key]').first().click();
      await expect(page.getByTestId('leak-panel')).toBeVisible();
      await page.waitForTimeout(400);
      await fits('panel');
      expect(await serious(page), `${lang} panel`).toEqual([]);
      if (name === 'phone') {
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('leak-panel')).toHaveCount(0);
        await expect(page.locator('[data-row-key]').first()).toBeFocused();
      }
      await page.goto(`/dashboard/reports/monthly${month}`);
      await expect(page.getByTestId('report-path')).toBeVisible();
      await fits('report');
      expect(await serious(page), `${lang} report`).toEqual([]);
      await page.goto(`/dashboard/leaks/breakdown${month}`);
      await expect(page.getByTestId('breakdown-total')).toBeVisible();
      await fits('breakdown');
      expect(await serious(page), `${lang} breakdown`).toEqual([]);
    }
  });
}

test.describe('a phone under a finger', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('every control of the screens and of the panel is at least 44 px', async ({ page }) => {
    const month = monthQuery(await seededLeakMonth(page.request));
    await openLeaks(page);
    expect(await small(page), 'leaks').toEqual([]);
    await page.locator('[data-row-key]').first().tap();
    await expect(page.getByTestId('leak-panel')).toBeVisible();
    await page.waitForTimeout(400);
    expect(await small(page), 'panel').toEqual([]);
    for (const [path, id] of [['reports/monthly', 'report-path'], ['leaks/breakdown', 'breakdown-total'], ['leaks/proof', 'leak-proof']] as const) {
      await page.goto(`/dashboard/${path}${month}`);
      await expect(page.getByTestId(id)).toBeVisible();
      expect(await small(page), path).toEqual([]);
    }
  });
});
