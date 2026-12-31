import { expect, test, type Browser } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/** PILOT (train B, W2-02): the owner finds an unread photo invoice from home → the list → the invoice. */
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';

async function signedIn(browser: Browser, role: string) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const base = test.info().project.use.baseURL!;
  await context.addCookies([
    { name: 'rm_cookie_consent', value: 'necessary', url: base },
    { name: 'rm_locale', value: 'he', url: base },
  ]);
  const csrf = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
  const res = await page.request.post('/api/auth/callback/credentials', {
    form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
    maxRedirects: 0,
  });
  expect(res.status()).toBeLessThan(400);
  return page;
}

test('an unread photo invoice shows on home; the row opens the invoice register; the invoice page opens', async ({ browser }) => {
  const number = `PILOT-${Date.now()}`;
  const sql = e2eSql();
  let id: string;
  try {
    const [r] = await sql<{ id: string; supplier: string }[]>`
      select r.id, (select s.id from suppliers s where s.restaurant_id = r.id order by s.created_at limit 1) as supplier
      from restaurants r where r.name = ${DEMO_RESTAURANT_NAME} order by r.created_at limit 1`;
    const [inv] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, status, source, ocr_payload)
      values (${r!.id}, ${r!.supplier}, ${number}, now(), 'parsed', 'photo',
        ${sql.json({ provider: 'reconciled', raw: { ocrFailed: true, reason: 'extraction_failed' } })})
      returning id`;
    id = inv!.id;
  } finally {
    await sql.end();
  }
  try {
    const page = await signedIn(browser, 'owner');
    const errors = collectPageErrors(page);
    await page.goto('/dashboard');
    // Train-C B2: the home row opens the register's lines view (invoices.needsLines), not the review tab.
    const more = page.getByTestId('needs-you-more');
    if (await more.count()) await more.getByRole('button').click(); // DS3-03: "עוד" is a button that unfolds the rows in place, not a <details> summary
    const homeRow = page.locator('a[href="/dashboard/invoices?view=lines"]').filter({ hasText: 'חשבוניות שממתינות לכם' });
    await expect(homeRow).toBeVisible();
    await homeRow.click();
    await expect(page).toHaveURL(/\/dashboard\/invoices\?view=lines$/);
    await expect(page.getByTestId('invoice-register').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    // The lines view lists it with its reason, and opens it.
    const lineRow = page.getByTestId('register-lines-row').filter({ hasText: number });
    await expect(lineRow).toContainText('הקריאה נכשלה');
    await lineRow.click();
    await expect(page).toHaveURL(new RegExp(`/dashboard/invoices/${id!}`));
    expect(errors).toEqual([]);
    await page.context().close();
  } finally {
    // Leave the shared e2e tenant as seeded: other home specs count the "מחכה לך" rows.
    const clean = e2eSql();
    try {
      await clean`delete from invoices where id = ${id!}`;
    } finally {
      await clean.end();
    }
  }
});

test('a held invoice says why (T4 chips) on its page; a link-only hold has no held banner', async ({ browser }) => {
  const tag = Date.now();
  const sql = e2eSql();
  const ids: string[] = [];
  try {
    const [r] = await sql<{ id: string; supplier: string }[]>`
      select r.id, (select s.id from suppliers s where s.restaurant_id = r.id order by s.created_at limit 1) as supplier
      from restaurants r where r.name = ${DEMO_RESTAURANT_NAME} order by r.created_at limit 1`;
    for (const [n, reasons] of [
      [`HELD-${tag}`, ['unlinked', 'supplier_id_mismatch', 'doc_kind_receipt']],
      [`LINK-${tag}`, ['unlinkedPo']],
    ] as const) {
      const [inv] = await sql<{ id: string }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, status, source, ocr_payload)
        values (${r!.id}, ${r!.supplier}, ${n}, now(), 'parsed', 'photo', ${sql.json({ provider: 'reconciled', raw: { reviewReasons: [...reasons] } })})
        returning id`;
      await sql`insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
        values (${inv!.id}, 'x', 1, 'kg', 1, 1)`;
      ids.push(inv!.id);
    }
  } finally {
    await sql.end();
  }
  try {
    const page = await signedIn(browser, 'owner');
    // The reasons live on the invoice page (the cockpit's held banner) since #217.
    // The 'lines' view lists the held invoice with its reasons (T4), never the link-only hold.
    await page.goto('/dashboard/invoices?view=lines');
    const heldRow = page.getByTestId('register-lines-row').filter({ hasText: `HELD-${tag}` });
    await expect(heldRow.getByTestId('register-lines-reasons')).toContainText('נראה כמו קבלה');
    await expect(page.getByTestId('register-lines-row').filter({ hasText: `LINK-${tag}` })).toHaveCount(0);
    await page.goto(`/dashboard/invoices/${ids[0]}`);
    const chips = page.getByTestId('invoice-held-reasons');
    await expect(chips).toContainText('ח.פ. במסמך שונה מהרשום לספק');
    await expect(chips).toContainText('נראה כמו קבלה');
    await expect(chips).not.toContainText('unlinked');
    await expect(page.getByTestId('invoice-held-supplier-link')).toHaveAttribute('href', /\/dashboard\/suppliers\/[0-9a-f-]{36}$/);
    // A link-only hold is G-08's question flow: no held banner.
    await page.goto(`/dashboard/invoices/${ids[1]}`);
    await expect(page.getByTestId('invoice-held-reasons')).toHaveCount(0);
    await page.context().close();
    // The bookkeeper sees the reasons read-only, with no dead-end link to the supplier pages.
    const bk = await signedIn(browser, 'bookkeeper');
    await bk.goto(`/dashboard/invoices/${ids[0]}`);
    await expect(bk.getByTestId('invoice-held-reasons')).toContainText('החשבונית ממתינה לבדיקה של הבעלים או הניהול');
    await expect(bk.getByTestId('invoice-held-supplier-link')).toHaveCount(0);
    await bk.context().close();
  } finally {
    const clean = e2eSql();
    try {
      await clean`delete from invoice_lines where invoice_id in ${clean(ids)}`;
      await clean`delete from invoices where id in ${clean(ids)}`;
    } finally {
      await clean.end();
    }
  }
});

test('the receiver and the chef cannot open the invoice register', async ({ browser }) => {
  for (const role of ['receiver', 'chef']) {
    const page = await signedIn(browser, role);
    const res = await page.goto('/dashboard/invoices');
    expect(res?.status() === 403 || res?.status() === 404 || /\/dashboard$/.test(page.url()), role).toBe(true);
    await expect(page.getByTestId('invoice-register')).toHaveCount(0);
    await page.context().close();
  }
});
