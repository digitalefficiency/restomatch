import { deflateSync } from 'node:zlib';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/**
 * UI-12 · The door (package 12 of the approved improvements 1 and 4): one hand on a phone, and a
 * driver who wants to leave.
 *
 *  1. A delivery is closed with something missing: the slip for the driver stands first, up to and
 *     including its send button, before any scroll, on a phone, a small phone and both tablets, in Hebrew
 *     and in the longest of the receiver's languages. With no signal it is built from what was counted on
 *     this phone, and nothing on the screen moves when the server answers.
 *  4. Presses that decide nothing are gone: one press opens the camera and a clear photo closes the
 *     delivery; "צלמו שוב" on the next screen really replaces the photo (one invoice, one more reading);
 *     when the photo comes first, the way to the count is there at once; the number pad is as wide as the list.
 */

const RECEIVER = 'receiver@kfar-hazeitim.test';
const PHONE = { width: 390, height: 844 };
const SIZES = {
  phone: PHONE,
  'small phone': { width: 360, height: 640 },
  tablet: { width: 820, height: 1180 },
  'lying tablet': { width: 1180, height: 820 },
};
test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

/* ── Pictures, made here: a page of an invoice, sharp, and the same page in the dark ───────────── */

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  let c = 0xffffffff;
  for (const b of body) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}
/** Rows of "words", `word` px long: two pages differ by it, so the bytes tell which one was kept. */
function invoicePage(paper: number, ink: number, word: number): Buffer {
  const [w, h] = [720, 960];
  const raw = Buffer.alloc((w + 1) * h, paper);
  for (let y = 0; y < h; y += 1) {
    raw[y * (w + 1)] = 0; // no filter
    if (y < 60 || y > h - 60 || y % 30 > 9) continue;
    for (let x = 50; x < w - 50; x += 1) if (x % (word + 9) < word) raw[y * (w + 1) + 1 + x] = ink;
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8; // 8-bit grey
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const CLEAR = { name: 'invoice.png', mimeType: 'image/png', buffer: invoicePage(246, 24, 21) };
const SECOND = { name: 'invoice-2.png', mimeType: 'image/png', buffer: invoicePage(246, 24, 34) };
const DARK = { name: 'dark.png', mimeType: 'image/png', buffer: invoicePage(22, 4, 21) };

/* ── The demo restaurant ───────────────────────────────────────────────────────────────────────── */

let cookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];
let restaurantId = '';
let receiverId = '';
let countFirstBefore: boolean | null = null;

const SETTINGS = `(case jsonb_typeof(settings) when 'object' then settings when 'string' then (settings #>> '{}')::jsonb else '{}'::jsonb end)`;

async function setCountFirst(value: boolean | null) {
  const sql = e2eSql();
  try {
    if (value === null) await sql`update restaurants set settings = ${sql.unsafe(SETTINGS)} #- '{features,dockCountFirst}' where id = ${restaurantId}`;
    else await sql`update restaurants set settings = jsonb_set(${sql.unsafe(SETTINGS)}, '{features,dockCountFirst}', to_jsonb(${value}::boolean), true) where id = ${restaurantId}`;
  } finally {
    await sql.end();
  }
}

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.locator('form:has(#password) [name=email]').fill(RECEIVER);
  await page.locator('#password').fill(process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!');
  await page.locator('form:has(#password) button[type=submit]').click();
  await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
  cookies = await ctx.cookies();
  await ctx.close();
  const sql = e2eSql();
  try {
    const [r] = await sql<{ id: string; prev: string | null }[]>`
      select id, ${sql.unsafe(SETTINGS)} #>> '{features,dockCountFirst}' as prev from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const [u] = await sql<{ id: string }[]>`select id from users where email = ${RECEIVER}`;
    if (!r || !u) throw new Error('demo restaurant missing from the e2e DB');
    restaurantId = r.id;
    receiverId = u.id;
    countFirstBefore = r.prev === null ? null : r.prev === 'true';
  } finally {
    await sql.end();
  }
  await setCountFirst(true);
});

test.afterAll(async () => {
  if (restaurantId) await setCountFirst(countFirstBefore);
});

test.beforeEach(async ({ context }) => signedIn(context, 'he'));

async function signedIn(context: BrowserContext, locale: string) {
  const url = test.info().project.use.baseURL!;
  await context.addCookies([
    ...cookies.filter((c) => c.name !== 'rm_locale'),
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}

interface Delivery {
  poId: string;
  grId: string;
  lines: Array<{ name: string; qty: number }>;
}

/**
 * A delivery of `n` items on its way; `counted` by the receiver already, so that only its close is left:
 * the first line came `missing` kilos short, the rest came as ordered.
 */
async function delivery(tag: string, { n = 5, missing = 0, counted = true } = {}): Promise<Delivery> {
  const sql = e2eSql();
  try {
    const [sup] = await sql<{ id: string }[]>`
      select id from suppliers where restaurant_id = ${restaurantId} and contact_whatsapp is not null order by length(name) desc, name limit 1`;
    const prods = await sql<{ id: string; name: string }[]>`
      select id, canonical_name as name from products
      where restaurant_id = ${restaurantId} and canonical_name ~ '[א-ת]' order by canonical_name offset 20 limit ${n}`;
    const [po] = await sql<{ id: string }[]>`
      insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source, customer_ref, notes)
      values (${restaurantId}, ${sup!.id}, now() + interval '1 hour', 'sent', 'manual', ${`12-${tag}`.slice(0, 20)}, ${`e2e-ui12-${tag}`}) returning id`;
    let grId = '';
    if (counted) {
      const [gr] = await sql<{ id: string }[]>`
        insert into goods_receipts (restaurant_id, po_id, received_by, status) values (${restaurantId}, ${po!.id}, ${receiverId}, 'pending') returning id`;
      grId = gr!.id;
    }
    const lines: Delivery['lines'] = [];
    for (const [i, p] of prods.entries()) {
      const qty = 6 + i;
      const [pl] = await sql<{ id: string }[]>`
        insert into po_lines (po_id, product_id, raw_description, qty_ordered, unit, unit_price_expected)
        values (${po!.id}, ${p.id}, ${p.name}, ${qty}, 'ק״ג', ${12 + i}) returning id`;
      lines.push({ name: p.name, qty });
      if (!counted) continue;
      const short = i === 0 && missing > 0;
      await sql`insert into gr_lines (gr_id, po_line_id, product_id, qty_received, qty_rejected, condition_notes, counted_at, counted_by)
        values (${grId}, ${pl!.id}, ${p.id}, ${short ? qty - missing : qty}, 0, ${short ? null : 'count:bulk_as_ordered'}, now(), ${receiverId})`;
    }
    return { poId: po!.id, grId, lines };
  } finally {
    await sql.end();
  }
}

/** The receipt, its invoices (linked by an audit row on the receipt) and their reading jobs. */
async function recordOf(grId: string) {
  const sql = e2eSql();
  try {
    const [gr] = await sql<{ status: string }[]>`select status from goods_receipts where id = ${grId}`;
    const invoices = await sql<{ id: string; url: string; status: string }[]>`
      select distinct i.id, i.raw_image_url as url, i.status from invoices i
      join audit_log a on a.action = 'goods_receipt.invoice_registered' and a.entity_id = ${grId} and a.after->>'invoiceId' = i.id::text`;
    const jobs = await sql<{ invoiceId: string; url: string }[]>`
      select payload->>'invoiceId' as "invoiceId", payload->>'imageUrl' as url from job_queue
      where queue = 'ocr-invoice' and payload->>'grId' = ${grId} order by id`;
    return { status: gr?.status ?? null, invoices, jobs };
  } finally {
    await sql.end();
  }
}

/** Play the reading job: the invoice is read (two ordinary lines), or its reading has failed. */
async function read(invoiceId: string) {
  const sql = e2eSql();
  try {
    await sql`insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total, ocr_confidence_line)
      values (${invoiceId}, 'פריט לדוגמה', 2, 'ק״ג', 10, 20, 0.97)`;
    await sql`update invoices set status = 'parsed', invoice_number = ${`UI12-${invoiceId.slice(0, 8)}`}, updated_at = now() where id = ${invoiceId}`;
  } finally {
    await sql.end();
  }
}

/** The picture that is on the server now, byte by byte. */
async function storedPicture(page: Page, url: string): Promise<Buffer> {
  const res = await page.request.get(url);
  expect(res.status(), 'the kept picture can be opened').toBe(200);
  return res.body();
}

/* ── The screen ────────────────────────────────────────────────────────────────────────────────── */

async function openDelivery(page: Page, d: Delivery) {
  await page.goto(`/dashboard/receiving/${d.poId}`);
  // A tap on the server's markup before React has taken over is lost.
  await page.waitForLoadState('networkidle');
}

async function closeWithoutPhoto(page: Page) {
  await page.getByTestId('close-receipt').tap();
  await page.getByTestId('close-nodoc').tap();
  await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
}

/** What goes to the server from now on, by procedure. */
function countRequests(page: Page) {
  const n = { upload: 0, register: 0, close: 0 };
  page.on('request', (r) => {
    if (r.method() !== 'POST') return;
    if (r.url().includes('scans.upload')) n.upload += 1;
    if (r.url().includes('receiving.registerInvoice')) n.register += 1;
    if (r.url().includes('receiving.submitReceipt')) n.close += 1;
  });
  return n;
}

/** Every opening of a file input, and the press it came from (an iPhone opens the camera only from inside the tap). */
async function watchCamera(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __camera: Array<{ inTap: boolean; capture: string | null; accept: string }> };
    w.__camera = [];
    const real = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function click(this: HTMLInputElement) {
      const by = window.event;
      if (this.type === 'file') w.__camera.push({ inTap: by?.type === 'click' && by.isTrusted, capture: this.getAttribute('capture'), accept: this.accept });
      real.call(this);
    };
  });
  return () => page.evaluate(() => (window as unknown as { __camera: Array<{ inTap: boolean; capture: string | null; accept: string }> }).__camera);
}

/** Per frame, from now on: is the closing screen there, and where does its slip stand? */
async function watchFrames(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Array<{ slip: boolean; tops: string }> };
    w.__frames = [];
    const top = (id: string) => {
      const r = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
      return r ? `${Math.round(r.top + window.scrollY)}+${Math.round(r.height)}` : '-';
    };
    const frame = () => {
      if (document.querySelector('[data-testid="receipt-confirmed"]')) {
        w.__frames.push({
          slip: document.querySelector('[data-testid="dock-slip"]') !== null,
          tops: ['dock-slip', 'dock-slip-line', 'dock-slip-whatsapp', 'dock-slip-copy', 'confirmed-doc'].map(top).join(' '),
        });
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  return () => page.evaluate(() => (window as unknown as { __frames: Array<{ slip: boolean; tops: string }> }).__frames);
}

/** The slip, its send button and the bar, as the eye has them before any scroll. */
async function sight(page: Page) {
  return page.evaluate(() => {
    const box = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect() ?? null;
    const [slip, send, bar] = [box('dock-slip'), box('dock-slip-whatsapp'), box('confirmed-actions')];
    const el = (id: string) => document.querySelector(`[data-testid="${id}"]`);
    const before = (a: Element | null, b: Element | null) => Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const at = send ? document.elementFromPoint(send.left + send.width / 2, send.top + send.height / 2) : null;
    return {
      scrolled: window.scrollY,
      slipTop: slip ? Math.round(slip.top) : null,
      sendTop: send ? Math.round(send.top) : null,
      sendBottom: send ? Math.round(send.bottom) : null,
      // What may cover it from below: the button bar, else the edge of the screen.
      limit: Math.round(Math.min(bar?.top ?? window.innerHeight, window.innerHeight)),
      sendIsOnTop: Boolean(at && el('dock-slip-whatsapp')?.contains(at)),
      headingBeforeSlip: before(document.querySelector('h1'), el('dock-slip')),
      slipBeforeSummary: before(el('dock-slip'), el('confirmed-doc')),
      filled: [...document.querySelectorAll<HTMLElement>('.bg-primary, .bg-primary-bold')]
        .filter((e) => e.matches('a, button') && e.getBoundingClientRect().height > 0)
        .map((e) => e.getAttribute('data-testid')),
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

function expectInSight(s: Awaited<ReturnType<typeof sight>>, where: string) {
  expect(s.slipTop, `${where}: there is a slip`).not.toBeNull();
  expect(s.scrolled, `${where}: nothing was scrolled`).toBe(0);
  expect(s.slipTop!, `${where}: the slip starts on the screen`).toBeGreaterThanOrEqual(0);
  expect(s.sendBottom!, `${where}: the send button ends above ${s.limit} px`).toBeLessThanOrEqual(s.limit);
  expect(s.sendIsOnTop, `${where}: nothing covers the send button`).toBe(true);
  expect(s.headingBeforeSlip, `${where}: the heading comes first`).toBe(true);
  expect(s.slipBeforeSummary, `${where}: then the slip, then the summary`).toBe(true);
  expect(s.filled, `${where}: the send button is the one filled button`).toEqual(['dock-slip-whatsapp']);
  expect(s.sideways, `${where}: nothing wider than the screen`).toBeLessThanOrEqual(0);
}

test.describe('the slip for the driver stands first', () => {
  for (const [name, size] of Object.entries(SIZES)) {
    test(`${name}: in sight up to its send button before any scroll, in Hebrew and in Russian`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      for (const locale of ['he', 'ru']) {
        await signedIn(context, locale);
        await openDelivery(page, await delivery(`short-${locale}`, { n: 11, missing: 2 }));
        await closeWithoutPhoto(page);
        await expect(page.getByTestId('dock-slip')).toBeVisible();
        await page.waitForLoadState('networkidle');
        expectInSight(await sight(page), `${name}, ${locale}`);
        // What the receiver sees carries no money, and neither does the message.
        const slip = page.getByTestId('dock-slip');
        await expect(slip).not.toContainText('₪');
        expect(await slip.getByTestId('dock-slip-copy').getAttribute('data-slip-text')).not.toMatch(/₪/);
      }
    });
  }

  test('from its first frame: the slip is there with the closing screen and nothing moves afterwards', async ({ page }) => {
    const errors = collectPageErrors(page);
    const d = await delivery('frames', { n: 11, missing: 2 });
    await openDelivery(page, d);
    await page.getByTestId('close-receipt').tap();
    const frames = await watchFrames(page);
    const answer = page.waitForResponse((r) => r.url().includes('receiving.dockSlip') && r.ok());
    await page.getByTestId('close-nodoc').tap();
    await answer;
    await page.waitForLoadState('networkidle');
    const seen = await frames();
    expect(seen.length, 'frames of the closing screen were seen').toBeGreaterThan(5);
    expect(seen.every((f) => f.slip), 'no frame of the closing screen without its slip').toBe(true);
    expect([...new Set(seen.map((f) => f.tops))], 'every part keeps its place').toHaveLength(1);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  for (const name of ['phone', 'lying tablet'] as const) {
    test(`${name}, no signal: the slip is built from the count on this phone, and the server's answer moves nothing`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(SIZES[name]);
      const d = await delivery('offline', { n: 11, missing: 2 });
      await openDelivery(page, d);
      await context.setOffline(true);
      await closeWithoutPhoto(page);
      await expect(page.getByTestId('receipt-confirmed')).toHaveAttribute('data-queued', 'true');
      const slip = page.getByTestId('dock-slip');
      await expect(slip).toBeVisible();
      expectInSight(await sight(page), `${name}, no signal`);

      // The whole message, from the phone alone: the supplier's number, the order as the supplier knows it, what is missing.
      const text = (await slip.getByTestId('dock-slip-copy').getAttribute('data-slip-text'))!;
      expect(text).toContain('12-offline');
      expect(text).toContain(d.lines[0]!.name);
      expect(text).toContain('הוזמן 6 ק״ג, התקבל 4 ק״ג');
      expect(text).not.toMatch(/₪/);
      const send = slip.getByTestId('dock-slip-whatsapp');
      expect(await send.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/972\d+\?text=/);

      // The signal is back: the close goes up, the server's facts arrive, and the button is the same one in the same place.
      const before = await sight(page);
      const button = await send.elementHandle();
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect.poll(async () => (await recordOf(d.grId)).status, { timeout: 30_000 }).toBe('partial');
      await page.waitForLoadState('networkidle');
      expect(await button!.evaluate((n) => n.isConnected), 'a press under way lands where it was aimed').toBe(true);
      const after = await sight(page);
      expect([after.slipTop, after.sendTop, after.sendBottom]).toEqual([before.slipTop, before.sendTop, before.sendBottom]);
      expect(await slip.getByTestId('dock-slip-copy').getAttribute('data-slip-text'), 'the same message').toBe(text);
    });
  }

  test('nothing is missing: no slip, and the next delivery stays the filled button', async ({ page }) => {
    await openDelivery(page, await delivery('whole', { n: 3 }));
    await closeWithoutPhoto(page);
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('dock-slip')).toHaveCount(0);
    expect((await sight(page)).filled).toEqual(['confirmed-next']);
  });
});

test.describe('a clear photo closes the delivery by itself', () => {
  /** The close sheet, and the one press that opens the camera. */
  async function pressPhoto(page: Page) {
    await page.getByTestId('close-receipt').tap();
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
    await page.getByTestId('close-photo').tap();
    return chooser;
  }

  test('one press opens the camera in the same tap, a clear photo closes: one invoice, one reading', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectPageErrors(page);
    const camera = await watchCamera(page);
    const d = await delivery('photo', { missing: 2 });
    await openDelivery(page, d);
    const sent = countRequests(page);
    await (await pressPhoto(page)).setFiles(CLEAR);
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
    expect(await camera()).toEqual([{ inTap: true, capture: 'environment', accept: 'image/*' }]);
    await expect(page.getByTestId('confirmed-doc')).toContainText('צולם, נקרא ברקע');
    await expect.poll(async () => (await recordOf(d.grId)).status, { timeout: 30_000 }).toBe('partial');
    await page.waitForLoadState('networkidle');
    expect(sent, 'one picture, one invoice, one close').toEqual({ upload: 1, register: 1, close: 1 });
    const record = await recordOf(d.grId);
    expect(record.invoices).toHaveLength(1);
    expect(record.jobs).toHaveLength(1);
    expect((await storedPicture(page, record.invoices[0]!.url)).equals(CLEAR.buffer)).toBe(true);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('a double tap opens one camera', async ({ page }) => {
    const camera = await watchCamera(page);
    await openDelivery(page, await delivery('double'));
    await page.getByTestId('close-receipt').tap();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('close-photo').dblclick();
    await chooser;
    await page.waitForTimeout(300);
    expect(await camera()).toHaveLength(1);
  });

  test('whoever closes the camera without a photo stands on the photo step, with its other ways', async ({ page }) => {
    const d = await delivery('cancel');
    await openDelivery(page, d);
    await pressPhoto(page); // opened, and nothing chosen
    await expect(page.getByTestId('scan-capture')).toBeVisible();
    await expect(page.getByTestId('scan-upload-file')).toBeVisible();
    await expect(page.getByTestId('scan-no-invoice')).toBeVisible();
    expect((await recordOf(d.grId)).status).toBe('pending');
    // From there, as before: the camera again, and the same one photo closes. (A second tap right after the first
    // is a double tap; nobody has closed a camera that fast.)
    await page.waitForTimeout(900);
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
    await page.getByTestId('scan-capture').tap();
    await (await chooser).setFiles(CLEAR);
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
  });

  test('a dark photo stops and asks; used anyway, it closes', async ({ page }) => {
    test.setTimeout(120_000);
    const d = await delivery('dark');
    await openDelivery(page, d);
    const sent = countRequests(page);
    await (await pressPhoto(page)).setFiles(DARK);
    await expect(page.getByTestId('scan-quality')).toHaveText('התמונה כהה מדי — התקרבו לאור וצלמו שוב');
    await page.waitForTimeout(800);
    expect(sent, 'nothing went up').toEqual({ upload: 0, register: 0, close: 0 });
    expect((await recordOf(d.grId)).status).toBe('pending');
    await expect(page.getByTestId('receipt-confirmed')).toHaveCount(0);
    await page.getByTestId('scan-use-anyway').tap();
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
    expect((await recordOf(d.grId)).invoices).toHaveLength(1);
  });

  test('"not registered" stops and speaks, and the delivery stays open', async ({ page }) => {
    const d = await delivery('refused');
    await openDelivery(page, d);
    await page.route('**/api/trpc/receiving.registerInvoice**', (r) => r.abort('connectionreset'));
    await (await pressPhoto(page)).setFiles(CLEAR);
    await expect(page.getByTestId('register-failed')).toBeVisible({ timeout: 30_000 });
    expect((await recordOf(d.grId)).status).toBe('pending');
    await page.unroute('**/api/trpc/receiving.registerInvoice**');
    await page.getByTestId('register-retry').tap();
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
    expect((await recordOf(d.grId)).invoices).toHaveLength(1);
  });

  test('"צלמו שוב" on the next screen is true: one invoice with the second photo, read once more, and gone once it is read', async ({ page }) => {
    test.setTimeout(150_000);
    const camera = await watchCamera(page);
    const d = await delivery('retake', { missing: 2 });
    await openDelivery(page, d);
    await (await pressPhoto(page)).setFiles(CLEAR);
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await recordOf(d.grId)).status, { timeout: 30_000 }).toBe('partial');
    const [first] = (await recordOf(d.grId)).invoices;

    // The camera in the same tap; whoever closes it is still on the closing screen.
    const again = page.getByTestId('confirmed-retake');
    await expect(again).toHaveText('צלמו שוב');
    let chooser = page.waitForEvent('filechooser');
    await again.tap();
    await chooser;
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible();
    expect((await camera()).every((c) => c.inTap)).toBe(true);
    await page.waitForTimeout(900);
    chooser = page.waitForEvent('filechooser');
    await again.tap();
    await (await chooser).setFiles(SECOND);

    await expect.poll(async () => (await recordOf(d.grId)).invoices[0]?.url, { timeout: 30_000 }).not.toBe(first!.url);
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('confirmed-doc')).toContainText('צולם, נקרא ברקע');
    const record = await recordOf(d.grId);
    expect(record.invoices.map((i) => i.id), 'the same invoice').toEqual([first!.id]);
    expect((await storedPicture(page, record.invoices[0]!.url)).equals(SECOND.buffer)).toBe(true);
    expect(record.jobs, 'one new reading').toHaveLength(2);
    expect(record.status, 'the receipt stays closed').toBe('partial');

    // Once the photo is read, a new one would take the reading away: the link goes, the words say what is true.
    await read(first!.id);
    await expect(again).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId('confirmed-doc')).toContainText('צולם');
    await expect(page.getByTestId('confirmed-doc')).not.toContainText('נקרא ברקע');
  });

  test('the server says no to a second photo: the screen says so and the first photo stays', async ({ page }) => {
    test.setTimeout(120_000);
    const d = await delivery('no', { missing: 2 });
    await openDelivery(page, d);
    await (await pressPhoto(page)).setFiles(CLEAR);
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await recordOf(d.grId)).status, { timeout: 30_000 }).toBe('partial');
    const [first] = (await recordOf(d.grId)).invoices;
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('confirmed-retake').tap();
    await read(first!.id); // read while the second photo was being taken
    await (await chooser).setFiles(SECOND);
    await expect(page.getByTestId('confirmed-retake-refused')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible();
    await expect(page.getByTestId('confirmed-retake')).toHaveCount(0);
    expect((await recordOf(d.grId)).invoices).toEqual([expect.objectContaining({ id: first!.id, url: first!.url })]);
  });

  test('a photo kept on the phone is replaced before it is sent: one photo goes up', async ({ page, context }) => {
    test.setTimeout(150_000);
    const d = await delivery('kept', { missing: 2 });
    await openDelivery(page, d);
    await context.setOffline(true);
    await (await pressPhoto(page)).setFiles(CLEAR);
    await page.getByTestId('scan-process').tap();
    await expect(page.getByTestId('receipt-confirmed')).toHaveAttribute('data-queued', 'true', { timeout: 30_000 });
    await expect(page.getByTestId('confirmed-doc')).toContainText('צולם, ייקרא כשהחיבור יחזור');

    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('confirmed-retake').tap();
    await (await chooser).setFiles(SECOND);
    await page.getByTestId('scan-process').tap();
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });

    const sent = countRequests(page);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(async () => (await recordOf(d.grId)).invoices.length, { timeout: 60_000 }).toBe(1);
    await page.waitForLoadState('networkidle');
    expect(sent.upload, 'one photo goes up, not two').toBe(1);
    const record = await recordOf(d.grId);
    expect(record.invoices).toHaveLength(1);
    expect(record.status).toBe('partial');
    expect((await storedPicture(page, record.invoices[0]!.url)).equals(SECOND.buffer)).toBe(true);
  });
});

test.describe('on a desk', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  test('the same press opens the file dialog, a PDF is possible, and it closes', async ({ page }) => {
    const camera = await watchCamera(page);
    const d = await delivery('pdf');
    await openDelivery(page, d);
    await page.getByTestId('close-receipt').click();
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
    await page.getByTestId('close-photo').click();
    await (await chooser).setFiles({ name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n') });
    expect(await camera()).toEqual([{ inTap: true, capture: null, accept: 'image/*,application/pdf' }]);
    await expect(page.getByTestId('receipt-confirmed')).toBeVisible({ timeout: 30_000 });
    expect((await recordOf(d.grId)).invoices).toHaveLength(1);
  });
});

test.describe('the number pad', () => {
  test.use({ viewport: SIZES['lying tablet'] });

  test('is as wide as the list on a lying tablet', async ({ page }) => {
    await openDelivery(page, await delivery('pad', { counted: false }));
    const row = page.getByTestId('count-line').first();
    await row.getByTestId('count-edit').tap();
    const pad = row.getByTestId('dock-keypad');
    await expect(pad).toBeVisible();
    const width = (l: Locator) => l.evaluate((e) => Math.round(e.getBoundingClientRect().width));
    const list = await width(page.getByTestId('delivery-check'));
    const sheet = await width(page.locator('dialog[open]'));
    expect(sheet, `the window is ${sheet} px, the list ${list} px`).toBeLessThanOrEqual(list);
    // From 1 to 3 a thumb goes across the list, not across the tablet.
    const key = async (k: string) => (await pad.locator(`[data-key="${k}"]`).boundingBox())!;
    const [one, three] = [await key('1'), await key('3')];
    expect(Math.abs(one.x - three.x)).toBeLessThan(list * 0.75);
  });
});

test.describe('the photo comes first', () => {
  test.beforeAll(async () => setCountFirst(false));
  test.afterAll(async () => setCountFirst(true));

  test('a clear photo goes on to the reading by itself, and the way to the count is there in the first second', async ({ page }) => {
    test.setTimeout(120_000);
    const d = await delivery('first', { counted: false });
    await openDelivery(page, d);
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('scan-capture').tap();
    await (await chooser).setFiles(CLEAR);
    const reading = page.getByRole('heading', { name: 'קוראים את החשבונית' });
    await expect(reading).toBeVisible({ timeout: 30_000 });
    const goOn = page.getByTestId('skip-ocr-wait');
    await expect(goOn).toBeVisible({ timeout: 1_000 });
    await expect(goOn).toHaveText('המשיכו מול ההזמנה');
    await goOn.tap();
    await expect(page.getByTestId('delivery-check')).toBeVisible({ timeout: 1_500 });
    await expect(page.getByTestId('count-line')).toHaveCount(d.lines.length);
  });
});
