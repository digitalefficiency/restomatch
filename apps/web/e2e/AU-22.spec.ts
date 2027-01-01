import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { he } from '../lib/i18n/messages/supplierPack/he';
import { en } from '../lib/i18n/messages/supplierPack/en';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql, expectShekelLeftOfDigits } from './helpers';

/**
 * AU-22 · "הכנה לפגישה עם הספק" on the demo: its leak equals the leak page's, the PDF follows
 * the ticked sections, a reply is only a draft, and nobody but the owner gets in. It adds one
 * product with a rise and an agreed price, and removes them again.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, '..', '..', '..', 'docs', 'ux', 'build-1', 'au-15-22');
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } as const;
const DESK = { viewport: { width: 1440, height: 900 } } as const;
const SUPPLIER = 'קצביית הכרם';
const PRODUCT = 'כתף טלה';
let id = '';

async function clean(sql: ReturnType<typeof e2eSql>) {
  for (const table of ['price_history', 'supplier_contract_prices']) await sql`delete from ${sql(table)} where product_id in (select id from products where canonical_name = ${PRODUCT})`;
  await sql`delete from invoices where invoice_number like 'AU22-%'`;
  await sql`delete from products where canonical_name = ${PRODUCT}`;
}

test.use({ storageState: OWNER_STATE });
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    const [s] = await sql`select s.id, s.restaurant_id from suppliers s join restaurants r on r.id = s.restaurant_id where r.name = ${DEMO_RESTAURANT_NAME} and s.name = ${SUPPLIER}`;
    id = s!.id as string;
    const rid = s!.restaurant_id as string;
    await clean(sql);
    const [p] = await sql`insert into products (restaurant_id, canonical_name, name_en, default_unit, supplier_id) values (${rid}, ${PRODUCT}, 'Lamb shoulder', 'ק״ג', ${id}) returning id`;
    // Eight weeks, the last of them in the month before this one: 88 ₪, then 99 ₪ from the fifth on.
    for (let i = 0; i < 8; i++) {
      const price = i < 4 ? 88 : 99;
      const [inv] = await sql`insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, status, source, total_excl_vat, vat_amount, total_incl_vat)
        values (${rid}, ${id}, ${`AU22-${i + 1}`}, date_trunc('month', now()) - make_interval(days => ${5 + (7 - i) * 7}), 'paid', 'photo', ${price * 12}, ${(price * 12 * 0.18).toFixed(2)}, ${(price * 12 * 1.18).toFixed(2)}) returning id, invoice_date`;
      await sql`insert into invoice_lines (invoice_id, product_id, raw_description, qty_billed, unit, unit_price_billed, line_total) values (${inv!.id}, ${p!.id}, ${PRODUCT}, 12, 'ק״ג', ${price}, ${price * 12})`;
      await sql`insert into price_history (restaurant_id, supplier_id, product_id, observed_at, unit_price, qty, source_invoice_id)
        values (${rid}, ${id}, ${p!.id}, ${inv!.invoice_date}, ${price}, 12, ${inv!.id})`;
    }
    await sql`insert into supplier_contract_prices (restaurant_id, supplier_id, product_id, unit, contract_price, valid_from, valid_to)
      values (${rid}, ${id}, ${p!.id}, 'ק״ג', 88, now()::date - 200, now()::date + 30)`;
  } finally {
    await sql.end();
  }
});
test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await clean(sql);
    await sql`delete from audit_log where action in ('supplier.pack_opened', 'supplier.pack_exported', 'supplier.reply_drafted')`;
  } finally {
    await sql.end();
  }
});

async function open(page: Page, locale: 'he' | 'en' = 'he', query = '') {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.goto(`/dashboard/suppliers/${id}/pack${query}`, { waitUntil: 'networkidle' });
}
async function serious(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: Array<{ id: string; impact: string | null }> }> } };
    const r = await w.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => v.id);
  });
}
async function shot(page: Page, name: string) {
  if (!process.env.AU_SHOTS) return;
  await page.addStyleTag({ content: 'nextjs-portal { display: none }' }); // the dev server's own badge
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test.describe('1440', () => {
  test.use(DESK);
  test('the numbers of the half year, and the leak of the leak page', async ({ page }) => {
    const errors = collectPageErrors(page);
    await open(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(he.title);
    const pack = page.getByTestId('supplier-pack');
    const [from, to] = [(await pack.getAttribute('data-from'))!, (await pack.getAttribute('data-to'))!];
    const input = { json: { view: { period: 'custom', from, to }, groupBy: 'supplier', compare: 'off' } };
    const res = await page.request.get(`/api/trpc/owner.leakGrouped?input=${encodeURIComponent(JSON.stringify(input))}`);
    const rows = ((await res.json()) as { result: { data: { json: { rows: Array<{ key: string; leakIls: number }> } } } }).result.data.json.rows;
    expect(Number(await page.getByTestId('fact-leak').getAttribute('data-agorot'))).toBe(Math.round(rows.find((r) => r.key === id)!.leakIls * 100));
    await expect(page.getByTestId('fact-risen')).toContainText(he.facts.risenNote);
    await expect(page.getByTestId('fact-agreed')).toContainText(he.facts.agreedNote);
    // Four invoices of 12, 11 ₪ above the agreed price. Its own row: another spec may leave agreed prices of this supplier.
    await expect(page.getByTestId('pack-agreed').getByRole('row').filter({ hasText: PRODUCT })).toContainText('528.00');
    // The strip stands in the first view.
    const strip = (await page.getByTestId('fact-full').boundingBox())!;
    expect(strip.y + strip.height).toBeLessThan(400);
    expect(await expectShekelLeftOfDigits(page)).toEqual([]);
    expect(await serious(page)).toEqual([]);
    await shot(page, '04-meeting-1440');
    await page.getByRole('radio', { name: he.months.option.replace('{count}', '3') }).click();
    await expect(page).toHaveURL(/m=3/);
    await expect(pack).not.toHaveAttribute('data-from', from);
    expect(errors).toEqual([]);
  });

  test('the PDF holds the ticked sections', async ({ page }) => {
    await open(page);
    const href = async () => decodeURIComponent((await page.getByTestId('pack-pdf').getAttribute('href'))!);
    expect(await href()).toContain('s=prices,agreed,record');
    await page.getByRole('checkbox', { name: he.inPdfOf.replace('{section}', he.section.risen) }).check();
    expect(await href()).toContain('s=prices,risen,agreed,record');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('pack-pdf').click()]);
    expect(download.suggestedFilename()).toMatch(/^supplier-meeting-.*\.pdf$/);
    const bytes = readFileSync((await download.path())!);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    if (process.env.AU_SHOTS) writeFileSync(process.env.AU_PDF ?? '/tmp/au-22.pdf', bytes);
    expect((await page.request.get(`/dashboard/suppliers/${id}/pack/pdf?m=6&s=`)).status()).toBe(400);
  });

  test('a reply to a rise is a draft in the owner’s own hands', async ({ page }) => {
    await open(page);
    await page.getByTestId('pack-reply').first().click();
    const sheet = page.getByRole('dialog');
    const text = sheet.getByLabel(he.reply.text);
    await expect(text).toHaveValue(new RegExp(`^שלום ${SUPPLIER}, .* המחיר שסוכם בינינו הוא 88\\.00 ₪ לק״ג, עד `));
    await expect(sheet.getByRole('link', { name: he.reply.whatsapp })).toHaveAttribute('href', /^https:\/\/wa\.me\/972/);
    await text.fill('שלום, מה השתנה?');
    await expect(sheet.getByRole('link', { name: he.reply.mail })).toHaveAttribute('href', new RegExp(`body=${encodeURIComponent('שלום, מה השתנה?').replace(/[?]/g, '\\?')}$`));
    expect(await serious(page)).toEqual([]);
  });

  test('in English', async ({ page }) => {
    await open(page, 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(en.title);
    expect(await serious(page)).toEqual([]);
  });

  test('the supplier’s leak card has the one way in', async ({ page }) => {
    await page.goto(`/dashboard/suppliers/${id}?tab=leak`);
    await expect(page.locator(`a[href="/dashboard/suppliers/${id}/pack"]`)).toHaveCount(1);
  });
});

test.describe('390', () => {
  test.use(PHONE);
  test('fits the phone, and its targets are big enough', async ({ page }) => {
    await open(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    for (const el of [page.getByTestId('pack-pdf'), page.getByTestId('pack-reply').first(), page.getByRole('radio').first(), page.locator('label').filter({ has: page.getByRole('checkbox') }).first()]) {
      expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await serious(page)).toEqual([]);
    await shot(page, '05-meeting-390');
  });
});

test.describe('management', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('does not get in', async ({ page }) => {
    await page.goto('/login');
    const form = page.locator('form', { has: page.locator('input[name="password"]') });
    await form.locator('input[name="email"]').fill('manager@kfar-hazeitim.test');
    await form.locator('input[name="password"]').fill('RestoMatch-Demo-2026!'); // the seed's public local default
    await form.locator('button[type="submit"]').click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    await page.goto(`/dashboard/suppliers/${id}/pack`);
    await expect(page.getByTestId('supplier-pack')).toHaveCount(0);
    expect((await page.request.get(`/dashboard/suppliers/${id}/pack/pdf?m=6&s=prices`)).status()).toBe(404);
    await page.goto(`/dashboard/suppliers/${id}?tab=leak`);
    await expect(page.locator(`a[href$="/pack"]`)).toHaveCount(0);
  });
});
