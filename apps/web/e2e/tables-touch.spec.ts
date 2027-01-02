import { expect, test, type Browser, type Page } from '@playwright/test';
import { DEMO_OWNER_EMAIL, DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql } from './helpers';

/**
 * Tables and touch, on the screens that hold the product's lists:
 *  - on a phone and on a tablet no table is wider than the box it stands in, so nothing is cut beside the screen;
 *  - whatever is pressed with a finger has 44 by 44 px that are its own, and no other target lies over it;
 *  - the cards of a phone are the rows of the desk: the same ones, in the same order, with the same figures;
 *  - what stands in a row is not bold: 600 is for titles and totals (SPEC §3), and on a card the name is the title;
 *  - a long list of names starts short on a phone, and nothing in it is out of reach;
 *  - the page ends where its content ends, and a sheet of paper holds every row.
 *
 * The demo restaurant has no second branch, no dishes, no stock count and no agreed prices, so they are added here and
 * taken out after.
 */

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const TABLET = { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true };
/** The narrowest screen that still shows tables and not cards. */
const SMALL_TABLET = { width: 768, height: 1024 };
const DESK = { viewport: { width: 1440, height: 900 } };

const TAG = 'e2e tables';
const LONG_DISH = 'פילה סלמון בתנור עם תפוחי אדמה, לימון ושום קונפי';
let ids = { restaurant: '', branch: '', billing: '', posImport: '', count: '', supplier: '', priced: '', order: '', product: '' };

interface Screen {
  name: string;
  path: () => string;
  /** A step after the page has loaded (a tab that has no address of its own). */
  then?: (page: Page) => Promise<void>;
  /** The screen's rows become cards on a phone: compare the two. */
  rows?: boolean;
}

/** A file is read and nothing is written: one plain row, one whose price is far from today's, one with no price. */
async function readPriceList(page: Page) {
  const quoted = (cell: string) => `"${cell.replaceAll('"', '""')}"`;
  const lines = ['מק"ט,תיאור,מחיר', `${ids.priced},${quoted(LONG_DISH)},99999.90`, `new-1,${quoted(LONG_DISH)},"1,234.89"`, 'new-2,שורה בלי מחיר,'];
  await page.locator('input[type=file]').setInputFiles({ name: `${TAG}.csv`, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n'), 'utf8') });
  await page.getByRole('button', { name: 'ניתוח הקובץ' }).click();
  await expect(page.locator('#imp-check')).toBeVisible();
}

/** Too low today, and not of a table: the way back in the page's head. The trail takes its place. Only shrinks. */
const KNOWN_SMALL = ['all branches · small target · חזרה לסקירת הרשת'];
/** The desk's table of agreed prices draws itself and still has its name and its price in bold. Only shrinks. */
const KNOWN_BOLD = ['contract prices'];

const SCREENS: Screen[] = [
  { name: 'suppliers', path: () => '/dashboard/suppliers', rows: true },
  { name: 'ledger', path: () => '/dashboard/suppliers/ledger', rows: true },
  { name: 'supplier ledger', path: () => `/dashboard/suppliers/${ids.supplier}?tab=ledger`, rows: true },
  { name: 'supplier orders', path: () => `/dashboard/suppliers/${ids.supplier}?tab=orders`, rows: true },
  { name: 'supplier catalogue', path: () => `/dashboard/suppliers/${ids.supplier}?tab=catalog`, rows: true },
  { name: 'orders', path: () => '/dashboard/orders', rows: true },
  { name: 'order', path: () => `/dashboard/orders/${ids.order}` },
  { name: 'leaks', path: () => '/dashboard/leaks?p=last_month' },
  { name: 'leak breakdown', path: () => '/dashboard/leaks/breakdown' },
  { name: 'leak breakdown, last month', path: () => '/dashboard/leaks/breakdown?p=last_month' },
  { name: 'dish cost', path: () => '/dashboard/recipes', rows: true },
  { name: 'dish cost, price changes', path: () => '/dashboard/recipes', then: (p) => p.locator('#tab-changes').click() },
  { name: 'dish cost, sales', path: () => '/dashboard/recipes', then: (p) => p.locator('#tab-pos').click(), rows: true },
  { name: 'chain', path: () => '/dashboard/chain?p=last_month', rows: true },
  { name: 'all branches', path: () => '/dashboard/chain/matrix?p=last_month', rows: true },
  { name: 'closed stock count', path: () => `/dashboard/inventory/${ids.count}`, rows: true },
  { name: 'products', path: () => '/dashboard/products' },
  { name: 'product', path: () => `/dashboard/products/${ids.product}` },
  { name: 'catalogue', path: () => '/dashboard/catalog', rows: true },
  { name: 'price list, before it is imported', path: () => `/dashboard/catalog/import?supplierId=${ids.supplier}`, then: readPriceList, rows: true },
  { name: 'contract prices', path: () => '/dashboard/contracts?tab=contracts', rows: true },
  { name: 'alert limits', path: () => '/dashboard/contracts?tab=thresholds', rows: true },
  { name: 'integrations', path: () => '/dashboard/integrations' },
];

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    const [main] = await sql<{ id: string; billing: string | null }[]>`
      select id, billing_account_id as billing from restaurants where name = ${DEMO_RESTAURANT_NAME} order by created_at limit 1`;
    const [owner] = await sql<{ id: string }[]>`select id from users where email = ${DEMO_OWNER_EMAIL}`;
    if (!main || !owner) throw new Error('the seed has no demo restaurant');
    ids.restaurant = main.id;
    const r = main.id;
    await sql.begin(async (tx) => {
      if (!main.billing) {
        const [acct] = await tx<{ id: string }[]>`insert into billing_accounts (name, owner_user_id) values (${TAG}, ${owner.id}) returning id`;
        ids.billing = acct!.id;
        await tx`update restaurants set billing_account_id = ${acct!.id} where id = ${r}`;
      }
      const [branch] = await tx<{ id: string }[]>`
        insert into restaurants (name, billing_account_id) values (${`${DEMO_RESTAURANT_NAME} סניף הנמל הדרומי`}, ${ids.billing || main.billing}) returning id`;
      ids.branch = branch!.id;
      await tx`insert into memberships (user_id, restaurant_id, role) values (${owner.id}, ${ids.branch}, 'owner')`;

      // Dishes: a long name, a dish with no price, a large sum; and a month of sales for them.
      await tx`
        insert into recipes (restaurant_id, name, name_en, category, is_sub_recipe, yield_qty, yield_unit, menu_price_agorot, active)
        values (${r}, ${LONG_DISH}, 'Oven-baked salmon fillet with potatoes, lemon and garlic confit', ${TAG}, false, 1, 'מנה', 9800, true),
               (${r}, 'חומוס הבית', 'House hummus', ${TAG}, false, 1, 'מנה', 3800, true),
               (${r}, 'מגש אירוח לאירוע גדול', 'Platter for a large event', ${TAG}, false, 1, 'מנה', 123456789, true),
               (${r}, 'מנת השף של היום', null, ${TAG}, false, 1, 'מנה', null, true)`;
      await tx`
        insert into recipe_items (restaurant_id, recipe_id, product_id, quantity, unit, waste_pct, sort_order)
        select ${r}, x.id, p.id, 0.2, p.default_unit, 5, p.i
        from recipes x cross join (select id, default_unit, row_number() over (order by canonical_name) i from products where restaurant_id = ${r}) p
        where x.restaurant_id = ${r} and x.category = ${TAG} and p.i <= 3`;
      const [imported] = await tx<{ id: string }[]>`
        insert into pos_sales_imports (restaurant_id, provider, filename, period_from, period_to, row_count, total_net, created_by)
        values (${r}, 'generic', ${TAG}, current_date - 33, current_date, 12, 184000, ${owner.id}) returning id`;
      ids.posImport = imported!.id;
      await tx`
        insert into pos_sales (restaurant_id, import_id, sold_on, item_ref, item_name, qty, net_amount)
        select ${r}, ${ids.posImport}, d::date, left(md5(x.name), 8), x.name, 7, 7 * x.menu_price_agorot / 118.0
        from recipes x, generate_series(current_date - 33, current_date, interval '3 days') d
        where x.restaurant_id = ${r} and x.category = ${TAG} and x.menu_price_agorot is not null`;

      // Two closed counts, so a line has a change since the one before.
      const counts = await tx<{ id: string; d: number }[]>`
        insert into inventory_counts (restaurant_id, count_date, status, counted_by, food_sales_ex_vat, total_value_agorot, completed_at)
        select ${r}, current_date - d, 'completed', ${owner.id}, 184000, 0, now() - make_interval(days => d) from unnest(array[34, 6]) d
        returning id, current_date - count_date as d`;
      ids.count = counts.find((c) => c.d === 6)!.id;
      for (const c of counts)
        await tx`
          insert into inventory_count_lines (restaurant_id, count_id, product_id, storage_area, qty, unit, unit_cost, value_agorot)
          select ${r}, ${c.id}, p.id, case p.i % 3 when 0 then 'fridge' when 1 then 'dry' else 'freezer' end,
                 2 + p.i % 9 + ${c.d}::int, p.default_unit, case when p.i % 7 > 0 then 12.5 end, case when p.i % 7 > 0 then (2 + p.i % 9 + ${c.d}::int) * 1250 end
          from (select id, default_unit, row_number() over (order by canonical_name) i from products where restaurant_id = ${r}) p where p.i <= 24`;
    });
    const one = async (rows: Promise<{ id: string }[]>) => (await rows)[0]!.id;
    ids.supplier = await one(sql`select supplier_id as id from purchase_orders where restaurant_id = ${r} group by supplier_id order by count(*) desc, supplier_id limit 1`);
    const [priced] = await sql<{ sku: string }[]>`
      select supplier_sku as sku from supplier_catalog_items
      where restaurant_id = ${r} and supplier_id = ${ids.supplier} and supplier_sku is not null and list_price > 0 order by supplier_sku limit 1`;
    ids.priced = priced!.sku;
    ids.order = await one(
      sql`select po.id from purchase_orders po join match_runs m on m.po_id = po.id where po.restaurant_id = ${r} order by po.created_at desc, po.id limit 1`,
    );
    ids.product = await one(sql`select product_id as id from price_history where restaurant_id = ${r} group by product_id order by count(*) desc, product_id limit 1`);

    // Agreed prices: one that goes on, one that ends soon, a large one, one from a file. Limits: of a supplier, of a kind of goods, of both.
    await sql`
      insert into supplier_contract_prices (restaurant_id, supplier_id, product_id, unit, contract_price, valid_from, valid_to, source, note)
      select ${r}, ${ids.supplier}, p.id, p.default_unit, case p.i when 3 then 123456.789 else 12.5 * p.i end, current_date - 400,
             case when p.i = 2 then current_date + 20 end, case when p.i = 4 then 'import' else 'manual' end, ${TAG}
      from (select id, default_unit, row_number() over (order by canonical_name) i from products where restaurant_id = ${r}) p where p.i <= 4`;
    await sql`
      insert into price_alert_thresholds (restaurant_id, supplier_id, category, threshold_pct, window_days, enabled)
      values (${r}, null, ${TAG}, 0.05, 14, true), (${r}, ${ids.supplier}, ${TAG}, 0.125, 30, false),
             (${r}, null, ${`${TAG} ${LONG_DISH}`}, 5, 120, true)`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    if (!ids.restaurant) return;
    const r = ids.restaurant;
    await sql`delete from inventory_counts where restaurant_id = ${r} and id in (select id from inventory_counts where restaurant_id = ${r} and food_sales_ex_vat = 184000)`;
    if (ids.posImport) await sql`delete from pos_sales_imports where id = ${ids.posImport}`;
    await sql`delete from recipes where restaurant_id = ${r} and category = ${TAG}`;
    await sql`delete from supplier_contract_prices where restaurant_id = ${r} and note = ${TAG}`;
    await sql`delete from price_alert_thresholds where restaurant_id = ${r} and category like ${`${TAG}%`}`;
    if (ids.branch) await sql`delete from restaurants where id = ${ids.branch}`;
    if (ids.billing) {
      await sql`update restaurants set billing_account_id = null where billing_account_id = ${ids.billing}`;
      await sql`delete from billing_accounts where id = ${ids.billing}`;
    }
  } finally {
    await sql.end();
    ids = { ...ids, restaurant: '', branch: '', billing: '', posImport: '' };
  }
});

/** Runs in the page: what is too wide, and unless only that is asked, what is too small to press, what is too bold, and the rows as they are read. */
function readScreen(onlyWidths = false) {
  const main = document.querySelector('main') ?? document.body;
  const shown = (el: Element) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && !el.closest('.sr-only, [inert], [aria-hidden=true]');
  };
  const words = (el: Element) => (el as HTMLElement).innerText.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();

  const wide = [...main.querySelectorAll('table')].filter(shown).flatMap((table) => {
    let box = table.parentElement;
    while (box && box !== document.body && !/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowX)) box = box.parentElement;
    const room = (box ?? document.documentElement).clientWidth;
    const name = table.dataset.testid ?? table.closest<HTMLElement>('[data-table]')?.dataset.table ?? table.caption?.textContent ?? 'a table';
    return table.offsetWidth > room ? [`${name}: ${table.offsetWidth} in ${room}`] : [];
  });
  const doc = document.documentElement;
  const sideways = doc.scrollWidth - doc.clientWidth;
  if (onlyWidths) return { wide, sideways, small: [], bold: [], empty: 0, rows: [] };

  const SEL =
    'a[href], button, summary, select, textarea, input:not([type=hidden]):not([type=file]), [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], [role=radio], [role=checkbox]';
  /** How much of the screen answers for this element around its middle; counting stops at 44. */
  const area = (el: HTMLElement) => {
    const labels = 'labels' in el && el.labels ? [...(el as HTMLInputElement).labels!] : [];
    const box = [...el.getClientRects()].sort((a, b) => b.width * b.height - a.width * a.height)[0] ?? el.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    const own = (px: number, py: number) => {
      const hit = document.elementFromPoint(px, py);
      if (!hit) return false;
      const label = hit.closest('label');
      return el === hit || el.contains(hit) || (label !== null && labels.includes(label));
    };
    if (!own(x, y)) return null;
    const reach = (dx: number, dy: number) => {
      let n = 0;
      while (n < 44 && own(x + dx * (n + 1), y + dy * (n + 1))) n += 1;
      return n;
    };
    return { w: reach(-1, 0) + reach(1, 0) + 1, h: reach(0, -1) + reach(0, 1) + 1 };
  };
  const small = [...main.querySelectorAll<HTMLElement>(SEL)].filter(shown).flatMap((el) => {
    // One pixel is lost to rounding when a box starts between two pixels.
    const enough = (a: ReturnType<typeof area>) => a !== null && a.w >= 43 && a.h >= 43;
    if (enough(area(el))) return [];
    // It may stand at the edge of the screen or under a bar: bring it to the middle and look again. `instant`, because
    // the app scrolls smoothly and the page would still be on its way.
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const a = area(el);
    const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) || el.tagName.toLowerCase();
    return enough(a) ? [] : [a ? `${name}: ${a.w} by ${a.h}` : `${name}: covered by something else`];
  });
  window.scrollTo({ top: 0, behavior: 'instant' });

  const bold = [...main.querySelectorAll<HTMLElement>('[data-row-id]')].filter(shown).flatMap((row) => {
    const name = row.matches('[data-row-card]') ? (row.querySelector('[data-card-open]') ?? row.querySelector(':scope > div > :first-child')) : null;
    const found: string[] = [];
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement!;
      const text = n.textContent!.trim();
      if (text && Number(getComputedStyle(el).fontWeight) >= 600 && !name?.contains(el) && shown(el)) found.push(text);
    }
    return found;
  });

  const end = Math.ceil(main.getBoundingClientRect().bottom + window.scrollY);
  const empty = doc.scrollHeight - Math.max(window.innerHeight, end);
  // What is seen of a row, without what only a screen reader hears.
  const seen = document.head.appendChild(document.createElement('style'));
  seen.textContent = 'main .sr-only { display: none !important }';
  const rows = [...main.querySelectorAll<HTMLElement>('[data-row-id]')].filter(shown).map((el) => ({ id: el.dataset.rowId!, text: words(el) }));
  seen.remove();
  return { wide, sideways, small, bold: [...new Set(bold)].slice(0, 6), empty, rows };
}

/** A phone starts a long list of names with its first rows: open the rest, as a person does. */
async function openTheRest(page: Page) {
  const next = page.locator('[data-first-more]');
  if ((await next.count()) === 0 || (await next.isVisible())) return;
  await page.getByRole('button', { name: 'טעינת עוד' }).click();
  await expect(next).toBeVisible();
}

/** Every number of a row, as written: 14,659 · 0.5% · 28.12.2026 · −3. */
/** An order of one line says so in words on its card ("שורה אחת"); the desk's column has the figure. */
const figures = (text: string) =>
  text
    .replaceAll('שורה אחת', '1 שורות')
    .match(/\d[\d,.]*%?/g)
    ?.map((n) => n.replace(/[.,]$/, '')) ?? [];

async function visit(page: Page, s: Screen, whole = false) {
  await page.goto(s.path());
  await page.waitForLoadState('networkidle').catch(() => {});
  if (s.then) {
    await s.then(page);
    await page.waitForLoadState('networkidle').catch(() => {});
  }
  await expect(page.locator('main h1').first()).toBeVisible();
  if (whole) await openTheRest(page);
  return page.evaluate(readScreen, false);
}

const tooBold = (s: Screen, read: Awaited<ReturnType<typeof visit>>) => read.bold.map((x) => `${s.name} · bold in a row · ${x}`);

async function open(browser: Browser, baseURL: string, device: typeof PHONE | typeof DESK): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, storageState: OWNER_STATE, ...device });
  await ctx.addCookies([
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
    { name: 'rm_locale', value: 'he', url: baseURL },
  ]);
  return ctx.newPage();
}

for (const [device, size] of [
  ['phone', PHONE],
  ['tablet', TABLET],
] as const) {
  test(`${device}: every table fits its box, every target has 44 px and no row is bold`, async ({ browser, baseURL }) => {
    test.setTimeout(420_000);
    const page = await open(browser, baseURL!, size);
    const wrong: string[] = [];
    for (const s of SCREENS) {
      await test.step(s.name, async () => {
        const read = await visit(page, s);
        wrong.push(...read.wide.map((x) => `${s.name} · wider than its box · ${x}`), ...read.small.map((x) => `${s.name} · small target · ${x}`));
        if (device === 'phone' || !KNOWN_BOLD.includes(s.name)) wrong.push(...tooBold(s, read));
        if (read.sideways > 0) wrong.push(`${s.name} · the page scrolls sideways by ${read.sideways} px`);
        if (read.empty > 1) wrong.push(`${s.name} · ${read.empty} px of nothing below the content`);
        if (device === 'phone') return;
        await page.setViewportSize(SMALL_TABLET);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const small = await page.evaluate(readScreen, true);
        wrong.push(...small.wide.map((x) => `${s.name} · wider than its box on a screen of ${SMALL_TABLET.width} · ${x}`));
        if (small.sideways > 0) wrong.push(`${s.name} · a page of ${SMALL_TABLET.width} scrolls sideways by ${small.sideways} px`);
        await page.setViewportSize(TABLET.viewport);
      });
    }
    expect(wrong.filter((w) => !KNOWN_SMALL.some((known) => w.startsWith(known)))).toEqual([]);
    await page.context().close();
  });
}

test('paper holds every row of a table that scrolls on the screen', async ({ browser, baseURL }) => {
  const page = await open(browser, baseURL!, DESK);
  await page.goto(`/dashboard/inventory/${ids.count}`);
  const box = page.locator('[data-table-scroll]');
  await expect(box).toBeVisible();
  const outOfSight = () => box.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(await outOfSight(), 'on the screen the table scrolls in its box').toBeGreaterThan(0);
  await page.emulateMedia({ media: 'print' });
  expect(await outOfSight(), 'rows that a sheet of paper leaves out').toBeLessThanOrEqual(1);
  await page.context().close();

  // From a phone too it is the table, and it stands before the browser counts the sheets.
  const phone = await open(browser, baseURL!, PHONE);
  await phone.goto(`/dashboard/inventory/${ids.count}`);
  await expect(phone.locator('[data-table-scroll]')).toHaveCount(0);
  const cards = await phone.locator('[data-mobile-cards] [data-row-id]').count();
  expect(cards, 'the cards of a phone').toBeGreaterThan(0);
  const after = (moment: 'beforeprint' | 'afterprint') =>
    phone.evaluate((name) => {
      window.dispatchEvent(new Event(name));
      const count = (list: string) => document.querySelectorAll(`${list} [data-row-id]`).length;
      return { inTheTable: count('[data-table-scroll]'), onCards: count('[data-mobile-cards]') };
    }, moment);
  expect(await after('beforeprint')).toEqual({ inTheTable: cards, onCards: 0 });
  expect(await after('afterprint')).toEqual({ inTheTable: 0, onCards: cards });
  await phone.context().close();
});

test('a phone has the rows of the desk: the same ones, in the same order, with every figure', async ({ browser, baseURL }) => {
  test.setTimeout(420_000);
  const desk = await open(browser, baseURL!, DESK);
  const phone = await open(browser, baseURL!, PHONE);
  const wrong: string[] = [];
  for (const s of SCREENS.filter((x) => x.rows)) {
    await test.step(s.name, async () => {
      const [table, cards] = [await visit(desk, s), await visit(phone, s, true)];
      if (!KNOWN_BOLD.includes(s.name)) wrong.push(...tooBold(s, table));
      const order = (read: typeof table) => read.rows.map((r) => r.id).join(', ');
      if (table.rows.length === 0) wrong.push(`${s.name} · no rows at a desk`);
      if (order(cards) !== order(table)) {
        wrong.push(`${s.name} · not the same rows in the same order · at a desk ${order(table)} · on a phone ${order(cards)}`);
        return;
      }
      for (const [i, row] of table.rows.entries()) {
        const left = figures(cards.rows[i]!.text);
        for (const n of figures(row.text)) {
          const at = left.indexOf(n);
          if (at >= 0) left.splice(at, 1);
          else wrong.push(`${s.name} · ${n} of "${row.text}" is not on the card "${cards.rows[i]!.text}"`);
        }
      }
    });
  }
  expect(wrong).toEqual([]);
  await desk.context().close();
  await phone.context().close();
});

test('a long list of names starts with ten rows on a phone, and nothing in it is out of reach', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const phone = await open(browser, baseURL!, PHONE);
  const desk = await open(browser, baseURL!, DESK);
  for (const list of [
    { path: '/dashboard/catalog', rows: '[data-mobile-cards] > li', atADesk: 'tbody tr[data-row-id]', says: /\d\+? פריטים, לפי א״ב/ },
    { path: '/dashboard/products', rows: 'main li:has(input)', atADesk: 'main li:has(input)', says: /\d מוצרים, לפי א״ב/ },
  ])
    await test.step(list.path, async () => {
      const rows = phone.locator(list.rows);
      const shown = rows.filter({ visible: true });
      const more = phone.getByRole('button', { name: 'טעינת עוד' });
      await phone.goto(list.path);
      await expect(shown).toHaveCount(10);
      await expect(more).toHaveCount(1);
      await expect(phone.getByText(list.says)).toBeVisible();
      const all = await rows.count();
      expect(all, 'the rows that wait').toBeGreaterThan(15);

      // A desk has them all, and so has a sheet of paper, also from a phone.
      await desk.goto(list.path);
      await expect(desk.locator(list.atADesk).filter({ visible: true })).toHaveCount(all);
      await expect(desk.getByText(list.says)).toBeHidden();
      await phone.emulateMedia({ media: 'print' });
      await expect(shown).toHaveCount(all);
      await phone.emulateMedia({ media: 'screen' });
      await expect(shown).toHaveCount(10);

      // A search looks at the whole list, not at what is shown of it.
      const name = (await rows.last().locator('[lang=he]').first().textContent())!.trim();
      const search = phone.locator('main').getByLabel('חיפוש', { exact: true });
      await expect(async () => {
        await search.fill(name);
        await expect(shown.filter({ hasText: name }).first()).toBeVisible({ timeout: 5_000 });
        await expect(shown).not.toHaveCount(10, { timeout: 5_000 });
      }).toPass();
      await search.fill('');
      await expect(shown).toHaveCount(10);

      // One press opens the rest where the button stood, and whoever works with keys goes on from there.
      const before = await phone.evaluate(() => window.scrollY);
      await more.click();
      await expect(shown).toHaveCount(all);
      await expect(rows.nth(10).locator(':focus')).toHaveCount(1);
      expect(await phone.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(before);

      // Back from a row finds the list open, at that row.
      const row = rows.nth(all - 6);
      await row.scrollIntoViewIfNeeded();
      await row.getByRole('link').first().click();
      await expect(phone).toHaveURL(/\/dashboard\/products\/[0-9a-f-]{36}/);
      await phone.goBack();
      await expect(shown).toHaveCount(all);
      await expect(row).toBeInViewport();
    });
  await phone.context().close();
  await desk.context().close();
});
