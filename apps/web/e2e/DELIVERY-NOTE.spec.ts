import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { he } from '../lib/i18n/messages/deliveryNote/he';
import { he as invoicesHe } from '../lib/i18n/messages/invoices/he';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql, ensurePasswordUser } from './helpers';

/**
 * The delivery note's number: typed at the door on a phone, then the month invoice that lists it is
 * checked; the note nobody numbered is given its receipt by one press. Its own restaurant.
 * `NOTE_SHOTS=<dir>` also keeps the pictures of docs/ux/build-3/walk-in.
 */
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PASSWORD = 'Delivery-Note-2026!';
const ROLES = ['receiver', 'owner', 'bookkeeper'] as const;
type Role = (typeof ROLES)[number];
const email = (r: Role) => `${r}@e2e-delivery-note.test`;
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
const DESK = { viewport: { width: 1440, height: 900 } } as const;
const SHOTS = process.env.NOTE_SHOTS;
const NAME = 'מסעדה לדוגמה ת״מ';

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

let rid = '';
let supplier = '';
let paper = '';
let month = '';
const order = { open: '', second: '' };
const receipt = { open: '', second: '' };
const cookies = {} as Record<Role, Awaited<ReturnType<BrowserContext['cookies']>>>;
const DAY = 24 * 3600_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const ymd = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(ms);

const db = async <T,>(f: (sql: ReturnType<typeof e2eSql>) => Promise<T>) => {
  const sql = e2eSql();
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
};

test.beforeAll(async ({ browser, baseURL }) => {
  for (const r of ROLES) await ensurePasswordUser({ email: email(r), password: PASSWORD });
  await db(async (sql) => {
    await sql`delete from restaurants where name = ${NAME}`;
    const [main] = await sql<{ billing: string | null }[]>`select billing_account_id as billing from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    rid = (await sql<{ id: string }[]>`insert into restaurants (name, billing_account_id, settings) values (${NAME}, ${main!.billing}, ${sql.json({ features: { consolidatedMatch: true } })}) returning id`)[0]!.id;
    for (const role of ROLES) {
      await sql`delete from memberships where user_id = (select id from users where email = ${email(role)})`;
      await sql`insert into memberships (user_id, restaurant_id, role) select id, ${rid}, ${role} from users where email = ${email(role)}`;
    }
    supplier = (await sql<{ id: string }[]>`insert into suppliers (restaurant_id, name) values (${rid}, 'ירקות השדה') returning id`)[0]!.id;
    const product = (await sql<{ id: string }[]>`insert into products (restaurant_id, supplier_id, canonical_name, default_unit) values (${rid}, ${supplier}, 'עגבניות שרי', 'ק״ג') returning id`)[0]!.id;
    for (const [key, ref, at, got, status] of [['open', '1041', now, 10, 'pending'], ['second', '1038', now - 2 * DAY, 8, 'completed']] as const) {
      order[key] = (await sql<{ id: string }[]>`insert into purchase_orders (restaurant_id, supplier_id, status, source, customer_ref, expected_delivery_at) values (${rid}, ${supplier}, 'sent', 'manual', ${ref}, ${iso(at)}) returning id`)[0]!.id;
      receipt[key] = (await sql<{ id: string }[]>`insert into goods_receipts (restaurant_id, po_id, received_at, status) values (${rid}, ${order[key]}, ${iso(at)}, ${status}) returning id`)[0]!.id;
      const line = (await sql<{ id: string }[]>`insert into po_lines (po_id, product_id, raw_description, qty_ordered, unit, unit_price_expected) values (${order[key]}, ${product}, 'עגבניות שרי', 10, 'ק״ג', 8.5) returning id`)[0]!.id;
      await sql`insert into gr_lines (gr_id, po_line_id, product_id, qty_received, qty_rejected) values (${receipt[key]}, ${line}, ${product}, ${got}, 0)`;
    }
    // The paper photographed on the open receipt: a delivery note whose number could not be read.
    paper = (await sql<{ id: string }[]>`insert into invoices (restaurant_id, supplier_id, status, source, ocr_payload)
      values (${rid}, ${supplier}, 'parsed', 'photo', ${sql.json({ raw: { kind: 'delivery_note', scanGrId: receipt.open, reviewReasons: ['doc_kind_delivery_note'] } })}) returning id`)[0]!.id;
    const [gr] = await sql<{ at: Date }[]>`select updated_at as at from goods_receipts where id = ${receipt.open}`;
    await sql`insert into audit_log (restaurant_id, action, entity_type, entity_id, after)
      values (${rid}, 'goods_receipt.invoice_registered', 'goods_receipt', ${receipt.open}, ${sql.json({ invoiceId: paper, version: new Date(gr!.at).toISOString() })})`;
    month = (await sql<{ id: string }[]>`insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, status, source, total_excl_vat, vat_amount, total_incl_vat, ocr_payload)
      values (${rid}, ${supplier}, 'M-700', ${iso(now)}, 'parsed', 'email', 170, 30.6, 200.6,
        ${sql.json({ raw: { kind: 'consolidated', periodStart: ymd(now - 10 * DAY), periodEnd: ymd(now), deliveryNotes: [{ number: '61036' }, { number: '0061038', date: ymd(now - 2 * DAY) }], reviewReasons: ['consolidated'] } })}) returning id`)[0]!.id;
    await sql`insert into invoice_lines (invoice_id, product_id, raw_description, qty_billed, unit, unit_price_billed, line_total) values (${month}, ${product}, 'עגבניות שרי', 20, 'ק״ג', 8.5, 170)`;
  });
  for (const r of ROLES) {
    const ctx = await browser.newContext({ baseURL });
    const page = await ctx.newPage();
    await page.goto('/login');
    await page.locator('form:has(#password) [name=email]').fill(email(r));
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form:has(#password) button[type=submit]').click();
    await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
    cookies[r] = await ctx.cookies();
    await ctx.close();
  }
});
test.afterAll(() => db(async (sql) => void (rid && (await sql`delete from restaurants where id = ${rid}`))));

async function as(browser: Browser, baseURL: string, role: Role, device: typeof PHONE | typeof DESK = PHONE) {
  const context = await browser.newContext({ ...device, baseURL });
  await context.addCookies([
    ...cookies[role].filter((c) => c.name !== 'rm_locale'),
    { name: 'rm_locale', value: 'he', url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
  ]);
  return { context, page: await context.newPage() };
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}
async function axeSerious(page: Page) {
  await page.waitForTimeout(400);
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: unknown, o: object) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['nextjs-portal']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}
const numberOf = (id: string) => db(async (sql) => (await sql<{ n: string | null }[]>`select delivery_note_number as n from goods_receipts where id = ${id}`)[0]!.n);

test('at the door: the paper is a delivery note, its number is typed, and no money is shown', async ({ browser, baseURL }) => {
  const { context, page } = await as(browser, baseURL!, 'receiver');
  await page.goto(`/dashboard/receiving/${order.open}`);
  await expect(page.getByTestId('ocr-notice-noteUnread')).toHaveText(he.door.unread, { timeout: 60_000 });
  await expect(page.getByTestId('delivery-check')).toBeVisible();
  await expect(page.getByTestId('delivery-note-number')).toHaveText(he.receipt.none);
  await shot(page, '13-note-at-the-door-phone');
  await page.getByTestId('delivery-note-edit').click();
  await page.getByTestId('delivery-note-input').fill('A-7');
  await page.getByTestId('delivery-note-save').click();
  await expect(page.getByTestId('delivery-note-said')).toContainText('שמתחיל בספרה');
  expect(await axeSerious(page)).toEqual([]);
  await page.getByTestId('delivery-note-input').fill('0061036');
  await page.getByTestId('delivery-note-input').scrollIntoViewIfNeeded();
  await shot(page, '14-note-number-phone');
  await page.getByTestId('delivery-note-save').click();
  await expect(page.getByTestId('delivery-note-number')).toHaveText('ת״מ 61036');
  await expect(page.getByTestId('ocr-notice-note')).toHaveText(he.door.recorded);
  expect(await numberOf(receipt.open)).toBe('61036');
  await expect(page.locator('body')).not.toContainText('₪');
  // The real invoice can still be photographed: the note is not it.
  await expect(page.getByTestId('count-scan-invoice')).toBeVisible();
  await context.close();
  await db((sql) => sql`update goods_receipts set status = 'completed' where id = ${receipt.open}`);

  // After the close the receiver only reads it.
  const closed = await as(browser, baseURL!, 'receiver');
  await closed.page.goto(`/dashboard/receiving/${order.open}`);
  await expect(closed.page.getByTestId('delivery-note-number')).toHaveText('ת״מ 61036', { timeout: 60_000 });
  await expect(closed.page.getByTestId('delivery-note-edit')).toHaveCount(0);
  await closed.context.close();
});

test('the paper is finished: recorded on the receipt, and waiting for nobody', async ({ browser, baseURL }) => {
  const { context, page } = await as(browser, baseURL!, 'owner', DESK);
  await page.goto(`/dashboard/invoices/${paper}`);
  await expect(page.getByTestId('invoice-delivery-note')).toContainText('ת״מ 61036', { timeout: 60_000 });
  await expect(page.getByText(invoicesHe.noteRecorded).first()).toBeVisible();
  await expect(page.getByTestId('delivery-note-is-invoice')).toBeVisible();
  await expect(page.getByTestId('invoice-held-reasons')).toHaveCount(0);
  await shot(page, '15-note-paper-desk');
  await context.close();
});

test('the month invoice: the typed note is compared, and the other one gets its receipt by one press', async ({ browser, baseURL }) => {
  const { context, page } = await as(browser, baseURL!, 'bookkeeper', DESK);
  await page.goto(`/dashboard/invoices/${month}`);
  const panel = page.getByTestId('consolidated-panel');
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await expect(panel).toContainText('61036');
  const missing = page.getByTestId('missing-note');
  await expect(missing).toHaveCount(1);
  await expect(page.getByTestId('missing-notes')).toContainText(he.missing.inGap);
  await expect(missing).toContainText('ת״מ 61038');
  await expect(missing.getByTestId('missing-note-offer')).toContainText('הזמנה 1038');
  await missing.scrollIntoViewIfNeeded();
  await shot(page, '16-month-invoice-missing-note-desk');
  const phone = await as(browser, baseURL!, 'bookkeeper');
  await phone.page.goto(`/dashboard/invoices/${month}`);
  await expect(phone.page.getByTestId('missing-note-link')).toBeVisible({ timeout: 60_000 });
  await phone.page.getByTestId('missing-notes').scrollIntoViewIfNeeded();
  expect((await phone.page.getByTestId('missing-note-link').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await axeSerious(phone.page)).toEqual([]);
  await shot(phone.page, '17-month-invoice-missing-note-phone');
  await phone.context.close();

  await missing.getByTestId('missing-note-link').click();
  await expect(page.getByText('ת״מ 61038 נרשמה בקבלה.').first()).toBeVisible();
  await expect(page.getByTestId('missing-notes')).toHaveCount(0, { timeout: 30_000 });
  expect(await numberOf(receipt.second)).toBe('61038');
  await expect(page.getByTestId('xmatch-differences')).toContainText('17.00');
  // Taken back in its ten seconds.
  await page.getByRole('button', { name: he.missing.undo, exact: true }).first().click();
  await expect(page.getByTestId('missing-note')).toHaveCount(1, { timeout: 30_000 });
  expect(await numberOf(receipt.second)).toBeNull();
  await context.close();
});
