import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { ingest } from '../lib/i18n/messages/ingest';
import { orders } from '../lib/i18n/messages/orders';
import { supplierConfirm } from '../lib/i18n/messages/supplierConfirm';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/**
 * UNSLOP-05 · the orders list, one order, and what an empty tab says (items 12, 13, 24 of
 * docs/ux/unslop/AUDIT.he.md): one toolbar row, a tag only for an exception, the supplier's
 * changes under the title, the same words for one state on both screens, an empty tab that
 * says what is empty.
 */
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
const ITEMS = { qty: 'UNSLOP-05 פלפל', price: 'UNSLOP-05 עגבניות', out: 'UNSLOP-05 חסה' };
const NOTE = 'חלק מהסחורה יגיע מחר בבוקר';

test.use({ storageState: OWNER_STATE });

/** Order ids by what is special about them. */
const po = { changed: '', plain: '', late: '', failed: '' };
const supplierIds: string[] = [];

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    if (!r) throw new Error('demo restaurant missing from the e2e DB');
    const supplier = async (name: string) => {
      const [row] = await sql<{ id: string }[]>`
        insert into suppliers (restaurant_id, name, active) values (${r.id}, ${`${name} ${Date.now()}`}, true) returning id`;
      supplierIds.push(row!.id);
      return row!.id;
    };
    const plainSupplier = await supplier('UNSLOP-05 ספק');
    const longName = await supplier('UNSLOP-05 ספק פירות וירקות השרון ובניו');
    const place = async (channel: 'email' | 'whatsapp', deliveryInDays: number, supplierId = plainSupplier) => {
      const [row] = await sql<{ id: string }[]>`
        insert into purchase_orders (restaurant_id, supplier_id, status, source, notes, sent_at, sent_channel, expected_delivery_at, total_estimated)
        values (${r.id}, ${supplierId}, 'sent', 'manual', 'e2e-UNSLOP-05', now(), ${channel}, now() + ${`${deliveryInDays} days`}::interval, '100.00')
        returning id`;
      return row!.id;
    };
    const line = async (poId: string, name: string, qty: number, price: number) => {
      const [row] = await sql<{ id: string }[]>`
        insert into po_lines (po_id, raw_description, qty_ordered, unit, unit_price_expected)
        values (${poId}, ${name}, ${qty}, 'ק״ג', ${price}) returning id`;
      return row!.id;
    };
    po.changed = await place('whatsapp', 3, longName);
    const [qty, price, out] = [
      await line(po.changed, ITEMS.qty, 9, 9.85),
      await line(po.changed, ITEMS.price, 15, 12.96),
      await line(po.changed, ITEMS.out, 4, 5),
    ];
    const [link] = await sql<{ id: string }[]>`
      insert into supplier_confirm_links (restaurant_id, po_id, token_hash, expires_at)
      values (${r.id}, ${po.changed}, md5(random()::text) || md5(random()::text), now() + interval '72 hours') returning id`;
    await sql`insert into supplier_responses (restaurant_id, po_id, link_id, status, lines, note)
      values (${r.id}, ${po.changed}, ${link!.id}, 'changes', ${sql.json([
        { poLineId: qty, qtyAvailable: 5, proposedUnitPrice: null },
        { poLineId: price, qtyAvailable: null, proposedUnitPrice: 14 },
        { poLineId: out, qtyAvailable: 0, proposedUnitPrice: null },
      ])}, ${NOTE})`;
    po.plain = await place('email', 3);
    await line(po.plain, ITEMS.qty, 2, 10);
    po.late = await place('email', -2);
    await line(po.late, ITEMS.qty, 2, 10);
    po.failed = await place('email', 3);
    await line(po.failed, ITEMS.qty, 2, 10);
    await sql`insert into notifications_outbox (restaurant_id, channel, target, subject, body, status, last_error, related_entity_type, related_entity_id, dedupe_key)
      values (${r.id}, 'email', 'orders@supplier.test', 'הזמנה', 'הזמנה חדשה', 'failed', 'Resend 500', 'purchase_order', ${po.failed}, ${`po:${po.failed}:placed`})`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    const ids = Object.values(po).filter(Boolean);
    if (ids.length) {
      await sql`delete from notifications_outbox where related_entity_id in ${sql(ids)}`;
      await sql`delete from audit_log where entity_type = 'purchase_order' and entity_id in ${sql(ids)}`;
      await sql`delete from purchase_orders where id in ${sql(ids)}`;
    }
    if (supplierIds.length) await sql`delete from suppliers where id in ${sql(supplierIds)}`;
  } finally {
    await sql.end();
  }
});

async function setLocale(page: Page, locale: 'he' | 'en') {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}

/** The screen itself; the menu around it belongs to the shell and has its own specs. */
async function axeSeriousOrWorse(page: Page): Promise<string[]> {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running')).catch(() => {});
  await page.addScriptTag({ content: AXE_SOURCE });
  const res = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: Array<{ target: unknown[] }> }> }> } }).axe;
    return axe.run('main', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
  });
  return res.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
/** This spec's order on the list: the table row on a desktop, the card on a phone. */
const rowOf = (page: Page, id: string) =>
  page.locator('[data-testid="order-row"], [data-testid="order-card"]').filter({ visible: true, has: page.locator(`a[href="/dashboard/orders/${id}"]`) });

for (const locale of ['he', 'en'] as const) {
  const m = orders[locale];
  test.describe(`${locale} · desktop 1440`, () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('list: tabs, search and the filter share one row; the two filter groups open from the filter', async ({ page }) => {
      const errors = collectPageErrors(page);
      await setLocale(page, locale);
      await page.goto('/dashboard/orders');
      await expect(rowOf(page, po.changed)).toBeVisible({ timeout: 30_000 });
      const filter = page.getByTestId('orders-filter').getByRole('button').first();
      const band = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!;
      const [tabs, search, button] = [await band(page.locator('#main-content [data-view="week"]')), await band(page.getByTestId('orders-search')), await band(filter)];
      expect(tabs.y).toBeLessThan(search.y + search.height);
      expect(search.y).toBeLessThan(tabs.y + tabs.height);
      expect(Math.abs(search.y - button.y)).toBeLessThanOrEqual(2);

      // "₪" is on every row, so the header does not repeat it.
      await expect(page.getByRole('columnheader', { name: m.columns.total, exact: true })).toBeVisible();
      expect(m.columns.total).not.toContain('₪');

      await expect(page.getByRole('group', { name: m.w2.answer.column })).toHaveCount(0);
      await filter.click();
      await expect(page.getByRole('group', { name: m.columns.status })).toBeVisible();
      await expect(page.getByRole('group', { name: m.w2.answer.column })).toBeVisible();
      expect(await axeSeriousOrWorse(page), 'axe with the filter open').toEqual([]);
      await page.getByRole('group', { name: m.w2.answer.column }).getByRole('button', { name: m.w2.answer.changesShort }).click();
      await expect(rowOf(page, po.plain)).toHaveCount(0);
      await expect(rowOf(page, po.changed)).toBeVisible();
      await expect(filter).toHaveText(m.list.filterOn.replace('{count}', '1'));
      await page.keyboard.press('Escape');
      await expect(page.getByRole('group', { name: m.w2.answer.column })).toHaveCount(0);
      await expect(filter).toBeFocused();
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
      expect(errors, errors.join('\n')).toEqual([]);
    });

    test('list: an ordinary state is an icon and a word; only an exception has the amber tag', async ({ page }) => {
      await setLocale(page, locale);
      await page.goto('/dashboard/orders');
      const plain = rowOf(page, po.plain);
      await expect(plain.getByTestId('order-status')).toHaveText(m.status.sent, { timeout: 30_000 });
      await expect(plain.locator('[data-badge], [data-testid="order-late"]')).toHaveCount(0);
      await expect(rowOf(page, po.failed).getByTestId('order-status').locator('[data-badge="warning"]')).toHaveText(m.status.unsent);
      await expect(rowOf(page, po.late).getByTestId('order-late')).toHaveText(m.w2.views.late);
      await expect(rowOf(page, po.changed).getByTestId('order-answer')).toHaveText(m.w2.answer.changes.replace('{count}', '3'));
      for (const id of Object.values(po)) {
        await expect(rowOf(page, id).getByTestId('order-ref')).toHaveText(`#${id.slice(0, 8).toUpperCase()}`);
      }
    });

    test('"needs action" holds the changed order, and its number equals its rows', async ({ page }) => {
      await setLocale(page, locale);
      await page.goto('/dashboard/orders');
      const tab = page.locator('#main-content [data-view="action"]');
      await expect(tab).toContainText(/\d/, { timeout: 30_000 });
      const count = Number((await tab.innerText()).replace(/\D+/g, ''));
      await tab.click();
      await expect(rowOf(page, po.plain)).toHaveCount(0);
      await expect(rowOf(page, po.changed)).toBeVisible();
      await expect(rowOf(page, po.late)).toBeVisible();
      await expect(page.getByTestId('order-row')).toHaveCount(Math.min(count, 50));
    });

    test('order page: the changes are under the title, each fact once, the same words as the list', async ({ page }) => {
      const errors = collectPageErrors(page);
      await setLocale(page, locale);
      const res = await page.goto(`/dashboard/orders/${po.changed}`);
      // Already in the server's HTML: no first guess that a later read corrects.
      const html = await res!.text();
      expect(html).toContain(m.w2.manual.sentLabel);
      const answer = page.getByTestId('supplier-answer');
      const main = page.locator('main').first();
      await expect(answer.getByRole('heading')).toHaveText(locale === 'he' ? 'הספק שינה 3 שורות' : 'The supplier changed 3 lines');
      const lines = answer.getByTestId('supplier-change');
      await expect(lines).toHaveCount(3);
      if (locale === 'he') {
        await expect(lines.nth(0)).toHaveText(`5 ק״ג ${ITEMS.qty} במקום 9`);
        await expect(lines.nth(1)).toContainText(`${ITEMS.price} ב-`);
        await expect(lines.nth(2)).toHaveText(`אין במלאי: ${ITEMS.out} (הוזמנו 4 ק״ג)`);
      } else {
        await expect(lines.nth(0)).toHaveText(new RegExp(`^5 .+ ${ITEMS.qty} instead of 9$`));
        await expect(lines.nth(1)).toHaveText(new RegExp(`^${ITEMS.price} at .*14\\.00.* instead of .*12\\.96`));
        await expect(lines.nth(2)).toContainText(ITEMS.out);
      }
      await expect(lines.nth(1)).toContainText('14.00');
      await expect(lines.nth(1)).toContainText('12.96');
      await expect(answer).toContainText(NOTE);
      // Above the order itself.
      expect((await answer.boundingBox())!.y).toBeLessThan((await page.getByTestId('order-header').boundingBox())!.y);

      await expect(page.getByTestId('order-status')).toHaveText(m.w2.manual.sentLabel);
      await expect(page.getByTestId('send-status')).toHaveCount(0);
      await expect(page.getByTestId('order-timeline')).toContainText(/\d{2}[./]\d{2}[./]\d{4} · \d{2}:\d{2}.*\d{2}[./]\d{2}[./]\d{4} · \d{2}:\d{2}/s);
      // The code once, and no link left to send.
      expect((await main.innerText()).split(`#${po.changed.slice(0, 8).toUpperCase()}`).length - 1).toBe(1);
      await expect(page.getByTestId('supplier-confirm-card')).toHaveCount(0);
      expect(await axeSeriousOrWorse(page), 'axe on the order').toEqual([]);
      expect(errors, errors.join('\n')).toEqual([]);
    });

    test('"mark as handled" takes the changed order out of "needs action"; undo brings it back', async ({ page }) => {
      const words = supplierConfirm[locale].card;
      const actionCount = async () => {
        await page.goto('/dashboard/orders');
        const tab = page.locator('#main-content [data-view="action"]');
        await expect(tab).toContainText(/\d/, { timeout: 30_000 });
        const count = Number((await tab.innerText()).replace(/\D+/g, ''));
        await tab.click();
        await expect(rowOf(page, po.late)).toBeVisible();
        await expect(rowOf(page, po.plain)).toHaveCount(0);
        return count;
      };
      await setLocale(page, locale);
      const before = await actionCount();
      await expect(rowOf(page, po.changed)).toBeVisible();

      await page.goto(`/dashboard/orders/${po.changed}`);
      const box = page.getByTestId('changes-handled');
      await box.getByRole('button', { name: words.markHandled }).click();
      await expect(box.getByRole('status')).toContainText(locale === 'he' ? 'טופל על ידי' : 'Handled by', { timeout: 30_000 });
      await expect(box.getByRole('button', { name: words.markHandled })).toHaveCount(0);
      // What the supplier changed stays on the page.
      await expect(page.getByTestId('supplier-change')).toHaveCount(3);
      expect(await axeSeriousOrWorse(page), 'axe on a handled order').toEqual([]);

      expect(await actionCount()).toBe(before - 1);
      await expect(rowOf(page, po.changed)).toHaveCount(0);
      await page.locator('#main-content [data-view="all"]').click();
      const answer = rowOf(page, po.changed).getByTestId('order-answer');
      await expect(answer).toHaveText(m.w2.answer.handled);

      await page.goto(`/dashboard/orders/${po.changed}`);
      await box.getByRole('button', { name: words.undoHandled }).click();
      await expect(box.getByRole('button', { name: words.markHandled })).toBeVisible({ timeout: 30_000 });
      expect(await actionCount()).toBe(before);
      await expect(rowOf(page, po.changed)).toBeVisible();
    });

    test('an empty tab says what is empty, with no second "new order" button', async ({ page }) => {
      await setLocale(page, locale);
      // The demo restaurant always has late orders, so the browser gets an empty answer for the views.
      await page.route('**/api/trpc/**orders.list**', async (route) => {
        if (!decodeURIComponent(route.request().url()).includes('"view"')) return route.continue();
        const response = await route.fetch();
        const body = JSON.stringify(await response.json(), (_k, v: unknown) =>
          Array.isArray(v) && v.length > 0 && typeof v[0] === 'object' && v[0] !== null && 'lineCount' in v[0] ? [] : v,
        );
        return route.fulfill({ response, body });
      });
      await page.goto('/dashboard/orders');
      await expect(rowOf(page, po.plain)).toBeVisible({ timeout: 30_000 });
      const newOrder = page.locator('main a[href="/dashboard/orders/new"]').filter({ visible: true });
      const buttons = await newOrder.count();
      for (const view of ['action', 'late', 'drafts'] as const) {
        await page.locator(`#main-content [data-view="${view}"]`).click();
        await expect(page.getByText(m.list.emptyView[view], { exact: true })).toBeVisible();
        await expect(page.getByText(m.list.emptyBody)).toHaveCount(0);
        await expect(newOrder).toHaveCount(buttons);
      }
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    });

    test('a filter with no result says so and can be cleared', async ({ page }) => {
      await setLocale(page, locale);
      await page.goto('/dashboard/orders');
      await expect(rowOf(page, po.plain)).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('orders-search').fill('zz-no-such-order');
      await expect(page.getByText(m.list.noSearchResults, { exact: true })).toBeVisible();
      await page.getByTestId('orders-search').fill('');
      // A draft never reached the supplier, so no draft is confirmed.
      await page.locator('#main-content [data-view="drafts"]').click();
      await page.getByTestId('orders-filter').getByRole('button').first().click();
      await page.getByRole('group', { name: m.w2.answer.column }).getByRole('button', { name: m.w2.answer.confirmed, exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(page.getByText(m.list.emptyFiltered, { exact: true })).toBeVisible();
      await page.getByRole('button', { name: m.list.clearFilter }).click();
      await expect(page.getByText(m.list.emptyFiltered, { exact: true })).toHaveCount(0);
      await page.locator('#main-content [data-view="all"]').click();
      await expect(rowOf(page, po.plain)).toBeVisible();
    });

    test('1280 and 1024 px: nothing in the toolbar overlaps, and keyboard order follows the screen', async ({ page }) => {
      await setLocale(page, locale);
      for (const width of [1280, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/dashboard/orders');
        await expect(page.locator('#main-content [data-view="action"]')).toContainText(/\d/, { timeout: 30_000 });
        const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!;
        const [first, last, search] = [await box(page.locator('#main-content [data-view="all"]')), await box(page.locator('#main-content [data-view="week"]')), await box(page.getByTestId('orders-search'))];
        const apart = search.y >= last.y + last.height || (locale === 'he' ? last.x >= search.x + search.width : last.x + last.width <= search.x);
        expect(apart, `tabs and search at ${width}`).toBe(true);
        expect(first.y, `tabs come first at ${width}`).toBeLessThan(search.y + search.height);
        expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
        if (width === 1280) {
          const hidden = await page.locator('table').first().evaluate((t) => t.parentElement!.scrollWidth - t.parentElement!.clientWidth);
          expect(hidden, 'the total and the row menu are on screen, no sideways scroll inside the table').toBeLessThanOrEqual(0);
        }
              }
    });

    test('incoming invoices: the title is the name in the menu; the WhatsApp example follows the page', async ({ page }) => {
      await setLocale(page, locale);
      await page.goto('/dashboard/inbox');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(ingest[locale].inbox.title, { timeout: 30_000 });
      await page.goto('/dashboard/orders/capture');
      const box = page.getByTestId('capture-text');
      await expect(box).toHaveCSS('direction', locale === 'he' ? 'rtl' : 'ltr', { timeout: 30_000 });
    });
  });

  test.describe(`${locale} · phone 390`, () => {
    test.use(PHONE);

    test('"order again" is a link in the last line of the card, 44 px to touch', async ({ page }) => {
      await setLocale(page, locale);
      await page.goto('/dashboard/orders');
      const card = rowOf(page, po.plain);
      const again = card.getByTestId('card-reorder');
      await expect(again).toBeVisible({ timeout: 30_000 });
      const [c, a, total] = [(await card.boundingBox())!, (await again.boundingBox())!, (await card.getByText('100.00').boundingBox())!];
      expect(a.height).toBeGreaterThanOrEqual(44);
      // On the same line as the total, not on a line of its own.
      expect(Math.abs(a.y + a.height / 2 - (total.y + total.height / 2))).toBeLessThanOrEqual(4);
      expect(c.height).toBeLessThan(140);
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
      expect(await axeSeriousOrWorse(page), 'axe on the phone list').toEqual([]);

      await page.getByTestId('orders-filter').getByRole('button').first().tap();
      await expect(page.getByRole('group', { name: m.columns.status })).toBeVisible();
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
    });

    test('a long supplier name stays whole beside a long status', async ({ page }) => {
      await setLocale(page, locale);
      await page.goto('/dashboard/orders');
      const name = rowOf(page, po.changed).locator(`a[href="/dashboard/orders/${po.changed}"]`).first();
      await expect(name).toBeVisible({ timeout: 30_000 });
      const cut = await name.evaluate((el) => getComputedStyle(el).textOverflow === 'ellipsis' || el.scrollWidth > el.clientWidth + 1);
      expect(cut, 'the name is cut').toBe(false);
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
    });

    test('a tab counted 0 says so at once, while its list is still loading', async ({ page }) => {
      await setLocale(page, locale);
      let release = () => {};
      const held = new Promise<void>((r) => (release = r));
      await page.route('**/api/trpc/**orders.**', async (route) => {
        if (decodeURIComponent(route.request().url()).includes('"view"')) await held;
        const response = await route.fetch();
        const body = JSON.stringify(await response.json(), (k, v: unknown) => (k === 'drafts' && typeof v === 'number' ? 0 : v));
        await route.fulfill({ response, body });
      });
      await page.goto('/dashboard/orders');
      await expect(page.locator('#main-content [data-view="drafts"]')).toContainText('0', { timeout: 30_000 });
      await page.locator('#main-content [data-view="drafts"]').tap();
      await expect(page.getByText(m.list.emptyView.drafts, { exact: true })).toBeVisible();
      await expect(page.getByTestId('order-card')).toHaveCount(0);
      release();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    });

    test('order page on a phone: the way back, no sideways scroll', async ({ page }) => {
      await setLocale(page, locale);
      await page.goto(`/dashboard/orders/${po.changed}`);
      await expect(page.getByTestId('supplier-answer')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('main nav a[href="/dashboard/orders"]')).toBeVisible();
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
      expect(await axeSeriousOrWorse(page), 'axe on the phone order').toEqual([]);
    });
  });
}
