import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { collectPageErrors, e2eSql, expectShekelLeftOfDigits, loginViaMagicLink } from './helpers';

/**
 * AU-18 · what is missing for a month (/dashboard/close/missing-docs).
 *
 * The spec makes its own suppliers and documents, in a month the demo has none in (20 months back),
 * so its numbers are exact and the demo's rows stay as they are. Nothing is ever sent to a supplier.
 */

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const NAME = 'AU-18 מאפיית הגליל';
const OTHER = 'AU-18 ירקות העמק';
const PATH = '/dashboard/close/missing-docs';

/** 'YYYY-MM', `back` Israel months ago. */
function monthBack(back: number): string {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' })
    .format(new Date())
    .split('-')
    .map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 - back, 15)).toISOString().slice(0, 7);
}
const MONTH = monthBack(20);
const EMPTY_MONTH = monthBack(22);

let rid = '';
let bakery = '';
let firstPo = '';
let invoiceId = '';

async function clearThrottle() {
  const sql = e2eSql();
  await sql`delete from rate_limit_counters where key like ${'magiclink:%'}`;
  await sql.end();
}
async function signIn(page: Page, who: string) {
  await clearThrottle();
  await loginViaMagicLink(page, `${who}@kfar-hazeitim.test`);
}
/** A picture for docs/ux/build-2/au-18 (AU18_SHOTS=<folder>), without the dev server's own badge. */
async function shot(page: Page, name: string) {
  if (!process.env.AU18_SHOTS) return;
  await page.addStyleTag({ content: 'nextjs-portal{display:none}' });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${process.env.AU18_SHOTS}/${name}.png` });
}
async function setLocale(page: Page, locale: 'he' | 'en') {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}
async function axeSerious(page: Page, selector: string): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async (sel) => {
    const w = window as unknown as {
      axe: { run: (ctx: Element, opts: object) => Promise<{ violations: Array<{ id: string; impact: string | null }> }> };
    };
    const r = await w.axe.run(document.querySelector(sel)!, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
  }, selector);
}

async function remove() {
  const sql = e2eSql();
  try {
    const ids = (await sql<{ id: string }[]>`select id from suppliers where name in (${NAME}, ${OTHER})`).map((r) => r.id);
    if (ids.length > 0) {
      await sql`delete from recovery_claims where supplier_id in ${sql(ids)}`;
      await sql`delete from match_runs where invoice_id in (select id from invoices where supplier_id in ${sql(ids)})`;
      await sql`delete from invoices where supplier_id in ${sql(ids)}`;
      await sql`delete from goods_receipts where po_id in (select id from purchase_orders where supplier_id in ${sql(ids)})`;
      await sql`delete from purchase_orders where supplier_id in ${sql(ids)}`;
      await sql`delete from suppliers where id in ${sql(ids)}`;
    }
    await sql`delete from notifications_outbox where dedupe_key like 'au:A23:%'`;
  } finally {
    await sql.end();
  }
}

test.describe('AU-18 · missing documents', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    await remove();
    const sql = e2eSql();
    try {
      rid = (await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`)[0]!.id;
      const supplier = async (name: string, email: string | null, phone: string | null) =>
        (
          await sql<{ id: string }[]>`
            insert into suppliers (restaurant_id, name, contact_email, contact_whatsapp) values (${rid}, ${name}, ${email}, ${phone}) returning id`
        )[0]!.id;
      bakery = await supplier(NAME, 'office@bakery.test', '054-1234567');
      const greens = await supplier(OTHER, null, null);
      const note = async (sid: string, day: string, number: string, qty: number) => {
        const at = `${MONTH}-${day}T08:00:00+03:00`;
        const po = (
          await sql<{ id: string }[]>`
            insert into purchase_orders (restaurant_id, supplier_id, status, source, expected_delivery_at) values (${rid}, ${sid}, 'sent', 'manual', ${at}) returning id`
        )[0]!.id;
        const line = (
          await sql<{ id: string }[]>`
            insert into po_lines (po_id, raw_description, qty_ordered, unit, unit_price_expected) values (${po}, 'לחם', ${qty}, 'unit', 8.5) returning id`
        )[0]!.id;
        const gr = (
          await sql<{ id: string }[]>`
            insert into goods_receipts (restaurant_id, po_id, status, received_at, notes) values (${rid}, ${po}, 'completed', ${at}, ${`ת.מ. ${number}`}) returning id`
        )[0]!.id;
        await sql`insert into gr_lines (gr_id, po_line_id, qty_received, qty_rejected) values (${gr}, ${line}, ${qty}, 0)`;
        return po;
      };
      firstPo = await note(bakery, '03', '4512', 40);
      await note(bakery, '09', '4519', 31);
      await note(greens, '11', '77', 12);
      const invoice = async (sid: string, day: string, number: string, excl: number, vat: number) =>
        (
          await sql<{ id: string }[]>`
            insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
            values (${rid}, ${sid}, ${number}, ${`${MONTH}-${day}T09:00:00+03:00`}, ${excl}, ${vat}, ${excl + vat}, 'matched', 'photo') returning id`
        )[0]!.id;
      // Above every threshold, no number, and it came without an order or a note.
      invoiceId = await invoice(bakery, '20', 'B-2201', 30_000, 5_400);
      const mr = (
        await sql<{ id: string }[]>`
          insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount) values (${rid}, ${invoiceId}, 'major', 0) returning id`
      )[0]!.id;
      await sql`
        insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status)
        values (${mr}, ${rid}, 'UNORDERED_ARRIVAL', 'warn', 35400, 'manager', 'open')`;
      // A credit asked for in that month and still open.
      const d = (
        await sql<{ id: string }[]>`
          insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status)
          values (${mr}, ${rid}, 'PRICE_HIGHER', 'warn', 143.5, 'manager', 'accepted') returning id`
      )[0]!.id;
      await sql`
        insert into recovery_claims (restaurant_id, discrepancy_id, supplier_id, invoice_id, status, amount_agorot, claimed_at, letter_sent_at)
        values (${rid}, ${d}, ${bakery}, ${invoiceId}, 'letter_sent', 14350, ${`${MONTH}-21T09:00:00+03:00`}, ${`${MONTH}-22T09:00:00+03:00`})`;
    } finally {
      await sql.end();
    }
  });
  test.afterAll(remove);

  test('the bookkeeper: four parts, the VAT apart, links to the documents', async ({ page }) => {
    const errors = collectPageErrors(page);
    await signIn(page, 'bookkeeper');
    await setLocale(page, 'he');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PATH}?month=${MONTH}`);
    await expect(page.getByRole('heading', { level: 1, name: 'מסמכים חסרים' })).toBeVisible();

    await expect(page.getByTestId('missing-docs-total-notes')).toHaveText(/^3.*705\.50.*לפני מע״מ$/);
    await expect(page.getByTestId('missing-docs-total-invoices')).toHaveText(/^1.*35,400\.00.*כולל מע״מ$/);
    await expect(page.getByTestId('missing-docs-total-allocation')).toHaveText(/^1.*5,400\.00.*מע״מ$/);
    await expect(page.getByTestId('missing-docs-total-credits')).toContainText('143.50');

    const rows = page.getByTestId('missing-docs-supplier');
    await expect(rows.first()).toHaveAttribute('data-supplier', bakery); // most missing first
    const row = page.locator(`[data-supplier="${bakery}"]`);
    await row.getByRole('button', { expanded: false }).click();
    await expect(row.locator('[data-section]')).toHaveCount(4);
    // The bookkeeper does not open receiving: the note leads to the supplier's ledger.
    await expect(row.getByRole('link', { name: 'תעודה 4512' })).toHaveAttribute('href', `/dashboard/suppliers/${bakery}?tab=ledger`);
    await expect(row.locator('[data-section="invoices"]').getByRole('link')).toHaveAttribute('href', `/dashboard/invoices/${invoiceId}`);
    await expect(row.getByRole('link', { name: 'לבקשות הזיכוי' })).toHaveAttribute('href', `/dashboard/recovery?tab=track&open=${bakery}`);
    for (const href of [`/dashboard/suppliers/${bakery}?tab=ledger`, `/dashboard/invoices/${invoiceId}`, '/dashboard/recovery?tab=track']) {
      expect((await page.request.get(href, { maxRedirects: 0, maxRetries: 2 })).status(), href).toBe(200);
    }
    expect(await expectShekelLeftOfDigits(page)).toEqual([]);
    expect(await axeSerious(page, '[data-testid="missing-docs-page"]')).toEqual([]);
    await shot(page, 'desktop-1440x900');
    expect(errors).toEqual([]);
  });

  test('the request to a supplier opens the person’s own mail and WhatsApp, and sends nothing', async ({ page }) => {
    await signIn(page, 'bookkeeper');
    await setLocale(page, 'he');
    await page.goto(`${PATH}?month=${MONTH}`);
    await page.locator(`[data-supplier="${bakery}"]`).getByTestId('missing-docs-ask').click();
    const sheet = page.getByRole('dialog');
    const text = sheet.getByTestId('missing-docs-request-text');
    await expect(text).toHaveValue(/תעודה 4512/);
    await expect(text).toHaveValue(/חשבונית מרכזת/);
    await expect(sheet.getByRole('link', { name: 'פתחו במייל' })).toHaveAttribute('href', /^mailto:office@bakery\.test\?subject=/);
    await expect(sheet.getByRole('link', { name: 'פתחו בוואטסאפ' })).toHaveAttribute('href', /^https:\/\/wa\.me\/972541234567\?text=/);
    expect(await axeSerious(page, 'dialog[open]')).toEqual([]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await shot(page, 'request-1440x900');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    // No contact details: the text, and where to go from there.
    await page.getByTestId('missing-docs-supplier').filter({ hasText: OTHER }).getByTestId('missing-docs-ask').click();
    await expect(page.getByRole('dialog').getByText('אין לספק טלפון או מייל')).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('link')).toHaveCount(0);

    const sql = e2eSql();
    const [n] = await sql<{ opened: number; toSupplier: number }[]>`
      select (select count(*)::int from audit_log where action = 'missingDocs.request_opened' and entity_id = ${bakery}) as opened,
             (select count(*)::int from notifications_outbox where target in ('office@bakery.test', '972541234567')) as "toSupplier"`;
    await sql.end();
    expect(n).toEqual({ opened: 1, toSupplier: 0 });
  });

  test('"שלחו לי את הדוח": with no e-mail provider it says so and queues nothing', async ({ page }) => {
    // This server has no provider, as the product today. Queueing, once a month, is held by missing-docs.test.ts.
    await signIn(page, 'bookkeeper');
    await setLocale(page, 'he');
    await page.goto(`${PATH}?month=${MONTH}`);
    await page.getByTestId('missing-docs-send').click();
    await expect(page.getByTestId('missing-docs-sent')).toHaveText('שליחת מיילים עוד לא מחוברת');
    const sql = e2eSql();
    const rows = await sql`select 1 from notifications_outbox where dedupe_key like 'au:A23:%'`;
    await sql.end();
    expect(rows).toHaveLength(0);
  });

  test('what the button says when the report was queued, and when it already was', async ({ page }) => {
    await signIn(page, 'bookkeeper');
    await setLocale(page, 'he');
    for (const [answer, said] of [
      [{ queued: true, scheduledAt: null }, 'הדוח בדרך אליכם במייל.'],
      [{ queued: false, scheduledAt: null, reason: 'already_sent' }, 'הדוח לחודש הזה כבר נשלח אליכם.'],
    ] as const) {
      await page.route('**/api/trpc/missingDocs.sendNow**', (r) => r.fulfill({ json: [{ result: { data: { json: answer } } }] }));
      await page.goto(`${PATH}?month=${MONTH}`);
      await page.getByTestId('missing-docs-send').click();
      await expect(page.getByTestId('missing-docs-sent')).toHaveText(said);
      await page.unroute('**/api/trpc/missingDocs.sendNow**');
    }
  });

  test('a manager reads and opens the delivery itself, without the send button; the receiver is refused', async ({ page }) => {
    await signIn(page, 'manager');
    await setLocale(page, 'he');
    await page.goto(`${PATH}?month=${MONTH}`);
    const row = page.locator(`[data-supplier="${bakery}"]`);
    await row.getByRole('button', { expanded: false }).click();
    await expect(row.getByRole('link', { name: 'תעודה 4512' })).toHaveAttribute('href', `/dashboard/receiving/${firstPo}`);
    await expect(page.getByTestId('missing-docs-send')).toHaveCount(0);

    await page.context().clearCookies();
    await signIn(page, 'receiver');
    await page.goto(`${PATH}?month=${MONTH}`);
    await expect(page.getByTestId('missing-docs-page')).toHaveCount(0);
  });

  test('months: last month first, back and forth, an empty month is calm, this month says it is open', async ({ page }) => {
    await signIn(page, 'bookkeeper');
    await setLocale(page, 'he');
    await page.goto(PATH);
    const label = (ym: string) =>
      new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-15T12:00:00Z`));
    await expect(page.getByTestId('missing-docs-month')).toHaveText(label(monthBack(1)));
    await expect(page.getByTestId('missing-docs-open-month')).toHaveCount(0);
    await page.getByRole('link', { name: 'החודש הבא' }).click();
    await expect(page.getByTestId('missing-docs-open-month')).toHaveText('החודש עוד לא נסגר');
    await expect(page.getByRole('link', { name: 'החודש הבא' })).toHaveCount(0);
    await page.goto(`${PATH}?month=${EMPTY_MONTH}`);
    await expect(page.getByTestId('missing-docs-empty')).toContainText(`לא חסר כלום לחודש ${EMPTY_MONTH.split('-').reverse().join('/')}`);
    await expect(page.getByTestId('missing-docs-send')).toHaveCount(0);
  });

  test.describe('on a phone', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('phone 390: no sideways scroll, 44 px targets; English is clean too', async ({ page }) => {
    await signIn(page, 'bookkeeper');
    await setLocale(page, 'he');
    await page.goto(`${PATH}?month=${MONTH}`);
    await page.locator(`[data-supplier="${bakery}"]`).getByRole('button', { expanded: false }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(await expectShekelLeftOfDigits(page)).toEqual([]);
    await shot(page, 'phone-390x844');
    const small = await page.getByTestId('missing-docs-page').evaluate((root) =>
      [...root.querySelectorAll('a, button')]
        .map((el) => ({ text: el.textContent, h: el.getBoundingClientRect().height }))
        .filter((b) => b.h > 0 && b.h < 44),
    );
    expect(small).toEqual([]);
    await setLocale(page, 'en');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Missing documents' })).toBeVisible();
    expect(await axeSerious(page, '[data-testid="missing-docs-page"]')).toEqual([]);
  });
  });
});
