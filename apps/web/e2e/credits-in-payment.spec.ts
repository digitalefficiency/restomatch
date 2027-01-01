import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { OWNER_STATE, PORT } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/**
 * A credit comes off the payment, once: one supplier with three invoices, a credit and an accepted gap.
 * The rows are this file's own and leave with it. CREDITS_SHOTS=<dir> keeps pictures.
 */
const SHOTS = process.env.CREDITS_SHOTS;
test.use({ storageState: OWNER_STATE, deviceScaleFactor: SHOTS ? 2 : 1 });
test.describe.configure({ mode: 'serial' });

const NAME = 'משק השדה הירוק';
const PAY_RUN = '/dashboard/approvals/pay-run';
const TOTALS = { 'GF-101': '1180.00', 'GF-102': '590.00', 'GF-103': '236.00' } as const;
let supplierId: string;
let restaurantId: string;
const id: Record<string, string> = {};

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.addStyleTag({ content: 'nextjs-portal, [data-testid="worker-status-banner"] { display: none !important; }' });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function clear() {
  const sql = e2eSql();
  try {
    const mine = sql`select s.id from suppliers s where s.name = ${NAME}`;
    await sql`delete from payment_deductions where invoice_id in (select id from invoices where supplier_id in (${mine})) or credit_note_id in (select id from credit_notes where supplier_id in (${mine}))`;
    await sql`delete from recovery_events where claim_id in (select id from recovery_claims where supplier_id in (${mine}))`;
    await sql`delete from recovery_claims where supplier_id in (${mine})`;
    await sql`delete from credit_notes where supplier_id in (${mine})`;
    await sql`delete from invoices where supplier_id in (${mine})`;
    await sql`delete from suppliers where name = ${NAME}`;
  } finally {
    await sql.end();
  }
}

test.beforeAll(async () => {
  await clear();
  const sql = e2eSql();
  const [m] = await sql`select m.restaurant_id, m.user_id from memberships m join users u on u.id = m.user_id where u.email = 'owner@kfar-hazeitim.test' limit 1`;
  restaurantId = m!.restaurant_id;
  const [s] = await sql`insert into suppliers (restaurant_id, name, vat_rate, contact_email, contact_whatsapp) values (${restaurantId}, ${NAME}, 0.18, 'office@green.test', '+972500000000') returning id`;
  supplierId = s!.id;
  const invoice = async (number: string, total: string, status: string, daysAgo: number) => {
    const excl = (Number(total) / 1.18).toFixed(2);
    const [i] = await sql`
      insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source, paid_at, paid_amount)
      values (${restaurantId}, ${supplierId}, ${number}, date_trunc('day', now()) - make_interval(days => ${daysAgo}), ${excl}, ${(Number(total) - Number(excl)).toFixed(2)}, ${total}, ${status}, 'photo',
              ${status === 'paid' ? sql`now() - interval '40 days'` : null}, ${status === 'paid' ? total : null}) returning id`;
    const [r] = await sql`insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount) values (${restaurantId}, ${i!.id}, 'clean', 0) returning id`;
    await sql`insert into invoice_lines (invoice_id, line_no, raw_description, qty_billed, unit, unit_price_billed, line_total) values (${i!.id}, 1, 'עגבניות', 10, 'kg', ${(Number(excl) / 10).toFixed(4)}, ${excl})`;
    id[number] = i!.id;
    return r!.id as string;
  };
  // Paid before, so none of them is a first payment.
  for (const n of [1, 2, 3]) await invoice(`GF-00${n}`, '640.00', 'paid', 40 + n);
  await invoice('GF-101', TOTALS['GF-101'], 'matched', 9);
  const run = await invoice('GF-102', TOTALS['GF-102'], 'matched', 8);
  await invoice('GF-103', TOTALS['GF-103'], 'matched', 7);
  const [d] = await sql`
    insert into discrepancies (restaurant_id, match_run_id, type, severity, delta_amount, resolution_status, resolved_at, resolved_by)
    values (${restaurantId}, ${run}, 'PRICE_HIGHER', 'warn', 50, 'accepted', now(), ${m!.user_id}) returning id`;
  await sql`
    insert into recovery_claims (restaurant_id, discrepancy_id, supplier_id, invoice_id, status, amount_agorot, credited_agorot, claimed_at)
    values (${restaurantId}, ${d!.id}, ${supplierId}, ${id['GF-102']!}, 'claimed', 5000, 0, now())`;
  await sql`insert into credit_notes (restaurant_id, supplier_id, number, amount_agorot, issued_on, source) values (${restaurantId}, ${supplierId}, 'CN-77', 20000, now() - interval '12 days', 'manual')`;
  await sql.end();
});
test.afterAll(clear);
test.beforeEach(async ({ context }) => {
  await context.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: `http://localhost:${PORT}` }]);
});

const paid = async () => {
  const sql = e2eSql();
  const rows = await sql`select round(coalesce(paid_amount, 0) * 100)::int as agorot, status from invoices where id in ${sql(Object.keys(TOTALS).map((n) => id[n]!))}`;
  const [left] = await sql`select count(*)::int as n from payment_deductions where invoice_id in ${sql(Object.values(id))} or credit_note_id in (select id from credit_notes where supplier_id = ${supplierId})`;
  await sql.end();
  return { sum: rows.reduce((n, r) => n + r.agorot, 0), paid: rows.filter((r) => r.status === 'paid').length, rows: left!.n };
};
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function choose(page: Page) {
  await page.goto(PAY_RUN);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  for (const n of Object.keys(TOTALS)) {
    await page.locator(`[data-testid="payrun-invoice"][data-invoice="${id[n]}"]:visible`).getByTestId('payrun-select').check();
  }
}

for (const [where, viewport] of [
  ['1440', { width: 1440, height: 900 }],
  ['390', { width: 390, height: 844 }],
] as const) {
  test(`${where}: the bar, the dialog, the note and the undo say and do the same sums`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors = collectPageErrors(page);
    await page.goto('/dashboard/recovery');
    await expect(page.getByTestId('credits-waiting').getByTestId('credit-row').filter({ hasText: NAME })).toContainText('יקוזז בתשלום הבא');
    await page.getByTestId('credits-waiting').scrollIntoViewIfNeeded();
    await shot(page, `credits-before-${where}`);

    await choose(page);
    await expect(page.getByTestId('payrun-credit-given')).toContainText('236.00');
    await expect(page.locator('[data-batch-detail]')).toContainText('1,711.00');
    await shot(page, `bar-${where}`);
    await page.locator('[data-batch-action="mark"]').click();
    const dialog = page.getByTestId('payrun-mark-dialog');
    await expect(dialog.getByTestId('comes-off-row')).toHaveCount(2);
    await expect(dialog.getByTestId('comes-off-pay')).toContainText('1,711.00');
    await expect(dialog).toContainText('הספק עוד לא קיבל על זה מכתב.');
    if (where === '390') for (const b of await dialog.getByTestId('comes-off-row').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await fits(page)).toBe(true);
    // A press takes the credit out of this payment, and another puts it back.
    const credit = dialog.locator('[data-testid="comes-off-row"][data-kind="credit"]');
    await credit.click();
    await expect(dialog.getByTestId('comes-off-pay')).toContainText('1,947.00');
    await expect(credit).toContainText('מחכה לתשלום הבא');
    await credit.click();
    await expect(dialog.getByTestId('comes-off-pay')).toContainText('1,711.00');
    const gap = dialog.locator('[data-testid="comes-off-row"][data-kind="gap"]');
    await gap.click();
    await expect(gap).toContainText('נשאר בבקשת זיכוי לספק');
    await gap.click();
    await expect(dialog.getByTestId('comes-off-pay')).toContainText('1,711.00');
    await shot(page, `dialog-${where}`);
    const ack = dialog.getByTestId('mark-paid-ack');
    if (await ack.count()) await ack.check();
    await dialog.getByRole('button', { name: 'סמנו כשולמו' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await paid()).toEqual({ sum: 171_100, paid: 3, rows: 2 });

    const notes = page.getByTestId('paid-notes');
    await notes.getByTestId('paid-note-open').click();
    await expect(notes.getByTestId('paid-note-text')).toContainText('CN-77');
    await expect(notes.getByTestId('paid-note-text')).toContainText('נשמח לקבל חשבונית זיכוי');
    await expect(notes.getByRole('link', { name: 'פתחו בוואטסאפ' })).toHaveAttribute('href', /^https:\/\/wa\.me\//);
    expect(await fits(page)).toBe(true);
    await shot(page, `note-${where}`);

    await page.goto(`/dashboard/invoices/${id['GF-102']}`);
    const block = page.getByTestId('invoice-payment-mark');
    await expect(block.getByTestId('invoice-paid-amount')).toContainText('531.00');
    await expect(block.getByTestId('invoice-came-off')).toContainText('מחכה לחשבונית זיכוי');
    await block.scrollIntoViewIfNeeded();
    expect(await fits(page)).toBe(true);
    await shot(page, `invoice-${where}`);

    await page.goto('/dashboard/recovery?tab=history');
    const used = page.getByTestId('credits-used');
    await expect(used.getByTestId('credit-row').filter({ hasText: NAME })).toContainText('קוזז בתשלום ב-');
    await used.scrollIntoViewIfNeeded();
    expect(await fits(page)).toBe(true);
    await shot(page, `credits-after-${where}`);

    // The undo, from the invoice's own screen: each brings back what came off it.
    for (const n of Object.keys(TOTALS)) {
      await page.goto(`/dashboard/invoices/${id[n]}`);
      await page.getByTestId('invoice-unmark').click();
      const ask = page.getByTestId('payrun-undo-dialog');
      await ask.getByRole('textbox').fill('טעות בסימון');
      await ask.getByRole('button', { name: 'בטלו את הסימון' }).click();
      await expect(ask).toHaveCount(0);
    }
    expect(await paid()).toEqual({ sum: 0, paid: 0, rows: 0 });
    expect(errors).toEqual([]);
  });
}

test('a screen that is no longer true marks nothing, and the dialog reads it again', async ({ page }) => {
  await choose(page);
  await page.locator('[data-batch-action="mark"]').click();
  const dialog = page.getByTestId('payrun-mark-dialog');
  await expect(dialog.getByTestId('comes-off-pay')).toContainText('1,711.00');
  const sql = e2eSql();
  await sql`insert into credit_notes (restaurant_id, supplier_id, number, amount_agorot, issued_on, source) values (${restaurantId}, ${supplierId}, 'CN-78', 10000, now(), 'manual')`;
  const ack = dialog.getByTestId('mark-paid-ack');
  if (await ack.count()) await ack.check();
  await dialog.getByRole('button', { name: 'סמנו כשולמו' }).click();
  await expect(dialog.getByTestId('comes-off-pay')).toContainText('1,593.00');
  expect((await paid()).paid).toBe(0);
  await sql`delete from credit_notes where number = 'CN-78' and supplier_id = ${supplierId}`;
  await sql.end();
});

test('a credit settled outside the system is marked once, and the mark is taken back', async ({ page }) => {
  await page.goto('/dashboard/recovery');
  const waiting = page.getByTestId('credits-waiting');
  const row = waiting.getByTestId('credit-row').filter({ hasText: NAME });
  await row.getByTestId('credit-settle').click();
  await expect(waiting).toContainText('הזיכוי סומן כמקוזז.');
  await expect(row).toHaveCount(0);
  await waiting.getByTestId('credit-settle-undo').click();
  await expect(row).toHaveCount(1);
  expect((await paid()).rows).toBe(0);
});
