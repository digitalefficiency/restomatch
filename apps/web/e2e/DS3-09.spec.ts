import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql, loginViaMagicLink } from './helpers';

/**
 * DS3-09 · credits, month close and export in the clean finish, on the seeded demo tenant:
 *  - the credits desk: the four stages and the supplier rows add up to recovery.list, one row per
 *    supplier, the letter beside the table, the address keeps the stage and the open row, Back and
 *    Escape close, arrows move, and nothing is recorded by opening, undoing or looking;
 *  - the month close: seven steps in the first view, finished ones in one line, one filled button,
 *    the VAT list inside its step;
 *  - the export: the lines by status add up to the file, the range is day first, one button,
 *    the first rows are the file's own first rows;
 *  - axe has no serious finding, and nothing scrolls sideways on a phone.
 */
test.use({ storageState: OWNER_STATE });

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

interface ClaimRow {
  id: string;
  supplierId: string | null;
  status: string;
  outstandingAgorot: number;
  creditedAgorot: number;
}

async function api<T>(page: Page, path: string, input?: unknown): Promise<T> {
  const q = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`;
  const res = await page.request.get(`/api/trpc/${path}${q}`);
  expect(res.status(), path).toBe(200);
  return ((await res.json()) as { result: { data: { json: T } } }).result.data.json;
}

/** "‏2,745.44 ‏₪" → 274544. */
const agorotIn = (text: string) => Math.round(Number((/-?[\d,]+\.\d{2}/.exec(text)?.[0] ?? 'NaN').replace(/,/g, '')) * 100);
const param = (page: Page, key: string) => new URL(page.url()).searchParams.get(key);

async function seriousAxe(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  // The menu's counts fade in once they arrive; a colour halfway through a fade is not the screen's colour.
  await page.waitForLoadState('networkidle');
  await page.evaluate(() =>
    Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))),
  );
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      { exclude: [['nextjs-portal'], ['[data-worker-status]']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } },
    );
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

const filledInView = (page: Page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>('main a, main button')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.top < window.innerHeight && r.bottom > 0 && getComputedStyle(el).backgroundColor === getComputedStyle(document.querySelector('[data-testid="send-letters"], [data-primary="true"] [data-testid^="close-link-"], [data-testid="export-download"]')!).backgroundColor;
      }).length,
  );

test.describe('1440×900', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('credits: stages and supplier rows add up to the requests, one row per supplier', async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.goto('/dashboard/recovery');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('מעקב זיכויים');
    const claims = await api<ClaimRow[]>(page, 'recovery.list', { limit: 5000 });
    const send = claims.filter((c) => c.status === 'claimed' && c.outstandingAgorot > 0);
    const card = page.locator('[data-stage="send"]');
    await expect(card).toBeVisible();
    expect(agorotIn(await card.innerText())).toBe(send.reduce((s, c) => s + c.outstandingAgorot, 0));
    await expect(card).toContainText(String(send.length));

    const open = claims.filter((c) => !['recovered', 'written_off'].includes(c.status));
    const rows = page.getByTestId('supplier-row');
    await expect(rows.first()).toBeVisible();
    await expect(rows).toHaveCount(new Set(open.map((c) => c.supplierId)).size);
    const owed = await rows.locator('td:nth-child(4)').allInnerTexts();
    expect(owed.map(agorotIn).reduce((a, b) => a + b, 0)).toBe(open.reduce((s, c) => s + c.outstandingAgorot, 0));
    // Every supplier row stands in the first view.
    const last = await rows.last().boundingBox();
    expect(last!.y + last!.height).toBeLessThanOrEqual(900);
    expect(await seriousAxe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('credits: the letter opens beside the table; address, Back, Escape and arrows; looking records nothing', async ({ page }) => {
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /recovery\./.test(r.url())) writes.push(r.url());
    });
    await page.goto('/dashboard/recovery');
    await page.getByTestId('send-letters').click();
    const panel = page.getByTestId('supplier-panel');
    await expect(panel.getByTestId('supplier-letter')).toBeVisible();
    await expect(panel.getByTestId('letter-mark-sent')).toBeInViewport();
    expect(param(page, 'doc')).toBeTruthy();
    // Beside, not over: the table is still there and does not overlap.
    const [table, doc] = await Promise.all([page.getByTestId('recovery-claims').boundingBox(), panel.boundingBox()]);
    expect(doc!.x + doc!.width).toBeLessThanOrEqual(table!.x + 1);
    expect(await seriousAxe(page)).toEqual([]);

    // The address opens the same letter.
    const address = page.url();
    await page.reload();
    await expect(page.getByTestId('supplier-letter')).toBeVisible();
    expect(page.url()).toBe(address);
    await page.goto('/dashboard/recovery');
    await page.getByTestId('send-letters').click();
    await expect(panel).toBeVisible();
    await page.goBack();
    await expect(panel).toHaveCount(0);

    const toggles = page.locator('[data-supplier-toggle]');
    await toggles.first().focus();
    await page.keyboard.press('ArrowDown');
    await expect(toggles.nth(1)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('claim-row').first()).toBeVisible();
    expect(param(page, 'open')).toBeTruthy();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('claim-row')).toHaveCount(0);

    await page.locator('[data-stage="returned"]').click();
    await expect.poll(() => param(page, 'tab')).toBe('returned');
    await expect(page.getByText('עוד לא הוחזר זיכוי.')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('supplier-row').first()).toBeVisible();
    expect(writes).toEqual([]);
  });

  test('credits: marking a letter moves on to the next one, and undo leaves everything as it was', async ({ page }) => {
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /recovery\./.test(r.url())) writes.push(r.url());
    });
    await page.goto('/dashboard/recovery');
    await expect(page.locator('[data-stage="send"]')).toBeVisible();
    const before = await page.locator('[data-stage="send"]').innerText();
    await page.getByTestId('send-letters').click();
    const first = param(page, 'doc');
    await page.getByTestId('letter-mark-sent').click();
    await expect.poll(() => param(page, 'doc')).not.toBe(first);
    await expect(page.getByTestId('undo-bar')).toHaveCount(1);
    expect(await page.locator('[data-stage="send"]').innerText()).not.toBe(before);
    await page.getByTestId('undo-button').click();
    await expect.poll(() => page.locator('[data-stage="send"]').innerText()).toBe(before);
    await page.waitForTimeout(11_000);
    expect(writes, 'an undone letter is never recorded').toEqual([]);
  });

  test('credits: several suppliers selected keep every action', async ({ page }) => {
    await page.goto('/dashboard/recovery');
    await page.getByRole('checkbox', { name: 'בחירת כל הספקים' }).check();
    const bar = page.getByTestId('batch-bar');
    for (const name of ['סמנו שהמכתב נשלח', 'הספק אישר', 'בבירור מול הספק', 'סגירה בלי זיכוי']) {
      await expect(bar.getByRole('button', { name })).toBeVisible();
    }
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('month close: seven steps in the first view, one filled button, VAT inside its step', async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.goto('/dashboard/close');
    const steps = page.locator('[data-testid="close-steps"] > li');
    await expect(steps).toHaveCount(7);
    await expect(page.getByTestId('close-steps')).toBeVisible();
    const list = await page.getByTestId('close-steps').boundingBox();
    expect(list!.y + list!.height).toBeLessThanOrEqual(900);
    expect(await filledInView(page)).toBe(1);
    const done = await steps.evaluateAll((els) => els.filter((e) => e.getAttribute('data-state') === 'done').length);
    if (done > 0) {
      await expect(page.locator('[data-testid="close-steps"] > li:visible')).toHaveCount(7 - done);
      await page.getByTestId('close-finished').click();
      await expect(page.locator('[data-testid="close-steps"] > li:visible')).toHaveCount(7);
    }
    const vat = page.getByTestId('vat-at-risk-card');
    await expect(vat).toBeHidden();
    await page.getByTestId('close-link-vat').click();
    await expect(vat).toBeVisible();
    expect(param(page, 'open')).toBe('vat');
    expect(await filledInView(page), 'the VAT button never competes').toBe(1);
    expect(await seriousAxe(page)).toEqual([]);
    await page.goBack();
    await expect(vat).toBeHidden();
    // Where the VAT task points, and the old address: both land on the open step, and Back leaves the page.
    for (const link of ['/dashboard/close?open=vat', '/dashboard/close#vat-at-risk']) {
      await page.goto('/dashboard/exports');
      await page.goto(link);
      await expect(vat).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/\/dashboard\/exports/);
    }
    expect(errors).toEqual([]);
  });

  test('one duplicate invoice among the requests: no sum with it says "before VAT", every line says its own basis', async ({ page }) => {
    const sql = e2eSql();
    const [d] = await sql<{ id: string; type: string; supplier: string }[]>`
      select d.id, d.type, c.supplier_id as supplier from recovery_claims c join discrepancies d on d.id = c.discrepancy_id
        join restaurants r on r.id = c.restaurant_id
      where r.name = ${DEMO_RESTAURANT_NAME} and c.status = 'claimed' and d.type = 'PRICE_HIGHER'
        and (select count(*) from recovery_claims o where o.supplier_id = c.supplier_id and o.status = 'claimed') > 1
      order by c.amount_agorot desc, c.id limit 1`;
    const mixed = 'לפי בסיס המע״מ של כל בקשה';
    const send = page.locator('[data-stage="send"]');
    const big = page.getByTestId('recovery-outstanding-basis');
    const closeStep = page.getByTestId('close-figure-claims');
    try {
      expect(d, 'a request to turn into a duplicate').toBeTruthy();
      await page.goto('/dashboard/recovery');
      await expect(send).toContainText('לפני מע״מ');
      await expect(big).toHaveText('לפני מע״מ');
      await sql`update discrepancies set type = 'DUPLICATE_INVOICE' where id = ${d!.id}`;

      await page.goto(`/dashboard/recovery?open=${d!.supplier}`);
      await expect(send).toContainText(mixed);
      await expect(send).not.toContainText('לפני מע״מ');
      await expect(big).toHaveText(mixed);
      await expect(page.locator('[data-stage="wait"]')).toContainText('לפני מע״מ');
      await expect(page.getByTestId('supplier-row').filter({ hasText: mixed })).toHaveCount(1);
      const lines = page.getByTestId('claim-row');
      await expect(lines.filter({ hasText: 'כולל מע״מ' })).toHaveCount(1);
      await expect(lines.filter({ hasText: 'לפני מע״מ' })).toHaveCount((await lines.count()) - 1);
      await page.goto('/dashboard/close');
      await expect(closeStep).toContainText(mixed);
    } finally {
      if (d) await sql`update discrepancies set type = ${d.type} where id = ${d.id}`;
      await sql.end();
    }
    await page.goto('/dashboard/close');
    await expect(closeStep).toContainText('לפני מע״מ');
  });

  test('export: the lines by status are the file, the range is day first, one button, the first rows are its own', async ({ page }) => {
    const errors = collectPageErrors(page);
    const period = { from: '2026-12-01', to: '2026-12-31' };
    await page.goto(`/dashboard/exports?from=${period.from}&to=${period.to}`);
    await expect(page.getByTestId('export-range')).toContainText('01.12.2026–31.12.2026');
    const [summary, csv] = await Promise.all([
      api<{ invoiceCount: number; totalInclVat: string }>(page, 'exports.summary', period),
      api<{ content: string }>(page, 'exports.invoicesCsv', period),
    ]);
    const box = page.getByTestId('export-summary');
    await expect(box.locator('[data-status]').first()).toBeVisible();
    const lines = await box.locator('[data-status] dd').allInnerTexts();
    expect(lines.map(agorotIn).reduce((a, b) => a + b, 0)).toBe(Math.round(Number(summary.totalInclVat) * 100));
    // The amount under review is inside those invoices: it is never one more line of them.
    await expect(box.getByText('סכום בבירור מול הספק')).toBeVisible();
    const counts = await box.locator('[data-status] dt').allInnerTexts();
    expect(counts.map((c) => Number(/\d+/.exec(c)![0])).reduce((a, b) => a + b, 0)).toBe(summary.invoiceCount);

    const numbers = csv.content.split('\n').slice(1, 6).map((l) => l.split(',')[0]);
    expect((await page.getByTestId('export-row').locator('td:first-child').allInnerTexts()).map((s) => s.trim())).toEqual(numbers);

    await page.locator('input[name="export-type"][value="uniform1000"]').check();
    expect(param(page, 'type')).toBe('uniform1000');
    const button = page.getByRole('button', { name: 'הורידו קובץ' });
    await expect(button).toHaveCount(1);
    await expect(button).toBeInViewport();
    expect(await filledInView(page)).toBe(1);
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    expect(download.suggestedFilename()).toBe(`restomatch-1000-${period.from}-to-${period.to}.txt`);
    expect(await seriousAxe(page)).toEqual([]);

    await page.locator('#export-to').fill('2026-11-01');
    await expect(page.getByRole('alert').filter({ hasText: 'מאוחר' })).toBeVisible();
    await expect(button).toBeDisabled();
    expect(errors).toEqual([]);
  });
});

test.describe('phone 390×844', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('no sideways scroll; the letter opens over the page and Back closes it', async ({ page }) => {
    for (const path of ['/dashboard/recovery', '/dashboard/recovery?tab=history', '/dashboard/leaks/claims', '/dashboard/close?open=vat', '/dashboard/exports']) {
      await page.goto(path);
      await expect(page.locator('h1').first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), path).toBe(true);
    }
    await page.goto('/dashboard/close?open=vat');
    await expect(page.getByTestId('vat-at-risk-card')).toBeInViewport();
    await page.goto('/dashboard/recovery');
    await page.getByTestId('send-letters').click();
    await expect(page.getByTestId('supplier-letter')).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    await page.goBack();
    await expect(page.getByTestId('supplier-letter')).toHaveCount(0);
  });
});

test.describe('roles', () => {
  test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });

  for (const [who, sees] of [
    ['bookkeeper', { recovery: true, close: true, exports: true }],
    ['manager', { recovery: true, close: true, exports: false }],
    ['receiver', { recovery: false, close: false, exports: false }],
    ['chef', { recovery: false, close: false, exports: false }],
  ] as const) {
    test(`${who}: sees exactly the screens the role always saw`, async ({ page }) => {
      await loginViaMagicLink(page, `${who}@kfar-hazeitim.test`, '/dashboard');
      for (const [screen, ok] of Object.entries(sees)) {
        const res = await page.goto(`/dashboard/${screen}`);
        if (ok) expect(res?.status(), screen).toBe(200);
        else expect([403, 404], screen).toContain(res?.status());
      }
    });
  }
});
