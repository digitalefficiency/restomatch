import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { he as askHe } from '../lib/i18n/messages/ask/he';
import { en as askEn } from '../lib/i18n/messages/ask/en';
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
 *    amounts, never is, and changing branch takes the first branch's copy off the phone.
 *    (Sign-out and another person signing in: W2-05. A cold start under another's stamp: W3-03.)
 *  - Ask on a phone: three questions, the rest behind "עוד שאלות", the field fixed above the bar.
 */
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const EMAIL = 'receiver-two-branches@e2e-unslop-08.test';
const PASSWORD = 'Unslop-08-Receiver-2026!';
const SECOND_BRANCH = 'הסניף השני של UNSLOP-08';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
const OFFLINE_PAGE = { name: 'אין חיבור לאינטרנט' };
const SNAPSHOT = 'rm-receiver-snapshot-v1';

let userId = '';
let mainId = '';
let secondId = '';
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
    const [second] = await sql<{ id: string }[]>`
      insert into restaurants (name, billing_account_id, settings)
      values (${SECOND_BRANCH}, ${main!.billing}, ${sql.json({ features: { all: true } })}) returning id`;
    secondId = second!.id;
    const [user] = await sql<{ id: string }[]>`select id from users where email = ${EMAIL}`;
    userId = user!.id;
    await sql`update memberships set role = 'receiver' where user_id = ${userId} and restaurant_id = ${mainId}`;
    await sql`insert into memberships (user_id, restaurant_id, role) values (${userId}, ${secondId}, 'receiver')`;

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
  const page = await context.newPage();
  await page.goto('/login');
  await page.locator('form:has(#password) [name=email]').fill(EMAIL);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('form:has(#password) button[type=submit]').click();
  await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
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
    if (secondId) await sql`delete from restaurants where id = ${secondId}`;
    if (userId) await sql`delete from memberships where user_id = ${userId}`;
  } finally {
    await sql.end();
  }
});

/** The receiver of both branches, on a phone, in Hebrew, with `branch` active. */
async function receiverPhone(browser: Browser, baseURL: string, branch = DEMO_RESTAURANT_NAME) {
  const context = await browser.newContext({ ...PHONE, baseURL });
  await context.addCookies([
    { name: 'rm_locale', value: 'he', url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
    ...cookies.filter((c) => c.name !== 'rm_locale'),
  ]);
  const page = await context.newPage();
  await page.goto('/dashboard');
  await toBranch(page, branch);
  return { context, page };
}

async function toBranch(page: Page, name: string) {
  const chip = page.getByTestId('branch-switcher-phone');
  await expect(chip).toBeVisible();
  if ((await chip.innerText()).includes(name)) return;
  await expect(async () => {
    if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.tap();
    await page.getByTestId('branch-option').filter({ hasText: name }).tap({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await expect(chip).toContainText(name, { timeout: 60_000 });
}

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

test.describe('the receiver’s two tabs (item 20)', () => {
  test('"היום" lists only what still has to be received, in order, and carries the waiting dot', async ({ browser, baseURL }) => {
    test.setTimeout(150_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    await expect(page.locator('main h1')).toHaveText(ovHe.homeTitle.receiver);
    for (const id of [po.late, po.today, po.undated]) await expect(card(page, id)).toBeVisible();
    await expect(page.locator(`[data-po="${po.received}"]`)).toHaveCount(0);
    await expect(page.getByTestId('board-group-received')).toHaveCount(0);

    // The approved order: the summary, the next truck, late, now, later, without a date, an invoice without an order.
    const order = ['board-summary', 'board-next', 'board-group-late', 'board-group-now', 'board-group-later', 'board-group-undated', 'board-no-po'];
    const shown = await page.getByTestId('receiving-board').locator('[data-testid^="board-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
    const parts = shown.filter((id) => order.includes(id));
    expect(parts).toEqual(order.filter((id) => parts.includes(id)));
    expect(parts[0]).toBe('board-summary');
    expect(parts.at(-1)).toBe('board-no-po');

    // The dot moved from "קבלות" to "היום", and says so to a screen reader too.
    await expect(barDot(page, '/dashboard')).toHaveCount(1, { timeout: 30_000 });
    await expect(barDot(page, '/dashboard/receiving')).toHaveCount(0);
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
    for (const state of await page.getByTestId('receiving-po-card').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))) {
      expect(['received', 'receivedPartial']).toContain(state);
    }
    await expect(page.locator('main')).not.toContainText('₪');
    expect(await axeSerious(page)).toEqual([]);

    await card(page, po.received).tap();
    await page.waitForURL(new RegExp(`receipt=${po.received}`));
    await expect(page.getByTestId('receipt-view')).toContainText(ovHe.board.receipt.readOnly);
    await page.getByRole('link', { name: ovHe.board.receipts.back }).tap();
    await page.waitForURL(/\/dashboard\/receiving$/);
    await expect(h1).toHaveText(navHe.bar.receipts);
    await context.close();
  });

  test('a branch with nothing today: both tabs say so, and "קבלות" leads to today’s deliveries', async ({ browser, baseURL }) => {
    test.setTimeout(150_000);
    const { context, page } = await receiverPhone(browser, baseURL!, SECOND_BRANCH);
    await expect(page.getByTestId('board-empty')).toBeVisible();
    await expect(page.getByTestId('board-no-po')).toBeVisible();
    await expect(barDot(page, '/dashboard')).toHaveCount(0);
    expect(await axeSerious(page)).toEqual([]);
    await page.goto('/dashboard/receiving');
    await expect(page.getByTestId('receipts-empty')).toContainText(ovHe.board.receipts.empty);
    expect(await axeSerious(page)).toEqual([]);
    await page.getByRole('link', { name: ovHe.board.receipts.toDeliveries }).tap();
    await page.waitForURL(/\/dashboard$/);
    await context.close();
  });

  test('the owner’s board is untouched: open and received deliveries on one page', async ({ browser, baseURL }) => {
    test.setTimeout(150_000);
    for (const opts of [PHONE, { viewport: { width: 1440, height: 900 } }]) {
      const context = await browser.newContext({ ...opts, baseURL, storageState: OWNER_STATE });
      const page = await context.newPage();
      await page.goto('/dashboard/receiving');
      await expect(page.locator('main h1')).toHaveText('קבלת סחורה');
      for (const id of Object.values(po)) await expect(card(page, id)).toBeVisible();
      await expect(page.getByTestId('board-group-received').locator(`[data-po="${po.received}"]`)).toHaveCount(1);
      await expect(page.getByTestId('receipts-list')).toHaveCount(0);
      await context.close();
    }
  });
});

test.describe('"היום" without a connection (item 20)', () => {
  test('a receiver’s "היום" and "קבלות" open from the phone’s own copy, which holds no amounts', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    for (const path of ['/dashboard', '/dashboard/receiving', `/dashboard/receiving/${po.today}`]) {
      await expect.poll(() => keptPaths(page), { timeout: 40_000, message: path }).toContain(path);
    }
    const copy = await kept(page);
    expect(copy.stamp).toBe(`${userId}:${mainId}:receiver`);
    for (const [path, html] of Object.entries(copy.pages)) {
      expect(html, `${path}: no ₪`).not.toContain('₪');
      expect(html, `${path}: no price`).not.toMatch(/(unitPriceExpected|totalEstimated)\\?"\s*:\s*\\?"?\d/);
    }
    await context.setOffline(true);
    await page.goto('/dashboard');
    await expect(page.locator('main h1')).toHaveText(ovHe.homeTitle.receiver);
    await expect(card(page, po.today)).toBeVisible();
    await expect(page.getByRole('heading', OFFLINE_PAGE)).toHaveCount(0);
    await page.goto('/dashboard/receiving');
    await expect(page.locator('main h1')).toHaveText(navHe.bar.receipts);
    await expect(card(page, po.received)).toBeVisible();
    await context.close();
  });

  test('changing branch takes the first branch’s copy off the phone', async ({ browser, baseURL }) => {
    test.setTimeout(240_000);
    const { context, page } = await receiverPhone(browser, baseURL!);
    await expect.poll(() => keptPaths(page), { timeout: 40_000 }).toContain(`/dashboard/receiving/${po.today}`);
    expect((await kept(page)).stamp).toBe(`${userId}:${mainId}:receiver`);

    await toBranch(page, SECOND_BRANCH);
    await expect(page.getByTestId('board-empty')).toBeVisible();
    await expect.poll(async () => (await kept(page)).stamp, { timeout: 40_000 }).toBe(`${userId}:${secondId}:receiver`);
    await expect.poll(() => keptPaths(page), { timeout: 40_000 }).toEqual(expect.arrayContaining(['/dashboard', '/dashboard/receiving']));
    for (const [path, html] of Object.entries((await kept(page)).pages)) {
      for (const id of Object.values(po)) expect(html, `${path} names nothing of the first branch`).not.toContain(id);
    }

    await context.setOffline(true);
    await page.goto('/dashboard');
    await expect(page.getByTestId('board-empty')).toBeVisible();
    // A delivery of the first branch, kept a moment ago, is not there any more.
    await page.goto(`/dashboard/receiving/${po.today}`);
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
    await context.setOffline(true);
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

    // The field rests on the bar wherever the page is scrolled, with its button in reach…
    const bar = (await page.getByTestId('bottom-bar').boundingBox())!;
    const answers = ['leakChange', 'priceRaise', 'waitingForMe'] as const;
    for (const [i, k] of answers.entries()) {
      await page.getByTestId(`ask-suggestion-${k}`).tap();
      await expect(page.getByTestId('ask-answer')).toHaveCount(i + 2);
      await expect(page.getByTestId('ask-answer').last()).not.toContainText(askHe.thinking);
    }
    for (const at of ['top', 'end'] as const) {
      await page.evaluate((to) => window.scrollTo(0, to === 'top' ? 0 : document.documentElement.scrollHeight), at);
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
