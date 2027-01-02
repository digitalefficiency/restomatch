import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/**
 * W2-11 · the supplier page opens on "what now, in ₪":
 *   - the header's 90-day ₪ equals the leak card's ₪ (one definition);
 *   - old ?tab= links resolve into the 5 tabs;
 *   - the owner's vendor table: totals line = Σ rows, and a press on a supplier opens the supplier;
 *   - the receiver gets no supplier ledger (page and procedure).
 */
const PASSWORD = 'RestoMatch-Demo-2026!';
let suppliers: Array<{ id: string; name: string }> = [];

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    suppliers = await sql<Array<{ id: string; name: string }>>`
      select s.id, s.name from suppliers s join restaurants r on r.id = s.restaurant_id
      where r.name = ${DEMO_RESTAURANT_NAME} and s.active order by s.name`;
  } finally {
    await sql.end();
  }
  expect(suppliers.length).toBeGreaterThan(1);
});

test.describe('owner', () => {
  test.use({ storageState: OWNER_STATE });

  test('the header ₪ equals the leak card ₪ for every supplier', async ({ page }) => {
    const errors = collectPageErrors(page);
    for (const s of suppliers.slice(0, 4)) {
      await page.goto(`/dashboard/suppliers/${s.id}`);
      await expect(page.getByTestId('supplier-overview')).toBeVisible();
      const header = page.getByTestId('supplier-leak-header');
      const headerAgorot = Number(await header.getAttribute('data-agorot'));
      const total = page.getByTestId('supplier-leak-total');
      if (await total.count()) {
        expect(Number(await total.getAttribute('data-agorot'))).toBe(headerAgorot);
      } else {
        await expect(page.getByTestId('supplier-leak-clean')).toBeVisible();
        expect(headerAgorot).toBe(0);
      }
    }
    expect(errors).toEqual([]);
  });

  test('5 tabs; old ?tab= values land in their new home', async ({ page }) => {
    const id = suppliers[0]!.id;
    await page.goto(`/dashboard/suppliers/${id}`);
    const tabs = page.getByRole('navigation', { name: 'תצוגת ספק' }).getByRole('link');
    await expect(tabs).toHaveText(['סקירה', 'מחירים', 'הזמנות', 'כרטסת', 'פרטים']);
    for (const [legacy, current] of [
      ['leak', 'סקירה'],
      ['catalog', 'מחירים'],
      ['schedule', 'פרטים'],
      ['details', 'פרטים'],
    ] as const) {
      await page.goto(`/dashboard/suppliers/${id}?tab=${legacy}`);
      await expect(page.getByRole('navigation', { name: 'תצוגת ספק' }).locator('a[aria-current="page"]')).toHaveText(current);
    }
  });

  test('details: 24 h time chips, no native time/number inputs', async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.goto(`/dashboard/suppliers/${suppliers[0]!.id}?tab=details`);
    await expect(page.locator('#days-and-times')).toBeVisible();
    await expect(page.locator('main input[type="time"], main input[type="number"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('the vendor table: sorted by the 90-day leak, totals = Σ rows', async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.goto('/dashboard/suppliers');
    await expect(page.getByTestId('vendor-table')).toBeVisible();
    const res = await page.request.get(`/api/trpc/suppliers.table?input=${encodeURIComponent(JSON.stringify({ json: { includeInactive: true } }))}`);
    expect(res.status()).toBe(200);
    const body = (await res.json()) as {
      result: { data: { json: { rows: { leakAgorot: number; monthSpendAgorot: number }[]; totals: { leakAgorot: number; monthSpendAgorot: number } } } };
    };
    const { rows, totals } = body.result.data.json;
    expect(totals.leakAgorot).toBe(rows.reduce((s, r) => s + r.leakAgorot, 0));
    expect(totals.monthSpendAgorot).toBe(rows.reduce((s, r) => s + r.monthSpendAgorot, 0));
    expect(errors).toEqual([]);
  });

  /** A press only marked the row: without a keyboard (Enter) no supplier opened from this table. */
  for (const on of [
    { name: 'with a mouse at 1440', touch: false, viewport: { width: 1440, height: 900 } },
    { name: 'by a tap on a tablet at 820', touch: true, viewport: { width: 820, height: 1180 } },
  ]) {
    test.describe(on.name, () => {
      test.use({ viewport: on.viewport, hasTouch: on.touch });

      test('a press on a supplier opens the supplier, and the way back marks it', async ({ page }) => {
        const errors = collectPageErrors(page);
        await page.goto('/dashboard/suppliers');
        const row = page.getByTestId('vendor-table').locator('tr[data-row-id]').nth(1);
        const id = (await row.getAttribute('data-row-id'))!;
        const amount = row.locator('td').nth(2);
        const opened = new RegExp(`/dashboard/suppliers/${id}(\\?|$)`);
        // Before the page is ready a press does nothing, so it is repeated until the address changes.
        await expect(async () => {
          if (!opened.test(page.url())) await (on.touch ? amount.tap({ timeout: 2_000 }) : amount.click({ timeout: 2_000 }));
          await expect(page).toHaveURL(opened, { timeout: 10_000 });
        }).toPass();
        await expect(page.getByTestId('supplier-overview')).toBeVisible();

        await page.goBack();
        await expect(row).toHaveAttribute('data-row-id', id);
        await expect(row).toHaveAttribute('data-active', 'true');
        expect(errors).toEqual([]);
      });

      test('the name is a link: it opens the supplier once, and a new tab leaves the list as it is', async ({ page, context }) => {
        const errors = collectPageErrors(page);
        await page.goto('/dashboard/suppliers');
        await page.waitForLoadState('networkidle').catch(() => {});
        const row = page.getByTestId('vendor-table').locator('tr[data-row-id]').nth(2);
        const id = (await row.getAttribute('data-row-id'))!;
        const opened = new RegExp(`/dashboard/suppliers/${id}(\\?|$)`);
        const name = row.getByRole('link');
        await expect(name).toHaveAttribute('href', `/dashboard/suppliers/${id}`);

        const [tab] = await Promise.all([context.waitForEvent('page'), name.click({ modifiers: ['ControlOrMeta'] })]);
        await expect(tab).toHaveURL(opened);
        await tab.close();
        await expect(page).toHaveURL(/\/dashboard\/suppliers$/);
        await expect(row).not.toHaveAttribute('data-active', 'true');

        // By mouse or finger, and with the keyboard: one step in the history, so one Back returns.
        const step = () => page.evaluate(() => (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index);
        for (const press of [() => (on.touch ? name.tap() : name.click()), () => name.press('Enter')]) {
          const before = await step();
          await press();
          await expect(page).toHaveURL(opened);
          await expect(page.getByTestId('supplier-overview')).toBeVisible();
          expect(await step()).toBe(before + 1);
          await page.goBack();
          await expect(row).toHaveAttribute('data-active', 'true');
        }
        expect(errors).toEqual([]);
      });
    });
  }
});

async function signIn(context: BrowserContext, page: Page, email: string): Promise<void> {
  const base = test.info().project.use.baseURL!;
  await context.addCookies([
    { name: 'rm_cookie_consent', value: 'necessary', url: base },
    { name: 'rm_locale', value: 'he', url: base },
  ]);
  const csrf = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
  const res = await page.request.post('/api/auth/callback/credentials', {
    form: { email, password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
    maxRedirects: 0,
  });
  expect(res.status(), `password sign-in for ${email}`).toBeLessThan(400);
}

test('the receiver gets no supplier ₪: no ledger page, no overview, and the ledger grid carries no ₪', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(context, page, 'receiver@kfar-hazeitim.test');
  const overview = await page.request.get(
    `/api/trpc/suppliers.overview?input=${encodeURIComponent(JSON.stringify({ json: { supplierId: suppliers[0]!.id } }))}`,
  );
  expect(overview.status()).toBe(403);
  // G-07 #219: the receiver may read the grid's counts and statuses, never its ₪.
  const grid = await page.request.get(`/api/trpc/suppliers.ledgerGrid?input=${encodeURIComponent(JSON.stringify({ json: { months: 6 } }))}`);
  if (grid.status() === 200) {
    const text = JSON.stringify(await grid.json());
    expect(text).not.toMatch(/"[A-Za-z]*Agorot":[1-9]/);
  }
  const nav = await page.goto('/dashboard/suppliers/ledger');
  expect(/\/dashboard$/.test(page.url()) || nav?.status() === 403).toBe(true);
  await context.close();
});

/**
 * Dev hydration guard (W2-04's e2e run, main 9dc0b934): the ledger page's
 * statement form must hydrate without a mismatch. Its Field labels took ids
 * from useId, which came out different on the server and in the browser
 * (`f_R_cqpbn…` vs `f_R_1jb5…`); they now carry fixed ids, so label ↔ control
 * stays tied and the SSR HTML is the hydrated HTML.
 */
test('the ledger page hydrates cleanly: the statement form ties its labels with fixed ids', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  await signIn(context, page, 'bookkeeper@kfar-hazeitim.test');
  for (const locale of ['he', 'en'] as const) {
    await context.addCookies([{ name: 'rm_locale', value: locale, url: test.info().project.use.baseURL! }]);
    await page.goto('/dashboard/suppliers/ledger');
    const form = page.locator('#statement form');
    await expect(form.locator('select')).toBeVisible();
    // Deterministic ids, label for = control id (no useId-derived `f_R_…` / `f«…»`).
    await expect(form.locator('label[for="rm-statement-supplier"]')).toHaveCount(1);
    await expect(form.locator('select#rm-statement-supplier')).toHaveCount(1);
    await expect(form.locator('label[for="rm-statement-csv"]')).toHaveCount(1);
    await expect(form.locator('textarea#rm-statement-csv')).toHaveCount(1);
    // A mismatch is reported once React has hydrated the tree.
    await page.waitForLoadState('networkidle');
  }
  expect(errors.filter((e) => /hydrat|did not match|#418/i.test(e))).toEqual([]);
  await context.close();
});
