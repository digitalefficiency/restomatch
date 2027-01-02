import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { he } from '../lib/i18n/messages/contracts/he';
import { en } from '../lib/i18n/messages/contracts/en';
import { e2eSql } from './helpers';

/**
 * AU-15 · a price accepted three times is proposed as the contract price, in the
 * contracts queue: the owner sets it (and can take it back), management may put it
 * aside. Adds its own product, three decided invoices and their decisions, and
 * removes them again, so the sums of the demo do not move for the next spec.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, '..', '..', '..', 'docs', 'ux', 'build-1', 'au-15-22');
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } as const;
const DESK = { viewport: { width: 1440, height: 900 } } as const;
const OWNER = 'owner@kfar-hazeitim.test';
const MANAGER = 'manager@kfar-hazeitim.test';
const PASSWORD = 'RestoMatch-Demo-2026!'; // the seed's public local default
const PRODUCT = 'חזה עוף טרי';
const S = he.queue.suggest;

test.describe.configure({ mode: 'serial' });

async function clean() {
  const sql = e2eSql();
  try {
    await sql`delete from audit_log where action like 'suggestion.%' or after->>'au15' = 'e2e'`;
    await sql`delete from supplier_contract_prices where product_id in (select id from products where canonical_name = ${PRODUCT})`;
    await sql`delete from invoices where invoice_number like 'AU15-%'`;
    await sql`delete from purchase_orders where source_ref = 'au15-e2e'`;
    await sql`delete from products where canonical_name = ${PRODUCT}`;
  } finally {
    await sql.end();
  }
}

test.beforeAll(async () => {
  await clean();
  const sql = e2eSql();
  try {
    const [owner] = await sql`select u.id as user_id, m.restaurant_id from users u join memberships m on m.user_id = u.id where u.email = ${OWNER} limit 1`;
    const rid = owner!.restaurant_id as string;
    await sql`update restaurants set settings = jsonb_set(coalesce(settings, '{}'), '{features}', coalesce(settings->'features', '{}') || '{"contracts": true}') where id = ${rid}`;
    const [supplier] = await sql`select id from suppliers where restaurant_id = ${rid} order by name limit 1`;
    const [product] = await sql`insert into products (restaurant_id, canonical_name, name_en, default_unit, supplier_id) values (${rid}, ${PRODUCT}, 'Fresh chicken breast', 'ק״ג', ${supplier!.id}) returning id`;
    for (const [i, price] of ['41.80', '42.10', '42.00'].entries()) {
      const at = new Date(Date.now() - (22 - i * 7) * 86_400_000);
      const [po] = await sql`insert into purchase_orders (restaurant_id, supplier_id, status, source, source_ref, expected_delivery_at) values (${rid}, ${supplier!.id}, 'closed', 'manual', 'au15-e2e', ${at}) returning id`;
      const [line] = await sql`insert into po_lines (po_id, product_id, qty_ordered, unit, unit_price_expected) values (${po!.id}, ${product!.id}, 10, 'ק״ג', 38) returning id`;
      const total = Number(price) * 10;
      const [inv] = await sql`insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, status, source, total_excl_vat, vat_amount, total_incl_vat)
        values (${rid}, ${supplier!.id}, ${`AU15-${i + 1}`}, ${at}, 'paid', 'photo', ${total}, ${(total * 0.18).toFixed(2)}, ${(total * 1.18).toFixed(2)}) returning id`;
      const [run] = await sql`insert into match_runs (restaurant_id, invoice_id, po_id, overall_status) values (${rid}, ${inv!.id}, ${po!.id}, 'minor') returning id`;
      const [gap] = await sql`insert into discrepancies (restaurant_id, match_run_id, type, severity, product_id, po_line_id, expected_value, actual_value, delta_amount, resolution_status, resolved_by, resolved_at)
        values (${rid}, ${run!.id}, 'PRICE_HIGHER', 'warn', ${product!.id}, ${line!.id}, 38, ${price}, ${(total - 380).toFixed(2)}, 'rejected', ${owner!.user_id}, ${at}) returning id`;
      await sql`insert into audit_log (restaurant_id, user_id, action, entity_type, entity_id, at, after)
        values (${rid}, ${owner!.user_id}, 'discrepancy.rejected', 'discrepancy', ${gap!.id}, ${at}, ${sql.json({ status: 'rejected', reasonCode: 'price_agreed', au15: 'e2e' })})`;
    }
  } finally {
    await sql.end();
  }
});
test.afterAll(clean);

async function as(page: Page, email: string, locale: 'he' | 'en' = 'he') {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.goto('/login');
  const form = page.locator('form', { has: page.locator('input[name="password"]') });
  await form.locator('input[name="email"]').fill(email);
  await form.locator('input[name="password"]').fill(PASSWORD);
  await form.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.goto('/dashboard/contracts', { waitUntil: 'networkidle' });
}
/** The message itself, not its copy for a screen reader. */
const said = (page: Page, text: string) => page.locator('p').filter({ hasText: text });
const card = (page: Page) => page.getByTestId('suggestion-card').filter({ hasText: /חזה עוף טרי|Fresh chicken breast/ });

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
  test('the owner sets the price and takes it back', async ({ page }) => {
    await as(page, OWNER);
    await expect(card(page)).toContainText(S.title.replace('{product}', PRODUCT));
    await expect(card(page).getByTestId('suggestion-price')).toContainText('42');
    await shot(page, '01-proposal-1440');
    await card(page).getByText(S.invoices, { exact: true }).click();
    await expect(card(page).getByRole('link')).toHaveCount(3);
    await card(page).getByTestId('suggestion-accept').click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(S.effect);
    expect(await serious(page)).toEqual([]);
    await shot(page, '02-set-the-price-1440');
    await dialog.getByRole('button', { name: /קבעו/ }).click();
    await expect(said(page, S.accepted)).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await page.getByRole('button', { name: S.undo, exact: true }).click();
    await expect(said(page, S.undone)).toBeVisible();
    await expect(card(page)).toHaveCount(1);
  });
  test('management waits for the owner, and may put it aside', async ({ page }) => {
    await as(page, MANAGER);
    await expect(card(page)).toContainText(S.waiting);
    await expect(card(page).getByTestId('suggestion-accept')).toHaveCount(0);
    await card(page).getByTestId('suggestion-dismiss').click();
    await expect(said(page, S.dismissed)).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await page.getByRole('button', { name: S.undo, exact: true }).click();
    await expect(card(page)).toHaveCount(1);
  });
  test('in English', async ({ page }) => {
    await as(page, OWNER, 'en');
    await expect(card(page)).toContainText(en.queue.suggest.title.replace('{product}', 'Fresh chicken breast'));
    expect(await serious(page)).toEqual([]);
  });
});

test.describe('390', () => {
  test.use(PHONE);
  test('fits the phone, and its targets are big enough', async ({ page }) => {
    await as(page, OWNER);
    await expect(card(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    for (const el of [card(page).getByTestId('suggestion-accept'), card(page).getByTestId('suggestion-dismiss'), card(page).locator('summary')]) {
      expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await shot(page, '03-proposal-390');
  });
});
