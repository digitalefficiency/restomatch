import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { consolidated } from '../lib/i18n/messages/consolidated';
import { ingest } from '../lib/i18n/messages/ingest';
import { inventory } from '../lib/i18n/messages/inventory';
import { nav } from '../lib/i18n/messages/nav';
import { overview } from '../lib/i18n/messages/overview';
import { vat } from '../lib/i18n/messages/vat';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql, ensurePasswordUser } from './helpers';

/**
 * UNSLOP-09 · dates, amounts and words, and the invoice leftovers (items 21 and 22 of
 * docs/ux/unslop/AUDIT.he.md, and what was left of items 15, 16, 17 and 24):
 *  - the allocation number is "חסר" only on an invoice that needs one;
 *  - the consolidated invoice says "התאמה", writes full dates and marks only what is wrong;
 *  - the stock value stands once, exact, with what the bar adds under it;
 *  - an empty inbox tab says what is empty there;
 *  - no screen of the owner says "1 חשבוניות", a retired word or a date in another form;
 *  - the English menu says "Credit requests", as the home does, and the search field fits.
 * The words themselves, one by one: lib/i18n/messages/recovery/__tests__/one-of-a-thing.test.ts.
 */
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const LOCALES = ['he', 'en'] as const;
type Lang = (typeof LOCALES)[number];

const SUPPLIER = 'ספק של UNSLOP-09';
const EMPTY_RESTAURANT = 'המסעדה הריקה של UNSLOP-09';
const EMPTY_OWNER = 'owner-empty@e2e-unslop-09.test';
const PASSWORD = 'Unslop-09-Owner-2026!';

const id = { restaurant: '', supplier: '', small: '', large: '', empty: '', emptyOwner: '', count: '', order: '' };

function israelDay(offset: number): string {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

test.beforeAll(async () => {
  await ensurePasswordUser({ email: EMPTY_OWNER, password: PASSWORD });
  const sql = e2eSql();
  try {
    const [main] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    id.restaurant = main!.id;
    const [supplier] = await sql<{ id: string }[]>`
      insert into suppliers (restaurant_id, name) values (${id.restaurant}, ${SUPPLIER}) returning id`;
    id.supplier = supplier!.id;
    // The VAT rule asks for a number above 5,000 ₪ before VAT (AU-08). One invoice on each side of it.
    const invoice = async (number: string, before: string, tax: string) => {
      const [row] = await sql<{ id: string }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, status, source)
        values (${id.restaurant}, ${id.supplier}, ${number}, ${`${israelDay(-3)}T10:00:00+02:00`}, ${before}, ${tax}, 'parsed', 'photo')
        returning id`;
      return row!.id;
    };
    id.small = await invoice('U09-SMALL', '1000.00', '180.00');
    id.large = await invoice('U09-LARGE', '6000.00', '1080.00');

    // A closed stock count: food worth 9,490.66 ₪, and 3,983.80 ₪ of the bar beside it.
    const [count] = await sql<{ id: string }[]>`
      insert into inventory_counts (restaurant_id, count_date, status, completed_at, total_value_agorot)
      values (${id.restaurant}, ${israelDay(-40)}, 'completed', now(), 1347446) returning id`;
    id.count = count!.id;
    for (const [category, value] of [['ירקות', 949066], ['משקאות', 398380]] as const) {
      const [product] = await sql<{ id: string; unit: string | null }[]>`
        select id, default_unit as unit from products where restaurant_id = ${id.restaurant} and category = ${category} order by canonical_name limit 1`;
      await sql`
        insert into inventory_count_lines (restaurant_id, count_id, product_id, qty, unit, unit_cost, value_agorot)
        values (${id.restaurant}, ${id.count}, ${product!.id}, 1, ${product!.unit ?? 'יח׳'}, ${value / 100}, ${value})`;
    }
    const [order] = await sql<{ id: string }[]>`
      select id from purchase_orders where restaurant_id = ${id.restaurant} and expected_delivery_at is not null order by expected_delivery_at desc limit 1`;
    id.order = order!.id;

    // A restaurant that received nothing yet, with an owner of its own.
    const [empty] = await sql<{ id: string }[]>`
      insert into restaurants (name, settings) values (${EMPTY_RESTAURANT}, ${sql.json({ features: { all: true } })}) returning id`;
    id.empty = empty!.id;
    const [owner] = await sql<{ id: string }[]>`select id from users where email = ${EMPTY_OWNER}`;
    id.emptyOwner = owner!.id;
    await sql`delete from memberships where user_id = ${id.emptyOwner}`;
    await sql`insert into memberships (user_id, restaurant_id, role) values (${id.emptyOwner}, ${id.empty}, 'owner')`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    if (id.count) await sql`delete from inventory_counts where id = ${id.count}`;
    if (id.supplier) {
      await sql`delete from invoices where supplier_id = ${id.supplier}`;
      await sql`delete from suppliers where id = ${id.supplier}`;
    }
    if (id.emptyOwner) await sql`delete from memberships where user_id = ${id.emptyOwner}`;
    if (id.empty) await sql`delete from restaurants where id = ${id.empty}`;
  } finally {
    await sql.end();
  }
});

async function speak(context: BrowserContext, locale: Lang) {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await context.addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}

async function prepare(page: Page, locale: Lang, width: number) {
  await speak(page.context(), locale);
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
}

/**
 * The page's own area. While a page streams in, a finished build can hold the same content a second time for a
 * moment, in React's hidden container outside of it, and a locator on the whole page then finds two.
 */
const area = (page: Page) => page.locator('#main-content');

/**
 * The page's errors without one warning that `next dev` prints now and then, on `main` too: it wraps the app's frame
 * in one layer more on the server, so React's generated ids ("_R_…_") differ. One other difference keeps the warning.
 */
const realErrors = (errors: string[]) =>
  errors.filter((e) => {
    const changed = e.includes('A tree hydrated but some attributes') ? (e.match(/^[+-] {2,}\S.*$/gm) ?? []) : [];
    return changed.length === 0 || changed.some((line) => !/="[\w-]*_R_\w+_"$/.test(line));
  });

/** Serious and critical WCAG A/AA findings inside `selector`. */
async function axe(page: Page, selector: string): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async (sel) => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(sel, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  }, selector);
}

/**
 * Every date in a text that is not written 30.12.2026 (English 30/12/2026). A month alone is not a date, and a
 * comparison of two months in progress ("1–31 בדצמ׳ מול 1–30 בנוב׳") stays as it is. A day and a month alone
 * ("31.12") cannot be told from a price here, so it is not looked for.
 */
function otherDates(raw: string, locale: Lang): string[] {
  const text = raw.replace(/\d{1,2}–\d{1,2} (?:ב[א-ת]+[׳']?|[A-Z][a-z]+)/g, '');
  const good = locale === 'he' ? /^\d{2}\.\d{2}\.\d{4}$/ : /^\d{2}\/\d{2}\/\d{4}$/;
  const inDigits = text.match(/(?<![\d.,/])\d{1,4}([./-])\d{1,2}\1\d{2,4}(?![\d./])/g) ?? [];
  const inWords =
    text.match(
      locale === 'he'
        ? /\d{1,2} ב(?:ינו|פבר|מרץ|אפר|מאי|יוני|יולי|אוג|ספט|אוק|נוב|דצמ)[א-ת]*[׳']?/g
        : /\b\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b/g,
    ) ?? [];
  return [...inDigits.filter((d) => !good.test(d)), ...inWords];
}

/** "1 חשבוניות", "1 invoices", and the text of a message that was printed raw. */
function oneOfMany(text: string, locale: Lang): string[] {
  const many =
    locale === 'he'
      ? /(?<![\d.,:/–-])1 [א-ת]+(?:ים|ות)(?![א-ת])/g
      : /(?<![\d.,:/–-])1 (?:invoices|items|suppliers|products|orders|lines|requests|claims|photos|days|branches|deliveries|receipts|documents|e-?mails|letters|reminders|months|changes|gaps|discrepancies|counts)\b/gi;
  return [...(text.match(many) ?? []), ...(text.match(/\{\w+(?:, plural[^}]*)?\}?/g) ?? [])];
}

/** The words of the glossary's "no longer" list that item 22 names. */
const retired = (text: string) => text.match(/הצלב\S*|מוצלב\S*|פענוח|פענחו|אינטגרצי\S*|חציוני|(?<![א-ת])ה?הפרש\S*|(?<![א-ת])[ובלכמש]?הכל(?![א-ת])|(?<![א-ת])[ובלכמשה]{0,2}ממצא(?:ים)?(?![א-ת])|OCR/g) ?? [];

/** The text of the screen once it has settled: nothing is loading, and it reads the same twice in a row. */
async function text(page: Page): Promise<string> {
  const main = area(page);
  let last = '';
  await expect
    .poll(
      async () => {
        const now = await main.innerText();
        const same = now === last && (await main.locator('.animate-pulse, .animate-spin, .skeleton, [aria-busy="true"]').count()) === 0;
        last = now;
        return same;
      },
      { intervals: [500], timeout: 30_000 },
    )
    .toBe(true);
  return last;
}

test.describe('owner', () => {
  test.use({ storageState: OWNER_STATE });

  for (const locale of LOCALES) {
    test(`allocation number: "missing" only on an invoice that needs one (${locale})`, async ({ page }) => {
      const t = vat[locale].field;
      const errors = collectPageErrors(page);
      await prepare(page, locale, locale === 'he' ? 1440 : 390);
      const field = area(page).getByTestId('allocation-field');

      await page.goto(`/dashboard/invoices/${id.small}`);
      await expect(field).toHaveAttribute('data-state', 'not_required');
      await expect(field.getByTestId('allocation-state')).toHaveText(t.notRequired);
      expect(await field.innerText()).not.toContain(t.missing);
      expect(await axe(page, '[data-testid="allocation-field"]')).toEqual([]);
      // On a phone the sentence wraps, and the button stays on its row.
      const sentence = await field.getByTestId('allocation-state').boundingBox();
      const edit = await field.getByTestId('allocation-edit').boundingBox();
      expect(edit!.y).toBeLessThan(sentence!.y + sentence!.height);
      // A number that did arrive can still be typed.
      await field.getByTestId('allocation-edit').click();
      await expect(field.getByRole('textbox', { name: t.label })).toBeVisible();

      await page.goto(`/dashboard/invoices/${id.large}`);
      await expect(field).toHaveAttribute('data-state', 'missing');
      await expect(field.getByTestId('allocation-state')).toHaveText(t.missing);
      expect(realErrors(errors)).toEqual([]);
    });

    test(`the stock value stands once, exact, with what the bar adds under it (${locale})`, async ({ page }) => {
      const t = inventory[locale].home;
      /** The amounts of one block, as printed (without the marks that keep ₪ on its side). */
      const amounts = (s: string) => s.replace(/[\u200e\u200f\u2066-\u2069]/g, '').match(/[\d,]+(?:\.\d+)?(?=\s*₪)|(?<=₪\s*)[\d,]+(?:\.\d+)?/g) ?? [];
      const once = (s: string, where: string) => {
        const found = amounts(s);
        expect(found, where).toHaveLength(2);
        for (const amount of found) expect(amount, `${where}: with agorot`).toMatch(/\.\d{2}$/);
        const [food, total] = found.map((a) => Math.round(Number(a.replace(/,/g, ''))));
        expect(food, `${where}: two different amounts`).not.toBe(total);
        expect(s.split(t.foodValue), `${where}: the name once`).toHaveLength(2);
      };
      await prepare(page, locale, locale === 'he' ? 1440 : 390);
      await page.goto('/dashboard/inventory');
      once(await area(page).getByTestId('count-history').locator(`a[href="/dashboard/inventory/${id.count}"]`).innerText(), 'the history');

      await page.goto(`/dashboard/inventory/${id.count}`);
      const value = area(page).getByTestId('stock-line');
      await expect(value).toBeVisible();
      once(await value.locator('xpath=..').innerText(), 'the closed count');
    });
  }

  test('the consolidated invoice: one word for the comparison, full dates, only what is wrong is marked', async ({ page }) => {
    const sql = e2eSql();
    const byStatus: Record<string, string> = {};
    try {
      for (const row of await sql<{ id: string; status: string }[]>`
        select id, status from invoices where restaurant_id = ${id.restaurant} and invoice_number like 'GD-M-%'
          and ocr_payload -> 'raw' ->> 'kind' = 'consolidated' order by invoice_date`)
        byStatus[row.status] = row.id;
    } finally {
      await sql.end();
    }
    const panel = area(page).getByTestId('consolidated-panel');
    const products = area(page).getByTestId('xmatch-products');
    for (const locale of LOCALES) {
      const t = consolidated[locale];
      await prepare(page, locale, 1440);
      for (const status of ['parsed', 'paid']) {
        await page.goto(`/dashboard/invoices/${byStatus[status]}`);
        await expect(panel.getByRole('heading', { name: t.title })).toBeVisible();
        const body = await panel.innerText();
        expect(otherDates(body, locale), `${status}, ${locale}: dates`).toEqual([]);
        if (locale === 'he') expect(retired(body), status).toEqual([]);
        // The state column is there only for the invoice that has something to say in it.
        await expect(products.locator('thead th .sr-only')).toHaveCount(status === 'paid' ? 0 : 1);
      }
      // The row that is wrong says so; the rows that match stay quiet.
      await page.goto(`/dashboard/invoices/${byStatus.parsed}`);
      await expect(products.getByText(t.products.difference, { exact: true })).toHaveCount(1);
      expect(await products.locator('tbody tr').count()).toBeGreaterThan(1);
    }
  });

  for (const locale of LOCALES) {
    // Not among them: the approvals, the invoices, the pay run, and the catalogue, contracts and settings that the invoice area also changes.
    test(`no "one invoices", no retired word and one way to write a date, on 23 screens (${locale})`, async ({ page }) => {
      test.setTimeout(360_000);
      const found: string[] = [];
      const screens = [
        '/dashboard',
        '/dashboard/inventory',
        `/dashboard/inventory/${id.count}`,
        '/dashboard/close',
        '/dashboard/recovery',
        '/dashboard/leaks',
        '/dashboard/leaks/claims',
        '/dashboard/leaks/report',
        '/dashboard/leaks/breakdown',
        '/dashboard/leaks/proof',
        '/dashboard/reports/monthly',
        '/dashboard/orders',
        `/dashboard/orders/${id.order}`,
        '/dashboard/orders/new',
        '/dashboard/inbox',
        '/dashboard/receiving',
        '/dashboard/suppliers',
        `/dashboard/suppliers/${id.supplier}`,
        '/dashboard/chain',
        '/dashboard/exports',
        '/dashboard/settings/notifications',
        '/dashboard/integrations',
        '/dashboard/team',
      ];
      await prepare(page, locale, 1440);
      for (const path of screens) {
        await page.goto(path);
        await expect(area(page).locator('h1').first(), path).toBeVisible();
        const body = await text(page);
        const say = (what: string, hits: string[]) => found.push(...[...new Set(hits)].map((h) => `${path} · ${what}: ${h}`));
        say('one of many', oneOfMany(body, locale));
        say('date', otherDates(body, locale));
        if (locale === 'he') say('word', retired(body));
      }
      expect(found).toEqual([]);
    });
  }

  test('the page titles of the order steps and of the settings are the shared ones', async ({ page }) => {
    await prepare(page, 'he', 1440);
    await page.goto('/dashboard/orders/new');
    const title = page.getByRole('heading', { level: 1 });
    await expect(title).toHaveCount(1);
    await expect(title).toHaveClass(/(^|\s)text-title-lg(\s|$)/);
    // One page, one page title: "התראות" is a part of the settings.
    await page.goto('/dashboard/settings/notifications');
    await expect(title).toHaveCount(1);
  });

  test('in English the menu says "Credit requests", as the home does, and the search field fits', async ({ page }) => {
    await prepare(page, 'en', 1440);
    await page.goto('/dashboard');
    const menu = page.locator('aside');
    await expect(menu.getByRole('link', { name: nav.en.links.claims, exact: true })).toHaveAttribute('href', '/dashboard/leaks/claims');
    expect(nav.en.links.claims).toBe('Credit requests');
    // The home names them the same way: in the list of what waits, and under the leak. That link is there only
    // in a month that already has a leak (not on the 1st), so its word is read from the texts.
    await expect(area(page).getByText('Credit requests to send', { exact: true })).toBeVisible();
    expect(overview.en.hero.paidLink).toBe(nav.en.links.claims);
    const label = menu.getByText('Search', { exact: true }).first();
    await expect(label).toBeVisible();
    expect(await label.evaluate((el) => el.scrollWidth - el.clientWidth), 'the word is not cut').toBeLessThanOrEqual(0);
  });
});

test.describe('a restaurant that received nothing yet', () => {
  test('each empty inbox tab says what is empty there', async ({ page }) => {
    test.setTimeout(150_000);
    await speak(page.context(), 'he');
    await page.goto('/login');
    await page.locator('form:has(#password) [name=email]').fill(EMPTY_OWNER);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form:has(#password) button[type=submit]').click();
    await page.waitForURL(/\/(dashboard|onboarding)/, { timeout: 60_000 });

    for (const locale of LOCALES) {
      const t = ingest[locale].inbox;
      await prepare(page, locale, locale === 'he' ? 390 : 1440);
      for (const [query, title] of [
        ['', t.emptyTitle],
        ['?filter=needs_review', t.emptyView.needs_review],
        ['?filter=errors', t.emptyView.errors],
      ] as const) {
        await page.goto(`/dashboard/inbox${query}`);
        await expect(area(page).getByText(title, { exact: true }), `${locale} ${query}`).toBeVisible();
        // How to begin is said once, on the tab of everything.
        await expect(area(page).getByText(t.emptyTitle, { exact: true })).toHaveCount(query ? 0 : 1);
      }
      expect(await axe(page, 'main'), locale).toEqual([]);
    }
  });
});
