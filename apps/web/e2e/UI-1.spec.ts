import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { he as sHe } from '../lib/i18n/messages/settings/he';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql } from './helpers';

/**
 * UI-1 · small repairs (adjustments 1, 8, 11 and 13 of the screens' polish, approved 02.01.2027), measured as a person
 * sees them, so a later change cannot bring the old form back:
 *   1  · the decision bar of the approvals desk and of one invoice: every button stands inside the window, under the
 *        edges of what is decided; the two decisions are side by side; the bar is no taller than approved (owner 97,
 *        manager 149 on a phone and 103 on a tablet; they were 171 and 223, and a tablet cut 10 px off each side),
 *        and 28 more since UI-13 for the line above the buttons that says on which item they act;
 *   8  · the home: every verb is one line, and the sums keep one column; the suppliers' cards: the buttons in one corner
 *        of every card, and mail, WhatsApp and call as tall as a finger;
 *   11 · a supplier's purchases by month run the way the leak's months do: the newest month on the same side;
 *   13 · settings: "התראות" is in the list and marked while it is open; a rule at its default has no tag, and the
 *        controls have one width.
 *
 * Fixture (`rule_id 'e2e-UI-1'`, invoices `UI1E-*`, one supplier `UI1E …`, one open stock count when there is none),
 * created and removed here. Roles sign in once each with the seeded password (the shared sign-in budget, helpers.ts).
 */

const DESK = { width: 1440, height: 900 };
const TABLET = { width: 820, height: 1180 };
const PHONE = { width: 390, height: 844 };
const TAG = 'e2e-UI-1';
const LONG_SUPPLIER = 'UI1E משק הגליל והגולן לירקות, פירות ועשבי תיבול טריים בע״מ';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';

test.use({ storageState: OWNER_STATE, viewport: DESK });

type Role = 'owner' | 'manager' | 'bookkeeper' | 'receiver' | 'chef';
type Decider = 'owner' | 'manager';
interface Fx {
  inv: Record<Decider | 'big', string>;
  gap: Record<Decider | 'big', string>;
  /** The supplier with the most checked invoices: its page draws the purchases by month. */
  buys: string;
}
let fx: Fx;

type Sql = ReturnType<typeof e2eSql>;

/** Everything the fixture made, and what a press wrote, in FK order. */
async function cleanup(sql: Sql) {
  const gaps = sql`select id from discrepancies where rule_id = ${TAG}`;
  const invoices = sql`select id from invoices where invoice_number like 'UI1E-%'`;
  await sql`delete from recovery_events where claim_id in (
    select id from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices}))`;
  await sql`delete from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices})`;
  await sql`delete from notifications_outbox where related_entity_id in (${gaps})`;
  await sql`delete from activity_events where entity_id in (${gaps})`;
  await sql`delete from audit_log where entity_id in (${gaps})`;
  await sql`delete from discrepancies where rule_id = ${TAG}`;
  await sql`delete from match_runs where invoice_id in (${invoices})`;
  await sql`delete from invoice_lines where invoice_id in (${invoices})`;
  await sql`delete from invoices where invoice_number like 'UI1E-%'`;
  await sql`delete from inventory_counts where notes = ${TAG}`;
  await sql`delete from suppliers where name = ${LONG_SUPPLIER}`;
}

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    await cleanup(sql); // a crashed run's leftovers
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const rid = r!.id;
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${rid} order by name limit 1`;
    const gap = async (n: string, role: Decider, severity: 'block' | 'warn', delta: number) => {
      const [inv] = await sql<{ id: string }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, total_incl_vat, status, source)
        values (${rid}, ${sup!.id}, ${n}, now() - interval '3 days', now() + interval '20 days', ${delta * 2}, ${Math.round(delta * 236) / 100}, 'matched', 'manual')
        returning id`;
      const [line] = await sql<{ id: string }[]>`
        insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
        values (${inv!.id}, 'קמח לבן', 10, 'שק', ${delta / 5}, ${delta * 2}) returning id`;
      const [run] = await sql<{ id: string }[]>`
        insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
        values (${rid}, ${inv!.id}, 'major', 0) returning id`;
      const [d] = await sql<{ id: string }[]>`
        insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value,
          tolerance_used, requires_role, resolution_status, invoice_line_id, rule_id)
        values (${run!.id}, ${rid}, 'PRICE_HIGHER', ${severity}, ${delta}, ${delta / 10}, ${delta / 5}, 'price: ±2% or ₪5',
          ${role}, 'open', ${line!.id}, ${TAG})
        returning id`;
      return { inv: inv!.id, gap: d!.id };
    };
    const owner = await gap('UI1E-O', 'owner', 'block', 1284.5);
    const manager = await gap('UI1E-M', 'manager', 'warn', 104.8);
    const big = await gap('UI1E-BIG', 'manager', 'warn', 1234567.89);
    await sql`
      insert into suppliers (restaurant_id, name, business_id, contact_email, contact_whatsapp, payment_terms, delivery_schedule)
      values (${rid}, ${LONG_SUPPLIER}, '514200119', 'orders.and.deliveries@galil-golan-produce.test', '+972521110119', 'שוטף + 90',
        ${sql.json({ sun: ['06:30'], mon: ['06:30'], tue: ['06:30'], wed: ['06:30'], thu: ['06:30'] })})`;
    // The manager's home names an open count ("להמשך הספירה"); a restaurant has one open count at most.
    await sql`
      with c as (
        insert into inventory_counts (restaurant_id, count_date, status, notes)
        select ${rid}, (now() at time zone 'Asia/Jerusalem')::date, 'draft', ${TAG}
        where not exists (select 1 from inventory_counts where restaurant_id = ${rid} and status = 'draft')
        returning id, restaurant_id)
      insert into inventory_count_lines (restaurant_id, count_id, product_id, storage_area, unit)
      select c.restaurant_id, c.id, p.id, 'dry', coalesce(p.default_unit, 'יח׳')
      from c, lateral (select id, default_unit from products where restaurant_id = c.restaurant_id order by canonical_name limit 5) p`;
    const [buys] = await sql<{ id: string }[]>`
      select i.supplier_id as id from invoices i join match_runs m on m.invoice_id = i.id
      where i.restaurant_id = ${rid} and i.supplier_id is not null and i.invoice_number not like 'UI1E-%'
      group by i.supplier_id
      order by count(distinct date_trunc('month', i.invoice_date)) desc, count(*) desc limit 1`;
    fx = {
      inv: { owner: owner.inv, manager: manager.inv, big: big.inv },
      gap: { owner: owner.gap, manager: manager.gap, big: big.gap },
      buys: buys!.id,
    };
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await cleanup(sql);
  } finally {
    await sql.end();
  }
});

/* ───────────────────────────── helpers ───────────────────────────── */

async function setCookies(context: BrowserContext, lang: 'he' | 'en') {
  const url = test.info().project.use.baseURL!;
  await context.addCookies([
    { name: 'rm_locale', value: lang, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
const states = new Map<Role, StorageState>();
async function stateFor(browser: Browser, role: Role): Promise<StorageState | string> {
  if (role === 'owner') return OWNER_STATE;
  const known = states.get(role);
  if (known) return known;
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL!, storageState: { cookies: [], origins: [] } });
  try {
    const csrf = (await (await ctx.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
    const res = await ctx.request.post('/api/auth/callback/credentials', {
      form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
      maxRedirects: 0,
    });
    expect(res.status(), `password sign-in for ${role}`).toBeLessThan(400);
    const state = await ctx.storageState();
    states.set(role, state);
    return state;
  } finally {
    await ctx.close();
  }
}

/** Runs `drive` on a fresh page of `role`; below 1024 px the page is a phone's or a tablet's: it has touch. */
async function as(browser: Browser, role: Role, viewport: { width: number; height: number }, drive: (page: Page) => Promise<void>, lang: 'he' | 'en' = 'he') {
  const touch = viewport.width < 1024;
  const ctx = await browser.newContext({
    baseURL: test.info().project.use.baseURL!,
    viewport,
    hasTouch: touch,
    isMobile: touch,
    storageState: await stateFor(browser, role),
  });
  try {
    await setCookies(ctx, lang);
    await drive(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

async function box(l: Locator) {
  const b = await l.boundingBox();
  expect(b, 'rendered').not.toBeNull();
  return { ...b!, right: b!.x + b!.width, bottom: b!.y + b!.height };
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/* ───────────────────────────── 1 · the decision bar ───────────────────────────── */

const FACES = {
  desk: (role: Decider | 'big') => `/dashboard/approvals?sel=${fx.gap[role]}`,
  landing: (role: Decider | 'big') => `/dashboard/approvals/${fx.inv[role]}`,
} as const;

/** The gap's bar, with its decisions, once the page answers a press. */
async function openBar(page: Page, face: keyof typeof FACES, which: Decider | 'big') {
  await page.goto(FACES[face](which));
  const bar = page.getByTestId('decision-bar');
  await expect(bar.getByTestId('decide-approve')).toBeVisible();
  await expect(page.getByTestId('approval-evidence')).toHaveAttribute('data-id', fx.gap[which]);
  await expect
    .poll(() => bar.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactFiber'))), { message: 'hydrated' })
    .toBe(true);
  await page.waitForTimeout(400); // a press is answered once in 350 ms
  return bar;
}
/** Every button of the bar stands between the edges of what is decided (so inside the page's margins, and the window). */
async function insideTheColumn(page: Page, bar: Locator, where: string) {
  const column = await box(page.getByTestId('approval-evidence'));
  const buttons = await bar.locator('button:visible, a[href]:visible').all();
  expect(buttons.length, where).toBeGreaterThanOrEqual(2);
  for (const button of buttons) {
    const b = await box(button);
    const which = `${where} · ${(await button.textContent())?.trim()}`;
    expect(b.x, which).toBeGreaterThanOrEqual(column.x - 1);
    expect(b.right, which).toBeLessThanOrEqual(column.right + 1);
    expect(b.height, which).toBeGreaterThanOrEqual(44);
  }
  expect(await sideways(page), where).toBe(0);
}

/** UI-13: one line above the buttons, the item they act on (20 px, and 8 under it). */
const ITEM_LINE = 28;
/** At most, in px: the two decisions in one row, and a manager's pass-on beside them (a tablet) or under them (a phone). */
const TALLEST: Record<Decider, Record<number, number>> = {
  owner: { [PHONE.width]: 98 + ITEM_LINE, [TABLET.width]: 104 + ITEM_LINE },
  manager: { [PHONE.width]: 150 + ITEM_LINE, [TABLET.width]: 104 + ITEM_LINE },
};

for (const role of ['owner', 'manager'] as const) {
  for (const viewport of [PHONE, TABLET]) {
    test(`1 · the decision bar, ${role}, ${viewport.width}: inside the page, side by side, no taller than approved`, async ({ browser }) => {
      await as(browser, role, viewport, async (page) => {
        for (const face of ['desk', 'landing'] as const) {
          const bar = await openBar(page, face, role);
          await insideTheColumn(page, bar, face);
          const [claim, pay] = [await box(bar.getByTestId('decide-approve')), await box(bar.getByTestId('decide-reject'))];
          expect(Math.abs(claim.y - pay.y), `${face}: one row`).toBeLessThanOrEqual(1);
          expect(claim.x, `${face}: the claim first`).toBeGreaterThanOrEqual(pay.right);
          for (const b of [claim, pay]) expect(Math.round(b.height), `${face}: as high as the invoice screen's`).toBe(48);
          expect((await box(bar)).height, `${face}: the bar`).toBeLessThanOrEqual(TALLEST[role][viewport.width]!);
          // Paying is never the filled button: it keeps the surface's own background.
          const fill = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
          expect(await fill(bar.getByTestId('decide-reject')), face).toBe(await fill(bar));
        }
      });
    });
  }
}

test('1 · the longest sum: both decisions stay whole, inside the page, on a phone and a tablet', async ({ browser }) => {
  for (const viewport of [PHONE, TABLET]) {
    await as(browser, 'manager', viewport, async (page) => {
      for (const face of ['desk', 'landing'] as const) {
        const bar = await openBar(page, face, 'big');
        await insideTheColumn(page, bar, `${viewport.width} · ${face}`);
        for (const id of ['decide-approve', 'decide-reject']) {
          const whole = await bar.getByTestId(id).evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
          expect(whole, `${viewport.width} · ${face} · ${id}: its words fit`).toBe(true);
        }
      }
    });
  }
});

test('1 · a finger on the outer edge of each decision is answered, and the undo brings the gap back', async ({ browser }) => {
  for (const [role, viewport] of [['owner', TABLET], ['manager', PHONE]] as const) {
    await as(browser, role, viewport, async (page) => {
      const bar = await openBar(page, 'landing', role);
      const pay = bar.getByTestId('decide-reject');
      // A point outside the window takes no press: it fails here at once.
      await pay.tap({ position: { x: 3, y: 24 }, timeout: 10_000 });
      await expect(page.locator('[data-reason-chip]').first(), role).toBeVisible();
      await page.getByTestId('reasons-back').tap();
      const claim = bar.getByTestId('decide-approve');
      await expect(claim).toBeVisible();
      await page.waitForTimeout(400);
      await claim.tap({ position: { x: (await box(claim)).width - 3, y: 24 }, timeout: 10_000 });
      const undo = page.getByTestId('approvals-undo-button');
      await expect(undo, role).toBeVisible();
      expect((await box(undo)).height).toBeGreaterThanOrEqual(44);
      await undo.tap();
      await expect(claim, `${role}: the gap is open again`).toBeVisible();
      await expect(page.getByTestId('approval-evidence')).toHaveAttribute('data-id', fx.gap[role]);
    });
  }
});

test('1 · one invoice at 1440: the bar is as wide as the column above it', async ({ browser }) => {
  for (const role of ['owner', 'manager'] as const) {
    await as(browser, role, DESK, async (page) => {
      const bar = await box(await openBar(page, 'landing', role));
      const column = await box(page.getByTestId('approval-evidence'));
      expect(Math.abs(bar.x - column.x), role).toBeLessThanOrEqual(1);
      expect(Math.abs(bar.right - column.right), role).toBeLessThanOrEqual(1);
    });
  }
});

/* ───────────────────────────── 8 · buttons that broke or jumped ───────────────────────────── */

/** Each row in sight: the lines of its verb, and the edges of its sum's column. */
const needRows = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-needs-row]')]
      .filter((li) => li.getBoundingClientRect().height > 0 && !li.closest('[inert]'))
      .map((li) => {
        const value = li.querySelector<HTMLElement>('[data-testid$="-value"]')!;
        const words = [...value.parentElement!.lastElementChild!.querySelectorAll('span')].at(-1)!.firstChild!;
        const range = document.createRange();
        range.selectNodeContents(words);
        const v = value.getBoundingClientRect();
        return {
          verb: words.textContent ?? '',
          lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
          left: Math.round(v.left),
          right: Math.round(v.right),
          sum: value.textContent ?? '',
        };
      }),
  );

test('8 · home: every verb is one line, and the sums of every row stand in one column', async ({ browser }) => {
  for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
    for (const viewport of [DESK, TABLET, PHONE]) {
      for (const lang of ['he', 'en'] as const) {
        await as(
          browser,
          role,
          viewport,
          async (page) => {
            const where = `${role} · ${viewport.width} · ${lang}`;
            await page.goto('/dashboard');
            await expect(page.locator('[data-needs-row]').first()).toBeVisible();
            const more = page.getByTestId('needs-you-more').getByRole('button');
            if (await more.count()) {
              await more.click();
              await expect(page.getByTestId('needs-you-more')).toHaveAttribute('data-open', 'true');
              await page.waitForTimeout(400);
            }
            const rows = await needRows(page);
            expect(rows.length, where).toBeGreaterThan(0);
            expect(rows.filter((r) => r.lines !== 1).map((r) => r.verb), `${where}: verbs on more than one line`).toEqual([]);
            expect(new Set(rows.map((r) => `${r.left}…${r.right}`)).size, `${where}: one column of sums`).toBe(1);
            expect(rows[0]!.right - rows[0]!.left, `${where}: the column's width`).toBe(112);
            if (role === 'manager' && lang === 'he') expect(rows.map((r) => r.verb), where).toContain('להמשך הספירה');
            expect(await sideways(page), where).toBe(0);
          },
          lang,
        );
      }
    }
  }
});

test('8 · suppliers: the buttons stand in one corner of every card, and a finger reaches mail, WhatsApp and call', async ({ browser }) => {
  for (const role of ['owner', 'bookkeeper'] as const) {
    for (const viewport of [DESK, TABLET, PHONE]) {
      await as(browser, role, viewport, async (page) => {
        const where = `${role} · ${viewport.width}`;
        await page.goto('/dashboard/suppliers?view=manage');
        await expect(page.getByRole('article').filter({ hasText: LONG_SUPPLIER })).toBeVisible();
        const cards = await page.getByRole('article').evaluateAll((els) =>
          els.map((card) => {
            const c = card.getBoundingClientRect();
            const buttons = [...card.querySelectorAll('a[href^="/dashboard/suppliers/"]')].at(-1)!.parentElement!.getBoundingClientRect();
            return {
              // The corner at the end of the card; on a phone the buttons start a row of their own at its foot.
              corner: `${Math.round(buttons.left - c.left)} from the left, ${Math.round(buttons.top - c.top)} from the top`,
              foot: `${Math.round(c.right - buttons.right)} from the right, ${Math.round(c.bottom - buttons.bottom)} from the foot`,
              contact: [...card.querySelectorAll('a[href^="mailto:"], a[href*="wa.me/"], a[href^="tel:"]')].map((a) => {
                const r = a.getBoundingClientRect();
                return { a: a.textContent, w: Math.round(r.width), h: Math.round(r.height) };
              }),
            };
          }),
        );
        expect(cards.length, where).toBeGreaterThan(5);
        const corners = cards.map((c) => (viewport.width < 640 ? c.foot : c.corner));
        expect([...new Set(corners)], `${where}: one corner in every card`).toHaveLength(1);
        if (viewport.width < 1024) {
          const contact = cards.flatMap((c) => c.contact);
          expect(contact.length, where).toBeGreaterThan(10);
          expect(contact.filter((a) => a.w < 44 || a.h < 44), `${where}: under a finger`).toEqual([]);
        }
        expect(await sideways(page), where).toBe(0);
      });
    }
  }
});

/* ───────────────────────────── 11 · both month charts run one way ───────────────────────────── */

test("11 · a supplier's purchases by month and the leak's months run the same way, in text of 12 px at least", async ({ browser }) => {
  for (const viewport of [DESK, PHONE]) {
    await as(browser, 'owner', viewport, async (page) => {
      await page.goto('/dashboard/leaks?p=last_month');
      const strip = page.getByTestId('leak-strip-month');
      await expect(strip.first()).toBeVisible();
      const monthsOf = (l: Locator) =>
        l.evaluateAll((els) =>
          els.map((el) => ({ month: (el as HTMLElement).dataset.month!, x: el.getBoundingClientRect().left })).sort((a, b) => a.month.localeCompare(b.month)),
        );
      const leak = await monthsOf(strip);

      await page.goto(`/dashboard/suppliers/${fx.buys}`);
      const months = page.getByTestId('spend-bars').locator('li[data-month]');
      await expect(months.first()).toBeVisible();
      const buys = await monthsOf(months);
      expect(buys.length, 'the demo bought in more than one month').toBeGreaterThan(1);
      const way = (m: { x: number }[]) => m.slice(1).map((v, i) => Math.sign(v.x - m[i]!.x));
      expect(new Set(way(leak)), 'the leak').toEqual(new Set([1]));
      expect(new Set(way(buys)), 'the purchases').toEqual(new Set(way(leak)));
      const sizes = await page.getByTestId('spend-bars').evaluate((ol) =>
        [...ol.querySelectorAll('*')].filter((e) => e.childElementCount === 0 && e.textContent?.trim()).map((e) => parseFloat(getComputedStyle(e).fontSize)),
      );
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(12);
      expect(await sideways(page)).toBe(0);
    });
  }
});

/* ───────────────────────────── 13 · settings ───────────────────────────── */

test('13 · settings: "התראות" is in the list, marked while it is open, and the search finds it', async ({ browser }) => {
  for (const [role, viewport] of [['owner', DESK], ['receiver', PHONE]] as const) {
    await as(browser, role, viewport, async (page) => {
      await page.goto('/dashboard/settings');
      const nav = page.getByRole('navigation', { name: sHe.frame.sectionsAria });
      const entry = nav.getByRole('link', { name: 'התראות', exact: true });
      await expect(entry, `${role}: in the list`).toBeVisible();
      await entry.click();
      await expect(page).toHaveURL(/\/dashboard\/settings\/notifications$/);
      await expect(nav.locator('[aria-current="page"]'), role).toHaveText('התראות');
      const search = page.getByRole('searchbox', { name: sHe.frame.searchAria });
      const results = page.getByRole('region', { name: sHe.frame.resultsAria });
      // A result has its section beside it; the one that is its section says the name once.
      await search.fill(sHe.display.textTitle);
      await expect(results.getByRole('link', { name: `${sHe.display.textTitle} ${sHe.areas.display.title}`, exact: true }), role).toBeVisible();
      await search.fill('וואטסאפ');
      const found = results.getByRole('link', { name: 'התראות', exact: true });
      await expect(found, role).toHaveAttribute('href', '/dashboard/settings/notifications#notifications-list');
      await found.click();
      await expect(page.locator('[data-setting-row="notifications-list"]')).toBeFocused();
    });
  }
});

test('13 · the rules: controls of one width, and a tag only on a changed field', async ({ browser }) => {
  const sql = e2eSql();
  const [restaurant] = await sql<{ id: string; settings: Record<string, unknown> }[]>`
    select id, settings from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
  try {
    // Every rule at its default, but one.
    await sql`update restaurants set settings = jsonb_set(settings - 'tolerances' - 'approvalThresholds', '{tolerances}', '{"pricePercent": 0.07}'::jsonb)
      where id = ${restaurant!.id}`;
    for (const viewport of [DESK, TABLET, PHONE]) {
      await as(browser, 'owner', viewport, async (page) => {
        const where = String(viewport.width);
        await page.goto('/dashboard/settings?s=rules');
        await expect(page.locator('#set-pricePercent')).toHaveValue('7');
        const widths = await page.locator('[data-number-field] > [role="group"]').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
        expect(widths.length, where).toBeGreaterThan(10);
        expect([...new Set(widths)], `${where}: one width`).toHaveLength(1);
        // The rows of the fields only: under them the history may say the same word, for the value before a change.
        const fields = page.locator('[data-setting-row]');
        await expect(fields.getByText(sHe.thresholds.default, { exact: true }), `${where}: nothing at its default is tagged`).toHaveCount(0);
        await expect(fields.getByText(sHe.thresholds.custom, { exact: true }), `${where}: the changed field is`).toHaveCount(1);
        await expect(page.locator('#pricePercent').getByText(sHe.thresholds.custom, { exact: true })).toBeVisible();
        expect(await sideways(page), where).toBe(0);
      });
    }
  } finally {
    await sql`update restaurants set settings = ${sql.json(restaurant!.settings as never)} where id = ${restaurant!.id}`;
    await sql.end();
  }
});
