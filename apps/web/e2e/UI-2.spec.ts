import { expect, test, type Locator, type Page } from '@playwright/test';
import { accounting } from '../lib/i18n/messages/accounting';
import { components } from '../lib/i18n/messages/components';
import { views } from '../lib/i18n/messages/views';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/**
 * UI-2 · dates and fields, adjustments 3 and 9 of the owner's list of 02.01.2027:
 *  - a date field reads as the heading over it in a Hebrew and in an English browser, and sends the day that was typed;
 *  - a calendar that begins on Sunday, by the keyboard alone at a desk; on a phone a sheet of 44 px days that one press
 *    closes, with nothing cut and nothing moved;
 *  - a date that is no date says so under its field and is never sent as "no date";
 *  - help stands under its field, and the fields of one row on one line;
 *  - the row over a list has one height, no frame and one order: search, filters, export.
 * That no screen goes back to the browser's own date field: lib/components/__tests__/fields-form.test.ts.
 */
test.use({ storageState: OWNER_STATE });

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const RANGE = '/dashboard/exports?from=2026-12-01&to=2026-12-31';
const CHAIN = '/dashboard/chain?p=custom&from=2026-12-01&to=2026-12-31';
const words = components.he.ds.dateField;

async function open(page: Page, path: string, locale: 'he' | 'en' = 'he') {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.goto(path, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle').catch(() => {});
}

const param = (page: Page, name: string) => () => new URL(page.url()).searchParams.get(name);

for (const locale of ['he-IL', 'en-US'] as const) {
  test.describe(`adjustment 3 · a browser in ${locale}`, () => {
    test.use({ locale, viewport: DESK });

    test('the export: a date reads as the heading over it, and the file is asked for the day that was typed', async ({ page }) => {
      const errors = collectPageErrors(page);
      await open(page, RANGE);
      const [from, to] = [page.locator('#export-from'), page.locator('#export-to')];
      await expect(from).toHaveValue('01.12.2026');
      await expect(to).toHaveValue('31.12.2026');
      await expect(page.getByTestId('export-range')).toContainText('01.12.2026–31.12.2026');

      // A click and the new date: it takes the place of the one that stood there. The eleventh month stays the eleventh.
      await from.click();
      await page.keyboard.type('5.11.26');
      await page.keyboard.press('Tab');
      await expect(from).toHaveValue('05.11.2026');
      await expect(page.getByTestId('export-range')).toContainText('05.11.2026–31.12.2026');
      await expect.poll(param(page, 'from')).toBe('2026-11-05');

      const asked = page.waitForRequest((r) => r.url().includes('exports.invoicesCsv'));
      const download = page.waitForEvent('download');
      await page.getByTestId('export-download').click();
      expect(decodeURIComponent((await asked).url())).toContain('"from":"2026-11-05","to":"2026-12-31"');
      await download;

      // A ready range fills both.
      await page.getByRole('button', { name: accounting.he.presets.thisYear, exact: true }).click();
      await expect(from).toHaveValue(/^01\.01\.\d{4}$/);
      expect(errors).toEqual([]);
    });

    test('the export: an impossible day, an empty field and a turned range stop the file, and a right date frees it', async ({ page }) => {
      await open(page, RANGE);
      const [from, to] = [page.locator('#export-from'), page.locator('#export-to')];
      const file = page.getByTestId('export-download');
      const reason = page.locator('#export-range-error');
      for (const [text, why] of [
        ['31.11.2026', accounting.he.rangeMissing],
        ['', accounting.he.rangeMissing],
        ['1.10.2026', accounting.he.rangeInvalid],
      ] as const) {
        await to.fill(text);
        await to.blur();
        await expect(reason).toHaveText(why);
        await expect(to).toHaveAttribute('aria-invalid', 'true');
        await expect(file).toBeDisabled();
      }
      await to.fill('30/11/2026');
      await to.blur();
      await expect(reason).toBeVisible();
      await from.fill('01112026');
      await from.blur();
      await expect(reason).toHaveCount(0);
      await expect(from).toHaveValue('01.11.2026');
      await expect(to).toHaveValue('30.11.2026');
      await expect(file).toBeEnabled();
    });
  });
}

test.describe('adjustment 3 · at a desk', () => {
  test.use({ viewport: DESK });

  test('the keyboard alone: open, walk from Sunday to Saturday, pick, leave', async ({ page }) => {
    await open(page, RANGE);
    const from = page.locator('#export-from');
    await from.focus();
    await page.keyboard.press('Alt+ArrowDown');
    const calendar = page.getByRole('dialog', { name: accounting.he.from, exact: true });
    const day = (date: string) => calendar.getByRole('button', { name: date, exact: true });
    await expect(calendar.getByRole('columnheader').first()).toHaveAccessibleName('יום ראשון');
    await expect(day('01.12.2026')).toBeFocused();
    await page.keyboard.press('ArrowLeft'); // Read from the right: left is the next day.
    await expect(day('02.12.2026')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(day('29.11.2026')).toBeFocused();
    await page.keyboard.press('PageUp');
    await expect(day('29.10.2026')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(calendar).toBeHidden();
    await expect(from).toHaveValue('29.10.2026');
    await expect(from).toBeFocused();
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(calendar).toBeHidden();
    await expect(from).toHaveValue('29.10.2026');
    await expect(from).toBeFocused();
  });

  test('a far date is two presses away, and no day outside the range can be picked', async ({ page }) => {
    await open(page, RANGE);
    await page.locator('#export-to').locator('xpath=following-sibling::button').click();
    const calendar = page.getByRole('dialog', { name: accounting.he.to, exact: true });
    await expect(calendar.getByRole('button', { name: '30.11.2026', exact: true })).toBeDisabled(); // before "from"
    await calendar.getByRole('button', { name: new RegExp(words.months) }).click();
    await calendar.getByRole('button', { name: words.nextYear }).click();
    await calendar.getByRole('button', { name: 'מרץ', exact: true }).click();
    await calendar.getByRole('button', { name: '15.03.2027', exact: true }).click();
    await expect(calendar).toBeHidden();
    await expect(page.locator('#export-to')).toHaveValue('15.03.2027');
    await expect.poll(param(page, 'to')).toBe('2027-03-15');
  });

  test('the row over the figures: a mistake is one line under it, and nothing beside it moves', async ({ page }) => {
    await open(page, CHAIN);
    const [from, to] = [page.locator('#view-toolbar-chain-from'), page.locator('#view-toolbar-chain-to')];
    const row = page.getByRole('toolbar').filter({ visible: true });
    const apply = row.getByRole('button', { name: views.he.toolbar.apply, exact: true });
    const tops = () =>
      row.locator('select, input, form > button').evaluateAll((els) => els.filter((e) => e.checkVisibility()).map((e) => Math.round(e.getBoundingClientRect().top)));
    const before = await tops();
    await from.fill('31.2.26');
    await to.fill('hello');
    await apply.click();
    const reason = row.getByRole('alert').filter({ visible: true });
    await expect(reason).toHaveText(words.invalid);
    await expect(from).toBeFocused();
    expect(await reason.evaluate((e) => e.getClientRects().length && e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))).toBeCloseTo(1, 1);
    expect(await tops()).toEqual(before);
    expect(param(page, 'from')()).toBe('2026-12-01');
    await to.fill('20.12.2026');
    await from.fill('3.12.26');
    await from.press('Enter');
    await expect.poll(param(page, 'from')).toBe('2026-12-03');
    await expect.poll(param(page, 'to')).toBe('2026-12-20');
  });

  test('an agreed price: an end date that is no date is never saved as "no end date"', async ({ page }) => {
    await open(page, '/dashboard/contracts?tab=contracts&add=1');
    const sent: string[] = [];
    await page.route('**/api/trpc/contracts.create**', (route) => {
      sent.push(route.request().postData() ?? '');
      return route.abort();
    });
    await page.locator('#cf-supplier').selectOption({ index: 1 });
    await expect(page.locator('#cf-product')).toBeEnabled();
    await page.locator('#cf-product').selectOption({ index: 1 });
    await page.locator('#cf-price').fill('10');
    const end = page.locator('#cf-to');
    // Pressed straight from the field: the reason that comes under it does not push the button away from the pointer.
    const save = page.locator('form:has(#cf-to) button[type=submit]');
    for (const [text, why] of [
      ['31.02.2040', words.invalid],
      ['1.1.2020', /^בחרו תאריך מ־\d\d\.\d\d\.\d{4} ואילך$/],
    ] as const) {
      await end.fill(text);
      await save.click();
      await expect(end).toBeFocused();
      await expect(end).toHaveAccessibleDescription(typeof why === 'string' ? new RegExp(why.replaceAll('.', '\\.')) : /בחרו תאריך מ־/);
      await expect(page.getByRole('alert').filter({ hasText: why })).toHaveCount(1);
    }
    expect(sent).toEqual([]);
    await end.fill('1.3.2040');
    await save.click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toContain('"validTo":"2040-03-01"');
  });
});

test.describe('adjustment 3 · on a phone', () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  /** What a finger finds: the smallest day, what of the calendar is off the screen or only reached by scrolling, and its place. */
  const look = (sheet: Locator) =>
    sheet.evaluate((el) => {
      const days = [...el.querySelectorAll('[data-day]')].map((d) => d.getBoundingClientRect());
      const box = el.getBoundingClientRect();
      const scrolls = [el, ...el.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY));
      return {
        days: days.length,
        small: days.filter((d) => d.width < 44 || d.height < 44).length,
        cut: [...days, box].filter((d) => d.left < 0 || d.right > innerWidth + 0.5 || d.top < 0 || d.bottom > innerHeight + 0.5).length,
        scrolls: scrolls.length,
        top: Math.round(box.top),
        page: Math.round(scrollY),
      };
    });

  test('a tap opens the calendar, a day closes it, and nothing is cut or moved', async ({ page }) => {
    const errors = collectPageErrors(page);
    await open(page, RANGE);
    const from = page.locator('#export-from');
    await expect(from).toHaveAttribute('inputmode', 'none'); // no keyboard over the calendar
    const scrolled = await page.evaluate(() => Math.round(scrollY));
    await from.tap();
    const sheet = page.getByRole('dialog', { name: accounting.he.from, exact: true });
    await expect(sheet).toBeVisible();
    await expect.poll(async () => (await look(sheet)).cut).toBe(0); // once it has come up
    const first = await look(sheet);
    expect(first).toMatchObject({ days: 42, small: 0, scrolls: 0, page: scrolled });
    // November needs six weeks and December five: the sheet stays as it is.
    await sheet.getByRole('button', { name: words.prev }).tap();
    await expect(sheet.getByRole('grid')).toHaveAccessibleName('נובמבר 2026');
    expect(await look(sheet)).toEqual(first);
    await sheet.getByRole('button', { name: '15.11.2026', exact: true }).tap();
    await expect(sheet).toBeHidden();
    await expect(from).toHaveValue('15.11.2026');
    await expect(from).toBeFocused();
    expect(await page.evaluate(() => Math.round(scrollY))).toBe(scrolled);
    await expect.poll(param(page, 'from')).toBe('2026-11-15');
    expect(errors).toEqual([]);
  });

  test('inside another sheet only the calendar closes', async ({ page }) => {
    await open(page, CHAIN);
    await page.getByRole('button', { name: /^תצוגה/ }).tap();
    const options = page.getByRole('dialog', { name: views.he.toolbar.label, exact: true });
    await expect(options).toBeVisible();
    const from = page.locator('#view-toolbar-chain-sheet-from');
    await from.tap();
    const calendar = page.getByRole('dialog', { name: views.he.toolbar.from, exact: true });
    await expect(calendar).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(calendar).toBeHidden();
    await expect(options).toBeVisible();
    await from.tap();
    await page.touchscreen.tap(195, 20); // the dimmed page over the sheets
    await expect(calendar).toBeHidden();
    await expect(options).toBeVisible();
    await from.tap();
    await calendar.getByRole('button', { name: '09.12.2026', exact: true }).tap();
    await expect(calendar).toBeHidden();
    await expect(options).toBeVisible();
    await expect(from).toHaveValue('09.12.2026');
  });

  test('a whole date fits in the field on the narrowest phone', async ({ page }) => {
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 640 });
      await open(page, RANGE);
      for (const id of ['#export-from', '#export-to']) expect(await page.locator(id).evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    }
  });
});

test.describe('adjustment 9 · fields', () => {
  test.use({ viewport: DESK });

  test('help stands under its field and is read with it; the fields of one row stand on one line', async ({ page }) => {
    const sql = e2eSql();
    const [product] = await sql<{ id: string }[]>`
      select p.id from products p join restaurants r on r.id = p.restaurant_id where r.name = ${DEMO_RESTAURANT_NAME} limit 1`;
    await sql.end();
    for (const [path, helped] of [
      [`/dashboard/products/${product!.id}`, '#pr-name-en'],
      ['/dashboard/recipes/new', '#r-yield'],
    ] as const) {
      await open(page, path);
      await expect(page.locator(helped)).toBeVisible();
      const fields = await page.locator('main').evaluate((main) =>
        [...main.querySelectorAll<HTMLInputElement>('input, select, textarea')]
          .filter((f) => f.checkVisibility() && f.labels?.[0] && f.labels[0].getBoundingClientRect().width > 1)
          .map((f) => ({ id: f.id, label: f.labels![0]!.getBoundingClientRect(), field: f.getBoundingClientRect() }))
          .filter(({ label, field }) => label.bottom <= field.top)
          .map(({ id, label, field }) => ({ id, label: Math.round(label.top), gap: field.top - label.bottom, top: Math.round(field.top) })),
      );
      expect(fields.length, path).toBeGreaterThan(2);
      expect(fields.filter((f) => f.gap > 8), `${path}: something between a label and its field`).toEqual([]);
      for (const f of fields) expect(fields.filter((g) => g.label === f.label && g.top !== f.top), `${path}: one row, two lines`).toEqual([]);
      const help = await page.locator(helped).evaluate((f) => {
        const hint = document.getElementById(f.getAttribute('aria-describedby')!.split(' ')[0]!)!;
        return { words: hint.textContent, under: hint.getBoundingClientRect().top >= f.getBoundingClientRect().bottom };
      });
      expect(help.words).toBeTruthy();
      expect(help.under, `${path}: the help of ${helped}`).toBe(true);
    }
  });
});

/** Every row over a list that the list of adjustments names. */
const ROWS = {
  orders: '/dashboard/orders',
  catalogue: '/dashboard/catalog',
  products: '/dashboard/products',
  'dish cost': '/dashboard/recipes',
  'supplier management': '/dashboard/suppliers?view=manage',
  chain: '/dashboard/chain',
  'leak report': '/dashboard/leaks/report',
};

/** The row: what stands beside the search field, or the page's view bar where there is no search. */
async function rowOf(page: Page) {
  return page.locator('main').evaluate((main) => {
    const seen = (e: Element) => e.checkVisibility() && e.getBoundingClientRect().width > 1;
    const inside = (e: Element) => [...e.querySelectorAll<HTMLElement>('input, select, button, summary, a[href]')].filter(seen);
    const search = [...main.querySelectorAll('input[type=search]')].find(seen);
    let row = search ?? [...main.querySelectorAll('[role=toolbar]')].find(seen);
    while (search && row && row !== main && inside(row).length < 2) row = row.parentElement ?? undefined;
    if (!row || row === main) return null;
    const style = getComputedStyle(row);
    const controls = inside(row).map((e) => ({
      // 0 search, 1 what narrows the list, 2 what is done with it
      kind: e.matches('[type=search]') ? 0 : e.matches('select, [type=checkbox], [aria-haspopup]') || e.parentElement?.querySelector(':scope > fieldset') ? 1 : 2,
      box: e.matches('[type=checkbox]'),
      name: (e.getAttribute('aria-label') ?? e.innerText ?? e.id).trim().slice(0, 30) || e.id,
      height: Math.round(e.getBoundingClientRect().height),
      middle: Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2),
    }));
    return { frame: `${style.borderTopWidth} ${style.boxShadow} ${style.backgroundColor}`, controls };
  });
}

for (const [who, height, use] of [
  ['at a desk', 36, { viewport: DESK }],
  ['under a finger', 44, { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true }],
] as const) {
  test.describe(`adjustment 9 · the row over a list ${who}`, () => {
    test.use(use);

    test(`seven screens, one height (${height}), no frame, one order`, async ({ page }) => {
      test.setTimeout(120_000);
      for (const [screen, path] of Object.entries(ROWS)) {
        await open(page, path);
        await expect.poll(() => rowOf(page), { message: screen }).not.toBeNull();
        const row = (await rowOf(page))!;
        expect(row.frame, `${screen}: a frame`).toBe('0px none rgba(0, 0, 0, 0)');
        expect(row.controls.filter((c) => !c.box && c.height !== height), `${screen}: another height`).toEqual([]);
        const kinds = row.controls.map((c) => c.kind);
        expect(kinds, `${screen}: ${row.controls.map((c) => c.name).join(' · ')}`).toEqual([...kinds].sort());
        if (height === 36) expect(new Set(row.controls.map((c) => c.middle)).size, `${screen}: more than one line`).toBe(1);
      }
    });
  });
}
