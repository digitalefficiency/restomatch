import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { FEATURE_KEYS } from '@restomatch/api';
import { REGISTRY } from '../lib/nav/registry';
import { isNavVisible, canOpen } from '../lib/nav/visibility';
import type { NavViewer } from '../lib/nav/types';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql } from './helpers';

/**
 * Tabs and the head of a page (docs/ux/polish/4). On every screen with tabs the current one is seen whole as the
 * screen opens, on a phone and on a tablet, without moving the page and without pulling the row back from a person who
 * scrolled it. At a desk the top bar holds the only trail and the title stands where it stands on every other screen;
 * on a phone there is one link back. The seeded demo restaurant, every flag on.
 */

type Role = 'owner' | 'manager' | 'bookkeeper' | 'chef' | 'receiver';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
const states = new Map<Role, StorageState>();

async function stateFor(browser: Browser, baseURL: string, role: Role): Promise<StorageState> {
  if (!states.has(role)) {
    const ctx = await browser.newContext({ baseURL });
    await ctx.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: baseURL }]);
    const page = await ctx.newPage();
    await page.goto('/login');
    await page.locator('form:has(#password) [name=email]').fill(`${role}@kfar-hazeitim.test`);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form:has(#password) button[type=submit]').click();
    await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
    states.set(role, await ctx.storageState());
    await ctx.close();
  }
  return states.get(role)!;
}

const WIDTHS = { desk: [1440, 900], tablet: [820, 1180], phone: [390, 844] } as const;
type Width = keyof typeof WIDTHS;

async function pageFor(
  browser: Browser,
  baseURL: string,
  o: { role?: Role; on: Width; locale?: 'he' | 'en'; motion?: 'reduce' | 'no-preference' },
): Promise<Page> {
  const [width, height] = WIDTHS[o.on];
  const ctx = await browser.newContext({
    baseURL,
    viewport: { width, height },
    isMobile: o.on !== 'desk',
    hasTouch: o.on !== 'desk',
    reducedMotion: o.motion ?? 'reduce',
    storageState: await stateFor(browser, baseURL, o.role ?? 'owner'),
  });
  await ctx.addCookies([
    { name: 'rm_locale', value: o.locale ?? 'he', url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
    { name: 'rm_nav_rail', value: '0', url: baseURL },
  ]);
  return ctx.newPage();
}

async function go(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  // Hydrated: the frame publishes its mode once it knows the viewport.
  await expect(page.locator('#rm-app[data-nav-mode]')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
}

const clean = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();

/* ───────────── tabs ───────────── */

interface Row {
  current: string;
  /** How much of the current tab is outside the row, in px. */
  cut: number;
  /** How far the row can scroll, and how far it is scrolled, in px. */
  scrolls: number;
  at: number;
  /** The looks of the current tab: text and the line under it. */
  ink: string;
  height: number;
  pageY: number;
}

/** Every row of tabs on the page: links that mark the current one, a tablist, or the views over a table. */
const rowsOf = (page: Page): Promise<Row[]> =>
  page.evaluate(() => {
    const out: Row[] = [];
    interface Row { current: string; cut: number; scrolls: number; at: number; ink: string; height: number; pageY: number }
    const probe = document.createElement('i');
    probe.style.color = 'rgb(var(--c-ink))';
    document.body.append(probe);
    const ink = getComputedStyle(probe).color;
    probe.remove();
    for (const cur of document.querySelectorAll<HTMLElement>(
      '#main-content nav ul [aria-current="page"], #main-content [role="tablist"] [aria-selected="true"], #main-content [data-view][aria-pressed="true"]',
    )) {
      if (!cur.checkVisibility()) continue;
      const style = getComputedStyle(cur);
      if (style.borderBottomWidth !== '2px') continue;
      let row: HTMLElement = cur.parentElement!;
      while (row.parentElement && row.id !== 'main-content' && getComputedStyle(row).overflowX === 'visible') row = row.parentElement;
      const c = cur.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      const left = Math.max(0, r.left);
      const right = Math.min(document.documentElement.clientWidth, r.right);
      out.push({
        current: (cur.textContent ?? '').trim(),
        // Whole pixels: Chromium keeps the last part of one out of reach in a Hebrew row of an uneven width.
        cut: Math.max(0, Math.floor(left - c.left)) + Math.max(0, Math.floor(c.right - right)),
        scrolls: row.scrollWidth - row.clientWidth,
        at: Math.round(Math.abs(row.scrollLeft)),
        ink: `${style.color === ink ? 'ink' : style.color} on ${style.borderBottomColor === ink ? 'ink' : style.borderBottomColor}`,
        height: Math.round(c.height),
        pageY: Math.round(window.scrollY),
      });
    }
    return out;
  });

const id: { supplier: string; supplierName: string; product: string; productName: string; order: string; recipe: string; count: string } = {
  supplier: '', supplierName: '', product: '', productName: '', order: '', recipe: '', count: '',
};
const DISH = 'המבורגר הבית עם צ׳יפס';
const HEARTBEAT = 'e2e-tabs-and-trail';

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    // A healthy worker: its note above the page would move every title.
    await sql`insert into worker_heartbeats (worker_id, host, pid, workers, started_at, beat_at)
              values (${HEARTBEAT}, 'e2e', 1, 1, now(), now() + interval '1 day')
              on conflict (worker_id) do update set beat_at = now() + interval '1 day'`;
    const [s] = await sql<{ id: string; name: string }[]>`
      select s.id, s.name from suppliers s where s.restaurant_id = ${r!.id}
      order by (select count(*) from invoices i where i.supplier_id = s.id) desc, s.name limit 1`;
    const [p] = await sql<{ id: string; name: string }[]>`
      select id, canonical_name as name from products where restaurant_id = ${r!.id} order by canonical_name limit 1`;
    const [o] = await sql<{ id: string }[]>`select id from purchase_orders where restaurant_id = ${r!.id} order by created_at, id limit 1`;
    const [d] = await sql<{ id: string }[]>`
      insert into recipes (restaurant_id, name) values (${r!.id}, ${DISH}) returning id`;
    const [c] = await sql<{ id: string }[]>`
      insert into inventory_counts (restaurant_id, count_date, status, completed_at, total_value_agorot)
      values (${r!.id}, (now() at time zone 'Asia/Jerusalem')::date - 41, 'completed', now(), 0) returning id`;
    Object.assign(id, { supplier: s!.id, supplierName: s!.name, product: p!.id, productName: p!.name, order: o!.id, recipe: d!.id, count: c!.id });
  } finally {
    await sql.end();
  }
});
test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await sql`delete from worker_heartbeats where worker_id = ${HEARTBEAT}`;
    if (id.recipe) await sql`delete from recipes where id = ${id.recipe}`;
    if (id.count) await sql`delete from inventory_counts where id = ${id.count}`;
  } finally {
    await sql.end();
  }
});

/**
 * The areas with tabs; each row is then read for the addresses of the others. The monthly report still draws its own
 * row (BY_HAND in lib/components/__tests__/one-tab-row.test.ts) and joins this list when that line goes.
 */
const areas = () => [
  '/dashboard/leaks',
  '/dashboard/suppliers?view=table',
  `/dashboard/suppliers/${id.supplier}`,
  '/dashboard/contracts',
  '/dashboard/orders',
  '/dashboard/inbox',
  '/dashboard/recipes',
  '/dashboard/settings',
];

for (const on of ['phone', 'tablet'] as const) {
  test(`${on}: the current tab is seen whole on every screen with tabs, in one look, and the page stays put`, async ({ browser, baseURL }) => {
    test.setTimeout(420_000);
    const page = await pageFor(browser, baseURL!, { on });
    const wrong: string[] = [];
    let seen = 0;
    const check = async (where: string, pageWas = 0) => {
      const rows = await rowsOf(page);
      if (rows.length !== 1) wrong.push(`${where}: ${rows.length} rows of tabs`);
      for (const r of rows) {
        seen += 1;
        if (r.cut > 0) wrong.push(`${where}: ${r.cut} px of "${r.current}" are outside the row`);
        if (r.ink !== 'ink on ink') wrong.push(`${where}: "${r.current}" is ${r.ink}`);
        if (r.height !== 44) wrong.push(`${where}: "${r.current}" is ${r.height} px tall`);
        if (r.pageY !== pageWas) wrong.push(`${where}: the page moved ${r.pageY - pageWas} px`);
      }
    };
    for (const area of areas()) {
      await go(page, area);
      const links = await page
        .locator('#main-content nav ul:has([aria-current="page"]) a[href]')
        .evaluateAll((as) => as.filter((a) => a.checkVisibility()).map((a) => a.getAttribute('href')!));
      if (links.length > 0) {
        // `/dashboard/leaks#prices` is a place on the first screen, not a screen of its own.
        for (const href of links.filter((l) => !l.includes('#'))) {
          await go(page, href);
          await check(href);
        }
        continue;
      }
      // Tabs without an address: as the screen opens, then press each. With room below the page: a panel shorter than
      // the one before it ends the page sooner, and that is not the row's doing.
      await check(area);
      await page.evaluate(() => void (document.body.style.paddingBottom = '2000px'));
      const tabs = page.locator('#main-content [role="tablist"] [role="tab"], #main-content [data-view]');
      for (let i = 0; i < (await tabs.count()); i += 1) {
        const tab = tabs.nth(i);
        const name = clean(await tab.textContent());
        // Playwright brings the tab into the window by itself before it presses: that move is not the page's.
        await tab.scrollIntoViewIfNeeded();
        const pageWas = await page.evaluate(() => Math.round(window.scrollY));
        await tab.click();
        await expect.poll(async () => (await rowsOf(page)).map((r) => `${clean(r.current)} ${r.ink}`), { message: `${area} · ${name}` }).toEqual([`${name} ink on ink`]);
        await check(`${area} · ${name}`, pageWas);
      }
    }
    expect(wrong).toEqual([]);
    expect(seen).toBeGreaterThan(30);
    await page.context().close();
  });
}

for (const locale of ['he', 'en'] as const) {
  test(`the last section of the settings opens in sight and the row then stays where a person puts it (${locale})`, async ({ browser, baseURL }) => {
    const page = await pageFor(browser, baseURL!, { on: 'phone', locale, motion: 'no-preference' });
    await go(page, '/dashboard/settings/automations');
    const [row] = await rowsOf(page);
    expect(row).toMatchObject({ cut: 0, pageY: 0 });
    expect(row!.scrolls).toBeGreaterThan(50);
    expect(row!.at).toBeGreaterThan(0);

    // A finger takes the row back to its start: nothing pulls it away again, also when the page grows or is touched.
    const scroller = page.locator('#main-content nav ul:has([aria-current="page"])').filter({ visible: true });
    await scroller.evaluate((el) => {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      el.scrollLeft = 0;
    });
    await page.evaluate(() => window.scrollTo(0, 200));
    await page.waitForTimeout(400);
    expect(await scroller.evaluate((el) => Math.round(Math.abs(el.scrollLeft)))).toBe(0);

    // With the keyboard every tab is whole as it is reached.
    await page.evaluate(() => window.scrollTo(0, 0));
    const links = scroller.getByRole('link');
    await links.first().focus();
    for (let i = 0, n = await links.count(); i < n; i += 1) {
      const reached = await page.evaluate(() => {
        const [t, r] = [document.activeElement!, document.activeElement!.closest('ul')!].map((el) => el.getBoundingClientRect());
        return { text: document.activeElement!.textContent, cut: Math.round(Math.max(0, r!.left - t!.left, t!.right - r!.right)), pageY: window.scrollY };
      });
      expect(reached).toEqual({ text: await links.nth(i).textContent(), cut: 0, pageY: 0 });
      await page.keyboard.press('Tab');
    }

    // A press on a tab that is cut in half opens it: the row waits for the click.
    const press = await scroller.evaluate((el) => {
      el.scrollLeft = 0;
      const rtl = getComputedStyle(el).direction === 'rtl';
      const edge = el.getBoundingClientRect()[rtl ? 'left' : 'right'];
      const middles = [...el.querySelectorAll('a')].map((a) => a.getBoundingClientRect()).map((t) => ({ x: t.left + t.width / 2, y: t.top + t.height / 2, w: t.width }));
      const nth = middles.findIndex((t) => (rtl ? t.x < edge : t.x > edge));
      const t = middles[nth]!;
      el.scrollLeft += t.x - edge;
      return { nth, x: edge + (rtl ? t.w : -t.w) / 4, y: t.y, at: el.scrollLeft };
    });
    await page.mouse.move(press.x, press.y);
    await page.mouse.down();
    expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(press.at);
    await page.mouse.up();
    await expect(links.nth(press.nth)).toHaveAttribute('aria-current', 'page');
    await expect.poll(async () => (await rowsOf(page))[0]).toMatchObject({ cut: 0, pageY: 0 });

    // Another section, opened from the row itself: it is whole again and the page did not move.
    const last = scroller.getByRole('link').last();
    const before = await last.evaluate((el) => el.getAttribute('href'));
    await scroller.getByRole('link').first().click();
    await expect(scroller.getByRole('link').first()).toHaveAttribute('aria-current', 'page');
    await page.locator(`#main-content nav ul a[href="${before}"]`).filter({ visible: true }).evaluate((a) => (a as HTMLElement).click());
    await expect(scroller.getByRole('link').last()).toHaveAttribute('aria-current', 'page');
    await expect.poll(async () => (await rowsOf(page))[0]).toMatchObject({ cut: 0, pageY: 0 });
    await page.context().close();
  });
}

/* ───────────── one trail, one place for the title ───────────── */

/** Where the title starts below the top bar at a desk, on most screens. */
const TITLE_Y = 88;

/**
 * Screens whose title stands elsewhere, and why. This list may only get shorter: a screen that moved to the common
 * place fails here until its line goes.
 */
const TITLE_ELSEWHERE: Record<string, string> = {
  invoiceDetail: 'its own head with the document and the way back (docs/ux/inv/SPEC.md §4.3)',
  close: 'the month arrows beside the title are 36 px tall; waits for the change to a closed month',
  leaksProof: 'waits for the change to a closed month',
  monthlyReport: 'waits for the change to a closed month',
  digest: 'waits for the change to a closed month',
};
/** Screens of one task, with a head of their own: the way out and the step, or the delivery as a card. */
const ONE_TASK = new Set(['ordersNew', 'ordersCapture', 'receivingPo', 'inventoryCount', 'leaksReport', 'forbidden', 'share']);
/** Opens on two documents by their ids; without them it says that there is no such page. */
const NEEDS_MORE = new Set(['inboxCompare']);

interface Head {
  title: string;
  y: number;
  /** Everything seen in the page above its title. */
  above: string[];
  trail: string[];
}
const headOf = (page: Page): Promise<Head> =>
  page.evaluate(() => {
    const clean = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();
    const h1 = [...document.querySelectorAll<HTMLElement>('#main-content h1')].find((h) => h.checkVisibility())!;
    const top = h1.getBoundingClientRect().top;
    const above = [...document.querySelectorAll<HTMLElement>('#main-content a[href], #main-content nav, #main-content button')]
      .filter((el) => el.checkVisibility() && !el.closest('.sr-only') && el.getBoundingClientRect().height > 1)
      .filter((el) => el.getBoundingClientRect().bottom <= top + 1)
      .map((el) => `${el.tagName.toLowerCase()} ${clean(el.textContent)}`);
    return {
      title: clean(h1.textContent),
      y: Math.round(top + window.scrollY),
      above,
      trail: [...document.querySelectorAll('[data-testid="top-crumbs"] li')].map((li) => clean(li.textContent)),
    };
  });

test('desk: the top bar holds the only trail, and every title stands in the same place', async ({ browser, baseURL }) => {
  test.setTimeout(600_000);
  const viewer: NavViewer = { role: 'owner', features: [...FEATURE_KEYS], showChain: true };
  const one: Record<string, string> = {
    '/dashboard/suppliers/[id]': id.supplier,
    '/dashboard/suppliers/[id]/pack': id.supplier,
    '/dashboard/products/[productId]': id.product,
    '/dashboard/recipes/[recipeId]': id.recipe,
    '/dashboard/orders/[poId]': id.order,
    '/dashboard/inventory/[countId]': id.count,
  };
  const screens = REGISTRY.filter((d) => !d.gateOnly && !d.path.startsWith('/dashboard/lab') && !ONE_TASK.has(d.key) && !NEEDS_MORE.has(d.key))
    .filter((d) => (d.nav === 'item' ? isNavVisible(viewer, d) : canOpen('owner', d)))
    .filter((d) => !d.path.includes('[') || one[d.path])
    .map((d) => ({ key: d.key, path: d.path.replace(/\[[^\]]+\]/, one[d.path] ?? '') }));
  expect(screens.length).toBeGreaterThan(30);

  const page = await pageFor(browser, baseURL!, { on: 'desk' });
  const wrong: string[] = [];
  const elsewhere: string[] = [];
  for (const s of screens) {
    await go(page, s.path);
    const h = await headOf(page);
    if (h.above.length > 0) wrong.push(`${s.key}: above the title: ${h.above.join(' | ')}`);
    if (h.y !== TITLE_Y) {
      if (s.key in TITLE_ELSEWHERE) elsewhere.push(s.key);
      else wrong.push(`${s.key}: the title "${h.title}" is at ${h.y}`);
    }
  }
  expect(wrong).toEqual([]);
  expect(elsewhere.sort(), 'the list of screens that wait only gets shorter').toEqual(
    Object.keys(TITLE_ELSEWHERE).filter((k) => screens.some((s) => s.key === k)).sort(),
  );
  await page.context().close();
});

test('desk: the trail carries the name of the supplier, the product and the dish, and leads to the parent', async ({ browser, baseURL }) => {
  const page = await pageFor(browser, baseURL!, { on: 'desk' });
  const trail = page.getByTestId('top-crumbs');
  for (const [path, steps, up] of [
    [`/dashboard/suppliers/${id.supplier}`, ['ספקים', id.supplierName], '/dashboard/suppliers'],
    [`/dashboard/suppliers/${id.supplier}/pack`, ['ספקים', id.supplierName, 'הכנה לפגישה עם הספק'], `/dashboard/suppliers/${id.supplier}`],
    [`/dashboard/products/${id.product}`, ['קטלוג', id.productName], '/dashboard/catalog'],
    [`/dashboard/recipes/${id.recipe}`, ['עלות מנה', DISH], '/dashboard/recipes'],
    ['/dashboard/suppliers/ledger', ['ספקים', 'כרטסת ספקים'], '/dashboard/suppliers'],
  ] as const) {
    await go(page, path);
    await expect(trail.getByRole('listitem')).toHaveText([...steps]);
    await expect(trail.getByRole('link').last()).toHaveAttribute('href', up);
    await expect(trail.locator('[aria-current="page"]')).toHaveText(steps.at(-1)!);
  }
  await page.context().close();
});

test('desk: the title and the tabs of the leak area stay in place from tab to tab', async ({ browser, baseURL }) => {
  const page = await pageFor(browser, baseURL!, { on: 'desk' });
  const places: string[] = [];
  // The proof page joins them when its frame does.
  for (const path of ['/dashboard/leaks', '/dashboard/leaks/breakdown', '/dashboard/leaks/report']) {
    await go(page, path);
    const row = (await page.getByTestId('leak-hub-tabs').boundingBox())!;
    const first = (await page.getByTestId('leak-hub-tabs').getByRole('link').first().boundingBox())!;
    places.push(`row at ${Math.round(row.y)}, first tab ends at ${Math.round(first.x + first.width)}`);
  }
  expect(new Set(places).size, places.join('\n')).toBe(1);
  await page.context().close();
});

test('phone: one link back, to the parent; its name alone for a role that may not open it', async ({ browser, baseURL }) => {
  const page = await pageFor(browser, baseURL!, { on: 'phone' });
  const up = page.getByTestId('page-up-link');
  for (const [path, name, href] of [
    [`/dashboard/suppliers/${id.supplier}`, 'ספקים', '/dashboard/suppliers'],
    [`/dashboard/products/${id.product}`, 'קטלוג', '/dashboard/catalog'],
    [`/dashboard/recipes/${id.recipe}`, 'עלות מנה', '/dashboard/recipes'],
    [`/dashboard/inventory/${id.count}`, 'ספירת מלאי', '/dashboard/inventory'],
    ['/dashboard/suppliers/ledger', 'ספקים', '/dashboard/suppliers'],
    ['/dashboard/close/missing-docs?month=2026-10', 'סגירת חודש', '/dashboard/close?month=2026-10'],
    ['/dashboard/inbox?view=settings', 'חשבוניות נכנסות', '/dashboard/inbox'],
    ['/dashboard/leaks/claims?m=-1', 'פירוק הדליפה', '/dashboard/leaks/breakdown?m=-1'],
  ] as const) {
    await go(page, path);
    await expect(up, path).toHaveCount(1);
    await expect(up, path).toHaveText(name);
    await expect(up, path).toHaveAttribute('href', href);
    const h = await headOf(page);
    expect(h.above, path).toEqual([`nav ${name}`, `a ${name}`]);
    expect((await up.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.context().close();

  const chef = await pageFor(browser, baseURL!, { role: 'chef', on: 'phone' });
  await go(chef, '/dashboard/catalog/mapping');
  await expect(chef.getByTestId('page-up-link')).toHaveText('קטלוג');
  await expect(chef.getByTestId('page-up-link')).not.toHaveAttribute('href');
  await expect(chef.locator('#main-content a[href="/dashboard/catalog"]')).toHaveCount(0);
  await chef.context().close();
});
