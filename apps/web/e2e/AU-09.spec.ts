import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql } from './helpers';
import { en } from '../lib/i18n/messages/consolidated/en';
import { he } from '../lib/i18n/messages/consolidated/he';
import { formatDay } from '../lib/components/money/format';

/**
 * AU-09 · which delivery notes a consolidated invoice covers, on the seeded demo restaurant: last month's
 * GD-M (one overcharged line, ₪36.00 before VAT) and BR-R (two notes, no gap), and one invoice made here
 * (`AU09-M`, its own supplier and product, removed after) whose quantity two sets of notes fit.
 */
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = 'e2e/__screenshots__/AU-09';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

test.use({ storageState: OWNER_STATE, viewport: DESKTOP, ...(process.env.AU09_SHOTS ? { deviceScaleFactor: 2 } : {}) });

type Sql = ReturnType<typeof e2eSql>;
const withSql = async <T>(fn: (sql: Sql) => Promise<T>): Promise<T> => {
  const sql = e2eSql();
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
};

async function cleanup(sql: Sql) {
  const sup = sql`select id from suppliers where name in ('AU09 ירקות', 'AU09 מאפייה')`;
  const pos = sql`select id from purchase_orders where supplier_id in (${sup})`;
  const inv = sql`select id from invoices where supplier_id in (${sup})`;
  await sql`delete from audit_log where entity_id in (${inv})`;
  await sql`delete from invoice_lines where invoice_id in (${inv})`;
  await sql`delete from invoices where supplier_id in (${sup})`;
  await sql`delete from gr_lines where gr_id in (select id from goods_receipts where po_id in (${pos}))`;
  await sql`delete from goods_receipts where po_id in (${pos})`;
  await sql`delete from po_lines where po_id in (${pos})`;
  await sql`delete from purchase_orders where supplier_id in (${sup})`;
  await sql`delete from products where canonical_name = 'AU09 עגבניות'`;
  await sql`delete from suppliers where name in ('AU09 ירקות', 'AU09 מאפייה')`;
}

let twoFit: string;
/** Lists four notes and their sums, and no products: one billed above, one below, one not received. */
let notesOnly: string;
test.beforeAll(() =>
  withSql(async (sql) => {
    await cleanup(sql);
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const [s] = await sql<{ id: string }[]>`insert into suppliers (restaurant_id, name) values (${r!.id}, 'AU09 ירקות') returning id`;
    const [p] = await sql<{ id: string }[]>`insert into products (restaurant_id, canonical_name, category, default_unit) values (${r!.id}, 'AU09 עגבניות', 'ירקות', 'kg') returning id`;
    for (const [day, qty, number] of [[5, 10, '70001'], [12, 6, '70002'], [20, 6, '70003']] as const) {
      const at = `2026-10-${String(day).padStart(2, '0')}T06:00:00Z`;
      const [po] = await sql<{ id: string }[]>`
        insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source) values (${r!.id}, ${s!.id}, ${at}, 'closed', 'manual') returning id`;
      const [pl] = await sql<{ id: string }[]>`
        insert into po_lines (po_id, product_id, qty_ordered, unit, unit_price_expected) values (${po!.id}, ${p!.id}, ${qty}, 'kg', 8.5) returning id`;
      const [gr] = await sql<{ id: string }[]>`
        insert into goods_receipts (restaurant_id, po_id, received_at, status, notes) values (${r!.id}, ${po!.id}, ${at}, 'completed', ${`ת.מ. ${number}`}) returning id`;
      await sql`insert into gr_lines (gr_id, po_line_id, product_id, qty_received, qty_rejected) values (${gr!.id}, ${pl!.id}, ${p!.id}, ${qty}, 0)`;
    }
    const payload = { provider: 'reconciled', raw: { kind: 'consolidated', periodStart: '2026-10-01', periodEnd: '2026-10-31', deliveryNotes: [] } };
    const [inv] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source, ocr_payload)
      values (${r!.id}, ${s!.id}, 'AU09-M', '2026-10-31T10:00:00Z', 144, 25.92, 169.92, 'parsed', 'manual', ${sql.json(payload)}) returning id`;
    twoFit = inv!.id;
    await sql`insert into invoice_lines (invoice_id, product_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
      values (${twoFit}, ${p!.id}, 'AU09 עגבניות', 16, 'kg', 9, 144)`;

    const [baker] = await sql<{ id: string }[]>`insert into suppliers (restaurant_id, name) values (${r!.id}, 'AU09 מאפייה') returning id`;
    for (const [day, qty, number] of [[5, 10, '80001'], [12, 6, '80002'], [20, 8, '80003']] as const) {
      const at = `2026-10-${String(day).padStart(2, '0')}T06:00:00Z`;
      const [po] = await sql<{ id: string }[]>`
        insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source) values (${r!.id}, ${baker!.id}, ${at}, 'closed', 'manual') returning id`;
      const [pl] = await sql<{ id: string }[]>`
        insert into po_lines (po_id, product_id, qty_ordered, unit, unit_price_expected) values (${po!.id}, ${p!.id}, ${qty}, 'kg', 10) returning id`;
      const [gr] = await sql<{ id: string }[]>`
        insert into goods_receipts (restaurant_id, po_id, received_at, status, notes) values (${r!.id}, ${po!.id}, ${at}, 'completed', ${`ת.מ. ${number}`}) returning id`;
      await sql`insert into gr_lines (gr_id, po_line_id, product_id, qty_received, qty_rejected) values (${gr!.id}, ${pl!.id}, ${p!.id}, ${qty}, 0)`;
    }
    const deliveryNotes = [['80001', 120, '05'], ['80002', 60, '12'], ['80003', 70, '20'], ['80004', 40, '27']].map(([number, totalExclVat, d]) => ({ number, totalExclVat, date: `2026-10-${d}` }));
    const [only] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source, ocr_payload)
      values (${r!.id}, ${baker!.id}, 'AU09-N', '2026-10-31T10:00:00Z', 290, 52.2, 342.2, 'parsed', 'manual', ${sql.json({ ...payload, raw: { ...payload.raw, deliveryNotes } } as never)}) returning id`;
    notesOnly = only!.id;
  }),
);
test.afterAll(() => withSql(cleanup));

const seeded = (prefix: string) =>
  withSql(async (sql) => {
    const [row] = await sql<{ id: string }[]>`
      select i.id from invoices i join restaurants r on r.id = i.restaurant_id
      where r.name = ${DEMO_RESTAURANT_NAME} and i.invoice_number like ${`${prefix}-%`} and i.status = 'parsed' and i.ocr_payload -> 'raw' ->> 'kind' = 'consolidated'
      order by i.invoice_date desc limit 1`;
    if (!row) throw new Error(`no open ${prefix} invoice in the seed`);
    return row.id;
  });
const block = (page: Page) => page.getByTestId('consolidated-set');
const open = async (page: Page, id: string, lang: 'he' | 'en' = 'he') => {
  await page.goto(`/dashboard/invoices/${id}?lang=${lang}`);
  await expect(block(page)).toBeVisible();
};
async function axe(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const res = await w.axe.run({ include: [['[data-testid="consolidated-set"]']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  });
}
const shot = (page: Page, name: string) => (process.env.AU09_SHOTS ? block(page).screenshot({ animations: 'disabled', path: `${SHOTS}/${name}.png` }) : undefined);
const checkedToday = () => `נבדק · בעלים · ${formatDay(new Date(), 'he')}`;

test('GD-M: eight notes, the gap is a price, its row opens on the line; checked, and taken back', async ({ page }) => {
  const errors = collectPageErrors(page);
  await open(page, await seeded('GD-M'));
  const b = block(page);
  await expect(b.getByTestId('set-words')).toHaveText('8 תעודות משלוח מכסות את החשבונית');
  await expect(b.getByTestId('set-gap')).toContainText('36.00');
  await expect(b.getByTestId('set-gap')).toContainText('לפני מע״מ');
  await expect(b.locator('details')).toHaveCount(1);
  const price = b.getByTestId('set-cause-price');
  await price.locator('summary').click();
  await expect(price.getByText(he.products.poPrice)).toBeVisible();
  expect((await price.locator('summary').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await axe(page)).toEqual([]);
  await shot(page, 'gd-m-1440-he');

  const button = b.getByTestId('set-check');
  await expect(button).toHaveText(he.set.check);
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await button.click();
  await expect(b.getByTestId('set-checked')).toHaveText(checkedToday());
  await expect(button).toHaveCount(0);
  await shot(page, 'gd-m-checked-1440-he');
  await page.getByRole('button', { name: he.set.undo, exact: true }).click();
  await expect(b.getByTestId('set-checked')).toHaveCount(0);
  await expect(button).toBeVisible();
  expect(errors).toEqual([]);
});

test('BR-R: two notes cover it, and there is no gap line', async ({ page }) => {
  await open(page, await seeded('BR-R'));
  await expect(block(page).getByTestId('set-words')).toHaveText('2 תעודות משלוח מכסות את החשבונית');
  await expect(block(page).getByTestId('set-gap')).toHaveCount(0);
  await shot(page, 'br-r-1440-he');
});

test('two sets fit: the notes that differ side by side; chosen, then out of date after an edit', async ({ page }) => {
  const errors = collectPageErrors(page);
  await open(page, twoFit);
  const b = block(page);
  await expect(b.getByTestId('set-words')).toHaveText('יש 2 אפשרויות שמתאימות לכמויות');
  const options = b.getByTestId('set-option');
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText('70002');
  await expect(options.nth(1)).toContainText('70003');
  await expect(b.getByTestId('set-common')).toHaveText('בכל האפשרויות: ת.מ. 70001');
  for (const o of await options.all()) await expect(o).not.toContainText('70001');
  const [first, second] = [await options.nth(0).boundingBox(), await options.nth(1).boundingBox()];
  expect(Math.abs(first!.y - second!.y)).toBeLessThan(2);
  expect(await axe(page)).toEqual([]);
  await shot(page, 'two-fit-1440-he');

  await options.nth(1).getByRole('button', { name: he.set.choose }).click();
  await expect(b.getByTestId('set-checked')).toHaveText(checkedToday());
  await expect(b.getByTestId('set-words')).toHaveText('2 תעודות משלוח מכסות את החשבונית');
  // The panel under it compares with the notes that were chosen.
  await expect(page.getByTestId('xmatch-notes')).toContainText('70003');
  await expect(page.getByTestId('xmatch-notes')).not.toContainText('70002');

  await withSql((sql) => sql`update invoice_lines set unit_price_billed = 9.5, line_total = 152 where invoice_id = ${twoFit}`);
  await open(page, twoFit);
  await expect(b.getByTestId('set-checked')).toHaveText(`נבדק ב-${formatDay(new Date(), 'he')}, ומאז החשבונית השתנתה`);
  await expect(b.getByTestId('set-option')).toHaveCount(2);
  await shot(page, 'outdated-1440-he');

  // Long after the ten seconds: the mark is taken back from the screen, and the story says so.
  const undo = b.getByTestId('set-undo');
  await expect(undo).toHaveText(he.set.undoCheck);
  expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await undo.click();
  await expect(b.getByTestId('set-checked')).toHaveCount(0);
  await expect(undo).toHaveCount(0);
  const { events } = (await (await page.request.get(`/api/trpc/invoices.history?input=${encodeURIComponent(JSON.stringify({ json: { invoiceId: twoFit } }))}`)).json()).result.data.json as { events: Array<{ kind: string; by: string }> };
  expect(events.slice(0, 2).map((e) => [e.kind, e.by])).toEqual([['set_undone', 'owner'], ['set_checked', 'owner']]);
  expect(errors).toEqual([]);
});

test('an invoice that lists only notes: each against what came, a letter for the one billed above, no lines table', async ({ page }) => {
  const errors = collectPageErrors(page);
  await open(page, notesOnly);
  const panel = page.getByTestId('consolidated-panel');
  const row = (n: string) => panel.getByTestId('xmatch-notes').locator('tbody tr', { has: page.getByRole('cell', { name: n, exact: true }) });
  await expect(row('80001')).toContainText(he.noteSum.above);
  // A note that fits says nothing: its state cell is empty.
  await expect(row('80002').locator('td').last()).toHaveText('');
  await expect(row('80003')).toContainText(he.noteSum.below);
  await expect(panel.getByTestId('xmatch-review-note_not_in_system')).toContainText('80004');
  await expect(panel.getByTestId('xmatch-note-finding')).toContainText('120.00');
  await expect(panel.getByTestId('xmatch-products')).toHaveCount(0);
  // Not in edit mode, no empty table, nothing that asks for lines.
  await expect(page.getByTestId('add-invoice-line-row')).toHaveCount(0);
  await expect(page.locator('#inv-num')).toHaveCount(0);
  const whole = (name: string) => (process.env.AU09_SHOTS ? panel.screenshot({ animations: 'disabled', path: `${SHOTS}/${name}.png` }) : undefined);
  await whole('notes-only-1440-he');

  await page.emulateMedia({ media: 'print' });
  const letter = page.getByTestId('xmatch-letter');
  await expect(letter.locator('li')).toHaveCount(1);
  await expect(letter.locator('li')).toContainText('80001');
  // What the supplier gets says nothing of the note billed less.
  await expect(panel.getByText('80003').filter({ visible: true })).toHaveCount(0);
  await whole('notes-only-letter-he');
  await page.emulateMedia({ media: 'screen' });

  await page.setViewportSize(PHONE);
  await open(page, notesOnly);
  await expect(panel.getByTestId('xmatch-note-cards')).toContainText(he.noteSum.below);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width + 1);
  await page.setViewportSize({ ...PHONE, height: 2600 }); // the bar at the foot, out of the picture
  await whole('notes-only-390-he');
  expect(errors).toEqual([]);
});

test('English, and a phone: the same facts, no button, no sideways scroll', async ({ page }) => {
  const id = await seeded('GD-M');
  await open(page, id, 'en');
  await expect(block(page).getByTestId('set-words')).toHaveText('8 delivery notes cover this invoice');
  await expect(block(page).getByTestId('set-check')).toHaveText(en.set.check);
  expect(await axe(page)).toEqual([]);
  await shot(page, 'gd-m-1440-en');
  await page.setViewportSize(PHONE);
  for (const [name, invoice] of [['gd-m', id], ['two-fit', twoFit]] as const) {
    await open(page, invoice);
    await expect(block(page).getByTestId('set-words')).toBeVisible();
    for (const button of await block(page).getByTestId(/^set-(check|undo)$/).all()) await expect(button).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width + 1);
    expect(await axe(page)).toEqual([]);
    await shot(page, `${name}-390-he`);
  }
});

for (const role of ['receiver', 'chef'] as const) {
  test(`the ${role} never sees it`, async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL!, storageState: { cookies: [], origins: [] } });
    try {
      const page = await ctx.newPage();
      const { csrfToken } = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
      await page.request.post('/api/auth/callback/credentials', {
        form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken, callbackUrl: '/dashboard' },
        maxRedirects: 0,
      });
      const { user } = (await (await page.request.get('/api/auth/session')).json()) as { user?: { role?: string } };
      expect(user?.role).toBe(role);
      await page.goto(`/dashboard/invoices/${twoFit}`);
      await expect(page.locator('body')).toBeVisible();
      await expect(block(page)).toHaveCount(0);
      await expect(page.getByTestId('consolidated-panel')).toHaveCount(0);
      const input = encodeURIComponent(JSON.stringify({ json: { invoiceId: twoFit } }));
      expect((await page.request.get(`/api/trpc/consolidated.proposeSet?input=${input}`)).status()).toBe(403);
    } finally {
      await ctx.close();
    }
  });
}
