import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { he as ingestHe } from '../lib/i18n/messages/ingest/he';
import { he as ovHe } from '../lib/i18n/messages/overview/he';
import { he as receivingHe } from '../lib/i18n/messages/receiving/he';
import { receivingDelivery as arDelivery } from '../lib/i18n/messages/receiverLangs/overlays/ar/receivingDelivery';
import { common as arCommon } from '../lib/i18n/messages/receiverLangs/overlays/ar/common';
import { he as deliveryHe } from '../lib/i18n/messages/receiving/delivery.he';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql, ensurePasswordUser } from './helpers';

/**
 * What a first walk through the product stumbled over (02.01.2027): the places where the screen
 * said something that was no longer so, or said nothing. Only what a person sees is here; the
 * wording and the rules behind it have unit tests beside them.
 *
 * Receiving: what waits on the phone is said only while it waits, and never over the way back; a
 * close with no connection answers. Incoming invoices: a file just uploaded is not "nothing came".
 */
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
const BACK = receivingHe.po.backToList;

type Cookies = Awaited<ReturnType<BrowserContext['cookies']>>;
let restaurantId = '';
/** The demo's `features.dockCountFirst` before this file ran (null = not set). */
let countFirstBefore: boolean | null = null;
const madeOrders: string[] = [];

const settingsOf = `case jsonb_typeof(settings) when 'object' then settings when 'string' then (settings #>> '{}')::jsonb else '{}'::jsonb end`;

async function withSql<T>(run: (sql: ReturnType<typeof e2eSql>) => Promise<T>): Promise<T> {
  const sql = e2eSql();
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

async function signedIn(browser: Browser, baseURL: string, email: string): Promise<Cookies> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto('/login');
  await page.locator('form:has(#password) [name=email]').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('form:has(#password) button[type=submit]').click();
  await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
  const cookies = await context.cookies();
  await context.close();
  return cookies;
}

const settings = (baseURL: string, locale = 'he') => [
  { name: 'rm_locale', value: locale, url: baseURL },
  { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
];

/** `features.dockCountFirst` on the demo restaurant: on, off, or null to drop it. */
const setCountFirst = (value: boolean | null) =>
  withSql((sql) =>
    value === null
      ? sql`update restaurants set settings = (${sql.unsafe(settingsOf)}) #- '{features,dockCountFirst}' where id = ${restaurantId}`
      : sql`update restaurants set settings = jsonb_set(${sql.unsafe(settingsOf)}, '{features,dockCountFirst}', to_jsonb(${value}::boolean), true) where id = ${restaurantId}`,
  );

test.beforeAll(async () => {
  await withSql(async (sql) => {
    const [r] = await sql<{ id: string; prev: string | null }[]>`
      select id, (${sql.unsafe(settingsOf)}) #>> '{features,dockCountFirst}' as prev from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    if (!r) throw new Error('demo restaurant missing from the e2e DB');
    restaurantId = r.id;
    countFirstBefore = r.prev === null ? null : r.prev === 'true';
  });
});

test.afterAll(async () => {
  if (!restaurantId) return;
  await setCountFirst(countFirstBefore);
  if (madeOrders.length === 0) return;
  await withSql(async (sql) => {
    await sql`delete from gr_lines where gr_id in (select id from goods_receipts where po_id in ${sql(madeOrders)})`;
    await sql`delete from goods_receipts where po_id in ${sql(madeOrders)}`;
    await sql`delete from po_lines where po_id in ${sql(madeOrders)}`;
    await sql`delete from purchase_orders where id in ${sql(madeOrders)}`;
  });
});

test.describe('receiving on a phone', () => {
  test.use(PHONE);
  let cookies: Cookies = [];

  interface Po {
    poId: string;
    names: string[];
  }

  async function freshPo(tag: string, n = 3): Promise<Po> {
    return withSql(async (sql) => {
      const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${restaurantId} order by name limit 1`;
      const prods = await sql<{ id: string; name: string }[]>`
        select id, canonical_name as name from products
        where restaurant_id = ${restaurantId} and canonical_name ~ '[א-ת]' order by canonical_name offset 20 limit ${n}`;
      const [po] = await sql<{ id: string }[]>`
        insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source, notes)
        values (${restaurantId}, ${sup!.id}, now() + interval '1 hour', 'sent', 'manual', ${`e2e-first-walk-${tag}`}) returning id`;
      for (const [i, p] of prods.entries()) {
        await sql`insert into po_lines (po_id, product_id, raw_description, qty_ordered, unit, unit_price_expected)
          values (${po!.id}, ${p.id}, ${p.name}, ${4 + i}, 'ק״ג', ${12 + i})`;
      }
      madeOrders.push(po!.id);
      return { poId: po!.id, names: prods.map((p) => p.name) };
    });
  }

  const counted = (poId: string) =>
    withSql(async (sql) => {
      const [r] = await sql<{ n: number }[]>`
        select count(*)::int as n from gr_lines l join goods_receipts g on g.id = l.gr_id where g.po_id = ${poId} and l.qty_received > 0`;
      return r!.n;
    });

  const row = (page: Page, name: string) => page.getByTestId('count-line').filter({ hasText: name });
  const tick = (page: Page, name: string) => row(page, name).getByTestId('count-arrived').tap();

  /** Where a thumb lands: the middle of the link, and a little to each side of it. */
  async function tapsThatReachTheWayBack(page: Page): Promise<string> {
    return page.getByRole('link', { name: BACK }).evaluate((a) => {
      const r = a.getBoundingClientRect();
      return [0.25, 0.5, 0.75]
        .map((x) => document.elementFromPoint(r.left + r.width * x, r.top + r.height / 2))
        .map((hit) => (hit && a.contains(hit) ? 'link' : `covered by ${hit?.closest('[data-testid]')?.getAttribute('data-testid') ?? hit?.tagName}`))
        .join(', ');
    });
  }
  const FREE = 'link, link, link';

  const tapMiddle = async (page: Page, name: string) => {
    const box = (await page.getByRole('link', { name }).boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  };

  /** The worker that answers `/dashboard` without a connection is in place. */
  const workerReady = (page: Page) =>
    expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).some((r) => r.scope.endsWith('/dashboard') && r.active?.state === 'activated')), { timeout: 30_000 })
      .toBe(true);

  test.beforeAll(async ({ browser, baseURL }) => {
    cookies = await signedIn(browser, baseURL!, 'receiver@kfar-hazeitim.test');
    await setCountFirst(true);
  });
  test.beforeEach(async ({ context, baseURL }) => {
    await context.addCookies([...cookies, ...settings(baseURL!)]);
  });

  test('"ממתינים" is said only while something waits: once every count is saved the line goes', async ({ page }) => {
    test.setTimeout(120_000);
    const po = await freshPo('waits');
    await page.goto(`/dashboard/receiving/${po.poId}`);
    await page.waitForLoadState('networkidle');
    for (const name of po.names) await tick(page, name);
    await expect.poll(() => counted(po.poId), { timeout: 30_000 }).toBe(po.names.length);
    for (const name of po.names) await expect(row(page, name).getByTestId('line-save-state')).toHaveAttribute('data-state', 'saved');

    await page.waitForTimeout(3_000); // longer than a line that waits needs to show up
    await expect(page.getByTestId('pwa-sync-banner')).toHaveCount(0);
    expect(await tapsThatReachTheWayBack(page)).toBe(FREE);
  });

  test('without a connection the line that says what waits leaves the way back free, and it leads to the kept list', async ({ page, context }) => {
    test.setTimeout(180_000);
    const po = await freshPo('way-back');
    // "היום" is on the phone, as on every working day.
    await page.goto('/dashboard');
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/dashboard', { cacheName: 'rm-receiver-snapshot-v1' }))), { timeout: 60_000 }).toBe(true);
    await page.goto(`/dashboard/receiving/${po.poId}`);
    await page.waitForLoadState('networkidle');
    await tick(page, po.names[0]!);
    await expect.poll(() => counted(po.poId), { timeout: 30_000 }).toBe(1);

    await context.setOffline(true);
    await tick(page, po.names[1]!);
    await expect(page.getByTestId('pwa-queue-count')).toContainText('1');
    expect(await tapsThatReachTheWayBack(page)).toBe(FREE);
    // What waits can still be opened from the same line.
    await page.getByTestId('pwa-outbox-open').tap();
    await expect(page.getByTestId('pwa-outbox-item')).toHaveCount(1);
    await page.keyboard.press('Escape');

    await tapMiddle(page, BACK);
    await expect(page.getByTestId('leave-sheet')).toBeVisible({ timeout: 2_000 });
    await page.getByTestId('leave-go').tap();
    await expect(page.locator('main h1')).toHaveText(ovHe.homeTitle.receiver);
    await context.setOffline(false);
  });

  test('closing with no connection before the first mark reached the server says that nothing closed, and what is kept', async ({ page, context }) => {
    test.setTimeout(180_000);
    const po = await freshPo('no-signal');
    await page.goto(`/dashboard/receiving/${po.poId}`);
    await page.waitForLoadState('networkidle');
    await workerReady(page);
    await context.setOffline(true);
    for (const name of po.names) await tick(page, name);
    await page.getByTestId('close-receipt').tap();
    await page.getByTestId('close-nodoc').tap();

    const words = deliveryHe.delivery.dock.notClosed;
    const answer = page.getByRole('dialog', { name: words.title });
    await expect(answer).toBeVisible();
    await expect(answer).toContainText('3 פריטים');
    await expect(answer).toContainText(words.next);
    await expect(page.getByTestId('receipt-confirmed')).toHaveCount(0);

    // Back to the count, with every mark still there.
    await answer.getByRole('button', { name: deliveryHe.delivery.dock.actions.backToCount }).tap();
    await expect(answer).toHaveCount(0);
    for (const name of po.names) await expect(row(page, name)).toHaveAttribute('data-resolved', 'true');

    // Asked again, and this time on to the other deliveries. This phone never kept the list: the page that
    // comes instead says that the count is safe, not only photographs.
    await page.getByTestId('close-receipt').tap();
    await page.getByTestId('close-nodoc').tap();
    await answer.getByRole('button', { name: BACK }).tap();
    await expect(page.getByRole('heading', { name: 'אין חיבור לאינטרנט' })).toBeVisible();
    await expect(page.locator('main')).toContainText('מה שספרתם וצילמתם שמור בטלפון');

    // The connection is back: the delivery opens with the count, and it reaches the server.
    await context.setOffline(false);
    await page.goto(`/dashboard/receiving/${po.poId}`);
    await expect.poll(() => counted(po.poId), { timeout: 30_000 }).toBe(po.names.length);
  });

  test('the answer leaves by itself when the connection returns, and the close goes through', async ({ page, context }) => {
    test.setTimeout(180_000);
    const po = await freshPo('signal-back', 2);
    await page.goto(`/dashboard/receiving/${po.poId}`);
    await page.waitForLoadState('networkidle');
    await context.setOffline(true);
    for (const name of po.names) await tick(page, name);
    await page.getByTestId('close-receipt').tap();
    await page.getByTestId('close-nodoc').tap();
    const answer = page.getByRole('dialog', { name: deliveryHe.delivery.dock.notClosed.title });
    await expect(answer).toBeVisible();
    await context.setOffline(false);
    await expect(answer).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => counted(po.poId), { timeout: 30_000 }).toBe(po.names.length);
    await page.getByTestId('close-receipt').tap();
    await page.getByTestId('close-nodoc').tap();
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 60_000 });
  });

  test('a receiver who reads Arabic finds the role and the answer in Arabic', async ({ page, context, baseURL }) => {
    test.setTimeout(120_000);
    const po = await freshPo('arabic', 2);
    await context.addCookies(settings(baseURL!, 'ar'));
    await page.goto(`/dashboard/receiving/${po.poId}`);
    await page.waitForLoadState('networkidle');
    const header = page.getByTestId('top-bar');
    await expect(header).toContainText(arCommon.shell.screens.receiving);
    await expect(header).not.toContainText('Receiver');
    await context.setOffline(true);
    for (const name of po.names) await tick(page, name);
    await page.getByTestId('close-receipt').tap();
    await page.getByTestId('close-nodoc').tap();
    await expect(page.getByRole('dialog', { name: arDelivery.delivery.dock.notClosed.title })).toBeVisible();
    await context.setOffline(false);
  });
});

test.describe('incoming invoices', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const EMAIL = 'bookkeeper@e2e-first-walk.test';
  let emptyId = '';
  let userId = '';
  let cookies: Cookies = [];

  // A restaurant no message ever reached: there is nothing to list, and the upload stands above that.
  test.beforeAll(async ({ browser, baseURL }) => {
    await ensurePasswordUser({ email: EMAIL, password: PASSWORD });
    await withSql(async (sql) => {
      const [main] = await sql<{ billing: string | null }[]>`select billing_account_id as billing from restaurants where id = ${restaurantId}`;
      const [made] = await sql<{ id: string }[]>`
        insert into restaurants (name, billing_account_id, settings)
        values ('המסעדה הריקה של FIRST-WALK', ${main!.billing}, ${sql.json({ features: { all: true } })}) returning id`;
      emptyId = made!.id;
      const [user] = await sql<{ id: string }[]>`select id from users where email = ${EMAIL}`;
      userId = user!.id;
      await sql`delete from memberships where user_id = ${userId}`;
      await sql`insert into memberships (user_id, restaurant_id, role) values (${userId}, ${emptyId}, 'bookkeeper')`;
    });
    cookies = await signedIn(browser, baseURL!, EMAIL);
  });
  test.afterAll(async () => {
    await withSql(async (sql) => {
      if (userId) await sql`delete from memberships where user_id = ${userId}`;
      if (emptyId) await sql`delete from restaurants where id = ${emptyId}`;
    });
  });

  test('under a file that was just uploaded nothing says that no invoice came', async ({ page, context, baseURL }) => {
    test.setTimeout(120_000);
    await context.addCookies([...cookies, ...settings(baseURL!)]);
    await page.goto('/dashboard/inbox');
    const empty = page.getByText(ingestHe.inbox.emptyTitle, { exact: true });
    await expect(empty).toBeVisible();
    await page.getByTestId('intake-upload-input').setInputFiles({
      name: 'invoice.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n% first walk\n'),
    });
    await expect(page.getByTestId('intake-upload-item')).toHaveAttribute('data-state', 'sent', { timeout: 30_000 });
    // The empty list speaks of messages only: as true with the file above it, and after a reload.
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await expect(empty).toBeVisible();
      await expect(page.locator('main')).not.toContainText('עדיין לא התקבלו חשבוניות');
    }
  });
});
