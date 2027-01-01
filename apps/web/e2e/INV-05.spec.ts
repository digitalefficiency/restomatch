import { constants, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql, expectShekelLeftOfDigits } from './helpers';
import { measureCopy } from './helpers/copyBudget';
import { evaluateDensity, formatFinding } from './ia/budget';
import { measureDensity } from './ia/meter';
import { he as apHe } from '../lib/i18n/messages/approvals/he';
import { he as invHe } from '../lib/i18n/messages/invoices/he';
import { decideEn, decideHe } from '../lib/i18n/messages/invoices/decide';
import { gapHe } from '../lib/i18n/messages/invoices/gap';
import { screenHe } from '../lib/i18n/messages/invoices/screen';

/**
 * INV-05 · deciding from the invoice screen (WORKPLAN INV-05, acceptance 1–11; SPEC §2.7, §4.5), on the seeded demo
 * restaurant: the owner's saved session, the other roles signed in once each with the seeded password (as INV-04 does).
 *
 * The spec's own invoices, tagged `INV05-…` and removed with their file, their claims and their page in `afterAll`. A
 * decision is pressed only on a gap of theirs: a demo gap is read (the copy numbers, a neighbour stepped to) and never
 * decided.
 *   INV05-ONE     one gap of the owner's that blocks payment (₪60.00) and a stored picture: most scenarios;
 *   INV05-ROLES   three gaps: the owner's (₪60.00), the manager's (₪20.00), and one routed to nobody (₪15.00);
 *   INV05-COPY    a possible duplicate, the bookkeeper's;
 *   INV05-CAP     a gap of ₪150.00 on an invoice of ₪118.00: the claim is not the gap;
 *   INV05-KINDS   what is not a plain claim: a gap already in a credit request, a gap only to review, a ₪0 twin the desk
 *                 hides, a gap the system closed;
 *   INV05-ARRIVAL an arrival with no order: paid as billed;
 *   INV05-PAGE    a page of the invoice still waits in the inbox;
 *   INV05-NEXT    one gap of the owner's and one of the manager's, blocking and a month old: the next gap of each.
 *
 * The desk's words are read from its message files. The screen's key `decideOnInvoice` is on by default; a test that
 * stores it `false` puts it back, and so does `afterAll`.
 */

const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PICTURE = join(dirname(fileURLToPath(import.meta.url)), 'INV-01', 'invoice.jpg');
const TAG = 'e2e-INV-05';
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

type Sql = ReturnType<typeof e2eSql>;
type Role = 'owner' | 'manager' | 'bookkeeper';
type Inv = 'ONE' | 'ROLES' | 'COPY' | 'CAP' | 'KINDS' | 'ARRIVAL' | 'PAGE' | 'NEXT';
type Gap =
  | 'one'
  | 'ofOwner'
  | 'ofManager'
  | 'ofNobody'
  | 'copy'
  | 'cap'
  | 'claimed'
  | 'review'
  | 'twin'
  | 'closed'
  | 'arrival'
  | 'page'
  | 'nextOfOwner'
  | 'nextOfManager';

/** How each gap stands before every test. `role` null: routed to nobody, which reads as the manager's. */
const FRESH: Record<Gap, { role: Role | null; delta: number; status?: 'accepted' }> = {
  one: { role: 'owner', delta: 60 },
  ofOwner: { role: 'owner', delta: 60 },
  ofManager: { role: 'manager', delta: 20 },
  ofNobody: { role: null, delta: 15 },
  copy: { role: 'bookkeeper', delta: 1180 },
  cap: { role: 'owner', delta: 150 },
  claimed: { role: 'owner', delta: 20 },
  review: { role: 'owner', delta: 12 },
  twin: { role: 'owner', delta: 0 },
  // The engine's own close: accepted with no time and no person, never a decision (packages/api/src/invoices/holding.ts).
  closed: { role: null, delta: 9, status: 'accepted' },
  arrival: { role: 'owner', delta: 500 },
  page: { role: 'owner', delta: 20 },
  nextOfOwner: { role: 'owner', delta: 60 },
  nextOfManager: { role: 'manager', delta: 20 },
};

interface Fixture {
  restaurant: string;
  supplier: string;
  inv: Record<Inv, string>;
  gap: Record<Gap, string>;
  /** `&month=N` for the register month of INV05-ONE ('' for the current month). */
  month: string;
  /** The inbox message whose pages the page question hangs on. */
  message: string;
  file: string[];
}
let fx: Fixture;

async function withDb<T>(run: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = e2eSql();
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

/** Everything the fixture made and what the decisions wrote, in the order of the foreign keys. */
async function cleanup(sql: Sql) {
  const invoices = sql`select id from invoices where invoice_number like 'INV05-%'`;
  const gaps = sql`select d.id from discrepancies d join match_runs m on m.id = d.match_run_id where m.invoice_id in (${invoices})`;
  await sql`delete from recovery_events where claim_id in (
    select id from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices}))`;
  await sql`delete from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices})`;
  await sql`delete from notifications_outbox where related_entity_id in (${gaps})`;
  await sql`delete from activity_events where entity_id in (${gaps})`;
  await sql`delete from audit_log where entity_id in (${gaps})`;
  await sql`delete from discrepancies where id in (${gaps})`;
  await sql`delete from match_runs where invoice_id in (${invoices})`;
  await sql`delete from ingest_channels where token_hint = 'inv05'`; // its messages and their pages go with it
  await sql`delete from invoice_lines where invoice_id in (${invoices})`;
  await sql`delete from invoices where invoice_number like 'INV05-%'`;
}

/** Stores `features.decideOnInvoice` on the demo restaurant; null takes it out, so its default (on) counts. */
async function storeKey(value: boolean | null): Promise<void> {
  await withDb(async (sql) => {
    const settings = sql`(case jsonb_typeof(settings) when 'object' then settings when 'string' then (settings #>> '{}')::jsonb else '{}'::jsonb end)`;
    const next =
      value === null
        ? sql`${settings} #- '{features,decideOnInvoice}'`
        : sql`jsonb_set(${settings}, '{features,decideOnInvoice}', to_jsonb(${value}::boolean), true)`;
    const [r] = await sql<{ stored: boolean | null }[]>`
      update restaurants set settings = ${next} where name = ${DEMO_RESTAURANT_NAME}
      returning settings -> 'features' -> 'decideOnInvoice' as stored`;
    expect(r!.stored ?? null, 'the stored key').toBe(value);
  });
}

test.use({ storageState: OWNER_STATE, viewport: DESK });

test.beforeAll(async () => {
  await storeKey(null);
  const base = test.info().project.use.baseURL!;
  await withDb(async (sql) => {
    await cleanup(sql); // a crashed run's leftovers
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const rid = r!.id;
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${rid} order by name limit 1`;

    // INV05-ONE's picture, in the dev-only local scan storage (as INV-01's spec does): a new file, never an existing one.
    const scan = `scan-inv05jpg-${randomBytes(4).toString('hex')}`;
    const dir = join(process.env.LOCAL_SCAN_DIR || join(tmpdir(), 'restomatch-scans'), rid);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(PICTURE, join(dir, `${scan}.jpg`), constants.COPYFILE_EXCL);
    writeFileSync(
      join(dir, `${scan}.json`),
      JSON.stringify({ scanId: scan, restaurantId: rid, mimeType: 'image/jpeg', ext: 'jpg', supplierName: null, createdAt: new Date().toISOString() }),
      { mode: 0o600, flag: 'wx' },
    );

    const invoice = async (name: Inv, o: { excl?: number; incl?: number; picture?: string } = {}) => {
      const [i] = await sql<{ id: string; off: number }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, total_incl_vat,
          status, source, raw_image_url)
        values (${rid}, ${sup!.id}, ${`INV05-${name}`}, now() - interval '3 days', now() + interval '20 days', ${o.excl ?? 1000},
          ${o.incl ?? 1180}, 'matched', ${o.picture ? 'photo' : 'manual'}, ${o.picture ?? null})
        returning id,
          ((extract(year from (invoice_date at time zone 'Asia/Jerusalem')) * 12 + extract(month from (invoice_date at time zone 'Asia/Jerusalem')))
            - (extract(year from (now() at time zone 'Asia/Jerusalem')) * 12 + extract(month from (now() at time zone 'Asia/Jerusalem'))))::int as off`;
      const [m] = await sql<{ id: string }[]>`
        insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
        values (${rid}, ${i!.id}, 'major', 0) returning id`;
      return { id: i!.id, run: m!.id, off: i!.off };
    };
    // Each gap starts its wait 1 ms after the one before it, so the order inside a level is the order made (INV-04).
    let made = 0;
    const gap = async (
      name: Gap,
      on: { id: string; run: string },
      type: string,
      severity: 'block' | 'warn' | 'info',
      o: { line?: [item: string, qty: number, unit: string, price: number]; exp?: number; act?: number; tol?: string; days?: number } = {},
    ) => {
      let line: string | null = null;
      if (o.line) {
        const [item, qty, unit, price] = o.line;
        const [l] = await sql<{ id: string }[]>`
          insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
          values (${on.id}, ${item}, ${qty}, ${unit}, ${price}, ${qty * price}) returning id`;
        line = l!.id;
      }
      const { role, delta, status } = FRESH[name];
      const [d] = await sql<{ id: string }[]>`
        insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value, tolerance_used,
          requires_role, resolution_status, invoice_line_id, rule_id, created_at)
        values (${on.run}, ${rid}, ${type}, ${severity}, ${delta}, ${o.exp ?? null}, ${o.act ?? null}, ${o.tol ?? null}, ${role},
          ${status ?? 'open'}, ${line}, ${TAG},
          now() - make_interval(days => ${o.days ?? 0}) + ${made++}::int * interval '1 millisecond')
        returning id`;
      return d!.id;
    };
    const PRICE = 'price: ±2% or ₪5';
    const QTY = 'billed quantity exceeds received quantity';

    const ONE = await invoice('ONE', { picture: `${base}/scans/${scan}/file` });
    const ROLES = await invoice('ROLES');
    const COPY = await invoice('COPY');
    const CAP = await invoice('CAP', { excl: 100, incl: 118 });
    const KINDS = await invoice('KINDS');
    const ARRIVAL = await invoice('ARRIVAL');
    const PAGE = await invoice('PAGE');
    const NEXT = await invoice('NEXT');
    const ids: Record<Gap, string> = {
      one: await gap('one', ONE, 'QTY_OVER', 'block', { line: ['גבינת פטה', 8, 'ק״ג', 20], exp: 5, act: 8, tol: QTY }),
      ofOwner: await gap('ofOwner', ROLES, 'QTY_OVER', 'block', { line: ['שמן זית', 8, 'ליטר', 20], exp: 5, act: 8, tol: QTY }),
      ofManager: await gap('ofManager', ROLES, 'PRICE_HIGHER', 'warn', { line: ['חלב 3%', 10, 'ליטר', 6], exp: 4, act: 6, tol: PRICE }),
      ofNobody: await gap('ofNobody', ROLES, 'PRICE_HIGHER', 'warn', { line: ['מלח גס', 10, 'ק״ג', 4.5], exp: 3, act: 4.5, tol: PRICE }),
      copy: await gap('copy', COPY, 'DUPLICATE_INVOICE', 'block'),
      cap: await gap('cap', CAP, 'PRICE_HIGHER', 'warn', { line: ['סוכר לבן', 10, 'יח׳', 25], exp: 10, act: 25, tol: PRICE }),
      claimed: await gap('claimed', KINDS, 'PRICE_HIGHER', 'warn', { line: ['קמח', 10, 'ק״ג', 6], exp: 4, act: 6, tol: PRICE }),
      review: await gap('review', KINDS, 'QTY_SHORT', 'info', { line: ['ביצים L', 2, 'תבנית', 12], exp: 3, act: 2 }),
      twin: await gap('twin', KINDS, 'QTY_SHORT', 'warn', { line: ['עגבניות', 5, 'ק״ג', 8], exp: 6, act: 5 }),
      closed: await gap('closed', KINDS, 'PRICE_HIGHER', 'info', { line: ['לימונים', 3, 'ק״ג', 8], exp: 5, act: 8, tol: PRICE }),
      arrival: await gap('arrival', ARRIVAL, 'UNORDERED_ARRIVAL', 'block'),
      page: await gap('page', PAGE, 'PRICE_HIGHER', 'warn', { line: ['בצל', 10, 'ק״ג', 6], exp: 4, act: 6, tol: PRICE }),
      nextOfOwner: await gap('nextOfOwner', NEXT, 'QTY_OVER', 'block', { line: ['יין אדום', 8, 'בקבוק', 20], exp: 5, act: 8, tol: QTY, days: 30 }),
      nextOfManager: await gap('nextOfManager', NEXT, 'PRICE_HIGHER', 'block', { line: ['סודה', 10, 'ארגז', 6], exp: 4, act: 6, tol: PRICE, days: 30 }),
    };
    // A page of the invoice that waits in the inbox (packages/api/src/documents/questions.ts), on a channel that is off.
    const mark = randomBytes(8).toString('hex');
    const [channel] = await sql<{ id: string }[]>`
      insert into ingest_channels (restaurant_id, kind, token_hash, token_hint, active)
      values (${rid}, 'whatsapp', ${`inv05-${mark}`}, 'inv05', false) returning id`;
    const [message] = await sql<{ id: string }[]>`
      insert into ingest_messages (restaurant_id, channel_id, kind, provider, provider_message_id, sender, sender_allowed, status)
      values (${rid}, ${channel!.id}, 'whatsapp', 'stub', ${`inv05-${mark}`}, '+972500000002', true, 'accepted') returning id`;
    fx = {
      restaurant: rid,
      supplier: sup!.id,
      inv: { ONE: ONE.id, ROLES: ROLES.id, COPY: COPY.id, CAP: CAP.id, KINDS: KINDS.id, ARRIVAL: ARRIVAL.id, PAGE: PAGE.id, NEXT: NEXT.id },
      gap: ids,
      month: ONE.off < 0 ? `&month=${ONE.off}` : '',
      message: message!.id,
      file: [join(dir, `${scan}.jpg`), join(dir, `${scan}.json`)],
    };
    await askAboutPage(sql, 'PAGE');
  });
});

/** A page of the invoice waits in the inbox: from now on the server refuses to decide its gaps (pull request 190). */
async function askAboutPage(sql: Sql, inv: Inv) {
  await sql`
    insert into ingest_documents (restaurant_id, message_id, invoice_id, status, error)
    values (${fx.restaurant}, ${fx.message}, ${fx.inv[inv]}, 'registered', 'page_other_invoice')`;
}

/** Every test finds every gap undecided, whatever the one before it decided. */
test.beforeEach(async ({ context }) => {
  await withDb(async (sql) => {
    const ids = Object.values(fx.gap);
    await sql`delete from recovery_events where claim_id in (select id from recovery_claims where discrepancy_id in ${sql(ids)})`;
    await sql`delete from recovery_claims where discrepancy_id in ${sql(ids)}`;
    await sql`delete from notifications_outbox where related_entity_id in ${sql(ids)}`;
    await sql`delete from activity_events where entity_id in ${sql(ids)}`;
    await sql`delete from audit_log where entity_id in ${sql(ids)}`;
    await sql`delete from ingest_documents where message_id = ${fx.message} and invoice_id <> ${fx.inv.PAGE}`;
    for (const [name, { role, delta, status }] of Object.entries(FRESH) as [Gap, (typeof FRESH)[Gap]][]) {
      await sql`
        update discrepancies set resolution_status = ${status ?? 'open'}, resolved_by = null, resolved_at = null, resolution_note = null,
          requires_role = ${role}, delta_amount = ${delta}
        where id = ${fx.gap[name]}`;
    }
    // Already in a credit request the supplier answered: it stays there after an undo.
    await sql`
      insert into recovery_claims (restaurant_id, discrepancy_id, supplier_id, invoice_id, amount_agorot, status, claimed_at)
      values (${fx.restaurant}, ${fx.gap.claimed}, ${fx.supplier}, ${fx.inv.KINDS}, 2000, 'acknowledged', now())`;
  });
  await setCookies(context);
});

test.afterAll(async () => {
  await storeKey(null);
  await withDb(cleanup);
  for (const f of fx?.file ?? []) rmSync(f, { force: true });
});

/* ───────────────────────────── helpers ───────────────────────────── */

async function setCookies(context: BrowserContext, lang: 'he' | 'en' = 'he') {
  const url = test.info().project.use.baseURL!;
  await context.addCookies([
    { name: 'rm_locale', value: lang, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
/** One sign-in per role for the file (the shared sign-in budget, e2e/helpers.ts); Auth.js's own endpoints. */
const states = new Map<string, StorageState>();
async function stateFor(browser: Browser, role: string): Promise<StorageState | string> {
  if (role === 'owner') return OWNER_STATE;
  const known = states.get(role);
  if (known) return known;
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL! });
  try {
    const page = await ctx.newPage();
    const csrf = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
    const res = await page.request.post('/api/auth/callback/credentials', {
      form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
      maxRedirects: 0,
    });
    expect(res.status(), `password sign-in for ${role}`).toBeLessThan(400);
    const state = await ctx.storageState();
    states.set(role, state);
    return state;
  } finally {
    await ctx.close();
  }
}

interface As {
  lang?: 'he' | 'en';
  viewport?: { width: number; height: number };
}
/** Runs `drive` on a fresh page of `role`: a phone's page has touch. Every role but the owner's desk goes through here. */
async function as(browser: Browser, role: string, { lang = 'he', viewport = DESK }: As, drive: (page: Page) => Promise<void>) {
  const touch = viewport.width < 1024;
  const ctx = await browser.newContext({
    baseURL: test.info().project.use.baseURL!,
    viewport,
    hasTouch: touch,
    isMobile: touch,
    storageState: await stateFor(browser, role),
  });
  try {
    await setCookies(ctx, lang);
    await drive(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

/** The invoice screen, hydrated and past its first paint (a phone's layout, also at a desk). With the scripts in the
 *  browser's cache React may draw the invoice itself while the server's copy still waits, hidden, further down the page:
 *  it goes a moment later, and only then is there one of everything. */
async function open(page: Page, inv: Inv, query = '') {
  await page.goto(`/dashboard/invoices/${fx.inv[inv]}${query}`);
  await ready(page);
}
async function ready(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="gap-actions"][data-slot="message"]');
        const layout = document.querySelector<HTMLElement>('[data-layout]')?.dataset.layout;
        const wide = window.matchMedia('(min-width: 1024px)').matches;
        const one = document.querySelectorAll('[data-testid="cockpit-title"]').length === 1;
        return one && el != null && Object.keys(el).some((k) => k.startsWith('__reactFiber')) && (layout === 'phone') === !wide;
      }),
    )
    .toBe(true);
  await page.waitForTimeout(400); // the dock takes no tap for its first 350 ms
}

type Slot = 'card' | 'dock' | 'dialog' | 'bar';
/** One of the places the screen acts on a gap. */
const at = (page: Page, slot: Slot, gap: Gap) =>
  page.locator(`[data-testid="gap-actions"][data-slot="${slot}"][data-gap="${fx.gap[gap]}"]`);
const cardOf = (page: Page, gap: Gap) => page.locator(`[data-gap-card="${fx.gap[gap]}"]`);
const claimIn = (root: Locator) => root.getByTestId('decide-approve');
const payIn = (root: Locator) => root.getByTestId('decide-reject');
const reasonIn = (root: Page | Locator, words: string) => root.locator('[data-reason-chip]', { hasText: words });
/** What scrolls at a desk, beside the document. */
const dataPane = (page: Page) => page.locator('[data-testid=invoice-frame] [data-testid=invoice-data-pane]');
/** The message about the last decision: one on the page, whoever draws it. */
const message = (page: Page) => page.getByTestId('approvals-undo');
const undo = (page: Page) => page.getByTestId('approvals-undo-button');

interface Call {
  path: string;
  input: unknown;
}
/** Every tRPC POST as `{path, input}`, in order (INV-04's recorder). */
function record(page: Page): Call[] {
  const calls: Call[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/trpc/')) return;
    const paths = decodeURIComponent(url.pathname.slice('/api/trpc/'.length)).split(',');
    let body: Record<string, { json?: unknown }> = {};
    try {
      body = JSON.parse(req.postData() ?? '{}') as typeof body;
    } catch {
      /* not a JSON batch */
    }
    paths.forEach((path, i) => calls.push({ path, input: body[String(i)]?.json }));
  });
  return calls;
}
const DECISION = /^approvals\.(approve|reject|escalate|decideMany|reopen|reopenMany)$/;
const decisions = (calls: Call[]) => calls.filter((c) => DECISION.test(c.path));
const DECISION_URL = /\/api\/trpc\/[^?]*approvals\.(approve|reject|escalate|decideMany|reopen|reopenMany)\b/;
/** A second, as a person takes one: a press that comes sooner on what was just drawn in the place of the last press, or
 *  on what the focus was moved to, is taken for the last one's echo (decide/presses.ts). */
const unhurried = (page: Page) => page.waitForTimeout(1_100);
/** Every press here on the decision's own controls is such a one: a script finds a button the moment it is drawn, and
 *  goes on in milliseconds. */
async function press(on: Locator, by: 'click' | 'tap' = 'click') {
  await expect(on).toBeVisible();
  await unhurried(on.page());
  await on[by]();
}

/** Do it and wait for the server's answer to a decision. */
async function answered(page: Page, act: () => Promise<unknown>) {
  const response = page.waitForResponse((r) => DECISION_URL.test(r.url()));
  await act();
  await response;
}

/** Holds the server's answers to one kind of decision back. Returns the way to let them go. */
async function hold(page: Page, procedure: 'approve' | 'reopen'): Promise<() => void> {
  let go!: () => void;
  const held = new Promise<void>((resolve) => (go = resolve));
  await page.route(`**/api/trpc/approvals.${procedure}**`, async (route) => {
    await held;
    await route.continue();
  });
  return go;
}

/** Somebody who claims and presses on and on because nothing seems to happen: for a second, and again from the very moment
 *  the answer draws `shown`, more than a second later. On a clock that stands (`openStill`): on a slow machine the first of
 *  these would come late enough after `shown` to be meant. */
async function impatient(page: Page, once: () => Promise<void>, shown: Locator) {
  const again = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await once();
      await page.clock.runFor(150);
    }
  };
  const answer = await hold(page, 'approve');
  await page.clock.runFor(1_100);
  await again(6);
  await page.clock.runFor(1_100);
  await expect(shown).toHaveCount(0);
  answer();
  await until(page, async () => (await shown.count()) === 1);
  await again(5);
}
/** One tap, where `on` stands now: what comes to stand there later is tapped too. */
async function tapAt(page: Page, on: Locator): Promise<() => Promise<void>> {
  const b = (await on.boundingBox())!;
  return () => page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
}

/** The screen's read for the next gap (WORKPLAN INV-05, slice 5): the whole queue, in one page of a hundred. */
const asksNextGap = (url: URL) =>
  url.pathname === '/api/trpc/approvals.myQueue' && (url.searchParams.get('input') ?? '').includes('{"scope":"all","limit":100}');

/**
 * The queue for the next gap, read before the decision and given at once after it: a loaded dev server takes seconds
 * over the demo's hundred gaps, and the screen lets the focus go on to the button for four of them. The same rows, or
 * those of `inv` alone, as when nothing waits on another invoice; the other tests leave the read to the server.
 */
async function queueAhead(page: Page, inv?: Inv) {
  const input = encodeURIComponent(JSON.stringify({ 0: { json: { scope: 'all', limit: 100, ...(inv ? { invoiceIds: [fx.inv[inv]] } : {}) } } }));
  const read = await page.request.get(`/api/trpc/approvals.myQueue?batch=1&input=${input}`);
  expect(read.ok()).toBe(true);
  const body = await read.text();
  await page.route(asksNextGap, (route) => route.fulfill({ contentType: 'application/json', body }));
}

const statusOf = (gap: Gap) =>
  withDb(async (sql) => {
    const [r] = await sql<{ s: string; r: string | null }[]>`
      select resolution_status as s, requires_role as r from discrepancies where id = ${fx.gap[gap]}`;
    return `${r!.s} ${r!.r}`;
  });
const expectStored = (gap: Gap, status: string) => expect.poll(() => statusOf(gap)).toBe(status);

/** Without the bidi isolates and marks, every space (NBSP included) as one (DS3-04): "₪60.00" reads '60.00 ₪' here, in
 *  the order it is written, and stands with the ₪ on its left (`expectShekelLeftOfDigits`). */
const plain = (text: string | null) =>
  (text ?? '')
    .replace(/[\u2066-\u2069\u200e\u200f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const wordsOf = async (l: Locator) => plain(await l.textContent());

/** What holds the focus, and whether a person sees it: inside the window and under nothing. */
const focus = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return 'body';
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 22));
    const name = el.dataset.testid ?? (el.hasAttribute('data-reason-chip') ? 'reason' : el.tagName.toLowerCase());
    return hit && el.contains(hit) ? name : `${name}, out of sight`;
  });
const expectFocus = (page: Page, on: string) => expect.poll(() => focus(page)).toBe(on);

/** axe's critical and serious findings, on the whole page or inside `within`. */
async function axe(page: Page, within?: string): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async (region) => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      { ...(region ? { include: [[region]] } : {}), exclude: [['nextjs-portal'], ['[data-testid=worker-status]']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } },
    );
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  }, within ?? null);
}

const notYours = (role: Role) => gapHe.notYours.full.replace('{role}', gapHe.role[role].the);
const inPlaceOf = (role: Role) => gapHe.decided.youInPlaceOf.replace('{role}', gapHe.role[role].the);

/* ───────────── 1, 2 · the desk's own request, from the queue's own row ───────────── */

/** One gap, pressed at the desk and then here. */
const SAME: { what: string; gap: Gap; inv: Inv; role: Role; press: (page: Page, root: Locator) => Promise<unknown>; sends: () => Call }[] = [
  {
    // The claim is what the row carries (₪118.00, the invoice), never the gap's ₪150.00.
    what: 'a capped claim',
    gap: 'cap',
    inv: 'CAP',
    role: 'owner',
    press: (_page, root) => press(claimIn(root)),
    sends: () => ({ path: 'approvals.approve', input: { discrepancyId: fx.gap.cap, expectedStatus: 'open', seenClaimAgorot: 11_800 } }),
  },
  {
    what: 'as billed, with its reason',
    gap: 'cap',
    inv: 'CAP',
    role: 'owner',
    press: async (page, root) => {
      await press(payIn(root));
      await press(reasonIn(page, apHe.reasons.negligible));
    },
    sends: () => ({ path: 'approvals.reject', input: { discrepancyId: fx.gap.cap, reason: apHe.reasons.negligible, reasonCode: 'negligible' } }),
  },
  {
    what: 'the pass-on',
    gap: 'ofManager',
    inv: 'ROLES',
    role: 'manager',
    press: async (page, root) => {
      await press(root.getByTestId('decide-escalate'));
      await page.getByRole('dialog').locator('textarea').fill('הספק ביקש לדבר עם הבעלים');
      await press(page.getByTestId('escalate-send'));
    },
    sends: () => ({ path: 'approvals.escalate', input: { discrepancyId: fx.gap.ofManager, note: 'הספק ביקש לדבר עם הבעלים' } }),
  },
];

for (const c of SAME) {
  test(`1 · the same gap sends the same request from the desk and from this screen: ${c.what}`, async ({ browser }) => {
    await as(browser, c.role, {}, async (page) => {
      const calls = record(page);
      await page.goto(`/dashboard/approvals?sel=${fx.gap[c.gap]}`);
      await expect(page.getByTestId('approval-evidence')).toHaveAttribute('data-id', fx.gap[c.gap]);
      const bar = page.getByTestId('decision-bar');
      await expect.poll(() => bar.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactFiber')))).toBe(true);
      await answered(page, () => c.press(page, bar));
      // Taken back, so the same gap is there for this screen.
      await answered(page, () => press(undo(page)));
      await expectStored(c.gap, `open ${FRESH[c.gap].role}`);

      await open(page, c.inv);
      await answered(page, () => c.press(page, at(page, 'card', c.gap)));
      const sent = decisions(calls).filter((d) => d.path !== 'approvals.reopen');
      expect(sent, 'once from each').toHaveLength(2);
      expect(sent[1], 'the desk’s request').toEqual(sent[0]);
      expect(sent[1]).toEqual(c.sends());
      await answered(page, () => press(undo(page)));
      await expectStored(c.gap, `open ${FRESH[c.gap].role}`);
    });
  });
}

test('2 · the ₪ of a claim is the queue row’s, not the gap’s; the desk’s sentence says why, and names the button', async ({ page }) => {
  await open(page, 'CAP');
  const card = at(page, 'card', 'cap');
  await expect(page.getByTestId('gap-amount')).toContainText('150.00');
  const claim = claimIn(card);
  await expect(claim).toHaveAccessibleName(/^בקשת זיכוי · .*118\.00/);
  await expect(claim).not.toContainText('150.00');
  const note = card.getByTestId('desk-claim-note');
  await expect(note).toContainText('118.00');
  await expect(note).toContainText('150.00');
  await expect(claim).toHaveAccessibleDescription(/118\.00.*150\.00/);
  // The line under the buttons says the claim's amount too.
  expect(await wordsOf(card.getByTestId('gap-effects'))).toContain('118.00 ₪ לפני מע״מ');
  expect(await expectShekelLeftOfDigits(page)).toEqual([]);
});

test('2 · a role that may not read the queue never gets the screen, and is never asked about it', async ({ browser }) => {
  for (const role of ['receiver', 'chef']) {
    await as(browser, role, {}, async (page) => {
      const asked: string[] = [];
      page.on('request', (r) => {
        if (/approvals\.myQueue/.test(decodeURIComponent(r.url()))) asked.push(r.url());
      });
      await page.goto(`/dashboard/invoices/${fx.inv.ONE}`);
      await page.waitForLoadState('networkidle');
      await expect(page.getByTestId('cockpit-title')).toHaveCount(0);
      await expect(page.getByTestId('decide-pair')).toHaveCount(0);
      expect(asked).toEqual([]);
    });
  }
});

/* ───────────── 4 · who may decide, and who reads the sentence ───────────── */

for (const viewer of ['owner', 'manager', 'bookkeeper'] as const) {
  test(`4 · ${viewer}: the buttons only on a gap they may decide, the note, the pass-on, the sentence`, async ({ browser }) => {
    /** `routing`: at whom the gap is (one routed to nobody is the manager's). */
    const gaps = [
      { gap: 'ofOwner', inv: 'ROLES', routing: 'owner' },
      { gap: 'ofManager', inv: 'ROLES', routing: 'manager' },
      { gap: 'ofNobody', inv: 'ROLES', routing: 'manager' },
      { gap: 'copy', inv: 'COPY', routing: 'bookkeeper' },
    ] as const;
    await as(browser, viewer, {}, async (page) => {
      let shown: Inv | null = null;
      for (const { gap, inv, routing } of gaps) {
        if (shown !== inv) await open(page, inv);
        shown = inv;
        const card = at(page, 'card', gap);
        const may = viewer === 'owner' || viewer === routing;
        await expect(card.getByTestId('decide-pair'), gap).toHaveCount(may ? 1 : 0);
        await expect(card.getByTestId('gap-readonly'), gap).toHaveCount(may ? 0 : 1);
        if (!may) await expect(card.getByTestId('gap-readonly')).toHaveText(notYours(routing));
        // The owner decides another role's gap too, and is told so; nobody passes on what is the owner's, nor the owner.
        await expect(card.getByTestId('gap-may-decide-too'), gap).toHaveCount(may && viewer !== routing ? 1 : 0);
        await expect(card.getByTestId('decide-escalate'), gap).toHaveCount(may && viewer !== 'owner' ? 1 : 0);
      }
      if (viewer === 'owner') await expect(at(page, 'card', 'copy').getByTestId('gap-may-decide-too')).toHaveText(gapHe.note.mayDecideToo);
    });
  });
}

test('4 · the manager passes a gap on: the sheet, the note, then the sentence and no button; "בטלו" brings it back', async ({ browser }) => {
  await as(browser, 'manager', {}, async (page) => {
    await open(page, 'ROLES');
    const card = at(page, 'card', 'ofManager');
    await press(card.getByTestId('decide-escalate'));
    const sheet = page.getByRole('dialog');
    await expect(sheet).toContainText(apHe.desk.escalateDescriptionNoQueue);
    // Closed without sending: the focus is back on its button.
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expectFocus(page, 'decide-escalate');
    await press(card.getByTestId('decide-escalate'));
    await sheet.locator('textarea').fill('הספק טוען שהמשקל נמדד אחרי הניקוי');
    await answered(page, () => press(page.getByTestId('escalate-send')));
    await expect(card.getByTestId('gap-readonly')).toHaveText(notYours('owner'));
    await expect(card.getByRole('button')).toHaveCount(0);
    await expectStored('ofManager', 'escalated owner');
    await expectFocus(page, 'gap-card');
    await answered(page, () => press(undo(page)));
    await expect(card.getByTestId('decide-pair')).toBeVisible();
    await expectStored('ofManager', 'open manager');
    // Passed on again and left so: the owner decides it here, and reads what the manager wrote.
    await press(card.getByTestId('decide-escalate'));
    await sheet.locator('textarea').fill('הספק טוען שהמשקל נמדד אחרי הניקוי');
    await answered(page, () => press(page.getByTestId('escalate-send')));
    await expectStored('ofManager', 'escalated owner');
  });
  await as(browser, 'owner', {}, async (page) => {
    await open(page, 'ROLES');
    await expect(at(page, 'card', 'ofManager').getByTestId('gap-passed-on-note')).toContainText('הספק טוען שהמשקל נמדד אחרי הניקוי');
    await expect(at(page, 'card', 'ofManager').getByTestId('decide-pair')).toBeVisible();
    // Theirs now: not somebody else's gap they may decide too.
    await expect(at(page, 'card', 'ofManager').getByTestId('gap-may-decide-too')).toHaveCount(0);
  });
});

/* ───────────── 5 · "שלמו כפי שחויב" asks why, with the desk's reasons ───────────── */

test('5 · the reasons are the desk’s for the gap’s kind; Escape goes back to the button; "אחר" waits for words and keeps them', async ({ page }) => {
  const reasons = (root: Page | Locator) => root.locator('[data-reason-chip]').allTextContents();
  await page.goto(`/dashboard/approvals?sel=${fx.gap.one}`);
  await expect(page.getByTestId('approval-evidence')).toHaveAttribute('data-id', fx.gap.one);
  await expect(async () => {
    await payIn(page.getByTestId('decision-bar')).click();
    await expect(page.getByTestId('waive-reasons')).toBeVisible({ timeout: 1_000 });
  }).toPass();
  const desk = await reasons(page);
  expect(desk.at(-1)).toBe(apHe.reasons.other);

  const calls = record(page);
  await open(page, 'ONE');
  const card = at(page, 'card', 'one');
  await payIn(card).focus();
  await page.keyboard.press('Enter');
  const question = card.getByTestId('waive-reasons');
  await expect(question).toContainText(apHe.reasons.title);
  expect(await reasons(question)).toEqual(desk);
  await expect(card.getByTestId('decide-pair')).toHaveCount(0);
  await expectFocus(page, 'reason');
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expectFocus(page, 'decide-reject');

  // With the focus elsewhere too.
  await press(payIn(card));
  await page.getByTestId('cockpit-title').click();
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expectFocus(page, 'decide-reject');

  // "אחר" alone decides nothing.
  await press(payIn(card));
  await press(reasonIn(question, apHe.reasons.other));
  const words = question.getByRole('textbox');
  await expect(words).toBeFocused();
  const confirm = question.getByRole('button', { name: apHe.reasons.otherConfirm });
  await expect(confirm).toBeDisabled();
  await words.fill('סוכם בטלפון');
  // The pinned amount's button goes back to the words, as they were typed.
  await dataPane(page).evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
  await press(at(page, 'bar', 'one').getByTestId('gap-bar-button'));
  await expect(words).toBeFocused();
  await expect(words).toBeInViewport({ ratio: 1 });
  await expect(words).toHaveValue('סוכם בטלפון');
  expect(decisions(calls)).toEqual([]);
  await answered(page, () => press(confirm));
  expect(decisions(calls)).toEqual([
    { path: 'approvals.reject', input: { discrepancyId: fx.gap.one, reason: 'סוכם בטלפון', reasonCode: 'other' } },
  ]);
  // The card says how it ended, with the words as they were typed.
  await expect(cardOf(page, 'one').getByTestId('gap-decided')).toContainText('סוכם בטלפון');
});

/* ───────────── 6 · what is not a plain claim ───────────── */

test('6 · already claimed: no ₪; only to review: one button; a ₪0 twin, a gap the system closed, an arrival, an open page: no claim', async ({ page }) => {
  const calls = record(page);
  await open(page, 'KINDS');
  const claimed = at(page, 'card', 'claimed');
  await expect(claimIn(claimed)).toHaveText(apHe.decision.approveClaimed);
  await expect(claimed.getByTestId('gap-effects')).toHaveCount(0);
  const review = at(page, 'card', 'review');
  await expect(review.getByRole('button')).toHaveText([apHe.decision.reviewed]);
  await expect(review.getByTestId('gap-effects')).toHaveCount(0);
  for (const gap of ['twin', 'closed'] as const) await expect(at(page, 'card', gap).getByRole('button'), gap).toHaveCount(0);
  await expect(cardOf(page, 'twin')).toHaveCount(0);

  await answered(page, () => press(claimIn(claimed)));
  await expect(cardOf(page, 'claimed').getByTestId('gap-decided')).toBeVisible();
  await answered(page, () => press(review.getByTestId('decide-review')));
  await expect(cardOf(page, 'review').getByTestId('gap-decided')).toContainText(gapHe.result.reviewed);
  expect(decisions(calls)).toEqual([
    { path: 'approvals.approve', input: { discrepancyId: fx.gap.claimed, expectedStatus: 'open', seenClaimAgorot: 0 } },
    { path: 'approvals.reject', input: { discrepancyId: fx.gap.review, reason: apHe.decision.reviewed, reasonCode: 'reviewed' } },
  ]);

  // An invoice without an order is paid as billed (owner 01.01.2027): one button, no claim.
  await open(page, 'ARRIVAL');
  await expect(at(page, 'card', 'arrival').getByTestId('decide-reject')).toHaveText(apHe.decision.reject);
  await expect(at(page, 'card', 'arrival').getByTestId('decide-approve')).toHaveCount(0);
  // INV-01's own link to the page that waits.
  await open(page, 'PAGE');
  await expect(page.getByTestId('invoice-page-question')).toBeVisible();
  await expect(at(page, 'card', 'page').getByTestId('gap-page-question')).toBeVisible();
  await expect(page.getByTestId('decide-pair')).toHaveCount(0);
});

/* ───────────── 7 · after a decision ───────────── */

test('7 · a claim: the result, who and when, the next gap, the state word, the payment; the desk has it too; "בטלו" brings all back', async ({ page, context }) => {
  const errors = collectPageErrors(page);
  await queueAhead(page);
  // The desk in another tab: opened first, since a page the dev server compiles for seconds would outlast the message.
  const desk = await context.newPage();
  const onDesk = desk.locator(`[data-testid="approval-row"][data-id="${fx.gap.one}"]`);
  await desk.goto(`/dashboard/approvals?invoice=${fx.inv.ONE}`);
  await expect(onDesk).toHaveCount(1);
  await page.bringToFront();
  await open(page, 'ONE', '?from=approvals');
  const state = page.getByTestId('invoice-state');
  const payment = page.getByTestId('invoice-payment-status');
  await expect(state).toHaveText(invHe.state.flagged_open);
  await expect(payment).toHaveAttribute('data-status', 'held');
  await answered(page, () => press(claimIn(at(page, 'card', 'one'))));

  const decided = cardOf(page, 'one').getByTestId('gap-decided');
  const checkDecided = async () => {
    await expect(decided).toContainText(gapHe.result.credit);
    // dd.MM.yyyy · HH:mm · the role; the amount with its basis.
    expect(await wordsOf(decided)).toMatch(new RegExp(`\\d{2}\\.\\d{2}\\.\\d{4} · \\d{2}:\\d{2} · ${gapHe.role.owner.bare}`));
    expect(await wordsOf(decided)).toContain('60.00 ₪ לפני מע״מ');
    await expect(state).toHaveText(invHe.state.claim_open);
    await expect(payment).toHaveAttribute('data-status', 'payable');
    expect(await wordsOf(page.getByTestId('invoice-history-item').first())).toContain('60.00 ₪ לפני מע״מ');
    await expect(at(page, 'card', 'one').getByRole('button')).toHaveText([decideHe.actions.nextMine]);
    await expect(page.getByTestId('decide-pair')).toHaveCount(0);
  };
  await checkDecided();
  await expectFocus(page, 'next-gap');
  // Tab: "בטלו", then on from the card's place; the message is spoken once for the tab, and names the gap's end.
  await expect(message(page)).toContainText(apHe.decision.approved);
  await page.keyboard.press('Tab');
  await expectFocus(page, 'approvals-undo-button');
  await page.keyboard.press('Shift+Tab');
  await expectFocus(page, 'next-gap');

  // At the desk the gap is no longer there.
  await desk.reload();
  await expect(desk.getByTestId('approvals-summary-line')).toHaveText(apHe.desk.head.empty);

  await answered(page, () => press(undo(page)));
  await expect(claimIn(at(page, 'card', 'one'))).toBeVisible();
  await expect(message(page)).toHaveCount(0);
  await expect(page.getByTestId('invoice-announcer')).toHaveText(apHe.undo.undoneNoQueue);
  await expect(state).toHaveText(invHe.state.flagged_open);
  await expect(payment).toHaveAttribute('data-status', 'held');
  await expectStored('one', 'open owner');
  await expectFocus(page, 'decide-approve');
  await desk.reload();
  await expect(onDesk).toHaveCount(1);
  await desk.close();

  // Decided again and read again from the server: the same card.
  await answered(page, () => press(claimIn(at(page, 'card', 'one'))));
  await checkDecided();
  await page.reload();
  await ready(page);
  await checkDecided();
  expect(errors).toEqual([]);
});

test('7 · the owner pays the manager’s gap as billed: the reason on the card, "במקום הניהול"; the bookkeeper’s last gap leaves no button', async ({ page, browser }) => {
  await open(page, 'ROLES');
  const card = at(page, 'card', 'ofManager');
  await press(payIn(card));
  await answered(page, () => press(reasonIn(card, apHe.reasons.price_agreed)));
  const decided = cardOf(page, 'ofManager').getByTestId('gap-decided');
  await expect(decided).toContainText(gapHe.result.asBilled);
  await expect(decided).toContainText(apHe.reasons.price_agreed);
  expect(await wordsOf(message(page))).toContain(inPlaceOf('manager'));
  await expectStored('ofManager', 'rejected manager');
  // Their own first, the one that blocks payment and has waited the longest: on another invoice.
  await expect(cardOf(page, 'ofManager').getByTestId('next-gap')).toHaveText(decideHe.actions.nextMine);
  // The other two of the invoice are still open: the screen goes on speaking for the first of them.
  await expect(at(page, 'card', 'ofOwner').getByTestId('decide-pair')).toBeVisible();
  await expect(at(page, 'card', 'ofNobody').getByTestId('decide-pair')).toBeVisible();

  await as(browser, 'bookkeeper', {}, async (bk) => {
    await open(bk, 'COPY');
    const pair = at(bk, 'card', 'copy').getByTestId('decide-pair').getByRole('button');
    await expect(pair).toHaveText([apHe.decision.duplicateApprove, apHe.decision.duplicateReject]);
    const queue = bk.waitForResponse((r) => asksNextGap(new URL(r.url())));
    await answered(bk, () => press(pair.first()));
    await expect(cardOf(bk, 'copy').getByTestId('gap-decided')).toContainText(gapHe.result.duplicateHeld);
    await (await queue).finished();
    await bk.waitForTimeout(500);
    await expect(bk.getByTestId('next-gap')).toHaveCount(0);
    await expectFocus(bk, 'gap-card');
  });
});

test('7 · the button to the next gap: not taken by a gap that was refused, on the last one decided, back again after "בטלו"', async ({ page }) => {
  await queueAhead(page);
  await open(page, 'ROLES');
  const nextOn = (gap: Gap) => cardOf(page, gap).getByTestId('next-gap');
  const claim = claimIn(at(page, 'card', 'ofManager'));
  await answered(page, () => press(claimIn(at(page, 'card', 'ofOwner'))));
  await expect(nextOn('ofOwner')).toBeVisible();

  await withDb((sql) => sql`update discrepancies set delta_amount = 15 where id = ${fx.gap.ofManager}`);
  await answered(page, () => press(claim));
  await expect(claim).toContainText('15.00');
  await expect(nextOn('ofOwner')).toBeVisible();

  await answered(page, () => press(claim));
  await expect(nextOn('ofManager')).toBeVisible();
  await expect(page.getByTestId('next-gap')).toHaveCount(1);
  await answered(page, () => press(undo(page)));
  await expect(claim).toBeVisible();
  await expect(nextOn('ofOwner')).toBeVisible();
});

test('7 · the next gap on this same invoice: the button says whose it is, and goes to its card with nothing sent', async ({ page }) => {
  await queueAhead(page, 'ROLES');
  const calls = record(page);
  await open(page, 'ROLES');
  const url = page.url();
  await answered(page, () => press(claimIn(at(page, 'card', 'ofOwner'))));
  // The queue was read before the decision and still has that gap: it is not offered again.
  const next = cardOf(page, 'ofOwner').getByTestId('next-gap');
  await expect(next).toHaveText(decideHe.actions.nextAt.replace('{role}', gapHe.role.manager.the));
  await press(next);
  await expect(cardOf(page, 'ofManager')).toBeFocused();
  await expectFocus(page, 'gap-card');
  expect(page.url()).toBe(url);
  expect(decisions(calls)).toHaveLength(1);
  expect(await statusOf('ofManager')).toBe('open manager');
});

/* ───────────── 3 · the undo: ten seconds, one place, over a move ───────────── */

test('3 · the message goes along with "]", "[" and the button to the next gap, its time running on; "בטלו" there takes the gap back', async ({ page }) => {
  const calls = record(page);
  await open(page, 'ONE', `?from=register${fx.month}`);
  await expect(page.getByTestId('invoice-place')).toBeVisible();
  const title = page.getByTestId('cockpit-title');
  const own = (await title.textContent()) ?? '';
  const left = async () => Number(await message(page).getAttribute('data-undo-left-ms'));
  /** One step, once the screen knows its neighbours. */
  const step = async (k: ']' | '[') => {
    await expect(page.getByTestId(k === ']' ? 'invoice-next' : 'invoice-prev')).toBeEnabled();
    await page.keyboard.press(k === ']' ? 'BracketRight' : 'BracketLeft');
    await expect(title).not.toHaveText(own);
  };
  // A step first: a route the dev server compiles for seconds would outlast the message.
  await page.locator('h1').click();
  await step(']');

  for (const key of [']', '['] as const) {
    await open(page, 'ONE', `?from=register${fx.month}`);
    await answered(page, () => press(claimIn(at(page, 'card', 'one'))));
    await expect(cardOf(page, 'one').getByTestId('gap-decided')).toBeVisible();
    const before = await left();
    await step(key);
    await expect(message(page)).toHaveCount(1);
    const after = await left();
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThanOrEqual(before);
    // Taken back from the other invoice's screen.
    await answered(page, () => press(undo(page)));
    await expectStored('one', 'open owner');
    await expect(message(page)).toHaveCount(0);
    await expect.poll(() => focus(page)).not.toBe('body');
  }

  // The button to the next gap: its invoice, the origin kept, the list's month left behind.
  await open(page, 'ONE', `?from=register${fx.month}`);
  await answered(page, () => press(claimIn(at(page, 'card', 'one'))));
  await expect(page.getByTestId('next-gap')).toHaveText(decideHe.actions.nextMine);
  const shown = await left();
  await press(page.getByTestId('next-gap'));
  await expect(page).toHaveURL(new RegExp(`/dashboard/invoices/${fx.inv.NEXT}\\?from=register$`));
  await expect(claimIn(at(page, 'card', 'nextOfOwner'))).toBeVisible();
  expect(await left()).toBeLessThanOrEqual(shown);
  await answered(page, () => press(undo(page)));
  await expectStored('one', 'open owner');
  expect(decisions(calls).map((c) => c.path)).toEqual([1, 2, 3].flatMap(() => ['approvals.approve', 'approvals.reopen']));
  expect(await statusOf('nextOfOwner'), 'the next gap was only shown').toBe('open owner');
});

test('3 · "]" waits for a decision on its way, twelve seconds at most, and does nothing behind the pass-on sheet', async ({ page, browser }) => {
  const steps = `?from=register${fx.month}`;
  const title = (on: Page) => on.getByTestId('cockpit-title');
  const answer = await hold(page, 'approve');
  await open(page, 'ONE', steps);
  await expect(page.getByTestId('invoice-next')).toBeEnabled();
  const own = (await title(page).textContent())!;
  await press(claimIn(at(page, 'card', 'one')));
  await page.keyboard.press('BracketRight');
  await page.waitForTimeout(700);
  await expect(title(page)).toHaveText(own);
  await page.waitForTimeout(12_000);
  await page.keyboard.press('BracketRight');
  await expect(title(page)).not.toHaveText(own);
  // Answered after all: said where the person is now. It is too late for "בטלו", which counts from the press.
  await answered(page, async () => answer());
  await expect(page.getByTestId('invoice-announcer')).toContainText(apHe.decision.approved);
  await expect(undo(page)).toHaveCount(0);
  await expectStored('one', 'accepted owner');

  await as(browser, 'manager', {}, async (mg) => {
    await open(mg, 'ROLES', steps);
    await expect(mg.getByTestId('invoice-next')).toBeEnabled();
    const roles = (await title(mg).textContent())!;
    await press(at(mg, 'card', 'ofManager').getByTestId('decide-escalate'));
    const note = mg.getByRole('dialog').locator('textarea');
    await note.fill('הספק ביקש לדבר עם הבעלים');
    await mg.getByTestId('escalate-send').focus();
    await mg.keyboard.press('BracketRight');
    await mg.waitForTimeout(700);
    await expect(title(mg)).toHaveText(roles);
    await expect(note).toHaveValue('הספק ביקש לדבר עם הבעלים');
  });
});

/** On a paused clock nothing the screen asks for leaves by itself (the batch link waits in a timer): 1 ms at a time. */
const until = (page: Page, ok: () => Promise<boolean> | boolean) =>
  expect
    .poll(
      async () => {
        await page.clock.runFor(1);
        return ok();
      },
      { intervals: [50] },
    )
    .toBe(true);
/** The invoice, on a clock that stands from then on. */
async function openStill(page: Page, inv: Inv) {
  const t0 = Date.now();
  await page.clock.install({ time: t0 });
  await open(page, inv);
  await page.clock.pauseAt(t0 + 60_000);
}
/** What the screen reads after a decision draws the card's result and its button to the next gap. On a paused clock that
 *  is this very moment too, whenever the server answers, so a second is counted from there. */
const readAgain = (page: Page, gap: Gap) =>
  until(page, async () => (await cardOf(page, gap).getByTestId('gap-decided').count()) === 1 && (await cardOf(page, gap).getByTestId('next-gap').count()) === 1);

test('3 · ten seconds, held under the pointer, and never past twelve', async ({ page }) => {
  const shown = async () => (await message(page).count()) === 1;
  const calls = record(page);
  const t0 = Date.now();
  await page.clock.install({ time: t0 });
  await open(page, 'ONE');
  await page.clock.pauseAt(t0 + 60_000);
  const claim = claimIn(at(page, 'card', 'one'));

  await claim.click();
  await until(page, shown);
  await page.clock.runFor(9_000);
  await expect(message(page)).toHaveAttribute('data-undo-state', 'running');
  await page.clock.runFor(1_500);
  await expect(message(page)).toHaveCount(0);
  await until(page, async () => (await cardOf(page, 'one').getByTestId('gap-decided').count()) === 1);

  // Another one, held by the pointer: it still ends at twelve.
  await page.clock.resume();
  await open(page, 'ROLES');
  const t1 = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(t1 + 5_000);
  await claimIn(at(page, 'card', 'ofOwner')).click();
  await until(page, shown);
  await message(page).hover();
  await expect(message(page)).toHaveAttribute('data-undo-state', 'paused');
  await page.clock.runFor(11_000);
  await expect(undo(page)).toBeVisible();
  await page.clock.runFor(1_500);
  await expect(message(page)).toHaveCount(0);
  expect(decisions(calls).map((c) => c.path)).toEqual(['approvals.approve', 'approvals.approve']);
});

for (const [name, viewport] of [['by keyboard at a desk', DESK], ['by touch on a phone', PHONE]] as const) {
  test(`3 · "בטלו" answered when the person is at another gap’s reasons by then, ${name}: they stay there, and the next press is that gap’s`, async ({ browser }) => {
    await as(browser, 'owner', { viewport }, async (page) => {
      const phone = viewport === PHONE;
      const slot = phone ? 'dock' : 'card';
      const go = async (on: Locator) => {
        if (phone) return press(on, 'tap');
        await expect(on).toBeVisible();
        await on.focus();
        await unhurried(page);
        await page.keyboard.press('Enter');
      };
      const calls = record(page);
      await open(page, 'ROLES');
      await answered(page, () => go(claimIn(at(page, slot, 'ofOwner'))));
      await expect(cardOf(page, 'ofOwner').getByTestId('gap-decided')).toBeVisible();

      const answer = await hold(page, 'reopen');
      await go(undo(page));
      // "בטלו" takes no focus while it is on its way: the gap's card has it, in sight or further up.
      await expect.poll(() => focus(page)).toMatch(/^gap-card/);
      await go(payIn(at(page, slot, 'ofManager')));
      const reason = reasonIn(at(page, 'card', 'ofManager'), apHe.reasons.price_agreed);
      await expect(reason).toBeFocused();
      const was = (await reason.boundingBox())!;
      await unhurried(page);
      await answered(page, async () => answer());
      await expect(page.getByTestId('invoice-announcer')).toHaveText(apHe.undo.undoneNoQueue);
      await expect(claimIn(at(page, 'card', 'ofOwner'))).toHaveCount(1); // open again, and drawn so
      expect(Math.abs((await reason.boundingBox())!.y - was.y)).toBeLessThanOrEqual(1);

      await answered(page, () =>
        phone ? page.touchscreen.tap(was.x + was.width / 2, was.y + was.height / 2) : page.keyboard.press('Enter'),
      );
      await expectStored('ofManager', 'rejected manager');
      expect(await statusOf('ofOwner')).toBe('open owner');
      expect(decisions(calls).slice(2)).toEqual([
        { path: 'approvals.reject', input: { discrepancyId: fx.gap.ofManager, reason: apHe.reasons.price_agreed, reasonCode: 'price_agreed' } },
      ]);
    });
  });
}

for (const reached of [false, true]) {
  test(`3 · no answer to "בטלו", which ${reached ? 'the server took all the same: that is said' : 'reached nobody: it is never called undone'}`, async ({ page }) => {
    await open(page, 'ONE');
    // The read after the decision failed as well: the card still stands as it did before it.
    const reads = (url: URL) => url.pathname.includes('/invoices.detail');
    await page.route(reads, (route) => route.abort('internetdisconnected'));
    await answered(page, () => press(claimIn(at(page, 'card', 'one'))));
    await page.route('**/api/trpc/approvals.reopen**', async (route) => {
      if (reached) {
        await route.fetch();
        await page.unroute(reads);
      }
      await route.abort('internetdisconnected');
    });
    await press(undo(page));
    const said = page.getByTestId('invoice-announcer');
    const words = reached ? apHe.undo.undoneNoQueue : apHe.undo.failed;
    await expect(said).toHaveText(words);
    await page.waitForTimeout(1_000);
    await expect(said).toHaveText(words);
    expect(await statusOf('one')).toBe(reached ? 'open owner' : 'accepted owner');
    // With no read at all the card is not left empty: it has the screen's own way to the desk.
    await expect(reached ? claimIn(at(page, 'card', 'one')) : cardOf(page, 'one').getByTestId('cockpit-decide')).toBeVisible();
  });
}

/* ───────────── 8 · a refusal ───────────── */

const REFUSED: {
  name: string;
  role: Role;
  inv: Inv;
  gap: Gap;
  /** What changed under the open screen. */
  meanwhile: ((sql: Sql) => Promise<unknown>) | 'offline';
  says: RegExp;
  /** The card's first button after it, or null when there is no decision left to press. */
  then: RegExp | null;
  /** The phone's dock speaks for the screen's current gap, another one of this invoice: pressed in its card there too. */
  inCard?: true;
}[] = [
  {
    name: 'the amount changed',
    role: 'owner',
    inv: 'ONE',
    gap: 'one',
    meanwhile: (sql) => sql`update discrepancies set delta_amount = 45 where id = ${fx.gap.one}`,
    says: /הסכום לבקשת הזיכוי השתנה ל־45\.00 ₪ לפני מע״מ, בדקו ואשרו שוב/,
    then: /45\.00/,
  },
  {
    name: 'passed to the owner meanwhile',
    role: 'owner',
    inv: 'ROLES',
    gap: 'ofManager',
    meanwhile: (sql) => sql`update discrepancies set resolution_status = 'escalated', requires_role = 'owner' where id = ${fx.gap.ofManager}`,
    says: new RegExp(apHe.desk.escalatedToYou),
    then: /20\.00/,
    inCard: true,
  },
  {
    name: 'decided elsewhere',
    role: 'owner',
    inv: 'ONE',
    gap: 'one',
    meanwhile: async (sql) => {
      await sql`update discrepancies set resolution_status = 'rejected', resolved_by = null, resolved_at = now(), resolution_note = 'x' where id = ${fx.gap.one}`;
      await sql`
        insert into audit_log (restaurant_id, user_id, action, entity_type, entity_id, after)
        values (${fx.restaurant}, null, 'discrepancy.rejected', 'discrepancy', ${fx.gap.one}, ${sql.json({ status: 'rejected', role: 'manager' })})`;
    },
    says: /כבר הוחלט ע״י הניהול · .* · שולם כפי שחויב/,
    then: new RegExp(decideHe.actions.nextMine),
  },
  {
    name: 'no longer theirs to decide',
    role: 'manager',
    inv: 'ROLES',
    gap: 'ofManager',
    meanwhile: (sql) => sql`update discrepancies set requires_role = 'owner' where id = ${fx.gap.ofManager}`,
    says: new RegExp(apHe.card.forbidden.replace('.', '\\.')),
    then: /20\.00/,
  },
  {
    name: 'a page of the invoice waits',
    role: 'owner',
    inv: 'ONE',
    gap: 'one',
    meanwhile: (sql) => askAboutPage(sql, 'ONE'),
    says: new RegExp(apHe.card.pageQuestionBody),
    then: null,
  },
  {
    name: 'no network',
    role: 'owner',
    inv: 'ONE',
    gap: 'one',
    meanwhile: 'offline',
    says: new RegExp(apHe.card.error.replaceAll('.', '\\.')),
    then: new RegExp(apHe.card.retry),
  },
];

for (const c of REFUSED) {
  test(`8 · refused, ${c.name}: the desk’s words at once and in sight, the screen as it was; in the card at 1440 and ${c.inCard ? '' : 'from the dock '}at 390`, async ({ browser }) => {
    for (const viewport of [DESK, PHONE]) {
      const phone = viewport === PHONE;
      if (phone) {
        // The same again on a phone, from the start.
        await withDb(async (sql) => {
          await sql`delete from audit_log where entity_id = ${fx.gap[c.gap]}`;
          await sql`delete from ingest_documents where message_id = ${fx.message} and invoice_id <> ${fx.inv.PAGE}`;
          await sql`
            update discrepancies set resolution_status = 'open', resolved_at = null, resolution_note = null,
              requires_role = ${FRESH[c.gap].role}, delta_amount = ${FRESH[c.gap].delta}
            where id = ${fx.gap[c.gap]}`;
        });
      }
      await as(browser, c.role, { viewport }, async (page) => {
        await open(page, c.inv);
        const card = cardOf(page, c.gap);
        const docked = phone && !c.inCard;
        await expect(at(page, 'dock', c.gap)).toHaveCount(docked ? 1 : 0);
        if (docked) {
          // Scrolled past the card: the words must still come into sight.
          await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
          await expect(card).not.toBeInViewport();
        }
        if (c.meanwhile === 'offline') await page.route('**/api/trpc/approvals.approve**', (r) => r.abort('internetdisconnected'));
        else await withDb(c.meanwhile);
        const before = await statusOf(c.gap);
        const claim = () => press(claimIn(at(page, docked ? 'dock' : 'card', c.gap)));
        if (c.meanwhile === 'offline') await claim();
        else await answered(page, claim);

        await expect.poll(async () => plain(await card.innerText())).toMatch(c.says);
        const words = card.locator('[role=alert], [role=status], [role=note], [data-testid=gap-elsewhere]').filter({ visible: true }).first();
        await expect(words).toBeInViewport();
        await expect(message(page), 'no undo of a decision that was not made').toHaveCount(0);
        // Still there once the screen has read itself again.
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(500);
        await expect.poll(async () => plain(await card.innerText())).toMatch(c.says);
        await expect(words).toBeInViewport();
        await expect.poll(() => focus(page)).not.toMatch(/^body$|out of sight/);
        if (c.then) await expect(card.getByRole('button').filter({ visible: true }).or(page.getByTestId('gap-dock').getByRole('button')).filter({ hasText: c.then }).first()).toBeVisible();
        else {
          await expect(page.getByTestId('decide-pair')).toHaveCount(0);
          await expect(page.getByTestId('gap-dock')).toHaveCount(0);
          await expect(card.getByRole('link')).toBeVisible();
        }
        expect(await statusOf(c.gap)).toBe(before);
      });
    }
  });
}

test('8 · "שלמו כפי שחויב" that was not saved gives the focus back to its own button: an Enter there claims nothing; "נסו שוב" sends it again', async ({ page }) => {
  const calls = record(page);
  await open(page, 'ONE');
  const card = at(page, 'card', 'one');
  await page.route('**/api/trpc/approvals.reject**', (r) => r.abort('internetdisconnected'));
  await press(payIn(card));
  await press(reasonIn(card, apHe.reasons.negligible));
  await expect(card.getByRole('alert')).toContainText(apHe.card.error);
  await expectFocus(page, 'decide-reject');
  await unhurried(page);
  await page.keyboard.press('Enter');
  await expect(card.getByTestId('waive-reasons')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.unroute('**/api/trpc/approvals.reject**');
  await answered(page, () => press(card.getByRole('button', { name: apHe.card.retry })));
  await expectStored('one', 'rejected owner');
  const paid = { path: 'approvals.reject', input: { discrepancyId: fx.gap.one, reason: apHe.reasons.negligible, reasonCode: 'negligible' } };
  expect(decisions(calls)).toEqual([paid, paid]);
});

for (const [name, viewport] of [['Enter at a desk', DESK], ['a finger on a phone', PHONE]] as const) {
  test(`8 · pressed on and on, ${name}: a sum that changed is not approved unseen, and what a claim brings is not pressed`, async ({ browser }) => {
    await as(browser, 'owner', { viewport }, async (page) => {
      const calls = record(page);
      await openStill(page, 'ONE');
      const url = page.url();
      await withDb((sql) => sql`update discrepancies set delta_amount = 45 where id = ${fx.gap.one}`);
      const claim = claimIn(at(page, viewport === PHONE ? 'dock' : 'card', 'one'));
      await claim.focus();
      const once = viewport === PHONE ? await tapAt(page, claim) : () => page.keyboard.press('Enter');
      // A finger presses what is drawn, a key what has the focus: that comes later, with the screen's next read.
      const pressable = (on: Locator) => (viewport === PHONE ? on : on.and(page.locator(':focus')));
      await impatient(page, once, pressable(claim.filter({ hasText: '45.00' })));
      await page.waitForTimeout(500);
      expect(decisions(calls).map((c) => c.input)).toEqual([{ discrepancyId: fx.gap.one, expectedStatus: 'open', seenClaimAgorot: 6000 }]);
      expect(await statusOf('one')).toBe('open owner');
      // Read, and meant. The message with "בטלו" comes under the finger, the button to the next gap gets the focus.
      await expect(claim).toBeFocused();
      await impatient(page, once, pressable(cardOf(page, 'one').getByTestId('next-gap')));
      await page.waitForTimeout(500);
      expect(decisions(calls).map((c) => c.path)).toEqual(['approvals.approve', 'approvals.approve']);
      expect(await statusOf('one')).toBe('accepted owner');
      expect(page.url()).toBe(url);
    });
  });
}

test('8 · what was drawn this very moment takes no press, a second later it does: a sum that changed, by keyboard; "בטלו", by mouse', async ({ page }) => {
  // The clock stands, so a press comes in the same moment as what it lands on, however slow the server is.
  const calls = record(page);
  const sent = () => decisions(calls).map((c) => c.path);
  const t0 = Date.now();
  await page.clock.install({ time: t0 });
  await open(page, 'ONE');
  await page.clock.pauseAt(t0 + 60_000);
  await withDb((sql) => sql`update discrepancies set delta_amount = 45 where id = ${fx.gap.one}`);
  const answer = await hold(page, 'approve');
  const claim = claimIn(at(page, 'card', 'one'));
  await claim.focus();
  await page.keyboard.press('Enter');
  await until(page, () => sent().length === 1);
  await page.clock.runFor(1_500); // too late to be that press's echo
  answer();
  const changed = claim.filter({ hasText: '45.00' });
  await until(page, async () => (await changed.count()) === 1 && (await changed.evaluate((el) => el === document.activeElement)));
  await page.keyboard.press('Enter');
  await page.clock.runFor(1_100);
  expect(sent()).toEqual(['approvals.approve']);
  await page.keyboard.press('Enter');
  await until(page, () => sent().length === 2);

  await until(page, async () => (await message(page).count()) === 1);
  await undo(page).click();
  await readAgain(page, 'one');
  await page.clock.runFor(1_100);
  expect(sent()).toEqual(['approvals.approve', 'approvals.approve']);
  await undo(page).click();
  await until(page, () => sent().length === 3);
  expect(sent()[2]).toBe('approvals.reopen');
  await expectStored('one', 'open owner');
});

test('3 · "בטלו" that became another decision’s under the focus this very moment takes back neither; a second later, that one', async ({ page }) => {
  const calls = record(page);
  const sent = () => decisions(calls).map((c) => c.path);
  const t0 = Date.now();
  await page.clock.install({ time: t0 });
  await open(page, 'ROLES');
  await page.clock.pauseAt(t0 + 60_000);
  await claimIn(at(page, 'card', 'ofOwner')).click();
  await until(page, async () => (await message(page).count()) === 1);
  await readAgain(page, 'ofOwner');
  await page.clock.runFor(1_100);
  const answer = await hold(page, 'approve');
  await claimIn(at(page, 'card', 'ofManager')).click();
  await until(page, () => sent().length === 2);
  await undo(page).focus();
  await page.clock.runFor(1_100);
  answer();
  await until(page, async () => ((await message(page).textContent()) ?? '').includes('20.00'));
  await expectFocus(page, 'approvals-undo-button');
  await page.keyboard.press('Enter');
  await page.clock.runFor(1_100);
  expect(sent()).toEqual(['approvals.approve', 'approvals.approve']);
  await page.keyboard.press('Enter');
  await until(page, () => sent().length === 3);
  expect(decisions(calls)[2]).toEqual({ path: 'approvals.reopen', input: { discrepancyId: fx.gap.ofManager } });
  await expectStored('ofManager', 'open manager');
  await expectStored('ofOwner', 'accepted owner');
});

for (const [name, viewport] of [['a desk', DESK], ['a phone', PHONE]] as const) {
  test(`8 · matched again under the open screen, at ${name}: the refusal of the old gap stands on the new one’s card, and the claim there goes through`, async ({ browser }) => {
    await as(browser, 'owner', { viewport }, async (page) => {
      const calls = record(page);
      await open(page, 'ONE');
      const slot = viewport === PHONE ? 'dock' : 'card';
      const before = fx.gap.one;
      const old = claimIn(at(page, slot, 'one'));
      // A count that is submitted runs the match again: the same finding under a new id (packages/api/src/match).
      const after = randomUUID();
      await withDb((sql) => sql`update discrepancies set id = ${after} where id = ${before}`);
      fx.gap.one = after;
      await answered(page, () => press(old));
      const card = cardOf(page, 'one');
      const words = card.getByTestId('gap-elsewhere');
      await expect(words).toHaveText(apHe.card.error);
      await expect(words).toBeInViewport();
      await expect(page.getByTestId('invoice-announcer')).toHaveText(apHe.card.error);
      await expect.poll(() => focus(page)).not.toMatch(/^body$|out of sight/);
      expect(await statusOf('one')).toBe('open owner');

      await answered(page, () => press(claimIn(at(page, slot, 'one'))));
      await expectStored('one', 'accepted owner');
      await expect(card.getByTestId('gap-decided')).toBeVisible();
      await expect(words).toHaveCount(0);
      const claimOf = (id: string) => ({ path: 'approvals.approve', input: { discrepancyId: id, expectedStatus: 'open', seenClaimAgorot: 6_000 } });
      expect(decisions(calls)).toEqual([claimOf(before), claimOf(after)]);
    });
  });
}

/* ───────────── 9 · a phone's dock, the whole-screen dialog, the pinned amount ───────────── */

test('9 · a phone: the dock above the bottom bar with two targets of 44 px; the claim from it; the message in its place; "בטלו"', async ({ browser }) => {
  await as(browser, 'owner', { viewport: PHONE }, async (page) => {
    await open(page, 'ONE');
    const dock = page.getByTestId('gap-dock');
    const pair = at(page, 'dock', 'one').getByTestId('decide-pair').getByRole('button');
    await expect(pair).toHaveCount(2);
    // One pair in sight: the current card leaves its own to the dock and keeps its two lines.
    await expect(at(page, 'card', 'one').getByTestId('decide-pair')).toBeHidden();
    await expect(at(page, 'card', 'one').getByTestId('gap-effects')).toBeVisible();
    const box = async (l: Locator) => (await l.boundingBox())!;
    for (const b of await pair.all()) expect((await box(b)).height).toBeGreaterThanOrEqual(44);
    const bar = await box(page.getByTestId('bottom-bar'));
    const d = await box(dock);
    expect(d.y + d.height).toBeLessThanOrEqual(bar.y + 1);
    const wide = () => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await wide()).toBeLessThanOrEqual(PHONE.width);

    await answered(page, () => press(pair.first(), 'tap'));
    await expect(cardOf(page, 'one').getByTestId('gap-decided')).toBeVisible();
    await expect(dock).toHaveCount(0);
    const m = await box(message(page));
    expect(m.y + m.height).toBeLessThanOrEqual(bar.y + 1);
    expect((await box(undo(page))).height).toBeGreaterThanOrEqual(44);
    expect((await box(page.getByTestId('next-gap'))).height).toBeGreaterThanOrEqual(44);
    expect(await wide()).toBeLessThanOrEqual(PHONE.width);
    await answered(page, () => press(undo(page), 'tap'));
    await expect(pair).toHaveCount(2);

    // "שלמו כפי שחויב" from the dock: the reasons stand in the card, whole and in sight, and the dock is away.
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await press(pair.last(), 'tap');
    const chips = at(page, 'card', 'one').locator('[data-reason-chip]');
    await expect(chips.first()).toBeInViewport({ ratio: 1 });
    await expect(chips.last()).toBeInViewport({ ratio: 1 });
    await expect(dock).toHaveCount(0);
    for (const chip of await chips.all()) expect((await box(chip)).height).toBeGreaterThanOrEqual(44);
    // "אחר" opens a field under them: the field and its button come into sight too.
    await press(chips.last(), 'tap');
    const question = at(page, 'card', 'one').getByTestId('waive-reasons');
    await expect(question.getByRole('textbox')).toBeInViewport({ ratio: 1 });
    await expect(question.getByRole('button', { name: apHe.reasons.otherConfirm })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(dock).toBeVisible();
    await expectFocus(page, 'decide-reject');
  });
});

test('9 · an impatient second tap in the dock never decides the next gap too', async ({ browser }) => {
  await as(browser, 'owner', { viewport: PHONE }, async (page) => {
    const calls = record(page);
    await openStill(page, 'ROLES');
    await impatient(page, await tapAt(page, claimIn(at(page, 'dock', 'ofOwner'))), claimIn(at(page, 'dock', 'ofManager')));
    // The dock went on to the next gap of the invoice. A press that is meant decides it: a second after the last one,
    // and once there was time to see what the dock now says.
    await expect(claimIn(at(page, 'dock', 'ofManager'))).toBeVisible();
    expect(decisions(calls)).toEqual([
      { path: 'approvals.approve', input: { discrepancyId: fx.gap.ofOwner, expectedStatus: 'open', seenClaimAgorot: 6000 } },
    ]);
    await page.clock.resume();
    await answered(page, () => press(claimIn(at(page, 'dock', 'ofManager')), 'tap'));
    await expectStored('ofManager', 'accepted manager');
    expect(await statusOf('ofNobody')).toBe('open null');
  });
});

test('9 · a phone: by keyboard no stop is left under the message, standing on the dock or alone', async ({ browser }) => {
  await as(browser, 'owner', { viewport: PHONE }, async (page) => {
    await open(page, 'ROLES');
    // Decided in its card, further down: the dock stays for the first gap, and the message stands on it.
    await answered(page, () => press(claimIn(at(page, 'card', 'ofManager'))));
    await expect(message(page)).toBeVisible();
    await expect(page.getByTestId('gap-dock')).toBeVisible();
    await expectFocus(page, 'next-gap');
    await page.keyboard.press('Tab');
    await expectFocus(page, 'approvals-undo-button');
    // The next claim stands behind the dock, inside the window: the browser leaves it there.
    const claim = claimIn(at(page, 'card', 'ofNobody'));
    const dock = (await page.getByTestId('gap-dock').boundingBox())!;
    await claim.evaluate((el, y) => {
      const r = el.getBoundingClientRect();
      window.scrollBy({ top: r.top + r.height / 2 - y, behavior: 'instant' });
    }, dock.y + dock.height / 2);
    await page.keyboard.press('Tab');
    await expect(claim).toBeFocused();
    // While the message still stands: once it has ended by itself, nothing covers the claim.
    await expect.poll(() => focus(page), { timeout: 2_000 }).toBe('decide-approve');
    await expect(message(page)).toBeVisible({ timeout: 1 });
    await answered(page, () => press(undo(page)));
    await expectStored('ofManager', 'open manager');

    // Alone: the browser brings what the focus goes to down to the window's foot, and there stands the message.
    await open(page, 'ONE');
    await answered(page, () => press(claimIn(at(page, 'dock', 'one'))));
    await expect(page.getByTestId('gap-dock')).toHaveCount(0);
    await expectFocus(page, 'next-gap');
    await page.keyboard.press('Tab');
    await expectFocus(page, 'approvals-undo-button');
    for (let stop = 1; stop <= 3; stop++) {
      await page.keyboard.press('Tab');
      await page.waitForTimeout(700); // the browser's own way there
      expect(await focus(page), `stop ${stop} after "בטלו"`).not.toMatch(/^body$|out of sight|approvals-undo/);
    }
    await expect(message(page)).toBeVisible({ timeout: 1 });
  });
});

for (const [name, viewport] of [
  ['1440', DESK],
  ['390', PHONE],
] as const) {
  test(`9 · the whole-screen document at ${name}: the same two buttons at its foot; a press closes it, the data at its top, the focus in sight`, async ({ browser }) => {
    await as(browser, 'owner', { viewport }, async (page) => {
      await queueAhead(page);
      await open(page, 'ONE');
      const dialog = page.getByTestId('doc-dialog');
      const foot = at(page, 'dialog', 'one');
      const openDocument = async () => {
        await page.getByTestId(viewport === PHONE ? 'doc-window-open' : 'viewer-full').click();
        await expect(dialog).toHaveAttribute('open', '');
      };
      const labelOnPage = await wordsOf(claimIn(at(page, viewport === PHONE ? 'dock' : 'card', 'one')));

      await openDocument();
      expect(await wordsOf(claimIn(foot))).toBe(labelOnPage);
      // Pay: the reasons open behind it, in the card.
      await press(payIn(foot));
      await expect(dialog).not.toHaveAttribute('open', '');
      const question = at(page, 'card', 'one').getByTestId('waive-reasons');
      await expect(question).toBeInViewport({ ratio: 1 });
      await expectFocus(page, 'reason');
      // Escape in the document opened over them closes the document only.
      await openDocument();
      await page.keyboard.press('Escape');
      await expect(dialog).not.toHaveAttribute('open', '');
      await expect(question).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(question).toHaveCount(0);

      await openDocument();
      await answered(page, () => press(claimIn(foot)));
      await expect(dialog).not.toHaveAttribute('open', '');
      await expect(cardOf(page, 'one').getByTestId('gap-decided')).toBeInViewport();
      await expectFocus(page, 'next-gap');
      if (viewport === DESK) expect(await dataPane(page).evaluate((el) => el.scrollTop)).toBe(0);

      // Opened again, the document has the message, and "בטלו" works in it.
      await openDocument();
      await expect(dialog.getByTestId('approvals-undo')).toBeVisible();
      // A window of another width lays the page behind it out anew: the message stays where the person is.
      await page.setViewportSize({ width: viewport === DESK ? 1000 : 1100, height: 900 });
      await page.waitForTimeout(300);
      await expect(dialog.getByTestId('approvals-undo')).toBeVisible();
      await expect(message(page)).toHaveCount(1);
      await answered(page, () => press(dialog.getByTestId('approvals-undo-button')));
      await expect(claimIn(foot)).toBeVisible();
      await expectStored('one', 'open owner');
      await expect.poll(() => page.evaluate(() => document.activeElement?.closest('dialog') != null)).toBe(true);
    });
  });
}

test('9 · the pinned amount: its button takes the focus with no jump, and goes back up to the claim', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await open(page, 'ONE');
  const pane = dataPane(page);
  await pane.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
  const button = at(page, 'bar', 'one').getByTestId('gap-bar-button');
  await expect(button).toBeVisible();
  await expect(button).toHaveText(screenHe.actions.decideButton);
  await expect(button).toHaveAccessibleName(decideHe.bar.aria.decide);
  const before = await pane.evaluate((el) => el.scrollTop);
  await button.focus();
  expect(await pane.evaluate((el) => el.scrollTop)).toBe(before);
  await page.keyboard.press('Enter');
  await expectFocus(page, 'decide-approve');
  await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(0);
});

test('9 · an answer that changes the card above: at a desk the button in focus does not move; on a phone the focus goes along to the dock', async ({ browser }) => {
  await as(browser, 'owner', {}, async (page) => {
    const answer = await hold(page, 'approve');
    await open(page, 'ROLES');
    await claimIn(at(page, 'card', 'ofOwner')).focus();
    await unhurried(page);
    const other = claimIn(at(page, 'card', 'ofManager'));
    const y = async () => (await other.boundingBox())!.y;
    let was = await y();
    await page.keyboard.press('Enter');
    await expect(claimIn(at(page, 'card', 'ofOwner'))).toHaveCount(0);
    expect(Math.abs((await y()) - was), 'while it is on its way').toBeLessThanOrEqual(1);
    await page.keyboard.press('Tab');
    await expect(other).toBeFocused();
    await page.waitForTimeout(700); // the browser's own way to it
    was = await y();
    await answered(page, async () => answer());
    await expect(cardOf(page, 'ofOwner').getByTestId('gap-decided')).toBeVisible();
    await expect(page.getByTestId('next-gap')).toBeVisible();
    await page.waitForTimeout(700);
    expect(Math.abs((await y()) - was)).toBeLessThanOrEqual(1);
    await expect(other).toBeFocused();
  });
  await as(browser, 'owner', { viewport: PHONE }, async (page) => {
    const answer = await hold(page, 'approve');
    await open(page, 'ROLES'); // the first one is decided
    await press(claimIn(at(page, 'dock', 'ofManager')), 'tap');
    await payIn(at(page, 'card', 'ofNobody')).focus();
    await answered(page, async () => answer());
    await expect(payIn(at(page, 'dock', 'ofNobody'))).toBeFocused();
    await expectFocus(page, 'decide-reject');
  });
});

test('9 · a low window: too low for a dock, the card keeps its buttons; "אחר" with the button that sends it, and at a desk the message, come into sight', async ({ browser }) => {
  await as(browser, 'owner', { viewport: { width: 700, height: 320 } }, async (page) => {
    await open(page, 'ONE');
    await expect(page.getByTestId('gap-dock')).toHaveCount(0);
    await expect(at(page, 'card', 'one').getByTestId('decide-pair')).toBeVisible();
  });
  // Half a phone's window, as with its keyboard up: the field alone would come into sight by itself.
  await as(browser, 'owner', { viewport: { width: 390, height: 560 } }, async (page) => {
    await open(page, 'ONE');
    await press(payIn(at(page, 'dock', 'one')), 'tap');
    const question = at(page, 'card', 'one').getByTestId('waive-reasons');
    await press(question.locator('[data-reason-chip]').last(), 'tap');
    await question.getByRole('textbox').fill('סוכם בטלפון');
    await unhurried(page);
    // Tapped where it stands: the bottom bar covers the window's foot.
    await answered(page, await tapAt(page, question.getByRole('button', { name: apHe.reasons.otherConfirm })));
    await expect(cardOf(page, 'one').getByTestId('gap-decided')).toContainText('סוכם בטלפון');
    await answered(page, () => press(undo(page)));
    await expectStored('one', 'open owner');
  });
  // The claim is in the window, and the message's place is below it.
  await as(browser, 'owner', { viewport: { width: 1440, height: 600 } }, async (page) => {
    await open(page, 'ONE');
    const claim = claimIn(at(page, 'card', 'one'));
    await expect(claim).toBeInViewport({ ratio: 1 });
    await answered(page, () => press(claim));
    await expect(message(page)).toBeInViewport({ ratio: 1 });
  });
});

/** One full load whose scripts come once the server's invoice is drawn: whether React took over that very title, or threw
 *  the page away and drew it again. */
async function keepsWhatTheServerDrew(browser: Browser, viewport: { width: number; height: number }): Promise<boolean> {
  let kept = false;
  // A context of its own for each: the service worker of a load before would answer for the scripts, held or not.
  await as(browser, 'owner', { viewport }, async (page) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/_next/static/**/*.js', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/dashboard/invoices/${fx.inv.ONE}`, { waitUntil: 'commit' });
    // Drawn by the server, before any script ran: the title, and the two buttons.
    const title = page.getByTestId('cockpit-title');
    await title.waitFor();
    await expect(claimIn(at(page, 'card', 'one'))).toHaveCount(1);
    const drawn = (await title.elementHandle())!;
    const alive = () => drawn.evaluate((el) => el.isConnected && Object.keys(el).some((k) => k.startsWith('__reactFiber')));
    expect(await alive(), 'not yet alive').toBe(false);
    release();
    await ready(page);
    kept = await alive();
  });
  return kept;
}

test('9 · a full load with slow scripts keeps the invoice the server drew, with the decision in it', async ({ browser }) => {
  // Once before: a module the dev server still compiles would draw the page again by itself.
  await as(browser, 'owner', {}, (page) => open(page, 'ONE'));
  for (const viewport of [DESK, PHONE]) {
    // Now and then the frame around the page makes React throw it away, whatever stands in it (the pull request, requests
    // to the shell). So only three loads in a row count. With the decision in a file of its own no load kept the page.
    let lost = 0;
    while (lost < 3 && !(await keepsWhatTheServerDrew(browser, viewport))) lost++;
    expect(lost, `full loads in a row at ${viewport.width} px that threw the server's invoice away`).toBeLessThan(3);
  }
});

/* ───────────── 10 · the switch ───────────── */

test('10 · with the key stored false the screen is the one without the decision; it is back once the key is', async ({ page }) => {
  await storeKey(false);
  try {
    await page.setViewportSize({ width: 1440, height: 700 });
    await open(page, 'ONE');
    const card = at(page, 'card', 'one');
    await expect(card.getByTestId('cockpit-decide')).toHaveAttribute('href', `/dashboard/approvals?invoice=${fx.inv.ONE}&sel=${fx.gap.one}`);
    await expect(page.getByTestId('decide-pair')).toHaveCount(0);
    await expect(page.getByTestId('gap-effects')).toHaveCount(0);
    await dataPane(page).evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
    await expect(at(page, 'bar', 'one').getByTestId('gap-bar-button')).toHaveText(screenHe.actions.detailsButton);
    // Decided at the desk: the card says so, with no button to a next gap.
    await withDb((sql) => sql`update discrepancies set resolution_status = 'accepted', resolved_at = now() where id = ${fx.gap.one}`);
    await open(page, 'ONE');
    await expect(cardOf(page, 'one').getByTestId('gap-decided')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('next-gap')).toHaveCount(0);
  } finally {
    await storeKey(null);
  }
  await open(page, 'ROLES');
  await expect(at(page, 'card', 'ofOwner').getByTestId('decide-pair')).toBeVisible();
});

/* ───────────── the words, the density, the accessibility ───────────── */

test('the copy and the density, without the decision and with it (owner 1440)', async ({ page }) => {
  // The demo's newest invoice with a gap of the owner's, read and never decided: INV-01's own measurement, whose test
  // stores the key false. Both numbers come from one run, since the demo's dates move with the day it was seeded.
  const demo = await withDb(async (sql) => {
    const [row] = await sql<{ id: string }[]>`
      select i.id from invoices i
      join restaurants r on r.id = i.restaurant_id
      join match_runs m on m.invoice_id = i.id
      join discrepancies d on d.match_run_id = m.id
      where r.name = ${DEMO_RESTAURANT_NAME} and i.status <> 'paid' and i.invoice_number not like 'INV0%-%'
        and d.resolution_status in ('open', 'escalated') and abs(d.delta_amount) > 0 and d.requires_role = 'owner'
        and coalesce(i.ocr_payload -> 'raw' ->> 'kind', '') <> 'consolidated'
      order by i.invoice_date desc, i.id limit 1`;
    return row!.id;
  });
  try {
    for (const decision of [false, true]) {
      await storeKey(decision ? null : false);
      for (const [name, id] of [
        ['demo', demo],
        ['own', fx.inv.ONE],
      ] as const) {
        await page.goto(`/dashboard/invoices/${id}?from=approvals`);
        await ready(page);
        await expect(page.getByTestId('invoice-payment')).toBeVisible();
        await expect(page.getByTestId(decision ? 'decide-pair' : 'cockpit-decide').first()).toBeVisible();
        // The lab runs no worker, so the shell shows "העיבוד מתעכב." on every page; production never does (IA-01).
        await page.evaluate(() => {
          for (const el of document.querySelectorAll('main [role="status"]')) if ((el.textContent ?? '').includes('העיבוד מתעכב')) el.remove();
        });
        const copy = await measureCopy(page);
        const density = await measureDensity(page);
        const over = evaluateDensity('record', 'desk', density).map(formatFinding);
        console.log(
          `[INV-05 copy] ${decision ? 'with' : 'without'} · ${name}: first=${copy.first} page=${copy.page} blocks=${copy.blocks.length} body=${copy.bodyWords} exempt=${copy.exemptWords} · ` +
            `[density] words ${density.words}/${density.pageWords} · blocks ${density.blocks} · numbers ${density.numbers} · T2 ${density.t2} · primary ${density.primary} · rows ${density.rows.length} · ${over.join('; ') || 'within budget'}`,
        );
        expect(copy.page).toBeLessThanOrEqual(320);
        expect(copy.blocks).toEqual([]);
        expect(density.primary, 'one filled button').toBe(1);
      }
    }
  } finally {
    await storeKey(null);
  }
});

test('axe: the pair, the reasons, a decided gap with its message, the pass-on, at 1440, 1024 and 390, in Hebrew and English', async ({ browser }) => {
  const steps = async (page: Page, region?: string) => {
    await open(page, 'ONE');
    expect(await axe(page, region), 'the pair').toEqual([]);
    const docked = (await at(page, 'dock', 'one').count()) === 1;
    const place = at(page, docked ? 'dock' : 'card', 'one');
    await press(payIn(place));
    await expect(page.getByTestId('waive-reasons')).toBeVisible();
    expect(await axe(page, region), 'the reasons').toEqual([]);
    await press(page.getByTestId('reasons-back'));
    await answered(page, () => press(claimIn(place)));
    await expect(cardOf(page, 'one').getByTestId('gap-decided')).toBeVisible();
    // Held while it is measured.
    await message(page).hover();
    expect(await axe(page, region), 'decided, with its message').toEqual([]);
    await answered(page, () => press(undo(page)));
    await expectStored('one', 'open owner');
  };
  // At 1440 in Hebrew the open side menu has a finding of its own on every page (main's, KNOWN-ISSUES): this screen is
  // `main`. The whole page is checked where the menu is closed, and in English.
  await as(browser, 'owner', {}, (page) => steps(page, 'main'));
  await as(browser, 'owner', { viewport: { width: 1024, height: 768 } }, (page) => steps(page));
  await as(browser, 'owner', { viewport: PHONE }, (page) => steps(page));
  await as(browser, 'owner', { lang: 'en' }, async (page) => {
    await steps(page);
    await answered(page, () => press(claimIn(at(page, 'card', 'one'))));
    await expect(page.getByTestId('next-gap')).toHaveText(decideEn.actions.nextMine);
  });
  await as(browser, 'manager', { viewport: PHONE }, async (page) => {
    await open(page, 'ROLES');
    await press(at(page, 'card', 'ofManager').getByTestId('decide-escalate'));
    await expect(page.getByTestId('escalate-send')).toBeVisible();
    expect(await axe(page), 'the pass-on').toEqual([]);
  });
});
