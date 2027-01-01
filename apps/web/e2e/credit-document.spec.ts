import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { OWNER_STATE, PORT } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/**
 * A supplier's credit note that arrived as a document: the desk proposes it, one press records it or
 * returns it to the invoices, and the close and the export preview say how many wait.
 * CREDIT_LOOP_SHOTS=<dir> keeps pictures.
 */
const SHOTS = process.env.CREDIT_LOOP_SHOTS;
test.use({ storageState: OWNER_STATE, deviceScaleFactor: SHOTS ? 2 : 1 });

const NUMBER = 'CN-E2E-1';
let claim: { id: string; row: Record<string, unknown>; supplierId: string; restaurantId: string; agorot: number };
let startedAt: Date;
let documentId: string;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.addStyleTag({ content: 'nextjs-portal, [data-testid="worker-status-banner"] { display: none !important; }' });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test.beforeAll(async () => {
  const sql = e2eSql();
  // An open request measured before VAT: the document is worth exactly it, with 18% VAT on top.
  const [c] = await sql`
    select c.id, to_jsonb(c) as row, c.supplier_id, c.restaurant_id, (c.amount_agorot - c.credited_agorot)::int as agorot
    from recovery_claims c join discrepancies d on d.id = c.discrepancy_id
    join memberships m on m.restaurant_id = c.restaurant_id join users u on u.id = m.user_id and u.email = 'owner@kfar-hazeitim.test'
    where c.status in ('letter_sent', 'claimed') and c.amount_agorot > c.credited_agorot and d.type = 'PRICE_HIGHER'
    order by c.claimed_at, c.id limit 1`;
  claim = { id: c!.id, row: c!.row, supplierId: c!.supplier_id, restaurantId: c!.restaurant_id, agorot: c!.agorot };
  startedAt = (await sql`select now() as now`)[0]!.now as Date;
  await sql.end();
});

async function reset() {
  const sql = e2eSql();
  try {
    await sql`delete from recovery_events where created_at >= ${startedAt} and claim_id = ${claim.id}`;
    await sql`update recovery_claims c set status = o.status, credited_agorot = o.credited_agorot, credit_note_id = o.credit_note_id, credited_at = o.credited_at
      from jsonb_populate_record(null::recovery_claims, ${sql.json(claim.row as never)}) o where o.id = c.id`;
    await sql`delete from credit_notes where number = ${NUMBER}`;
    await sql`delete from invoices where invoice_number = ${NUMBER}`;
  } finally {
    await sql.end();
  }
}
test.beforeEach(async ({ context }) => {
  await reset();
  if (SHOTS) await context.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: `http://localhost:${PORT}` }]);
  const sql = e2eSql();
  const excl = claim.agorot / 100;
  const vat = Math.round(claim.agorot * 0.18) / 100;
  const payload = { raw: { kind: 'credit_note', reviewReasons: ['doc_kind_credit_note'] } };
  const [row] = await sql`
    insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source, ocr_payload)
    values (${claim.restaurantId}, ${claim.supplierId}, ${NUMBER}, date_trunc('day', now()), ${excl.toFixed(2)}, ${vat.toFixed(2)}, ${(excl + vat).toFixed(2)}, 'parsed', 'photo', ${sql.json(payload)})
    returning id`;
  documentId = row!.id;
  await sql.end();
});
test.afterAll(reset);

const state = async () => {
  const sql = e2eSql();
  const [r] = await sql`
    select (select count(*)::int from credit_notes where idempotency_key = ${documentId}) as notes,
           (select amount_agorot::int from credit_notes where idempotency_key = ${documentId}) as agorot,
           (select status from recovery_claims where id = ${claim.id}) as claim,
           (select ocr_payload -> 'raw' ->> 'kind' from invoices where id = ${documentId}) as kind`;
  await sql.end();
  return r!;
};

for (const [where, viewport] of [
  ['1440', { width: 1440, height: 900 }],
  ['390', { width: 390, height: 844 }],
] as const) {
  test(`${where}: the document is proposed with the request it fits, and one press records it once`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors = collectPageErrors(page);
    await page.goto('/dashboard/recovery#credit-documents');
    const row = page.locator(`[data-document="${documentId}"]`);
    await expect(row.getByTestId('credit-document-printed')).toContainText('כולל מע״מ');
    await expect(row.getByRole('checkbox', { checked: true })).toHaveCount(1);
    expect(await state()).toMatchObject({ notes: 0, kind: 'credit_note' });
    // Nothing runs off the side of the screen, and both presses are a full touch target.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (where === '390') for (const id of ['approve', 'invoice']) expect((await row.getByTestId(`credit-document-${id}`).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await row.scrollIntoViewIfNeeded();
    await shot(page, `document-${where}`);

    await row.getByTestId('credit-document-approve').click();
    await expect(page.getByText('הזיכוי נרשם.')).toBeVisible();
    await expect(row).toHaveCount(0);
    expect(await state()).toMatchObject({ notes: 1, agorot: claim.agorot, claim: 'credited' });
    expect(errors).toEqual([]);
  });
}

test('"a regular invoice" puts it back with the invoices and records no credit', async ({ page }) => {
  await page.goto('/dashboard/recovery');
  const row = page.locator(`[data-document="${documentId}"]`);
  await row.getByTestId('credit-document-invoice').click();
  await expect(page.getByText('המסמך חזר לחשבוניות ונספר.')).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(await state()).toMatchObject({ notes: 0, kind: 'tax_invoice' });
});

test('a credit already typed by hand is confirmed, and a second copy of the paper has nothing to record', async ({ page }) => {
  const sql = e2eSql();
  await sql`insert into credit_notes (restaurant_id, supplier_id, number, amount_agorot, issued_on, created_by)
    select ${claim.restaurantId}, ${claim.supplierId}, ${NUMBER}, ${claim.agorot}, current_date, id from users where email = 'owner@kfar-hazeitim.test'`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/recovery');
  const row = page.locator(`[data-document="${documentId}"]`);
  const confirm = row.getByTestId('credit-document-confirm');
  await expect(confirm).toBeVisible();
  await expect(row.getByTestId('credit-document-approve')).toHaveCount(0);
  expect((await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await row.scrollIntoViewIfNeeded();
  await shot(page, 'document-typed-390');
  await confirm.click();
  await expect(row).toHaveCount(0);
  // Tied to the document, not added: still the one note, and the request did not move.
  expect(await sql`select count(*)::int as n from credit_notes where number = ${NUMBER}`).toMatchObject([{ n: 1 }]);
  expect(await state()).toMatchObject({ notes: 1, agorot: claim.agorot, claim: claim.row.status });

  await sql`delete from credit_notes where number = ${NUMBER}`;
  await sql`update invoices set ocr_payload = jsonb_set(ocr_payload, '{raw,duplicateOf}', ${sql.json({ invoiceId: documentId, invoiceNumber: NUMBER })}) where id = ${documentId}`;
  await sql.end();
  await page.reload();
  await expect(row).toBeVisible();
  await expect(row.getByTestId('credit-document-approve')).toHaveCount(0);
  await expect(row.getByTestId('credit-document-confirm')).toHaveCount(0);
  await row.scrollIntoViewIfNeeded();
  await shot(page, 'document-copy-390');
});

test('a credit typed with no number, and then its paper: the row asks first, and "another one" leads to the recording', async ({ page }) => {
  const sql = e2eSql();
  const [typed] = await sql`insert into credit_notes (restaurant_id, supplier_id, amount_agorot, issued_on, created_by)
    select ${claim.restaurantId}, ${claim.supplierId}, ${claim.agorot}, current_date, id from users where email = 'owner@kfar-hazeitim.test' returning id`;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard/recovery');
    const row = page.locator(`[data-document="${documentId}"]`);
    await expect(row).toContainText('אותו זיכוי שכבר נרשם?');
    await expect(row.getByTestId('credit-document-approve')).toHaveCount(0);
    for (const id of ['confirm', 'another']) expect((await row.getByTestId(`credit-document-${id}`).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await row.scrollIntoViewIfNeeded();
    await shot(page, 'document-maybe-390');
    await row.getByTestId('credit-document-another').click();
    await row.getByTestId('credit-document-approve').click();
    await expect(page.getByText('הזיכוי נרשם.')).toBeVisible();
    await expect(row).toHaveCount(0);
    expect(await state()).toMatchObject({ notes: 1, agorot: claim.agorot, claim: 'credited' });
  } finally {
    await sql`delete from credit_notes where id = ${typed!.id}`;
    await sql.end();
  }
});

for (const [where, viewport] of [
  ['1440', { width: 1440, height: 900 }],
  ['390', { width: 390, height: 844 }],
] as const) {
  test(`${where}: in the invoices it waits for its recording, then is quiet, and is never offered for payment`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors = collectPageErrors(page);
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const listed = async (address: string, word: string) => {
      await page.goto(address);
      const row = page.locator(`[data-row-id="${documentId}"]`).filter({ visible: true });
      const all = page.getByTestId('register-show-all');
      await expect(page.locator('[data-row-id]').first()).toBeVisible();
      if (!(await row.count()) && (await all.count())) await all.click();
      await expect(row.getByTestId('invoice-state')).toHaveText(word);
      await expect(row).not.toContainText('ממתינה לשיוך');
      await row.scrollIntoViewIfNeeded();
      await fits();
    };
    const opened = async (word: string) => {
      await page.goto(`/dashboard/invoices/${documentId}`);
      await expect(page.getByTestId('invoice-state').first()).toHaveText(word);
      await expect(page.getByTestId('invoice-facts')).not.toContainText('לתשלום עד');
      await expect(page.getByTestId('invoice-payment')).toHaveCount(0);
      await fits();
    };
    const note = page.getByTestId('invoice-credit-note');

    await listed('/dashboard/invoices?view=awaiting', 'זיכוי שמחכה לרישום');
    await shot(page, `register-waiting-${where}`);
    await opened('זיכוי שמחכה לרישום');
    const toDesk = note.getByRole('link');
    if (where === '390') expect((await toDesk.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shot(page, `invoice-waiting-${where}`);
    await toDesk.click();
    await page.locator(`[data-document="${documentId}"]`).getByTestId('credit-document-approve').click();
    await expect(page.getByText('הזיכוי נרשם.')).toBeVisible();

    await listed('/dashboard/invoices', 'זיכוי שנרשם');
    await shot(page, `register-recorded-${where}`);
    await opened('זיכוי שנרשם');
    await expect(note).toHaveCount(0);
    await shot(page, `invoice-recorded-${where}`);
    await page.goto('/dashboard/invoices?view=awaiting');
    await expect(page.getByTestId('invoice-register')).toBeVisible();
    await expect(page.locator(`[data-row-id="${documentId}"]`)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('the close and the export preview say one waits, and lead to it', async ({ page }) => {
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(new Date());
  await page.goto(`/dashboard/close?month=${month}`);
  const held = page.getByTestId('close-held-documents');
  await expect(held).toContainText('זיכוי אחד שהגיע עוד לא נרשם ולא נספר');
  await shot(page, 'document-close');
  await held.getByRole('link').click();
  await expect(page.locator(`[data-document="${documentId}"]`)).toBeVisible();

  await page.goto(`/dashboard/exports?from=${month}-01&to=${month}-28`);
  const group = page.locator('[data-testid="export-preview"] [data-reason="creditNote"]');
  await expect(group).toContainText('מסמך אחד');
  await expect(page.getByTestId('export-fix-creditNote')).toHaveAttribute('href', '/dashboard/recovery#credit-documents');
});

test('"what happened" says how long a credit takes, without an amount', async ({ page }) => {
  await page.goto('/dashboard/recovery?tab=history');
  const card = page.getByTestId('recovery-timings');
  await expect(card).toContainText('כמה זמן לוקח זיכוי');
  await expect(card).not.toContainText('₪');
  await card.scrollIntoViewIfNeeded();
  await shot(page, 'timings');
});
