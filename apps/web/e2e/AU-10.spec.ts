import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql, loginViaMagicLink } from './helpers';

/**
 * AU-10 · intake with less handwork.
 *   - ten waiting documents of one sender: one press (it was one per document);
 *   - a known sender: proposed from the supplier card, one press by the owner, undone within 10 seconds;
 *   - the same paper by WhatsApp and by e-mail: a neutral question, "separate" and "same" (with undo);
 *   - a number already on file: the same question, with a way to correct the number;
 *   - bookkeeping uploads an invoice with no delivery, also with both channels off; a file that failed
 *     is retried alone, and the same file twice is one invoice.
 * Own supplier, senders, documents and invoices; the demo rows are not touched.
 */
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SUPPLIER = 'AU-10 ירקות הגליל';
const SUPPLIER_EN = 'AU-10 Galilee Greens';
const PHONE_SENDER = '972521112233';
const MAIL_SENDER = 'office@au10.test';
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const BOOKKEEPER = 'bookkeeper@kfar-hazeitim.test';
const OWNER = 'owner@kfar-hazeitim.test';
const SHOTS = process.env.AU10_SHOTS;

let restaurantId = '';
let supplierId = '';
let settings: unknown = null;
const copies = { first: '', second: '', third: '', fourth: '', onFile: '', again: '' };
const since = new Date();

async function withSql<T>(fn: (sql: ReturnType<typeof e2eSql>) => Promise<T>): Promise<T> {
  const sql = e2eSql();
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}
const setFlags = (on: boolean) =>
  withSql(
    (sql) => sql`update restaurants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{features}',
      coalesce(settings->'features', '{}'::jsonb) || ${sql.json({ ingestEmail: on, ingestWhatsapp: on })}) where id = ${restaurantId}`,
  );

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
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.addStyleTag({ content: 'nextjs-portal{display:none}' });
  await page.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 80 });
}
async function axeSerious(page: Page, testId: string): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async (id) => {
    const w = window as unknown as {
      axe: { run: (ctx: Element, opts: object) => Promise<{ violations: Array<{ id: string; impact: string | null; nodes: Array<{ html: string }> }> }> };
    };
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!el) return ['missing-target'];
    const r = await w.axe.run(el, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes[0]?.html.slice(0, 160)}`);
  }, testId);
}
/** Filled (primary) buttons that show in the main area: the owner's rule is one. */
const filled = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'rgb(var(--c-primary))';
    document.body.appendChild(probe);
    const primary = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll<HTMLElement>('main button, main a')].filter((e) => e.offsetParent && getComputedStyle(e).backgroundColor === primary).map((e) => e.innerText.trim());
  });
/** ₪ is drawn to the left of its digits. */
const shekelLeft = (page: Page, testId: string) =>
  page.getByTestId(testId).first().evaluate((root) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const seen: boolean[] = [];
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const text = n.textContent ?? '';
      const at = text.indexOf('₪');
      const digit = text.search(/\d(?=[\d,]*\.\d\d(?!\d|\.))/);
      if (at < 0 || digit < 0) continue;
      const left = (i: number) => {
        const r = document.createRange();
        r.setStart(n!, i);
        r.setEnd(n!, i + 1);
        return r.getBoundingClientRect().left;
      };
      seen.push(left(at) < left(digit));
    }
    return seen;
  });
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const file = (name: string, body: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n% ${body}\n%%EOF`) });

test.describe('AU-10 · intake', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    await withSql(async (sql) => {
      const [r] = await sql<{ id: string; settings: unknown }[]>`select id, settings from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
      restaurantId = r!.id;
      settings = r!.settings;
      const [s] = await sql<{ id: string }[]>`
        insert into suppliers (restaurant_id, name, name_en, contact_email) values (${restaurantId}, ${SUPPLIER}, ${SUPPLIER_EN}, ${MAIL_SENDER}) returning id`;
      supplierId = s!.id;
      const channel = async (kind: string) =>
        (
          await sql<{ id: string }[]>`insert into ingest_channels (restaurant_id, kind, token_hash, token_hint) values (${restaurantId}, ${kind}, ${`au10-${kind}-${Date.now()}`}, 'au10') returning id`
        )[0]!.id;
      const whatsapp = await channel('whatsapp');
      const email = await channel('email');
      for (let n = 1; n <= 10; n++) {
        const [m] = await sql<{ id: string }[]>`
          insert into ingest_messages (restaurant_id, channel_id, kind, provider, provider_message_id, sender, sender_allowed, subject, status, received_at)
          values (${restaurantId}, ${whatsapp}, 'whatsapp', 'test', ${`au10-${n}-${Date.now()}`}, ${PHONE_SENDER}, false, ${`חשבונית ${n}`}, 'needs_review', now() - make_interval(mins => ${20 - n})) returning id`;
        await sql`insert into ingest_documents (restaurant_id, message_id, filename, mime_type, size_bytes, sha256, storage_path, status)
          values (${restaurantId}, ${m!.id}, ${`invoice-${n}.pdf`}, 'application/pdf', 48000, ${String(n).padStart(64, 'a')}, ${`${restaurantId}/scan-au10-${n.toString(16).padStart(8, '0')}.pdf`}, 'needs_review')`;
      }
      const add = async (source: string, total: string, over: object = {}) =>
        (
          await sql<{ id: string }[]>`
            insert into invoices (restaurant_id, supplier_id, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source, ocr_payload)
            values (${restaurantId}, ${supplierId}, '2026-11-12T10:00:00Z', null, null, ${total}, 'parsed', ${source}, ${sql.json({ raw: { kind: 'tax_invoice', ...over } } as never)}) returning id`
        )[0]!.id;
      copies.first = await add('whatsapp', '1180.00');
      copies.second = await add('email', '1180.50', { reviewReasons: ['possible_duplicate'], possibleDuplicateOf: { invoiceId: copies.first, clean: false } });
      // Two of this sender's documents were approved for the supplier: the strongest suggestion, so it comes first.
      for (const invoiceId of [copies.first, copies.second]) {
        const [m] = await sql<{ id: string }[]>`
          insert into ingest_messages (restaurant_id, channel_id, kind, provider, provider_message_id, sender, sender_allowed, subject, status, received_at)
          values (${restaurantId}, ${email}, 'email', 'test', ${`au10-${invoiceId}`}, ${MAIL_SENDER}, false, 'חשבונית', 'accepted', now() - interval '2 days') returning id`;
        await sql`insert into ingest_documents (restaurant_id, message_id, filename, mime_type, status, invoice_id)
          values (${restaurantId}, ${m!.id}, 'mail.pdf', 'application/pdf', 'registered', ${invoiceId})`;
      }
      copies.third = await add('photo', '640.00');
      copies.fourth = await add('email', '640.00', { reviewReasons: ['possible_duplicate'], possibleDuplicateOf: { invoiceId: copies.third, clean: false } });
    });
    await setFlags(true);
  });

  test.afterAll(async () => {
    await withSql(async (sql) => {
      if (!restaurantId) return;
      await sql`delete from job_queue where restaurant_id = ${restaurantId} and created_at >= ${since}`.catch(() => undefined);
      const made = await sql<{ invoice_id: string | null }[]>`
        select d.invoice_id from ingest_documents d join ingest_messages m on m.id = d.message_id where m.restaurant_id = ${restaurantId} and m.sender in (${PHONE_SENDER}, ${MAIL_SENDER})`;
      await sql`delete from ingest_documents where message_id in (select id from ingest_messages where restaurant_id = ${restaurantId} and sender in (${PHONE_SENDER}, ${MAIL_SENDER}))`;
      await sql`delete from ingest_messages where restaurant_id = ${restaurantId} and sender in (${PHONE_SENDER}, ${MAIL_SENDER})`;
      await sql`delete from ingest_senders where restaurant_id = ${restaurantId} and sender = ${MAIL_SENDER}`;
      await sql`delete from ingest_channels where restaurant_id = ${restaurantId} and token_hint = 'au10'`;
      const ids = [...made.map((d) => d.invoice_id), ...Object.values(copies)].filter((x): x is string => !!x);
      if (ids.length) await sql`delete from invoices where id in ${sql(ids)}`;
      await sql`delete from invoices where restaurant_id = ${restaurantId} and source = 'manual' and created_at >= ${since}`;
      if (supplierId) await sql`delete from suppliers where id = ${supplierId}`;
      await sql`update restaurants set settings = ${settings === null ? null : sql.json(settings as never)} where id = ${restaurantId}`;
    });
  });

  test('the first screen: one filled button, 44 px, no sideways scroll, clean of axe issues (he 1440 + 390, en 1440)', async ({ page }) => {
    page.on('console', (m) => m.type() === 'error' && process.env.AU10_SHOTS && console.log('CONSOLE', m.text().slice(0, 1500)));
    await signIn(page, OWNER);
    for (const [locale, viewport] of [['he', DESK], ['he', PHONE], ['en', DESK]] as const) {
      await open(page, '/dashboard/inbox', locale, viewport);
      const work = page.getByTestId('intake-handwork');
      await expect(work).toBeVisible({ timeout: 30_000 });
      await expect(work.getByTestId('intake-group').first()).toContainText(locale === 'he' ? '10 מסמכים ממתינים' : '10 documents waiting');
      // The demo suppliers have contacts too: two suggestions show, the rest on a press.
      await expect(work.getByTestId('intake-proposal')).toHaveCount(2);
      expect(await filled(page)).toEqual([locale === 'he' ? 'אשרו את כל 10' : 'Approve all 10']);
      for (const b of await page.locator('[data-testid="intake-handwork"] button, [data-testid="intake-upload"] button').all()) {
        expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      expect(await fits(page)).toBe(true);
      expect(await axeSerious(page, 'intake-handwork')).toEqual([]);
      expect(await axeSerious(page, 'intake-upload')).toEqual([]);
      if (locale === 'he') await shot(page, `inbox-${viewport.width}`);
    }
  });

  test('ten waiting documents of one sender: one press', async ({ page }) => {
    await signIn(page, BOOKKEEPER);
    await open(page, '/dashboard/inbox', 'he', DESK);
    // The list of senders is the owner's and management's.
    await expect(page.getByTestId('intake-group')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId('intake-proposal')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'אשרו והוסיפו את השולח לרשימה' })).toHaveCount(0);
    let presses = 0;
    await page.getByTestId('intake-approve-group').click();
    presses++;
    await expect(page.getByText('10 מסמכים נשלחו לקריאה').first()).toBeVisible();
    await expect(page.getByTestId('intake-group')).toHaveCount(0);
    const waiting = await withSql((sql) => sql`select d.id from ingest_documents d join ingest_messages m on m.id = d.message_id where m.sender = ${PHONE_SENDER} and d.status = 'needs_review'`);
    expect([presses, waiting.length]).toEqual([1, 0]);
    // The fill fades in (a CSS transition), so it is read until it has settled.
    await expect.poll(() => filled(page)).toEqual(['העלו חשבונית']);
  });

  test('a known sender: one press adds it, "בטלו" takes it back', async ({ page }) => {
    await signIn(page, OWNER);
    await open(page, '/dashboard/inbox', 'he', DESK);
    const listed = () => withSql(async (sql) => (await sql`select id from ingest_senders where sender = ${MAIL_SENDER}`).length);
    const mine = page.getByTestId('intake-proposal').filter({ hasText: MAIL_SENDER });
    await expect(mine).toContainText('2 מסמכים שלו אושרו', { timeout: 30_000 });
    await mine.getByRole('button', { name: 'הוסיפו לשולחים המאושרים' }).click();
    await expect(mine).toHaveCount(0);
    expect(await listed()).toBe(1);
    await page.getByRole('button', { name: 'בטלו', exact: true }).click();
    await expect(mine).toHaveCount(1);
    expect(await listed()).toBe(0);
  });

  test('the same paper twice: "separate" closes the question, "same" keeps it out and can be undone', async ({ page }) => {
    await signIn(page, BOOKKEEPER);
    await open(page, '/dashboard/inbox', 'he', DESK);
    const questions = page.getByTestId('copy-question');
    await expect(questions).toHaveCount(2, { timeout: 30_000 });
    const text = (await questions.first().innerText()).replace(/[\u200e\u200f\u2066-\u2069]/g, '');
    expect(text).toContain('כולל מע״מ');
    expect(text).toMatch(/₪\s?1,180\.50|1,180\.50\s?₪/);
    expect(await shekelLeft(page, 'copy-question')).toEqual([true, true]);
    await questions.first().getByRole('button', { name: 'חשבונית נפרדת' }).click();
    await expect(questions).toHaveCount(1);
    const raw = (id: string) => withSql(async (sql) => (await sql<{ raw: Record<string, unknown> }[]>`select ocr_payload->'raw' as raw from invoices where id = ${id}`)[0]!.raw);
    expect(await raw(copies.second)).toMatchObject({ notCopyOf: [copies.first] });

    for (const viewport of [PHONE, DESK]) {
      await open(page, `/dashboard/invoices/${copies.fourth}`, 'he', viewport);
      // The question waits for bookkeeping too: never "for the owner or management" above its buttons.
      await expect(page.getByTestId('invoice-held-reasons')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('invoice-held-reasons')).not.toContainText('של הבעלים או הניהול');
      const chip = page.getByTestId('copy-question');
      await expect(chip).toBeVisible({ timeout: 30_000 });
      expect(await axeSerious(page, 'copy-question')).toEqual([]);
      expect(await fits(page)).toBe(true);
      await chip.scrollIntoViewIfNeeded();
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `copy-${viewport.width}.jpg`), type: 'jpeg', quality: 80 });
    }
    const chip = page.getByTestId('copy-question');
    await chip.getByRole('button', { name: 'זו אותה חשבונית' }).click();
    await expect(chip).toHaveAttribute('data-state', 'copy');
    expect((await raw(copies.fourth)).duplicateOf).toMatchObject({ invoiceId: copies.third, basis: 'cross_channel' });
    // A copy's page says so, offers the way back, and nothing else.
    await expect(page.getByTestId('invoice-payment')).toHaveCount(0);
    await expect(page.getByTestId('cockpit-edit-toggle')).toHaveCount(0);
    await expect(page.getByTestId('invoice-state')).toHaveText('סומנה כעותק');
    await expect(chip.getByRole('button')).toHaveText(['בטלו את הסימון']);
    await chip.scrollIntoViewIfNeeded();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'marked-1440.jpg'), type: 'jpeg', quality: 80 });
    await page.getByRole('button', { name: 'בטלו', exact: true }).click();
    await expect(chip).toHaveAttribute('data-state', 'open');
    await expect(page.getByTestId('invoice-payment')).toBeVisible();
  });

  test('a number already on file: both amounts, "the same" or correct the number, never "separate"', async ({ page }) => {
    await withSql(async (sql) => {
      const add = async (number: string | null, total: string, source: string, raw: object) =>
        (
          await sql<{ id: string }[]>`
            insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_incl_vat, status, source, ocr_payload)
            values (${restaurantId}, ${supplierId}, ${number}, '2026-11-12T10:00:00Z', ${total}, 'parsed', ${source}, ${sql.json({ raw: { kind: 'tax_invoice', ...raw } } as never)}) returning id`
        )[0]!.id;
      copies.onFile = await add('AU10-9001', '310.00', 'photo', {});
      copies.again = await add(null, '345.00', 'email', { reviewReasons: ['duplicate_number'], duplicateOf: { invoiceId: copies.onFile, invoiceNumber: 'AU10-9001' } });
    });
    await signIn(page, BOOKKEEPER);
    await open(page, `/dashboard/invoices/${copies.again}`, 'he', DESK);
    const chip = page.getByTestId('copy-question');
    await expect(chip).toHaveAttribute('data-state', 'number', { timeout: 30_000 });
    await expect(chip).toContainText('הגיעה');
    await expect(chip).toContainText('הסכומים שונים, ייתכן שהמספר נקרא לא נכון');
    await expect(page.getByTestId('invoice-duplicate-notice')).toHaveCount(0);
    // Bookkeeping cannot correct a number, so it is not offered what it may not do.
    await expect(chip.getByRole('button')).toHaveText(['זו אותה חשבונית']);

    await page.context().clearCookies();
    await signIn(page, OWNER);
    for (const viewport of [PHONE, DESK]) {
      await open(page, '/dashboard/inbox', 'he', viewport);
      const row = page.getByTestId('copy-question').filter({ hasText: 'AU10-9001' });
      await expect(row).toBeVisible({ timeout: 30_000 });
      expect(await fits(page)).toBe(true);
      expect(await axeSerious(page, 'copy-question')).toEqual([]);
      await row.scrollIntoViewIfNeeded();
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `number-${viewport.width}.jpg`), type: 'jpeg', quality: 80 });
    }
    await page.getByTestId('copy-question').filter({ hasText: 'AU10-9001' }).getByRole('link', { name: 'תקנו את המספר' }).click();
    await expect(page.locator('#inv-num')).toBeVisible({ timeout: 30_000 });
    await expect(chip.getByRole('button')).toHaveText(['זו אותה חשבונית', 'תקנו את המספר']);
    await chip.getByRole('button', { name: 'תקנו את המספר' }).click();
    await expect(page.locator('#inv-num')).toBeFocused();
    await page.locator('#inv-num').fill('AU10-9007');
    await page.getByRole('button', { name: 'שמרו פרטים' }).click();
    await expect.poll(() => withSql(async (sql) => (await sql<{ n: string }[]>`select invoice_number as n from invoices where id = ${copies.again}`)[0]!.n)).toBe('AU10-9007');
    await page.reload();
    await expect(page.getByTestId('cockpit-title')).toContainText('AU10-9007', { timeout: 30_000 });
    await expect(page.getByTestId('copy-question')).toHaveCount(0);
  });

  test('bookkeeping uploads with both channels off: progress per file, a retry of the one that failed, the same file once', async ({ page }) => {
    await setFlags(false);
    await signIn(page, BOOKKEEPER);
    await open(page, '/dashboard/inbox', 'he', PHONE);
    await expect(page.getByTestId('intake-upload-button')).toBeVisible({ timeout: 30_000 });
    expect(await fits(page)).toBe(true);
    await open(page, '/dashboard/inbox', 'he', DESK);
    await expect(page.getByText('קליטה מוואטסאפ וממייל כבויה')).toBeVisible();
    // The network drops for one file only.
    let drop = true;
    await page.route('**/api/trpc/scans.upload**', async (route) => {
      if (drop && route.request().postData()?.includes('MjIyMjIy')) {
        drop = false;
        return route.abort();
      }
      return route.continue();
    });
    const input = page.getByTestId('intake-upload-input');
    const ok = file('portal-1.pdf', '111111111111111111');
    const failing = file('portal-2.pdf', '222222222222222222222222');
    const text = file('notes.txt', 'x');
    await input.setInputFiles([ok, failing, { ...text, mimeType: 'text/plain' }]);
    const items = page.getByTestId('intake-upload-item');
    await expect(items).toHaveCount(3);
    await expect(items.filter({ hasText: 'portal-1.pdf' })).toHaveAttribute('data-state', 'sent', { timeout: 30_000 });
    await expect(items.filter({ hasText: 'notes.txt' })).toContainText('אפשר להעלות PDF או תמונה בלבד');
    await expect(items.filter({ hasText: 'portal-2.pdf' })).toContainText('הקובץ לא עלה, נסו שוב');
    await items.filter({ hasText: 'portal-2.pdf' }).getByRole('button', { name: /נסו שוב/ }).click();
    await expect(items.filter({ hasText: 'portal-2.pdf' })).toHaveAttribute('data-state', 'sent', { timeout: 30_000 });
    // The read ends (no reader runs in this suite): the row says what was read.
    await withSql((sql) => sql`update invoices set status = 'parsed', total_incl_vat = '590.00', supplier_id = ${supplierId} where restaurant_id = ${restaurantId} and source = 'manual' and created_at >= ${since}`);
    await expect(items.filter({ hasText: 'portal-1.pdf' })).toContainText(SUPPLIER, { timeout: 20_000 });
    expect(await axeSerious(page, 'intake-upload')).toEqual([]);
    await shot(page, 'upload-1440');
    // The same file again, dropped on the page this time.
    const data = await page.evaluateHandle((b64) => {
      const d = new DataTransfer();
      d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'again.pdf', { type: 'application/pdf' }));
      return d;
    }, ok.buffer.toString('base64'));
    await page.dispatchEvent('main', 'dragover', { dataTransfer: data });
    await expect(page.getByTestId('intake-drop')).toBeVisible();
    await page.dispatchEvent('main', 'drop', { dataTransfer: data });
    await expect(items.filter({ hasText: 'again.pdf' })).toContainText('כבר נקלט', { timeout: 30_000 });
    const made = await withSql((sql) => sql`select id from invoices where restaurant_id = ${restaurantId} and source = 'manual' and created_at >= ${since}`);
    expect(made.length).toBe(2);
    await page.setViewportSize(PHONE);
    await shot(page, 'upload-390');
  });

  test('receiving and the kitchen have no inbox', async ({ page }) => {
    await signIn(page, 'receiver@kfar-hazeitim.test');
    await open(page, '/dashboard/inbox', 'he', PHONE);
    await expect(page.getByTestId('intake-upload')).toHaveCount(0);
  });
});
