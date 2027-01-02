import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { collectPageErrors, e2eSql, expectShekelLeftOfDigits } from './helpers';

/**
 * UI-14 · messages, and who completes what, on the seeded demo:
 *  - an unread invoice: bookkeeping reads that it was not read, who completes it, and that it already waits there
 *    (only while it does), over plain rows and never over fields that cannot be used;
 *  - the list of transfers: beside missing bank details, who adds them; on paper and in the file the words stay;
 *  - the message and the supplier's page say how each sum was reached, in the letter's own words;
 *  - a supplier's "מאשרים" is one row in the bell of whoever sees the credits, and leads to that supplier's answer.
 * Everything it writes is taken back at the end. With E2E_REPLY_PAGE=off it runs as the product is before the owner
 * sets a key: the message without a link, and no page for the supplier.
 */
type Role = 'owner' | 'manager' | 'bookkeeper' | 'chef' | 'receiver';
type Device = { viewport: { width: number; height: number }; isMobile?: boolean; hasTouch?: boolean };
const DESK: Device = { viewport: { width: 1440, height: 900 } };
const PHONE: Device = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const REPLY = process.env.E2E_REPLY_PAGE !== 'off';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PAY_RUN = '/dashboard/approvals/pay-run';

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
const states = new Map<Role, StorageState>();
async function stateFor(browser: Browser, baseURL: string, role: Role): Promise<StorageState> {
  if (!states.has(role)) {
    const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    const { csrfToken } = (await (await ctx.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
    await ctx.request.post('/api/auth/callback/credentials', {
      form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken, callbackUrl: '/dashboard' },
    });
    states.set(role, await ctx.storageState());
    await ctx.close();
  }
  return states.get(role)!;
}
async function open(browser: Browser, baseURL: string, role: Role | null, device: Device, path: string, locale: 'he' | 'en' = 'he') {
  const ctx = await browser.newContext({ ...device, baseURL, acceptDownloads: true, storageState: role ? await stateFor(browser, baseURL, role) : { cookies: [], origins: [] } });
  await ctx.addCookies([
    { name: 'rm_locale', value: locale, url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
  ]);
  // WhatsApp is not opened for real: its page is an empty one here.
  await ctx.route('https://wa.me/**', (r) => r.fulfill({ contentType: 'text/html', body: 'ok' }));
  const page = await ctx.newPage();
  const errors = collectPageErrors(page);
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  return { page, errors };
}
async function axeSerious(page: Page): Promise<string[]> {
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((x) => x.effect?.getComputedTiming().endTime !== Infinity).map((x) => x.finished)));
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } };
    const res = await w.axe.run({ exclude: [['nextjs-portal'], ['[data-worker-status]'], ['#main-content [role=status]']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return res.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
/** As it is read: without the direction marks, which are not seen. */
const plain = (s: string) => s.replace(/[\u2066-\u2069\u200e\u200f]/g, '').replace(/\u00a0/g, ' ').trim();

type Row = { id: string };
let claims: Row[] = [];
let letters: string[] = [];
let startedAt: Date;
let unread = '';

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    claims = (await sql`select to_jsonb(c) as row from recovery_claims c`).map((r) => r.row as Row);
    letters = (await sql`select id from claim_letters`).map((r) => r.id as string);
    startedAt = (await sql`select now() as now`)[0]!.now as Date;
    const [inv] = await sql`insert into invoices (restaurant_id, supplier_id, status, source, raw_image_url, ocr_confidence, ocr_payload)
      select r.id, s.id, 'parsed', 'photo', 'https://example.com/ui-14.jpg', 0, ${sql.json({ provider: 'reconciled', raw: { ocrFailed: true, reason: 'extraction_failed' } })}
      from restaurants r join suppliers s on s.restaurant_id = r.id join memberships m on m.restaurant_id = r.id join users u on u.id = m.user_id
      where u.email = 'owner@kfar-hazeitim.test' order by s.name limit 1 returning id`;
    unread = inv!.id as string;
  } finally {
    await sql.end();
  }
});
test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await sql.begin(async (tx) => {
      await tx`delete from activity_events where event_type = 'event' and metadata ->> 'kind' = 'claim.supplier_agreed' and created_at >= ${startedAt}`;
      await tx`delete from recovery_events where created_at >= ${startedAt}`;
      await tx`update recovery_claims c set status = o.status, letter_sent_at = o.letter_sent_at, acknowledged_at = o.acknowledged_at,
          credited_agorot = o.credited_agorot, credited_at = o.credited_at, recovered_at = o.recovered_at, closed_at = o.closed_at, letter_id = o.letter_id
        from jsonb_populate_recordset(null::recovery_claims, ${tx.json(claims as never)}) o where o.id = c.id`;
      await tx`delete from claim_letters where id <> all(${letters}::uuid[])`;
      if (unread) await tx`delete from invoices where id = ${unread}`;
    });
  } finally {
    await sql.end();
  }
});

/* ─────────────────────────────── improvement 5 ─────────────────────────────── */

const WHO = 'החשבונית לא נקראה. את הפרטים משלימים ניהול או בעלים';

for (const [where, device] of [['1440', DESK], ['390', PHONE]] as const) {
  test(`${where}: an unread invoice says who completes it, and that it already waits there`, async ({ browser, baseURL }) => {
    const { page, errors } = await open(browser, baseURL!, 'bookkeeper', device, `/dashboard/invoices/${unread}`);
    await expect(page.getByTestId('invoice-ocr-failed')).toHaveText(`${WHO}, והיא כבר מחכה אצלם.`);
    const main = page.locator('#main-content');
    const rows = page.getByTestId('invoice-details-read').locator('[data-detail]');
    await expect(rows).toHaveCount(5);
    for (const row of await rows.all()) await expect(row.locator('dd')).toHaveText('עוד לא הוקלד');
    // No field and no button that is there and cannot be used, and nobody is told to type.
    await expect(main.locator('input:disabled, select:disabled, textarea:disabled, button:disabled')).toHaveCount(0);
    expect(await main.innerText()).not.toMatch(/הזינו ידנית|צלמו שוב|ערכו נתוני סריקה|סיימו עריכה/);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axeSerious(page)).toEqual([]);
    expect(errors).toEqual([]);
    await page.context().close();
  });
}

test('"it already waits there" is the management\'s own list, and it is not said once it waits no more', async ({ browser, baseURL }) => {
  for (const role of ['manager', 'owner'] as const) {
    const { page } = await open(browser, baseURL!, role, DESK, '/dashboard/invoices?view=lines');
    await expect(page.locator(`#main-content a[href*="/dashboard/invoices/${unread}"]`).first()).toBeVisible();
    // Whoever completes it has the fields, as before.
    await page.goto(`/dashboard/invoices/${unread}`);
    await expect(page.getByTestId('invoice-details-read')).toHaveCount(0);
    await expect(page.getByTestId('invoice-ocr-failed')).toContainText('הזינו ידנית או צלמו שוב.');
    await page.context().close();
  }
  const sql = e2eSql();
  try {
    await sql`update invoices set status = 'paid' where id = ${unread}`;
    const { page } = await open(browser, baseURL!, 'bookkeeper', DESK, `/dashboard/invoices/${unread}`);
    await expect(page.getByTestId('invoice-ocr-failed')).toHaveText(`${WHO}.`);
    await page.context().close();
  } finally {
    await sql`update invoices set status = 'parsed' where id = ${unread}`;
    await sql.end();
  }
});

test('the list of transfers says who adds missing bank details; on paper and in the file the words stay', async ({ browser, baseURL }) => {
  const sql = e2eSql();
  const payable = await open(browser, baseURL!, 'bookkeeper', DESK, PAY_RUN);
  const ids = await payable.page.locator('[data-testid="payrun-payable-table"] tbody [data-testid="payrun-invoice"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-invoice')!));
  await payable.page.context().close();
  const [inv] = await sql`select i.id, i.supplier_id from invoices i where i.id in ${sql(ids)}
    and not exists (select 1 from supplier_bank_accounts b where b.supplier_id = i.supplier_id) order by i.id limit 1`;
  await sql.end();
  const path = `${PAY_RUN}/transfers?i=${String(inv!.id).replaceAll('-', '')}`;

  for (const [role, device] of [['bookkeeper', DESK], ['bookkeeper', PHONE], ['manager', DESK]] as const) {
    const { page, errors } = await open(browser, baseURL!, role, device, path);
    const missing = page.getByTestId('transfer-no-details').filter({ visible: true });
    await expect(missing).toHaveCount(1);
    await expect(missing).toHaveText('אין פרטי בנק · הבעלים מוסיפים אותם');
    await expect(missing.getByRole('link')).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
    if (device === DESK) {
      const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('transfers-csv').click()]);
      const csv = readFileSync((await file.path())!, 'utf8');
      expect(csv).toContain('אין פרטי בנק');
      expect(csv).not.toContain('הבעלים מוסיפים');
      await page.emulateMedia({ media: 'print' });
      expect((await page.getByTestId('transfer-no-details').filter({ visible: true }).innerText()).trim()).toBe('אין פרטי בנק');
    }
    await page.context().close();
  }
  // The owner has the door itself, as before.
  const owner = await open(browser, baseURL!, 'owner', DESK, path);
  const missing = owner.page.getByTestId('transfer-no-details').filter({ visible: true });
  await expect(missing.getByRole('link')).toHaveAttribute('href', `/dashboard/suppliers/${inv!.supplier_id}?tab=details#bank`);
  await expect(missing).not.toContainText('הבעלים');
  await owner.page.context().close();
});

/* ─────────────────────────────── improvement 9 ─────────────────────────────── */

/** The message as a chat lays it out: one block a row, each by its own first strong letter. Gives the sums whose ₪ is not on the left. */
async function shekelsOutOfPlace(page: Page, text: string): Promise<string[]> {
  await page.setContent('<!doctype html><body style="width:300px;font:16px sans-serif"></body>');
  return page.evaluate((message) => {
    const out: string[] = [];
    for (const row of message.split('\n')) {
      const block = document.createElement('div');
      block.dir = 'auto';
      block.textContent = row;
      document.body.append(block);
      const node = block.firstChild as Text | null;
      if (!node) continue;
      const at = (i: number) => {
        const r = document.createRange();
        r.setStart(node, i);
        r.setEnd(node, i + 1);
        return r.getBoundingClientRect();
      };
      for (const m of node.data.matchAll(/\d[\d,.]*[\s\u00a0\u200f]*₪/g)) {
        const shekel = at(m.index + m[0].length - 1);
        const first = at(m.index);
        if (shekel.right > first.left + 0.5) out.push(row);
      }
    }
    return out;
  }, text);
}

test('the message and the supplier\'s page say how each sum was reached; "מאשרים" is seen in the bell', async ({ browser, baseURL }) => {
  const sql = e2eSql();
  const [pick] = await sql`select c.supplier_id as id, s.name, count(*)::int as n from recovery_claims c join suppliers s on s.id = c.supplier_id
    where c.supplier_id is not null group by 1, 2 having bool_and(c.status = 'claimed') and bool_and(c.amount_agorot > c.credited_agorot) and count(*) > 1 order by count(*) desc, 1 limit 1`;
  const supplierId = pick!.id as string;
  const { page, errors } = await open(browser, baseURL!, 'manager', DESK, `/dashboard/recovery?doc=${supplierId}`);

  // The letter's own calculations, in the message that the links carry.
  const letter = page.getByTestId('supplier-letter');
  const math = (await letter.getByTestId('letter-math').allInnerTexts()).map(plain);
  const amounts = (await letter.getByTestId('letter-line-amount').allInnerTexts()).map(plain);
  expect(math.length).toBeGreaterThan(0);
  const button = page.getByTestId('letter-whatsapp');
  const href = (await button.getAttribute('href'))!;
  const text = new URL(href).searchParams.get('text')!;
  for (const m of math) expect(plain(text)).toContain(m);
  for (const a of amounts) expect(plain(text)).toContain(a);
  const mail = (await page.getByTestId('letter-mail').getAttribute('href'))!;
  for (const m of math) expect(plain(decodeURIComponent(mail))).toContain(m);
  // Neither link is longer than what opens today.
  expect(href.length).toBeLessThanOrEqual(8_190);
  expect(mail.length).toBeLessThanOrEqual(8_190);
  const link = /https?:\/\/\S+\/s\/c\/\S+/.exec(text)?.[0] ?? null;
  expect(link !== null).toBe(REPLY);
  const chat = await page.context().newPage();
  expect(await shekelsOutOfPlace(chat, text)).toEqual([]);
  await chat.close();

  const [popup] = await Promise.all([page.waitForEvent('popup'), button.click()]);
  await popup.close();
  await expect.poll(async () => (await sql`select count(*)::int as n from recovery_claims where supplier_id = ${supplierId} and status = 'letter_sent'`)[0]!.n).toBe(pick!.n);
  expect(errors).toEqual([]);
  if (!link) {
    await page.context().close();
    await sql.end();
    return;
  }

  // The supplier's page, on a phone: every line with the letter's own calculation.
  const supplier = await open(browser, baseURL!, null, PHONE, link);
  const form = supplier.page.getByTestId('claim-portal-form');
  await expect(form.locator('li')).toHaveCount(pick!.n as number);
  expect((await form.getByTestId('claim-line-math').allInnerTexts()).map(plain).sort()).toEqual([...math].sort());
  expect(await expectShekelLeftOfDigits(supplier.page)).toEqual([]);
  expect(await overflow(supplier.page)).toBeLessThanOrEqual(0);
  expect(await axeSerious(supplier.page)).toEqual([]);

  const sent = async () => (await sql`select count(*)::int as n from notifications_outbox`)[0]!.n as number;
  const told = async () => (await sql`select count(*)::int as n from activity_events where metadata ->> 'kind' = 'claim.supplier_agreed' and created_at >= ${startedAt}`)[0]!.n as number;
  const before = await sent();
  await form.getByRole('button', { name: 'מאשרים את כל השורות' }).click();
  await form.locator('button[type="submit"]').click();
  await expect(supplier.page.getByTestId('claim-portal-done')).toBeVisible();
  expect(supplier.errors).toEqual([]);
  await supplier.page.context().close();
  // One row in the bell, and not one notification more.
  expect(await told()).toBe(1);
  expect(await sent()).toBe(before);

  const rowIn = (p: Page) => p.getByTestId('bell-activity').locator('li').filter({ hasText: 'הספק ענה: מאשרים' });
  for (const [role, device] of [['manager', DESK], ['owner', PHONE], ['bookkeeper', DESK]] as const) {
    const desk = await open(browser, baseURL!, role, device, '/dashboard');
    await desk.page.getByTestId('bell-trigger').click();
    const row = rowIn(desk.page);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(pick!.name as string);
    expect(await expectShekelLeftOfDigits(desk.page)).toEqual([]);
    if (device === PHONE) {
      // Large text does not cut the answer, and under a finger the whole row is the target, not its title alone.
      await desk.page.addStyleTag({ content: 'html{font-size:160%}' });
      expect(await row.getByRole('link').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      const box = (await row.boundingBox())!;
      await row.click({ position: { x: box.width / 2, y: box.height - 3 } });
    } else await row.getByRole('link').click();
    // It leads to that supplier, with the answer, and the bell is out of the way.
    await desk.page.waitForURL((u) => u.searchParams.get('doc') === supplierId);
    await expect(desk.page.getByTestId('bell-activity')).toBeHidden();
    await expect(desk.page.getByTestId('supplier-answer')).toContainText('מאשרים');
    expect(desk.errors).toEqual([]);
    await desk.page.context().close();
  }
  // A receiver and a chef never get it, in the bell or in what the page reads.
  for (const role of ['receiver', 'chef'] as const) {
    const other = await open(browser, baseURL!, role, PHONE, '/dashboard');
    await other.page.getByTestId('bell-trigger').click();
    await expect(other.page.getByTestId('bell-panel')).toBeVisible();
    await expect(rowIn(other.page)).toHaveCount(0);
    const feed = await other.page.request.get(`/api/trpc/activity.feed?input=${encodeURIComponent(JSON.stringify({ json: { limit: 50 } }))}`);
    expect(await feed.text()).not.toMatch(/supplier_agreed|מאשרים/);
    await other.page.context().close();
  }

  // Long after, when nothing of that supplier waits, the row still leads to the answer.
  await sql`update recovery_claims set status = 'recovered', credited_agorot = amount_agorot, credited_at = now(), recovered_at = now(), closed_at = now() where supplier_id = ${supplierId}`;
  await page.goto('/dashboard');
  await page.getByTestId('bell-trigger').click();
  await rowIn(page).getByRole('link').click();
  await expect(page.getByTestId('supplier-panel').getByTestId('supplier-answer')).toContainText('מאשרים');
  await page.context().close();
  await sql.end();
});
