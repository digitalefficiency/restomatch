import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { he } from '../lib/i18n/messages/walkIn/he';
import { he as ovHe } from '../lib/i18n/messages/overview/he';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql, ensurePasswordUser } from './helpers';

/**
 * Goods that came without an order (owner decision 21), on a phone: the receiver opens, counts and
 * closes the delivery; management answers; at the owner's limit only the owner does. Its own restaurant, with
 * nobody else's deliveries. `WALK_IN_SHOTS=<dir>` also keeps the pictures of docs/ux/build-3/walk-in.
 */
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PASSWORD = 'Walk-In-2026!';
const ROLES = ['receiver', 'manager', 'owner'] as const;
type Role = (typeof ROLES)[number];
const email = (r: Role) => `${r}@e2e-walk-in.test`;
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
const DESK = { viewport: { width: 1440, height: 900 } } as const;
const SHOTS = process.env.WALK_IN_SHOTS;

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

let rid = '';
const supplier = { greens: '', dairy: '', meat: '' };
let meatOrder = '';
const cookies = {} as Record<Role, Awaited<ReturnType<BrowserContext['cookies']>>>;

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  for (const r of ROLES) await ensurePasswordUser({ email: email(r), password: PASSWORD });
  const sql = e2eSql();
  try {
    await sql`delete from restaurants where name = 'ביסטרו לדוגמה'`;
    const [main] = await sql<{ billing: string | null }[]>`select billing_account_id as billing from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const [r] = await sql<{ id: string }[]>`
      insert into restaurants (name, billing_account_id, settings) values ('ביסטרו לדוגמה', ${main!.billing}, ${sql.json({ features: { all: true } })}) returning id`;
    rid = r!.id;
    for (const role of ROLES) {
      await sql`delete from memberships where user_id = (select id from users where email = ${email(role)})`;
      await sql`insert into memberships (user_id, restaurant_id, role) select id, ${rid}, ${role} from users where email = ${email(role)}`;
    }
    const make = async (name: string) => (await sql<{ id: string }[]>`insert into suppliers (restaurant_id, name) values (${rid}, ${name}) returning id`)[0]!.id;
    supplier.greens = await make('ירקות השדה');
    supplier.dairy = await make('מחלבת הגבעה');
    supplier.meat = await make('בשרים לדוגמה');
    for (const [sku, name, price] of [['1001', 'עגבניות שרי', '9.50'], ['1002', 'מלפפונים', '6.20']] as const) {
      const [p] = await sql<{ id: string }[]>`
        insert into products (restaurant_id, supplier_id, canonical_name, default_unit) values (${rid}, ${supplier.greens}, ${name}, 'ק״ג') returning id`;
      await sql`insert into supplier_catalog_items (restaurant_id, supplier_id, product_id, supplier_sku, supplier_name_raw, unit, list_price)
        values (${rid}, ${supplier.greens}, ${p!.id}, ${sku}, ${name}, 'ק״ג', ${price})`;
    }
  } finally {
    await sql.end();
  }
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

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    if (rid) await sql`delete from restaurants where id = ${rid}`;
  } finally {
    await sql.end();
  }
});

async function as(browser: Browser, baseURL: string, role: Role, device: typeof PHONE | typeof DESK = PHONE) {
  const context = await browser.newContext({ ...device, baseURL, ...(SHOTS ? { deviceScaleFactor: 1 } : {}) });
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

/** The same screen on a desk, for the pictures only. */
async function wideShot(browser: Browser, baseURL: string, role: Role, url: string, ready: string, name: string) {
  if (!SHOTS) return;
  const { context, page } = await as(browser, baseURL, role, DESK);
  await page.goto(url);
  await expect(page.getByTestId(ready).first()).toBeVisible({ timeout: 60_000 });
  await shot(page, name);
  await context.close();
}

async function axeSerious(page: Page) {
  await page.waitForTimeout(400); // the sheet has settled
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: unknown, o: object) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['nextjs-portal']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

const openDoor = async (page: Page) => {
  await expect(async () => {
    await page.getByTestId('walk-in-open').click({ timeout: 5_000 });
    await expect(page.getByTestId('walk-in-sheet')).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
};
async function typeQty(page: Page, digits: string) {
  await expect(page.getByTestId('count-editor')).toBeVisible();
  for (const d of digits) await page.getByTestId('dock-keypad').getByRole('button', { name: d, exact: true }).click();
  await page.getByTestId('count-done').click();
  await expect(page.getByTestId('count-editor')).toBeHidden();
}
const db = async <T,>(f: (sql: ReturnType<typeof e2eSql>) => Promise<T>) => {
  const sql = e2eSql();
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
};
const lastWalkIn = () =>
  db(async (sql) => (await sql<{ po: string; gr: string; status: string; gr_status: string }[]>`
    select po.id as po, gr.id as gr, po.status, gr.status as gr_status from purchase_orders po join goods_receipts gr on gr.po_id = po.id
     where po.restaurant_id = ${rid} and po.kind = 'walk_in' order by po.created_at desc limit 1`)[0]!);

test('the door: filled on an empty day, needs a connection, and the receiver is told who adds a supplier', async ({ browser, baseURL }) => {
  const { context, page } = await as(browser, baseURL!, 'receiver');
  await page.goto('/dashboard');
  await expect(page.getByTestId('board-empty')).toBeVisible();
  const door = page.getByTestId('walk-in-open');
  await expect(door).toHaveText(he.door.cta);
  await expect(door).toHaveAttribute('data-primary', 'true');
  expect((await door.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, '01-today-empty-390');
  await wideShot(browser, baseURL!, 'receiver', '/dashboard', 'walk-in-open', '01-today-empty-1440');
  await openDoor(page);
  await expect(page.getByTestId('walk-in-supplier')).toHaveCount(3);
  await expect(page.getByTestId('walk-in-missing')).toContainText(he.door.askToAdd);
  await expect(page.getByTestId('walk-in-photo')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('₪');
  expect(await axeSerious(page)).toEqual([]);
  await shot(page, '02-sheet-390');

  await context.setOffline(true);
  await expect(page.getByTestId('walk-in-offline')).toHaveText(he.door.offline);
  await expect(page.getByTestId('walk-in-supplier').first()).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByTestId('walk-in-offline')).toHaveCount(0);
  await context.close();
});

test('the count: items are added and counted, nothing uncounted closes, and a reload finds the same delivery', async ({ browser, baseURL }) => {
  const { context, page } = await as(browser, baseURL!, 'receiver');
  await page.goto('/dashboard');
  await openDoor(page);
  await page.getByTestId('walk-in-search').fill('ירקות');
  await expect(page.getByTestId('walk-in-supplier')).toHaveCount(1);
  await page.getByTestId('walk-in-supplier').click();
  await page.waitForURL(/\/dashboard\/receiving\/[0-9a-f-]{36}/, { timeout: 60_000 });
  const url = page.url();
  await expect(page.getByTestId('walk-in-empty')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('main h1')).toHaveText(he.count.title);
  await expect(page.getByTestId('close-receipt')).toBeHidden();

  await page.getByTestId('walk-in-add').click();
  await page.getByTestId('walk-in-item').filter({ hasText: 'עגבניות שרי' }).click();
  await typeQty(page, '8');
  await page.getByTestId('walk-in-add').click();
  await page.getByTestId('walk-in-item-search').fill('נענע');
  await page.getByTestId('walk-in-typed').getByRole('button', { name: 'ארגז' }).click();
  await shot(page, '03-item-typed-390');
  await page.getByTestId('walk-in-add-typed').click();
  // Left uncounted: nothing can be closed yet.
  await expect(page.getByTestId('count-editor')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('count-line')).toHaveCount(2);
  await expect(page.getByTestId('close-receipt')).toBeDisabled();
  await expect(page.locator('main')).not.toContainText('בהזמנה');

  // A reload, and another press at the door, find the same delivery with its count.
  await expect(page.getByTestId('line-save-state').first()).toHaveAttribute('data-state', 'saved');
  await page.goto('/dashboard');
  await expect(page.getByTestId('walk-in-open')).toHaveAttribute('data-primary', 'false');
  await page.getByTestId('receiving-board').getByRole('link', { name: ovHe.board.cta.continue }).first().click();
  await page.waitForURL(url);
  await expect(page.getByTestId('count-line')).toHaveCount(2, { timeout: 60_000 });
  await expect(page.getByTestId('count-line-result').first()).toContainText('8');
  await page.getByTestId('count-line').filter({ hasText: 'נענע' }).getByTestId('count-edit').click();
  await typeQty(page, '3');
  await expect(page.locator('main')).not.toContainText('₪');
  expect(await axeSerious(page)).toEqual([]);
  await shot(page, '04-count-390');
  await wideShot(browser, baseURL!, 'receiver', url, 'count-line', '04-count-1440');

  await page.getByTestId('close-receipt').click();
  const nodoc = page.getByTestId('close-nodoc');
  const sure = page.getByTestId('close-confirm');
  await expect(nodoc.or(sure).first()).toBeVisible();
  await (await nodoc.count() ? nodoc : sure).click();
  await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('confirmed-summary')).toContainText(he.count.done);
  await expect(page.getByTestId('pwa-queue-count')).toHaveCount(0);
  await shot(page, '05-done-390');
  const now = await lastWalkIn();
  expect(now).toMatchObject({ status: 'draft', gr_status: 'completed' });
  expect(url).toContain(now.po);
  await context.close();
});

test('management: the home task, the answer with its prices, and undo', async ({ browser, baseURL }) => {
  const { context, page } = await as(browser, baseURL!, 'manager');
  await page.goto('/dashboard');
  const task = page.locator('a[href*="/dashboard/receiving?receipt="]').first();
  await expect(task).toBeVisible({ timeout: 60_000 });
  await shot(page, '06-home-task-390');
  await task.click();
  const panel = page.getByTestId('walk-in-review');
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('walk-in-counted-by')).toContainText('קבלת סחורה');
  const line = (name: string) => page.getByTestId('walk-in-line').filter({ hasText: name });
  await expect(line('עגבניות שרי')).toContainText('9.50');
  await expect(line('עגבניות שרי')).toContainText(he.review.source.list);
  await expect(line('נענע').getByTestId('walk-in-price')).toHaveText(he.review.unknown);
  await expect(panel).not.toContainText('בהזמנה');
  expect(await axeSerious(page)).toEqual([]);
  await shot(page, '07-confirm-management-390');

  if (SHOTS) {
    const wide = await as(browser, baseURL!, 'manager', DESK);
    await wide.page.goto('/dashboard');
    await expect(wide.page.locator('a[href*="/dashboard/receiving?receipt="]').first()).toBeVisible({ timeout: 60_000 });
    await shot(wide.page, '06-home-task-1440');
    await wide.page.goto(page.url());
    await expect(wide.page.getByTestId('walk-in-confirm')).toBeVisible({ timeout: 60_000 });
    await shot(wide.page, '07-confirm-management-1440');
    await wide.context.close();
  }

  await page.getByTestId('walk-in-confirm').click();
  await expect(panel).toHaveAttribute('data-state', 'confirmed', { timeout: 30_000 });
  expect((await lastWalkIn()).status).toBe('closed');
  await page.getByRole('button', { name: he.review.undo, exact: true }).click();
  await expect(panel).toHaveAttribute('data-state', 'waiting', { timeout: 30_000 });
  expect((await lastWalkIn()).status).toBe('draft');
  await page.getByTestId('walk-in-confirm').click();
  await expect(panel).toHaveAttribute('data-state', 'confirmed', { timeout: 30_000 });
  await context.close();

  const desk = await as(browser, baseURL!, 'manager', DESK);
  await desk.page.goto(`/dashboard/receiving?receipt=${(await lastWalkIn()).po}`);
  await expect(desk.page.getByTestId('walk-in-answer')).toContainText(he.review.confirmed, { timeout: 60_000 });
  await shot(desk.page, '08-confirmed-1440');
  await desk.context.close();
});

test("at the owner's limit management is told whose answer it is, and the owner answers", async ({ browser, baseURL }) => {
  const r = await as(browser, baseURL!, 'receiver');
  await r.page.goto('/dashboard');
  await openDoor(r.page);
  await r.page.getByTestId('walk-in-supplier').filter({ hasText: 'מחלבת' }).click();
  await expect(r.page.getByTestId('walk-in-empty')).toBeVisible({ timeout: 60_000 });
  const d = await lastWalkIn();
  // The photographed invoice, as the reader leaves it.
  const inv = await db(async (sql) => {
    const [i] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, source, status, ocr_payload)
      values (${rid}, ${supplier.dairy}, '4821', now(), '5400', '972', '6372', 'photo', 'matched', ${sql.json({ provider: 'reconciled', raw: { scanGrId: d.gr } })}) returning id`;
    await sql`insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total) values (${i!.id}, 'גבינה צהובה', '120', 'ק״ג', '45', '5400')`;
    return i!.id;
  });
  await r.page.getByTestId('walk-in-add').click();
  const offered = r.page.getByTestId('walk-in-items-invoice').getByTestId('walk-in-item');
  await expect(offered).toContainText('גבינה צהובה');
  await expect(r.page.getByTestId('walk-in-items')).not.toContainText('120');
  await offered.click();
  await typeQty(r.page, '110');
  await r.page.getByTestId('close-receipt').click();
  const nodoc = r.page.getByTestId('close-nodoc');
  const sure = r.page.getByTestId('close-confirm');
  await expect(nodoc.or(sure).first()).toBeVisible();
  await (await nodoc.count() ? nodoc : sure).click();
  await expect(r.page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
  await r.context.close();

  const m = await as(browser, baseURL!, 'manager');
  await m.page.goto(`/dashboard/receiving?receipt=${d.po}`);
  await expect(m.page.getByTestId('walk-in-note')).toContainText('5,000', { timeout: 60_000 });
  await expect(m.page.getByTestId('walk-in-confirm')).toHaveCount(0);
  await shot(m.page, '09-owner-limit-management-390');
  await m.context.close();

  const o = await as(browser, baseURL!, 'owner', DESK);
  await o.page.goto(`/dashboard/invoices/${inv}`);
  await expect(o.page.getByTestId('walk-in-review')).toBeVisible({ timeout: 60_000 });
  await shot(o.page, '10-owner-limit-owner-1440');
  await o.page.getByTestId('walk-in-confirm').click();
  await expect(o.page.getByTestId('walk-in-review')).toHaveCount(0, { timeout: 30_000 });
  expect((await lastWalkIn()).status).toBe('closed');
  await o.context.close();
});

test('a supplier with an open order of these days: the order is offered first', async ({ browser, baseURL }) => {
  meatOrder = await db(async (sql) => {
    const [po] = await sql<{ id: string }[]>`
      insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source) values (${rid}, ${supplier.meat}, now() + interval '5 minutes', 'sent', 'manual') returning id`;
    await sql`insert into po_lines (po_id, raw_description, qty_ordered, unit) values (${po!.id}, 'אנטריקוט', '6', 'ק״ג')`;
    return po!.id;
  });
  const { context, page } = await as(browser, baseURL!, 'receiver');
  await page.goto('/dashboard');
  await openDoor(page);
  await page.getByTestId('walk-in-supplier').filter({ hasText: 'בשרים' }).click();
  await expect(page.getByTestId('walk-in-orders')).toBeVisible();
  await expect(page.getByTestId('walk-in-open-order')).toHaveAttribute('href', `/dashboard/receiving/${meatOrder}`);
  await expect(page.getByTestId('walk-in-other')).toHaveText(he.door.orders.other);
  expect(await axeSerious(page)).toEqual([]);
  await shot(page, '11-open-order-390');
  await context.close();

  const o = await as(browser, baseURL!, 'owner', DESK);
  await o.page.goto('/dashboard/receiving');
  await openDoor(o.page);
  await expect(o.page.getByTestId('walk-in-missing').getByRole('link', { name: he.door.addSupplier })).toBeVisible();
  await shot(o.page, '12-sheet-1440');
  await o.context.close();
});
