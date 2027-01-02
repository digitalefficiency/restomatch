import { expect, test, type Browser, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql } from './helpers';
import { watchMovement, type Movement } from './movement';

/**
 * Polish package 5 (docs/ux/polish/5): a screen stands still from its first frame, the dish cost screen opens on its
 * dishes, and the line of the actual food cost says what the full card says.
 *
 * The seed has no dishes and no stock counts, so this file adds ten dishes and a closed period, and takes them away again.
 */
const MARK = 'UI-05';
const WIDTHS = { 1440: 900, 820: 1180, 390: 844 } as const;
type Width = keyof typeof WIDTHS;

const id = { restaurant: '', dish: '', order: '', supplier: '' };

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} order by created_at limit 1`;
    id.restaurant = r!.id;
    const [order] = await sql<{ id: string }[]>`
      select id from purchase_orders where restaurant_id = ${id.restaurant} and status = 'sent' order by created_at desc limit 1`;
    id.order = order!.id;
    const [supplier] = await sql<{ id: string }[]>`
      select supplier_id as id from invoices where restaurant_id = ${id.restaurant} and supplier_id is not null group by 1 order by count(*) desc, 1 limit 1`;
    id.supplier = supplier!.id;

    // Two closed counts, so the period between them has a cost, and the sales it is measured against.
    await sql`delete from inventory_counts where restaurant_id = ${id.restaurant}`;
    await sql`
      insert into inventory_counts (restaurant_id, count_date, status, total_value_agorot, food_sales_ex_vat, completed_at, notes) values
        (${id.restaurant}, (now() at time zone 'Asia/Jerusalem')::date - 32, 'completed', 900000, null, now(), ${MARK}),
        (${id.restaurant}, (now() at time zone 'Asia/Jerusalem')::date - 2, 'completed', 950000, 150000, now(), ${MARK})`;

    const dishes = await sql<{ id: string }[]>`
      insert into recipes (restaurant_id, name, category, menu_price_agorot, notes)
      select ${id.restaurant}, 'מנה לבדיקה ' || n, 'עיקריות', 4000 + n * 700, ${MARK} from generate_series(1, 10) n
      returning id`;
    id.dish = dishes[0]!.id;
    await sql`
      insert into recipe_items (restaurant_id, recipe_id, product_id, quantity, unit, sort_order)
      select ${id.restaurant}, r.id, p.id, 0.2, p.default_unit, p.n
      from recipes r cross join (
        select p.id, p.default_unit, row_number() over (order by p.canonical_name) as n from products p
        where p.restaurant_id = ${id.restaurant} and exists (select 1 from price_history h where h.product_id = p.id)
        order by p.canonical_name limit 5
      ) p
      where r.restaurant_id = ${id.restaurant} and r.notes = ${MARK}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await sql`delete from recipe_items where recipe_id in (select id from recipes where restaurant_id = ${id.restaurant} and notes = ${MARK})`;
    await sql`delete from recipes where restaurant_id = ${id.restaurant} and notes = ${MARK}`;
    await sql`delete from inventory_counts where restaurant_id = ${id.restaurant} and notes = ${MARK}`;
  } finally {
    await sql.end();
  }
});

async function screen(browser: Browser, baseURL: string, width: Width): Promise<Page> {
  const touch = width < 1024;
  const context = await browser.newContext({
    baseURL,
    storageState: OWNER_STATE,
    viewport: { width, height: WIDTHS[width] },
    hasTouch: touch,
    isMobile: touch,
  });
  await context.addCookies([
    { name: 'rm_locale', value: 'he', url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
  ]);
  return context.newPage();
}

/** In the app itself, without loading the document again. */
async function go(page: Page, path: string) {
  await page.evaluate((to) => (window as unknown as { next: { router: { push(path: string): void } } }).next.router.push(to), path);
  await page.waitForURL((url) => url.pathname === path);
}

/** Each screen that got a late part, and what has to stand on it at the end. */
const SCREENS: { name: string; path: () => string; there: (page: Page) => Promise<void>; back?: boolean }[] = [
  {
    name: 'the files for the bookkeeper',
    path: () => '/dashboard/exports',
    there: async (page) => {
      await expect(page.getByTestId('export-summary')).toContainText('₪');
      await expect(page.getByTestId('export-download')).toBeVisible();
    },
    back: true,
  },
  {
    name: 'dish cost',
    path: () => '/dashboard/recipes',
    there: async (page) => {
      await expect(page.getByTestId('food-cost-actual')).toContainText('%');
      await expect(page.getByRole('tab')).toHaveCount(5);
    },
    back: true,
  },
  {
    name: 'the stock count',
    path: () => '/dashboard/inventory',
    there: async (page) => {
      await expect(page.getByTestId('food-cost-actual')).toContainText('%');
      await expect(page.getByTestId('control-room-equation')).toBeVisible();
      await expect(page.getByTestId('count-history').getByRole('link').first()).toBeVisible();
    },
    back: true,
  },
  {
    name: 'integrations',
    path: () => '/dashboard/integrations',
    there: async (page) => expect(page.locator('#acc-expenseAccount')).toBeVisible(),
    back: true,
  },
  {
    name: 'the names of the products',
    path: () => '/dashboard/products',
    there: async (page) => expect(page.getByRole('progressbar').first()).toBeVisible(),
  },
  {
    name: 'one dish',
    path: () => `/dashboard/recipes/${id.dish}`,
    there: async (page) => expect(page.getByTestId('line-share').first()).toContainText('%'),
  },
  {
    name: 'a new dish',
    path: () => '/dashboard/recipes/new',
    there: async (page) => expect(page.getByTestId('recipe-live')).toBeVisible(),
  },
  {
    name: 'notices',
    path: () => '/dashboard/settings/notifications',
    there: async (page) => expect(page.locator('main h3').first()).toBeVisible(),
  },
  {
    name: 'one order',
    path: () => `/dashboard/orders/${id.order}`,
    there: async (page) => expect(page.getByTestId('supplier-confirm-card')).toBeVisible(),
  },
];

for (const { name, path, there, back } of SCREENS) {
  test(`${name}: nothing moves while the answers are on their way`, async ({ browser, baseURL }) => {
    const moved: string[] = [];
    const open: { width: Width; page: Page; movement: Movement }[] = [];
    // One window opens after the other, and then all of them wait for their answers together.
    for (const width of Object.keys(WIDTHS).map(Number) as Width[]) {
      const page = await screen(browser, baseURL!, width);
      const movement = await watchMovement(page);
      movement.hold(1500);
      await page.goto(path());
      open.push({ width, page, movement });
    }
    const settle = async (when: string) => {
      const found = await Promise.all(open.map(async ({ width, movement }) => (await movement.found()).map((m) => `${width}${when}: ${m}`)));
      moved.push(...found.flat());
      for (const { page } of open) await there(page);
    };
    await settle('');
    if (back) {
      for (const { page, movement } of open) {
        movement.hold(0);
        await go(page, '/dashboard/settings');
        await movement.found();
      }
      for (const { page, movement } of open) {
        movement.hold(1500);
        await movement.forget();
        await page.goBack({ waitUntil: 'commit' });
        await page.waitForURL((url) => url.pathname === path());
      }
      await settle(', back');
    }
    await Promise.all(open.map(({ page }) => page.context().close()));
    expect(moved).toEqual([]);
  });
}

test('a slow network: nothing moves on the screens with the most late parts', async ({ browser, baseURL }) => {
  const moved: string[] = [];
  const page = await screen(browser, baseURL!, 390);
  const movement = await watchMovement(page);
  const network = await page.context().newCDPSession(page);
  const speed = (latency: number, bytes: number) =>
    network.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: bytes, uploadThroughput: bytes });
  for (const { name, path, there } of SCREENS.filter((s) => s.back)) {
    // The code of the screen first (the development server sends ten times what the product does), then the screen itself.
    await speed(0, -1);
    await page.goto(path());
    await there(page);
    await movement.found();
    await go(page, '/dashboard/settings');
    await movement.found();
    await speed(300, 200_000);
    await movement.forget();
    await go(page, path());
    moved.push(...(await movement.found()).map((m) => `${name}: ${m}`));
    await there(page);
  }
  await page.context().close();
  expect(moved).toEqual([]);
});

test('dish cost: the dishes begin in the upper two thirds of the window', async ({ browser, baseURL }) => {
  const page = await screen(browser, baseURL!, 1440);
  await page.goto('/dashboard/recipes');
  await expect(page.getByTestId('food-cost-actual')).toContainText('%');
  const table = (await page.locator('main table').first().boundingBox())!;
  expect(table.y).toBeLessThanOrEqual(600);
  await page.context().close();
});

for (const width of [1440, 390] as const) {
  test(`the files for the bookkeeper: another range leaves the download button where it is, also when its answer fails (${width})`, async ({ browser, baseURL }) => {
    const moved: string[] = [];
    const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
    for (const fails of [false, true]) {
      const page = await screen(browser, baseURL!, width);
      const movement = await watchMovement(page);
      // On the 30th "30 days" is a whole month, and a month is written with its name: for the browser it is the 15th.
      await page.clock.setFixedTime(new Date(`${new Date().toISOString().slice(0, 8)}15T09:00:00Z`));
      await page.goto(`/dashboard/exports?from=${day(75)}&to=${day(50)}`);
      const summary = page.getByTestId('export-summary');
      await expect(summary).toContainText('₪');
      await movement.found();

      // While the sums of the other range are on their way, the old ones are gone and their room is still there.
      movement.hold(1500, { fails });
      await movement.forget();
      await page.getByRole('group', { name: 'טווחים מהירים' }).getByRole('button', { name: '30 יום', exact: true }).click();
      await expect(summary).toHaveAttribute('aria-busy', 'true');
      await expect(summary.locator('dl')).toBeHidden();
      await page.waitForTimeout(700);
      const waiting = await movement.soFar();
      const after = await movement.found();
      await expect(fails ? summary.getByRole('alert') : summary.locator('dl')).toBeVisible();
      moved.push(...(fails ? after : waiting).map((m) => `${fails ? 'failed' : 'waiting'}: ${m}`));
      await page.context().close();
    }
    expect(moved).toEqual([]);
  });
}

test('a new order: suppliers that could not be read are not "no suppliers"', async ({ browser, baseURL }) => {
  const page = await screen(browser, baseURL!, 390);
  const movement = await watchMovement(page);
  movement.hold(0, { fails: true });
  await page.goto('/dashboard/orders/new');
  const failed = page.locator('main').getByRole('alert');
  await expect(failed).toBeVisible();
  await expect(page.locator('main [data-empty-kind]')).toHaveCount(0);
  movement.hold(0);
  await failed.getByRole('button').click();
  await expect(page.getByTestId('supplier-row').first()).toBeVisible();
  await page.context().close();
});

test('the actual food cost: one line above the dishes says what its card says, and what is missing', async ({ browser, baseURL }) => {
  const sql = e2eSql();
  const page = await screen(browser, baseURL!, 1440);
  const text = async (path: string) => {
    await page.goto(path);
    const card = page.getByTestId('food-cost-period');
    await expect(card).toContainText(/מהמכירות|הזינו את מכירות המזון|מחושבת בין שתי ספירות/);
    return (await card.innerText()).replace(/[\u2066-\u2069\u200e\u200f]/g, '').replace(/\s+/g, ' ');
  };
  const both = async () => ({ line: await text('/dashboard/recipes'), card: await text('/dashboard/inventory') });
  const DATES = /\d{2}\.\d{2}\.\d{4} עד \d{2}\.\d{2}\.\d{4}/;
  const MONEY = /[\d,]+(?:\.\d{2})?\s?₪/;
  try {
    const counted = await both();
    const percent = counted.card.match(/[\d.]+%/)![0];
    expect(counted.line).toContain(percent);
    expect(counted.line.match(DATES)![0]).toBe(counted.card.match(DATES)![0]);
    // The amount stands after "of the sales" in both, and both say that it is before VAT.
    const amount = (of: string) => of.slice(of.indexOf('מהמכירות')).match(MONEY)![0];
    expect(amount(counted.line)).toBe(amount(counted.card));
    expect(counted.line).toContain('לפני מע״מ');
    expect(counted.card).toContain('לפני מע״מ');

    // No sales: the amount stands in the place of the percent, and the line asks for the sales.
    await sql`update inventory_counts set food_sales_ex_vat = null where restaurant_id = ${id.restaurant} and notes = ${MARK}`;
    const noSales = await both();
    expect(noSales.line).toContain(noSales.card.match(MONEY)![0]);
    for (const said of Object.values(noSales)) expect(said).toContain('הזינו את מכירות המזון של התקופה');

    // One count: there is no period yet.
    await sql`delete from inventory_counts where restaurant_id = ${id.restaurant} and notes = ${MARK} and food_sales_ex_vat is null and count_date < (now() at time zone 'Asia/Jerusalem')::date - 10`;
    const oneCount = await both();
    for (const said of Object.values(oneCount)) expect(said).toContain('מחושבת בין שתי ספירות');
    expect(oneCount.line).not.toMatch(/[\d.]+%|₪/);
  } finally {
    await sql.end();
    await page.context().close();
  }
});
