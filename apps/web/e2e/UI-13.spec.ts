import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { hashPassword } from '@restomatch/crypto';
import { e2eSql } from './helpers';

/**
 * UI-13 · the approvals (improvements 2 and 6 of the nine approved 02.01.2027, and the names of the approvals), measured
 * as a person sees them, so a later change cannot bring the old form back:
 *   2 · on a phone one sees what one decides about: the gap's name, its item and the quantities stand above the decision
 *       bar without a scroll, in one restaurant and in a chain, also with the undo in the bar; the branches are one line
 *       below the gap; one line of the bar says on what it acts; a desk keeps its form;
 *   6 · every number of the window that counts gaps goes down with the decision, once, and comes back with its undo, for
 *       every kind of decision and from the invoice screen too; the empty desk offers the next step only where there is
 *       one; home and the approvals count the same gaps in the same words, also after Back;
 *   4 · a name is never cut inside a number, and touching its row shows all of it.
 *
 * Fixture: three restaurants of its own (one alone, two of a chain), their three users and their gaps (`UI13E …`),
 * created and removed here. The demo restaurant is not touched. Each user signs in once.
 */

const DESK = { width: 1440, height: 900 };
const TABLET = { width: 820, height: 1180 };
const PHONE = { width: 390, height: 844 };
const SMALL = { width: 360, height: 640 };
const PASSWORD = 'UI13e-Only-2027!';
/** A number that counts a decided gap is gone within this, from the server's answer. The approved figure, 2 seconds from
 *  the press, is the built app's; these checks run on a development server. */
const SOON = 5_000;

const ALONE = 'UI13E ביסטרו';
const HERE = 'UI13E קבוצה צפון';
const NEXT = 'UI13E קבוצה דרום';
const HEARTBEAT = 'e2e-ui-13';
const LONG_NAME = 'גבינה צהובה עמק פרוסה 28% שומן, אריזה מוסדית 1.5 ק״ג, מגש 12 × 500 גר׳, משק הגליל והגולן';

// A part that is missing says so soon, not at the end of the test.
test.use({ actionTimeout: 15_000 });

type Who = 'owner' | 'manager' | 'chain';
const MAIL: Record<Who, string> = { owner: 'ui13e-owner@e2e.test', manager: 'ui13e-manager@e2e.test', chain: 'ui13e-chain@e2e.test' };

/** The gaps of each restaurant: item, ₪, whose, and the invoice they stand on. */
type Gap = [key: string, item: string, ils: number, whose: 'owner' | 'manager', invoice: string];
const GAPS = {
  alone: [
    ['mine', 'עגבניות שרי', 40, 'owner', 'UI13E-1'],
    ['small1', 'חומוס גרגירים', 20, 'manager', 'UI13E-2'],
    ['small2', 'טחינה גולמית', 30, 'manager', 'UI13E-2'],
    ['pass', 'שמן זית כתית', 60, 'manager', 'UI13E-3'],
  ],
  here: [
    ['first', 'עגבניות שרי', 100, 'owner', 'UI13E-4'],
    ['last', 'בירה מהחבית — חבית 30 ל׳', 40, 'owner', 'UI13E-5'],
  ],
  next: [
    ['long', LONG_NAME, 61.5, 'owner', 'UI13E-6'],
    ['other', 'קמח לבן', 18.5, 'manager', 'UI13E-7'],
  ],
} satisfies Record<string, Gap[]>;

type Sql = ReturnType<typeof e2eSql>;
const place = { alone: '', here: '', next: '' };
let gaps: Record<string, { id: string; invoice: string }> = {};

/** Every gap of the fixture and what the presses wrote, in FK order; the restaurants stay. */
async function clearGaps(sql: Sql) {
  const mine = sql`select id from restaurants where name like 'UI13E %'`;
  await sql`delete from recovery_events where claim_id in (select id from recovery_claims where restaurant_id in (${mine}))`;
  await sql`delete from recovery_claims where restaurant_id in (${mine})`;
  await sql`delete from notifications_outbox where restaurant_id in (${mine})`;
  await sql`delete from activity_events where restaurant_id in (${mine})`;
  await sql`delete from audit_log where restaurant_id in (${mine})`;
  await sql`delete from discrepancies where restaurant_id in (${mine})`;
  await sql`delete from match_runs where restaurant_id in (${mine})`;
  await sql`delete from invoice_lines where invoice_id in (select id from invoices where restaurant_id in (${mine}))`;
  await sql`delete from invoices where restaurant_id in (${mine})`;
  await sql`delete from suppliers where restaurant_id in (${mine})`;
}

async function removeAll(sql: Sql) {
  await clearGaps(sql);
  await sql`delete from worker_heartbeats where worker_id = ${HEARTBEAT}`;
  await sql`delete from restaurants where name like 'UI13E %'`;
  await sql`delete from billing_accounts where name = 'UI13E'`;
  await sql`delete from users where email like 'ui13e-%@e2e.test'`;
}

/** The gaps as they are at the start of every check. */
async function freshGaps(sql: Sql) {
  await clearGaps(sql);
  gaps = {};
  for (const where of ['alone', 'here', 'next'] as const) {
    const rid = place[where];
    await sql`update restaurants set settings = ${sql.json({ features: { all: true } })} where id = ${rid}`;
    const [sup] = await sql<{ id: string }[]>`
      insert into suppliers (restaurant_id, name, business_id, payment_terms) values (${rid}, 'ירקות השרון', '514200110', 'שוטף + 30') returning id`;
    const invoices = new Map<string, { inv: string; run: string }>();
    for (const [key, item, ils, whose, number] of GAPS[where] as Gap[]) {
      let on = invoices.get(number);
      if (!on) {
        const [inv] = await sql<{ id: string }[]>`
          insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, total_incl_vat, status, source)
          values (${rid}, ${sup!.id}, ${number}, now() - interval '4 days', now() + interval '20 days', 1000, 1180, 'matched', 'manual') returning id`;
        const [run] = await sql<{ id: string }[]>`
          insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount) values (${rid}, ${inv!.id}, 'major', 0) returning id`;
        on = { inv: inv!.id, run: run!.id };
        invoices.set(number, on);
      }
      const [line] = await sql<{ id: string }[]>`
        insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
        values (${on.inv}, ${item}, 10, 'ק״ג', ${ils / 5}, ${ils * 2}) returning id`;
      const [gap] = await sql<{ id: string }[]>`
        insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value, tolerance_used, requires_role, resolution_status, invoice_line_id)
        values (${on.run}, ${rid}, 'PRICE_HIGHER', ${whose === 'owner' ? 'block' : 'warn'}, ${ils}, ${ils / 10}, ${ils / 5}, 'price: ±2% or ₪5', ${whose}, 'open', ${line!.id})
        returning id`;
      gaps[key] = { id: gap!.id, invoice: on.inv };
    }
  }
}

const db = async <T>(run: (sql: Sql) => Promise<T>): Promise<T> => {
  const sql = e2eSql();
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
};

test.beforeAll(() =>
  db(async (sql) => {
    await removeAll(sql); // a crashed run's leftovers
    const hash = await hashPassword(PASSWORD);
    const user = {} as Record<Who, string>;
    for (const who of Object.keys(MAIL) as Who[]) {
      const [u] = await sql<{ id: string }[]>`insert into users (email, name, email_verified) values (${MAIL[who]}, 'UI13E', now()) returning id`;
      user[who] = u!.id;
      await sql`insert into user_credentials (user_id, password_hash, password_updated_at) values (${u!.id}, ${hash}, now())`;
    }
    const [account] = await sql<{ id: string }[]>`insert into billing_accounts (name, owner_user_id) values ('UI13E', ${user.chain}) returning id`;
    for (const [where, name, billing] of [['alone', ALONE, null], ['here', HERE, account!.id], ['next', NEXT, account!.id]] as const) {
      const [r] = await sql<{ id: string }[]>`insert into restaurants (name, billing_account_id) values (${name}, ${billing}) returning id`;
      place[where] = r!.id;
    }
    await sql`insert into memberships (user_id, restaurant_id, role) values
      (${user.owner}, ${place.alone}, 'owner'), (${user.manager}, ${place.alone}, 'manager'),
      (${user.chain}, ${place.here}, 'owner'), (${user.chain}, ${place.next}, 'owner')`;
    await sql`delete from rate_limit_counters where key like 'login:%'`; // the shared sign-in budget (helpers.ts)
    // A worker that answers: without one every page starts with the line "העיבוד מתעכב".
    await sql`insert into worker_heartbeats (worker_id, host, pid, workers, started_at, beat_at)
      values (${HEARTBEAT}, 'e2e', 1, 1, now(), now() + interval '1 hour')`;
  }),
);
test.beforeEach(() => db(freshGaps));
test.afterAll(() => db(removeAll));

/* ───────────────────────────── helpers ───────────────────────────── */

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
const states = new Map<Who, StorageState>();
async function stateFor(browser: Browser, who: Who): Promise<StorageState> {
  const known = states.get(who);
  if (known) return known;
  const baseURL = test.info().project.use.baseURL!;
  const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    await ctx.addCookies([
      { name: 'rm_locale', value: 'he', url: baseURL },
      { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
    ]);
    const csrf = (await (await ctx.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
    const res = await ctx.request.post('/api/auth/callback/credentials', {
      form: { email: MAIL[who], password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
      maxRedirects: 0,
    });
    expect(res.status(), `password sign-in for ${who}`).toBeLessThan(400);
    if (who === 'chain') await ctx.request.get(`/dashboard/go?r=${place.here}&to=/dashboard/approvals`);
    const state = await ctx.storageState();
    states.set(who, state);
    return state;
  } finally {
    await ctx.close();
  }
}

/** A fresh page of `who`; below 1024 px it is a phone's or a tablet's: it has touch. */
async function as(browser: Browser, who: Who, viewport: { width: number; height: number }, drive: (page: Page) => Promise<void>) {
  const touch = viewport.width < 1024;
  const ctx = await browser.newContext({
    baseURL: test.info().project.use.baseURL!,
    viewport,
    hasTouch: touch,
    isMobile: touch,
    storageState: await stateFor(browser, who),
  });
  try {
    await drive(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

const words = (text: string | null | undefined) => (text ?? '').replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
const evidence = (page: Page) => page.getByTestId('approval-evidence');
const bar = (page: Page) => page.getByTestId('decision-bar');
const approve = (page: Page) => bar(page).getByTestId('decide-approve');

/** The page answers a press: React holds it, and the 350 ms of one answer per press have passed. */
async function answers(page: Page, part: Locator) {
  await expect(part).toBeVisible();
  await expect.poll(() => part.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactFiber'))), { message: 'hydrated' }).toBe(true);
  await page.waitForTimeout(400);
}
async function openDesk(page: Page, path = '/dashboard/approvals') {
  await page.goto(path);
  await answers(page, bar(page));
}

/** Top and bottom of what the eye looks for, in the window as it stands. */
async function places(page: Page) {
  return page.evaluate(() => {
    const at = (el: Element | null | undefined) => {
      const r = el?.getClientRects().length ? el.getBoundingClientRect() : null;
      return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null;
    };
    const gap = document.querySelector('[data-testid="approval-evidence"]')!;
    const name = gap.querySelector('[data-desk-heading]');
    return {
      name: at(name),
      item: at(name?.nextElementSibling),
      /** The row of the quantities: ordered, received and billed. */
      quantities: at(gap.querySelector('table tbody tr')),
      table: at(gap.querySelector('table')),
      who: at(gap.querySelector('[data-testid="desk-who"]')),
      bar: at(document.querySelector('[data-testid="decision-bar"]')),
      scrolled: Math.round(window.scrollY),
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

/* ───────────────────────────── 2 · what one decides about is in sight ───────────────────────────── */

const FACES = [
  { who: 'owner', gap: 'mine' },
  { who: 'manager', gap: 'pass' },
  { who: 'chain', gap: 'first' },
] as const;

for (const { who, gap } of FACES) {
  test(`2 · ${who} on a phone: the gap's name and item above the bar, without a scroll; the quantities too at 390`, async ({ browser }) => {
    for (const viewport of [PHONE, SMALL]) {
      await as(browser, who, viewport, async (page) => {
        for (const path of ['/dashboard/approvals', `/dashboard/approvals/${gaps[gap]!.invoice}`]) {
          const where = `${viewport.width} · ${path.length > 25 ? 'one invoice' : 'desk'}`;
          await openDesk(page, path);
          const at = await places(page);
          expect(at.scrolled, where).toBe(0);
          expect(at.sideways, where).toBe(0);
          expect(at.name!.top, where).toBeGreaterThan(56); // under the head of the app
          expect(at.item!.bottom, `${where}: name and item above the bar`).toBeLessThanOrEqual(at.bar!.top);
          if (viewport !== PHONE) continue;
          // The approved drawing: the name at 368, the quantities at 491, an owner's bar from 652 (a manager's from 626).
          expect(at.name!.top, where).toBeLessThanOrEqual(376);
          expect(at.quantities!.bottom, `${where}: the quantities above the bar`).toBeLessThanOrEqual(at.bar!.top);
          expect(at.bar!.top, `${where}: the bar`).toBeGreaterThanOrEqual(who === 'manager' ? 615 : 640);
        }
      });
    }
  });
}

test('2 · after a decision the next gap stands above the bar with its quantities and its prices, also while the undo is in it', async ({ browser }) => {
  for (const [who, viewport] of [['chain', PHONE], ['chain', SMALL], ['manager', PHONE], ['manager', SMALL]] as const) {
    await db(freshGaps);
    await as(browser, who, viewport, async (page) => {
      await openDesk(page);
      const first = await evidence(page).getAttribute('data-id');
      await approve(page).tap();
      await expect(bar(page).getByTestId('approvals-undo-button')).toBeVisible();
      await expect(evidence(page)).not.toHaveAttribute('data-id', first!);
      await expect
        .poll(async () => {
          const at = await places(page);
          return at.name!.top >= 56 && at.table!.bottom <= at.bar!.top;
        }, { message: `${who} ${viewport.width}: from the name to the last row of the table` })
        .toBe(true);
    });
  }
});

test('2 · the order of the eye is the order of the page: on a phone who decides is below the table, at a desk above it', async ({ browser }) => {
  for (const viewport of [PHONE, TABLET, DESK]) {
    await as(browser, 'owner', viewport, async (page) => {
      await openDesk(page);
      const tableFirst = await evidence(page).evaluate((el) => {
        const table = el.querySelector('table')!;
        return Boolean(table.compareDocumentPosition(el.querySelector('[data-testid="desk-who"]')!) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
      const at = await places(page);
      expect(at.table!.top < at.who!.top, `${viewport.width}: seen`).toBe(viewport !== DESK);
      expect(tableFirst, `${viewport.width}: read`).toBe(viewport !== DESK);
    });
  }
});

test('2 · the branches: one line below the gap on a phone, with every figure and the way in; the strip at a desk', async ({ browser }) => {
  await as(browser, 'chain', PHONE, async (page) => {
    await openDesk(page);
    await expect(page.getByTestId('branch-strip-approvals')).toBeHidden();
    const fold = page.getByTestId('branch-fold');
    await expect(fold).toHaveJSProperty('open', false);
    expect(words(await fold.getByTestId('branch-fold-toggle').innerText())).toBe('לפי סניף · 2 להחלטה בסניף השני');
    const box = async (l: Locator) => (await l.boundingBox())!;
    expect((await box(fold)).y).toBeGreaterThanOrEqual((await box(evidence(page))).y + (await box(evidence(page))).height);
    expect((await box(fold.getByTestId('branch-fold-toggle'))).height).toBeGreaterThanOrEqual(44);
    await fold.getByTestId('branch-fold-toggle').tap();
    const rows = fold.getByTestId('branch-fold-row');
    await expect(rows).toHaveCount(2);
    for (const [where, name, figure] of [['here', HERE, '2 להחלטה · 140 ₪'], ['next', NEXT, '2 להחלטה · 80 ₪']] as const) {
      const row = words(await fold.locator(`[data-branch="${place[where]}"]`).innerText());
      expect(row).toContain(name);
      expect(row).toContain(figure);
    }
    await expect(fold.locator(`[data-branch="${place.next}"]`).getByRole('button')).toBeVisible();
  });
  await as(browser, 'chain', DESK, async (page) => {
    await openDesk(page);
    await expect(page.getByTestId('branch-strip-approvals')).toBeVisible();
    await expect(page.getByTestId('branch-strip-row')).toHaveCount(2);
    await expect(page.getByTestId('branch-fold')).toBeHidden();
  });
});

test('2 · the bar says on which item it acts, on one line, a long name cut between its words; not at a desk', async ({ browser }) => {
  await as(browser, 'owner', PHONE, async (page) => {
    await openDesk(page);
    expect(words(await page.getByTestId('desk-item-line').innerText())).toBe('הפער 40.00 ₪ לפני מע״מ · עגבניות שרי');
  });
  await as(browser, 'chain', PHONE, async (page) => {
    await page.goto(`/dashboard/go?r=${place.next}&to=/dashboard/approvals`);
    await answers(page, bar(page));
    const line = page.getByTestId('desk-item-line');
    expect(words(await line.textContent())).toBe(`הפער 61.50 ₪ לפני מע״מ · ${LONG_NAME}`);
    expect((await line.boundingBox())!.height).toBeLessThanOrEqual(24);
    await wholeNumbers(line.locator('[data-cut-name]'), 1);
  });
  await as(browser, 'owner', DESK, async (page) => {
    await openDesk(page);
    await expect(page.getByTestId('desk-item-line')).toBeHidden();
  });
});

/* ───────────────────────────── 6 · the numbers go down, and come back ───────────────────────────── */

/** What the window says of the gaps to decide: the menu (a phone's bottom bar), and the row of the branch one works in. */
const counted = (page: Page) =>
  page.evaluate(() => {
    const seen = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => e.textContent ?? '')
        .join(' ')
        .replace(/[\u200e\u200f\u2066-\u2069]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return { menu: seen('nav a[href="/dashboard/approvals"]'), branch: seen('[data-testid="branch-strip-figure"]') };
  });
type Counted = Awaited<ReturnType<typeof counted>>;

/** Keeps every state the numbers went through, from now on. */
async function follow(page: Page) {
  const seen: Counted[] = [await counted(page)];
  let on = true;
  const watching = (async () => {
    while (on) {
      const now = await counted(page).catch(() => null);
      if (now && JSON.stringify(now) !== JSON.stringify(seen.at(-1))) seen.push(now);
      await page.waitForTimeout(25).catch(() => undefined);
    }
  })();
  return {
    /** Each number's own states, in order. */
    async done() {
      on = false;
      await watching;
      const own = (key: keyof Counted) => seen.map((s) => s[key]).filter((v, i, all) => v !== all[i - 1]);
      return { menu: own('menu'), branch: own('branch') };
    },
  };
}
const say = (n: number, ils: number) => (n === 0 ? null : { items: n === 1 ? 'פריט אחד' : `${n} פריטים`, ils: `${ils} ₪` });

/** The menu (and the branch's row, in a chain) say `n` gaps and `ils`, soon. */
async function expectCounted(page: Page, n: number, ils: number, why: string, chain = false) {
  await expect
    .poll(async () => {
      const now = await counted(page);
      const wanted = say(n, ils);
      const menu = wanted ? now.menu.includes(wanted.items) && now.menu.includes(wanted.ils) : !/\d/.test(now.menu);
      return menu && (!chain || now.branch === `${n} להחלטה · ${ils} ₪`) ? 'ok' : JSON.stringify(now);
    }, { message: why, timeout: SOON, intervals: [50] })
    .toBe('ok');
}

test('6 · a chain owner at a desk: every number goes down with each decision, once, and comes back with the undo', async ({ browser }) => {
  await as(browser, 'chain', DESK, async (page) => {
    await openDesk(page);
    await expectCounted(page, 2, 140, 'at the start', true);
    await page.getByTestId('bell-trigger').click();
    await expect(page.getByTestId('bell-item-decision')).toBeVisible();
    await page.keyboard.press('Escape');

    for (const [n, before, after] of [[1, 140, 40], [0, 40, 0]] as const) {
      const steps = await follow(page);
      await approve(page).click();
      await expect(page.getByTestId('approvals-undo-button')).toBeVisible();
      await expectCounted(page, n, after, `${n} left`, true);
      await page.waitForTimeout(700); // an old answer would land by now
      const went = await steps.done();
      expect(went.branch, 'the branch: once').toEqual([`${n + 1} להחלטה · ${before} ₪`, `${n} להחלטה · ${after} ₪`]);
      expect(went.menu, 'the menu: once').toHaveLength(2);
    }

    // Nothing is left to decide: no number of the window counts a gap, and the bell has no row of decisions.
    await expect(page.getByTestId('approvals-empty')).toBeVisible();
    await expect(page.locator('a[data-nav-key="approvals"] [data-nav-badge]')).toHaveCount(0);
    await page.getByTestId('bell-trigger').click();
    await expect(page.getByTestId('bell-panel')).toBeVisible();
    await expect(page.getByTestId('bell-item-decision')).toHaveCount(0);
    await page.keyboard.press('Escape');

    const back = await follow(page);
    await page.getByTestId('approvals-undo-button').click();
    await expectCounted(page, 1, 40, 'the undo', true);
    expect((await back.done()).branch, 'back: once').toEqual(['0 להחלטה · 0 ₪', '1 להחלטה · 40 ₪']);
    await page.getByTestId('bell-trigger').click();
    await expect(page.getByTestId('bell-item-decision')).toContainText('פער אחד');
  });
});

test('6 · a manager on a phone: passing on, a whole invoice and its undo', async ({ browser }) => {
  await as(browser, 'manager', PHONE, async (page) => {
    await openDesk(page, `/dashboard/approvals?sel=${gaps.pass!.id}`);
    await expectCounted(page, 3, 110, 'at the start');
    await bar(page).getByTestId('decide-escalate').tap();
    await page.getByTestId('escalate-send').tap();
    await expectCounted(page, 2, 50, 'passed on to the owner');
    await page.waitForTimeout(400);
    await page.getByTestId('group-approve').tap();
    await expectCounted(page, 0, 0, 'the whole invoice');
    await page.getByTestId('approvals-undo-button').tap();
    await expectCounted(page, 2, 50, 'its undo');
  });
});

test('6 · a decision that fails, and one that somebody else made meanwhile', async ({ browser }) => {
  await as(browser, 'owner', DESK, async (page) => {
    await openDesk(page);
    await expectCounted(page, 4, 150, 'at the start');
    await page.route(/approvals\.approve/, (route) => route.abort());
    const steps = await follow(page);
    await approve(page).click();
    await expect(evidence(page)).toHaveAttribute('data-id', gaps.mine!.id);
    await page.waitForTimeout(1_500);
    expect((await steps.done()).menu, 'not decided: nothing moved').toHaveLength(1);
    await page.unroute(/approvals\.approve/);

    await db((sql) => sql`update discrepancies set resolution_status = 'accepted', resolved_at = now() where id = ${gaps.mine!.id}`);
    await answers(page, approve(page));
    await approve(page).click();
    await expectCounted(page, 3, 110, 'decided elsewhere: no longer counted');
  });
});

test('6 · from the invoice screen; home and the approvals are right after Back, and say the same', async ({ browser }) => {
  await as(browser, 'owner', DESK, async (page) => {
    const home = page.getByTestId('needs-decide-sub');
    const groups = () =>
      page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll<HTMLElement>('section[data-testid^="desk-group-"][data-open-excl]')].map((g) => [g.dataset.testid!.slice(11), Number(g.dataset.count)]),
        ),
      );
    await page.goto('/dashboard');
    await expect(home).toContainText('4 פערים: 1 אצלכם, 3 אצל הניהול');
    await page.getByTestId('needs-decide').click();
    await page.waitForURL('**/dashboard/approvals*');
    await answers(page, bar(page));
    expect(await groups(), 'the same gaps, with the same people').toMatchObject({ owner: 1, manager: 3 });

    await evidence(page).locator(`a[href*="/dashboard/invoices/${gaps.mine!.invoice}"]`).first().click();
    await page.waitForURL(`**/dashboard/invoices/${gaps.mine!.invoice}*`);
    await answers(page, page.getByTestId('decide-approve').first());
    await page.getByTestId('decide-approve').first().click();
    await expectCounted(page, 3, 110, 'decided on the invoice screen');

    await page.goBack();
    await page.waitForURL('**/dashboard/approvals*');
    await expect.poll(groups, { message: 'the desk after Back', timeout: 15_000 }).toMatchObject({ owner: 0, manager: 3 });
    await page.goBack();
    await page.waitForURL(/\/dashboard$/);
    await expect(home, 'home after Back').toContainText('3 פערים אצל הניהול', { timeout: 15_000 });
    await expectCounted(page, 3, 110, 'and the menu beside it');
  });
  await as(browser, 'manager', PHONE, async (page) => {
    await page.goto('/dashboard');
    await expect(page.getByTestId('needs-decide-sub')).toContainText('3 פערים אצלכם');
  });
});

test('6 · the empty desk offers the next step only where there is one', async ({ browser }) => {
  const step = (page: Page) => page.getByTestId('desk-next-step');
  const send = (page: Page) => step(page).getByRole('link');
  const fill = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
  const USUAL = 'פערים חדשים יופיעו כאן.';

  await as(browser, 'owner', PHONE, async (page) => {
    await db((sql) => sql`update discrepancies set resolution_status = 'rejected', resolved_at = now() where id in (${gaps.small1!.id}, ${gaps.small2!.id}, ${gaps.pass!.id})`);
    await openDesk(page);
    // Paid as billed: nothing to send, and no branch.
    await bar(page).getByTestId('decide-reject').tap();
    await page.locator('[data-reason-chip]').first().tap();
    await expect(page.getByTestId('approvals-empty')).toContainText(USUAL);
    await expect(step(page)).toHaveCount(0);
    await page.getByTestId('approvals-undo-button').tap();
    await answers(page, approve(page));
    await approve(page).tap();
    await expect(send(page)).toHaveText('שלחו את הבקשה');
    await expect(step(page)).toContainText('בקשת זיכוי אחת מחכה לשליחה.');
    await expect(page.getByTestId('approvals-empty')).not.toContainText(USUAL);
    await expect(send(page)).toHaveAttribute('href', '/dashboard/recovery?tab=send');
    expect(await fill(send(page)), 'without weight while the decision can be taken back').toBe('rgb(255, 255, 255)');

    // The credits desk is off: no offer. On again: the page opens with it, filled.
    const recovery = (on: boolean) =>
      db((sql) => sql`update restaurants set settings = ${sql.json({ features: { all: true, recovery: on } })} where id = ${place.alone}`);
    await recovery(false);
    await page.reload();
    await expect(page.getByTestId('approvals-empty')).toContainText(USUAL);
    await expect(step(page)).toHaveCount(0);
    await recovery(true);
    await page.reload();
    await expect(send(page)).toBeVisible();
    expect(await fill(send(page))).not.toBe('rgb(255, 255, 255)');
  });

  await as(browser, 'chain', DESK, async (page) => {
    await db((sql) => sql`update discrepancies set resolution_status = 'rejected', resolved_at = now() where id = ${gaps.first!.id}`);
    await openDesk(page);
    await approve(page).click();
    const branch = step(page).getByTestId('desk-next-branch');
    await expect(branch).toBeVisible();
    expect(words(await branch.innerText())).toContain(`${NEXT} 2 להחלטה · 80 ₪ עבדו כסניף הזה`);
    await expect(send(page)).toHaveText('שלחו את הבקשה');
    // No branch waits: only the request.
    await db((sql) => sql`update discrepancies set resolution_status = 'rejected', resolved_at = now() where restaurant_id = ${place.next}`);
    await page.reload();
    await expect(send(page)).toBeVisible();
    await expect(branch).toHaveCount(0);
  });
});

/* ───────────────────────────── 4 · names ───────────────────────────── */

/** The name takes `lines` at most, and every number of it stands on one line with the word it counts: shown or hidden whole. */
async function wholeNumbers(name: Locator, lines: number) {
  const seen = await name.evaluate((el) => {
    const line = parseFloat(getComputedStyle(el).lineHeight);
    const parts = [...el.children].filter((c) => /\d/.test(c.textContent ?? ''));
    return {
      lines: Math.round(el.getBoundingClientRect().height / line),
      numbers: parts.map((p) => p.textContent),
      broken: parts.filter((p) => getComputedStyle(p).display !== 'inline-block' || p.getBoundingClientRect().height > line * 1.5 || p.scrollWidth > p.clientWidth + 1).length,
    };
  });
  expect(seen.lines).toBeLessThanOrEqual(lines);
  expect(seen.numbers).toEqual(['28%', '1.5 ק״ג,', '12 × 500 גר׳,']);
  expect(seen.broken).toBe(0);
}

test('4 · a long name in the queue: two lines, no number cut, and its row opens it whole', async ({ browser }) => {
  await as(browser, 'chain', DESK, async (page) => {
    await page.goto(`/dashboard/go?r=${place.next}&to=${encodeURIComponent(`/dashboard/approvals?sel=${gaps.other!.id}`)}`);
    await answers(page, bar(page));
    const row = page.locator(`[data-testid="approval-row"][data-id="${gaps.long!.id}"]`);
    const name = row.locator('[data-cut-name]');
    expect(words(await name.textContent())).toBe(LONG_NAME);
    await wholeNumbers(name, 2);
    const hidden = () => name.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(await hidden(), 'longer than its two lines').toBeGreaterThan(4);
    await row.getByTestId('card-evidence').click();
    await expect.poll(hidden, { message: 'the picked row shows the whole name' }).toBeLessThanOrEqual(1);
  });
});
