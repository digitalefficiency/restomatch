import { execFileSync } from 'node:child_process';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { E2E_DATABASE_URL } from './env';
import { collectPageErrors, e2eSql, ensurePasswordUser } from './helpers';
import { seededMonthKey } from './seededMonth';

/**
 * UI-9 · the first days of a month. While the leak card shows a dash, one quiet line under it says what last month came
 * to and leads to its report, and the leak screen says the same. The sum is the one that report shows, and the line
 * promises a change exactly while the report says that the month is open.
 *
 * Four small restaurants of our own hold the state (gaps last month, a clean month, a closed month, a new restaurant; in
 * none of them was an invoice checked this month), so the day on which this runs does not matter. The unit test has the
 * words of every state: app/dashboard/home/__tests__/last-month.server.test.ts.
 */
const TZ = 'Asia/Jerusalem';
const LOCALES = ['he', 'en'] as const;
type Lang = (typeof LOCALES)[number];
const SCREENS = {
  390: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  1440: { viewport: { width: 1440, height: 900 } },
} as const;
type Width = keyof typeof SCREENS;

const PASSWORD = 'Ui-9-Month-Start-2026!';
const ROLES = ['owner', 'manager', 'bookkeeper', 'receiver', 'chef'] as const;
type Role = (typeof ROLES)[number];
const emailOf = (role: Role) => `${role}@e2e-ui-9.test`;

/** Invoices of last month: number, ₪ before VAT, and the gap found in it (null = checked, nothing found). */
const LAST_MONTH = {
  gaps: [['UI9-1', 8000, 1046.2], ['UI9-2', 900, 188.36], ['UI9-3', 500, null]],
  clean: [['UI9-4', 700, null]],
  closed: [['UI9-5', 3000, 420.35]],
  fresh: [],
} as const;
type Branch = keyof typeof LAST_MONTH;
const BRANCHES = Object.keys(LAST_MONTH) as Branch[];
const nameOf = (branch: Branch) => `UI-9 · ${branch}`;
/** 1,046.20 + 188.36 ₪. */
const GAPS_AGOROT = 123456;
const CLOSED_AGOROT = 42035;

const ids = {} as Record<Branch, string>;
const sessions = new Map<Role, Awaited<ReturnType<BrowserContext['storageState']>>>();
/** The month the invoices are in now ('YYYY-MM'), '' before the first fill. */
let filled = '';

async function withSql<T>(work: (sql: ReturnType<typeof e2eSql>) => Promise<T>): Promise<T> {
  const sql = e2eSql();
  try {
    return await work(sql);
  } finally {
    await sql.end();
  }
}

const ours = (sql: ReturnType<typeof e2eSql>) => sql`(select id from restaurants where name like 'UI-9 · %')`;

async function emptyMonths(sql: ReturnType<typeof e2eSql>) {
  await sql`delete from leak_month_corrections where restaurant_id in ${ours(sql)}`;
  await sql`delete from leak_month_snapshots where restaurant_id in ${ours(sql)}`;
  await sql`delete from match_runs where restaurant_id in ${ours(sql)}`; // discrepancies cascade
  await sql`delete from invoices where restaurant_id in ${ours(sql)}`;
}

async function wipe() {
  await withSql(async (sql) => {
    await emptyMonths(sql);
    await sql`delete from memberships where user_id in (select id from users where email like '%@e2e-ui-9.test')`;
    await sql`delete from restaurants where id in ${ours(sql)}`;
  });
}

/** One checked invoice, dated and received on the 12th of `month`. */
async function checkedInvoice(sql: ReturnType<typeof e2eSql>, restaurantId: string, month: string, number: string, before: number, gap: number | null) {
  const at = `${month}-12T09:00:00Z`;
  const vat = Math.round(before * 18) / 100;
  const [supplier] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${restaurantId} limit 1`;
  const [invoice] = await sql<{ id: string }[]>`
    insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source, created_at)
    values (${restaurantId}, ${supplier!.id}, ${number}, ${at}, ${before}, ${vat}, ${before + vat}, 'matched', 'manual', ${at}) returning id`;
  const [run] = await sql<{ id: string }[]>`
    insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount, run_at)
    values (${restaurantId}, ${invoice!.id}, ${gap === null ? 'clean' : 'major'}, ${gap ?? 0}, ${at}) returning id`;
  if (gap !== null) {
    await sql`insert into discrepancies (match_run_id, restaurant_id, type, severity, expected_value, actual_value, delta_amount, requires_role, created_at)
      values (${run!.id}, ${restaurantId}, 'PRICE_HIGHER', 'warn', 10, 12, ${gap}, 'manager', ${at})`;
  }
}

/** Every restaurant's last month, as the calendar in Israel has it now. */
async function fill(month: string) {
  await withSql(async (sql) => {
    await emptyMonths(sql);
    for (const branch of BRANCHES) {
      for (const [number, before, gap] of LAST_MONTH[branch]) await checkedInvoice(sql, ids[branch], month, number, before, gap);
    }
  });
  filled = month;
}

/** The night job itself, as if it ran on the 10th of this month: it closes last month. */
const closeLastMonth = (restaurantId: string) =>
  execFileSync(
    'pnpm',
    ['--filter', '@restomatch/worker', 'exec', 'tsx', '-e',
      `import { createDb } from '@restomatch/db';
       import { closeRestaurantMonths } from './src/jobs/leakMonthClose';
       closeRestaurantMonths(createDb(process.env.E2E_DATABASE_URL), '${restaurantId}', new Date('${seededMonthKey(0)}-10T12:00:00Z')).then(
         (res) => process.exit(res.closed.length === 1 && !res.failed.length ? 0 : 1), (e) => { console.error(e); process.exit(1); });`],
    { env: { ...process.env, E2E_DATABASE_URL, DATABASE_URL: E2E_DATABASE_URL }, stdio: 'pipe' },
  );

test.beforeAll(async () => {
  for (const role of ROLES) await ensurePasswordUser({ email: emailOf(role), password: PASSWORD });
  await wipe();
  await withSql(async (sql) => {
    for (const [order, branch] of BRANCHES.entries()) {
      const [restaurant] = await sql<{ id: string }[]>`
        insert into restaurants (name, settings) values (${nameOf(branch)}, ${sql.json({ features: { all: true } })}) returning id`;
      ids[branch] = restaurant!.id;
      await sql`insert into suppliers (restaurant_id, name, name_en) values (${ids[branch]}, 'ספק של UI-9', 'UI-9 supplier')`;
      // The owner has all four (the oldest membership is open after signing in), the others work in the first one.
      for (const role of branch === 'gaps' ? ROLES : (['owner'] as const)) {
        await sql`insert into memberships (user_id, restaurant_id, role, created_at)
          select id, ${ids[branch]}, ${role}, now() + make_interval(secs => ${order}) from users where email = ${emailOf(role)}`;
      }
    }
  });
});

test.afterAll(wipe);

/**
 * Nothing here may cross midnight in Israel: a month turns then, and on its closing day last month stops being open. Just
 * before midnight the test waits for it, and after a month has turned the invoices move with "last month".
 */
test.beforeEach(async () => {
  const day = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(t));
  const from = Date.now();
  if (day(from) !== day(from + 90_000)) {
    test.setTimeout(test.info().timeout + 95_000);
    while (day(Date.now()) === day(from)) await new Promise((r) => setTimeout(r, 250));
  }
  if (filled !== seededMonthKey(-1)) await fill(seededMonthKey(-1));
});

async function signedIn(browser: Browser, baseURL: string, role: Role, locale: Lang, width: Width, branch: Branch = 'gaps') {
  const context = await browser.newContext({ ...SCREENS[width], baseURL, ...(sessions.has(role) ? { storageState: sessions.get(role)! } : {}) });
  await context.addCookies([
    { name: 'rm_locale', value: locale, url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
  ]);
  const page = await context.newPage();
  const csrf = async () => ((await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string }).csrfToken;
  if (!sessions.has(role)) {
    const res = await page.request.post('/api/auth/callback/credentials', {
      form: { email: emailOf(role), password: PASSWORD, rememberMe: 'false', csrfToken: await csrf(), callbackUrl: '/dashboard' },
      maxRedirects: 0,
    });
    expect(res.status(), `${role} signs in`).toBeLessThan(400);
    sessions.set(role, await context.storageState());
  }
  if (branch !== 'gaps') {
    // As Auth.js's own client asks for it; the server checks the membership again.
    const res = await page.request.post('/api/auth/session', { data: { csrfToken: await csrf(), data: { activeRestaurantId: ids[branch] } } });
    expect(((await res.json()) as { user: { restaurantId: string } }).user.restaurantId, `${branch} is the open branch`).toBe(ids[branch]);
  }
  return { context, page, errors: collectPageErrors(page) };
}

/** As a person reads it: no direction marks, one kind of space, one line. */
async function read(at: Locator): Promise<string> {
  await expect(at).toBeVisible();
  return (await at.innerText())
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
const monthName = (locale: Lang) =>
  new Intl.DateTimeFormat(locale === 'he' ? 'he-IL' : 'en-GB', { month: 'long', timeZone: 'UTC' }).format(new Date(`${filled}-15T12:00:00Z`));
/** "Until the 10th", with the day that the month's report names; nothing once the month is not open. */
async function untilWhen(report: Page, locale: Lang): Promise<string> {
  const status = report.getByTestId('report-status');
  if ((await status.getAttribute('data-state')) !== 'open') return '';
  const day = Number(/(\d{2})[./]\d{2}[./]\d{4}/.exec(await read(status))![1]);
  return locale === 'he' ? ` עוד יכול להשתנות עד ה־${day} בחודש.` : ` It can still change until the ${day}th.`;
}
const reportPath = () => `/dashboard/reports/monthly?month=${filled}`;
/** A finger lands on it anywhere in 44 × 44 around its middle, also where the text itself is smaller. */
async function pressable(link: Locator): Promise<boolean> {
  await link.scrollIntoViewIfNeeded();
  return link.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    return [[x, y - 21], [x, y + 21], [x - 21, y], [x + 21, y]].every(([a, b]) => el.contains(document.elementFromPoint(a!, b!)));
  });
}
const line = (page: Page) => page.locator('#main-content').getByTestId('last-month');
const reportAgorot = async (page: Page) => Number(await page.getByTestId('report-number').getAttribute('data-agorot'));

for (const locale of LOCALES) {
  for (const width of [390, 1440] as const) {
    test(`owner · ${locale} · ${width}: the sum under the dash is the one of the report it leads to, and the leak screen says the same`, async ({ browser, baseURL }) => {
      const { context, page, errors } = await signedIn(browser, baseURL!, 'owner', locale, width);
      try {
        await page.goto('/dashboard');
        const card = page.getByTestId('leak-hero');
        await expect(card).toHaveAttribute('data-state', 'noData');
        await expect(card.getByTestId('leak-hero-amount')).toHaveText('—');
        await expect(line(page)).toBeVisible();
        const said = await read(line(page));
        await expect(card.getByTestId('last-month-sum')).toHaveAttribute('data-money-agorot', String(GAPS_AGOROT));
        // What the card said before is all there: title, hint and its one button.
        await expect(card.getByTestId('hero-nodata-cta')).toBeVisible();

        // Quiet: small words in one colour, no picture, no box of its own.
        const look = await line(page).evaluate((el) => {
          const size = (e: Element) => Number.parseFloat(getComputedStyle(e).fontSize);
          const inside = [el, ...el.querySelectorAll('*')];
          const dash = document.querySelector('[data-testid="leak-hero-amount"]')!;
          return {
            share: Math.max(...inside.map(size)) / size(dash),
            pictures: el.querySelectorAll('svg, img').length,
            boxes: inside.filter((e) => !/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(getComputedStyle(e).backgroundColor) || Number.parseFloat(getComputedStyle(e).borderTopWidth) > 0).length,
            red: inside.filter((e) => {
              const [r, g, b] = getComputedStyle(e).color.match(/[\d.]+/g)!.map(Number) as [number, number, number];
              return r - Math.max(g, b) > 40;
            }).length,
          };
        });
        expect(look.share, 'never near the size of the hero').toBeLessThan(0.6);
        expect(look).toMatchObject({ pictures: 0, boxes: 0, red: 0 });

        // The link opens that month's report, and the report shows this sum.
        const link = line(page).getByRole('link', { name: locale === 'he' ? `לדוח ${monthName(locale)}` : `${monthName(locale)} report`, exact: true });
        await expect(link).toHaveAttribute('href', reportPath());
        if (width === 390) expect(await pressable(link), 'a finger can press it').toBe(true);
        await link.click();
        await expect(page).toHaveURL(new RegExp(`/dashboard/reports/monthly\\?month=${filled}$`));
        expect(await reportAgorot(page)).toBe(GAPS_AGOROT);
        const words = locale === 'he' ? `ב${monthName(locale)}: 1,235 ₪ לפני מע״מ.` : `In ${monthName(locale)}: ₪1,235 before VAT.`;
        const until = await untilWhen(page, locale);
        expect(said).toBe(`${words}${until} ${locale === 'he' ? `לדוח ${monthName(locale)}` : `${monthName(locale)} report`}`);

        // The leak screen: the same line in its note, which keeps its own words and button.
        await page.goto('/dashboard/leaks');
        const note = page.getByTestId('leak-state');
        await expect(note).toHaveAttribute('data-state', 'noData');
        expect(await read(note.getByTestId('last-month'))).toBe(said);
        const there = note.getByTestId('last-month').getByRole('link');
        await expect(there).toHaveAttribute('href', reportPath());
        if (width === 390) expect(await pressable(there), 'a finger can press it here too').toBe(true);
        await expect(note.getByTestId('leak-state-cta')).toBeVisible();
        // A filter or another period asks another question.
        for (const query of ['?type=PRICE_HIGHER', '?p=ytd']) {
          await page.goto(`/dashboard/leaks${query}`);
          await expect(page.locator('[data-testid="leak-state"], [data-testid="leak-card"]').first()).toBeVisible();
          await expect(line(page), query).toHaveCount(0);
        }
        await page.goto('/dashboard/leaks?p=last_month');
        await expect(page.getByTestId('explorer-leak')).toBeVisible();
        await expect(page.getByTestId('explorer-leak')).toHaveAttribute('data-amount', String(GAPS_AGOROT / 100));
        await expect(line(page)).toHaveCount(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
}

test('owner: invoices that came in and still wait leave the dash and the line', async ({ browser, baseURL }) => {
  await withSql(async (sql) => {
    await sql`insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
      select ${ids.gaps}, id, 'UI9-WAITS', now(), 100, 18, 118, 'parsed', 'manual' from suppliers where restaurant_id = ${ids.gaps}`;
  });
  const { context, page } = await signedIn(browser, baseURL!, 'owner', 'he', 1440);
  try {
    await page.goto('/dashboard');
    const card = page.getByTestId('leak-hero');
    await expect(card).toHaveAttribute('data-state', 'pendingOnly');
    await expect(card.getByTestId('last-month-sum')).toHaveAttribute('data-money-agorot', String(GAPS_AGOROT));
    // A streamed card has its attributes before it is on the page, and its places only then.
    await expect(card.getByTestId('leak-hero-pending')).toBeVisible();
    const [dash, said, waits] = await card.evaluate((el) =>
      ['leak-hero-amount', 'last-month', 'leak-hero-pending'].map((id) => {
        const { top, bottom } = el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
        return { top, bottom };
      }),
    );
    expect(said!.top, 'right under the dash').toBeGreaterThanOrEqual(dash!.bottom);
    expect(waits!.top, 'above what still waits').toBeGreaterThanOrEqual(said!.bottom);
  } finally {
    await context.close();
    await withSql((sql) => sql`delete from invoices where restaurant_id = ${ids.gaps} and invoice_number = 'UI9-WAITS'`);
  }
});

test('the line is of the branch that is open: a clean month in words, and nothing in a new restaurant', async ({ browser, baseURL }) => {
  for (const locale of LOCALES) {
    const clean = await signedIn(browser, baseURL!, 'owner', locale, 390, 'clean');
    try {
      await clean.page.goto('/dashboard');
      const said = await read(line(clean.page));
      expect(said).toMatch(locale === 'he' ? new RegExp(`^ב${monthName(locale)}: אין דליפה · חשבונית אחת נבדקה\\.`) : new RegExp(`^In ${monthName(locale)}: No leak · 1 invoice checked\\.`));
      expect(said, 'a clean month is never a 0 or a ₪').not.toMatch(/₪|(?<!\d)0(?!\d)/);
      await line(clean.page).getByRole('link').click();
      await expect(clean.page).toHaveURL(new RegExp(`month=${filled}$`));
      expect(await reportAgorot(clean.page)).toBe(0);
    } finally {
      await clean.context.close();
    }
    const fresh = await signedIn(browser, baseURL!, 'owner', locale, 390, 'fresh');
    try {
      await fresh.page.goto('/dashboard');
      await expect(fresh.page.getByTestId('hero-nodata-cta')).toBeVisible();
      await expect(line(fresh.page)).toHaveCount(0);
      await fresh.page.goto('/dashboard/leaks');
      await expect(fresh.page.getByTestId('leak-state-cta')).toBeVisible();
      await expect(line(fresh.page)).toHaveCount(0);
    } finally {
      await fresh.context.close();
    }
  }
});

test('a closed month keeps its number and promises nothing', async ({ browser, baseURL }) => {
  closeLastMonth(ids.closed);
  // What is found after the closing is a correction beside the number, here and in the report.
  await withSql((sql) => checkedInvoice(sql, ids.closed, filled, 'UI9-LATE', 1000, 77));
  const { context, page } = await signedIn(browser, baseURL!, 'owner', 'he', 1440, 'closed');
  try {
    await page.goto('/dashboard');
    await expect(line(page).getByTestId('last-month-sum')).toHaveAttribute('data-money-agorot', String(CLOSED_AGOROT));
    expect(await read(line(page))).toBe(`ב${monthName('he')}: 420 ₪ לפני מע״מ. לדוח ${monthName('he')}`);
    await line(page).getByRole('link').click();
    await expect(page.getByTestId('report-status')).toHaveAttribute('data-state', 'closed');
    expect(await reportAgorot(page)).toBe(CLOSED_AGOROT);
  } finally {
    await context.close();
    filled = ''; // the next test starts from open months again
  }
});

test('without the monthly report the sum itself leads to last month on the leak screen', async ({ browser, baseURL }) => {
  const features = (monthlyReport: boolean) =>
    withSql((sql) => sql`update restaurants set settings = ${sql.json({ features: { all: true, monthlyReport } })} where id = ${ids.gaps}`);
  await features(false);
  const { context, page } = await signedIn(browser, baseURL!, 'owner', 'he', 390);
  try {
    const sum = line(page).getByTestId('last-month-sum').getByRole('link');
    for (const path of ['/dashboard/leaks', '/dashboard']) {
      await page.goto(path);
      await expect(line(page).getByRole('link')).toHaveCount(1);
      await expect(sum.locator('[data-money-figure]'), 'it looks like a link').toHaveCSS('text-decoration-line', 'underline');
      expect(await pressable(sum), `a finger can press it on ${path}`).toBe(true);
      const rows = await line(page).getByTestId('last-month-words').evaluate((el) => el.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(el).lineHeight));
      expect(Math.abs(rows - Math.round(rows)), 'the sentence keeps its lines').toBeLessThan(0.05);
    }
    await sum.click();
    await expect(page).toHaveURL(/\/dashboard\/leaks\?p=last_month$/);
    await expect(page.getByTestId('explorer-leak')).toHaveAttribute('data-amount', String(GAPS_AGOROT / 100));
  } finally {
    await context.close();
    await features(true);
  }
});

for (const role of ['manager', 'bookkeeper'] as const) {
  test(`${role}: no leak card on the home; the line and its report on the leak screen`, async ({ browser, baseURL }) => {
    const { context, page } = await signedIn(browser, baseURL!, role, 'he', 1440);
    try {
      await page.goto('/dashboard');
      await expect(page.locator(`[data-home="${role}"]`)).toBeVisible();
      await expect(page.getByTestId('leak-hero')).toHaveCount(0);
      await expect(line(page)).toHaveCount(0);
      await page.goto('/dashboard/leaks');
      await expect(line(page).getByTestId('last-month-sum')).toHaveAttribute('data-money-agorot', String(GAPS_AGOROT));
      await line(page).getByRole('link').click();
      await expect(page).toHaveURL(new RegExp(`month=${filled}$`));
      expect(await reportAgorot(page)).toBe(GAPS_AGOROT);
    } finally {
      await context.close();
    }
  });
}

for (const role of ['receiver', 'chef'] as const) {
  test(`${role}: never the line, its sum or the leak screen`, async ({ browser, baseURL }) => {
    const { context, page } = await signedIn(browser, baseURL!, role, 'he', 390);
    try {
      for (const path of ['/dashboard', '/dashboard/leaks']) {
        await page.goto(path);
        await expect(page.locator('#main-content')).toBeVisible();
        await expect(page.getByTestId('last-month')).toHaveCount(0);
        expect(await page.content(), path).not.toMatch(/1,23[45]|123456/);
      }
    } finally {
      await context.close();
    }
  });
}
