import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { e2eSql } from './helpers';

/**
 * AU-19 · from the payments screen to the bank, on the seeded demo: a supplier's bank details, the stop
 * after a change, the transfer list, the bank file and marking it as paid. Every number is made up, and
 * everything it writes is taken back at the end. AU19_SHOTS=<folder> also saves the pictures.
 */
type Role = 'owner' | 'manager' | 'bookkeeper' | 'chef' | 'receiver';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1440, height: 900 } };
const PAY_RUN = '/dashboard/approvals/pay-run';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const SHOTS = process.env.AU19_SHOTS;
const FIRST = '246813579';
const SECOND = '975318642';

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
async function open(browser: Browser, baseURL: string, role: Role, device: typeof PHONE | typeof DESK, path: string, locale: 'he' | 'en' = 'he') {
  const ctx = await browser.newContext({ ...device, baseURL, acceptDownloads: true, storageState: await stateFor(browser, baseURL, role) });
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
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((x) => x.effect?.getComputedTiming().endTime !== Infinity).map((x) => x.finished)));
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } };
    const res = await w.axe.run({ exclude: [['nextjs-portal'], ['#main-content [role=status]']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return res.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
/** Everything the page holds: what is shown, the document and the fields. */
const held = (page: Page) => page.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input')].map((i) => i.value).join('|'));
async function shot(page: Page, name: string, at?: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  if (at) await page.locator(at).first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await page.addStyleTag({ content: 'nextjs-portal, [data-testid="worker-status-banner"] { display: none !important; }' });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

test.describe.configure({ mode: 'serial' });

interface Demo {
  restaurantId: string;
  settings: unknown;
  /** Two suppliers, each with an invoice that can be paid. */
  one: { supplierId: string; invoiceId: string; number: string };
  two: { supplierId: string; invoiceId: string; number: string };
}
let demo: Demo;
const bankTab = (id = demo.one.supplierId) => `/dashboard/suppliers/${id}?tab=details`;
const listOf = (...ids: string[]) => `${PAY_RUN}/transfers?i=${ids.map((i) => i.replaceAll('-', '')).join('')}`;

test.beforeAll(async ({ browser, baseURL }) => {
  const sql = e2eSql();
  try {
    const [r] = await sql`select r.id, r.settings from restaurants r join memberships m on m.restaurant_id = r.id join users u on u.id = m.user_id where u.email = 'owner@kfar-hazeitim.test' limit 1`;
    // The bank file is off by default; this restaurant has it for the length of this file.
    await sql`update restaurants set settings = settings || ${sql.json({ automations: { ...((r!.settings as { automations?: object }).automations ?? {}), masavFile: true } })} where id = ${r!.id}`;
    const { page } = await open(browser, baseURL!, 'bookkeeper', DESK, PAY_RUN);
    // Rows that bookkeeping marks itself, of two suppliers.
    const ids = await page
      .locator('[data-testid="payrun-payable-table"] tbody [data-testid="payrun-invoice"]')
      .filter({ hasNotText: /רק הבעלים מסמנים כשולמה|אין סכום לסמן/ })
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-invoice')!));
    await page.context().close();
    const rows = await sql`select id, supplier_id, invoice_number from invoices where id in ${sql(ids)}`;
    const one = rows[0]!;
    const two = rows.find((x) => x.supplier_id !== one.supplier_id)!;
    const pick = (x: typeof one) => ({ supplierId: String(x.supplier_id), invoiceId: String(x.id), number: String(x.invoice_number) });
    demo = { restaurantId: String(r!.id), settings: r!.settings, one: pick(one), two: pick(two) };
  } finally {
    await sql.end();
  }
});
test.afterAll(async () => {
  if (!demo) return;
  const sql = e2eSql();
  try {
    await sql.begin(async (tx) => {
      // The change log is append-only for the site; this is the throwaway browser database.
      await tx`set local session_replication_role = replica`;
      await tx`delete from supplier_bank_account_changes where restaurant_id = ${demo.restaurantId}`;
      await tx`delete from supplier_bank_accounts where restaurant_id = ${demo.restaurantId}`;
      await tx`update restaurants set settings = ${tx.json(demo.settings as never)} where id = ${demo.restaurantId}`;
    });
  } finally {
    await sql.end();
  }
});

async function typeBank(page: Page, account: string, save = true) {
  await page.getByTestId('bank-edit').click();
  await page.getByTestId('bank-code').fill('12');
  await page.getByTestId('bank-branch').fill('601');
  await page.getByTestId('bank-account').fill(account);
  if (save) {
    await page.getByTestId('bank-save').click();
    await expect(page.getByTestId('bank-form')).toHaveCount(0);
  }
}

test('bank details: the owner types them, an odd number is a warning, and the page keeps only the last digits', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'owner', DESK, bankTab());
  const sent: string[] = [];
  page.on('request', (r) => r.url().includes(FIRST) && sent.push(r.url()));
  const bank = page.getByTestId('supplier-bank');
  await expect(bank).toContainText('עוד אין פרטי בנק לספק הזה.');
  await typeBank(page, '777777', false);
  await expect(page.getByTestId('bank-warnings')).toHaveText('כל ספרות החשבון זהות, בדקו אותו.');
  await expect(bank).toContainText('הפועלים');
  await page.getByTestId('bank-account').fill('12x');
  await page.getByTestId('bank-save').click();
  await expect(bank.getByRole('alert')).toHaveText('בדקו את הבנק, הסניף והחשבון, ספרות בלבד.');
  await page.getByTestId('bank-account').fill('246-813-579');
  await expect(page.getByTestId('bank-warnings')).toHaveCount(0);
  expect(await axeSerious(page)).toEqual([]);
  await page.getByTestId('bank-save').click();
  await expect(bank).toContainText('מסתיים ב־3579');
  await expect(page.getByTestId('bank-change-waits')).toHaveCount(0);
  const all = await held(page);
  for (const n of [FIRST, '246-813-579']) expect(all).not.toContain(n);
  expect(sent).toEqual([]);
  await shot(page, 'bank-details-owner-1440', '[data-testid=supplier-bank]');
  await page.context().close();
  const phone = await open(browser, baseURL!, 'owner', PHONE, bankTab());
  await phone.page.getByTestId('bank-edit').click();
  expect(await overflow(phone.page)).toBeLessThanOrEqual(0);
  expect(await axeSerious(phone.page)).toEqual([]);
  await shot(phone.page, 'bank-details-owner-390', '[data-testid=bank-form]');
  await phone.page.context().close();
});

test('bookkeeping and management read them and cannot change them; the receiver and the kitchen see nothing', async ({ browser, baseURL }) => {
  for (const [role, device] of [['bookkeeper', DESK], ['manager', DESK], ['bookkeeper', PHONE]] as const) {
    const { page } = await open(browser, baseURL!, role, device, bankTab());
    const bank = page.getByTestId('supplier-bank');
    await expect(bank).toContainText('מסתיים ב־3579');
    await expect(bank).toContainText('רק הבעלים מוסיפים או משנים אותם.');
    await expect(bank.getByRole('button')).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    if (role === 'bookkeeper') await shot(page, `bank-details-bookkeeper-${device === DESK ? 1440 : 390}`, '[data-testid=supplier-bank]');
    await page.context().close();
  }
  for (const role of ['receiver', 'chef'] as const) {
    const tab = await open(browser, baseURL!, role, PHONE, bankTab());
    await expect(tab.page.getByTestId('supplier-bank')).toHaveCount(0);
    expect(await tab.page.locator('body').innerText()).not.toContain('3579');
    await tab.page.goto(listOf(demo.one.invoiceId));
    await expect(tab.page.getByTestId('transfers')).toHaveCount(0);
    await tab.page.context().close();
  }
});

test('a change stops the payments until the owner says it was checked by phone', async ({ browser, baseURL }) => {
  const owner = await open(browser, baseURL!, 'owner', DESK, bankTab());
  await typeBank(owner.page, SECOND);
  const waits = owner.page.getByTestId('bank-change-waits');
  await expect(waits).toContainText('חשבון הבנק הוחלף, התשלומים לספק עצורים');
  await expect(waits).toContainText('מסתיים ב־3579');
  // Said first: above the details form.
  expect(await owner.page.evaluate(() => document.querySelector('[data-testid=bank-change-waits]')!.getBoundingClientRect().top < document.querySelector('#days-and-times')!.getBoundingClientRect().top)).toBe(true);
  await expect(owner.page.getByTestId('bank-confirm')).toBeDisabled();
  expect(await axeSerious(owner.page)).toEqual([]);
  await shot(owner.page, 'bank-change-waits-1440', '[data-testid=supplier-bank]');
  const phone = await open(browser, baseURL!, 'owner', PHONE, bankTab());
  expect(await overflow(phone.page)).toBeLessThanOrEqual(0);
  await shot(phone.page, 'bank-change-waits-390', '[data-testid=supplier-bank]');
  await phone.page.context().close();

  // Bookkeeping: it is off the list with its reason, and the pay run does not mark it.
  const books = await open(browser, baseURL!, 'bookkeeper', DESK, listOf(demo.one.invoiceId, demo.two.invoiceId));
  await expect(books.page.getByTestId('transfer-row')).toHaveCount(1);
  await expect(books.page.getByTestId('transfers-left')).toContainText('החשבון הוחלף, מחכה לאישור הבעלים');
  await books.page.goto(PAY_RUN);
  await books.page.locator(`[data-testid="payrun-payable-table"] [data-invoice="${demo.one.invoiceId}"] [data-testid="payrun-select"]`).check();
  await books.page.getByRole('button', { name: 'סמנו כשולמו…' }).click();
  const dialog = books.page.getByTestId('payrun-mark-dialog');
  await expect(dialog.getByTestId('mark-paid-check')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'סמנו כשולמה' })).toBeDisabled();
  await books.page.context().close();

  await owner.page.getByTestId('bank-checked').check();
  await owner.page.getByTestId('bank-confirm').click();
  await expect(waits).toHaveCount(0);
  await expect(owner.page.getByTestId('supplier-bank')).toContainText('השינוי אושר ב־');
  await owner.page.context().close();
});

test('the list: chosen in the pay run, one row per supplier, printable and a CSV with no full number', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'bookkeeper', DESK, PAY_RUN);
  for (const d of [demo.one, demo.two]) await page.locator(`[data-testid="payrun-payable-table"] [data-invoice="${d.invoiceId}"] [data-testid="payrun-select"]`).check();
  await page.getByRole('button', { name: 'רשימה להעברה' }).click();
  await page.waitForURL(/transfers\?i=/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('רשימה להעברה');
  const rows = page.getByTestId('transfer-row');
  await expect(rows).toHaveCount(2);
  const mine = rows.filter({ hasText: demo.one.number });
  await expect(mine).toContainText('הפועלים (12)');
  await expect(mine).toContainText('מסתיים ב־8642');
  await expect(rows.filter({ hasText: demo.two.number })).toContainText('אין פרטי בנק');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('transfers-csv').click()]);
  const csv = readFileSync(await file.path(), 'utf8');
  expect(csv.trim().split('\n')).toHaveLength(3);
  expect(csv).toContain(demo.one.number);
  for (const text of [csv, await held(page)]) for (const n of [FIRST, SECOND]) expect(text).not.toContain(n);
  expect(await axeSerious(page)).toEqual([]);
  // On paper: the list alone.
  await page.evaluate(() => {
    window.print = () => {};
  });
  await page.getByRole('button', { name: 'הדפיסו' }).click();
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('transfers-table')).toBeVisible();
  await expect(page.getByTestId('bank-file')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await shot(page, 'transfer-list-1440');
  await page.context().close();
  const phone = await open(browser, baseURL!, 'bookkeeper', PHONE, listOf(demo.one.invoiceId, demo.two.invoiceId));
  await expect(phone.page.getByTestId('transfer-card')).toHaveCount(2);
  expect(await overflow(phone.page)).toBeLessThanOrEqual(0);
  expect(await axeSerious(phone.page)).toEqual([]);
  await shot(phone.page, 'transfer-list-390');
  await phone.page.context().close();
  const en = await open(browser, baseURL!, 'owner', DESK, listOf(demo.one.invoiceId), 'en');
  await expect(en.page.getByTestId('transfer-row')).toContainText('Hapoalim (12)');
  expect(await en.page.getByTestId('transfers').innerText()).not.toMatch(/כולל|ספק/);
  await en.page.context().close();
});

test('the list: a credit comes off, and a press takes it out of this payment', async ({ browser, baseURL }) => {
  const sql = e2eSql();
  const [note] = await sql`insert into credit_notes (restaurant_id, supplier_id, number, amount_agorot, issued_on, source) values (${demo.restaurantId}, ${demo.two.supplierId}, 'CN-AU19', 1000, now() - interval '9 days', 'manual') returning id`;
  try {
    for (const device of [DESK, PHONE]) {
      const { page } = await open(browser, baseURL!, 'bookkeeper', device, listOf(demo.two.invoiceId));
      const list = page.locator('[data-testid="transfer-row"]:visible, [data-testid="transfer-card"]:visible');
      await expect(list).toContainText('אחרי קיזוז');
      const row = page.getByTestId('comes-off-row').filter({ hasText: 'CN-AU19' });
      await row.getByRole('checkbox').click();
      await page.waitForURL(/[&]o=c/);
      await expect(row.getByRole('checkbox')).not.toBeChecked();
      await expect(list).not.toContainText('אחרי קיזוז');
      // The address keeps it.
      await page.reload();
      await expect(row.getByRole('checkbox')).not.toBeChecked();
      // After a transfer by hand: the pay run's dialog, with the sum of the list and the same row out.
      const pay = await page.locator('[data-testid="transfers-off"] [data-testid="comes-off-pay"]').innerText();
      const press = page.getByTestId('transfers-mark');
      expect(await press.evaluate((e) => e.matches('.bg-primary, .bg-primary-bold'))).toBe(false);
      await press.click();
      const dialog = page.getByTestId('payrun-mark-dialog');
      await expect(dialog.getByTestId('comes-off-pay')).toHaveText(pay);
      await expect(dialog.getByTestId('comes-off-row').filter({ hasText: 'CN-AU19' }).getByRole('checkbox')).not.toBeChecked();
      expect(await axeSerious(page)).toEqual([]);
      await shot(page, `transfer-list-mark-${device === DESK ? 1440 : 390}`);
      if (device === DESK) {
        const ack = dialog.getByTestId('mark-paid-ack');
        await expect(dialog.getByRole('button', { name: 'סמנו כשולמה' })).not.toHaveAttribute('aria-busy', 'true');
        if (await ack.count()) await ack.check();
        await dialog.getByRole('button', { name: 'סמנו כשולמה' }).click();
        await expect(page.getByTestId('transfers-left')).toContainText('כבר סומנה כשולמה');
        await page.getByRole('button', { name: 'בטלו', exact: true }).click();
        await expect(list).toHaveCount(1);
      } else await dialog.getByRole('button', { name: 'ביטול' }).click();
      await row.getByRole('checkbox').click();
      await expect(list).toContainText('אחרי קיזוז');
      expect(await axeSerious(page)).toEqual([]);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `transfer-list-credit-${device === DESK ? 1440 : 390}`);
      await page.context().close();
    }
  } finally {
    await sql`delete from credit_notes where id = ${note!.id}`;
    await sql.end();
  }
});

test('the file: the owner sets the codes, a person downloads it, and after the bank marks exactly its invoices', async ({ browser, baseURL }) => {
  const path = listOf(demo.one.invoiceId, demo.two.invoiceId);
  const books = await open(browser, baseURL!, 'bookkeeper', DESK, path);
  await expect(books.page.getByTestId('bank-file-no-code')).toHaveText('חסר קוד מוסד במס״ב, הבעלים מגדירים אותו.');
  const owner = await open(browser, baseURL!, 'owner', DESK, '/dashboard/settings/automations');
  const codes = owner.page.getByTestId('masav-codes');
  await codes.getByLabel('קוד מוסד, 8 ספרות').fill('12345678');
  await codes.getByLabel('קוד מוסד שולח, 5 ספרות').fill('54321');
  expect(await axeSerious(owner.page)).toEqual([]);
  await codes.getByRole('button', { name: 'שמרו קודים' }).click();
  await expect(owner.page.getByText('הקודים נשמרו').first()).toBeVisible();
  await owner.page.context().close();

  const { page } = books;
  await page.reload();
  await expect(page.getByTestId('bank-file-sum')).toContainText('ספק אחד בקובץ');
  await expect(page.getByTestId('bank-file-out')).toContainText('אין פרטי בנק');
  // A file for the bank is never the filled button.
  expect(await page.getByTestId('bank-file').locator('.bg-primary, .bg-primary-bold').count()).toBe(0);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('bank-file-build').click()]);
  expect(file.suggestedFilename()).toMatch(/^masav-\d{8}-\d{3}\.txt$/);
  const content = readFileSync(await file.path(), 'latin1');
  expect(content.split('\r\n').filter((l) => l[0] === '1')).toHaveLength(1);
  expect(content).toContain(SECOND);
  expect(await held(page)).not.toContain(SECOND);
  const made = page.getByTestId('bank-file-row');
  await expect(made).toHaveCount(1);
  await expect(page.getByTestId('bank-file-again')).toContainText(demo.one.number);
  await expect(page.getByTestId('bank-file-build')).toBeDisabled();
  const day = page.getByTestId('bank-file-day');
  expect((Date.parse((await day.getAttribute('max'))!) - Date.parse((await day.getAttribute('min'))!)) / 86_400_000).toBe(150);
  expect(await axeSerious(page)).toEqual([]);
  await shot(page, 'bank-file-1440', '[data-testid=bank-files]');
  const phone = await open(browser, baseURL!, 'bookkeeper', PHONE, path);
  expect(await overflow(phone.page)).toBeLessThanOrEqual(0);
  await shot(phone.page, 'bank-file-390', '[data-testid=bank-file]');
  await phone.page.context().close();

  // The next day: from the pay run's own line to the file, and marked.
  await page.goto(PAY_RUN);
  const inRow = page.locator(`[data-testid="payrun-payable-table"] [data-invoice="${demo.one.invoiceId}"]`);
  await expect(inRow.getByTestId('payrun-in-file')).toHaveText('בקובץ לבנק, מחכה לסימון');
  await shot(page, 'pay-run-in-file-1440', '[data-testid=payrun-in-file]');
  await page.getByTestId('payrun-files').getByRole('link').click();
  // Never uploaded: one press, with its undo.
  await made.getByRole('button', { name: 'לא הועלה לבנק' }).click();
  await expect(made.getByRole('button')).toHaveCount(0);
  await expect(made).toContainText('לא הועלה לבנק');
  await shot(page, 'bank-file-not-uploaded-1440', '[data-testid=bank-files]');
  await page.getByRole('button', { name: 'בטלו', exact: true }).click();
  await made.getByRole('button', { name: 'סמנו כשולם…' }).click();
  const dialog = page.getByTestId('mark-file-dialog');
  await expect(dialog.getByRole('button', { name: 'סמנו כשולם' })).not.toHaveAttribute('aria-busy', 'true');
  const ack = dialog.getByTestId('mark-file-check').getByRole('checkbox');
  if (await ack.count()) await ack.check();
  expect(await axeSerious(page)).toEqual([]);
  await dialog.getByRole('button', { name: 'סמנו כשולם' }).click();
  await expect(made).toContainText('סומן כשולם');
  // The message to the supplier, to read and copy: the pay run's own component.
  await expect(page.getByTestId('paid-notes')).toBeVisible();
  await page.getByRole('button', { name: 'בטלו', exact: true }).click();
  await expect(made.getByRole('button', { name: 'סמנו כשולם…' })).toBeVisible();
  await expect(page.getByTestId('paid-notes')).toHaveCount(0);
  await page.context().close();
});

test('the pay run does not offer a credit that a waiting file took', async ({ browser, baseURL }) => {
  const sql = e2eSql();
  // As if a file of another invoice of the same supplier took it.
  const [note] = await sql`insert into credit_notes (restaurant_id, supplier_id, number, amount_agorot, issued_on, source) values (${demo.restaurantId}, ${demo.two.supplierId}, 'CN-FILE', 1000, now() - interval '9 days', 'manual') returning id`;
  const file = { reference: '20270101-900', payOn: '2027-01-01', fingerprint: '-', count: 1, totalAgorot: 1, role: 'owner', invoices: [{ id: demo.one.invoiceId, number: demo.one.number, totalAgorot: 1, payAgorot: 1 }], cameOff: [{ key: `credit:${note!.id}`, invoiceId: demo.one.invoiceId, amountAgorot: 1000 }] };
  const [row] = await sql`insert into audit_log (restaurant_id, action, entity_type, entity_id, after) values (${demo.restaurantId}, 'payrun.bank_file_built', 'bank_file', gen_random_uuid(), ${sql.json(file)}) returning id`;
  try {
    const { page } = await open(browser, baseURL!, 'bookkeeper', PHONE, PAY_RUN);
    await page.locator(`[data-testid="payrun-invoice"][data-invoice="${demo.two.invoiceId}"]:visible`).getByTestId('payrun-select').check();
    await page.getByRole('button', { name: 'סמנו כשולמו…' }).click();
    const off = page.getByTestId('payrun-mark-dialog').getByTestId('comes-off-row').filter({ hasText: 'CN-FILE' });
    await expect(off).toContainText('זיכוי כבר ירד בקובץ קודם');
    await expect(off.getByRole('checkbox')).toBeDisabled();
    await expect(off.getByRole('checkbox')).not.toBeChecked();
    expect(await axeSerious(page)).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, 'pay-run-credit-in-file-390');
    await page.context().close();
  } finally {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`delete from audit_log where id = ${row!.id}`;
    });
    await sql`delete from credit_notes where id = ${note!.id}`;
    await sql.end();
  }
});
