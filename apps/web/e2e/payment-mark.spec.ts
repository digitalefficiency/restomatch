import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

/**
 * Marking invoices as paid, on the seeded demo: from the pay run, from the invoice's own screen, and the
 * owner's first-day batch. Every test takes its marking back, and the undo restores the invoice exactly,
 * so the specs after it read the same demo.
 */

type Role = 'owner' | 'manager' | 'bookkeeper' | 'chef' | 'receiver';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1440, height: 900 } };
const PATH = '/dashboard/approvals/pay-run';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
const states = new Map<Role, StorageState>();

async function stateFor(browser: Browser, baseURL: string, role: Role): Promise<StorageState> {
  if (!states.has(role)) {
    const ctx = await browser.newContext({ baseURL });
    await ctx.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: baseURL }]);
    const page = await ctx.newPage();
    await page.goto('/login');
    await page.locator('form:has(#password) [name=email]').fill(`${role}@kfar-hazeitim.test`);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form:has(#password) button[type=submit]').click();
    await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
    states.set(role, await ctx.storageState());
    await ctx.close();
  }
  return states.get(role)!;
}

async function open(browser: Browser, baseURL: string, role: Role, locale: 'he' | 'en', device: typeof PHONE | typeof DESK, path = PATH) {
  const ctx = await browser.newContext({ ...device, baseURL, storageState: await stateFor(browser, baseURL, role) });
  await ctx.addCookies([
    { name: 'rm_locale', value: locale, url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
  ]);
  const page = await ctx.newPage();
  const res = await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  return { page, status: res?.status() ?? 0 };
}

async function axeSerious(page: Page): Promise<string[]> {
  // The menu's counts fade in when they arrive: judge the colours once every fade has ended.
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((x) => x.effect?.getComputedTiming().endTime !== Infinity).map((x) => x.finished)));
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      { exclude: [['nextjs-portal'], ['#main-content [role=status]']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } },
    );
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

test.describe.configure({ mode: 'serial' });

const payable = (page: Page) => page.locator('[data-testid="payrun-payable-table"] tbody [data-testid="payrun-invoice"]');
const numbers = (page: Page) => payable(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-invoice')).sort());
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test('pay run: two invoices are marked with a date, a method and a reference, and "בטלו" brings them back', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'bookkeeper', 'he', DESK);
  const before = await numbers(page);
  expect(before.length).toBeGreaterThan(2);
  const boxes = page.locator('[data-testid="payrun-payable-table"] [data-testid="payrun-select"]:enabled');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.getByRole('button', { name: 'סמנו כשולמו…' }).click();
  const dialog = page.getByTestId('payrun-mark-dialog');
  await expect(dialog.getByRole('heading')).toContainText('סימון 2 חשבוניות כשולמו');
  await dialog.getByLabel('אסמכתא (לא חובה)').fill('E2E-77');
  const ack = dialog.getByTestId('mark-paid-ack');
  const confirm = dialog.getByRole('button', { name: 'סמנו כשולמו' });
  await expect(confirm).not.toHaveAttribute('aria-busy', 'true');
  if (await ack.count()) await ack.check();
  expect(await axeSerious(page)).toEqual([]);
  // Recording a payment is never the filled button.
  expect(await dialog.locator('.bg-primary, .bg-primary-bold').count()).toBe(0);
  await confirm.click();
  await expect(payable(page)).toHaveCount(before.length - 2);
  await page.getByRole('button', { name: 'בטלו', exact: true }).click();
  await expect(payable(page)).toHaveCount(before.length);
  expect(await numbers(page)).toEqual(before);
  await page.context().close();
});

test('one invoice: marked on its own screen, reads when it was paid, and the undo asks for a reason', async ({ browser, baseURL }) => {
  const run = await open(browser, baseURL!, 'manager', 'he', DESK);
  const id = (await numbers(run.page))[0]!;
  await run.page.context().close();
  const { page } = await open(browser, baseURL!, 'manager', 'he', PHONE, `/dashboard/invoices/${id}`);
  await page.getByTestId('invoice-mark').click();
  const dialog = page.getByTestId('payrun-mark-dialog');
  await dialog.getByLabel('אסמכתא (לא חובה)').fill('E2E-78');
  const confirm = dialog.getByRole('button', { name: 'סמנו כשולמה' });
  await expect(confirm).not.toHaveAttribute('aria-busy', 'true');
  const ack = dialog.getByTestId('mark-paid-ack');
  if (await ack.count()) await ack.check();
  await confirm.click();
  const paid = page.getByTestId('invoice-paid');
  await expect(paid).toHaveText(/שולמה ב.*\d{2}\.\d{2}\.\d{4}.*העברה בנקאית.*אסמכתא.*E2E-78/);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.getByTestId('invoice-unmark').click();
  const undo = page.getByTestId('payrun-undo-dialog');
  await expect(undo.getByRole('button', { name: 'בטלו את הסימון' })).toBeDisabled();
  await undo.getByLabel('סיבה (חובה)').fill('נבחרה חשבונית לא נכונה');
  await undo.getByRole('button', { name: 'בטלו את הסימון' }).click();
  await expect(page.getByTestId('invoice-mark')).toBeVisible();
  await expect(paid).toHaveCount(0);
  await page.context().close();
});

test('the first day: the owner marks the old invoices together and one undo brings all of them back', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'owner', 'he', DESK);
  const before = await numbers(page);
  await page.goto(`${PATH}/past`);
  const until = await page.getByTestId('past-until').getAttribute('max');
  await page.getByTestId('past-until').fill(until!);
  await expect(page.getByTestId('past-supplier').first()).toBeVisible();
  expect(await axeSerious(page)).toEqual([]);
  // One supplier stays out.
  await page.getByTestId('past-supplier').first().getByRole('checkbox').first().uncheck();
  await page.getByTestId('past-confirm').click();
  await page.waitForURL(/pay-run$/);
  await expect.poll(async () => (await numbers(page)).length).toBeLessThan(before.length);
  expect((await numbers(page)).length).toBeGreaterThan(0);
  await page.getByTestId('payrun-past-undo').click();
  const undo = page.getByTestId('payrun-undo-dialog');
  await undo.getByLabel('סיבה (חובה)').fill('בדיקה');
  await undo.getByRole('button', { name: 'בטלו את הסימון' }).click();
  await expect(payable(page)).toHaveCount(before.length);
  expect(await numbers(page)).toEqual(before);
  await page.context().close();
});

for (const role of ['manager', 'bookkeeper', 'receiver', 'chef'] as const) {
  test(`${role}: the first-day page is not open, and the pay run does not offer it`, async ({ browser, baseURL }) => {
    const { page, status } = await open(browser, baseURL!, role, 'he', DESK, `${PATH}/past`);
    expect([403, 404]).toContain(status);
    await expect(page.getByTestId('past-invoices')).toHaveCount(0);
    await page.goto(PATH);
    await expect(page.getByTestId('payrun-past')).toHaveCount(0);
    await page.context().close();
  });
}
