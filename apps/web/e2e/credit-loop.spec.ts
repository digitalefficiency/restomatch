import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { OWNER_STATE, PORT } from './env';
import { collectPageErrors, e2eSql, expectShekelLeftOfDigits } from './helpers';

/**
 * The credit, end to end: one press opens the supplier's own chat and records the letter, the way back
 * stays for ten minutes, the supplier answers on that letter's page, the answer reaches a person, and
 * the credit note closes the request. Runs with the reply page on (the suite's own throwaway key) and,
 * with E2E_REPLY_PAGE=off, as the product is before the owner sets a key. CREDIT_LOOP_SHOTS=<dir> keeps pictures.
 */
const REPLY = process.env.E2E_REPLY_PAGE !== 'off';
const SHOTS = process.env.CREDIT_LOOP_SHOTS;
test.use({ storageState: OWNER_STATE, deviceScaleFactor: SHOTS ? 2 : 1 });

type Row = { id: string };
let claims: Row[] = [];
let letters: string[] = [];
let credits: string[] = [];
let startedAt: Date;

test.beforeAll(async () => {
  const sql = e2eSql();
  claims = (await sql`select to_jsonb(c) as row from recovery_claims c`).map((r) => r.row as Row);
  letters = (await sql`select id from claim_letters`).map((r) => r.id as string);
  credits = (await sql`select id from credit_notes`).map((r) => r.id as string);
  startedAt = (await sql`select now() as now`)[0]!.now as Date;
  await sql.end();
});

/** Every test starts from the seed: the requests as they were, without what this file wrote. */
async function reset() {
  const sql = e2eSql();
  try {
    await sql.begin(async (tx) => {
      await tx`delete from recovery_events where created_at >= ${startedAt}`;
      await tx`delete from activity_events where metadata ->> 'kind' = 'claim.supplier_agreed' and created_at >= ${startedAt}`;
      await tx`update recovery_claims c set status = o.status, letter_sent_at = o.letter_sent_at, acknowledged_at = o.acknowledged_at,
          credited_agorot = o.credited_agorot, credit_note_id = o.credit_note_id, credited_at = o.credited_at, recovered_at = o.recovered_at,
          closed_at = o.closed_at, letter_id = o.letter_id, last_reminder_at = o.last_reminder_at
        from jsonb_populate_recordset(null::recovery_claims, ${tx.json(claims as never)}) o where o.id = c.id`;
      await tx`delete from claim_letters where id <> all(${letters}::uuid[])`;
      await tx`delete from credit_notes where id <> all(${credits}::uuid[])`;
    });
  } finally {
    await sql.end();
  }
}
test.beforeEach(reset);
test.afterAll(reset);

/** WhatsApp is not opened for real: its page is an empty one here. */
const quietWhatsapp = async (context: BrowserContext) => {
  await noCookieQuestion(context);
  await context.route('https://wa.me/**', (r) => r.fulfill({ contentType: 'text/html', body: 'ok' }));
};
const doc = (page: Page) => new URL(page.url()).searchParams.get('doc');
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  // Only the product in the picture: no development badge.
  await page.addStyleTag({ content: 'nextjs-portal, [data-testid="worker-status-banner"] { display: none !important; }' });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}
/** Press the letter's WhatsApp button; gives back the address it opened. */
async function press(page: Page) {
  const button = page.getByTestId('letter-whatsapp');
  await expect(button).toBeVisible();
  const href = (await button.getAttribute('href'))!;
  const [popup] = await Promise.all([page.waitForEvent('popup'), button.click()]);
  await popup.close();
  return { href, text: new URL(href).searchParams.get('text') ?? '' };
}
const linkOf = (text: string) => /https?:\/\/\S+\/s\/c\/\S+/.exec(text)?.[0] ?? null;
/** Pictures without the cookie question over them. */
const noCookieQuestion = (context: BrowserContext) =>
  SHOTS ? context.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: `http://localhost:${PORT}` }]) : Promise.resolve();
async function asSupplier(browser: Browser, url: string, viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport, locale: 'he-IL', deviceScaleFactor: SHOTS ? 2 : 1 });
  await noCookieQuestion(context);
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
async function expectNotFound(browser: Browser, url: string) {
  const page = await asSupplier(browser, url);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByTestId('claim-portal-form')).toHaveCount(0);
  const words = await page.locator('main, body').first().innerText();
  await page.context().close();
  return words;
}

for (const [where, viewport] of [
  ['1440', { width: 1440, height: 900 }],
  ['390', { width: 390, height: 844 }],
] as const) {
  test(`${where}: one press for each letter, recorded with its channel; the way back survives a reload`, async ({ page, context, browser }) => {
    await page.setViewportSize(viewport);
    await quietWhatsapp(context);
    const errors = collectPageErrors(page);
    await page.goto('/dashboard/recovery');
    await page.getByTestId('send-letters').click();
    const first = doc(page)!;
    await expect(page.getByTestId('letter-whatsapp')).toBeInViewport();
    await shot(page, `letter-${where}`);

    // Looking is not sending: the link in the draft opens nothing yet.
    const draft = new URL((await page.getByTestId('letter-whatsapp').getAttribute('href'))!);
    expect(draft.pathname).toMatch(/^\/972\d{8,9}$/);
    const draftLink = linkOf(draft.searchParams.get('text')!);
    expect(draftLink !== null).toBe(REPLY);
    await expect(page.getByTestId('letter-link-hint')).toHaveCount(REPLY ? 1 : 0);
    if (!REPLY) expect(await page.locator('main').innerText()).not.toContain('קישור');
    const before = draftLink ? await expectNotFound(browser, draftLink) : null;

    const sent = await press(page);
    // The next supplier's letter opens by itself, on the phone as well.
    await expect.poll(() => doc(page)).not.toBe(first);
    const notice = page.locator(`[data-testid="letter-notice"][data-supplier="${first}"]:visible`).last();
    await expect(notice).toHaveAttribute('data-state', 'sent');
    await expect(notice).toContainText('נשלח בוואטסאפ');
    await expect(notice.getByTestId('letter-take-back')).toBeVisible();
    expect(await expectShekelLeftOfDigits(page)).toEqual([]);
    await shot(page, `recorded-${where}`);

    const sql = e2eSql();
    const [row] = await sql`select l.status, l.channel, l.content_snapshot->>'text' as text,
        (select count(*)::int from recovery_claims c where c.letter_id = l.id and c.status = 'letter_sent') as claims,
        jsonb_array_length(l.content_snapshot->'lines') as lines
      from claim_letters l where l.supplier_id = ${first} and l.sent_at >= ${startedAt}`;
    // The record is the message as it went out, without the link itself.
    expect(row).toMatchObject({ status: 'sent', channel: 'whatsapp', text: sent.text.replace(/\/s\/c\/\S+/, '/s/c/…') });
    expect(row!.claims).toBe(row!.lines);

    await page.reload();
    await expect(notice).toBeVisible();
    const link = linkOf(sent.text);
    if (link) {
      const supplier = await asSupplier(browser, link);
      await expect(supplier.getByTestId('claim-portal-form')).toBeVisible();
      await supplier.context().close();
    }
    // Right after a reload the button may be drawn before the page answers a press.
    await expect(async () => {
      if (await notice.count()) await notice.getByTestId('letter-take-back').click({ timeout: 2_000 });
      await expect(notice).toHaveCount(0, { timeout: 3_000 });
    }).toPass();
    await expect.poll(async () => (await sql`select count(*)::int as n from recovery_claims where supplier_id = ${first} and status = 'letter_sent' and letter_sent_at >= ${startedAt}`)[0]!.n).toBe(0);
    await sql.end();
    // Taken back: the same page as before the press.
    if (link) expect(await expectNotFound(browser, link)).toBe(before);
    expect(errors).toEqual([]);
  });
}

test('a press that fails says so and is recorded once by "try again"; a double tap sends one letter', async ({ page, context }) => {
  await quietWhatsapp(context);
  let fail = true;
  await page.route(/recovery\.sendLetter/, (r) => (fail ? r.abort() : r.continue()));
  await page.goto('/dashboard/recovery');
  await page.getByTestId('send-letters').click();
  const first = doc(page)!;
  const button = page.getByTestId('letter-whatsapp');
  await expect(button).toBeVisible();
  const [popup] = await Promise.all([page.waitForEvent('popup'), button.dblclick()]);
  await popup.close();
  const notice = page.locator(`[data-testid="letter-notice"][data-supplier="${first}"]`).first();
  await expect(notice).toHaveAttribute('data-state', 'failed');
  await expect(page.getByTestId('letter-notice')).toHaveCount(1);
  fail = false;
  await notice.getByTestId('letter-retry').click();
  await expect(notice).toHaveAttribute('data-state', 'sent');
  const sql = e2eSql();
  expect((await sql`select count(*)::int as n from claim_letters where sent_at >= ${startedAt}`)[0]!.n).toBe(1);
  await sql.end();
});

test('no number on file: typed in place, it opens that chat and is saved on the supplier', async ({ page, context }) => {
  await quietWhatsapp(context);
  await page.goto('/dashboard/recovery');
  await page.getByTestId('send-letters').click();
  const first = doc(page)!;
  const sql = e2eSql();
  const [was] = await sql`select contact_whatsapp from suppliers where id = ${first}`;
  try {
    await sql`update suppliers set contact_whatsapp = null where id = ${first}`;
    await page.reload();
    const field = page.getByTestId('letter-phone');
    await expect(page.getByTestId('letter-whatsapp')).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=/);
    await field.fill('123');
    await page.getByTestId('letter-whatsapp').click();
    await expect(page.getByText('המספר לא תקין.')).toBeVisible();
    expect(doc(page)).toBe(first);
    await field.fill('052-111-2233');
    const { href } = await press(page);
    expect(href).toMatch(/^https:\/\/wa\.me\/972521112233\?text=/);
    await expect.poll(async () => (await sql`select contact_whatsapp as w from suppliers where id = ${first}`)[0]!.w).toMatch(/521112233$/);
    await expect(page.getByTestId('letter-notice').first()).toHaveAttribute('data-state', 'sent');
  } finally {
    await sql`update suppliers set contact_whatsapp = ${was!.contact_whatsapp} where id = ${first}`;
    await sql.end();
  }
});

test('the whole path: letter, press, answer, credit note, closed', async ({ page, context, browser }) => {
  await quietWhatsapp(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  const sql = e2eSql();
  // A supplier whose whole business with us is this one letter, so each step is its own.
  const [pick] = await sql`select supplier_id as id, count(*)::int as n from recovery_claims where supplier_id is not null
    group by supplier_id having bool_and(status = 'claimed') and bool_and(amount_agorot > credited_agorot) order by count(*) desc, 1 limit 1`;
  const supplierId = pick!.id as string;
  const statuses = async () => (await sql`select status from recovery_claims where supplier_id = ${supplierId} order by status`).map((r) => r.status as string);
  await page.goto(`/dashboard/recovery?doc=${supplierId}`);
  const { text } = await press(page);
  await expect.poll(async () => new Set(await statuses())).toEqual(new Set(['letter_sent']));

  const link = linkOf(text);
  expect(link !== null).toBe(REPLY);
  if (link) {
    const supplier = await asSupplier(browser, link);
    const form = supplier.getByTestId('claim-portal-form');
    await expect(form).toBeVisible();
    await shot(supplier, 'supplier-390');
    const lines = form.locator('li');
    await expect(lines).toHaveCount(pick!.n as number);
    // Every amount says its VAT basis, and nothing can be sent before a line is answered.
    for (const line of await lines.all()) await expect(line).toContainText('מע״מ');
    await expect(form.getByTestId('claim-portal-total')).toContainText('מע״מ');
    const submit = form.locator('button[type="submit"]');
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveText('שליחת התשובה');
    // The first line is to check together, with words; the rest are agreed.
    await form.getByRole('button', { name: 'מאשרים את כל השורות' }).click();
    await lines.first().locator('input[value="check"]').check();
    await lines.first().locator('textarea').fill('יש לנו תעודה חתומה');
    await form.locator('button[type="submit"]').click();
    await expect(supplier.getByTestId('claim-portal-done')).toBeVisible();
    await supplier.context().close();

    await expect.poll(async () => (await statuses()).filter((s) => s === 'disputed').length).toBe(1);
    expect((await statuses()).filter((s) => s === 'acknowledged')).toHaveLength((pick!.n as number) - 1);

    // It reaches a person: one task on the home, with the supplier's words, and it opens this supplier.
    await page.goto('/dashboard');
    const task = page.locator(`main a[href*="/dashboard/recovery?doc=${supplierId}"]`).first();
    await expect(task).toBeVisible();
    await expect(page.locator('main')).toContainText('יש לנו תעודה חתומה');
    await shot(page, 'task-1440');
    await task.click();
    await expect(page.getByTestId('supplier-answer')).toContainText('יש לנו תעודה חתומה');
    // The supplier answered that line: it is to check together, not waiting for an answer.
    await expect(page.locator(`[data-supplier="${supplierId}"]`).first()).toContainText('שורה אחת לבדיקה יחד');
    await expect(page.locator(`[data-supplier="${supplierId}"]`).first()).not.toContainText('מחכים לתשובה');
    await shot(page, 'answer-1440');
  } else {
    await page.goto(`/dashboard/recovery?doc=${supplierId}`);
    await expect(page.getByTestId('supplier-answer')).toContainText('עוד אין תשובה מהספק.');
    expect(await page.locator('main').innerText()).not.toContain('קישור');
  }

  // The credit note arrives: its exact amount is recorded on the supplier's requests, in one save.
  await page.goto(`/dashboard/recovery?doc=${supplierId}`);
  const panel = page.getByTestId('supplier-panel');
  await panel.getByRole('button', { name: 'רשמו חשבונית זיכוי שהגיעה' }).click();
  const form = panel.getByTestId('credit-form');
  const boxes = form.locator('input[type="checkbox"]');
  const [{ owed }] = (await sql`select sum(amount_agorot - credited_agorot)::int as owed from recovery_claims where supplier_id = ${supplierId}`) as unknown as [{ owed: number }];
  for (let i = 0; i < (await boxes.count()); i++) await boxes.nth(i).check();
  await form.getByTestId('credit-doc').getByRole('radio').first().click();
  await form.getByTestId('credit-vat').getByRole('radio', { name: 'לפני מע״מ' }).click();
  await form.getByTestId('credit-amount').fill((owed / 100).toFixed(2));
  await form.locator('button[type="submit"]').click();
  await expect.poll(async () => new Set(await statuses())).toEqual(new Set(['credited']));

  // The money is back: a person confirms, and the requests are closed.
  await page.goto('/dashboard/recovery?tab=approved');
  await page.locator(`[data-supplier="${supplierId}"]`).getByRole('button', { name: /^אשרו שהכסף חזר/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'אישור: הכסף חזר' }).click();
  await expect.poll(async () => new Set(await statuses())).toEqual(new Set(['recovered']));
  if (link) await expectNothingAsked(browser, link);
  await sql.end();
});

/** After everything is closed the letter's page asks for nothing more. */
async function expectNothingAsked(browser: Browser, url: string) {
  const page = await asSupplier(browser, url);
  await expect(page.getByTestId('claim-portal-form')).toHaveCount(0);
  await page.context().close();
}

test('reminders: several suppliers in a row, one press each, and each press is recorded', async ({ page, context, browser }) => {
  await quietWhatsapp(context);
  const sql = e2eSql();
  const two = (
    await sql`select supplier_id as id from recovery_claims where status = 'claimed' and supplier_id is not null and amount_agorot > credited_agorot group by supplier_id order by 1 limit 2`
  ).map((r) => r.id as string);
  expect(two).toHaveLength(2);
  for (const id of two) {
    await page.goto(`/dashboard/recovery?doc=${id}`);
    await press(page);
    await expect(page.locator(`[data-testid="letter-notice"][data-supplier="${id}"]`).first()).toHaveAttribute('data-state', 'sent');
  }
  await sql`update recovery_claims set letter_sent_at = letter_sent_at - interval '9 days' where letter_id in (select id from claim_letters where sent_at >= ${startedAt})`;
  await sql`update claim_letters set sent_at = sent_at - interval '9 days', created_at = created_at - interval '9 days' where sent_at >= ${startedAt}`;
  await page.goto('/dashboard/recovery?tab=track&remind=1');
  const names = (await sql`select id, name from suppliers where id = any(${two}::uuid[])`).map((r) => r.name as string);
  for (const name of names) {
    const row = page.getByTestId('reminder-draft').filter({ hasText: name });
    const button = row.getByTestId('reminder-whatsapp');
    const href = (await button.getAttribute('href'))!;
    expect(href).toMatch(/^https:\/\/wa\.me\/972\d+\?text=/);
    const link = linkOf(new URL(href).searchParams.get('text')!);
    expect(link !== null).toBe(REPLY);
    const [popup] = await Promise.all([page.waitForEvent('popup'), button.click()]);
    await popup.close();
    await expect(row.getByTestId('reminder-recorded')).toContainText('תזכורת נרשמה');
    if (link) {
      const supplier = await asSupplier(browser, link);
      await expect(supplier.getByTestId('claim-portal-form')).toBeVisible();
      await supplier.context().close();
    }
  }
  const [n] = await sql`select count(distinct c.supplier_id)::int as n from recovery_claims c where c.last_reminder_at >= ${startedAt} and c.supplier_id = any(${two}::uuid[])`;
  expect(n!.n).toBe(2);
  await sql.end();
});
