import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql } from './helpers';

/**
 * Nothing locks a restaurant out of its own data: what each role reads when new invoices stop being
 * read, on the plan part of settings and where the read is refused. The demo restaurant gets its own
 * billing account for this file, and its old one back after it. SHOTS=1 writes the pictures of the PR.
 */
type Role = 'owner' | 'manager' | 'bookkeeper' | 'chef' | 'receiver';
type State = { status: 'trialing' | 'active' | 'past_due' | 'canceled'; trialEnded?: number; periodEnded?: number };
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const SHOTS = resolve(process.cwd(), '../../docs/ux/build-2/access-rules');
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
/** What only the owner may read: a price, a debt, the plan's state. */
const OWNER_ONLY = /₪|חיוב|ניסיון|תוכנית|בוטלה/;

let restaurantId = '';
let accountId = '';
/** This file's own rows, removed at the end: an unread invoice would put a count on the menu for later files. */
const made = { invoices: [] as string[], orders: [] as string[] };
let before: { billing: string | null; countFirst: string | null } = { billing: null, countFirst: null };
const states = new Map<Role, Awaited<ReturnType<BrowserContext['storageState']>>>();

async function withSql<T>(fn: (sql: ReturnType<typeof e2eSql>) => Promise<T>): Promise<T> {
  const sql = e2eSql();
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

const SETTINGS = `case jsonb_typeof(settings) when 'object' then settings when 'string' then (settings #>> '{}')::jsonb else '{}'::jsonb end`;

test.beforeAll(async () => {
  await withSql(async (sql) => {
    const [r] = await sql<{ id: string; billing: string | null; cf: string | null }[]>`
      select id, billing_account_id as billing, (${sql.unsafe(SETTINGS)}) #>> '{features,dockCountFirst}' as cf
      from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    restaurantId = r!.id;
    before = { billing: r!.billing, countFirst: r!.cf };
    const [a] = await sql<{ id: string }[]>`insert into billing_accounts (name) values ('e2e access rules') returning id`;
    accountId = a!.id;
    await sql`insert into subscriptions (billing_account_id, plan_id, status) select ${accountId}, id, 'active' from plans where key = 'pro'`;
    await sql`update restaurants set billing_account_id = ${accountId},
      settings = jsonb_set(${sql.unsafe(SETTINGS)}, '{features,dockCountFirst}', 'false'::jsonb, true) where id = ${restaurantId}`;
  });
});

test.afterAll(async () => {
  await withSql(async (sql) => {
    await sql`update restaurants set billing_account_id = ${before.billing} where id = ${restaurantId}`;
    if (before.countFirst === null) {
      await sql`update restaurants set settings = (${sql.unsafe(SETTINGS)}) #- '{features,dockCountFirst}' where id = ${restaurantId}`;
    } else {
      await sql`update restaurants set settings = jsonb_set(${sql.unsafe(SETTINGS)}, '{features,dockCountFirst}', to_jsonb(${before.countFirst === 'true'}::boolean), true) where id = ${restaurantId}`;
    }
    await sql`delete from invoices where id = any(${made.invoices}::uuid[])`;
    await sql`delete from goods_receipts where po_id = any(${made.orders}::uuid[])`;
    await sql`delete from purchase_orders where id = any(${made.orders}::uuid[])`;
    await sql`delete from subscriptions where billing_account_id = ${accountId}`;
    await sql`delete from billing_accounts where id = ${accountId}`;
  });
});

const daysAgo = (n: number | undefined) => (n === undefined ? null : new Date(Date.now() - n * 86_400_000));
const setState = (s: State) =>
  withSql(
    (sql) => sql`update subscriptions set status = ${s.status}, trial_ends_at = ${daysAgo(s.trialEnded)}, current_period_end = ${daysAgo(s.periodEnded)}
      where billing_account_id = ${accountId}`,
  );

async function open(browser: Browser, role: Role, path: string, viewport: { width: number; height: number }): Promise<Page> {
  const baseURL = test.info().project.use.baseURL!;
  const cookies = [
    { name: 'rm_locale', value: 'he', url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
  ];
  if (!states.has(role)) {
    const ctx = await browser.newContext({ baseURL });
    await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    await page.goto('/login');
    await page.locator('form:has(#password) [name=email]').fill(`${role}@kfar-hazeitim.test`);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form:has(#password) button[type=submit]').click();
    await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
    states.set(role, await ctx.storageState());
    await ctx.close();
  }
  const phone = viewport.width < 600;
  const ctx = await browser.newContext({
    baseURL,
    viewport,
    isMobile: phone,
    hasTouch: phone,
    deviceScaleFactor: process.env.SHOTS ? 2 : 1,
    reducedMotion: 'reduce',
    storageState: states.get(role)!,
  });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  return page;
}

async function shot(page: Page, name: string) {
  if (!process.env.SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const box = page.locator('[data-testid^=new-work-]').first();
  await box.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: resolve(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 60 });
}

async function failedInvoice(): Promise<string> {
  return withSql(async (sql) => {
    const [inv] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, supplier_id, status, source, raw_image_url, ocr_confidence, ocr_payload)
      select ${restaurantId}, (select id from suppliers where restaurant_id = ${restaurantId} order by name limit 1), 'parsed', 'photo',
             'https://example.com/waiting.jpg', 0, ${sql.json({ provider: 'claude_vision', raw: { ocrFailed: true, reason: 'quota_exceeded' } })}
      returning id`;
    made.invoices.push(inv!.id);
    return inv!.id;
  });
}

const SETTINGS_URL = '/dashboard/settings?s=restaurant';

test('settings, owner: each state has its one line, and a running plan has none', async ({ browser }) => {
  test.setTimeout(180_000);
  const cases: [string, State, RegExp | null][] = [
    ['running', { status: 'active' }, null],
    ['grace', { status: 'trialing', trialEnded: 3 }, /הניסיון הסתיים ב-\d\d\.\d\d\.\d{4}, חשבוניות חדשות נקראות עד/],
    ['stopped', { status: 'trialing', trialEnded: 20 }, /חשבוניות חדשות לא נקראות, הניסיון הסתיים ב-/],
    ['payment', { status: 'past_due' }, /חשבוניות חדשות ממשיכות להיקרא/],
    ['canceled', { status: 'canceled', periodEnded: 5 }, /התוכנית הסתיימה ב-/],
  ];
  for (const [name, state, line] of cases) {
    await setState(state);
    const page = await open(browser, 'owner', SETTINGS_URL, DESK);
    await expect(page.getByTestId('plan-usage')).toBeVisible();
    const notice = page.getByTestId('plan-usage').getByTestId('new-work-owner');
    if (!line) await expect(notice).toHaveCount(0);
    else {
      await expect(notice).toHaveText(line);
      const button = (await notice.getByRole('link').boundingBox())!;
      expect(button.height).toBeGreaterThanOrEqual(44);
      await expect(page.getByTestId('plan-usage')).not.toContainText('קרוב למגבלה');
      await shot(page, `settings-owner-${name}-1440`);
    }
    await page.context().close();
  }
});

test('settings on a phone: no sideways scroll; management reads that invoices are not read, and no reason', async ({ browser }) => {
  await setState({ status: 'trialing', trialEnded: 20 });
  const owner = await open(browser, 'owner', SETTINGS_URL, PHONE);
  await expect(owner.getByTestId('new-work-owner')).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(owner, 'settings-owner-stopped-390');
  await owner.context().close();

  const manager = await open(browser, 'manager', SETTINGS_URL, PHONE);
  const notice = manager.getByTestId('new-work-management');
  await expect(notice).toHaveText('חשבוניות חדשות לא נקראות כרגע, דברו עם הבעלים');
  await expect(notice).not.toHaveText(OWNER_ONLY);
  await shot(manager, 'settings-manager-stopped-390');
  await manager.context().close();
});

test('an ended plan still opens what it had: invoices, leaks, exports and reports', async ({ browser }) => {
  test.setTimeout(180_000);
  await setState({ status: 'canceled', periodEnded: 90 });
  const page = await open(browser, 'owner', '/dashboard/invoices', DESK);
  for (const path of ['/dashboard/invoices', '/dashboard/leaks', '/dashboard/exports', '/dashboard/reports/monthly', '/dashboard/receiving']) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.locator('main').first(), path).toBeVisible();
    await expect(page.getByText(/^שדרגו/), path).toHaveCount(0);
  }
  await page.context().close();
});

test('an invoice not read: stopped work is told as such, a real monthly limit as before', async ({ browser }) => {
  const id = await failedInvoice();
  await setState({ status: 'trialing', trialEnded: 20 });
  const stopped = await open(browser, 'owner', `/dashboard/invoices/${id}`, DESK);
  const box = stopped.getByTestId('invoice-ocr-failed');
  await expect(box.getByTestId('new-work-owner')).toBeVisible({ timeout: 30_000 });
  await expect(box).not.toContainText('מכסת');
  await shot(stopped, 'invoice-owner-stopped-1440');
  await stopped.context().close();

  await setState({ status: 'active' });
  const running = await open(browser, 'owner', `/dashboard/invoices/${id}`, DESK);
  await expect(running.getByTestId('invoice-ocr-failed')).toHaveText('מכסת הסריקות החודשית נגמרה. הזינו את הנתונים ידנית.', { timeout: 30_000 });
  await running.context().close();
});

test('receiving on a phone: the receiver reads that new invoices wait, and keeps counting', async ({ browser }) => {
  test.setTimeout(180_000);
  await setState({ status: 'trialing', trialEnded: 20 });
  const poId = await withSql(async (sql) => {
    const [po] = await sql<{ id: string }[]>`
      insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source, notes)
      select ${restaurantId}, id, now() + interval '1 hour', 'sent', 'manual', 'e2e-access-rules' from suppliers
      where restaurant_id = ${restaurantId} order by name limit 1 returning id`;
    made.orders.push(po!.id);
    await sql`insert into po_lines (po_id, product_id, raw_description, qty_ordered, unit, unit_price_expected)
      select ${po!.id}, id, canonical_name, 3, 'ק״ג', 10 from products
      where restaurant_id = ${restaurantId} and canonical_name ~ '[א-ת]' order by canonical_name limit 3`;
    return po!.id;
  });
  const page = await open(browser, 'receiver', `/dashboard/receiving/${poId}`, PHONE);
  let invoiceId = '';
  await page.route('**/api/trpc/receiving.registerInvoice**', async (route: Route) => {
    const res = await route.fetch();
    const body = (await res.json()) as Array<{ result?: { data?: { json?: Record<string, unknown> } } }>;
    const json = body[0]?.result?.data?.json;
    if (json) {
      invoiceId = String(json.invoiceId);
      json.ocrQueued = true; // the test plays the worker
    }
    await route.fulfill({ response: res, json: body });
  });
  await page.getByTestId('scan-input').setInputFiles({ name: 'invoice.png', mimeType: 'image/png', buffer: TINY_PNG });
  await expect(page.getByTestId('scan-status')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: /^קראו את החשבונית/ }).click();
  await expect.poll(() => invoiceId, { timeout: 30_000 }).not.toBe('');
  made.invoices.push(invoiceId);
  await withSql(
    (sql) => sql`update invoices set status = 'parsed', ocr_confidence = 0,
      ocr_payload = ${sql.json({ provider: 'claude_vision', raw: { ocrFailed: true, reason: 'quota_exceeded' } })} where id = ${invoiceId}`,
  );
  const banner = page.getByTestId('ocr-notice-quota');
  await expect(banner).toHaveText('חשבוניות חדשות ממתינות, דברו עם הבעלים', { timeout: 60_000 });
  await expect(banner).not.toHaveText(OWNER_ONLY);
  await expect(banner.getByRole('link')).toHaveCount(0);
  await shot(page, 'receiving-receiver-stopped-390');
  await page.context().close();
});
