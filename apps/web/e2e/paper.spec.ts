import { inflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql } from './helpers';
import { seededLeakMonth, seededMonthKey } from './seededMonth';

/**
 * What comes out of the printer. A print button prints its own sheet and nothing beside it, a page printed from the
 * browser's menu is the page without the app around it, and neither leaves a blank page.
 */
test.use({ storageState: OWNER_STATE, viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  // A press then only sets the state that the sheet is printed in, as while the browser's own window is open.
  await page.addInitScript(() => {
    window.print = () => {};
  });
});

/** The printed file, page by page: how many pieces of text stand on each. */
async function pages(page: Page): Promise<number[]> {
  const file = await page.pdf({ preferCSSPageSize: true });
  const raw = file.toString('latin1');
  return [...raw.matchAll(/\/Type \/Page\b[\s\S]*?\/Contents (\d+) 0 R/g)].map(([, id]) => {
    const at = raw.indexOf(`\n${id} 0 obj`);
    const stream = raw.indexOf('stream', at);
    const head = raw.slice(at, stream);
    const start = raw.indexOf('\n', stream) + 1;
    const body = file.subarray(start, start + Number(/\/Length (\d+)/.exec(head)![1]));
    return ((head.includes('FlateDecode') ? inflateSync(body) : body).toString('latin1').match(/T[jJ]\b/g) ?? []).length;
  });
}

/** What is on the paper and is no part of the sheet. A box of one pixel is for a screen reader, and is not drawn. */
async function beside(page: Page, sheet: string): Promise<string[]> {
  await page.emulateMedia({ media: 'print' });
  const words = await page.evaluate((sel) => {
    const says = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && el.getBoundingClientRect().height !== 1;
    return [...document.querySelectorAll('body *')]
      .filter((el) => says(el) && !el.closest(sel) && el.checkVisibility({ visibilityProperty: true }))
      .map((el) => el.textContent!.trim());
  }, sheet);
  await page.emulateMedia({ media: null });
  return words;
}

async function one<T extends Record<string, unknown>>(query: (sql: ReturnType<typeof e2eSql>) => Promise<readonly T[]>): Promise<T> {
  const sql = e2eSql();
  try {
    return (await query(sql))[0]!;
  } finally {
    await sql.end();
  }
}
/** The supplier with the most credit requests that no letter has asked for yet. */
const supplierToAsk = () =>
  one<{ id: string; n: number }>(
    (sql) => sql`
      select c.supplier_id as id, count(*)::int as n
      from recovery_claims c join restaurants r on r.id = c.restaurant_id
      where r.name = ${DEMO_RESTAURANT_NAME} and c.status = 'claimed' and c.amount_agorot > c.credited_agorot
      group by 1 order by 2 desc, 1 limit 1`,
  );

test("a supplier's sheet of credit requests: every request is on the paper, and on a phone the sums are in sight", async ({ page }) => {
  const { id } = await supplierToAsk();
  await page.goto(`/dashboard/recovery/sheet/${id}`);
  const rows = page.getByTestId('supplier-sheet').locator('tbody tr');
  const requests = await rows.count();
  expect(requests).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'הדפסה או PDF' }).click();
  expect(await beside(page, '[data-print-root="supplier-sheet"]')).toEqual([]);
  await page.emulateMedia({ media: 'print' });
  await expect(rows.filter({ visible: true })).toHaveCount(requests);
  await expect(page.getByTestId('sheet-open')).toBeVisible();
  await page.emulateMedia({ media: null });
  const sheet = await pages(page);
  expect(sheet.every((words) => words > 0), `words on each page: ${sheet.join(', ')}`).toBe(true);

  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  const sum = (await page.getByTestId('sheet-open').boundingBox())!;
  expect(sum.x).toBeGreaterThanOrEqual(0);
  expect(sum.x + sum.width).toBeLessThanOrEqual(360);
});

test('letters to suppliers: one prints alone, all of them print a page each, and no page is blank', async ({ page }) => {
  await page.goto('/dashboard/leaks/claims');
  const letters = page.getByTestId('supplier-letter');
  const count = await letters.count();
  expect(count).toBeGreaterThan(1);

  // Not the first one: what stands before it must not push it down the paper.
  const second = letters.nth(1);
  await second.getByRole('button', { name: 'הדפסה / PDF' }).click();
  expect(await beside(page, `[data-print-root="${await second.getAttribute('data-print-root')}"]`)).toEqual([]);
  const alone = await pages(page);
  expect(alone.every((words) => words > 0), `one letter: ${alone.join(', ')}`).toBe(true);

  await page.getByRole('button', { name: 'הדפסת כל המכתבים' }).click();
  expect(await beside(page, '[data-testid="supplier-letter"]')).toEqual([]);
  const all = await pages(page);
  expect(all.length).toBeGreaterThanOrEqual(count);
  expect(all.every((words) => words > 0), `all letters: ${all.join(', ')}`).toBe(true);

  // The same letter beside the credits table, where it stands in a pane that scrolls.
  const { id } = await supplierToAsk();
  await page.goto(`/dashboard/recovery?doc=${id}`);
  await page.getByTestId('supplier-letter').getByRole('button', { name: 'הדפסה / PDF' }).click();
  expect(await beside(page, '[data-testid="supplier-letter"]')).toEqual([]);
  const desk = await pages(page);
  expect(desk.every((words) => words > 0), `beside the table: ${desk.join(', ')}`).toBe(true);

  // The paper is narrower than the desk, and the page is not built again for it: what was typed is still there.
  const panel = page.getByTestId('supplier-panel');
  await panel.getByRole('button', { name: 'רשמו חשבונית זיכוי שהגיעה' }).click();
  await panel.getByTestId('credit-amount').fill('12.50');
  await pages(page);
  await expect(panel.getByTestId('credit-amount')).toHaveValue('12.50');
});

test("a month invoice's match prints as the letter to the supplier and its tables, without a blank page", async ({ page }) => {
  const { id } = await one<{ id: string }>(
    (sql) => sql`
      select i.id from invoices i join restaurants r on r.id = i.restaurant_id
      where r.name = ${DEMO_RESTAURANT_NAME} and i.invoice_number like 'GD-M-%' and i.status = 'parsed'
        and i.ocr_payload -> 'raw' ->> 'kind' = 'consolidated'
      order by i.invoice_date desc limit 1`,
  );
  await page.goto(`/dashboard/invoices/${id}`);
  await page.getByRole('button', { name: 'הדפסת ההתאמה לספק' }).click();
  expect(await beside(page, '[data-print-root="xmatch"]')).toEqual([]);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('xmatch-letter').filter({ visible: true })).toHaveCount(1);
  await page.emulateMedia({ media: null });
  const match = await pages(page);
  expect(match.every((words) => words > 0), `words on each page: ${match.join(', ')}`).toBe(true);
});

test("the month's leak report prints the sum in ink, as it stands on the screen", async ({ page }) => {
  await page.goto('/dashboard');
  const offset = await seededLeakMonth(page.request);
  await page.goto(`/dashboard/leaks/report${offset === 0 ? '' : `?month=${seededMonthKey(offset)}`}`);
  await expect(page.getByTestId('report-leak')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('report-leak')).toHaveCSS('color', 'rgb(17, 17, 17)');
});

test("printed from the browser's menu, a page is without the app around it", async ({ page }) => {
  await page.goto('/dashboard/approvals');
  await expect(page.locator('main h1')).toBeVisible();
  // At a desk's width and at the paper's own, where the phone's bar would lie over the last lines.
  for (const width of [1440, 703]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await beside(page, 'main'), `at ${width}`).toEqual([]);
  }
});
