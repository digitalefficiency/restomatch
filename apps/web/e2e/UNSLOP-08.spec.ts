import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';
import { he as askHe } from '../lib/i18n/messages/ask/he';
import { en as askEn } from '../lib/i18n/messages/ask/en';
import { he as commonHe } from '../lib/i18n/messages/common/he';
import { he as navHe } from '../lib/i18n/messages/nav/he';
import { he as ovHe } from '../lib/i18n/messages/overview/he';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql, ensurePasswordUser } from './helpers';

/**
 * UNSLOP-08 · the receiver's phone and "שאלו את RestoMatch" (docs/ux/unslop/AUDIT.he.md, items 20 and 23).
 *
 *  - "היום" lists only what still has to be received, in the approved order; "קבלות" only what was
 *    received, and every row opens its closed receipt. The waiting dot hangs on "היום".
 *  - The owner's and the manager's one receiving board is untouched.
 *  - "היום" opens without a connection. It is kept for a receiver only: the owner's home, with its
 *    amounts, never is, and changing branch takes the first branch's copy off the phone, also when the
 *    same person is the manager there. A list from an earlier day says so, and is drawn again once the
 *    connection is back. (Sign-out and another person signing in: W2-05. A cold start: W3-03.)
 *  - Ask on a phone: three questions, the rest behind "עוד שאלות", the field fixed above the bar.
 */
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const EMAIL = 'receiver-two-branches@e2e-unslop-08.test';
const PASSWORD = 'Unslop-08-Receiver-2026!';
const SECOND_BRANCH = 'הסניף השני של UNSLOP-08';
/** Here the same person is the manager. */
const MANAGED_BRANCH = 'הסניף השלישי של UNSLOP-08';
const MANAGER = 'manager@kfar-hazeitim.test';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
const OFFLINE_PAGE = { name: 'אין חיבור לאינטרנט' };
const SNAPSHOT = 'rm-receiver-snapshot-v1';

let userId = '';
let mainId = '';
let secondId = '';
let managedId = '';
/** Today's four deliveries of the main branch: three open, one received. */
const po = { late: '', today: '', undated: '', received: '' };
let cookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];

async function axeSerious(page: Page) {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: unknown, o: object) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['nextjs-portal']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

test.beforeAll(async ({ browser, baseURL }) => {
  await ensurePasswordUser({ email: EMAIL, password: PASSWORD });
  const sql = e2eSql();
  try {
    const [main] = await sql<{ id: string; billing: string | null }[]>`
      select id, billing_account_id as billing from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    mainId = main!.id;
    const branch = async (name: string) => {
      const [row] = await sql<{ id: string }[]>`
        insert into restaurants (name, billing_account_id, settings)
        values (${name}, ${main!.billing}, ${sql.json({ features: { all: true } })}) returning id`;
      return row!.id;
    };
    secondId = await branch(SECOND_BRANCH);
    managedId = await branch(MANAGED_BRANCH);
    const [user] = await sql<{ id: string }[]>`select id from users where email = ${EMAIL}`;
    userId = user!.id;
    await sql`update memberships set role = 'receiver' where user_id = ${userId} and restaurant_id = ${mainId}`;
    await sql`insert into memberships (user_id, restaurant_id, role)
      values (${userId}, ${secondId}, 'receiver'), (${userId}, ${managedId}, 'manager')`;

    const [supplier] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${mainId} order by name limit 1`;
    const midnight = sql`((now() at time zone 'Asia/Jerusalem')::date)::timestamp at time zone 'Asia/Jerusalem'`;
    const due = {
      late: sql`${midnight} - interval '15 hours'`,
      // Within the hour, but never past today's midnight in Israel (the board lists TODAY).
      today: sql`least(now() + interval '1 hour', ${midnight} + interval '1 day' - interval '5 minutes')`,
      undated: sql`null`,
      received: sql`${midnight} + interval '1 minute'`,
    };
    for (const key of Object.keys(po) as Array<keyof typeof po>) {
      const [row] = await sql<{ id: string }[]>`
        insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source, notes)
        values (${mainId}, ${supplier!.id}, ${due[key]}, 'sent', 'manual', ${`e2e-unslop-08-${key}`}) returning id`;
      po[key] = row!.id;
      await sql`insert into po_lines (po_id, raw_description, qty_ordered, unit, unit_price_expected) values (${row!.id}, 'e2e UNSLOP-08', '1', 'יח׳', '10')`;
    }
    await sql`insert into goods_receipts (restaurant_id, po_id, status) values (${mainId}, ${po.received}, 'completed')`;
  } finally {
    await sql.end();
  }

  const context = await browser.newContext({ baseURL });
  await signIn(await context.newPage(), EMAIL, PASSWORD);
  cookies = await context.cookies();
  await context.close();
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    const ids = Object.values(po).filter(Boolean);
    if (ids.length) {
      await sql`delete from goods_receipts where po_id in ${sql(ids)}`;
      await sql`delete from po_lines where po_id in ${sql(ids)}`;
      await sql`delete from purchase_orders where id in ${sql(ids)}`;
    }
    for (const id of [secondId, managedId].filter(Boolean)) await sql`delete from restaurants where id = ${id}`;
    if (userId) await sql`delete from memberships where user_id = ${userId}`;
  } finally {
    await sql.end();
  }
});

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.locator('form:has(#password) [name=email]').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('form:has(#password) button[type=submit]').click();
  await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
}

const inHebrew = (baseURL: string) => [
  { name: 'rm_locale', value: 'he', url: baseURL },
  { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
];

/** The receiver of both branches, on a phone, in Hebrew, with `branch` active. */
async function receiverPhone(browser: Browser, baseURL: string, branch = DEMO_RESTAURANT_NAME) {
  const context = await browser.newContext({ ...PHONE, baseURL });
  await context.addCookies([...inHebrew(baseURL), ...cookies.filter((c) => c.name !== 'rm_locale')]);
  const page = await context.newPage();
  await page.goto('/dashboard');
  await toBranch(page, branch);
  return { context, page };
}

const branchChip = (page: Page) => page.getByTestId('branch-switcher-phone');

async function pickBranch(page: Page, name: string) {
  const chip = branchChip(page);
  await expect(async () => {
    if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.tap();
    await page.getByTestId('branch-option').filter({ hasText: name }).tap({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
}

async function toBranch(page: Page, name: string) {
  const chip = branchChip(page);
  await expect(chip).toBeVisible();
  if ((await chip.innerText()).includes(name)) return;
  // The menu's counters are asked for once the page is up. Every answer renews the login cookie as it was
  // asked, so on a slow test server one that lands after the switch undoes it (as on main): let them land.
  await page.waitForLoadState('networkidle');
  await pickBranch(page, name);
  await expect(chip).toContainText(name, { timeout: 60_000 });
}

/** Inside the page itself: while a production page streams in, React holds the same element a second time, hidden, at the end of the body. */
const inMain = (page: Page, id: string) => page.locator('#main-content').getByTestId(id);
const card = (page: Page, id: string) => page.locator(`[data-po="${id}"]`).first();
const barDot = (page: Page, href: string) => page.getByTestId('bottom-bar').locator(`a[href="${href}"] [data-badge-dot]`);

/** What the phone keeps: every stored page with its text, and whose it is. */
async function kept(page: Page): Promise<{ stamp: string; pages: Record<string, string> }> {
  return page.evaluate(async (name) => {
    const out = { stamp: '', pages: {} as Record<string, string> };
    if (!(await caches.keys()).includes(name)) return out;
    const cache = await caches.open(name);
    for (const req of await cache.keys()) {
      const path = new URL(req.url).pathname;
      const text = await (await cache.match(req))!.text();
      if (path.endsWith('/__snapshot-owner')) out.stamp = text;
      else out.pages[path] = text;
    }
    return out;
  }, SNAPSHOT);
}
const keptPaths = async (page: Page) => Object.keys((await kept(page)).pages);
/** The worker that opens the kept deliveries offline. A first visit to "היום" installs it once the copy is complete. */
const receivingWorker = (page: Page) =>
  page.evaluate(async () => {
    const own = (await navigator.serviceWorker.getRegistrations()).find((r) => r.scope.endsWith('/dashboard/receiving'));
    return own ? (own.active?.state ?? 'installing') : 'none';
  });
/**
 * No connection, also for the service workers. In the browser build that Playwright installs on GitHub (Chromium 148)
 * `setOffline` holds for them only until the first page change: after it, a "kept" page would come from the server.
 */
async function goOffline(context: BrowserContext) {
  await context.route('**/*', (route) => (route.request().serviceWorker() ? route.abort('internetdisconnected') : route.fallback()));
  await context.setOffline(true);
}
/** The late delivery heads the list, so it is kept however many the full suite left open (30 pages at most). */
const keptDelivery = () => `/dashboard/receiving/${po.late}`;

test.describe('the receiver’s two tabs (item 20)', () => {
  test('"היום" lists only what still has to be received, in order, and carries the waiting dot', async ({ browser, baseURL }) => {
    test.setTimeout(150_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    await expect(page.locator('main h1')).toHaveText(ovHe.homeTitle.receiver);
    for (const id of [po.late, po.today, po.undated]) await expect(card(page, id)).toBeVisible();
    await expect(page.locator(`[data-po="${po.received}"]`)).toHaveCount(0);
    await expect(inMain(page, 'board-group-received')).toHaveCount(0);

    // The approved order: the summary, the next truck, late, now, later, without a date, an invoice without an order.
    const order = ['board-summary', 'board-next', 'board-group-late', 'board-group-now', 'board-group-later', 'board-group-undated', 'board-no-po'];
    const shown = await inMain(page, 'receiving-board').locator('[data-testid^="board-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
    const parts = shown.filter((id) => order.includes(id));
    expect(parts).toEqual(order.filter((id) => parts.includes(id)));
    expect(parts[0]).toBe('board-summary');
    expect(parts.at(-1)).toBe('board-no-po');

    // The dot moved from "קבלות" to "היום", and so did its words for a screen reader ("3 פריטים").
    const bar = page.getByTestId('bottom-bar');
    await expect(barDot(page, '/dashboard')).toHaveCount(1, { timeout: 30_000 });
    await expect(bar.locator('a[href="/dashboard"]')).toHaveText(new RegExp(`^${navHe.bar.today}, .*פריט`));
    await expect(barDot(page, '/dashboard/receiving')).toHaveCount(0);
    await expect(bar.locator('a[href="/dashboard/receiving"]')).toHaveText(navHe.bar.receipts);
    await expect(page.locator('main')).not.toContainText('₪');
    expect(await axeSerious(page)).toEqual([]);
    await context.close();
  });

  test('"קבלות" lists only what was received; a row opens its closed receipt and leads back', async ({ browser, baseURL }) => {
    test.setTimeout(150_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    await page.getByTestId('bottom-bar').getByRole('link', { name: navHe.bar.receipts }).tap();
    await page.waitForURL(/\/dashboard\/receiving$/);
    const h1 = page.locator('main h1');
    await expect(h1).toHaveText(navHe.bar.receipts);
    expect(await h1.evaluate((el) => getComputedStyle(el).fontSize)).toBe('24px');
    await expect(card(page, po.received)).toHaveAttribute('data-state', 'received');
    for (const id of [po.late, po.today, po.undated]) await expect(page.locator(`[data-po="${id}"]`)).toHaveCount(0);
    for (const state of await inMain(page, 'receiving-po-card').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))) {
      expect(['received', 'receivedPartial']).toContain(state);
    }
    await expect(page.locator('main')).not.toContainText('₪');
    expect(await axeSerious(page)).toEqual([]);

    await card(page, po.received).tap();
    await page.waitForURL(new RegExp(`receipt=${po.received}`));
    await expect(inMain(page, 'receipt-view')).toContainText(ovHe.board.receipt.readOnly);
    await page.getByRole('link', { name: ovHe.board.receipts.back }).tap();
    await page.waitForURL(/\/dashboard\/receiving$/);
    await expect(h1).toHaveText(navHe.bar.receipts);
    await context.close();
  });

  test('a branch with nothing today: both tabs say so, and "קבלות" leads to today’s deliveries', async ({ browser, baseURL }) => {
    test.setTimeout(150_000);
    const { context, page } = await receiverPhone(browser, baseURL!, SECOND_BRANCH);
    await expect(inMain(page, 'board-empty')).toBeVisible();
    await expect(inMain(page, 'board-no-po')).toBeVisible();
    await expect(barDot(page, '/dashboard')).toHaveCount(0);
    expect(await axeSerious(page)).toEqual([]);
    await page.goto('/dashboard/receiving');
    await expect(inMain(page, 'receipts-empty')).toContainText(ovHe.board.receipts.empty);
    expect(await axeSerious(page)).toEqual([]);
    await page.getByRole('link', { name: ovHe.board.receipts.toDeliveries }).tap();
    await page.waitForURL(/\/dashboard$/);
    await context.close();
  });

  test('every way to "the deliveries" leads a receiver to "היום"', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    // A link in a message (the morning's list, a late truck), opened while another branch is on the screen…
    const { context, page } = await receiverPhone(browser, baseURL!, SECOND_BRANCH);
    const link = (to: string) => `/dashboard/go?r=${mainId}&to=${encodeURIComponent(to)}`;
    await page.goto(link('/dashboard/receiving'));
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(card(page, po.late)).toBeVisible();
    // …and in the branch it is about; a link to one delivery still opens that delivery.
    await page.goto(link('/dashboard/receiving'));
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto(link(`/dashboard/receiving/${po.late}`));
    await expect(page).toHaveURL(new RegExp(`/dashboard/receiving/${po.late}$`));

    // An icon put on the home screen when the app still started on the receiving page.
    await page.goto('/dashboard/receiving?source=pwa');
    await page.waitForURL(/\/dashboard\?source=pwa$/);
    await expect(card(page, po.late)).toBeVisible();

    // A photo shared to the app: the button leads to the deliveries it may belong to.
    const id = 'a08a08a08a08a08a08a08a08';
    await page.evaluate(async ([share, owner]) => {
      const cache = await caches.open('rm-share-v1');
      const file = `/__share/${share}/file-0`;
      await cache.put(file, new Response(new Blob(['x'], { type: 'image/jpeg' })));
      const meta = { at: Date.now(), owner, title: '', text: '', url: '', skipped: 0, files: [{ key: file, name: 'invoice.jpg', type: 'image/jpeg', size: 1 }] };
      await cache.put(`/__share/${share}/meta`, new Response(JSON.stringify(meta), { headers: { 'content-type': 'application/json' } }));
    }, [id, userId] as const);
    await page.goto(`/dashboard/share?id=${id}`);
    await expect(page.getByRole('link', { name: commonHe.pwa.share.toReceiving })).toHaveAttribute('href', '/dashboard');
    await context.close();
  });

  test('the owner’s and the manager’s board is untouched: open and received deliveries on one page', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const desktop = { viewport: { width: 1440, height: 900 } };
    for (const [who, opts] of [['owner', PHONE], ['owner', desktop], ['manager', PHONE]] as const) {
      const context = await browser.newContext({ ...opts, baseURL, ...(who === 'owner' ? { storageState: OWNER_STATE } : {}) });
      const page = await context.newPage();
      if (who === 'manager') {
        await context.addCookies(inHebrew(baseURL!));
        await signIn(page, MANAGER, DEMO_PASSWORD);
      }
      await page.goto('/dashboard/receiving');
      await expect(page.locator('main h1')).toHaveText('קבלת סחורה');
      for (const id of Object.values(po)) await expect(card(page, id)).toBeVisible();
      await expect(inMain(page, 'board-group-received').locator(`[data-po="${po.received}"]`)).toHaveCount(1);
      await expect(inMain(page, 'receipts-list')).toHaveCount(0);
      await context.close();
    }
  });
});

test.describe('"היום" without a connection (item 20)', () => {
  test('a receiver’s "היום" and "קבלות" open from the phone’s own copy, which holds no amounts', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    for (const path of ['/dashboard', '/dashboard/receiving', keptDelivery()]) {
      await expect.poll(() => keptPaths(page), { timeout: 40_000, message: path }).toContain(path);
    }
    const copy = await kept(page);
    expect(copy.stamp).toBe(`${userId}:${mainId}:receiver`);
    for (const [path, html] of Object.entries(copy.pages)) {
      expect(html, `${path}: no ₪`).not.toContain('₪');
      expect(html, `${path}: no price`).not.toMatch(/(unitPriceExpected|totalEstimated)\\?"\s*:\s*\\?"?\d/);
    }
    await expect.poll(() => receivingWorker(page), { timeout: 40_000 }).toBe('activated');
    await goOffline(context);
    await page.goto('/dashboard');
    await expect(page.locator('main h1')).toHaveText(ovHe.homeTitle.receiver);
    await expect(card(page, po.today)).toBeVisible();
    await expect(page.getByRole('heading', OFFLINE_PAGE)).toHaveCount(0);
    // A tap on a delivery opens its own kept page.
    await page.locator(`main a[href="${keptDelivery()}"]`).first().tap();
    await page.waitForURL(new RegExp(`${keptDelivery()}$`));
    await expect(page.getByRole('heading', OFFLINE_PAGE)).toHaveCount(0);
    // Never opened on this phone before. A finished build runs its scripts from the phone too (the "no connection"
    // line is drawn by them), and the page stays; a dev server's scripts are never kept, so there it only shows.
    const scriptsKept = await page.evaluate(async () => (await (await caches.open('rm-receiver-static-v1')).keys()).length > 0);
    if (scriptsKept) await expect(page.getByTestId('pwa-offline-banner')).toBeVisible();
    await expect(page.locator('main h1')).toBeVisible();
    await page.goto('/dashboard/receiving');
    await expect(page.locator('main h1')).toHaveText(navHe.bar.receipts);
    await expect(card(page, po.received)).toBeVisible();
    await context.close();
  });

  test('a list from an earlier day says which day; back online it is drawn again by itself', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    const chip = page.getByTestId('pwa-offline-banner');
    const day = page.getByTestId('pwa-kept-day');
    await expect(card(page, po.undated)).toBeVisible();
    await page.waitForLoadState('networkidle');
    await context.setOffline(true);
    await expect(chip).toBeVisible();
    await expect(day).toHaveCount(0); // today's list needs no date
    // The line sits in the strip between the bar and the title, and covers neither.
    const [line, title] = [(await chip.boundingBox())!, (await page.locator('main h1').boundingBox())!];
    expect(line.y + line.height, 'the "no connection" line ends above the title').toBeLessThanOrEqual(title.y + 0.5);
    await context.setOffline(false);
    await expect(chip).toHaveCount(0, { timeout: 30_000 });

    // The same screen the next morning, still without reception: only this page's clock moves.
    const drawn = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
    await page.clock.setFixedTime(Date.now() + 24 * 60 * 60_000);
    await context.setOffline(true);
    await expect(day).toHaveText(drawn);

    // Meanwhile somebody received one of them on another phone: with the connection back it leaves the list, with no tap.
    const sql = e2eSql();
    try {
      await sql`insert into goods_receipts (restaurant_id, po_id, status) values (${mainId}, ${po.undated}, 'completed')`;
      await expect(card(page, po.undated)).toBeVisible();
      await context.setOffline(false);
      await expect(page.locator(`[data-po="${po.undated}"]`)).toHaveCount(0, { timeout: 30_000 });
      await expect(chip).toHaveCount(0);
    } finally {
      await sql`delete from goods_receipts where po_id = ${po.undated}`;
      await sql.end();
    }
    await context.close();
  });

  test('changing branch takes the first branch’s copy off the phone', async ({ browser, baseURL }) => {
    test.setTimeout(240_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    await expect.poll(() => keptPaths(page), { timeout: 40_000 }).toContain(keptDelivery());
    expect((await kept(page)).stamp).toBe(`${userId}:${mainId}:receiver`);

    await toBranch(page, SECOND_BRANCH);
    await expect(inMain(page, 'board-empty')).toBeVisible();
    await expect.poll(async () => (await kept(page)).stamp, { timeout: 40_000 }).toBe(`${userId}:${secondId}:receiver`);
    await expect.poll(() => keptPaths(page), { timeout: 40_000 }).toEqual(expect.arrayContaining(['/dashboard', '/dashboard/receiving']));
    for (const [path, html] of Object.entries((await kept(page)).pages)) {
      for (const id of Object.values(po)) expect(html, `${path} names nothing of the first branch`).not.toContain(id);
    }

    await expect.poll(() => receivingWorker(page), { timeout: 40_000 }).toBe('activated');
    await goOffline(context);
    await page.goto('/dashboard');
    await expect(inMain(page, 'board-empty')).toBeVisible();
    // A delivery of the first branch, kept a moment ago, is not there any more.
    await page.goto(keptDelivery());
    await expect(page.getByRole('heading', OFFLINE_PAGE)).toBeVisible();
    await context.close();
  });

  test('changing branch while the copy is still being made: the refresh stops first, and the change holds', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    await page.waitForLoadState('networkidle');

    // A slow storeroom: one delivery is on its way to the phone's copy when the finger comes down. An answer
    // renews the login cookie as it was when the page was asked for, so this one would bring the old branch
    // back. It has to be cancelled before the new branch's page is asked for.
    let onItsWay: Request | undefined;
    let atTheNextPage: 'cancelled' | 'still on its way' | undefined;
    let asked = () => {};
    const nextPage = new Promise<void>((resolve) => (asked = resolve));
    page.on('request', (r) => {
      if (!onItsWay || !r.isNavigationRequest()) return;
      atTheNextPage ??= onItsWay.failure() ? 'cancelled' : 'still on its way';
      asked();
    });
    await page.route(
      (url) => /^\/dashboard\/receiving\/[0-9a-f-]{36}$/.test(url.pathname) && !url.search,
      async (route) => {
        if (!onItsWay) {
          onItsWay = route.request();
          await nextPage;
        }
        await route.continue().catch(() => undefined); // it is gone once the page has cancelled it
      },
    );
    await page.evaluate(async () => {
      sessionStorage.removeItem('rm-rcv-snapshot-at'); // due again, and a phone without the receiving pages' worker
      for (const r of await navigator.serviceWorker.getRegistrations()) if (r.scope.endsWith('/dashboard/receiving')) await r.unregister();
    });
    await page.reload();
    await expect.poll(() => onItsWay?.resourceType(), { timeout: 40_000 }).toBe('fetch');
    // The worker's own files would bring the old branch back just the same, and no page can call them off.
    expect(await receivingWorker(page), 'the worker waits until the copy is complete').toBe('none');

    await pickBranch(page, SECOND_BRANCH);
    await expect(branchChip(page)).toContainText(SECOND_BRANCH, { timeout: 60_000 });
    expect(atTheNextPage).toBe('cancelled');
    await page.reload();
    await expect(branchChip(page)).toContainText(SECOND_BRANCH);
    await context.close();
  });

  test('changing to a branch where the same person is the manager: the copy goes, and that home is not kept', async ({ browser, baseURL }) => {
    test.setTimeout(240_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    await expect.poll(() => keptPaths(page), { timeout: 40_000 }).toContain('/dashboard');
    await toBranch(page, MANAGED_BRANCH);
    await expect(page.locator('[data-home="manager"]')).toBeVisible();
    // A manager's home keeps nothing itself, so only the signed-in shell can take the old copy away.
    await expect.poll(() => kept(page), { timeout: 20_000 }).toEqual({ stamp: '', pages: {} });
    await page.waitForTimeout(4_000); // past the 3 s after which a page keeps its copy
    expect(await kept(page)).toEqual({ stamp: '', pages: {} });
    await goOffline(context);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', OFFLINE_PAGE)).toBeVisible();
    await context.close();
  });

  test('the owner’s home is never kept: offline it is the offline page, with no amount on it', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ ...PHONE, baseURL, storageState: OWNER_STATE });
    const page = await context.newPage();
    // The owner's receiving list and open deliveries are kept, as before…
    await page.goto('/dashboard/receiving');
    await expect.poll(() => keptPaths(page), { timeout: 40_000 }).toContain('/dashboard/receiving');
    // …their home, on the same address as a receiver's "היום", is not: not then, and not after a visit.
    await page.goto('/dashboard');
    await expect(page.locator('main')).toContainText('₪');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(4_000); // past the 3 s after which a page keeps its copy
    const copy = await kept(page);
    expect(Object.keys(copy.pages)).not.toContain('/dashboard');
    expect(copy.stamp).toMatch(new RegExp(`:${mainId}:owner$`));
    await goOffline(context);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', OFFLINE_PAGE)).toBeVisible();
    await expect(page.locator('body')).not.toContainText('₪');
    await context.close();
  });
});

test.describe('"שאלו את RestoMatch" (item 23)', () => {
  const FIRST = ['leakChange', 'priceRaise', 'waitingForMe'] as const;
  const shownQuestions = (page: Page) => page.locator('[data-testid^="ask-suggestion-"]').filter({ visible: true });

  test('phone: three questions, the rest behind "עוד שאלות", the field fixed above the bar', async ({ browser, baseURL }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext({ ...PHONE, baseURL, storageState: OWNER_STATE });
    const page = await context.newPage();
    await page.goto('/dashboard/ask');
    await expect(shownQuestions(page)).toHaveText(FIRST.map((k) => askHe.suggestions[k]));
    await expect(page.locator('main')).not.toContainText('עוד לא שאלתם');
    await expect(page.locator('main')).toContainText(askHe.subtitle);
    expect(await axeSerious(page)).toEqual([]);

    const more = page.getByTestId('ask-more');
    await expect(more).toHaveText(askHe.moreQuestions);
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.tap();
    await expect(shownQuestions(page)).toHaveCount(10);
    // Focus lands on the first question that just opened, never on nothing.
    await expect(shownQuestions(page).nth(3)).toBeFocused();
    expect(await axeSerious(page)).toEqual([]);
    for (const q of await shownQuestions(page).all()) expect((await q.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await page.getByTestId('ask-suggestion-vatAtRisk').tap();
    await expect(page.getByTestId('ask-answer')).toHaveCount(1);
    await expect(page.getByTestId('ask-answer')).not.toContainText(askHe.thinking);
    await expect(shownQuestions(page)).toHaveCount(3);
    await expect(more).toBeFocused(); // the chosen question folded away with the rest

    // The field rests on the bar wherever the page is scrolled, with its button in reach…
    const bar = (await page.getByTestId('bottom-bar').boundingBox())!;
    const answers = ['leakChange', 'priceRaise', 'waitingForMe'] as const;
    for (const [i, k] of answers.entries()) {
      await page.getByTestId(`ask-suggestion-${k}`).tap();
      await expect(page.getByTestId('ask-answer')).toHaveCount(i + 2);
      await expect(page.getByTestId('ask-answer').last()).not.toContainText(askHe.thinking);
    }
    for (const at of ['top', 'end'] as const) {
      // At once: the site scrolls smoothly, and a measurement would fall into the movement.
      await page.evaluate((to) => window.scrollTo({ top: to === 'top' ? 0 : document.documentElement.scrollHeight, behavior: 'instant' }), at);
      await expect
        .poll(async () => {
          const c = (await page.getByTestId('ask-composer').boundingBox())!;
          return Math.abs(c.y + c.height - bar.y);
        }, { message: `the field at the ${at}` })
        .toBeLessThanOrEqual(1);
      const send = (await page.getByTestId('ask-submit').boundingBox())!;
      expect(send.height).toBeGreaterThanOrEqual(44);
      expect(send.y + send.height).toBeLessThanOrEqual(bar.y + 0.5);
    }
    // …and at the end of the thread it covers nothing of the last answer.
    const last = (await page.getByTestId('ask-answer').last().boundingBox())!;
    const field = (await page.getByTestId('ask-composer').boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(field.y + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    await context.addCookies([{ name: 'rm_locale', value: 'en', url: baseURL! }]);
    await page.goto('/dashboard/ask');
    await expect(shownQuestions(page)).toHaveText(FIRST.map((k) => askEn.suggestions[k]));
    await expect(page.getByTestId('ask-more')).toHaveText(askEn.moreQuestions);
    await context.close();
  });

  test('desktop: all ten questions, no "עוד שאלות"', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, storageState: OWNER_STATE, viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto('/dashboard/ask');
    await expect(shownQuestions(page)).toHaveCount(10);
    await expect(page.getByTestId('ask-more')).toBeHidden();
    await expect(page.locator('main')).not.toContainText('עוד לא שאלתם');
    await context.close();
  });
});
