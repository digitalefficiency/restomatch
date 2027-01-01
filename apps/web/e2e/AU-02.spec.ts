import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql, loginViaMagicLink } from './helpers';

/**
 * AU-02 (A8) · the supplier is recognised from the ח״פ printed on the invoice.
 *   - inbox: the read document shows the suggested supplier; one press links it (one audit row);
 *   - invoice screen: the same chip, and a number the supplier already has is a warning, not a link;
 *   - axe (serious/critical) on the chip, he 390 + 1440 and en 1440.
 * Own supplier, invoices and inbox message; the demo rows are not touched.
 */
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SUPPLIER = 'AU-02 ירקות הכפר';
const SUPPLIER_EN = 'AU-02 Village Greens';
const BUSINESS_ID = '514567892';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1440, height: 900 };

let restaurantId = '';
let supplierId = '';
let channelId = '';
let messageId = '';
const invoice = { inbox: '', screen: '', duplicate: '', existing: '' };
let settings: unknown = null;

/** Israeli check digit: the fixture's number must be a valid one, whatever its first eight digits. */
function withCheckDigit(first8: string): string {
  const sum = [...first8].reduce((n, c, i) => {
    const d = Number(c) * (i % 2 === 0 ? 1 : 2);
    return n + (d > 9 ? d - 9 : d);
  }, 0);
  return first8 + String((10 - (sum % 10)) % 10);
}
const PRINTED = withCheckDigit(BUSINESS_ID.slice(0, 8));

async function withSql<T>(fn: (sql: ReturnType<typeof e2eSql>) => Promise<T>): Promise<T> {
  const sql = e2eSql();
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

async function open(page: Page, path: string, locale: 'he' | 'en', viewport: { width: number; height: number }) {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.setViewportSize(viewport);
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.goto(path, { waitUntil: 'load' });
}

async function signIn(page: Page, email: string) {
  await withSql((sql) => sql`delete from rate_limit_counters where key like ${'magiclink:%'}`);
  await loginViaMagicLink(page, email);
}

async function axeSerious(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (ctx: Element, opts: object) => Promise<{ violations: Array<{ id: string; impact: string | null }> }> };
    };
    const el = document.querySelector('[data-testid="supplier-suggestion"]');
    if (!el) return ['missing-target'];
    const r = await w.axe.run(el, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
  });
}

const supplierOf = (id: string) =>
  withSql(async (sql) => (await sql<{ s: string | null }[]>`select supplier_id as s from invoices where id = ${id}`)[0]!.s);

test.describe('AU-02 · suggested supplier', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    await withSql(async (sql) => {
      const [r] = await sql<{ id: string; settings: unknown }[]>`select id, settings from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
      restaurantId = r!.id;
      settings = r!.settings;
      await sql`update restaurants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{features}',
        coalesce(settings->'features', '{}'::jsonb) || '{"ingestEmail": true}'::jsonb) where id = ${restaurantId}`;
      const [s] = await sql<{ id: string }[]>`
        insert into suppliers (restaurant_id, name, name_en, business_id) values (${restaurantId}, ${SUPPLIER}, ${SUPPLIER_EN}, ${PRINTED}) returning id`;
      supplierId = s!.id;
      const payload = { raw: { reviewReasons: ['supplier_suggested'], reconciled: { supplier: { businessId: PRINTED } } } };
      const add = async (number: string, supplier: string | null) => {
        const [i] = await sql<{ id: string }[]>`
          insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, status, source, ocr_payload)
          values (${restaurantId}, ${supplier}, ${number}, now(), '100.00', '18.00', 'parsed', 'email', ${supplier ? null : sql.json(payload)})
          returning id`;
        return i!.id;
      };
      invoice.inbox = await add('AU02-INBOX', null);
      invoice.screen = await add('AU02-SCREEN', null);
      invoice.existing = await add('AU02-TAKEN', supplierId);
      invoice.duplicate = await add('AU02-TAKEN', null);
      const [c] = await sql<{ id: string }[]>`
        insert into ingest_channels (restaurant_id, kind, token_hash, token_hint) values (${restaurantId}, 'email', ${`au02-${Date.now()}`}, 'au02') returning id`;
      channelId = c!.id;
      const [m] = await sql<{ id: string }[]>`
        insert into ingest_messages (restaurant_id, channel_id, kind, provider, provider_message_id, sender, sender_allowed, subject, status)
        values (${restaurantId}, ${channelId}, 'email', 'test', ${`au02-${Date.now()}`}, 'office@au02.test', true, 'AU-02', 'accepted') returning id`;
      messageId = m!.id;
      await sql`insert into ingest_documents (restaurant_id, message_id, filename, mime_type, status, invoice_id)
        values (${restaurantId}, ${messageId}, 'au02.pdf', 'application/pdf', 'registered', ${invoice.inbox})`;
    });
  });

  test.afterAll(async () => {
    await withSql(async (sql) => {
      if (messageId) await sql`delete from ingest_documents where message_id = ${messageId}`;
      if (messageId) await sql`delete from ingest_messages where id = ${messageId}`;
      if (channelId) await sql`delete from ingest_channels where id = ${channelId}`;
      const ids = Object.values(invoice).filter(Boolean);
      if (ids.length) await sql`delete from invoices where id in ${sql(ids)}`;
      if (supplierId) await sql`delete from suppliers where id = ${supplierId}`;
      if (restaurantId) await sql`update restaurants set settings = ${settings === null ? null : sql.json(settings as never)} where id = ${restaurantId}`;
    });
  });

  test('invoice screen: he 390 + 1440, en 1440, neutral and clean of axe issues', async ({ page }) => {
    await signIn(page, 'bookkeeper@kfar-hazeitim.test');
    for (const [locale, viewport] of [['he', PHONE], ['he', DESK], ['en', DESK]] as const) {
      await open(page, `/dashboard/invoices/${invoice.screen}`, locale, viewport);
      const chip = page.getByTestId('supplier-suggestion');
      await expect(chip).toBeVisible({ timeout: 30_000 });
      await expect(chip).toContainText(locale === 'he' ? `ספק מוצע: ${SUPPLIER}` : `Suggested supplier: ${SUPPLIER_EN}`);
      await expect(chip).toContainText(PRINTED);
      const button = chip.getByTestId('supplier-suggestion-link');
      await expect(button).toHaveText(locale === 'he' ? 'שייכו לספק' : 'Link to supplier');
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await axeSerious(page)).toEqual([]);
      await chip.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`invoice-${locale}-${viewport.width}.png`) });
    }
  });

  test('a number the supplier already has: the warning and the way to it, no link button', async ({ page }) => {
    await signIn(page, 'bookkeeper@kfar-hazeitim.test');
    await open(page, `/dashboard/invoices/${invoice.duplicate}`, 'he', DESK);
    const chip = page.getByTestId('supplier-suggestion');
    await expect(chip.getByTestId('supplier-suggestion-duplicate')).toHaveText('המספר כבר קיים אצל הספק הזה, בדקו לפני השיוך', { timeout: 30_000 });
    await expect(chip.getByTestId('supplier-suggestion-link')).toHaveCount(0);
    await expect(chip.getByTestId('supplier-suggestion-existing')).toHaveAttribute('href', `/dashboard/invoices/${invoice.existing}`);
    expect(await axeSerious(page)).toEqual([]);
    expect(await supplierOf(invoice.duplicate)).toBeNull();
  });

  test('inbox: one press links the supplier and the chip goes', async ({ page }) => {
    await signIn(page, 'manager@kfar-hazeitim.test');
    for (const [locale, viewport] of [['en', DESK], ['he', PHONE], ['he', DESK]] as const) {
      await open(page, '/dashboard/inbox', locale, viewport);
      const chip = page.getByTestId('supplier-suggestion');
      await expect(chip).toHaveCount(1, { timeout: 30_000 });
      await expect(chip).toContainText(PRINTED);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await axeSerious(page)).toEqual([]);
      await chip.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`inbox-${locale}-${viewport.width}.png`) });
    }
    expect(await supplierOf(invoice.inbox)).toBeNull();
    await page.getByTestId('supplier-suggestion-link').click();
    await expect(page.getByTestId('supplier-suggestion')).toHaveCount(0, { timeout: 30_000 });
    expect(await supplierOf(invoice.inbox)).toBe(supplierId);
    const audits = await withSql(
      (sql) => sql<{ after: { basis?: string } }[]>`select after from audit_log where action = 'intake.supplier_set' and entity_id = ${invoice.inbox}`,
    );
    expect(audits.map((a) => a.after.basis)).toEqual(['suggestion']);
  });
});
