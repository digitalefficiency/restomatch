import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page, type Request, type Route } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql } from './helpers';

/**
 * INV-02 · the invoices list under the hand: the keyboard, the pointer, the focus, the sheet over a row and a month of
 * two pages (docs/ux/inv WORKPLAN, INV-02, acceptance 8, 9, 11, 12; SPEC §3.6, §3.7). What the list says is
 * INV-02.spec.ts. The owner's saved session, no sign-in of its own.
 *
 * Fixture (invoices `INV02K-*`, created and removed here), in three months that hold nothing else (checked in beforeAll):
 *   many · 60 invoices: the first seven wait for the owner, longest first, and the rest are clear, newest first;
 *   back, late · one invoice each, with one gap of the owner's. The last two tests decide these, and no seeded one.
 * On every page an uncaught error fails the test (`done`), and after each step the focus is where the test says, never on the body.
 */

const DESK = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
test.describe.configure({ timeout: 180_000 });

/* ───────────────────────────── fixture ───────────────────────────── */
const PREFIX = 'INV02K-';
/** Counted back from the day of the run, before the six months of INV-02.spec.ts. */
const MONTH = { many: -20, back: -21, late: -22 } as const;
const COUNT = 60;
/** The first rows of `many`, each with one gap of the owner's. */
const OWN = 7;
const PAGE_SIZE = 50;
type Sql = ReturnType<typeof e2eSql>;
interface Fx {
  /** The ids of month `many`, in the list's order. */
  many: string[];
  back: string;
  late: string;
}

/** Everything the fixture made, in FK order; the gaps are found through their invoices. */
async function cleanup(sql: Sql) {
  const invoices = sql`select id from invoices where invoice_number like ${`${PREFIX}%`}`;
  const gaps = sql`select d.id from discrepancies d join match_runs m on m.id = d.match_run_id where m.invoice_id in (${invoices})`;
  await sql`delete from recovery_events where claim_id in (
    select id from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices}))`;
  await sql`delete from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices})`;
  await sql`delete from notifications_outbox where related_entity_id in (${gaps})`;
  await sql`delete from activity_events where entity_id in (${gaps})`;
  await sql`delete from audit_log where entity_id in (${gaps})`;
  await sql`delete from discrepancies where id in (${gaps})`;
  await sql`delete from match_runs where invoice_id in (${invoices})`;
  await sql`delete from invoices where invoice_number like ${`${PREFIX}%`}`;
}

async function seed(sql: Sql): Promise<Fx> {
  await cleanup(sql); // a crashed run's leftovers
  const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
  // The longest name: on a phone the tallest rows, and they have to stand above the sheet.
  const [s] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${r!.id} order by length(name) desc, name limit 1`;
  /** `n` invoices of one month, 10 hours apart, the newest first; each has been matched. */
  const invoices = (month: number, n: number, name: (i: ReturnType<typeof sql>) => ReturnType<typeof sql>) => sql<{ id: string; run: string }[]>`
    with made as (
      insert into invoices (restaurant_id, supplier_id, invoice_number, created_at, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
      select ${r!.id}, ${s!.id}, ${PREFIX} || ${name(sql`i`)}, t.at, t.at, 100 + i, 18 * (100 + i) / 100.0, 118 * (100 + i) / 100.0, 'matched', 'manual'
      from generate_series(1, ${n}::int) i, lateral (select (date_trunc('month', now() at time zone 'Asia/Jerusalem')
        + make_interval(months => ${month}::int, days => 26, hours => 12 - 10 * i)) at time zone 'Asia/Jerusalem' as at) t
      returning id, invoice_number)
    , runs as (
      insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
      select ${r!.id}, id, 'clean', 0 from made returning id, invoice_id)
    select made.id, runs.id as run from made join runs on runs.invoice_id = made.id order by made.invoice_number`;
  const gap = (run: string, days: number) => sql`
    insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value,
      requires_role, resolution_status, rule_id, created_at)
    values (${run}, ${r!.id}, 'QTY_OVER', 'block', 40, 1, 2, 'owner', 'open', 'severity-block', now() - make_interval(days => ${days}::int))`;
  const many = await invoices(MONTH.many, COUNT, (i) => sql`lpad(${i}::text, 2, '0')`);
  for (let i = 0; i < OWN; i++) await gap(many[i]!.run, 2 * (OWN - i) + 1);
  const [back] = await invoices(MONTH.back, 1, () => sql`'BACK'`);
  const [late] = await invoices(MONTH.late, 1, () => sql`'LATE'`);
  for (const one of [back!, late!]) await gap(one.run, 5);
  return { many: many.map((x) => x.id), back: back!.id, late: late!.id };
}

/** What is not the fixture's in its months (the oracle that lets the tests state exact positions). */
async function strangers(sql: Sql): Promise<string[]> {
  const start = (n: number) => sql`(date_trunc('month', now() at time zone 'Asia/Jerusalem') + make_interval(months => ${n}::int)) at time zone 'Asia/Jerusalem'`;
  const rows = await sql<{ invoice_number: string | null }[]>`
    select i.invoice_number from invoices i join restaurants r on r.id = i.restaurant_id
    where r.name = ${DEMO_RESTAURANT_NAME} and coalesce(i.invoice_number, '') not like ${`${PREFIX}%`}
      and coalesce(i.invoice_date, i.created_at) >= ${start(MONTH.late)} and coalesce(i.invoice_date, i.created_at) < ${start(MONTH.many + 1)}`;
  return rows.map((x) => x.invoice_number ?? '(no number)');
}

/** The owner's decision on the fixture's own gap, as `approvals.decide()` writes it: the gap, and the audit row with the roles. */
async function decide(sql: Sql, invoiceId: string) {
  const [owner] = await sql<{ id: string }[]>`select id from users where email = 'owner@kfar-hazeitim.test'`;
  await sql`
    with decided as (
      update discrepancies set resolution_status = 'accepted', resolved_at = now(), resolved_by = ${owner!.id}
      where match_run_id in (select id from match_runs where invoice_id = ${invoiceId}) returning id, restaurant_id)
    insert into audit_log (restaurant_id, user_id, action, entity_type, entity_id, before, after)
    select restaurant_id, ${owner!.id}, 'discrepancy.approved', 'discrepancy', id, ${sql.json({ requiresRole: 'owner' })}, ${sql.json({ role: 'owner' })} from decided`;
}

let fx: Fx;
/** The month the rows were written in (year × 12 + month, Israel). */
let seededIn = 0;
const ilMonth = () => {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(new Date()).split('-').map(Number);
  return y! * 12 + m!;
};
/** `?month=` of a fixture month, now: a run that crosses the month's end still opens the month the rows are in. */
const monthNow = (month: keyof typeof MONTH) => MONTH[month] - (ilMonth() - seededIn);
const address = (month: keyof typeof MONTH, query = '') => `/dashboard/invoices?month=${monthNow(month)}${query}`;

async function withSql<T>(run: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = e2eSql();
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}
test.beforeAll(() =>
  withSql(async (sql) => {
    seededIn = ilMonth();
    fx = await seed(sql);
    expect(await strangers(sql), 'the fixture months hold the fixture alone').toEqual([]);
  }),
);
test.afterAll(() => withSql(cleanup));

/* ───────────────────────────── helpers ───────────────────────────── */

const crashes = new Map<Page, string[]>();

/** The owner's page on a list address: hydrated, one visible copy of the list (INV-02.spec.ts `settled`). */
async function open(browser: Browser, path: string, device: BrowserContextOptions = DESK, before?: (page: Page) => Promise<unknown>): Promise<Page> {
  const url = test.info().project.use.baseURL!;
  const ctx = await browser.newContext({ ...device, baseURL: url, storageState: OWNER_STATE });
  await ctx.addCookies(Object.entries({ rm_cookie_consent: 'necessary', rm_locale: 'he' }).map(([name, value]) => ({ name, value, url })));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  crashes.set(page, errors);
  await before?.(page);
  await page.goto(path);
  await settled(page);
  return page;
}
async function settled(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const all = document.querySelectorAll('[data-testid="invoice-register"]');
          return all.length === 1 && all[0]!.checkVisibility() && Object.keys(all[0]!).some((k) => k.startsWith('__reactFiber'));
        }),
      { timeout: 30_000 },
    )
    .toBe(true);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
}
/** The end of a page: nothing crashed on it. */
async function done(page: Page) {
  expect(crashes.get(page), 'no uncaught error').toEqual([]);
  await page.context().close();
}

const rows = (page: Page) => page.getByTestId('invoice-register').locator('[data-row-id]').filter({ visible: true });
/** The row at this place of the month's list (0 = the first), on whatever page it is. */
const at = (page: Page, index: number) => page.locator(`tr[data-row-id="${fx.many[index]}"]`);
const card = (page: Page, id: string) => page.locator(`button[data-place="${id}"]`);
const search = (page: Page) => page.getByLabel('חיפוש ספק או מספר חשבונית');
/** The summary: beside the list a region with one name; on a phone a dialog whose name goes on with the invoice's. */
const pane = (page: Page) => page.getByRole('region', { name: 'תקציר החשבונית', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^תקציר החשבונית: / });
const title = (page: Page) => pane(page).or(sheet(page)).getByRole('heading', { level: 2 });
const shows = (page: Page, index: number) => expect(title(page), `the summary of row ${index}`).toContainText(PREFIX + String(index + 1).padStart(2, '0'));

/** Where the focus is: the index of its row in the month, whether all of that row is in the window, and nothing lies over it. */
const focusedRow = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement?.closest<HTMLElement>('tr[data-row-id]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const seen = (y: number) => el.contains(document.elementFromPoint(r.left + r.width / 2, y));
    return { index: Number(el.dataset.index), inWindow: r.top >= 0 && r.bottom <= innerHeight, uncovered: seen(r.top + 2) && seen(r.bottom - 2) };
  });
/** The focus is on this row, and the row is in sight. */
const expectOn = (page: Page, index: number, why?: string) => expect.poll(() => focusedRow(page), why).toEqual({ index, inWindow: true, uncovered: true });
/** The focus is somewhere in the screen: on the body, a person with a keyboard or a screen reader would start all over. */
const focusKept = (page: Page, why: string) =>
  expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-testid="invoice-register"]') != null), why).toBe(true);
const top = async (page: Page, index: number) => (await at(page, index).boundingBox())!.y;
/** The page as it is printed: what is on the paper beside the list, what of the list only waits for a press or a word, the heads of the table, whether they and the foot stand where they are, and whether the sheet is one that Chromium prints whole at every scale. */
async function onPaper(page: Page) {
  await page.emulateMedia({ media: 'print' });
  const paper = await page.evaluate(() => {
    const list = document.querySelector('[data-testid="invoice-register"]')!;
    const says = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
    const printed = (els: Iterable<Element>) => [...els].filter((el) => el.checkVisibility({ visibilityProperty: true }));
    return {
      outside: printed(document.querySelectorAll('body *')).filter((el) => !list.contains(el) && says(el)).map((el) => el.textContent!.trim()),
      waiting: printed(list.querySelectorAll('a, input, select')).length,
      heads: printed(list.querySelectorAll('th')).length,
      standsStill: !printed(list.querySelectorAll('*')).some((el) => ['sticky', 'fixed'].includes(getComputedStyle(el).position)),
      whole: [...document.styleSheets].some((s) => [...s.cssRules].some((rule) => rule instanceof CSSPageRule && rule.style.direction === 'ltr')),
    };
  });
  await page.emulateMedia({ media: null });
  return paper;
}
/** How the server answers from here on when the router asks for a month. A link's prefetch goes through. */
const onRead = (page: Page, answer: (route: Route) => Promise<unknown>) =>
  page.route(
    (url) => url.pathname === '/dashboard/invoices' && url.searchParams.has('_rsc'),
    (route) => (route.request().headers()['next-router-prefetch'] ? route.continue() : answer(route)),
  );
/** And when the list on screen reads its month again: after Back, and on "נסו שוב". The invoice's screen reads a month too, without the invoices to complete. */
const REREAD = /\/api\/trpc\/[^?]*invoices\.needsLines/;
const onReread = (page: Page, answer: (route: Route) => Promise<unknown>) => page.route(REREAD, answer);
/** The first visit to another screen: the development server compiles it. */
const COLD = { timeout: 45_000 };
/** The sign of life that the app asks of its server. */
const HEALTH = /\/api\/healthz/;
/** What the page asks for from here on and has no answer to yet. */
function unanswered(page: Page): Set<Request> {
  const asked = new Set<Request>();
  page.on('request', (request) => asked.add(request));
  page.on('requestfinished', (request) => asked.delete(request));
  page.on('requestfailed', (request) => asked.delete(request));
  return asked;
}
/** The procedures of a request, in the order of its answers. */
const proceduresOf = (route: Route) => decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)!).split(',');
/** The answer for one that failed: a 4xx, so nothing tries it again by itself. */
const refusal = (path: string) => ({ error: { json: { message: 'e2e', code: -32600, data: { code: 'BAD_REQUEST', httpStatus: 400, path } } } });
/** What the list says of itself when it could not be read again. */
const OLDER = 'הרשימה לא התעדכנה.';
/** The router itself: its `refresh` is what an answered page and a corrected reading end with, its `push` is a link. */
const router = (page: Page, act: 'refresh' | 'push', to?: string) =>
  page.evaluate(([name, path]) => (window as unknown as { next: { router: Record<string, (path?: string) => void> } }).next.router[name!]!(path), [act, to]);
/** The invoice on screen has been read from the server again: the router holds no other page, and asks for the list on the way back. */
async function readAgain(page: Page, invoiceId: string) {
  const read = page.waitForResponse((r) => r.url().includes(`/dashboard/invoices/${invoiceId}?`) && r.request().headers().rsc != null);
  await router(page, 'refresh');
  // Read to its end, or three seconds: CI's browser never said that this answer had ended, while the page went on.
  await Promise.race([(await read).finished(), page.waitForTimeout(3_000)]);
  await page.waitForTimeout(500);
}
/** A mark in the window: gone once the page was loaded anew. */
const mark = (page: Page) => page.evaluate(() => void Object.assign(window, { samePage: true }));
const isMarked = (page: Page) => page.evaluate(() => 'samePage' in window);
/** The person was in another tab for so long, and comes back to this one. */
const comeBack = (page: Page, after: number) =>
  page.evaluate((ms) => {
    const now = Date.now;
    Date.now = () => now() + ms;
    document.dispatchEvent(new Event('visibilitychange'));
  }, after);
/** Only after a while: there is time to press something else. */
const after = (ms: number) => async (route: Route) => {
  await new Promise((later) => setTimeout(later, ms));
  await route.continue().catch(() => {}); // the page may be gone
};
const slowly = after(1_500);

/* ───────────────────────────── the rows under the keyboard (acceptance 9) ───────────────────────────── */

test('the rows are one tab stop; the arrows, J and K walk them and open nothing', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await expect(page.locator('tbody tr[tabindex="0"]')).toHaveCount(1);
  await expect(at(page, 0)).toHaveAttribute('tabindex', '0');
  await at(page, 0).focus();
  await page.keyboard.press('ArrowUp');
  await expectOn(page, 0, 'the first row is the end');
  await page.keyboard.press('ArrowDown');
  await expectOn(page, 1);
  await page.keyboard.press('j');
  await expectOn(page, 2);
  await page.keyboard.press('k');
  await expectOn(page, 1);
  // The same physical keys on a Hebrew keyboard, where KeyJ prints ח and KeyK ל (SPEC §2.6).
  await at(page, 1).dispatchEvent('keydown', { code: 'KeyJ', key: 'ח', bubbles: true });
  await expectOn(page, 2);
  await at(page, 2).dispatchEvent('keydown', { code: 'KeyK', key: 'ל', bubbles: true });
  await expectOn(page, 1);
  await expect(pane(page), 'moving opens nothing').toHaveCount(0);
  // Tab leaves the rows at once, and Shift+Tab comes back to the row that was left.
  await page.keyboard.press('Tab');
  await expect.poll(() => focusedRow(page)).toBeNull();
  await page.keyboard.press('Shift+Tab');
  await expectOn(page, 1);
  await expect(page.locator('tbody tr[tabindex="0"]')).toHaveCount(1);
  await done(page);
});

test('Enter and Space open the summary and read on from its title; Escape gives the focus back to the row', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await at(page, 1).focus();
  for (const key of ['Enter', 'Space', 'NumpadEnter']) {
    await page.keyboard.press(key);
    await shows(page, 1);
    await expect(title(page), key).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`[?&]sel=${fx.many[1]}(&|$)`));
    await page.keyboard.press('Escape');
    await expect(pane(page), key).toHaveCount(0);
    await expectOn(page, 1, key);
    await expect(page).not.toHaveURL(/[?&]sel=/);
  }
  await done(page);
});

test('a held Space or Enter opens the summary once, and scrolls neither the page nor the summary', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await at(page, 24).scrollIntoViewIfNeeded();
  const inside = () => pane(page).evaluate((el) => Math.max(...[el, ...el.querySelectorAll('*')].map((x) => x.scrollTop)));
  for (const key of ['Space', 'Enter']) {
    await at(page, 24).focus();
    const before = await top(page, 24);
    for (let i = 0; i < 6; i++) await page.keyboard.down(key); // the first press, then its repeats
    await shows(page, 24);
    await expect(title(page), key).toBeFocused();
    await page.waitForTimeout(300); // a scroll would be on its way by now
    expect([Math.round((await top(page, 24)) - before), await inside()], `${key}: px the row moved, px the summary scrolled`).toEqual([0, 0]);
    await page.keyboard.up(key);
    await page.keyboard.press('Escape');
    await expectOn(page, 24, key);
  }
  await done(page);
});

test('an open summary goes with the row, down and up, and closing it leaves the focus on the last one', async ({ browser }) => {
  const page = await open(browser, address('many', `&sel=${fx.many[0]}`));
  await shows(page, 0);
  await at(page, 0).focus();
  for (const [key, index] of [['ArrowDown', 1], ['j', 2], ['ArrowDown', 3], ['k', 2], ['ArrowUp', 1]] as const) {
    await page.keyboard.press(key);
    await shows(page, index);
    await expectOn(page, index);
  }
  await expect(page).toHaveURL(new RegExp(`[?&]sel=${fx.many[1]}(&|$)`));
  await page.keyboard.press('Escape');
  await expect(pane(page)).toHaveCount(0);
  await expectOn(page, 1);
  await done(page);
});

test('the arrow held over twenty rows, with motion on: after each press the focused row is whole in the window, under nothing', async ({ browser }) => {
  const page = await open(browser, address('many'), { ...DESK, reducedMotion: 'no-preference' });
  await at(page, 0).focus();
  for (let i = 1; i <= 20; i++) {
    await page.keyboard.down('ArrowDown');
    expect(await focusedRow(page), `press ${i}`).toEqual({ index: i, inWindow: true, uncovered: true });
  }
  await page.keyboard.up('ArrowDown');
  for (let i = 19; i >= 0; i--) {
    await page.keyboard.down('ArrowUp');
    expect(await focusedRow(page), `back to ${i}`).toEqual({ index: i, inWindow: true, uncovered: true });
  }
  await page.keyboard.up('ArrowUp');
  await done(page);
});

test('an arrow held with the summary open reads from the server where it stops, not every invoice it passes', async ({ browser }) => {
  const page = await open(browser, address('many', `&sel=${fx.many[0]}`));
  await at(page, 0).focus();
  await expect(pane(page)).toContainText('פער של');
  const read = new Set<string>();
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/trpc/') || !url.pathname.includes('invoices.detail')) return;
    for (const id of url.searchParams.get('input')?.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g) ?? []) read.add(id);
  });
  // A press every 100 ms, by the page's own clock: less than the list waits for (120), however slow the machine.
  await page.evaluate(async () => {
    for (let i = 0; i < 20; i++) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', key: 'ArrowDown', repeat: i > 0, bubbles: true, cancelable: true }));
      await new Promise((next) => setTimeout(next, 100));
    }
  });
  await shows(page, 20);
  await expect.poll(() => [...read].map((id) => fx.many.indexOf(id)), 'the rows that are read, of the twenty it passed').toEqual([20]);
  await done(page);
});

test('the arrow held over seventy rows with the summary open, in a browser that allows 100 changes of the address in 10 seconds: the address says where it stopped', async ({ browser }) => {
  // Safari throws at the next one, and the whole screen went with it. Each change of ours is two: the router repeats it.
  const page = await open(browser, address('many', `&sel=${fx.many[0]}`), DESK, (p) =>
    p.addInitScript(() => {
      const made: number[] = [];
      for (const name of ['pushState', 'replaceState'] as const) {
        const change = window.history[name];
        window.history[name] = function (this: History, ...args: Parameters<typeof change>) {
          const now = performance.now();
          if (made.filter((then) => now - then < 10_000).length >= 100) throw new DOMException(`history.${name}(): 100 times in 10 seconds`, 'SecurityError');
          made.push(now);
          change.apply(this, args);
        };
      }
    }),
  );
  await at(page, 0).focus();
  await page.evaluate(async () => {
    for (let i = 0; i < 70; i++) {
      const key = i < 55 ? 'ArrowDown' : 'ArrowUp';
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { code: key, key, repeat: true, bubbles: true, cancelable: true }));
      await new Promise((next) => setTimeout(next, 30));
    }
  });
  await shows(page, 40);
  await expectOn(page, 40);
  await expect(page).toHaveURL(new RegExp(`[?&]sel=${fx.many[40]}(&|$)`));
  await done(page);
});

test('typing in the search moves no row; it closes an open summary; Escape empties the field and stays in it', async ({ browser }) => {
  const page = await open(browser, address('many', `&sel=${fx.many[3]}`));
  await shows(page, 3);
  await search(page).click();
  await page.keyboard.type('jk');
  await expect(search(page)).toHaveValue('jk');
  await expect(rows(page)).toHaveCount(0);
  await expect(pane(page), 'its row may be gone').toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(search(page)).toHaveValue('');
  await expect(search(page)).toBeFocused();
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await done(page);
});

test('J and K rest when a person switched single keys off; the arrows still walk', async ({ browser }) => {
  const page = await open(browser, address('many'), DESK, (p) => p.addInitScript(() => window.localStorage.setItem('rm:keys:single', '0')));
  await at(page, 0).focus();
  await page.keyboard.press('j');
  await page.keyboard.press('ArrowDown');
  await expectOn(page, 1, 'one row, by the arrow');
  await page.keyboard.press('k');
  await page.keyboard.press('ArrowDown');
  await expectOn(page, 2);
  await done(page);
});

test('Ctrl+Enter opens the invoice in a new tab and leaves the list as it is', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await at(page, 2).focus();
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.keyboard.press('Control+Enter')]);
  await expect.poll(() => tab.url()).toContain(`/dashboard/invoices/${fx.many[2]}?from=register&month=${monthNow('many')}`);
  await expect(pane(page)).toHaveCount(0);
  expect((await focusedRow(page))?.index).toBe(2);
  await done(page);
});

/* ───────────────────────────── a month of two pages ───────────────────────────── */

test('the arrows cross the edge of a page of fifty, both ways', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await at(page, PAGE_SIZE - 1).focus();
  await page.keyboard.press('ArrowDown');
  await expectOn(page, PAGE_SIZE, 'the first row of the second page');
  await expect(page).toHaveURL(/[?&]page=2(&|$)/);
  await page.keyboard.press('ArrowUp');
  await expectOn(page, PAGE_SIZE - 1, 'and back on the last row of the first');
  await expect(page).not.toHaveURL(/[?&]page=/);
  await done(page);
});

test('the open summary crosses the edge of a page too, and closing it stays on that page', async ({ browser }) => {
  const page = await open(browser, address('many', `&sel=${fx.many[PAGE_SIZE - 1]}`));
  const showing = page.locator('[data-table-showing]');
  await at(page, PAGE_SIZE - 1).focus();
  await page.keyboard.press('ArrowDown');
  await shows(page, PAGE_SIZE);
  await expectOn(page, PAGE_SIZE);
  await expect(showing).toHaveText(`מוצגות ${PAGE_SIZE + 1}–${COUNT} מתוך ${COUNT}`);
  await page.keyboard.press('ArrowUp');
  await shows(page, PAGE_SIZE - 1);
  await expectOn(page, PAGE_SIZE - 1);
  await page.keyboard.press('ArrowDown');
  await shows(page, PAGE_SIZE);
  await page.keyboard.press('Escape');
  await expect(pane(page)).toHaveCount(0);
  await expectOn(page, PAGE_SIZE);
  await expect(showing).toHaveText(`מוצגות ${PAGE_SIZE + 1}–${COUNT} מתוך ${COUNT}`);
  await done(page);
});

test('the pager by keyboard goes on with the first row of the page; Home and End reach the ends of the month', async ({ browser }) => {
  // Motion reduced: a focused button is in sight at once, and no smooth scroll to it goes on under the next press.
  const page = await open(browser, address('many'), { ...DESK, reducedMotion: 'reduce' });
  const step = (name: string) => page.getByRole('navigation', { name: 'דפדוף' }).getByRole('button', { name, exact: true });
  await expect(step('הקודם')).toHaveAttribute('aria-disabled', 'true');
  await step('הבא').focus();
  await page.keyboard.press('Enter');
  await expectOn(page, PAGE_SIZE);
  await expect(rows(page)).toHaveCount(COUNT - PAGE_SIZE);
  await expect(page.locator('tfoot'), 'the sum is of the whole list').toContainText(`סך הכול, ${COUNT} חשבוניות`);
  await step('הקודם').focus();
  await page.keyboard.press('Enter');
  await expectOn(page, 0);
  await page.keyboard.press('End');
  await expectOn(page, COUNT - 1);
  await page.keyboard.press('Home');
  await expectOn(page, 0);
  await done(page);
});

test('the file and the paper hold every page', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await page.getByRole('button', { name: 'ייצוא', exact: true }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'הורדת CSV (Excel)' }).click()]);
  const lines = readFileSync(await file.path(), 'utf8').split('\r\n');
  expect(lines.filter((l) => l.includes(PREFIX)).map((l) => l.match(/INV02K-(\d+)/)![1])).toEqual(fx.many.map((_, i) => String(i + 1).padStart(2, '0')));
  // What a browser does around a print: every row over their sum on the paper, then the page as it was.
  const paper = { outside: [], waiting: 0, standsStill: true, whole: true };
  await at(page, 1).click();
  await expect(pane(page)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(rows(page)).toHaveCount(COUNT);
  // "Landscape" in the system's own print window: the page fixes its sheet upright, and it is drawn as at a desk.
  await page.addStyleTag({ content: '@media print { html { position: relative; width: 703px } }' });
  expect(await onPaper(page), 'the open summary takes no column of it but the number, which stands under the name').toEqual({ ...paper, heads: 7 });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await expect(pane(page)).toBeVisible();
  await done(page);

  const phone = await open(browser, address('many', `&sel=${fx.many[1]}`), PHONE);
  await expect(sheet(phone)).toBeVisible();
  await phone.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(rows(phone)).toHaveCount(COUNT);
  await expect(sheet(phone), 'no sheet on the paper').toHaveCount(0);
  expect(await onPaper(phone), 'nor the bar at the foot of the window, over the last lines').toEqual({ ...paper, heads: 0 });
  await phone.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(sheet(phone)).toBeVisible();
  await expect(rows(phone)).toHaveCount(8);
  await done(phone);
});

/* ───────────────────────────── Escape, the cards and the pointer at a desk (acceptance 8, 9) ───────────────────────────── */

test('Escape closes the summary from a card, from inside it and after a press on plain text, and the focus is back on its row', async ({ browser }) => {
  const page = await open(browser, address('many'));
  const from: Record<string, () => Promise<void>> = {
    'a card': () => card(page, 'ok').focus(),
    'the summary': () => pane(page).getByRole('button', { name: 'סגירת התקציר' }).focus(),
    'its link': () => pane(page).getByRole('link', { name: 'פתחו את החשבונית' }).focus(),
    'plain text of the page': () => page.getByTestId('register-lead').locator('p').click(),
    'plain text of the summary': () => pane(page).getByText('סכום, כולל מע״מ').click(),
  };
  for (const [where, go] of Object.entries(from)) {
    await at(page, 2).click();
    await shows(page, 2);
    await go();
    await focusKept(page, where);
    await page.keyboard.press('Escape');
    await expect(pane(page), where).toHaveCount(0);
    await expectOn(page, 2, where);
  }
  await done(page);
});

test('the focus outside the list, with a summary open: Escape closes it, and from the page around the list the arrows go on', async ({ browser }) => {
  const page = await open(browser, address('many', `&sel=${fx.many[2]}`));
  await shows(page, 2);
  expect(await page.evaluate(() => document.activeElement === document.body), 'a page just loaded: nothing has it').toBe(true);
  await page.keyboard.press('Escape');
  await expect(pane(page)).toHaveCount(0);
  await expectOn(page, 2);
  // Where the shell leaves it after Back, when the list took longer than the shell waits for its title.
  const around = page.locator('#main-content');
  await page.keyboard.press('Enter');
  await shows(page, 2);
  const from = {
    'the page around it': () => around.focus(),
    'the list itself, after a press on its plain text': () => page.getByTestId('register-lead').locator('p').click(),
  };
  for (const [where, go] of Object.entries(from)) {
    for (const [key, index] of [['ArrowDown', 3], ['ArrowUp', 2]] as const) {
      await go();
      await page.keyboard.press(key);
      await shows(page, index);
      await expectOn(page, index, where);
    }
  }
  await around.focus();
  await page.keyboard.press('Escape');
  await expect(pane(page)).toHaveCount(0);
  await expectOn(page, 2);
  await done(page);
});

test('a second press on the pressed card changes nothing; with a summary open it closes it and keeps the place', async ({ browser }) => {
  const page = await open(browser, address('many'));
  for (const id of ['all', 'r-owner']) {
    await card(page, id).click();
    await expect(card(page, id)).toHaveAttribute('aria-pressed', 'true');
    const [url, steps] = [page.url(), await page.evaluate(() => history.length)];
    await card(page, id).click();
    await expect(card(page, id), id).toHaveAttribute('aria-pressed', 'true');
    expect([page.url(), await page.evaluate(() => history.length)], id).toEqual([url, steps]);
    await at(page, 1).click();
    await shows(page, 1);
    await card(page, id).click();
    await expect(pane(page), id).toHaveCount(0);
    await expect(card(page, id), id).toHaveAttribute('aria-pressed', 'true');
    await expect(card(page, id), id).toBeFocused();
    await expect(page, id).toHaveURL(url);
  }
  // On the second page of a place too: it does not turn back to the first.
  await card(page, 'ok').click();
  await page.getByRole('navigation', { name: 'דפדוף' }).getByRole('button', { name: 'הבא', exact: true }).click();
  await expect(rows(page)).toHaveCount(COUNT - OWN - PAGE_SIZE);
  const url = page.url();
  await card(page, 'ok').click();
  await expect(card(page, 'ok')).toBeFocused();
  await expect(page).toHaveURL(url);
  await expect(rows(page)).toHaveCount(COUNT - OWN - PAGE_SIZE);
  await done(page);
});

test('a press on a row, or on its supplier\'s name, opens the summary beside it and focuses the row, which does not move', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await at(page, 24).scrollIntoViewIfNeeded();
  for (const [where, press] of Object.entries({ row: () => at(page, 24).locator('[data-col="date"]').click(), name: () => at(page, 24).getByRole('button').click() })) {
    const before = await top(page, 24);
    await press();
    await shows(page, 24);
    await expect(at(page, 24), where).toBeFocused();
    expect(Math.abs((await top(page, 24)) - before), `${where}: open`).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(pane(page)).toHaveCount(0);
    await expectOn(page, 24, where);
    expect(Math.abs((await top(page, 24)) - before), `${where}: closed`).toBeLessThanOrEqual(1);
  }
  // A second press on the open row changes nothing: the arrow goes on from where the page has been scrolled to since.
  await at(page, 24).click();
  await shows(page, 24);
  await at(page, 24).click();
  await page.evaluate(() => window.scrollBy({ top: 60, behavior: 'instant' }));
  const next = await top(page, 25);
  await page.keyboard.press('ArrowDown');
  await shows(page, 25);
  expect(Math.abs((await top(page, 25)) - next), 'after a second press').toBeLessThanOrEqual(1);
  // Nor does the lowest one in sight move, just above the foot of the table: pressed beside the summary of another one, and
  // when its own closes. (`click()` would scroll it up first.)
  const lowest = await page.evaluate(() => {
    const foot = document.querySelector('[data-totals-cell]')!.getBoundingClientRect().top;
    return Number([...document.querySelectorAll<HTMLElement>('tr[data-row-id]')].filter((row) => row.getBoundingClientRect().bottom <= foot).at(-1)!.dataset.index);
  });
  const { x, y, width } = (await at(page, lowest).boundingBox())!;
  await page.mouse.click(x + width / 2, y + 5);
  await shows(page, lowest);
  expect(Math.abs((await top(page, lowest)) - y), 'the lowest row, pressed').toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(pane(page)).toHaveCount(0);
  await expectOn(page, lowest);
  expect(Math.abs((await top(page, lowest)) - y), 'the lowest row, closed').toBeLessThanOrEqual(1);
  // And one that was scrolled away meanwhile comes back.
  await page.keyboard.press('Enter');
  await shows(page, lowest);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(at(page, lowest)).not.toBeInViewport();
  await page.keyboard.press('Escape');
  await expectOn(page, lowest);
  await done(page);
});

test('a double click on a row opens its summary, whatever the second press comes down on: another row, or "להחלטה"', async ({ browser }) => {
  const page = await open(browser, address('many'));
  const [row, link] = [at(page, OWN - 1), pane(page).getByRole('link', { name: 'להחלטה', exact: true })];
  const left: string[] = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/dashboard/approvals' && !req.headers()['next-router-prefetch']) left.push(req.url());
  });
  const middle = async (el: Locator) => {
    const box = (await el.boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };
  /** Presses twice at a point where the row is, and says which row or link lies there afterwards. */
  const twice = async (point: readonly [number, number]) => {
    await page.mouse.dblclick(...point);
    await page.waitForTimeout(500); // what a second press that counts would do
    await shows(page, OWN - 1);
    await expect(at(page, OWN - 1), 'the focus stays on the row that is open').toBeFocused();
    expect(left, 'the list is not left').toEqual([]);
    return page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return el?.closest<HTMLElement>('tr[data-row-id]')?.dataset.index ?? el?.closest('a')?.textContent;
    }, point);
  };

  // At the top of the page the cards become one line and nothing can scroll: a row further down comes under the pointer.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  expect(Number(await twice(await middle(row))), 'the row that lies there now').toBeGreaterThan(OWN - 1);

  // Where the row stays in its place, the summary comes to lie over its end: here, "להחלטה".
  await expect(pane(page), 'read to the end: the link has its place').toContainText('פער של');
  await expect(async () => {
    const px = (await middle(row))[1] - (await middle(link))[1];
    await page.evaluate((top) => window.scrollBy({ top, behavior: 'instant' }), px);
    expect(Math.abs(px), 'the row is level with the link: the summary stands still while the rows scroll').toBeLessThan(2);
  }).toPass({ timeout: 15_000 });
  const point = await middle(link);
  await page.keyboard.press('Escape');
  await expect(pane(page)).toHaveCount(0);
  expect(await twice(point)).toBe('להחלטה');

  // On the supplier's name, a button, with the summary open already: both presses land on this very row.
  expect(Number(await twice(await middle(row.getByRole('button'))))).toBe(OWN - 1);
  await done(page);
});

test('a row has a name; selecting its text copies and opens nothing, and the press after it opens', async ({ browser }) => {
  const page = await open(browser, address('many'));
  // The supplier, the number, the state, and the gap with its VAT basis (`aria-labelledby`).
  await expect(at(page, 1)).toHaveAccessibleName(new RegExp(`${PREFIX}02 .*פער פתוח .*40\\.00.*לפני מע״מ`));
  await expect(at(page, OWN)).toHaveAccessibleName(new RegExp(`${PREFIX}08 .*תקינה`));
  const number = (await at(page, OWN).locator('[data-col="number"] bdi').boundingBox())!;
  const y = number.y + number.height / 2;
  await page.mouse.move(number.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(number.x + number.width - 1, y, { steps: 6 });
  await page.mouse.up();
  expect(await page.evaluate(() => String(getSelection()))).toContain('INV02K');
  await expect(pane(page)).toHaveCount(0);
  await at(page, OWN).locator('[data-col="date"]').click();
  await shows(page, OWN);
  await done(page);
});

test('a read that failed is said, on the page and to a screen reader, and can be tried again', async ({ browser }) => {
  const page = await open(browser, address('many'));
  const failed = 'חלק מהנתונים לא נטען.';
  const path = /\/api\/trpc\/[^?]*invoices\.detail/;
  await page.route(path, (route) => route.fulfill({ status: 400, json: proceduresOf(route).map(refusal) }));
  await at(page, 1).focus();
  await page.keyboard.press('Enter');
  await expect(pane(page).getByRole('status')).toHaveText(failed);
  await expect(pane(page).getByText(failed).filter({ visible: true }).last()).toBeVisible();
  await expect(pane(page).getByRole('link', { name: 'פתחו את החשבונית' }), 'what the list knows stays').toBeVisible();
  await page.unroute(path);
  await pane(page).getByRole('button', { name: 'נסו שוב' }).click();
  await expect(title(page), 'the button goes, and the focus not with it').toBeFocused();
  await expect(pane(page)).toContainText('פער של');
  await expect(pane(page).getByText(failed)).toHaveCount(0);
  await done(page);
});

/* ───────────────────────────── a phone and a tablet (acceptance 8, 11) ───────────────────────────── */

test('a phone: a tap opens the sheet on the title of its invoice, "סגירה" and Escape close it, and the focus is back on the row', async ({ browser }) => {
  const page = await open(browser, address('many'), PHONE);
  for (const [i, close] of [
    () => sheet(page).getByRole('button', { name: 'סגירה', exact: true }).tap(),
    () => page.keyboard.press('Escape'),
    () => page.touchscreen.tap(195, 20), // the scrim
  ].entries()) {
    await at(page, i).tap();
    await shows(page, i);
    await expect(title(page)).toBeFocused();
    await close();
    await expect(sheet(page)).toHaveCount(0);
    await expect(at(page, i)).toBeFocused();
    await expect(page).not.toHaveURL(/[?&]sel=/);
    await page.waitForTimeout(400); // two taps at one place within 300 ms are a double tap
  }
  await done(page);
});

test('a phone: the second tap of a double tap does not close the sheet that the first one opened', async ({ browser }) => {
  const page = await open(browser, address('many'), PHONE);
  // Near the top it comes down on the dimmed ground, which closes a sheet; further down on the sheet.
  for (const [index, y] of [[1, 150], [2, 600]] as const) {
    await at(page, index).evaluate((row, to) => window.scrollBy({ top: row.getBoundingClientRect().top - to, behavior: 'instant' }), y);
    await page.mouse.dblclick(195, y + 40);
    await page.waitForTimeout(500); // what a second tap that counts would do
    await shows(page, index);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
  }
  await done(page);
});

/** A finger put down at (195, y), moved by `by` and lifted. */
async function swipe(page: Page, y: number, by: number) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at == null ? [] : [{ x: 195, y: at }] });
  await touch('touchStart', y);
  for (let step = 1; step <= 12; step++) await touch('touchMove', y + (by * step) / 12);
  await touch('touchEnd');
  await cdp.detach();
}

test('a phone: a finger on the sheet does not move the list behind it, and one pull on the handle closes it, also after a tap on it', async ({ browser }) => {
  const page = await open(browser, address('many'), PHONE);
  const from = async () => ({ row: Math.round(await top(page, 3)), sheet: Math.round((await sheet(page).boundingBox())!.y) });
  await at(page, 3).tap();
  await shows(page, 3);
  await expect(sheet(page).locator('[aria-busy="true"]'), 'its details have been read: the sheet has its height').toHaveCount(0);
  await page.waitForTimeout(400); // and its own way up is over
  const before = await from();
  expect(before.row, 'the tapped row stands above the sheet').toBeLessThan(before.sheet);
  await swipe(page, before.sheet + 330, -260);
  await swipe(page, before.sheet + 330, -260);
  await swipe(page, before.sheet + 130, 200);
  await page.waitForTimeout(600); // a fling would still run
  expect(await from()).toEqual(before);

  await expect(sheet(page).getByRole('button'), 'the handle is no button to a screen reader').toHaveText(['']);
  await expect(sheet(page).getByRole('button')).toHaveAccessibleName('סגירה');
  const handle = { x: 195, y: before.sheet + 14 };
  await page.touchscreen.tap(handle.x, handle.y);
  await swipe(page, handle.y, -200);
  await expect(sheet(page)).toBeVisible();
  await swipe(page, handle.y, 200);
  await expect(sheet(page)).toHaveCount(0);
  await expect(at(page, 3)).toBeFocused();
  // And the list moves again.
  const y = await top(page, 3);
  await swipe(page, 600, -200);
  await expect.poll(() => top(page, 3)).toBeLessThan(y - 100);
  await done(page);
});

for (const [what, width, height] of [
  ['a phone on its side', 844, 390],
  ['a small laptop at 200 %', 683, 325],
  ['a desk at 400 %', 360, 225],
] as const) {
  test(`${what}, ${width}×${height}: the summary can be read, and its title, its link and the way out are in sight when focused`, async ({ browser }) => {
    const page = await open(browser, address('many'), { viewport: { width, height } });
    await at(page, 1).focus();
    await page.keyboard.press('Enter');
    await shows(page, 1);
    const link = sheet(page).getByRole('link', { name: 'פתחו את החשבונית' });
    await expect(link).toBeVisible();
    const inSight = () => page.evaluate(() => {
      const [box, over] = [document.activeElement!.getBoundingClientRect(), document.activeElement!.closest('dialog')!.getBoundingClientRect()];
      return box.top >= Math.max(0, over.top) && box.bottom <= Math.min(window.innerHeight, over.bottom);
    });
    for (const control of [title(page), sheet(page).getByRole('button', { name: 'סגירה', exact: true }), sheet(page).getByRole('link', { name: 'להחלטה', exact: true }), link]) {
      await expect(control).toBeFocused();
      await expect.poll(inSight, String(await page.evaluate(() => document.activeElement!.textContent))).toBe(true);
      await page.keyboard.press('Tab');
    }
    // Its text has room for more than a line: the scrolling box of the sheet.
    expect(await link.evaluate((el) => el.closest('dialog')!.lastElementChild!.clientHeight)).toBeGreaterThan(100);
    await page.keyboard.press('Escape');
    await expect(at(page, 1)).toBeFocused();
    await done(page);
  });
}

test('in high contrast, where tints are dropped, the open row and the pressed card have an outline', async ({ browser }) => {
  const page = await open(browser, address('many', `&view=r-owner&sel=${fx.many[2]}`), { ...DESK, forcedColors: 'active' });
  const outline = (el: Locator) => el.evaluate((e) => `${getComputedStyle(e).outlineStyle} ${getComputedStyle(e).outlineWidth}`);
  expect(await outline(at(page, 2))).toBe('solid 2px');
  expect(await outline(at(page, 1))).toContain('none');
  expect(await outline(card(page, 'r-owner'))).toBe('solid 2px');
  await done(page);
});

test('a phone, motion reduced: the eighth row and the last one of "אצלכם" stand whole above the sheet when tapped', async ({ browser }) => {
  const page = await open(browser, address('many'), { ...PHONE, reducedMotion: 'reduce' });
  const above = async (index: number) => {
    await at(page, index).tap();
    await shows(page, index);
    await expect
      .poll(async () => {
        const [r, s] = [(await at(page, index).boundingBox())!, (await sheet(page).boundingBox())!];
        return { below: Math.max(0, Math.round(r.y + r.height - s.y)), over: Math.max(0, Math.round(-r.y)) };
      }, `row ${index}: px under the sheet, px over the window`)
      .toEqual({ below: 0, over: 0 });
    await sheet(page).getByRole('button', { name: 'סגירה', exact: true }).tap();
    await expect(sheet(page)).toHaveCount(0);
    await expect(at(page, index)).toBeFocused();
  };
  await above(7);
  await card(page, 'r-owner').tap();
  await expect(rows(page)).toHaveCount(OWN);
  await above(OWN - 1);
  await done(page);
});

test('a phone: "הציגו את כל" goes on with the ninth row, "הציגו פחות" stays on its button; Home and End keep to the rows drawn', async ({ browser }) => {
  const page = await open(browser, address('many'), PHONE);
  await at(page, 3).focus();
  await page.keyboard.press('End');
  await expect(at(page, 7)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(at(page, 7), 'the last one drawn').toBeFocused();
  await page.keyboard.press('Home');
  await expect(at(page, 0)).toBeFocused();
  await page.getByRole('button', { name: `הציגו את כל ${COUNT}` }).tap();
  await expect(rows(page)).toHaveCount(COUNT);
  await expect(at(page, 8)).toBeFocused();
  await page.keyboard.press('End');
  await expect(at(page, COUNT - 1)).toBeFocused();
  const fewer = page.getByRole('button', { name: 'הציגו פחות' });
  await fewer.tap();
  await expect(rows(page)).toHaveCount(8);
  await expect(page.getByRole('button', { name: `הציגו את כל ${COUNT}` })).toBeFocused();
  await done(page);
});

test('a phone: a link to an invoice further down draws every row under its sheet, and closing it leaves the focus on that row', async ({ browser }) => {
  const page = await open(browser, address('many', `&sel=${fx.many[30]}`), PHONE);
  await shows(page, 30);
  await expect(rows(page)).toHaveCount(COUNT);
  await sheet(page).getByRole('button', { name: 'סגירה', exact: true }).tap();
  await expect(sheet(page)).toHaveCount(0);
  await expect(at(page, 30)).toBeFocused();
  await expect(at(page, 30)).toBeInViewport({ ratio: 1 });
  await expect(rows(page), 'the row it came from stays').toHaveCount(COUNT);
  await done(page);
});

/** The steps in the browser's history. Another sheet takes the place of the one that was closed, so there are as many as before. */
const stepsOf = (page: Page) => page.evaluate(() => history.length);
/** Where the row stands in the first picture that has no sheet. */
const withoutSheet = (page: Page, index: number) =>
  page.evaluate(
    (id) =>
      new Promise<number>((seen) => {
        const look = () => {
          if (document.querySelector('dialog[open]')) requestAnimationFrame(look);
          else seen(Math.round(document.querySelector(`tr[data-row-id="${id}"]`)!.getBoundingClientRect().top));
        };
        requestAnimationFrame(look);
      }),
    fx.many[index]!,
  );
/** Every way to close the sheet but Back. */
const CLOSE: ((page: Page) => Promise<unknown>)[] = [
  (page) => sheet(page).getByRole('button', { name: 'סגירה', exact: true }).tap(),
  (page) => page.keyboard.press('Escape'),
  (page) => page.touchscreen.tap(195, 20), // the dimmed ground
];

test('a phone: Back closes the sheet and stays on the list, as it was before the tap; closed in another way, the sheet leaves no step behind', async ({ browser }) => {
  const page = await open(browser, address('many'), PHONE);
  await card(page, 'r-owner').tap();
  await expect(rows(page)).toHaveCount(OWN);
  await at(page, 4).scrollIntoViewIfNeeded();
  const [place, steps, y] = [page.url(), await stepsOf(page), Math.round(await top(page, 4))];
  const closes = async (close: () => Promise<unknown>, why: string) => {
    const [stands] = await Promise.all([withoutSheet(page, 4), close()]);
    expect(Math.abs(stands - y), `${why}: the list is at once where it was, and not on its way there under the next tap`).toBeLessThanOrEqual(1);
    await expect(sheet(page), why).toHaveCount(0);
    await expect(page, why).toHaveURL(place);
    await expectOn(page, 4, why);
    expect(Math.abs(Math.round(await top(page, 4)) - y), why).toBeLessThanOrEqual(1);
    await expect(rows(page), why).toHaveCount(OWN);
  };
  await at(page, 4).tap();
  await shows(page, 4);
  await expect(page).toHaveURL(new RegExp(`[?&]sel=${fx.many[4]}(&|$)`));
  expect(await stepsOf(page), 'one step').toBe(steps + 1);
  await closes(() => page.goBack(), 'Back');
  await page.goForward();
  await shows(page, 4);
  await expect(title(page), 'Forward opens it again').toBeFocused();
  await closes(() => page.goBack(), 'Back once more');
  for (const [i, close] of CLOSE.entries()) {
    await page.waitForTimeout(400); // two taps at one place within 300 ms are a double tap
    await at(page, 4).tap();
    await shows(page, 4);
    expect(await stepsOf(page)).toBe(steps + 1);
    await closes(() => close(page), `way ${i}`);
  }
  // The next Back is the list's own: it takes back the card.
  await page.goBack();
  await expect(page).toHaveURL(address('many'));
  await expect(card(page, 'all')).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet(page)).toHaveCount(0);
  await done(page);
});

test('a phone: from the sheet of a row further down to its invoice and Back: the sheet, then the list on that row, then what was before the list', async ({ browser }) => {
  const page = await open(browser, address('many'), PHONE, (before) => before.goto(address('back')));
  await page.getByRole('button', { name: `הציגו את כל ${COUNT}` }).tap();
  const button = () => CLOSE[0]!(page);
  for (const { close, again } of [{ close: () => page.goBack() }, { close: button }, { close: button, again: true }]) {
    await at(page, 30).tap();
    await shows(page, 30);
    await sheet(page).getByRole('link', { name: 'פתחו את החשבונית' }).tap();
    await expect(page.getByTestId('cockpit-title')).toBeVisible(COLD);
    if (again) await readAgain(page, fx.many[30]!); // the router then writes the state of the sheet's step anew
    await page.goBack();
    await shows(page, 30);
    await expect(title(page)).toBeFocused();
    await close();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page).toHaveURL(address('many'));
    await expect(rows(page), 'the row it came from stays').toHaveCount(COUNT);
    await expectOn(page, 30);
  }
  await page.goBack();
  await expect(page).toHaveURL(address('back'));
  await done(page);
});

test('a phone: the address of an open summary has no step of its own: closed or not, Back goes to what was before it', async ({ browser }) => {
  const page = await open(browser, address('many', `&sel=${fx.many[1]}`), PHONE, (before) => before.goto(address('back')));
  await shows(page, 1);
  await page.goBack();
  await expect(page).toHaveURL(address('back'));
  await page.goForward();
  await shows(page, 1);
  const steps = await stepsOf(page);
  await CLOSE[0]!(page);
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(address('many'));
  await expectOn(page, 1);
  expect(await stepsOf(page)).toBe(steps);
  await page.goBack();
  await expect(page).toHaveURL(address('back'));
  await done(page);
});

test('a phone: the sheet closed twice in one moment takes one step back, and closes also in a browser that takes none', async ({ browser }) => {
  const page = await open(browser, address('many'), PHONE);
  await card(page, 'r-owner').tap();
  await expect(rows(page)).toHaveCount(OWN);
  const place = page.url();
  await at(page, 1).tap();
  await shows(page, 1);
  await sheet(page).evaluate((dialog) => {
    dialog.querySelector<HTMLElement>('button[aria-label="סגירה"]')!.click();
    dialog.dispatchEvent(new Event('cancel', { cancelable: true })); // Escape, and Back on Android
  });
  await expect(sheet(page)).toHaveCount(0);
  await page.waitForTimeout(700);
  await expect(page, 'a second step back would take back the card').toHaveURL(place);
  await expectOn(page, 1);

  await page.evaluate(() => void (history.back = () => {}));
  await at(page, 2).tap();
  await shows(page, 2);
  await CLOSE[0]!(page);
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(place);
  await expectOn(page, 2);
  await done(page);
});

test('at a desk a summary is no step: opened, moved and closed it leaves as many, and Back takes back the card', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await card(page, 'r-owner').click();
  await expect(rows(page)).toHaveCount(OWN);
  const steps = await stepsOf(page);
  await at(page, 1).click();
  await shows(page, 1);
  await page.keyboard.press('ArrowDown');
  await shows(page, 2);
  await page.keyboard.press('Escape');
  await expect(pane(page)).toHaveCount(0);
  await at(page, 3).click();
  await shows(page, 3);
  expect(await stepsOf(page)).toBe(steps);
  await page.goBack();
  await expect(page).toHaveURL(address('many'));
  await expect(pane(page)).toHaveCount(0);
  await expect(card(page, 'all')).toHaveAttribute('aria-pressed', 'true');
  await done(page);
});

test('a tablet turned with the summary open keeps the summary, and the focus on its title', async ({ browser }) => {
  const page = await open(browser, address('many'), { viewport: { width: 820, height: 1180 }, hasTouch: true });
  await at(page, 1).tap();
  await expect(sheet(page)).toBeVisible();
  await page.setViewportSize({ width: 1180, height: 820 });
  await expect(pane(page)).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await shows(page, 1);
  await expect(title(page)).toBeFocused();
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(sheet(page)).toBeVisible();
  await shows(page, 1);
  await expect(title(page)).toBeFocused();
  await done(page);
});

/* ───────────────────────────── months, and the way back (acceptance 12) ───────────────────────────── */

test('the months step from the keyboard: the focus stays on its arrow, another month starts over, and at the end of the range the arrow leads nowhere', async ({ browser }) => {
  const page = await open(browser, address('many', `&view=ok&page=2&d=compact&sel=${fx.many[COUNT - 1]}`));
  const [prev, next] = [page.getByRole('link', { name: 'החודש הקודם' }), page.getByRole('link', { name: 'החודש הבא' })];
  await shows(page, COUNT - 1);
  await prev.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(`tr[data-row-id="${fx.back}"]`)).toBeVisible();
  await expect(prev).toBeFocused();
  await expect(page, 'the table keeps its density').toHaveURL(address('back', '&d=compact'));
  await expect(page.locator('table[data-dense]')).toHaveCount(1);
  await expect(pane(page)).toHaveCount(0);
  await expect(card(page, 'all')).toHaveAttribute('aria-pressed', 'true');
  const month = await page.getByTestId('register-month').innerText();
  await expect(page.locator('[data-live="polite"]').first()).toHaveText(`${month}. החשבונית היחידה של החודש`);
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await expect(next).toBeFocused();

  // Back, and Back: the month that was left, with its place, its page and its summary.
  await page.goBack();
  await expect(page.locator(`tr[data-row-id="${fx.back}"]`)).toBeVisible();
  await page.goBack();
  await shows(page, COUNT - 1);
  await expect(card(page, 'ok')).toHaveAttribute('aria-pressed', 'true');
  // A place and a page without a summary stay behind with their month too.
  await pane(page).getByRole('button', { name: 'סגירת התקציר' }).click();
  await expect(page).toHaveURL(address('many', '&view=ok&page=2&d=compact'));
  await prev.click();
  await expect(page.locator(`tr[data-row-id="${fx.back}"]`)).toBeVisible();
  await expect(page).toHaveURL(address('back', '&d=compact'));
  await expect(card(page, 'all')).toHaveAttribute('aria-pressed', 'true');

  for (const [offset, end] of [[0, next], [-24, prev]] as const) {
    await page.goto(`/dashboard/invoices?month=${offset}`);
    await settled(page);
    await expect(end).toHaveAttribute('aria-disabled', 'true');
    await expect(end).toHaveAttribute('href', `/dashboard/invoices?month=${offset}`);
    await end.focus();
    await page.keyboard.press('Enter');
    await expect(end).toBeFocused();
    await expect(page).toHaveURL(`/dashboard/invoices?month=${offset}`);
  }
  await done(page);
});

test('presses while a month is on its way: two on the arrow go two months back, and neither ↓ in the rows nor a search calls the month off', async ({ browser }) => {
  // With a summary open: ↓ carries it along, and the first letter closes it.
  const page = await open(browser, address('many', `&sel=${fx.many[0]}`));
  await onRead(page, slowly);
  const prev = page.getByRole('link', { name: 'החודש הקודם' });
  await prev.click();
  await prev.click();
  await at(page, 0).focus();
  await page.keyboard.press('ArrowDown');
  await shows(page, 1);
  await page.waitForTimeout(400); // the address would follow by now
  await search(page).pressSequentially('late');
  await expect(page.locator(`tr[data-row-id="${fx.late}"]`)).toBeVisible();
  await expect(page).toHaveURL(address('late'));
  await expect(search(page)).toHaveValue('late');
  await done(page);
});

test('the summary closed while another month is on its way: it goes at once, and the month comes all the same', async ({ browser }) => {
  const by = {
    Escape: (page: Page) => page.keyboard.press('Escape'),
    'its cross': (page: Page) => pane(page).getByRole('button', { name: 'סגירת התקציר' }).click(),
  };
  for (const [how, close] of Object.entries(by)) {
    const page = await open(browser, address('many', `&sel=${fx.many[0]}`));
    await shows(page, 0);
    await onRead(page, slowly);
    await page.getByRole('link', { name: 'החודש הקודם' }).click();
    await close(page);
    await expect(pane(page), how).toHaveCount(0, { timeout: 1_000 });
    await expect(page.locator(`tr[data-row-id="${fx.back}"]`), how).toBeVisible();
    await expect(page, how).toHaveURL(address('back'));
    await done(page);
  }
});

test('what could not be read says so, aloud too, and does not look empty: a month, and the list to complete; "נסו שוב" reads it', async ({ browser }) => {
  const page = await open(browser, address('many'));
  const list = page.getByTestId('invoice-register');
  const [failed, retry] = ['לא הצלחנו לטעון את החשבוניות.', page.getByRole('button', { name: 'נסו שוב' })];
  const said = page.locator('[data-live="polite"]').first();
  // The month comes as `page.tsx` sends one that it could not read: null in its place, and in that of the invoices to complete.
  await onRead(page, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, body: (await answer.text()).replace(/("list":)\{.*?\}(,"lines":)\{.*?\}(,"unread":)/s, '$1null$2null$3') });
  });
  // What fails when the list reads it again: the way to the server, or one part.
  let fails: 'network' | 'invoices.needsLines' | null = 'network';
  await onReread(page, async (route) => {
    if (fails === 'network') return route.abort();
    const answer = await route.fetch();
    const parts = (await answer.json()) as unknown[];
    await page.waitForTimeout(700);
    await route.fulfill({ response: answer, json: proceduresOf(route).map((name, i) => (name === fails ? refusal(name) : parts[i])) });
  });
  await page.getByRole('link', { name: 'החודש הקודם' }).click();
  await expect(retry).toBeVisible();
  await expect(list).toContainText(failed);
  await expect(list).not.toContainText(/₪|חשבוניות החודש|אין כאן/);
  const month = await page.getByTestId('register-month').innerText();
  await expect(said).toHaveText(`${month}. ${failed}`);
  // No way to the server: the screen stays, and so does the button under the focus. A page that loads would end on the browser's own error.
  await mark(page);
  await retry.click();
  await page.waitForTimeout(1_000);
  expect(await isMarked(page), 'the page was not loaded anew').toBe(true);
  await expect(list).toContainText(failed);
  await expect(retry).toBeFocused();
  fails = 'invoices.needsLines';
  await retry.click();
  await expect(list.locator('[aria-busy="true"]').filter({ has: retry }), 'the press is answered at once').toHaveCount(1);
  await expect(page.locator(`tr[data-row-id="${fx.back}"]`)).toBeVisible();
  await expect(card(page, 'all'), 'the button is gone, and the focus not with it').toBeFocused();
  await expect(list.locator('[data-banner]'), 'nothing on screen is older').toHaveCount(0);

  const complete = page.getByRole('button', { name: /^להשלמת שורות/ });
  await complete.click();
  await expect(list).toContainText(failed);
  await expect(said).toHaveText(failed);
  fails = null;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(list).not.toContainText(failed);
  await expect(complete).toBeFocused();

  // Read again, and only the invoices to complete are not: they stay as they were, and it is said that they are older.
  const before = await list.innerText();
  fails = 'invoices.needsLines';
  await comeBack(page, 31_000);
  await expect(list.locator('[data-banner]')).toContainText(OLDER);
  await expect(said).toHaveText(OLDER);
  expect((await list.innerText()).replace(/\s*הרשימה לא התעדכנה\.\s*נסו שוב/, '')).toBe(before);
  fails = null;
  await retry.click();
  await expect(retry).toHaveCount(0);
  expect(await list.innerText()).toBe(before);
  await done(page);
});

test('Back from an invoice brings the list as it was left, with no network too: the search, its rows, and the summary the last arrow opened', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await page.waitForTimeout(1_200); // the list reads again what was on the screen for more than a second
  await search(page).fill('k-1');
  await expect(rows(page)).toHaveCount(10);
  await at(page, 9).click();
  await shows(page, 9);
  // The link is pressed before the arrow has rested.
  await page.evaluate(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', key: 'ArrowDown', bubbles: true, cancelable: true }));
    await new Promise((next) => setTimeout(next, 50));
    document.querySelector<HTMLElement>('[data-testid="invoice-summary"] a[href*="from=register"]')!.click();
  });
  await page.waitForURL(new RegExp(`/dashboard/invoices/${fx.many[10]}\\?from=register`));
  // The list reads itself again, and there is no way to the server.
  await page.route(HEALTH, (route) => route.abort());
  await onRead(page, (route) => route.abort());
  await onReread(page, (route) => route.abort());
  await mark(page);
  await page.goBack();
  await shows(page, 10);
  await expect(search(page)).toHaveValue('k-1');
  await expect(rows(page)).toHaveCount(10);
  await page.waitForTimeout(1_000);
  expect(await isMarked(page), 'the page was not loaded anew').toBe(true);
  // The shell puts the focus on the page's title. The arrows go on from the open row all the same.
  await expect(page.getByRole('heading', { level: 1, name: 'חשבוניות', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await shows(page, 11);
  await expect(at(page, 11)).toBeFocused();
  // It may be older than what was decided since. The summary says so, in sight wherever the page is scrolled to, and it is
  // said aloud. The list reads itself once the way is open again.
  await expect(pane(page).getByText(OLDER)).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[data-live="polite"]').first()).toHaveText(OLDER);
  await page.unroute(HEALTH);
  await page.unroute(REREAD);
  await expect(pane(page)).not.toContainText(OLDER);
  await shows(page, 11);
  await expect(at(page, 11)).toBeFocused();
  await done(page);
});

test('from row to row through their invoices and Back, faster than the list is read again: every Back ends on the list', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await page.waitForTimeout(1_200); // the list reads again what was on the screen for more than a second
  // Never through the router: its refresh empties what it keeps, and after a press just before the new page was drawn,
  // the next Back led nowhere.
  let refreshes = 0;
  await onRead(page, (route) => {
    refreshes += 1;
    return route.continue();
  });
  // The first of its own reads is answered last, with ten invoices in the month: by then it no longer counts.
  const asked = unanswered(page);
  const rereads = () => [...asked].filter((request) => REREAD.test(request.url())).length;
  let reads = 0;
  let late: (() => Promise<void>) | null = null;
  await onReread(page, async (route) => {
    reads += 1; // counted at once: on a slow server the second read comes before the first one's answer is here
    if (reads > 1) return slowly(route);
    const answer = await route.fetch();
    const parts = (await answer.json()) as { result: { data: { json: { rows: object[] } } } }[];
    parts[proceduresOf(route).indexOf('invoices.list')]!.result.data.json.rows.splice(10);
    late = () => route.fulfill({ response: answer, json: parts });
  });
  for (const index of [1, 2, 3]) {
    await at(page, index).click();
    await shows(page, index);
    await pane(page).getByRole('link', { name: 'פתחו את החשבונית' }).click();
    await expect(page.getByTestId('cockpit-title')).toBeVisible(COLD);
    await page.goBack();
    await shows(page, index);
    await expect(rows(page)).toHaveCount(PAGE_SIZE);
  }
  expect(refreshes).toBe(0);
  await expect.poll(rereads, 'the others have been answered').toBe(1);
  await late!();
  await expect.poll(rereads).toBe(0);
  await page.waitForTimeout(500);
  expect(await rows(page).count()).toBe(PAGE_SIZE);
  await done(page);
});

test('two quick presses on Back after the tab was loaded anew on the invoice: the list ends on the month of the second one, or on what is pressed meanwhile', async ({ browser }) => {
  const page = await open(browser, address('many'));
  const [prev, wrong] = [page.getByRole('link', { name: 'החודש הקודם' }), page.locator(`tr[data-row-id="${fx.back}"]`)];
  const twice = async () => {
    await prev.click();
    await wrong.click();
    await pane(page).getByRole('link', { name: 'פתחו את החשבונית' }).click();
    await expect(page.getByTestId('cockpit-title')).toBeVisible(COLD);
    await page.reload();
    await expect(page.getByTestId('cockpit-title')).toBeVisible(COLD);
    await page.waitForTimeout(1_000);
    // The router holds neither month. It asks for the first one's, and has no answer yet when the second press comes: it
    // draws that month under the other one's address, and asks for nothing more.
    const asked: (string | null)[] = [];
    let answer = () => {};
    const pressed = new Promise<void>((now) => (answer = now));
    await onRead(page, async (route) => {
      asked.push(new URL(route.request().url()).searchParams.get('month'));
      await pressed;
      await route.continue();
    });
    await page.goBack();
    await expect.poll(() => asked).toEqual([String(monthNow('back'))]);
    await page.goBack();
    answer();
    await expect(page).toHaveURL(address('many'));
  };
  await twice();
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await at(page, 1).click();
  await shows(page, 1);
  await page.keyboard.press('Escape');

  // A link is pressed while the wrong month stands there, and its page takes longer than the list waits.
  await page.unrouteAll();
  await twice();
  await expect(wrong).toBeVisible();
  await page.route((url) => url.pathname === '/dashboard/inbox' && url.searchParams.has('_rsc'), after(2_500));
  await page.getByRole('link', { name: 'חשבוניות נכנסות', exact: true }).click();
  await page.waitForURL('**/dashboard/inbox', COLD);
  await page.goBack();
  await expect(page).toHaveURL(address('many'));
  await expect(rows(page)).toHaveCount(PAGE_SIZE);

  // Or the month's arrow, which counts from the month on screen.
  await page.unrouteAll();
  await onRead(page, after(2_500));
  await page.evaluate((url) => history.replaceState(null, '', url), address('late'));
  await prev.click();
  await expect(wrong).toBeVisible();
  await page.waitForTimeout(2_000);
  await expect(page).toHaveURL(address('back'));
  await done(page);
});

test('a phone: Back into the sheet over a list that could not be read again says so in the sheet, aloud too, each time that it fails', async ({ browser }) => {
  const page = await open(browser, address('many'), PHONE);
  await page.waitForTimeout(1_200); // the list reads again what was on the screen for more than a second
  await at(page, 1).tap();
  await shows(page, 1);
  await sheet(page).getByRole('link', { name: 'פתחו את החשבונית' }).tap();
  await expect(page.getByTestId('cockpit-title')).toBeVisible(COLD);
  await onReread(page, (route) => route.fulfill({ status: 400, json: proceduresOf(route).map(refusal) }));
  await page.goBack();
  await shows(page, 1);
  const [line, status, retry] = [sheet(page).getByText(OLDER).last(), sheet(page).getByRole('status'), sheet(page).getByRole('button', { name: 'נסו שוב' })];
  await expect(status).toHaveText(OLDER);
  await expect(line).toBeInViewport({ ratio: 1 });
  await expect(retry).toBeInViewport({ ratio: 1 });
  // Failed once more: heard once more.
  await status.evaluate((el) => {
    const heard: string[] = [];
    new MutationObserver(() => heard.push(el.textContent!)).observe(el, { childList: true, characterData: true, subtree: true });
    Object.assign(window, { heard });
  });
  await retry.tap();
  await expect(title(page), 'the focus stays in the sheet').toBeFocused();
  await expect.poll(() => page.evaluate(() => (window as unknown as { heard: string[] }).heard)).toEqual(['', OLDER]);
  await page.unroute(REREAD);
  await page.waitForTimeout(500); // sooner it would be the second tap of a double one
  await retry.tap();
  await expect(sheet(page)).not.toContainText(OLDER);
  await expect(title(page)).toBeFocused();
  await shows(page, 1);
  await done(page);
});

test('a read that has no answer after a while has failed: the list says that it is older, and no longer once a person left it and it is read again', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await page.waitForTimeout(1_200); // the list reads again what was on the screen for more than a second
  const there = async () => {
    await pane(page).getByRole('link', { name: 'פתחו את החשבונית' }).click();
    await expect(page.getByTestId('cockpit-title')).toBeVisible(COLD);
  };
  await at(page, 1).click();
  await there();
  await onReread(page, () => new Promise(() => {}));
  await page.goBack();
  await shows(page, 1);
  await expect(pane(page)).not.toContainText(OLDER);
  await expect(pane(page)).toContainText(OLDER, { timeout: 30_000 });
  await there();
  await page.unroute(REREAD);
  await onReread(page, slowly);
  await page.goBack();
  await shows(page, 1);
  await expect(pane(page), 'it is being read: nothing has failed yet').not.toContainText(OLDER, { timeout: 500 });
  await done(page);
});

test('a month that comes back with none of its invoices is another branch\'s, switched in another tab: the whole page is loaded anew, with the name above the list', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await page.waitForTimeout(1_200); // the list reads again what was on the screen for more than a second
  await at(page, 1).click();
  await pane(page).getByRole('link', { name: 'פתחו את החשבונית' }).click();
  await expect(page.getByTestId('cockpit-title')).toBeVisible(COLD);
  const other = 'ספק של סניף אחר';
  let drawn = false;
  await page.exposeFunction('drawn', () => (drawn = true));
  await page.evaluate((name) => {
    const look = () => document.body.textContent!.includes(name) && (window as unknown as { drawn: () => void }).drawn();
    new MutationObserver(look).observe(document.body, { childList: true, characterData: true, subtree: true });
  }, other);
  // The answer does not say which branch it is of.
  await onReread(page, async (route) => {
    const response = await route.fetch();
    const parts = (await response.json()) as { result: { data: { json: { rows: object[] } } } }[];
    parts[proceduresOf(route).indexOf('invoices.list')]!.result.data.json.rows.forEach((row, i) =>
      Object.assign(row, { id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, supplierName: other }),
    );
    await route.fulfill({ response, json: parts });
  });
  await mark(page);
  await page.goBack();
  await expect.poll(() => isMarked(page).catch(() => true), { ...COLD, message: 'the page was loaded anew' }).toBe(false);
  await settled(page);
  await shows(page, 1);
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  expect(drawn, 'nothing of the other branch stood under the name of this one').toBe(false);
  await done(page);
});

test('who comes back to the tab after half a minute finds the list as it is by then; after less it is not read again', async ({ browser }) => {
  const page = await open(browser, address('many'));
  let reads = 0;
  await onReread(page, async (route) => {
    reads += 1;
    const response = await route.fetch();
    const parts = (await response.json()) as { result: { data: { json: { rows: object[] } } } }[];
    Object.assign(parts[proceduresOf(route).indexOf('invoices.list')]!.result.data.json.rows[0]!, { supplierName: `ספק ${reads}` });
    await route.fulfill({ response, json: parts });
  });
  const first = page.locator('tbody tr').first();
  await comeBack(page, 15_000);
  await page.waitForTimeout(700);
  expect(reads).toBe(0);
  await comeBack(page, 16_000);
  await expect(first).toContainText('ספק 1');
  await comeBack(page, 15_000);
  await page.waitForTimeout(700);
  expect(reads).toBe(1);
  await done(page);
});

test('a sign-in that ran out on the invoice: Back brings the list, the shell asks for it over the list, and the month is read again once it is there', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await page.waitForTimeout(1_200); // the list reads again what was on the screen for more than a second
  const asked = unanswered(page);
  await at(page, 1).click();
  await pane(page).getByRole('link', { name: 'פתחו את החשבונית' }).click();
  await expect(page.getByTestId('cockpit-title')).toBeVisible(COLD);
  // Every answer renews the sign-in: one that is still on its way would bring it back.
  await expect.poll(() => page.waitForTimeout(500).then(() => asked.size), COLD).toBe(0);
  const cookies = await page.context().cookies();
  await page.context().clearCookies({ name: /authjs|next-auth/ });
  await page.goBack();
  await expect(page.getByTestId('reauth-sheet')).toBeVisible(COLD);
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  // Signed in from another tab: the sheet looks for it by itself.
  const again = page.waitForResponse((r) => REREAD.test(r.url()) && r.ok());
  await page.context().addCookies(cookies);
  await expect(page.getByTestId('reauth-sheet')).toBeHidden();
  await again;
  await shows(page, 1);
  await expect(page.getByTestId('invoice-register').locator('[data-banner]')).toHaveCount(0);
  await done(page);
});

test('Back from a screen that read the server again brings the list with its search all the same; a link to the same address starts without it', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await search(page).fill('k-1');
  await expect(rows(page)).toHaveCount(10);
  await at(page, 9).click();
  await shows(page, 9);
  const invoice = new RegExp(`/dashboard/invoices/${fx.many[9]}\\?`);
  await pane(page).getByRole('link', { name: 'פתחו את החשבונית' }).click();
  await page.waitForURL(invoice);
  await readAgain(page, fx.many[9]!);

  await onRead(page, slowly);
  await page.goBack();
  await page.waitForTimeout(700);
  expect(await rows(page).count(), 'nothing is kept of the list: it is on its way').toBe(0);
  await shows(page, 9);
  await expect(search(page)).toHaveValue('k-1');
  await expect(rows(page)).toHaveCount(10);

  await pane(page).getByRole('link', { name: 'פתחו את החשבונית' }).click();
  await page.waitForURL(invoice);
  await router(page, 'push', address('many'));
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await expect(search(page)).toHaveValue('');
  await done(page);
});

test('with no connection the list stays: the months rest, a summary says that a part is missing, and goes on by itself when the network is back', async ({ browser }) => {
  const page = await open(browser, address('many'));
  await mark(page);
  await page.context().setOffline(true);
  await expect(page.getByTestId('offline-chip')).toBeVisible();
  await page.getByRole('link', { name: 'החודש הקודם' }).click();
  await at(page, 1).click();
  await shows(page, 1);
  await expect(pane(page)).toContainText('חלק מהנתונים לא נטען.');
  await expect(pane(page).locator('[aria-busy="true"]'), 'no grey bars that wait for nothing').toHaveCount(0);
  await page.waitForTimeout(500); // what the arrow would do
  await expect(page).toHaveURL(address('many', `&sel=${fx.many[1]}`));
  expect(await isMarked(page), 'the list was not left').toBe(true);
  const again = page.waitForResponse(REREAD);
  await page.context().setOffline(false);
  await again; // the list too: more may have been decided meanwhile
  await expect(pane(page)).toContainText('פער של');
  await expect(pane(page)).not.toContainText('חלק מהנתונים לא נטען.');
  await done(page);
});

test('Back from the approvals desk shows what was decided there: the row, the card and the sentence are read again, whatever is pressed meanwhile', async ({ browser }) => {
  const page = await open(browser, address('back'));
  const row = page.locator(`tr[data-row-id="${fx.back}"]`);
  const sentence = page.getByTestId('register-lead').locator('p');
  await expect(row.locator('[data-col="who"]')).toContainText('אצלכם');
  await page.waitForTimeout(1_200); // the list reads again what was on the screen for more than a second
  await row.click();
  await pane(page).getByRole('link', { name: 'להחלטה', exact: true }).click();
  await page.waitForURL(/\/dashboard\/approvals\?invoice=/);
  await withSql((sql) => decide(sql, fx.back));
  let reads = 0;
  let answer = () => {};
  const looked = new Promise<void>((now) => (answer = now));
  await onReread(page, async (route) => {
    reads += 1;
    await looked;
    await route.continue();
  });
  await page.goBack();
  await expect.poll(() => reads).toBe(1);
  // The summary has its answers before the list has: it knows what was decided, and finds no more the gap that its row
  // still tells of. Nothing failed: the row is on its way.
  await expect(pane(page)).toContainText('נוסף לבקשת הזיכוי');
  await expect(row.locator('[data-col="who"]')).toContainText('אצלכם');
  await expect(pane(page)).not.toContainText('חלק מהנתונים לא נטען.');
  // The press closes the summary and changes the address: neither calls the read off.
  await card(page, 'all').click();
  answer();
  await expect(row.locator('[data-col="who"]')).toContainText('הפער: נוסף לבקשת הזיכוי');
  expect(reads).toBe(1);
  await expect(card(page, 'r-owner')).toHaveCount(0);
  await expect(card(page, 'ok')).toHaveAttribute('data-count', '1');
  await expect(sentence).toHaveText(`אין פערים פתוחים ב${await page.getByTestId('register-month').innerText()}.`);
  await row.click();
  await expect(pane(page)).toContainText('נוסף לבקשת הזיכוי');
  await done(page);
});

test('a gap that was decided elsewhere while the list stood open: its summary says that a part is missing, and "נסו שוב" reads the list again', async ({ browser }) => {
  const page = await open(browser, address('late'));
  const row = page.locator(`tr[data-row-id="${fx.late}"]`);
  await expect(row.locator('[data-col="who"]')).toContainText('אצלכם');
  await withSql((sql) => decide(sql, fx.late));
  await row.click();
  await pane(page).getByRole('button', { name: 'נסו שוב' }).click();
  await expect(row.locator('[data-col="who"]')).toContainText('הפער: נוסף לבקשת הזיכוי');
  await expect(card(page, 'r-owner')).toHaveCount(0);
  await expect(pane(page)).toContainText('נוסף לבקשת הזיכוי');
  await expect(pane(page).getByRole('link')).toHaveText(['פתחו את החשבונית']);
  await expect(title(page)).toBeFocused();
  await done(page);
});
