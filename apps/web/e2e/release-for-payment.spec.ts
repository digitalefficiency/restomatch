import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/**
 * Owner decision 01.01.2027 · the two invoices the pay run always held, released for payment: one that came
 * without an order (the decision on its gap: desk, phone card, invoice screen) and a consolidated one (the end
 * of its notes panel). On a desktop and on a phone, by the owner and by management, with axe on both.
 * The invoices without an order are made here (supplier `PAYREL ספק`) and removed; the consolidated ones are
 * the seed's BR-R (everything fits) and GD-M (₪36.00 over), left as they were.
 */
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = 'e2e/__screenshots__/release-for-payment';
const SHOOT = !!process.env.RELEASE_SHOTS;
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SUPPLIER = 'PAYREL ספק';

test.use({ storageState: OWNER_STATE, viewport: DESK });

type Sql = ReturnType<typeof e2eSql>;
const withSql = async <T>(fn: (sql: Sql) => Promise<T>): Promise<T> => {
  const sql = e2eSql();
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
};

async function cleanup(sql: Sql) {
  const sup = sql`select id from suppliers where name = ${SUPPLIER}`;
  const inv = sql`select id from invoices where supplier_id in (${sup})`;
  const runs = sql`select id from match_runs where invoice_id in (${inv})`;
  await sql`delete from activity_events where entity_id in (select id from discrepancies where match_run_id in (${runs}))`;
  await sql`delete from audit_log where entity_id in (select id from discrepancies where match_run_id in (${runs}))`;
  await sql`delete from match_runs where invoice_id in (${inv})`;
  await sql`delete from invoices where supplier_id in (${sup})`;
  await sql`delete from suppliers where name = ${SUPPLIER}`;
  await sql`delete from audit_log where action in ('consolidated.released', 'consolidated.release_undone')`;
}

type Arrival = 'DESK' | 'SCREEN' | 'PHONE' | 'LARGE';
const arrivals = {} as Record<Arrival, { id: string; gap: string }>;
let fits: string;
let over: string;

test.beforeAll(() =>
  withSql(async (sql) => {
    await cleanup(sql);
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const [s] = await sql<{ id: string }[]>`insert into suppliers (restaurant_id, name) values (${r!.id}, ${SUPPLIER}) returning id`;
    for (const [key, excl] of [['DESK', 500], ['SCREEN', 500], ['PHONE', 500], ['LARGE', 6000]] as const) {
      const [inv] = await sql<{ id: string }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
        values (${r!.id}, ${s!.id}, ${`PAYREL-${key}`}, current_date, ${excl}, ${excl * 0.18}, ${excl * 1.18}, 'disputed', 'photo') returning id`;
      await sql`insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total) values (${inv!.id}, 'תיקון מקרר', 1, 'יח׳', ${excl}, ${excl})`;
      const [run] = await sql<{ id: string }[]>`
        insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount) values (${r!.id}, ${inv!.id}, 'major', ${excl * 1.18}) returning id`;
      // The row as the matching engine writes it, routed as the approval engine routes it.
      const [gap] = await sql<{ id: string }[]>`
        insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, rule_id)
        values (${run!.id}, ${r!.id}, 'UNORDERED_ARRIVAL', 'block', ${excl * 1.18}, 'owner', ${key === 'LARGE' ? 'large-invoice-without-po' : 'severity-block'}) returning id`;
      arrivals[key] = { id: inv!.id, gap: gap!.id };
    }
    const seeded = async (prefix: string) => {
      const [row] = await sql<{ id: string }[]>`
        select id from invoices where restaurant_id = ${r!.id} and invoice_number like ${`${prefix}-%`} and status = 'parsed'
          and ocr_payload -> 'raw' ->> 'kind' = 'consolidated' order by invoice_date desc limit 1`;
      if (!row) throw new Error(`no open ${prefix} invoice in the seed`);
      return row.id;
    };
    fits = await seeded('BR-R');
    over = await seeded('GD-M');
  }),
);
test.afterAll(() => withSql(cleanup));

async function as(browser: Browser, role: string, viewport: { width: number; height: number }, drive: (page: Page) => Promise<void>) {
  const phone = viewport.width < 768;
  const ctx = await browser.newContext({
    baseURL: test.info().project.use.baseURL!,
    viewport,
    hasTouch: phone,
    isMobile: phone,
    deviceScaleFactor: SHOOT ? 2 : 1,
    ...(role === 'owner' ? { storageState: OWNER_STATE } : {}),
  });
  try {
    const page = await ctx.newPage();
    if (role !== 'owner') {
      const { csrfToken } = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
      await page.request.post('/api/auth/callback/credentials', {
        form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken, callbackUrl: '/dashboard' },
        maxRedirects: 0,
      });
    }
    const errors = collectPageErrors(page);
    await drive(page);
    // The development server prints the refusal the branch strip (owner and bookkeeper only) already handles.
    expect(errors.filter((e) => !e.includes('chain matrix is owner / bookkeeper only'))).toEqual([]);
  } finally {
    await ctx.close();
  }
}

async function axe(page: Page, selector: string): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async (include) => {
    const w = window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const res = await w.axe.run({ include: [[include]] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  }, selector);
}
const shot = async (page: Page, name: string) => {
  if (SHOOT) await page.screenshot({ animations: 'disabled', path: `${SHOTS}/${name}.png` });
};
/** Loaded, and drawn by React: a press before that is nobody's, and a picture would change what it hydrates. */
const go = async (page: Page, url: string) => {
  await page.goto(url);
  await hydrated(page);
};
const hydrated = (page: Page) =>
  page.waitForFunction(() => {
    const el = [...document.querySelectorAll('#main-content button, #main-content a')].at(-1);
    return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps'));
  });
const statusOf = (gap: string) =>
  withSql(async (sql) => (await sql<{ s: string }[]>`select resolution_status as s from discrepancies where id = ${gap}`)[0]!.s);
const tall = async (page: Page, testId: string) => expect((await page.getByTestId(testId).first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
const undoInMessage = (page: Page) => page.getByRole('button', { name: 'בטלו', exact: true });

/* ───────────── an invoice without an order ───────────── */

/** At a person's pace: the invoice screen takes no second press within a second in the same place (decide/presses.ts). */
const press = async (button: Locator) => {
  await button.page().waitForTimeout(1_100);
  await button.click();
};

/** "שלמו כפי שחויב" → its three reasons → a reason; then the message takes it back, and the same again stands. */
async function payArrival(page: Page, key: Arrival, name: string) {
  const { gap } = arrivals[key];
  const main = page.locator('#main-content');
  const pay = main.getByTestId('decide-reject').filter({ visible: true });
  const reasons = main.getByTestId('waive-reasons').filter({ visible: true });
  await expect(pay).toHaveCount(1);
  await expect(pay).toContainText('שלמו כפי שחויב');
  await shot(page, `${name}-1-open`);
  await press(pay);
  await expect(reasons.locator('[data-reason-chip]')).toHaveText(['הוזמן בטלפון', 'שירות קבוע בלי הזמנה', 'אחר']);
  await expect(reasons).toContainText('590.00');
  expect(await axe(page, '[data-testid="waive-reasons"]')).toEqual([]);
  await shot(page, `${name}-2-reasons`);
  await press(reasons.getByText('הוזמן בטלפון', { exact: true }));
  await expect.poll(() => statusOf(gap)).toBe('rejected');
  await expect(undoInMessage(page).first()).toBeVisible();
  await shot(page, `${name}-3-done`);
  await press(undoInMessage(page).first());
  await expect.poll(() => statusOf(gap)).toBe('open');
  await expect(pay).toHaveCount(1);
  await press(pay);
  await press(reasons.getByText('שירות קבוע בלי הזמנה', { exact: true }));
  await expect.poll(() => statusOf(gap)).toBe('rejected');
}

test('without an order, at the desk: linked or paid as billed, by the owner', async ({ browser }) => {
  await as(browser, 'owner', DESK, async (page) => {
    await go(page, `/dashboard/approvals?invoice=${arrivals.DESK.id}&lang=he`);
    await expect(page.locator('#main-content').getByTestId('decide-link').filter({ visible: true })).toHaveCount(1);
    await payArrival(page, 'DESK', 'arrival-desk-1440');
  });
});

test('without an order, on the invoice screen: management pays it under the limit, and its story says why', async ({ browser }) => {
  await as(browser, 'manager', DESK, async (page) => {
    await go(page, `/dashboard/invoices/${arrivals.SCREEN.id}?lang=he`);
    // The screen's first paint is the phone's layout, at a desk too: a press lands once the desk's own stands.
    await expect.poll(() => page.evaluate(() => document.querySelector<HTMLElement>('[data-layout]')?.dataset.layout !== 'phone')).toBe(true);
    await page.waitForTimeout(400); // the dock takes no tap for its first 350 ms
    await payArrival(page, 'SCREEN', 'arrival-screen-1440');
    await page.reload();
      await hydrated(page);
    await expect(page.locator('#main-content')).toContainText('שירות קבוע בלי הזמנה');
  });
});

test('without an order, on a phone: the card, and above the limit management reads who decides', async ({ browser }) => {
  await as(browser, 'manager', PHONE, async (page) => {
    await go(page, `/dashboard/approvals/${arrivals.PHONE.id}?lang=he`);
    await tall(page, 'decide-reject');
    // Management's own, said once: the headline counts it, and the line names both roles.
    await expect(page.locator('#main-content')).toContainText('פער אחד אצלכם.');
    await expect(page.locator('#main-content').getByTestId('desk-who-line')).toContainText('אצל הבעלים או הניהול');
    await payArrival(page, 'PHONE', 'arrival-card-390');
    await go(page, `/dashboard/approvals/${arrivals.LARGE.id}?lang=he`);
    const main = page.locator('#main-content');
    await expect(main).toContainText('בעלים');
    await expect(main.getByTestId('decide-reject')).toHaveCount(0);
    await expect(main).toContainText('אין פער שמחכה לכם.');
    await expect(main.getByTestId('desk-who-line')).toHaveText(/אצל הבעלים מהיום/);
    await shot(page, 'arrival-large-manager-390');
    const res = await page.request.post('/api/trpc/approvals.reject', { data: { json: { discrepancyId: arrivals.LARGE.gap, reason: 'הוזמן בטלפון', reasonCode: 'ordered_by_phone' } } });
    expect(res.status()).toBe(403);
    expect(await statusOf(arrivals.LARGE.gap)).toBe('open');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width + 1);
  });
});

/* ───────────── a consolidated invoice ───────────── */

const release = (page: Page) => page.locator('#main-content').getByTestId('consolidated-release');
const rowIn = (page: Page, id: string) => page.locator(`[data-testid="payrun-invoice"][data-invoice="${id}"]`);

for (const [size, viewport, role] of [['1440', DESK, 'owner'], ['390', PHONE, 'manager']] as const) {
  test(`consolidated, ${size}, ${role}: the pay run leads to it; everything fits: one press; taken back twice over`, async ({ browser }) => {
    await as(browser, role, viewport, async (page) => {
      await go(page, '/dashboard/approvals/pay-run?lang=he');
      const row = rowIn(page, fits);
      await expect(row).toContainText('מחכה לשחרור לתשלום.');
      await shot(page, `payrun-${size}`);
      await row.getByTestId('payrun-to-release').click();
      await expect(page).toHaveURL(new RegExp(`/dashboard/invoices/${fits}#consolidated-release$`));
      const block = release(page);
      await expect(block).toHaveAttribute('data-state', 'press');
      await tall(page, 'release-press');
      await expect(block.getByTestId('release-cost')).toHaveText(/^תשלמו ל.+₪.* כולל מע״מ\.$/);
      expect(await axe(page, '[data-testid="consolidated-release"]')).toEqual([]);
      await block.scrollIntoViewIfNeeded();
      await shot(page, `fits-${size}-1-open`);
      await block.getByTestId('release-press').click();
      await expect(block).toHaveAttribute('data-state', 'released');
      await expect(block.getByTestId('release-done')).toContainText(role === 'owner' ? 'בעלים' : 'ניהול');
      await shot(page, `fits-${size}-2-released`);
      await undoInMessage(page).first().click();
      await expect(block).toHaveAttribute('data-state', 'press');
      await block.getByTestId('release-press').click();
      await expect(block).toHaveAttribute('data-state', 'released');
      // Every place agrees: the pay run no longer waits for a release of it.
      const run = await page.context().newPage();
      await run.goto('/dashboard/approvals/pay-run?lang=he');
      await expect(run.getByTestId('payrun-to-release').first()).toBeVisible();
      await expect(rowIn(run, fits).getByTestId('payrun-to-release')).toHaveCount(0);
      await run.close();
      await page.reload();
      await hydrated(page);
      await expect(page.locator('#main-content')).toContainText('החשבונית שוחררה לתשלום');
      await block.getByTestId('release-undo').click();
      await expect(block).toHaveAttribute('data-state', 'press');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width + 1);
    });
  });

  test(`consolidated, ${size}, ${role}: a gap asks for a reason, and a change after the release holds it again`, async ({ browser }) => {
    await as(browser, role, viewport, async (page) => {
      await go(page, `/dashboard/invoices/${over}?lang=he`);
      const block = release(page);
      await expect(block).toHaveAttribute('data-state', 'ask');
      await tall(page, 'release-as-billed');
      await expect(block.getByTestId('release-cost')).toHaveText(/^תשלמו ל.+₪.* כולל מע״מ\.$/);
      await block.scrollIntoViewIfNeeded();
      await shot(page, `gap-${size}-1-open`);
      await block.getByTestId('release-as-billed').click();
      const chips = block.locator('[data-reason-chip]');
      await expect(chips.first()).toBeFocused();
      await expect(chips.last()).toHaveText('אחר');
      expect(await axe(page, '[data-testid="consolidated-release"]')).toEqual([]);
      await shot(page, `gap-${size}-2-reasons`);
      await page.keyboard.press('Escape');
      await expect(block.getByTestId('release-as-billed')).toBeFocused();
      await block.getByTestId('release-as-billed').click();
      await chips.last().click();
      await block.getByRole('textbox').fill('סוכם עם הספק');
      await block.getByRole('button', { name: 'שלמו כפי שחויב' }).click();
      await expect(block.getByTestId('release-done')).toContainText('סוכם עם הספק');
      await shot(page, `gap-${size}-3-released`);
      const add = (agorot: number) =>
        withSql((sql) => sql`update invoices set total_excl_vat = total_excl_vat + ${agorot / 100}, total_incl_vat = total_incl_vat + ${agorot / 100} where id = ${over}`);
      await add(100);
      try {
        await page.reload();
      await hydrated(page);
        await expect(block.getByTestId('release-changed')).toContainText('כבר לא תקף, כי משהו השתנה מאז.');
        await expect(block.getByTestId('release-as-billed')).toBeVisible();
        await block.scrollIntoViewIfNeeded();
        await shot(page, `gap-${size}-4-changed`);
      } finally {
        await add(-100);
      }
      await page.reload();
      await hydrated(page);
      await block.getByTestId('release-undo').click();
      await expect(block).toHaveAttribute('data-state', 'ask');
    });
  });
}

test('the bookkeeper reads who releases, and the server refuses them', async ({ browser }) => {
  await as(browser, 'bookkeeper', DESK, async (page) => {
    await go(page, `/dashboard/invoices/${over}?lang=he`);
    const block = release(page);
    await expect(block.getByTestId('release-who')).toHaveText('בעלים או ניהול משחררים לתשלום.');
    await expect(block.getByRole('button')).toHaveCount(0);
    await block.scrollIntoViewIfNeeded();
    await shot(page, 'gap-1440-bookkeeper');
    const res = await page.request.post('/api/trpc/consolidated.release', { data: { json: { invoiceId: over, seen: '0'.repeat(64), clientMutationId: 'payrel-book-1' } } });
    expect(res.status()).toBe(403);
    await go(page, '/dashboard/approvals/pay-run?lang=he');
    await expect(rowIn(page, over)).toContainText('מחכה לשחרור לתשלום.');
    await expect(page.getByTestId('payrun-to-release')).toHaveCount(0);
  });
});
