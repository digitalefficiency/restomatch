import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type CDPSession, type Locator, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql } from './helpers';

/**
 * Windows (docs/ux/RUBRIC.md C13). While one is open the page behind it stays where it is, for a wheel, a finger and the keys.
 * After it closes, by any way, the line it was opened from stands where it stood, to the pixel, and has the focus. On the
 * bottom edge of a phone a window rises and leaves (docs/ux/ds3/SPEC.md §8), and no press is lost to that.
 *
 * A window that is not opened here is held by the same rule; `lib/components/overlay/__tests__/windows.test.ts` reads the code
 * and refuses one that the rule does not know.
 */
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
const DESK = { viewport: { width: 1440, height: 900 } } as const;
type Width = 390 | 1440;
type Role = 'owner' | 'manager' | 'bookkeeper' | 'receiver' | 'chef';
type Way = 'escape' | 'button' | 'ground' | 'back';

const OPEN = 'dialog[open], [data-peek], [aria-modal="true"]:not(dialog), [data-window], [data-overlay="open"] aside';

let restaurantId = '';
let supplierId = '';
/** A delivery with fourteen lines, and every one that was made here. */
let poId = '';
const made: string[] = [];
/** An invoice with its document, and the files of that. */
let invoiceId = '';
const stored: string[] = [];
/** At a desk the scroll bar takes room, as on a person's computer: the browser of the other specs hides it. */
const HEARTBEAT = 'e2e-ui-8';
let desk: Browser;
const cookies = new Map<Role, Awaited<ReturnType<BrowserContext['cookies']>>>();

test.beforeAll(async ({ playwright, launchOptions }) => {
  desk = await playwright.chromium.launch({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
  const sql = e2eSql();
  try {
    await sql`delete from rate_limit_counters where key like 'login:%'`;
    // A healthy worker, or its note stands above every page.
    await sql`insert into worker_heartbeats (worker_id, host, pid, workers, started_at, beat_at)
              values (${HEARTBEAT}, 'e2e', 1, 1, now(), now() + interval '1 day')
              on conflict (worker_id) do update set beat_at = now() + interval '1 day'`;
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} order by created_at limit 1`;
    restaurantId = r!.id;
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${restaurantId} and active order by name limit 1`;
    supplierId = sup!.id;
    // The file stands where the development server keeps a scan (as in INV-01.spec.ts).
    const scanId = `scan-ui8-${randomBytes(4).toString('hex')}`;
    const dir = join(process.env.LOCAL_SCAN_DIR || join(tmpdir(), 'restomatch-scans'), restaurantId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(join(dirname(fileURLToPath(import.meta.url)), 'INV-01', 'invoice.jpg'), join(dir, `${scanId}.jpg`), constants.COPYFILE_EXCL);
    writeFileSync(
      join(dir, `${scanId}.json`),
      JSON.stringify({ scanId, restaurantId, mimeType: 'image/jpeg', ext: 'jpg', supplierName: null, createdAt: new Date().toISOString() }),
      { mode: 0o600, flag: 'wx' },
    );
    stored.push(join(dir, `${scanId}.jpg`), join(dir, `${scanId}.json`));
    const [inv] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, vat_amount, total_incl_vat, status, source, raw_image_url)
      values (${restaurantId}, ${supplierId}, ${`UI8-${scanId.slice(-8)}`}, now() - interval '3 days', now() + interval '20 days', 122.55, 22.06, 144.61, 'matched', 'photo',
        ${`${test.info().project.use.baseURL}/scans/${scanId}/file`}) returning id`;
    invoiceId = inv!.id;
  } finally {
    await sql.end();
  }
  poId = await delivery(14);
});

test.afterAll(async () => {
  await desk?.close();
  for (const f of stored) rmSync(f, { force: true });
  const sql = e2eSql();
  try {
    await sql`delete from worker_heartbeats where worker_id = ${HEARTBEAT}`;
    if (invoiceId) await sql`delete from invoices where id = ${invoiceId}`;
    if (made.length === 0) return;
    await sql`delete from gr_lines where gr_id in (select id from goods_receipts where po_id in ${sql(made)})`;
    await sql`delete from goods_receipts where po_id in ${sql(made)}`;
    await sql`delete from po_lines where po_id in ${sql(made)}`;
    await sql`delete from purchase_orders where id in ${sql(made)}`;
  } finally {
    await sql.end();
  }
});

/** A delivery that comes in an hour, with so many lines. */
async function delivery(lines: number): Promise<string> {
  const sql = e2eSql();
  try {
    const [po] = await sql<{ id: string }[]>`
      insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source, notes)
      values (${restaurantId}, ${supplierId}, now() + interval '1 hour', 'sent', 'manual', 'e2e-ui8') returning id`;
    made.push(po!.id);
    const products = await sql<{ id: string; name: string }[]>`
      select id, canonical_name as name from products where restaurant_id = ${restaurantId} and canonical_name ~ '[א-ת]' order by canonical_name limit ${lines}`;
    for (const [i, p] of products.entries())
      await sql`insert into po_lines (po_id, product_id, raw_description, qty_ordered, unit, unit_price_expected) values (${po!.id}, ${p.id}, ${p.name}, ${4 + i}, 'ק״ג', ${12 + i})`;
    return po!.id;
  } finally {
    await sql.end();
  }
}

/** A page for a role (or for a visitor), at a width. */
async function as(browser: Browser, baseURL: string, who: Role | null, width: Width, more: Parameters<Browser['newContext']>[0] = {}): Promise<Page> {
  const settings = [
    { name: 'rm_locale', value: 'he', url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
  ];
  if (who && !cookies.has(who)) {
    const context = await browser.newContext({ baseURL });
    await context.addCookies(settings);
    const page = await context.newPage();
    await page.goto('/login');
    await page.locator('form:has(#password) [name=email]').fill(`${who}@kfar-hazeitim.test`);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form:has(#password) button[type=submit]').click();
    await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
    cookies.set(who, await context.cookies());
    await context.close();
  }
  const context = await (width === 390 ? browser : desk).newContext({ baseURL, locale: 'he-IL', ...(width === 390 ? PHONE : DESK), ...more });
  await context.addCookies([...(who ? cookies.get(who)! : []), ...settings]);
  // The badge of a development server lies on the last button of the phone's bar.
  await context.addInitScript(() =>
    document.addEventListener('DOMContentLoaded', () => {
      document.head.append(Object.assign(document.createElement('style'), { textContent: 'nextjs-portal { display: none !important; }' }));
    }),
  );
  return context.newPage();
}

const seen = (page: Page, selector: string) => page.locator(selector).filter({ visible: true }).first();
const windowOf = (page: Page) => page.locator(OPEN).filter({ visible: true }).last();
const phone = (page: Page) => page.viewportSize()!.width < 1024;
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);
const place = (page: Page, y: number) => page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), y);

/** A press where a person presses, and nothing else: `click()` and `tap()` may move the page first. */
async function press(page: Page, at: Locator | { x: number; y: number }, spot?: number) {
  const box = 'x' in at ? null : await at.boundingBox();
  const p = box ? { x: box.x + box.width / 2, y: box.y + (spot ?? Math.min(box.height / 2, 24)) } : (at as { x: number; y: number });
  if (phone(page)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

/** The window is there with what it reads from the server, by which it may grow, and it stands still. */
async function opened(page: Page) {
  await expect(windowOf(page)).toBeVisible();
  await expect(windowOf(page).locator('[aria-busy="true"], .rm-shimmer').filter({ visible: true })).toHaveCount(0, { timeout: 20_000 });
  await page.waitForFunction(() => !document.getAnimations().some((a) => a instanceof CSSTransition && a.playState === 'running'));
}
const closed = (page: Page) => expect(page.locator(OPEN).filter({ visible: true })).toHaveCount(0);

/** A finger that goes up by `by`, as the glass reports it. */
async function swipe(page: Page, cdp: CDPSession, from: { x: number; y: number }, by: number) {
  const at = (y: number) => [{ x: from.x, y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from.y) });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from.y - (by * i) / 8) });
    await page.waitForTimeout(12);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** Two places: on the dimmed ground beside the window, and in the middle of the window. */
async function places(page: Page) {
  const b = (await windowOf(page).boundingBox())!;
  const { width, height } = page.viewportSize()!;
  const ground =
    b.y > 60
      ? { x: width / 2, y: b.y / 2 }
      : b.x > 40
        ? { x: b.x / 2, y: height / 2 }
        : width - b.x - b.width > 40
          ? { x: (width + b.x + b.width) / 2, y: height / 2 }
          : null;
  return { ground, inside: { x: b.x + b.width / 2, y: Math.min(height - 40, b.y + b.height / 2) }, top: b.y, below: b.y + b.height - height };
}

/** Everything a person does that moves a page, and by how much it moved. */
async function tryToMove(page: Page): Promise<Record<string, number>> {
  const from = await scrollY(page);
  const { ground, inside } = await places(page);
  const moved: Record<string, number> = {};
  const look = async (what: string) => {
    await page.waitForTimeout(150);
    moved[what] = Math.round((await scrollY(page)) - from);
    if (moved[what]) await place(page, from);
  };
  if (ground) {
    await page.mouse.move(ground.x, ground.y);
    await page.mouse.wheel(0, 300);
    await look('wheel on the ground');
  }
  await page.mouse.move(inside.x, inside.y);
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(16);
  }
  await look("wheel past the end of the window's list");
  if (phone(page)) {
    const cdp = await page.context().newCDPSession(page);
    if (ground) {
      await swipe(page, cdp, { x: ground.x, y: ground.y + 20 }, Math.min(ground.y, 150));
      await look('finger on the ground');
    }
    for (let i = 0; i < 4; i++) await swipe(page, cdp, inside, 200);
    await look("finger past the end of the window's list");
    await cdp.detach();
  }
  await page.keyboard.press('PageDown');
  await look('page down');
  // A press on plain text takes the focus from the field or the button that had it. A window without a list of its own scrolls as a whole.
  const words = windowOf(page).locator('h2').filter({ visible: true }).first();
  if (await words.count()) await words.evaluate((e) => e.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
  const b = await title(page);
  if (b) {
    await press(page, { x: b.x + b.width - 6, y: b.y + b.height / 2 });
    for (const key of ['PageDown', 'End', 'ArrowDown', 'Space']) await page.keyboard.press(key);
    await look('keys after a press on plain text');
  }
  return moved;
}
const title = async (page: Page) => {
  const words = windowOf(page).locator('h2').filter({ visible: true }).first();
  return (await words.count()) ? words.boundingBox() : null;
};
const nothing = (moved: Record<string, number>) => Object.fromEntries(Object.keys(moved).map((k) => [k, 0]));

/** The lists of the window that a finger can move and the keys cannot. */
const outOfReach = (page: Page) =>
  windowOf(page).evaluate((w) => {
    const stop = 'a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, summary, [tabindex="0"]';
    return [w, ...w.querySelectorAll('*')]
      .filter((e) => e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY) && !e.matches(stop) && !e.querySelector(stop))
      .map((e) => `${e.tagName} ${e.getAttribute('class')}`);
  });

/** The edges of the page, its head and the bar at the bottom of the phone. */
const frame = (page: Page) =>
  page.evaluate(() => {
    const edges = (e: Element | null) => {
      const b = e?.getBoundingClientRect();
      return b?.width ? [b.left, b.right, b.top, b.bottom].map(Math.round).join(' ') : null;
    };
    const main = document.querySelector('main')!.getBoundingClientRect();
    return {
      sides: `${Math.round(main.left)} ${Math.round(main.right)}`,
      head: edges(document.querySelector('[data-testid=top-bar], header')),
      bar: edges(document.querySelector('[data-testid=bottom-bar]')),
    };
  });

interface Case {
  name: string;
  who: Role | null;
  path: () => string | Promise<string>;
  at?: Width[];
  /** What a person does before, on the way to the line. */
  before?: (page: Page) => Promise<unknown>;
  /** What is pressed, and where (from its top). It is the line too. */
  opener?: string;
  spot?: number;
  /** Or a key, or a control that stands outside the list: then the line is what stands in the middle of the screen. */
  open?: (page: Page) => Promise<unknown>;
  line?: string;
  ways?: Way[];
  /** The button in the window that only closes it, where it is not called "סגירה". */
  button?: RegExp;
  /** What has the focus after closing, where that is not the line. `null`: another rule's matter (a menu item that is gone, a key that opened the window). */
  focus?: string | null;
}

/** The last two whole months and this one: the seed has its leaks there, whatever the day is. */
const lately = () => {
  const now = new Date();
  const day = (d: Date) => d.toISOString().slice(0, 10);
  return `p=custom&from=${day(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)))}&to=${day(now)}`;
};
const order = () => `/dashboard/orders/${poId}`;
const MORE = '[data-testid=bottom-bar] button[aria-controls="dashboard-drawer"]';

const CASES: Case[] = [
  { name: 'the quantity of a line in receiving', who: 'receiver', path: () => `/dashboard/receiving/${poId}`, opener: '[data-testid=count-line]:nth-child(7) [data-testid=count-edit]' },
  { name: 'a sample that is counted before all is confirmed', who: 'receiver', path: () => `/dashboard/receiving/${poId}`, open: (page) => press(page, seen(page, '[data-testid=all-arrived]')), focus: '[data-testid=all-arrived]' },
  { name: 'closing a delivery', who: 'receiver', path: async () => `/dashboard/receiving/${await delivery(2)}`, before: async (page) => {
      for (const n of [1, 2]) await press(page, seen(page, `[data-testid=count-line]:nth-child(${n}) [data-testid=count-arrived]`));
      await expect(page.getByTestId('close-receipt')).toBeEnabled();
      await expect(page.getByTestId('delivery-note-edit')).toBeVisible(); // comes with the receipt that the first count makes
    }, line: '[data-testid=count-line]:nth-child(2)', open: (page) => press(page, seen(page, '[data-testid=close-receipt]')), focus: '[data-testid=close-receipt]' },
  { name: 'leaving a count that only the phone has', who: 'receiver', path: () => `/dashboard/receiving/${poId}`, at: [390], before: async (page) => {
      await page.context().setOffline(true);
      await press(page, seen(page, '[data-testid=count-line]:nth-child(2) [data-testid=count-arrived]'));
      await expect(page.getByTestId('mark-rest')).toBeVisible();
    }, opener: 'main a:has-text("חזרה לרשימת המשלוחים")', ways: ['escape', 'button'], button: /^המשיכו לספור$/ },
  { name: 'goods without an order', who: 'receiver', path: () => '/dashboard', opener: '[data-testid=walk-in-open]' },
  { name: '"more"', who: 'owner', path: order, at: [390], open: (page) => press(page, seen(page, MORE)), focus: MORE },
  { name: 'the notifications', who: 'owner', path: order, open: (page) => press(page, seen(page, '[data-testid=bell-trigger]')), ways: ['escape', 'ground'], focus: '[data-testid=bell-trigger]' },
  { name: 'the search', who: 'owner', path: order, open: (page) => page.keyboard.press('Control+KeyK'), ways: ['escape', 'ground'], focus: null },
  { name: 'the shortcuts', who: 'owner', path: order, at: [1440], open: (page) => page.keyboard.press('Shift+Slash'), focus: null },
  { name: 'the filter of the leaks', who: 'owner', path: () => `/dashboard/leaks?${lately()}`, at: [390], opener: '[data-testid=view-filter]' },
  { name: 'a line of the leaks', who: 'owner', path: () => `/dashboard/leaks?${lately()}`, at: [390], opener: '[data-testid=leak-row] button' },
  { name: 'another supplier for an order', who: 'chef', path: () => `/dashboard/orders/new?supplier=${supplierId}`, opener: '[data-testid=change-supplier]' },
  { name: 'the summary of an invoice', who: 'bookkeeper', path: () => '/dashboard/invoices?month=-1', at: [390], opener: 'tr[data-row-id]:nth-child(5)', ways: ['escape', 'button', 'ground', 'back'] },
  { name: 'the whole document of an invoice', who: 'owner', path: () => `/dashboard/invoices/${invoiceId}`, opener: '[data-testid=viewer-full], [data-testid=doc-window-open]', ways: ['escape', 'button'], button: /^סגרו את המסמך$/ },
  { name: 'marking an invoice as paid', who: 'bookkeeper', path: () => '/dashboard/approvals/pay-run', before: (page) => seen(page, '[data-testid=payrun-select]:enabled').check(), opener: 'button:has-text("סמנו כשולמו…")', ways: ['escape', 'button'], focus: null },
  { name: 'the calendar of a date', who: 'bookkeeper', path: () => '/dashboard/exports?from=2026-12-01&to=2026-12-31', at: [390], opener: '#export-from' },
  { name: 'who decides what', who: 'manager', path: () => '/dashboard/approvals', opener: '[data-testid=desk-who-decides]' },
  { name: 'the keys of the desk', who: 'owner', path: () => '/dashboard/approvals', at: [1440], opener: '[data-testid=approvals-keys-open]' },
  { name: 'a question to a supplier', who: 'bookkeeper', path: () => '/dashboard/close/missing-docs', opener: '[data-testid=missing-docs-ask]' },
  { name: 'a question before an order is cancelled', who: 'owner', path: order, line: 'main button[aria-haspopup="menu"]', open: async (page) => {
      await press(page, page.locator('[data-e2e-line]'));
      await page.getByRole('menuitem', { name: 'ביטול הזמנה' }).click();
    }, button: /^השארת ההזמנה$/, focus: null },
  { name: 'the history of a claim', who: 'owner', path: () => '/dashboard/recovery', before: async (page) => {
      await press(page, seen(page, '[data-testid=supplier-row] button[aria-expanded="false"], [data-testid=recovery-claim-cards] button[aria-expanded="false"]'));
      await expect(seen(page, 'main button[aria-haspopup="menu"]')).toBeVisible();
    }, line: 'main button[aria-haspopup="menu"]', open: async (page) => {
      await press(page, page.locator('[data-e2e-line]'));
      await page.getByRole('menuitem', { name: 'היסטוריה' }).click();
    }, focus: null },
  { name: 'the menu of the site', who: null, path: () => '/', at: [390], open: (page) => press(page, seen(page, 'header button[aria-expanded]')), ways: ['escape', 'button'], focus: 'header button[aria-expanded]' },
  { name: 'the video on the site', who: null, path: () => '/', at: [1440], opener: 'button[aria-haspopup="dialog"]' },
  { name: 'the screens of the showcase', who: null, path: () => '/showcase', at: [390], open: (page) => press(page, seen(page, 'header button[aria-haspopup="dialog"]')), focus: 'header button[aria-haspopup="dialog"]' },
  { name: 'an invoice of the showcase', who: null, path: () => '/showcase/dashboard/invoices', opener: 'main .audit-row > button', spot: 6, ways: ['escape', 'button'], focus: null },
];

for (const c of CASES) {
  for (const width of c.at ?? ([390, 1440] as Width[])) {
    test(`${width}: ${c.name}: the page behind stays, and so does the line`, async ({ browser, baseURL }) => {
      const page = await as(browser, baseURL!, c.who, width);
      await page.goto(await c.path());
      await page.waitForLoadState('networkidle').catch(() => {});
      // Long enough to move, on every screen and with any data.
      await page.addStyleTag({ content: '@media screen { main { padding-bottom: 1000px !important; } }' });
      await c.before?.(page);

      // The line stands in the middle of the screen, and the page can go both ways.
      if (c.opener || c.line) {
        await seen(page, (c.line ?? c.opener)!).evaluate((e) => {
          e.setAttribute('data-e2e-line', '');
          window.scrollTo({ top: window.scrollY + e.getBoundingClientRect().top - window.innerHeight * 0.4, behavior: 'instant' });
        });
      } else {
        await page.evaluate(() => {
          window.scrollTo({ top: 240, behavior: 'instant' });
          const main = document.querySelector('main')!;
          const b = main.getBoundingClientRect();
          (document.elementFromPoint(b.left + b.width / 2, window.innerHeight * 0.45) ?? main).setAttribute('data-e2e-line', '');
        });
      }
      await page.waitForTimeout(150);
      const line = page.locator('[data-e2e-line]');
      const stands = async () => Math.round((await line.evaluate((e) => e.getBoundingClientRect().top)) * 2) / 2;
      const from = await scrollY(page);
      const where = await stands();
      const before = await frame(page);
      const open = async () => {
        await (c.open ? c.open(page) : press(page, line, c.spot));
        await opened(page);
      };

      await open();
      expect(await frame(page), 'the page, its head and its bar').toEqual(before);
      const { ground, top, below } = await places(page);
      expect(top, 'the top of the window is on the screen').toBeGreaterThanOrEqual(0);
      expect(below, 'and so is its bottom').toBeLessThanOrEqual(0.5);
      await expect.poll(() => outOfReach(page), 'a list that scrolls and holds nothing the keys can stand on').toEqual([]);
      const head = (await windowOf(page).evaluate((w) => w.matches('.rm-sheet'))) ? await title(page) : null;
      const moved = await tryToMove(page); // a space closes the panel at the side: it is opened again below
      expect(moved).toEqual(nothing(moved));
      if (head) expect(await title(page), 'the head of the window stays over its list').toEqual(head);

      // A window as tall as the screen leaves no ground to press.
      const ways = (c.ways ?? (['escape', 'button', 'ground'] as Way[])).filter((way) => way !== 'ground' || ground);
      for (const way of ways) {
        if (!(await windowOf(page).isVisible())) await open();
        if (way === 'escape') await page.keyboard.press('Escape');
        if (way === 'back') await page.goBack();
        if (way === 'ground') await press(page, ground!);
        if (way === 'button') {
          const button = windowOf(page).getByRole('button', { name: c.button ?? /^(סגירה|סגרו|סגירת .*|ביטול)$/ }).first();
          await (phone(page) ? button.tap() : button.click()); // waits until it stands still: a window may grow while it reads
        }
        await closed(page);
        await page.waitForTimeout(150);
        expect({ line: await stands(), page: await scrollY(page) }, `after closing: ${way}`).toEqual({ line: where, page: from });
        const back = c.focus === undefined ? '[data-e2e-line]' : c.focus;
        if (back) expect(await page.evaluate((s) => document.activeElement?.closest(s) != null, back), `the focus is back on ${back} after closing: ${way}`).toBe(true);
      }

      // And the page is free again.
      await page.mouse.move(width / 2, 450);
      await expect
        .poll(async () => {
          await page.mouse.wheel(0, 120); // a list of the page under the pointer may take the first turns
          return scrollY(page);
        })
        .toBeGreaterThan(from);
      await page.context().close();
    });
  }
}

test('1440: a page without a scroll bar does not move sideways under a window either', async ({ baseURL }) => {
  const page = await as(desk, baseURL!, 'owner', 1440);
  await page.goto('/dashboard/leaks');
  await page.waitForLoadState('networkidle').catch(() => {});
  // Shorter than the screen, whatever the month holds.
  await page.addStyleTag({ content: '@media screen { main > * { max-height: 300px !important; overflow: hidden !important; } }' });
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
  const before = await frame(page);
  await page.keyboard.press('Control+KeyK');
  await opened(page);
  expect(await frame(page)).toEqual(before);
  await page.context().close();
});

test('1440: a page that grows behind a window does not move sideways, and neither does the window', async ({ baseURL }) => {
  const page = await as(desk, baseURL!, 'owner', 1440);
  await page.goto(order());
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.addStyleTag({ content: '@media screen { main { padding-bottom: 1000px !important; } }' });
  await place(page, 240);
  await page.keyboard.press('Control+KeyK');
  await opened(page);
  const all = async () => ({ page: (await frame(page)).sides, window: (await windowOf(page).boundingBox())!.x });
  const before = await all();
  await page.addStyleTag({ content: '@media screen { main { padding-bottom: 1400px !important; } }' });
  await page.waitForTimeout(200);
  expect(await all()).toEqual(before);
  await page.keyboard.press('Escape');
  await closed(page);
  expect((await frame(page)).sides, 'and free again').toBe(before.page);
  await page.context().close();
});

test('1100: the menu that lies over the page holds it too', async ({ baseURL }) => {
  const page = await as(desk, baseURL!, 'owner', 1440, { viewport: { width: 1100, height: 800 } });
  await page.goto(order());
  await page.waitForLoadState('networkidle').catch(() => {});
  await place(page, 200);
  const from = await scrollY(page);
  const before = await frame(page);
  await press(page, seen(page, '[data-testid=sidebar-toggle]'));
  await opened(page);
  expect(await frame(page)).toEqual(before);
  await page.mouse.move(300, 400);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(200);
  expect(await scrollY(page)).toBe(from);
  await page.keyboard.press('Escape');
  await closed(page);
  expect(await scrollY(page)).toBe(from);
  await page.context().close();
});

for (const width of [390, 1440] as Width[]) {
  test(`${width}: in large text a tall window ends under the top of the screen too`, async ({ browser, baseURL }) => {
    const page = await as(browser, baseURL!, 'receiver', width);
    await page.context().addCookies([{ name: 'rm_text', value: 'large', url: baseURL! }]);
    await page.goto('/dashboard');
    await page.waitForLoadState('networkidle').catch(() => {});
    await seen(page, '[data-testid=walk-in-open]').evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await press(page, seen(page, '[data-testid=walk-in-open]'));
    await opened(page);
    const whole = async (which: string) => {
      const { top, below } = await places(page);
      expect(top, which).toBeGreaterThanOrEqual(0);
      expect(below, which).toBeLessThanOrEqual(0.5);
    };
    await whole('a window that fills the screen');
    await page.addStyleTag({ content: 'dialog[open] .overflow-y-auto::after { content: ""; display: block; height: 2000px; }' });
    expect(await windowOf(page).evaluate((w) => w.classList.replace('h-[92dvh]', 'max-h-[calc(100dvh-0.75rem)]'))).toBe(true);
    await whole('a window as tall as its content');
    await page.context().close();
  });
}

test('a list of text can be reached with the keys whenever it scrolls: after the handle made the window lower, and on a lower screen', async ({ baseURL }) => {
  const page = await as(desk, baseURL!, 'owner', 1440);
  await page.goto('/dashboard/approvals');
  await page.waitForLoadState('networkidle').catch(() => {});
  await seen(page, '[data-testid=approvals-keys-open]').click();
  await opened(page);
  const list = () => windowOf(page).evaluate((w) => [...w.querySelectorAll('div')].some((e) => e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY === 'auto'));
  const settle = () => page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished)));
  const handle = windowOf(page).getByRole('button', { name: 'שינוי גובה החלונית' });
  await handle.click();
  await settle();
  expect(await list(), 'high: everything is in sight').toBe(false);
  await expect(windowOf(page).getByRole('region'), 'and the list is no stop').toHaveCount(0);
  await handle.click();
  await settle();
  expect(await list(), 'low again: it scrolls').toBe(true);
  await expect.poll(() => outOfReach(page)).toEqual([]);
  await handle.click();
  await settle();
  await page.setViewportSize({ width: 1440, height: 420 });
  await settle();
  expect(await list(), 'high, on a lower screen: it scrolls').toBe(true);
  await expect.poll(() => outOfReach(page)).toEqual([]);
  await page.context().close();
});

test('a window over a window: the page stays until the last one is closed', async ({ browser, baseURL }) => {
  const page = await as(browser, baseURL!, 'owner', 390);
  await page.goto(order());
  await page.waitForLoadState('networkidle').catch(() => {});
  await place(page, 200);
  const from = await scrollY(page);
  await page.keyboard.press('Control+KeyK');
  await opened(page);
  // The session ends while the search is open: the sign-in window comes up over it.
  const keep = (await page.context().cookies()).filter((c) => !/authjs|next-auth/.test(c.name));
  await page.context().clearCookies();
  await page.context().addCookies(keep);
  await page.locator('dialog[open]').getByRole('combobox').fill('ירקות');
  await expect(page.getByTestId('reauth-sheet')).toBeVisible();
  await opened(page);
  expect(await page.locator('dialog[open]').count()).toBe(2);
  const stays = async (when: string) => {
    await page.mouse.move(195, 40);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(200);
    expect(await scrollY(page), when).toBe(from);
  };
  await stays('under two windows');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('reauth-sheet')).toBeHidden();
  expect(await page.locator('dialog[open]').count()).toBe(1);
  await stays('under the one that is left');
  await page.keyboard.press('Escape');
  await closed(page);
  expect(await scrollY(page), 'after both').toBe(from);
  await page.context().close();
});

test('a calendar over a window of its own kind: only the calendar closes, and the page under both stays', async ({ browser, baseURL }) => {
  const page = await as(browser, baseURL!, 'owner', 390);
  await page.goto('/dashboard/chain?p=custom&from=2026-12-01&to=2026-12-31');
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.addStyleTag({ content: '@media screen { main { padding-bottom: 1000px !important; } }' });
  const view = page.getByRole('button', { name: /^תצוגה/ });
  await view.evaluate((e) => window.scrollTo({ top: window.scrollY + e.getBoundingClientRect().top - 300, behavior: 'instant' }));
  const from = await scrollY(page);
  const where = (await view.boundingBox())!.y;
  await press(page, view);
  await opened(page);
  const field = page.locator('#view-toolbar-chain-sheet-from');
  for (const way of ['Escape', 'ground'] as const) {
    await press(page, field);
    await expect(page.locator('dialog[open]')).toHaveCount(2);
    await opened(page);
    const moved = await tryToMove(page);
    expect(moved, 'under both').toEqual(nothing(moved));
    if (way === 'Escape') await page.keyboard.press('Escape');
    else await page.touchscreen.tap(195, 20);
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(field).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await closed(page);
  expect({ page: await scrollY(page), view: (await view.boundingBox())!.y }).toEqual({ page: from, view: where });
  await expect(view).toBeFocused();
  await page.context().close();
});

test('a window that closes because the page changed leaves the new page at its top, and free', async ({ browser, baseURL }) => {
  const page = await as(browser, baseURL!, 'owner', 390);
  await page.goto(order());
  await page.waitForLoadState('networkidle').catch(() => {});
  await place(page, 200);
  await press(page, seen(page, MORE));
  await opened(page);
  await page.locator('dialog[open] a[href="/dashboard/suppliers"]').click();
  await page.waitForURL(/\/dashboard\/suppliers/);
  await closed(page);
  await expect.poll(() => scrollY(page)).toBe(0);
  await page.addStyleTag({ content: '@media screen { main { padding-bottom: 1000px !important; } }' });
  await page.mouse.move(195, 450);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => scrollY(page)).toBe(300);
  await page.context().close();
});

/** A tablet upright and on its side. From 1024 or from 1280 px up these windows are hidden: what they hold stands on the page itself. */
const TURNED: { name: string; who: Role | null; path: () => string; opener: string; from: number; to: number }[] = [
  { name: '"more"', who: 'owner', path: order, opener: MORE, from: 820, to: 1180 },
  { name: 'the filter of the leaks', who: 'owner', path: () => `/dashboard/leaks?${lately()}`, opener: '[data-testid=view-filter]', from: 820, to: 1180 },
  { name: 'the menu of the site', who: null, path: () => '/', opener: 'header button[aria-expanded]', from: 820, to: 1180 },
  { name: 'the screens of the showcase', who: null, path: () => '/showcase', opener: 'header button[aria-haspopup="dialog"]', from: 1024, to: 1366 },
];
for (const t of TURNED) {
  test(`a tablet that is turned while ${t.name} is open does not keep the page held by a window nobody sees`, async ({ browser, baseURL }) => {
    const page = await as(browser, baseURL!, t.who, 390, { viewport: { width: t.from, height: t.to } });
    await page.goto(t.path());
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.addStyleTag({ content: '@media screen { main { padding-bottom: 1000px !important; } }' });
    await seen(page, t.opener).tap();
    await opened(page);
    await page.setViewportSize({ width: t.to, height: t.from });
    await closed(page);
    const from = await scrollY(page);
    await page.mouse.move(t.to / 2, 500);
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, 120);
        return scrollY(page);
      })
      .toBeGreaterThan(from);
    await page.context().close();
  });
}

test('with a window open every page of the screen is still printed', async ({ browser, baseURL }) => {
  const page = await as(browser, baseURL!, 'owner', 390);
  await page.goto(order());
  await page.waitForLoadState('networkidle').catch(() => {});
  const sheets = async () => ((await page.pdf({ preferCSSPageSize: true })).toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  await page.addStyleTag({ content: 'main { padding-bottom: 3000px !important; }' });
  const without = await sheets();
  expect(without).toBeGreaterThan(2);
  await press(page, seen(page, MORE));
  await opened(page);
  expect(await sheets()).toBe(without);
  await page.context().close();
});

test.describe('on a phone', () => {
  /** What moves in a window now, and how long it takes. */
  const motion = (at: Locator) =>
    at.evaluate((d) =>
      d
        .getAnimations({ subtree: true })
        .filter((a): a is CSSTransition => a instanceof CSSTransition && ['transform', 'opacity', 'top', 'bottom', 'height', 'translate'].includes(a.transitionProperty))
        .map((a) => {
          const effect = a.effect as KeyframeEffect;
          return `${effect.pseudoElement ?? (effect.target === d ? 'window' : 'inside')} ${a.transitionProperty} ${effect.getTiming().duration}`;
        })
        .sort(),
    );
  const IN = ['::backdrop opacity 240', 'window transform 240'];
  const OUT = ['::backdrop opacity 150', 'window transform 150'];
  /** Ten times slower, so that a look at the middle of the motion is no matter of luck. */
  async function slowly(page: Page, rate = 0.1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Animation.enable');
    await cdp.send('Animation.setPlaybackRate', { playbackRate: rate });
  }
  const count = (n: number) => `[data-testid=count-line]:nth-child(${n}) [data-testid=count-edit]`;
  async function receiving(browser: Browser, baseURL: string, more = {}) {
    const page = await as(browser, baseURL, 'receiver', 390, more);
    await page.goto(`/dashboard/receiving/${poId}`);
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(seen(page, count(2))).toBeVisible();
    return page;
  }

  test('the window rises, and leaves faster with what stood in it, while the next line already opens its own', async ({ browser, baseURL }) => {
    const page = await receiving(browser, baseURL!);
    await slowly(page);
    const first = page.locator('dialog', { has: page.getByTestId('count-editor') }).first();
    await press(page, seen(page, count(2)));
    await expect(first).toBeVisible();
    expect(await motion(page.locator('dialog[open]'))).toEqual(IN);
    await page.waitForFunction(() => document.querySelector('dialog[open]')!.getAnimations().length === 0);
    const words = await page.locator('dialog[open]').innerText();

    await page.locator('dialog[open]').evaluate((d) => d.setAttribute('data-e2e-first', ''));
    await page.keyboard.press('Escape');
    const leaving = page.locator('[data-e2e-first]');
    await expect(leaving).not.toHaveAttribute('open');
    expect(await motion(leaving)).toEqual(OUT);
    expect(await leaving.innerText(), 'it leaves with what stood in it').toBe(words);
    await expect(leaving).toHaveAttribute('inert');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'the focus is back before it is gone').toBe('count-edit');

    // The next line stands under the window that leaves, and answers.
    const next = (await seen(page, count(3)).boundingBox())!;
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid]')?.getAttribute('data-testid'), [next.x + next.width / 2, next.y + next.height / 2]);
    expect(hit).toBe('count-edit');
    await press(page, seen(page, count(3)));
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(page.locator('dialog[open]')).not.toHaveAttribute('data-e2e-first');
    await slowly(page, 1);
    await opened(page);
    await expect(leaving).toBeEmpty();
    await page.context().close();
  });

  test('a digit that is pressed while the number pad still rises is taken, and the line keeps its focus', async ({ browser, baseURL }) => {
    const page = await receiving(browser, baseURL!);
    await press(page, seen(page, count(2)));
    await opened(page);
    const key = (await page.locator('dialog[open] [data-key="7"]').boundingBox())!;
    const seven = { x: key.x + key.width / 2, y: key.y + key.height / 2 };
    await page.keyboard.press('Escape');
    await closed(page);
    for (const after of [0, 40, 80, 120, 160, 200]) {
      await press(page, seen(page, count(2)));
      await page.waitForFunction(() => document.querySelector('dialog[open]'));
      await page.waitForTimeout(after);
      await press(page, seven);
      await expect(page.locator('dialog[open]').getByTestId('count-qty'), `pressed ${after} ms after the window came`).toHaveValue('7');
      await expect(page.locator('dialog[open]').getByTestId('count-qty')).toBeFocused();
      await page.keyboard.press('Escape');
      await closed(page);
    }
    await page.context().close();
  });

  test('all windows on the bottom edge move alike, and no other window moves', async ({ browser, baseURL }) => {
    const page = await as(browser, baseURL!, 'owner', 390);
    const look = async (path: string, open: () => Promise<unknown>) => {
      await page.goto(path);
      await page.waitForLoadState('networkidle').catch(() => {});
      await slowly(page);
      await open();
      await expect(page.locator('dialog[open]')).toBeVisible();
      return motion(page.locator('dialog[open]'));
    };
    const line = async (selector: string) => {
      await seen(page, selector).evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await press(page, seen(page, selector));
    };
    expect(await look(order(), () => press(page, seen(page, MORE))), '"more"').toEqual(IN);
    expect(await look(order(), () => press(page, seen(page, '[data-testid=bell-trigger]'))), 'the notifications').toEqual(IN);
    expect(await look(`/dashboard/leaks?${lately()}`, () => line('[data-testid=view-filter]')), 'the filter').toEqual(IN);
    expect(await look(`/dashboard/orders/new?supplier=${supplierId}`, () => line('[data-testid=change-supplier]')), 'another supplier').toEqual(IN);
    expect(await look(order(), () => page.keyboard.press('Control+KeyK')), 'the search').toEqual([]);
    await page.context().close();
  });

  test('a window that its screen draws only while it is open leaves the same way', async ({ browser, baseURL }) => {
    const page = await as(browser, baseURL!, 'bookkeeper', 390);
    await page.goto('/dashboard/close/missing-docs');
    await page.waitForLoadState('networkidle').catch(() => {});
    await slowly(page);
    await press(page, seen(page, '[data-testid=missing-docs-ask]'));
    await expect(page.locator('dialog[open]')).toBeVisible();
    expect(await motion(page.locator('dialog[open]'))).toEqual(IN);
    await slowly(page, 1);
    await opened(page);
    await slowly(page);
    await page.locator('dialog[open]').evaluate((d) => d.setAttribute('data-e2e-first', ''));
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    expect(await motion(page.locator('[data-e2e-first]'))).toEqual(OUT);
    await expect(page.locator('[data-e2e-first] h2')).toBeVisible();
    await slowly(page, 1);
    await expect(page.locator('[data-e2e-first]')).toHaveCount(0);
    await page.context().close();
  });

  test('who asked the device for less motion sees none: the window is there, and it is gone', async ({ browser, baseURL }) => {
    const page = await receiving(browser, baseURL!, { reducedMotion: 'reduce' });
    await slowly(page);
    await press(page, seen(page, count(2)));
    await expect(page.locator('dialog[open]')).toBeVisible();
    expect(await motion(page.locator('dialog[open]'))).toEqual([]);
    await page.locator('dialog[open]').evaluate((d) => d.setAttribute('data-e2e-first', ''));
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    expect(await motion(page.locator('[data-e2e-first]'))).toEqual([]);
    await expect(page.locator('[data-e2e-first]')).toBeEmpty();
    await page.context().close();
  });
});

test('1440: at a desk no window moves', async ({ baseURL }) => {
  const page = await as(desk, baseURL!, 'receiver', 1440);
  await page.goto(`/dashboard/receiving/${poId}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await press(page, seen(page, '[data-testid=count-line]:nth-child(2) [data-testid=count-edit]'));
  await expect(page.locator('dialog[open]')).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('dialog[open]')!.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition && a.transitionProperty === 'transform').length)).toBe(0);
  await page.context().close();
});
