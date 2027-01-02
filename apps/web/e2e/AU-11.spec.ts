import { expect, test, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { collectPageErrors, e2eSql, loginViaMagicLink } from './helpers';

/**
 * AU-11 · a delivery that came short: the order, and the draft that completes it, ask the supplier whether they are
 * out of the goods. The spec makes its own supplier and orders, and nothing is ever sent from here.
 */
const NAME = 'AU-11 ירקות הבוקר';
let po = '';
let draft = '';

async function signIn(page: Page, who: string) {
  const sql = e2eSql();
  await sql`delete from rate_limit_counters where key like ${'magiclink:%'}`;
  await sql.end();
  await loginViaMagicLink(page, `${who}@kfar-hazeitim.test`);
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: 'he', url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}

async function remove() {
  const sql = e2eSql();
  try {
    const ids = (await sql<{ id: string }[]>`select id from suppliers where name = ${NAME}`).map((r) => r.id);
    if (ids.length === 0) return;
    await sql`delete from goods_receipts where po_id in (select id from purchase_orders where supplier_id in ${sql(ids)})`;
    await sql`delete from purchase_orders where supplier_id in ${sql(ids)}`;
    await sql`delete from suppliers where id in ${sql(ids)}`;
  } finally {
    await sql.end();
  }
}

test.describe('AU-11 · goods that did not come', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async () => {
    await remove();
    const sql = e2eSql();
    try {
      const rid = (await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`)[0]!.id;
      const one = async (q: Promise<{ id: string }[]>) => (await q)[0]!.id;
      const supplier = await one(sql`insert into suppliers (restaurant_id, name, contact_email, contact_whatsapp) values (${rid}, ${NAME}, 'orders@morning.test', '054-7654321') returning id`);
      po = await one(
        sql`insert into purchase_orders (restaurant_id, supplier_id, status, source, sent_at, sent_channel, expected_delivery_at) values (${rid}, ${supplier}, 'sent', 'manual', now() - interval '1 day', 'whatsapp', now()) returning id`,
      );
      const gr = await one(sql`insert into goods_receipts (restaurant_id, po_id, status) values (${rid}, ${po}, 'partial') returning id`);
      draft = await one(
        sql`insert into purchase_orders (restaurant_id, supplier_id, status, source, source_ref) values (${rid}, ${supplier}, 'draft', 'manual', ${`au:A16b:${gr}`}) returning id`,
      );
      for (const [name, ordered, came] of [['בצל', 5, 0], ['עגבניות שרי', 10, 8], ['מלפפון', 4, 4]] as const) {
        const line = await one(sql`insert into po_lines (po_id, raw_description, qty_ordered, unit, unit_price_expected) values (${po}, ${name}, ${ordered}, 'ק״ג', 7) returning id`);
        await sql`insert into gr_lines (gr_id, po_line_id, qty_received, qty_rejected, reject_reason) values (${gr}, ${line}, ${came}, 0, ${came === 0 ? 'missing' : null})`;
        if (came < ordered) await sql`insert into po_lines (po_id, raw_description, qty_ordered, unit, unit_price_expected) values (${draft}, ${name}, ${ordered - came}, 'ק״ג', 7)`;
      }
    } finally {
      await sql.end();
    }
  });
  test.afterAll(remove);

  test('the manager reads what is missing and opens the ready question; it is remembered, and nothing is sent', async ({ page, context }) => {
    const errors = collectPageErrors(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await signIn(page, 'manager');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/dashboard/orders/${po}`);
    const card = page.getByTestId('stock-question');
    await expect(card.getByRole('heading', { name: 'חסרים 2 פריטים במשלוח' })).toBeVisible();
    await expect(card.getByTestId('stock-line')).toHaveText(['בצל: 0 מתוך 5 ק״ג', 'עגבניות שרי: 8 מתוך 10 ק״ג']);
    await expect(card).not.toContainText('₪');
    await expect(page.getByTestId('stock-asked')).toHaveCount(0);

    await card.getByRole('button', { name: 'שאלו את הספק' }).click();
    const sheet = page.getByRole('dialog', { name: `שאלה אל ${NAME}` });
    const text = sheet.getByTestId('missing-docs-request-text');
    await expect(text).toHaveValue(/• בצל: הזמנו 5 ק״ג, לא קיבלנו\n• עגבניות שרי: הזמנו 10 ק״ג, קיבלנו 8\n\nהאם יש אצלכם חוסר במלאי, ומתי אפשר לקבל את מה שחסר\?/);
    await expect(sheet.getByRole('link', { name: 'פתחו בוואטסאפ' })).toHaveAttribute('href', /^https:\/\/wa\.me\/972547654321\?text=/);
    await expect(sheet.getByRole('link', { name: 'פתחו במייל' })).toHaveAttribute('href', /^mailto:orders@morning\.test\?subject=/);
    await sheet.getByRole('button', { name: 'העתיקו את הנוסח' }).click();
    await expect(sheet.getByText('הנוסח הועתק.')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await text.inputValue());
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('stock-asked')).toHaveText(/^שאלתם ב-\d\d\.\d\d\.\d{4} · \d\d:\d\d$/);

    // The draft that completes the delivery tells the same.
    await page.goto(`/dashboard/orders/${draft}`);
    await expect(page.getByTestId('stock-line')).toHaveText(['בצל: 0 מתוך 5 ק״ג', 'עגבניות שרי: 8 מתוך 10 ק״ג']);
    await expect(page.getByTestId('stock-asked')).toBeVisible();

    const sql = e2eSql();
    const [n] = await sql<{ asked: number; toSupplier: number }[]>`
      select (select count(*)::int from audit_log where action = 'order.stock_asked' and entity_id = ${po}) as asked,
             (select count(*)::int from notifications_outbox where target in ('orders@morning.test', '972547654321')) as "toSupplier"`;
    await sql.end();
    expect(n).toEqual({ asked: 1, toSupplier: 0 });
    expect(errors).toEqual([]);
  });

  test.describe('on a phone', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    test('phone 390: no sideways scroll, and a button a thumb can press', async ({ page }) => {
      await signIn(page, 'chef');
      await page.goto(`/dashboard/orders/${po}`);
      const ask = page.getByTestId('stock-question').getByRole('button');
      await expect(ask).toBeVisible();
      expect((await ask.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  });
});
