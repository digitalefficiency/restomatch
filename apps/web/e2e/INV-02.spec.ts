import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql, expectShekelLeftOfDigits } from './helpers';
import { he as approvalsHe } from '../lib/i18n/messages/approvals/he';
import { inView, orderRows, type PlaceRowInput } from '../lib/invoices/places';
import type { DecisionRecord, PayBy } from '../lib/invoices/types';
import { amountText, decidedWhenText, gapsOfText, openAmountText, payByRemainderText, waitText } from '../lib/invoices/words';
import { formatIls } from '../lib/money';

/**
 * INV-02 · the invoices list: where each invoice of the month stands (docs/ux/inv WORKPLAN, INV-02; SPEC §3), on the
 * seeded demo restaurant: the owner's saved session, every other role signed in once with the seeded password.
 * The keyboard, the focus, the sheet over a row and the pages of fifty are INV-02-keyboard.spec.ts.
 *
 * Fixture (invoices `INV02-*`, the cleanup key of every row; `rule_id 'e2e-INV-02'`, except where the row's "why" reads
 * the rule; created and removed here; it decides nothing), in months that hold nothing else (`MONTH`, checked in
 * beforeAll), so counts and orders are exact whatever the day of the run:
 *   full   · an invoice for every state and place the list draws, those the demo lacks included (see `seed`);
 *   paged  · one gap of the owner's, on an invoice with a page open in the inbox: nobody has a gap to open;
 *   calm   · two clear invoices: no gap, nothing paid, no number missing;
 *   empty  · nothing;
 *   two    · one gap of the owner's that blocks, one of the manager's that warns;
 *   unread · an invoice whose reading failed and one that is held for a check: neither has a known total.
 * Sums, counts and days are read from `invoices.list` as the same viewer, never typed; words that more than one screen
 * prints come from lib/invoices. No decision is taken: the first test of "the summary" watches the wire for it.
 */

const DESK = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
type Device = typeof DESK | typeof PHONE;
type Viewer = 'owner' | 'manager' | 'bookkeeper';
const VIEWERS: Viewer[] = ['owner', 'manager', 'bookkeeper'];
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
// One red test must not hide the rest, so the file is no chain. Room for three roles in one test on `next dev` (as DS3-03).
test.describe.configure({ timeout: 180_000 });

/* ───────────────────────────── fixture ───────────────────────────── */
const PREFIX = 'INV02-';
const TAG = 'e2e-INV-02';
/**
 * The fixture's months, counted back from the day of the run (the list opens ?month=-24…0). The seed and the other
 * specs write a few months back at most; INV-02-keyboard.spec.ts has the three before these.
 */
const MONTH = { bare: -13, full: -14, paged: -15, calm: -16, empty: -17, two: -18, unread: -19 } as const;
type Sql = ReturnType<typeof e2eSql>;

type Key =
  | 'OWN' | 'OWN2' | 'PAGE' | 'MGR' | 'MGRB' | 'DUP' | 'CONS' | 'WAIT' | 'HELD' | 'ALLOC' | 'CAR' | 'INC' | 'CREDIT'
  | 'BILLED' | 'NULL' | 'PAID' | 'PAIDGAP' // full
  | 'BARE' | 'PRICED' // bare
  | 'ONLYPAGE' // paged
  | 'CALM1' | 'CALM2' // calm
  | 'TWO1' | 'TWO2' // two
  | 'FAILED' | 'CHECK'; // unread
type GapKey = 'ownO' | 'ownM' | 'own2' | 'page' | 'mgr' | 'mgrb' | 'dup' | 'paid' | 'onlyPage' | 'two1' | 'two2';
interface Fx {
  inv: Record<Key, string>;
  gap: Record<GapKey, string>;
  /** The two suppliers of the month: every second invoice is the other's. */
  suppliers: [string, string];
}

/** Everything the fixture made, in FK order; the gaps are found through their invoices. */
async function cleanup(sql: Sql) {
  const invoices = sql`select id from invoices where invoice_number like ${`${PREFIX}%`}`;
  const gaps = sql`select d.id from discrepancies d join match_runs m on m.id = d.match_run_id where m.invoice_id in (${invoices})`;
  await sql`delete from recovery_events where claim_id in (
    select id from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices}))`;
  await sql`delete from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices})`;
  await sql`delete from notifications_outbox where related_entity_id in (${gaps})`;
  await sql`delete from activity_events where entity_id in (${gaps})`;
  await sql`delete from audit_log where entity_id in (${gaps})`;
  await sql`delete from discrepancies where id in (${gaps})`;
  await sql`delete from match_runs where invoice_id in (${invoices})`;
  // ingest_documents.invoice_id is ON DELETE SET NULL: the open page goes before its invoice, by its own message.
  await sql`delete from ingest_documents where message_id in (select id from ingest_messages where sender = ${TAG})`;
  await sql`delete from ingest_messages where sender = ${TAG}`;
  await sql`delete from ingest_channels where token_hint = 'inv02'`;
  await sql`delete from invoice_lines where invoice_id in (${invoices})`;
  await sql`delete from invoices where invoice_number like ${`${PREFIX}%`}`;
}

async function seed(sql: Sql): Promise<Fx> {
  await cleanup(sql); // a crashed run's leftovers
  const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
  const rid = r!.id;
  const sup = await sql<{ id: string; name: string }[]>`select id, name from suppliers where restaurant_id = ${rid} order by name limit 2`;
  const [owner] = await sql<{ id: string }[]>`select id from users where email = 'owner@kfar-hazeitim.test'`;
  const inv = {} as Fx['inv'];
  const gap = {} as Fx['gap'];
  let made = 0;

  /**
   * An invoice at noon (Israel) on `day` of its month. `excl: null` = only its number was read: no supplier, no total,
   * and no date (the server then takes the day of the upload; CI's current month holds such rows of other specs).
   */
  const invoice = async (
    key: Key,
    day: number,
    excl: number | null,
    o: {
      month?: number; by?: 0 | 1; status?: string; dueIn?: number; source?: 'manual' | 'photo'; allocation?: string;
      payload?: Record<string, unknown>;
    } = {},
  ) => {
    const at = sql`(date_trunc('month', now() at time zone 'Asia/Jerusalem')
      + make_interval(months => ${o.month ?? MONTH.full}::int, days => ${day - 1}::int, hours => 12)) at time zone 'Asia/Jerusalem'`;
    const [row] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, supplier_id, invoice_number, created_at, invoice_date, due_date, total_excl_vat, vat_amount,
        total_incl_vat, status, source, allocation_number, ocr_payload)
      values (${rid}, ${excl == null ? null : sup[o.by ?? 0]!.id}, ${PREFIX + key}, ${at}, ${excl == null ? null : at},
        ${o.dueIn == null ? null : sql`now() + make_interval(days => ${o.dueIn}::int)`},
        ${excl}, ${excl == null ? null : Math.round(excl * 18) / 100}, ${excl == null ? null : Math.round(excl * 118) / 100},
        ${o.status ?? 'matched'}::invoice_status, ${o.source ?? 'manual'}::invoice_source, ${o.allocation ?? null},
        ${JSON.stringify(o.payload ?? {})}::text::jsonb)
      returning id`;
    return (inv[key] = row!.id);
  };
  const run = async (invoiceId: string, total: number) => {
    const [m] = await sql<{ id: string }[]>`
      insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
      values (${rid}, ${invoiceId}, ${total > 0 ? 'major' : 'clean'}, ${total}) returning id`;
    return m!.id;
  };
  /** A gap `days` old. Each starts 1 ms after the one before it: equal waits never fall back to a random id (INV-04). */
  const addGap = async (
    runId: string,
    g: {
      type?: string; severity: 'block' | 'warn'; delta: number; role: Viewer; rule?: string; days: number;
      line?: string; exp?: number; act?: number; tol?: string; decided?: 'accepted' | 'rejected';
    },
  ) => {
    const [d] = await sql<{ id: string }[]>`
      insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value, tolerance_used,
        invoice_line_id, requires_role, resolution_status, resolved_at, resolved_by, rule_id, created_at)
      values (${runId}, ${rid}, ${g.type ?? 'PRICE_HIGHER'}, ${g.severity}, ${g.delta}, ${g.exp ?? 0}, ${g.act ?? g.delta}, ${g.tol ?? null},
        ${g.line ?? null}, ${g.role}, ${g.decided ?? 'open'}, ${g.decided ? sql`now()` : null}, ${g.decided ? owner!.id : null}, ${g.rule ?? TAG},
        now() - make_interval(days => ${g.days}::int) + ${made++}::int * interval '1 millisecond')
      returning id`;
    return d!.id;
  };
  /** What `approvals.decide()` writes beside the gap: without it the server knows the decision, not the role or the reason. */
  const audit = (gapId: string, action: 'approved' | 'rejected', routed: Viewer, after: Record<string, unknown> = {}) => sql`
    insert into audit_log (restaurant_id, user_id, action, entity_type, entity_id, before, after)
    values (${rid}, ${owner!.id}, ${`discrepancy.${action}`}, 'discrepancy', ${gapId},
      ${sql.json({ requiresRole: routed })}, ${sql.json({ role: 'owner', ...after } as never)})`;
  /** A page of the invoice that waits for a person in the inbox (documents/questions.ts reads this row). */
  const openPage = async (invoiceId: string, n: number) => {
    const once = `inv02${n}${Date.now()}`;
    const [ch] = await sql<{ id: string }[]>`
      insert into ingest_channels (restaurant_id, kind, token_hash, token_hint, active)
      values (${rid}, 'email', ${once.padEnd(64, '0')}, 'inv02', false) returning id`;
    const [msg] = await sql<{ id: string }[]>`
      insert into ingest_messages (restaurant_id, channel_id, kind, provider, provider_message_id, sender, sender_allowed, subject, status)
      values (${rid}, ${ch!.id}, 'email', 'stub', ${once}, ${TAG}, false, 'INV-02 page', 'needs_review') returning id`;
    await sql`
      insert into ingest_documents (restaurant_id, message_id, filename, mime_type, invoice_id, status, error)
      values (${rid}, ${msg!.id}, 'inv02.pdf', 'application/pdf', ${invoiceId}, 'registered', 'page_not_merged')`;
  };
  /** A line of 8 ק״ג. */
  const line = async (key: Key, item: string, price: number) => {
    const [l] = await sql<{ id: string }[]>`
      insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
      values (${inv[key]}, ${item}, 8, 'ק״ג', ${price}, ${8 * price}) returning id`;
    return l!.id;
  };
  const DUPLICATE = { type: 'DUPLICATE_INVOICE', severity: 'block', role: 'bookkeeper', rule: 'duplicate-invoice' } as const;

  // One invoice, gaps at two roles: the owner's blocks (6 days; 8 ק״ג billed, 5 received), the manager's is a warning
  // (9 days). It is in the owner's place for the owner and in the manager's for the manager.
  const own = await run(await invoice('OWN', 20, 1000, { dueIn: 20 }), 85);
  gap.ownO = await addGap(own, { type: 'QTY_OVER', severity: 'block', delta: 60, exp: 5, act: 8, tol: 'billed quantity exceeds received quantity', line: await line('OWN', 'גבינת פטה', 20), role: 'owner', rule: 'severity-block', days: 6 });
  gap.ownM = await addGap(own, { severity: 'warn', delta: 25, role: 'manager', days: 9 });
  // The owner's second: a warning that waits longer than the blocking one, for a price above the expected. Due today.
  const own2 = await run(await invoice('OWN2', 19, 300, { by: 1, dueIn: 0 }), 20);
  gap.own2 = await addGap(own2, { severity: 'warn', delta: 20, exp: 20, act: 22.5, line: await line('OWN2', 'עגבניות שרי', 22.5), role: 'owner', days: 12 });
  // The most urgent of the owner's, with a page open in the inbox: "להחלטה" skips it.
  gap.page = await addGap(await run(await invoice('PAGE', 18, 400, { dueIn: 20 }), 40), { type: 'QTY_OVER', severity: 'block', delta: 40, exp: 1, act: 2, role: 'owner', rule: 'severity-block', days: 15 });
  await openPage(inv.PAGE, 1);
  // The manager's: a warning that waits longer than the blocking one.
  gap.mgr = await addGap(await run(await invoice('MGR', 17, 500, { by: 1 }), 30), { severity: 'warn', delta: 30, role: 'manager', days: 11 });
  gap.mgrb = await addGap(await run(await invoice('MGRB', 16, 600), 70), { type: 'QTY_OVER', severity: 'block', delta: 70, exp: 1, act: 2, role: 'manager', rule: 'severity-block', days: 2 });
  // An undecided duplicate: the bookkeeper's gap, and its ₪ includes VAT.
  gap.dup = await addGap(await run(await invoice('DUP', 15, 200, { by: 1, status: 'disputed' }), 236), { ...DUPLICATE, delta: 236, days: 4 });
  // Waiting to be linked: a consolidated invoice (read, no run) and an ordinary one.
  await invoice('CONS', 14, 3000, { status: 'parsed', payload: { raw: { kind: 'consolidated', deliveryNotes: [{ number: '70001' }, { number: '70002' }] } } });
  await invoice('WAIT', 13, 700, { by: 1, status: 'parsed' });
  // A copy the owner already held, in the bookkeeper's place.
  await audit(await addGap(await run(await invoice('HELD', 12, 200, { status: 'disputed' }), 236), { ...DUPLICATE, delta: 236, days: 4, decided: 'accepted' }), 'approved', 'bookkeeper');
  // ₪30,000 before VAT with no allocation number (above the threshold of every month the list opens). Due 3 days ago.
  await run(await invoice('ALLOC', 11, 30_000, { by: 1, dueIn: -3 }), 0);
  // A carrier, the only one with an allocation number, and a page included in it: the page has no place, no row and no sum.
  await run(await invoice('CAR', 10, 800, { allocation: '123456782' }), 0);
  await invoice('INC', 10, 120, { payload: { raw: { paidWith: { invoiceId: inv.CAR } } } });
  // Decided today by the owner: credited, and paid as billed.
  await audit(await addGap(await run(await invoice('CREDIT', 9, 450), 50), { severity: 'warn', delta: 50, role: 'owner', days: 5, decided: 'accepted' }), 'approved', 'owner');
  await audit(await addGap(await run(await invoice('BILLED', 8, 350, { by: 1 }), 15), { severity: 'warn', delta: 15, role: 'owner', days: 5, decided: 'rejected' }), 'rejected', 'owner', { reasonCode: 'price_agreed' });
  // Only the number was read: the server sends 0 for the total, and the screen must not print ₪0.
  await run(await invoice('NULL', 7, null), 0);
  // Paid: one clear, one with a gap still open. The second counts in the sentence and not in the owner's place.
  await run(await invoice('PAID', 6, 900, { by: 1, status: 'paid' }), 0);
  gap.paid = await addGap(await run(await invoice('PAIDGAP', 5, 1100, { status: 'paid' }), 45), { severity: 'warn', delta: 45, role: 'owner', days: 1 });

  // An arrival with no order: the owner's gap, with no ₪. It stands beside a gap that has some.
  await addGap(await run(await invoice('BARE', 11, 500, { month: MONTH.bare }), 0), { type: 'UNORDERED_ARRIVAL', severity: 'block', delta: 0, role: 'owner', rule: 'severity-block', days: 4 });
  await addGap(await run(await invoice('PRICED', 10, 400, { month: MONTH.bare, by: 1 }), 40), { severity: 'warn', delta: 40, role: 'owner', days: 2 });
  gap.onlyPage = await addGap(await run(await invoice('ONLYPAGE', 10, 250, { month: MONTH.paged }), 35), { type: 'QTY_OVER', severity: 'block', delta: 35, exp: 1, act: 2, role: 'owner', rule: 'severity-block', days: 3 });
  await openPage(inv.ONLYPAGE, 2);
  await run(await invoice('CALM1', 11, 150, { month: MONTH.calm }), 0);
  await run(await invoice('CALM2', 10, 260, { month: MONTH.calm, by: 1 }), 0);
  gap.two1 = await addGap(await run(await invoice('TWO1', 11, 500, { month: MONTH.two }), 33), { severity: 'block', delta: 33, role: 'owner', days: 8 });
  gap.two2 = await addGap(await run(await invoice('TWO2', 10, 400, { month: MONTH.two, by: 1 }), 12), { severity: 'warn', delta: 12, role: 'manager', days: 7 });
  // As a photo upload leaves them (pilot-unread-invoices.spec.ts): the reading failed, and one read but held for a check.
  const photo = { month: MONTH.unread, status: 'parsed', source: 'photo' } as const;
  await invoice('FAILED', 11, null, { ...photo, payload: { provider: 'reconciled', raw: { ocrFailed: true, reason: 'extraction_failed' } } });
  await invoice('CHECK', 10, null, { ...photo, payload: { provider: 'reconciled', raw: { reviewReasons: ['unlinked', 'supplier_id_mismatch', 'doc_kind_receipt'] } } });
  await sql`insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total) values (${inv.CHECK}, 'x', 1, 'kg', 1, 1)`;
  return { inv, gap, suppliers: [sup[0]!.name, sup[1]!.name] };
}

/** What is not the fixture's in its months (the oracle that lets the tests state exact counts). */
async function strangers(sql: Sql): Promise<string[]> {
  const months = Object.values(MONTH);
  const start = (n: number) => sql`(date_trunc('month', now() at time zone 'Asia/Jerusalem') + make_interval(months => ${n}::int)) at time zone 'Asia/Jerusalem'`;
  const rows = await sql<{ invoice_number: string | null }[]>`
    select i.invoice_number from invoices i join restaurants r on r.id = i.restaurant_id
    where r.name = ${DEMO_RESTAURANT_NAME} and coalesce(i.invoice_number, '') not like ${`${PREFIX}%`}
      and coalesce(i.invoice_date, i.created_at) >= ${start(Math.min(...months))}
      and coalesce(i.invoice_date, i.created_at) < ${start(Math.max(...months) + 1)}`;
  return rows.map((x) => x.invoice_number ?? '(no number)');
}

/** What the server's own rules make of month `full`, by hand (SPEC §3.4, §3.6): the orders below are typed, not computed. */
const REST: Key[] = ['CONS', 'WAIT', 'HELD', 'ALLOC', 'CAR', 'CREDIT', 'BILLED', 'NULL', 'PAID', 'PAIDGAP'];
const ORDER: Record<Viewer, Key[]> = {
  owner: ['PAGE', 'OWN', 'OWN2', 'DUP', 'MGRB', 'MGR', ...REST],
  manager: ['MGRB', 'MGR', 'OWN', 'PAGE', 'DUP', 'OWN2', ...REST],
  bookkeeper: ['DUP', 'PAGE', 'OWN', 'MGRB', 'OWN2', 'MGR', ...REST],
};
const CARDS: Record<Viewer, string[]> = {
  owner: ['r-owner', 'r-manager', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid', 'all'],
  manager: ['r-manager', 'r-owner', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid', 'all'],
  bookkeeper: ['r-bookkeeper', 'r-owner', 'r-manager', 'wait', 'dup', 'alloc', 'ok', 'paid', 'all'],
};
/** The first gap the viewer may decide: own first, blocking before warning, the longest wait, never PAGE. */
const FIRST: Record<Viewer, [Key, GapKey]> = { owner: ['OWN', 'ownO'], manager: ['MGRB', 'mgrb'], bookkeeper: ['DUP', 'dup'] };
/** What `?view=` still opens for the owner: the old tabs, and the whole month for a value nobody knows (places.ts). */
const OLD_VIEWS: Record<string, { rows: Key[]; pressed: string[] }> = {
  review: { rows: ORDER.owner.slice(0, 6), pressed: ['r-owner', 'r-manager', 'r-bookkeeper'] },
  awaiting: { rows: ['CONS', 'WAIT'], pressed: ['wait'] },
  matched: { rows: ['ALLOC', 'CAR', 'CREDIT', 'BILLED', 'NULL'], pressed: ['alloc', 'ok'] },
  held: { rows: ['HELD'], pressed: ['dup'] },
  paid: { rows: ['PAID', 'PAIDGAP'], pressed: ['paid'] },
  // No card of its own: a set across the places (every invoice with no number, required or not).
  noAllocation: { rows: ORDER.owner.filter((k) => k !== 'CAR'), pressed: [] },
  nobody: { rows: ORDER.owner, pressed: ['all'] },
};
/** The state each row says, and its tone: red blocks payment, amber warns, grey waits; a clean or a paid one is plain text. */
const STATE: Partial<Record<Key, [string, string]>> = {
  PAGE: ['block', 'פער פתוח'], OWN: ['block', 'פער פתוח'], OWN2: ['warn', 'פער פתוח'], DUP: ['block', 'כפולה אפשרית'],
  MGRB: ['block', 'פער פתוח'], MGR: ['warn', 'פער פתוח'], CONS: ['wait', 'ממתינה לשיוך'], WAIT: ['wait', 'ממתינה לשיוך'],
  HELD: ['block', 'כפולה אפשרית'], ALLOC: ['quiet', 'תקינה'], CAR: ['quiet', 'תקינה'], CREDIT: ['credit', 'לבקשת זיכוי'],
  BILLED: ['quiet', 'תקינה'], NULL: ['quiet', 'תקינה'], PAID: ['quiet', 'שולמה'], PAIDGAP: ['quiet', 'שולמה'],
};
/** The colour of the pill that is drawn for each tone (StatusChip's `data-pill`); a quiet word has none. */
const PILL: Record<string, string | null> = { block: 'leak', warn: 'warn', wait: 'neutral', credit: 'neutral', quiet: null };
/** The buttons that take a decision anywhere in the product, as the approvals desk names them; the ₪ that follows is cut. */
const DECISIONS = (({ approve, approveClaimed, reject, escalate, link, reviewed, duplicateApprove, duplicateReject }) =>
  [approve, approveClaimed, reject, escalate, link, reviewed, duplicateApprove, duplicateReject].map((label) => label.split(' · {')[0]!))(approvalsHe.decision);

let fx: Fx;
/** The month the rows were written in (year × 12 + month, Israel). */
let seededIn = 0;
const ilMonth = () => {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(new Date()).split('-').map(Number);
  return y! * 12 + m!;
};
/** `?month=` of a fixture month, now: a run that crosses the month's end still opens the month the rows are in. */
const monthNow = (month: keyof typeof MONTH) => MONTH[month] - (ilMonth() - seededIn);

async function withSql<T>(run: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = e2eSql();
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}
test.beforeAll(() =>
  withSql(async (sql) => {
    seededIn = ilMonth();
    fx = await seed(sql);
    expect(await strangers(sql), 'the fixture months hold the fixture alone').toEqual([]);
  }),
);
test.afterAll(() => withSql(cleanup));

/* ───────────────────────────── helpers ───────────────────────────── */

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
/** One sign-in per role for the file: every sign-in of a run shares one throttle (e2e/helpers.ts). */
const states = new Map<string, StorageState>();

/** The owner's session is auth.setup.ts's; another role signs in once, through Auth.js's own endpoints (INV-04, DS3-04). */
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

/** A fresh context signed in as `role`: consent given, one language, one device. */
async function pageAs(browser: Browser, role: string, o: { lang?: 'he' | 'en'; device?: Device; cookies?: Record<string, string> } = {}): Promise<Page> {
  const url = test.info().project.use.baseURL!;
  const ctx = await browser.newContext({ ...(o.device ?? DESK), baseURL: url, storageState: await stateFor(browser, role) });
  const cookies = { rm_cookie_consent: 'necessary', rm_locale: o.lang ?? 'he', ...o.cookies };
  await ctx.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url })));
  return ctx.newPage();
}

/**
 * One visible copy of the list, hydrated. The page streams through a Suspense boundary: while React reveals it, two
 * copies can stand in the document for a moment (INV-04), and the desk's first paint is the phone's layout (INV-01).
 */
async function drawn(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const all = document.querySelectorAll('[data-testid="invoice-register"]');
          return all.length === 1 && all[0]!.checkVisibility() && Object.keys(all[0]!).some((k) => k.startsWith('__reactFiber'));
        }),
      { timeout: 30_000 },
    )
    .toBe(true);
}
/** Drawn, and nothing more is asked of the server: the shell goes on for some seconds. */
async function settled(page: Page) {
  await drawn(page);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
}

/**
 * What a page wrote to the console in red, or threw, but for one report of React's: that nothing but ids of its own making
 * differ between the server's HTML and the browser's. A busy `next dev` gives one now and then, for the shell's own dialogs
 * too. A report that names a text, an element or any other attribute counts.
 */
const OWN_ID = /^[+-]\s+(?:aria-(?:controls|labelledby|describedby)|id|htmlFor)="[\w-]*_R_\w+_[\w-]*"$/;
const faults = (errors: string[]) =>
  errors.filter((error) => {
    const differs = (error.split('link/hydration-mismatch')[1] ?? '').split('\n').filter((line) => /^[+-]/.test(line));
    return !differs.length || !differs.every((line) => OWN_ID.test(line.trimEnd()));
  });

const address = (month: keyof typeof MONTH, query = '') => `/dashboard/invoices?month=${monthNow(month)}${query}`;

/** The list of a fixture month as `role` sees it. */
async function open(
  browser: Browser,
  role: Viewer,
  o: { month?: keyof typeof MONTH; query?: string; lang?: 'he' | 'en'; device?: Device; cookies?: Record<string, string> } = {},
): Promise<Page> {
  const page = await pageAs(browser, role, o);
  await page.goto(address(o.month ?? 'full', o.query));
  await settled(page);
  return page;
}

type Basis = { excl: number; incl: number; vat: number };
interface ListRow {
  id: string;
  supplierName: string | null;
  invoiceDate: string | null;
  totalInclVatAgorot: number;
  gapAgorot: number;
  state: string;
  place: string | null;
  holding: { role: Viewer; mine: boolean; since: string; openAgorot: Basis } | null;
  lastDecision: (Omit<DecisionRecord, 'at'> & { at: string }) | null;
  payBy: PayBy | null;
}
interface List {
  rows: ListRow[];
  counts: { paid: number; intake: number };
  totals: { totalInclVatAgorot: number; gapAgorot: number };
  places: { id: string; count: number; openCount: number; totalInclVatAgorot: number; openAgorot: Basis }[];
  open: { count: number; openAgorot: Basis; byRouting: { role: Viewer; count: number; openAgorot: Basis; mine: boolean }[] };
  timeZone: string;
}
/** A read of the server as the page's viewer (its cookies): what the screen must say. */
async function ask<T>(page: Page, procedure: string, input?: object): Promise<T> {
  const query = input ? `?input=${encodeURIComponent(JSON.stringify({ json: input }))}` : '';
  const res = await page.request.get(`/api/trpc/${procedure}${query}`);
  expect(res.ok(), procedure).toBe(true);
  return ((await res.json()) as { result: { data: { json: T } } }).result.data.json;
}
const listOf = (page: Page, monthOffset: number) => ask<List>(page, 'invoices.list', { monthOffset });

/** The words of a day as they are now, from the server's answer: past midnight "הוחלט היום" is a date, and "היום האחרון" is gone. */
const decidedOn = ({ rows, timeZone }: List, key: Key) => {
  const decision = rows.find((r) => r.id === fx.inv[key])!.lastDecision!;
  return decidedWhenText({ ...decision, at: new Date(decision.at) }, new Date(), 'he', timeZone);
};
const payOn = ({ rows, timeZone }: List, key: Key) => {
  const payBy = rows.find((r) => r.id === fx.inv[key])!.payBy!;
  return plain(`${payBy.date.split('-').reverse().join('.')} ${payByRemainderText(payBy, new Date(), 'he', timeZone) ?? ''}`);
};

/** As a person reads it: no direction marks, every space one space. */
const plain = (text: string | null) =>
  (text ?? '')
    .replace(/[\u2066-\u2069\u200e\u200f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
/** With no space at all: an amount and its basis stand in elements of their own, side by side or on two lines. */
const tight = (text: string | null) => plain(text).replace(/ /g, '');
const sum = (all: number[]) => all.reduce((a, b) => a + b, 0);
/** An amount as the screen prints it, to the agora ("60.00 ₪", "₪60.00"). */
const ils = (agorot: number, locale: 'he' | 'en' = 'he') => formatIls(agorot / 100, { maximumFractionDigits: 2, locale });
/** The amounts of a text that stand without ₪ (dates out first). */
const bare = (text: string) =>
  text.replace(/\d{1,2}\.\d{1,2}\.\d{2,4}/g, '').replace(/[\d,]+\.\d{2} ?₪/g, '').match(/[\d,]+\.\d{2}/g) ?? [];

const register = (page: Page) => page.getByTestId('invoice-register');
const keyOf = (id: string | null) => (Object.entries(fx.inv).find(([, v]) => v === id)?.[0] ?? id) as Key;
const rows = (page: Page) => register(page).locator('[data-row-id]').filter({ visible: true });
const row = (page: Page, key: Key) => register(page).locator(`[data-row-id="${fx.inv[key]}"]`).filter({ visible: true });
const shown = async (page: Page) => (await rows(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-row-id')))).map(keyOf);
const textOf = async (page: Page, key: Key) => plain(await row(page, key).innerText());
type Column = 'supplier' | 'number' | 'date' | 'total' | 'due' | 'status' | 'who' | 'gap';
const cellOf = async (page: Page, key: Key, col: Column) => plain(await row(page, key).locator(`[data-col="${col}"]`).innerText());
/** The rows whose invoice the list shows, with one column's words. */
const columnOf = async (page: Page, keys: Key[], col: Column) =>
  Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await cellOf(page, key, col)] as const)));
/** Exactly these rows, in this order (polled: a filter may apply a frame after the key). */
const expectRows = (page: Page, keys: Key[], why?: string) => expect.poll(() => shown(page), why).toEqual(keys);
const visibleTotal = async (page: Page) => Number(await register(page).getAttribute('data-visible-total'));

/** The cards are toggles in one named group (SPEC §3.4). */
const card = (page: Page, id: string) => page.locator(`button[data-place="${id}"]`);
const cardsOf = async (page: Page) =>
  (
    await page
      .getByRole('group', { name: /^(איפה הכסף של החודש, הסכומים כוללים מע״מ|Where the month's money is, amounts include VAT)$/ })
      .getByRole('button')
      .evaluateAll((els) =>
        els.map((el) => ({
          id: el.getAttribute('data-place'),
          count: Number(el.getAttribute('data-count')),
          total: el.hasAttribute('data-total') ? Number(el.getAttribute('data-total')) : null, // null: none of its totals is known
          dot: el.getAttribute('data-dot'),
          dotDrawn: el.querySelector('span[data-dot]')?.checkVisibility() ?? false,
          record: el.hasAttribute('data-record'), // a list of records, not actions (lib/copy/screens.ts)
          pressed: el.getAttribute('aria-pressed') === 'true',
          text: (el as HTMLElement).innerText,
        })),
      )
  ).map((c) => ({ ...c, text: tight(c.text) }));
const pressedCards = async (page: Page) => (await cardsOf(page)).filter((c) => c.pressed).map((c) => c.id);

const lead = (page: Page) => page.getByTestId('register-lead');
const sentence = async (page: Page) => plain(await lead(page).locator('p').innerText());
/** "בנובמבר 2025": how a sentence that says "none" names the fixture's month, always an earlier one. */
const inMonth = async (page: Page) => `ב${plain(await page.getByTestId('register-month').innerText())}`;
/** Two spans carry the count, a desk's and a phone's: the one drawn. */
const countLine = (page: Page) => page.getByTestId('register-count').filter({ visible: true });
const search = (page: Page) => page.getByLabel('חיפוש ספק או מספר חשבונית');
const suppliers = (page: Page) => page.getByLabel('סינון לפי ספק');
/** What a screen reader was told last. */
const spoken = (page: Page) => page.locator('[data-live="polite"]').first();

/** The summary: beside the list a region with one name; on a phone a dialog whose name goes on with the invoice's. */
const summary = (page: Page) =>
  page
    .getByRole('region', { name: /^(תקציר החשבונית|Invoice summary)$/ })
    .or(page.getByRole('dialog', { name: /^(תקציר החשבונית|Invoice summary): / }));
const summaryText = async (page: Page) => plain(await summary(page).innerText());
const decideIn = (part: Locator) => part.getByRole('link', { name: 'להחלטה', exact: true });
const deskHref = (key: Key, gap: GapKey) => `/dashboard/approvals?invoice=${fx.inv[key]}&sel=${fx.gap[gap]}`;
/** Opens the summary of a row: its name and its address are there at once, what the server adds is polled (`expectSays`). */
async function openSummary(page: Page, key: Key) {
  await row(page, key).click();
  await expect(summary(page)).toContainText(PREFIX + key);
  await expect(page).toHaveURL(new RegExp(`[?&]sel=${fx.inv[key]}(&|$)`));
}

/** The filled buttons in the viewport, by the density meter's own rule (e2e/ia/meter.ts:83-114). */
const filled = (page: Page) =>
  page.evaluate(() => {
    const rgb = getComputedStyle(document.documentElement).getPropertyValue('--c-primary-bold').trim().split(/\s+/).join(', ');
    return [...document.querySelectorAll<HTMLElement>('main button, main a')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return el.checkVisibility() && r.bottom > 0 && r.top < innerHeight && getComputedStyle(el).backgroundColor === `rgb(${rgb})`;
      })
      .map((el) => el.innerText.trim());
  });

/** The elements that print a figure, or that a day to pay by has passed, in red or in amber: money is ink (SPEC §2.3; DS3-03 `dangerColours`). */
const alarmFigures = (page: Page) =>
  page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const names = ['danger', 'warn'].flatMap((family) => ['', '-bold', '-bold-hover', '-dot'].map((shade) => `--c-${family}${shade}`));
    const alarm = new Set(names.map((name) => `rgb(${root.getPropertyValue(name).trim().split(/\s+/).join(', ')})`));
    return [...document.querySelectorAll<HTMLElement>('main *')]
      .filter((el) => el.checkVisibility() && alarm.has(getComputedStyle(el).color) && [...el.childNodes].some((n) => n.nodeType === 3 && /\d|באיחור|Overdue/.test(n.textContent ?? '')))
      .map((el) => el.innerText.trim().slice(0, 60));
  });

/** What the list draws in green: the dot, or a text or a ground whose green stands out from its red and its blue. A link has the brand's green. */
const greens = (page: Page) =>
  page.evaluate(() => {
    const green = (colour: string) => {
      const [r = 0, g = 0, b = 0, a = 1] = (colour.match(/[\d.]+/g) ?? []).map(Number);
      return a > 0 && g > r + 12 && g > b + 12;
    };
    return [...document.querySelectorAll<HTMLElement>('main [data-dot="ok"], main tbody *, main [data-testid="invoice-summary"] *, main button[data-place], main button[data-place] *')]
      .filter((el) => el.checkVisibility() && !el.closest('a') && (el.dataset.dot === 'ok' || green(getComputedStyle(el).color) || green(getComputedStyle(el).backgroundColor)))
      .map((el) => `${el.tagName} ${(el.textContent ?? '').trim().slice(0, 60)}`);
  });

/** The ₪ that say no VAT basis: neither in their own line, nor, for a cell at a desk, in the head of its column. */
const baseless = (page: Page) =>
  page.evaluate(() => {
    const says = (el: Element | null) => el != null && el.checkVisibility() && /מע״מ|VAT/.test((el as HTMLElement).innerText);
    const texts = document.createTreeWalker(document.querySelector('main')!, NodeFilter.SHOW_TEXT);
    const out: string[] = [];
    while (texts.nextNode()) {
      const el = texts.currentNode.parentElement!;
      if (!texts.currentNode.textContent!.includes('₪') || !el.checkVisibility()) continue;
      const cell = el.closest<HTMLElement>('td');
      const col = cell?.dataset.col ?? cell?.dataset.totalsCell;
      const unit = el.closest<HTMLElement>('td, th, p, button, dl > div');
      if (!says(unit) && !(col && says(document.querySelector(`th[data-col="${col}"]`)))) out.push((unit ?? el).innerText.trim().slice(0, 80));
    }
    return out;
  });

/** Amounts whose ₪ is not at the left of its digits, by their boxes: `<Money split>` draws the two in elements of their own. */
const shekelNotLeft = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('main [data-money="cur"]')]
      .filter((el) => el.checkVisibility())
      .flatMap((sign) => {
        const amount = sign.parentElement!;
        const texts = document.createTreeWalker(amount, NodeFilter.SHOW_TEXT);
        const digits = document.createRange();
        while (texts.nextNode()) {
          const at = texts.currentNode.textContent!.search(/\d/);
          if (at < 0) continue;
          digits.setStart(texts.currentNode, at);
          digits.setEnd(texts.currentNode, at + 1);
          break;
        }
        return sign.getBoundingClientRect().right <= digits.getBoundingClientRect().left + 1 ? [] : [amount.innerText];
      }),
  );

/**
 * Every axe finding of the screen, at every level (INV-03). The side menu is DS3-02's: on main its link fails
 * label-content-name-mismatch ("תנאים" shown, "תנאי שימוש" named), reported in the pull request; a11y.spec.ts has it.
 */
async function axe(page: Page): Promise<string[]> {
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      { exclude: [['nextjs-portal'], ['[data-testid="sidebar"]']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } },
    );
    return res.violations.flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact}) @ ${n.target.join(' ')}`));
  });
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** a11y.spec's touch rule on the screen's content: 44×44, links inside running text exempt (INV-03). */
const smallTargets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('main :is(button, select, input, summary, a[href], [role=button])')]
      .filter((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1 || s.visibility === 'hidden' || el.closest('.sr-only')) return false;
        if (el.tagName === 'A' && s.display === 'inline') return false;
        return r.width < 44 || r.height < 44;
      })
      .map((el) => `${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)} ${el.outerHTML.slice(0, 100)}`),
  );

/* ───────────────────────────── the places and the sentence (acceptance 1-4, 6) ───────────────────────────── */

const CARD_NAME: Record<string, string> = {
  'r-owner': 'אצל הבעלים', 'r-manager': 'אצל הניהול', 'r-bookkeeper': 'אצל הנהלת החשבונות',
  wait: 'ממתינות לשיוך', dup: 'כפולה אפשרית', alloc: 'חסר מספר הקצאה', ok: 'בלי פער פתוח', paid: 'שולמו',
};
/** The third line of a card that is not a role's; a card without one has none. */
const CARD_NOTE: Record<string, string> = { alloc: 'צריך לבקש מהספק', ok: 'אחת מהן בבקשת זיכוי' };
/** The dots of month `full`: each role has a gap that blocks payment, and a missing number waits for a person. */
const CARD_DOT: Record<string, 'block' | 'warn'> = { 'r-owner': 'block', 'r-manager': 'block', 'r-bookkeeper': 'block', alloc: 'warn' };
/** What a screen reader hears before the name. */
const LEVEL = { block: 'חוסם תשלום', warn: 'אזהרה' } as const;

/** Month `full` in one sentence: how many gaps each role has is the fixture's (4 · 3 · 1), the ₪ are the server's. */
const SAYS: Record<Viewer, (mine: string, rest: string) => string> = {
  // The others' gaps are on two VAT bases: two sums are for the cards, so they are counted.
  owner: (mine) => `פערים של ${mine} מחכים לכם, ועוד 4 פערים אצל אחרים.`,
  manager: (mine) => `פערים של ${mine} מחכים לכם, ועוד 5 פערים אצל אחרים.`,
  bookkeeper: (mine, rest) => `פער של ${mine} מחכה לכם, ועוד ${rest} אצל אחרים.`,
};

for (const viewer of VIEWERS) {
  test(`${viewer}: the cards are the server's places in the module's order and add up to the month; the rows stand in the shared order, and an included page has none`, async ({ browser }) => {
    const page = await open(browser, viewer);
    const list = await listOf(page, monthNow('full'));
    const all = await cardsOf(page);
    const places = all.slice(0, -1);
    expect(places).toEqual(
      CARDS[viewer].slice(0, -1).map((id) => {
        const p = list.places.find((x) => x.id === id)!;
        const dot = CARD_DOT[id] ?? null;
        // "שולמו" too: a paid invoice whose gap is still open, as the line of the whole month counts it.
        const note = p.openCount > 0 ? gapsOfText(p.openCount, p.openAgorot, 'he') : (CARD_NOTE[id] ?? '');
        return {
          id, dot, dotDrawn: dot != null, count: p.count, total: p.totalInclVatAgorot, record: true, pressed: false,
          text: tight(`${dot ? LEVEL[dot] : ''} ${id === `r-${viewer}` ? 'אצלכם' : CARD_NAME[id]} ${p.count} ${amountText(p.totalInclVatAgorot, 'incl', 'he')} ${note}`),
        };
      }),
    );
    // Each invoice is in exactly one place, and the page included in another invoice in none.
    const placed = list.rows.filter((r) => r.place !== null);
    expect(list.rows.filter((r) => r.place === null).map((r) => keyOf(r.id))).toEqual(['INC']);
    expect(all.at(-1)).toEqual({
      id: 'all', dot: null, dotDrawn: false, count: placed.length, total: list.totals.totalInclVatAgorot, record: true, pressed: true,
      text: tight(`כל החודש ${placed.length} ${amountText(list.totals.totalInclVatAgorot, 'incl', 'he')} פערים פתוחים של ${openAmountText(list.open.openAgorot, 'he')}`),
    });
    expect([sum(places.map((c) => c.count)), sum(places.map((c) => c.total ?? NaN))]).toEqual([placed.length, list.totals.totalInclVatAgorot]);
    await expectRows(page, ORDER[viewer]);
    await page.context().close();
  });

  test(`${viewer}: one sentence says what waits and for whom, and its one filled button opens the first gap the viewer may decide`, async ({ browser }) => {
    const page = await open(browser, viewer);
    // By routing, not the card's sum: OWN has a gap at two roles, and PAIDGAP is a paid invoice's.
    const { open: gaps } = await listOf(page, monthNow('full'));
    const mine = gaps.byRouting.find((r) => r.mine)!.openAgorot;
    const rest = { excl: gaps.openAgorot.excl - mine.excl, incl: gaps.openAgorot.incl - mine.incl, vat: 0 };
    expect(await sentence(page)).toBe(plain(SAYS[viewer](openAmountText(mine, 'he')!, openAmountText(rest, 'he')!)));
    await expect(lead(page).locator('a, button')).toHaveText(['להחלטה']);
    await expect(decideIn(lead(page))).toHaveAttribute('href', deskHref(...FIRST[viewer]));
    expect(await filled(page)).toEqual(['להחלטה']);
    await page.context().close();
  });
}

test('two roles, one gap each: the sentence names the other role, the dot is red or amber, and who has nothing to decide gets no filled button', async ({ browser }) => {
  const TWO: Record<Viewer, { says: (owners: number, managers: number, when: string) => string; first: [Key, GapKey] | null }> = {
    // One basis in the whole sentence is said once.
    owner: { says: (o, m) => `פער של ${amountText(o, 'excl', 'he')} מחכה לכם, ועוד ${ils(m)} אצל הניהול.`, first: ['TWO1', 'two1'] },
    manager: { says: (o, m) => `פער של ${amountText(m, 'excl', 'he')} מחכה לכם, ועוד ${ils(o)} אצל הבעלים.`, first: ['TWO2', 'two2'] },
    bookkeeper: { says: (o, m, when) => `אין פער שמחכה לכם ${when}, ופערים של ${amountText(o + m, 'excl', 'he')} אצל אחרים.`, first: null },
  };
  for (const viewer of VIEWERS) {
    const page = await open(browser, viewer, { month: 'two' });
    const { open: gaps } = await listOf(page, monthNow('two'));
    const at = (role: Viewer) => gaps.byRouting.find((r) => r.role === role)!.openAgorot.excl;
    const { says, first } = TWO[viewer];
    expect(await sentence(page), viewer).toBe(plain(says(at('owner'), at('manager'), await inMonth(page))));
    await expect(lead(page).locator('a, button'), viewer).toHaveText([first ? 'להחלטה' : 'למסך האישורים']);
    await expect(lead(page).getByRole('link'), viewer).toHaveAttribute('href', first ? deskHref(...first) : '/dashboard/approvals');
    expect(await filled(page), viewer).toEqual(first ? ['להחלטה'] : []);
    expect((await cardsOf(page)).map((c) => [c.id, c.dot]).sort(), viewer).toEqual([['all', null], ['r-manager', 'warn'], ['r-owner', 'block']]);
    await page.context().close();
  }
});

test('the only gap is on a page open in the inbox: the sentence stays, the button is "למסך האישורים" (SPEC §8, point 24)', async ({ browser }) => {
  for (const viewer of VIEWERS) {
    const page = await open(browser, viewer, { month: 'paged' });
    const amount = openAmountText((await listOf(page, monthNow('paged'))).open.openAgorot, 'he');
    expect(await sentence(page), viewer).toBe(plain(viewer === 'owner' ? `פער של ${amount} מחכה לכם.` : `אין פער שמחכה לכם ${await inMonth(page)}, ופער של ${amount} אצל הבעלים.`));
    await expect(lead(page).locator('a, button'), viewer).toHaveText(['למסך האישורים']);
    await expect(lead(page).getByRole('link'), viewer).toHaveAttribute('href', '/dashboard/approvals');
    expect(await filled(page), viewer).toEqual([]);
    await page.context().close();
  }
});

test('a gap with no ₪ beside one that has some: the sentence and the whole month say how many they are', async ({ browser }) => {
  const SAY: Record<Viewer, (amount: string, when: string) => string> = {
    owner: (amount) => `2 פערים בסך ${amount} מחכים לכם.`,
    // The one with no ₪ is an invoice without an order under the owner's limit: management's own too (owner, 01.01.2027).
    manager: () => 'פער אחד מחכה לכם, ועוד פער אחד אצל הבעלים.',
    bookkeeper: (amount, when) => `אין פער שמחכה לכם ${when}, ו־2 פערים בסך ${amount} אצל הבעלים.`,
  };
  for (const viewer of VIEWERS) {
    const page = await open(browser, viewer, { month: 'bare' });
    const { open: gaps, totals } = await listOf(page, monthNow('bare'));
    const amount = openAmountText(gaps.openAgorot, 'he')!;
    expect([gaps.count, amount]).toEqual([2, amountText(4_000, 'excl', 'he')]);
    expect(await sentence(page), viewer).toBe(plain(SAY[viewer](amount, await inMonth(page))));
    const notes = Object.fromEntries((await cardsOf(page)).map((c) => [c.id, c.text]));
    expect(Object.keys(notes).sort(), viewer).toEqual(['all', 'r-owner', 'wait']);
    expect(notes.all, viewer).toBe(tight(`כל החודש 2 ${amountText(totals.totalInclVatAgorot, 'incl', 'he')} 2 פערים פתוחים · ${amount}`));
    await page.context().close();
  }
});

test('"none" names its month: the present one is "החודש", and a gap that waits for the viewer needs no month', async ({ browser }) => {
  for (const viewer of VIEWERS) {
    const page = await pageAs(browser, viewer);
    await page.goto('/dashboard/invoices?month=0');
    await settled(page);
    const mine = (await listOf(page, 0)).open.byRouting.find((r) => r.mine)?.count ?? 0;
    const said = await sentence(page);
    expect([/ החודש[,.]/.test(said), said.includes(await inMonth(page))], `${viewer}: ${said}`).toEqual([mine === 0, false]);
    await page.context().close();
  }
});

test('the present month leads to the newest earlier one whose gaps wait for the viewer: one quiet line with that month\'s own count, and none once there', async ({ browser }) => {
  const line = (page: Page) => page.getByTestId('register-earlier-month');
  const mineOf = ({ open: gaps }: List) => gaps.byRouting.find((r) => r.mine)?.count ?? 0;
  for (const viewer of VIEWERS) {
    const page = await pageAs(browser, viewer, { device: viewer === 'manager' ? PHONE : DESK });
    await page.goto('/dashboard/invoices?month=0');
    await settled(page);
    // By the months' own answers, from the newest one back. The fixture has one for each role, 14 months back at most.
    let back = 0;
    let count = 0;
    while (count === 0 && back < 24) count = mineOf(await listOf(page, -(back += 1)));
    expect(count, viewer).toBeGreaterThan(0);
    const there = ilMonth() - 1 - back;
    const month = new Intl.DateTimeFormat('he-IL', { timeZone: 'UTC', month: 'long', ...(back > 11 && { year: 'numeric' }) }).format(
      Date.UTC(Math.floor(there / 12), there % 12, 15),
    );
    await expect(line(page), viewer).toHaveText(count === 1 ? `מ${month} מחכה לכם עוד פער אחד.` : `מ${month} מחכים לכם עוד ${count} פערים.`);
    await expect(line(page)).toHaveAttribute('href', `/dashboard/invoices?month=-${back}`);
    const said = (await lead(page).locator('p').boundingBox())!;
    const box = (await line(page).boundingBox())!;
    expect(box.y, `${viewer}: under the sentence`).toBeGreaterThanOrEqual(said.y + said.height);
    if (viewer === 'manager') expect(box.height, 'a target of 44 px on a phone').toBeGreaterThanOrEqual(44);
    expect([await overflow(page), await axe(page)], viewer).toEqual([0, []]);

    await line(page).click();
    await expect(page).toHaveURL(new RegExp(`[?&]month=-${back}(&|$)`));
    await expect(line(page), 'an earlier month has none').toHaveCount(0);
    expect(await sentence(page), viewer).not.toMatch(/^אין/);
    await page.goBack();
    await expect(line(page)).toBeVisible();
    await page.context().close();
  }
});

test('no open gap: one quiet sentence, no button, and no card for what the month does not hold', async ({ browser }) => {
  const page = await open(browser, 'owner', { month: 'calm' });
  expect(await sentence(page)).toBe(`אין פערים פתוחים ${await inMonth(page)}.`);
  await expect(lead(page).locator('a, button')).toHaveCount(0);
  expect(await filled(page)).toEqual([]);
  expect((await listOf(page, monthNow('calm'))).counts.paid).toBe(0);
  expect((await cardsOf(page)).map((c) => c.id), 'no "שולמו", no "חסר מספר הקצאה"').toEqual(['ok', 'all']);
  await expect(card(page, 'ok')).toContainText('כולן תקינות');
  await expect(card(page, 'all')).toContainText('אין פערים פתוחים');
  await expect(countLine(page)).toHaveText('שתי החשבוניות של החודש');
  await page.context().close();
});

test('a month with no invoice says so and offers no count, no menu, no filter and no button', async ({ browser }) => {
  const page = await open(browser, 'owner', { month: 'empty' });
  await expect(page.locator('main').getByText('אין כאן חשבוניות', { exact: true })).toBeVisible();
  expect(await sentence(page)).toBe(`אין פערים פתוחים ${await inMonth(page)}.`);
  await expect(lead(page).locator('a, button')).toHaveCount(0);
  expect((await cardsOf(page)).map((c) => [c.id, c.count, c.total, c.pressed])).toEqual([['all', 0, 0, true]]);
  await expect(page.locator('main table')).toHaveCount(0);
  await expect(page.getByTestId('register-count')).toHaveCount(0);
  await expect(suppliers(page)).toHaveCount(0);
  for (const name of ['עמודות', 'צפיפות', 'ייצוא', 'נקו את הסינון', 'לכל חשבוניות החודש']) await expect(page.locator('main').getByRole('button', { name })).toHaveCount(0);
  // The way out: the months on both sides.
  await expect(page.getByTestId('register-next-month')).toHaveAttribute('href', address('calm'));
  await page.context().close();
});

test('a month of invoices that were not read prints no ₪ at all, and says so in the rows and in the summary', async ({ browser }) => {
  const page = await open(browser, 'owner', { month: 'unread' });
  await expect.poll(async () => (await shown(page)).sort(), 'neither has a date, so their order is by id').toEqual(['CHECK', 'FAILED']);
  expect(await columnOf(page, ['FAILED', 'CHECK'], 'who')).toEqual({ FAILED: 'הקריאה נכשלה', CHECK: 'ממתינה לבדיקה' });
  expect(await columnOf(page, ['FAILED', 'CHECK'], 'total')).toEqual({ FAILED: 'לא זמין', CHECK: 'לא זמין' });
  expect((await cardsOf(page)).map((c) => [c.id, c.total, c.text])).toEqual([
    ['wait', null, tight('ממתינות לשיוך 2')],
    ['all', null, tight('כל החודש 2 אין פערים פתוחים')],
  ]);
  expect(plain(await page.locator('[data-totals-cell="total"]').innerText())).toBe('לא זמין');
  expect(await visibleTotal(page)).toBe(0);
  await openSummary(page, 'FAILED');
  await expect(summary(page)).toContainText('ספק לא זוהה');
  await expect(summary(page)).toContainText('הקריאה נכשלה');
  expect(plain(await page.locator('main').innerText()), 'an unknown sum is never ₪0').not.toMatch(/₪|0\.00/);
  await page.context().close();
});

test('the head names the month, and the foot sums what is shown, each VAT basis apart', async ({ browser }) => {
  const page = await open(browser, 'owner');
  const list = await listOf(page, monthNow('full'));
  await expect(page.getByRole('heading', { level: 1, name: 'חשבוניות', exact: true })).toBeVisible();
  // Not rows[0]: the server sorts by date descending, which puts a row with no date first.
  const dated = new Date(list.rows.find((r) => r.invoiceDate != null)!.invoiceDate!);
  const month = new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric', timeZone: list.timeZone }).format(dated);
  expect(plain(await page.getByTestId('register-month').innerText())).toBe(plain(month));
  await expect(page.getByRole('link', { name: 'החודש הקודם' })).toHaveAttribute('href', address('paged'));
  await expect(page.getByRole('link', { name: 'החודש הבא' })).toHaveAttribute('href', `/dashboard/invoices?month=${monthNow('full') + 1}`);

  // What the rows print: a gap of an invoice that waits for its link is not known yet, and a duplicate's ₪ includes VAT.
  const printed = list.rows.filter((r) => r.place !== null && r.place !== 'wait' && r.gapAgorot > 0);
  const [incl, excl] = [printed.filter((r) => r.state === 'held_duplicate'), printed.filter((r) => r.state !== 'held_duplicate')].map((all) => sum(all.map((r) => r.gapAgorot)));
  const total = list.totals.totalInclVatAgorot;
  const foot = page.locator('tfoot [data-totals]');
  await expect(foot).toContainText(`סך הכול, ${ORDER.owner.length} חשבוניות`);
  expect(tight(await foot.locator('[data-totals-cell="total"]').innerText())).toBe(tight(ils(total)));
  const gap = foot.locator('[data-totals-cell="gap"]');
  expect(tight(await gap.innerText())).toBe(tight(`${ils(excl!)} ${amountText(incl!, 'incl', 'he')}`));
  // The sum on another basis asks for no width of its own: it would take it from the reasons, and their rows would be a line higher.
  const width = () => page.locator('tbody [data-col="gap"]').first().evaluate((el) => el.getBoundingClientRect().width);
  const drawn = await width();
  await gap.locator('> span').filter({ visible: true, hasText: 'כולל מע״מ' }).evaluate((el) => { el.style.display = 'none'; });
  expect(Math.abs((await width()) - drawn), 'the foot widens the column of the gaps').toBeLessThan(1);
  expect(tight(await foot.innerText())).toContain(tight(`פתוח ${openAmountText(list.open.openAgorot, 'he')}`));
  // `totals.gapAgorot` adds amounts on two VAT bases: it is no sum of this foot.
  expect(tight(await foot.innerText())).not.toContain(tight(ils(list.totals.gapAgorot)));
  expect(await visibleTotal(page)).toBe(total);
  await page.context().close();
});

/* ───────────────────────────── the rows (acceptance 5, 10, 14) ───────────────────────────── */

/** Each row's state: its tone, the pill that is drawn for it, its word. */
const statesOf = async (page: Page) => {
  const found = await rows(page).evaluateAll((els) =>
    els.map((el) => {
      const state = el.querySelector<HTMLElement>('[data-testid="invoice-state"]')!;
      return [el.getAttribute('data-row-id'), [state.dataset.tone, state.querySelector<HTMLElement>('[data-pill]')?.dataset.pill ?? null, state.innerText.trim()]] as const;
    }),
  );
  return Object.fromEntries(found.map(([id, state]) => [keyOf(id), state]));
};
const STATES = Object.fromEntries(Object.entries(STATE).map(([key, [tone, word]]) => [key, [tone, PILL[tone], word]]));

test('every row says its state, with whom its gap is, since when and why, or what was decided; nothing is red money, green or a dash', async ({ browser }) => {
  const page = await open(browser, 'owner');
  const list = await listOf(page, monthNow('full'));
  const wait = (key: Key) => plain(waitText(new Date(list.rows.find((r) => r.id === fx.inv[key])!.holding!.since), new Date(), 'he', list.timeZone));
  const why = 'חיוב על יותר ממה שהתקבל חוסם תשלום.';
  expect(await columnOf(page, ORDER.owner, 'who')).toEqual({
    PAGE: `אצלכם · ${wait('PAGE')} ${why}`,
    OWN: `אצלכם · ${wait('OWN')} ${why}`,
    OWN2: `אצלכם · ${wait('OWN2')}`,
    DUP: `אצל הנהלת החשבונות · ${wait('DUP')}`,
    MGRB: `אצל הניהול · ${wait('MGRB')} ${why}`,
    MGR: `אצל הניהול · ${wait('MGR')}`,
    CONS: 'מחכה לשחרור לתשלום',
    WAIT: 'מחכה לשיוך להזמנה',
    HELD: `העותק מוחזק · לא ישולם ${decidedOn(list, 'HELD')} · בעלים, במקום הנהלת החשבונות`,
    CREDIT: `הפער: נוסף לבקשת הזיכוי ${decidedOn(list, 'CREDIT')} · בעלים`,
    BILLED: `הפער: שולם כפי שחויב ${decidedOn(list, 'BILLED')} · בעלים`,
    PAIDGAP: `אצלכם · ${wait('PAIDGAP')}`,
    ALLOC: '', CAR: '', NULL: '', PAID: '',
  });
  expect(await statesOf(page)).toEqual(STATES);

  // The gap: before VAT as the head says, a duplicate's with its own basis, and an empty cell where there is none or it is not known.
  const gapOf = (key: Key) => list.rows.find((r) => r.id === fx.inv[key])!.gapAgorot;
  const gaps = await columnOf(page, ORDER.owner, 'gap');
  for (const key of ['PAGE', 'OWN', 'OWN2', 'MGRB', 'MGR', 'CREDIT', 'BILLED', 'PAIDGAP'] as const) expect(tight(gaps[key]!), key).toBe(tight(ils(gapOf(key))));
  for (const key of ['DUP', 'HELD'] as const) expect(tight(gaps[key]!), key).toBe(tight(amountText(gapOf(key), 'incl', 'he')));
  for (const key of ['CONS', 'WAIT', 'ALLOC', 'CAR', 'NULL', 'PAID'] as const) expect(gaps[key], key).toBe('');

  // The time to pay: what is left, the word of one that is late, and no word for one that was paid or has no day.
  const due = await columnOf(page, ORDER.owner, 'due');
  expect(due.OWN).toMatch(/^\d{2}\.\d{2}\.\d{4} נותרו \d+ ימים$/);
  for (const key of ['ALLOC', 'MGR'] as const) expect(due[key], key).toMatch(/^\d{2}\.\d{2}\.\d{4} באיחור$/);
  for (const key of ['OWN', 'OWN2', 'ALLOC', 'MGR'] as const) expect(due[key], key).toBe(payOn(list, key));
  for (const key of ['PAID', 'PAIDGAP'] as const) expect(due[key], key).toMatch(/^\d{2}\.\d{2}\.\d{4}$/);
  expect(due.NULL).toBe('');

  // Only its number was read: the rest is said in words, and nothing is made up.
  expect(await cellOf(page, 'NULL', 'supplier')).toContain('ספק לא זוהה');
  expect(await cellOf(page, 'NULL', 'total')).toBe('לא זמין');
  for (const key of ORDER.owner) {
    const text = await textOf(page, key);
    expect(text, key).not.toMatch(/(^| )0(\.00)? ₪|null|undefined|NaN|Invalid|1970|[–—]/);
    expect(bare(text), `${key}: ₪ beside every amount`).toEqual([]);
  }
  expect(await baseless(page), 'every ₪ has its VAT basis').toEqual([]);
  expect(await alarmFigures(page), 'no figure is red or amber').toEqual([]);
  expect(await greens(page), 'a clean or a paid invoice is plain text').toEqual([]);
  await page.context().close();
});

test('the colour of a state is the invoice\'s and not the viewer\'s: a gap that blocks is red also where the manager\'s own gap in it only warns', async ({ browser }) => {
  const page = await open(browser, 'manager');
  expect(await statesOf(page)).toEqual(STATES);
  await page.context().close();
});

test('the role a row names is the one that invoices.holding returns for its invoice', async ({ browser }) => {
  const page = await open(browser, 'bookkeeper');
  const keys = ORDER.bookkeeper.slice(0, 6);
  const held = await ask<{ invoiceId: string; holding: { role: Viewer } }[]>(page, 'invoices.holding', { invoiceIds: keys.map((key) => fx.inv[key]) });
  for (const key of keys) {
    const { role } = held.find((entry) => entry.invoiceId === fx.inv[key])!.holding;
    const named = { owner: 'אצל הבעלים', manager: 'אצל הניהול', bookkeeper: 'אצלכם' }[role];
    expect((await cellOf(page, key, 'who')).split(' · ')[0], key).toBe(named);
  }
  await page.context().close();
});

test('the bookkeeper reads dense rows with the ₪ in the heads, until another density is chosen', async ({ browser }) => {
  const page = await open(browser, 'bookkeeper');
  const list = await listOf(page, monthNow('full'));
  const of = (key: Key) => list.rows.find((r) => r.id === fx.inv[key])!;
  const total = of('OWN').totalInclVatAgorot;
  const head = (col: Column) => page.locator(`thead [data-col="${col}"]`);
  await expect(page.locator('main table')).toHaveAttribute('data-dense', '');
  await expect(head('total')).toHaveText('סכום, ₪ כולל מע״מ');
  await expect(head('gap')).toHaveText('פער, ₪ לפני מע״מ');
  expect(await cellOf(page, 'OWN', 'total')).toBe(plain(ils(total).replace('₪', '')));
  expect(await cellOf(page, 'OWN', 'gap')).toBe(plain(ils(of('OWN').gapAgorot).replace('₪', '')));
  // A basis other than the head's is said in the row, ₪ and all: a duplicate's amount includes VAT.
  expect(tight(await cellOf(page, 'DUP', 'gap'))).toBe(tight(amountText(of('DUP').gapAgorot, 'incl', 'he')));
  expect(await baseless(page)).toEqual([]);

  const trigger = page.getByRole('button', { name: 'צפיפות', exact: true });
  await trigger.click();
  await page.getByRole('radio', { name: 'רגילה' }).click(); // no check(): the menu closes with the choice
  await expect(trigger, 'the menu closes and gives the focus back').toBeFocused();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page).toHaveURL(/[?&]d=default(&|$)/);
  await expect(page.locator('main table')).not.toHaveAttribute('data-dense');
  await expect(head('total')).toHaveText('סכום כולל מע״מ');
  expect(tight(await cellOf(page, 'OWN', 'total'))).toBe(tight(ils(total)));
  await page.context().close();
});

test('the owner and the manager read ₪ beside every amount, a dense table included', async ({ browser }) => {
  for (const viewer of ['owner', 'manager'] as const) {
    const page = await open(browser, viewer, { cookies: { rm_density: 'compact' } });
    await expect(page.locator('main table')).toHaveAttribute('data-dense', '');
    await expect(page.locator('main thead')).toContainText('סכום כולל מע״מ');
    await expect(page.locator('main thead')).not.toContainText('₪');
    expect(await cellOf(page, 'OWN', 'total'), viewer).toContain('₪');
    for (const key of ORDER[viewer]) expect(bare(await textOf(page, key)), `${viewer}, ${key}`).toEqual([]);
    await page.context().close();
  }
});

/* ───────────────────────────── search, filter, cards, addresses (acceptance 7, 12) ───────────────────────────── */

test('the search: a number key by key, with and without its dash, or part of a supplier\'s name; an empty result clears back to it', async ({ browser }) => {
  const page = await open(browser, 'owner');
  const list = await listOf(page, monthNow('full'));
  const total = ORDER.owner.length;
  await expect(countLine(page)).toHaveText(`כל ${total} החשבוניות של החודש`);
  await search(page).click();
  await page.keyboard.type(`${PREFIX}OWN`); // key by key: the caret stays
  await expect(search(page)).toHaveValue(`${PREFIX}OWN`);
  await expectRows(page, ['OWN', 'OWN2']);
  await expect(countLine(page)).toHaveText(`מוצגות 2 מתוך ${total}`);
  await expect(spoken(page), 'said once the typing rests').toHaveText(`מוצגות 2 מתוך ${total}`);
  await page.keyboard.type('2');
  await expect(countLine(page)).toHaveText(`מוצגת חשבונית אחת מתוך ${total}`);
  await search(page).fill('inv02own');
  await expectRows(page, ['OWN', 'OWN2'], 'without the dash');
  const part = fx.suppliers[0].split(' ').at(-1)!;
  const named = list.rows.filter((r) => r.place !== null && r.supplierName?.includes(part)).map((r) => r.id);
  await search(page).fill(part);
  await expectRows(page, ORDER.owner.filter((k) => named.includes(fx.inv[k])), part);

  // The included page is no result.
  await search(page).fill(`${PREFIX}INC`);
  await expect(page.locator('main').getByText('אין חשבונית שמתאימה לסינון', { exact: true })).toBeVisible();
  await expect(countLine(page)).toHaveText(`מוצגות 0 מתוך ${total}`);
  await page.getByRole('button', { name: 'נקו את הסינון' }).click();
  await expect(search(page)).toBeFocused();
  await expect(search(page)).toHaveValue('');
  await expectRows(page, ORDER.owner);
  await page.context().close();
});

test('the supplier filter: every supplier of the month by name, "ספק לא זוהה" last; it goes along with the search and to another month', async ({ browser }) => {
  const page = await open(browser, 'owner');
  const list = await listOf(page, monthNow('full'));
  const names = [...fx.suppliers].sort(new Intl.Collator('he-IL', { numeric: true }).compare);
  await expect(suppliers(page).locator('option')).toHaveText(['כל הספקים', ...names, 'ספק לא זוהה']);
  const theirs = ORDER.owner.filter((k) => list.rows.find((r) => r.id === fx.inv[k])!.supplierName === fx.suppliers[0]);
  const sumOf = (keys: Key[]) => sum(keys.map((k) => list.rows.find((r) => r.id === fx.inv[k])!.totalInclVatAgorot));

  await suppliers(page).selectOption({ label: fx.suppliers[0] });
  await expectRows(page, theirs);
  await expect(countLine(page)).toHaveText(`מוצגות ${theirs.length} מתוך ${ORDER.owner.length}`);
  expect(await visibleTotal(page), 'the foot sums the rows shown').toBe(sumOf(theirs));
  await expect(page).not.toHaveURL(/supplier|[?&]q=/); // whom a person looks at stays out of the address
  await search(page).fill(`${PREFIX}PAID`);
  await expectRows(page, ['PAIDGAP'], 'the supplier and the search together');
  await search(page).fill('');
  await suppliers(page).selectOption({ label: 'ספק לא זוהה' });
  await expectRows(page, ['NULL']);

  await suppliers(page).selectOption({ label: fx.suppliers[0] });
  await page.getByTestId('register-prev-month').click();
  await expectRows(page, ['ONLYPAGE']);
  await expect(suppliers(page).locator('option:checked')).toHaveText(fx.suppliers[0]);
  await page.context().close();
});

test('a card shows its place and adds up to it, keeps the focus and writes the address; Back returns to the place before', async ({ browser }) => {
  const page = await open(browser, 'owner');
  for (const { id, count, total } of await cardsOf(page)) {
    await card(page, id!).click();
    await expect.poll(() => pressedCards(page), id!).toEqual([id]);
    await expect(card(page, id!)).toBeFocused();
    await expect(rows(page), id!).toHaveCount(count);
    expect(await visibleTotal(page), id!).toBe(total);
    await expect(page.locator('tfoot')).toContainText(count === 1 ? 'סך הכול, חשבונית אחת' : `סך הכול, ${count} חשבוניות`);
  }
  await expect(page, 'the whole month is no view').not.toHaveURL(/[?&]view=/);
  await card(page, 'r-manager').click();
  await expectRows(page, ['MGRB', 'MGR']);
  await expect(page).toHaveURL(/[?&]view=r-manager(&|$)/);
  await expect(spoken(page)).toHaveText(`מוצגות 2 מתוך ${ORDER.owner.length}`);
  await card(page, 'paid').click();
  await expectRows(page, ['PAID', 'PAIDGAP']);
  await page.goBack();
  await expectRows(page, ['MGRB', 'MGR']);
  expect(await pressedCards(page)).toEqual(['r-manager']);
  await page.context().close();
});

test('an invoice\'s link leads back to this list: its month, and the place when one was chosen', async ({ browser }) => {
  const page = await open(browser, 'owner');
  const link = summary(page).getByRole('link', { name: 'פתחו את החשבונית' });
  const href = (key: Key, view = '') => `/dashboard/invoices/${fx.inv[key]}?from=register${view}&month=${monthNow('full')}`;
  // From the whole month there is no place in the address, so the way back is the whole month.
  await openSummary(page, 'MGR');
  await expect(link).toHaveAttribute('href', href('MGR'));
  await card(page, 'r-manager').click();
  await openSummary(page, 'MGR');
  await expect(link).toHaveAttribute('href', href('MGR', '&view=r-manager'));
  // An old address that covers several places: the row's own.
  await page.goto(address('full', `&view=review&sel=${fx.inv.DUP}`));
  await settled(page);
  await expect(link).toHaveAttribute('href', href('DUP', '&view=r-bookkeeper'));
  await page.context().close();
});

test('every old ?view= still opens its rows and presses the cards it covered; "ללא מספר הקצאה" has no card, but a name and a way back', async ({ browser }) => {
  const page = await open(browser, 'owner');
  for (const [view, { rows: keys, pressed }] of Object.entries(OLD_VIEWS)) {
    await page.goto(address('full', `&view=${view}`));
    await drawn(page);
    await expectRows(page, keys, view);
    expect(await pressedCards(page), view).toEqual(pressed);
  }
  // One of three pressed cards narrows to its own place.
  await page.goto(address('full', '&view=review'));
  await settled(page);
  await card(page, 'r-owner').click();
  await expectRows(page, ['PAGE', 'OWN', 'OWN2']);
  expect(await pressedCards(page)).toEqual(['r-owner']);

  await page.goto(address('full', '&view=noAllocation'));
  await settled(page);
  await expect(page.locator('main').getByText('ללא מספר הקצאה', { exact: true })).toBeVisible();
  await expect(countLine(page)).toHaveText(`מוצגות ${ORDER.owner.length - 1} מתוך ${ORDER.owner.length}`);
  await page.getByRole('button', { name: 'לכל חשבוניות החודש' }).click();
  await expectRows(page, ORDER.owner);
  await expect(page).not.toHaveURL(/[?&]view=/);
  await expect(card(page, 'all'), 'the button is gone, and the focus not with it: it is on the card that was pressed').toBeFocused();
  await page.context().close();
});

test('?view=lines and ?view=intake: the lists that are no place of the month, their numbers, and the way there and back', async ({ browser }) => {
  const page = await open(browser, 'owner');
  const needs = await ask<{ count: number; rows: { id: string }[] }>(page, 'invoices.needsLines');
  const extra = page.getByRole('group', { name: 'רשימות נוספות' }).getByRole('button', { name: /^להשלמת שורות/ });
  expect(plain(await extra.innerText())).toBe(`להשלמת שורות ${needs.count.toLocaleString('he-IL')}`);
  await expect(extra).toHaveAttribute('aria-pressed', 'false');
  const steps = await page.evaluate(() => history.length);
  await extra.focus();
  for (let i = 0; i < 10; i += 1) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page).toHaveURL(/[?&]view=lines(&|$)/);
  expect(await page.evaluate(() => history.length), 'Enter held on the button presses it once').toBe(steps + 1);
  await expect(extra).toHaveAttribute('aria-pressed', 'true');
  await expect(extra, 'the same button, drawn anew').toBeFocused();
  await expect(page.locator('button[data-place]')).toHaveCount(0);
  const lines = page.getByTestId('register-lines').getByTestId('register-lines-row');
  await expect(lines).toHaveCount(needs.rows.length);
  const line = (key: Key) => page.locator(`[data-testid="register-lines-row"][href="/dashboard/invoices/${fx.inv[key]}?from=register&view=lines"]`);
  await expect(line('FAILED')).toContainText('הקריאה נכשלה');
  await expect(line('FAILED')).toContainText('להשלמת השורות');
  await expect(line('CHECK')).toContainText('לבדיקה');
  await expect(line('CHECK').getByTestId('register-lines-reasons')).toContainText('נראה כמו קבלה');
  expect(plain(await page.locator('main').innerText()), 'nothing was read, so no ₪').not.toContain('₪');
  await page.getByRole('button', { name: 'לכל חשבוניות החודש' }).click();
  await expectRows(page, ORDER.owner);
  await expect(page.locator('button[data-place="all"]'), 'what the press has chosen, with a ring').toBeFocused();

  await page.goto(address('full', '&view=intake'));
  await settled(page);
  await expect(page.getByRole('button', { name: /^נכנסות/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('מסמכים שהגיעו ומחכים לכם בתיבה הנכנסת.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'לתיבה הנכנסת' })).toHaveAttribute('href', '/dashboard/inbox?filter=needs_review');
  await page.context().close();

  // The bookkeeper reads them and completes none.
  const reader = await open(browser, 'bookkeeper', { query: '&view=lines' });
  await expect(reader.locator(`[data-testid="register-lines-row"][href*="${fx.inv.FAILED}"]`)).toContainText('לצפייה');
  await reader.context().close();
});

/* ───────────────────────────── the summary (acceptance 8, 12) ───────────────────────────── */

/** Every tRPC POST the page sends (a mutation), by procedure (DS3-04 `recordTrpc`). */
function mutations(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (req) => {
    const { pathname } = new URL(req.url());
    if (req.method() === 'POST' && pathname.startsWith('/api/trpc/')) calls.push(decodeURIComponent(pathname.slice('/api/trpc/'.length)));
  });
  return calls;
}

/** The open summary says all of this. Polled: it is read once the row stood open; as one text: its parts are elements of their own. */
async function expectSays(page: Page, parts: string[], why = '') {
  for (const part of parts) await expect.poll(async () => tight(await summaryText(page)), `${why} ${part}`).toContain(tight(part));
}

test('a row opens its summary beside the list: the calculation, the desk on this very gap, the open page first, and no decision', async ({ browser }) => {
  const page = await pageAs(browser, 'owner');
  const errors = collectPageErrors(page);
  const sent = mutations(page);
  await page.goto(address('full'));
  await settled(page);
  await openSummary(page, 'OWN');
  await expectRows(page, ORDER.owner, 'the list stays');
  await expect(row(page, 'OWN')).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[aria-modal="true"]').filter({ visible: true }), 'beside the list, over nothing').toHaveCount(0);
  const total = (await listOf(page, monthNow('full'))).rows.find((r) => r.id === fx.inv.OWN)!.totalInclVatAgorot;
  await expectSays(page, [
    fx.suppliers[0], 'פער פתוח', `סכום, כולל מע״מ ${ils(total)}`, 'חיוב על יותר ממה שהתקבל · גבינת פטה',
    // The invoice has no order, so the unit of what was received is not known, nor that of the difference: the bill's own unit,
    // the ₪ alone, and all that is open on the invoice.
    `חויבו 8 ק״ג, התקבלו 5 פער של ${amountText(6000, 'excl', 'he')}`, `2 פערים פתוחים · ${amountText(8500, 'excl', 'he')}`,
  ]);
  await expect(decideIn(summary(page))).toHaveAttribute('href', deskHref('OWN', 'ownO'));
  expect(await filled(page), 'one filled button, the sentence\'s').toEqual(['להחלטה']);
  expect(await baseless(page)).toEqual([]);
  expect(await alarmFigures(page), 'the calculation is ink too').toEqual([]);

  // A price above the expected: quantity times difference, exactly the gap.
  await openSummary(page, 'OWN2');
  await expectSays(page, [
    'מחיר גבוה מהמצופה · עגבניות שרי', `${ils(2250)} במקום ${ils(2000)}, 12.5% יותר`, `8 ק״ג × ${ils(250)} = ${amountText(2000, 'excl', 'he')}`,
  ]);
  await expect(decideIn(summary(page))).toHaveAttribute('href', deskHref('OWN2', 'own2'));

  // A page of it waits in the inbox: the link to the page, and none to the desk.
  await openSummary(page, 'PAGE');
  await expect(summary(page).getByRole('link', { name: 'להחלטה על העמוד' })).toHaveAttribute('href', `/dashboard/inbox/compare?invoice=${fx.inv.PAGE}`);
  await expect(decideIn(summary(page))).toHaveCount(0);

  // No decision control on the screen, and none was sent.
  expect(DECISIONS).toContain('שלמו כפי שחויב');
  // From the start of a button's name: a card may say 'אחת מהן בבקשת זיכוי' in the middle of its own.
  for (const name of DECISIONS) await expect(page.locator('main').getByRole('button', { name: new RegExp(`^${name}`) })).toHaveCount(0);
  await summary(page).getByRole('button', { name: 'סגירת התקציר' }).click();
  await expect(summary(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]sel=/);
  expect(sent).toEqual([]);
  expect(faults(errors)).toEqual([]);
  await page.context().close();
});

test('the summary of an invoice with no gap to decide: what was decided, by whom, or what it waits for, and never "להחלטה"', async ({ browser }) => {
  const page = await open(browser, 'owner');
  const list = await listOf(page, monthNow('full'));
  const STORY: Partial<Record<Key, string[]>> = {
    CREDIT: [`נוסף לבקשת הזיכוי · ${amountText(5000, 'excl', 'he')}`, `${decidedOn(list, 'CREDIT')} · בעלים`],
    BILLED: [`הפער נסגר, שולם כפי שחויב · פער של ${amountText(1500, 'excl', 'he')}`, `${decidedOn(list, 'BILLED')} · בעלים · המחיר עודכן בהסכמה`],
    HELD: [`העותק מוחזק · לא ישולם · ${amountText(23_600, 'incl', 'he')}`, `${decidedOn(list, 'HELD')} · בעלים, במקום הנהלת החשבונות`],
    WAIT: ['החשבונית מחכה לשיוך להזמנה.', 'עד השיוך היא לא נספרת בדליפה או בהוצאה.'],
    CONS: ['חשבונית מרכזת.', 'בעלים או ניהול משחררים אותה לתשלום במסך החשבונית.'],
    ALLOC: ['בלי פער פתוח', 'חסר מספר הקצאה'],
    CAR: ['בלי פער פתוח'],
    NULL: ['ספק לא זוהה', 'בלי פער פתוח'],
    PAID: ['שולמה'],
  };
  for (const [key, parts] of Object.entries(STORY) as [Key, string[]][]) {
    await openSummary(page, key);
    await expectSays(page, parts, key);
    await expect(summary(page).getByRole('link'), key).toHaveText(['פתחו את החשבונית']);
    // A copy that will not be paid is not to be paid by any day.
    if (key === 'HELD') await expect(summary(page)).not.toContainText('לתשלום עד');
    expect(await summaryText(page), key).not.toMatch(/(^| )0(\.00)? ₪|null|undefined|NaN|Invalid|חלק מהנתונים/);
    expect(await greens(page), key).toEqual([]);
  }
  await page.context().close();
});

test('?sel= opens the summary on load; a role that may not decide the gap reads who does', async ({ browser }) => {
  for (const [viewer, key, says] of [['bookkeeper', 'MGR', 'ההחלטה אצל הניהול.'], ['manager', 'OWN2', 'ההחלטה אצל הבעלים.']] as const) {
    const page = await pageAs(browser, viewer);
    const errors = collectPageErrors(page);
    await page.goto(address('full', `&sel=${fx.inv[key]}`));
    await settled(page);
    await expect(summary(page)).toContainText(PREFIX + key);
    await expect(row(page, key)).toHaveAttribute('aria-current', 'true');
    await expect(row(page, key), 'its row is the one in the tab order').toHaveAttribute('tabindex', '0');
    await expect(summary(page).getByText(says, { exact: true })).toBeVisible();
    await expect(summary(page).getByRole('link'), viewer).toHaveText(['פתחו את החשבונית']);
    expect(faults(errors), viewer).toEqual([]);
    await page.context().close();
  }
});

/* ───────────────────────────── columns and the export ───────────────────────────── */

/** A CSV as a spreadsheet reads it: a quoted cell may hold a comma, a quote or a line's end. */
function csvLines(text: string): string[][] {
  const lines: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' && quoted && text[i + 1] === '"') cell += text[++i];
    else if (c === '"') quoted = !quoted;
    else if (quoted || (c !== ',' && c !== '\r' && c !== '\n')) cell += c;
    else if (c !== '\r') {
      lines.at(-1)!.push(cell);
      cell = '';
      if (c === '\n') lines.push([]);
    }
  }
  lines.at(-1)!.push(cell);
  return lines;
}

test('columns and the CSV: a file of what the list shows, each VAT basis in a column of its own, under a total equal to the foot\'s', async ({ browser }) => {
  const page = await open(browser, 'owner');
  const list = await listOf(page, monthNow('full'));
  const totals = Object.fromEntries(list.rows.map((r) => [keyOf(r.id), r.totalInclVatAgorot]));
  const save = async () => {
    await page.getByRole('button', { name: 'ייצוא', exact: true }).click();
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'הורדת CSV (Excel)' }).click()]);
    const [day, month, year] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem' }).format(new Date()).split('/');
    expect(file.suggestedFilename()).toBe(`invoice-register-${day}-${month}-${year}.csv`);
    const bytes = readFileSync(await file.path());
    expect([...bytes.subarray(0, 3)], 'the byte order mark: Excel reads the Hebrew').toEqual([0xef, 0xbb, 0xbf]);
    const lines = csvLines(bytes.subarray(3).toString('utf8'));
    // Five lines that say what this is, an empty one, the heads, one per invoice, the totals.
    expect(lines.slice(0, 6).map((l) => l[0])).toEqual(['רשימת החשבוניות של החודש', 'תקופה', 'היקף', 'סינון', 'הופק', '']);
    return { period: lines[1]![1]!, scope: lines[2]![1]!, filters: lines[3]![1]!, heads: lines[6]!, body: lines.slice(7, -1), foot: lines.at(-1)! };
  };
  const agorot = (shekels: string | undefined) => Math.round(Number(shekels) * 100);

  const all = await save();
  expect(all.period).toBe(plain(await page.getByTestId('register-month').innerText()));
  expect([all.scope, all.filters]).toEqual(['כל החודש', 'ללא']);
  expect(all.heads).toEqual(['ספק', 'מספר', 'תאריך', 'סכום כולל מע״מ (₪)', 'לתשלום עד', 'מצב', 'אצל מי ולמה', 'פער לפני מע״מ (₪)', 'פער כולל מע״מ (₪)']);
  expect(all.body.map((l) => l[1]!.replace(PREFIX, ''))).toEqual(ORDER.owner);
  expect(all.body.map((l) => l[3])).toEqual(ORDER.owner.map((k) => (k === 'NULL' ? 'לא זמין' : String(totals[k]! / 100))));
  expect([agorot(all.foot[3]), agorot(all.foot[7]), agorot(all.foot[8])]).toEqual([await visibleTotal(page), ...[7, 8].map((i) => sum(all.body.map((l) => agorot(l[i] || '0'))))]);
  expect(all.foot[0]).toBe(`סך הכול, ${ORDER.owner.length} חשבוניות`);
  // On the screen a place says it; a file has no places, so the row does.
  expect(all.body.filter((l) => l[6] === 'חסר מספר הקצאה').map((l) => l[1])).toEqual([`${PREFIX}ALLOC`]);

  // A column goes out of the table and out of the file; the menu stays open, and Escape leaves it on its button.
  const trigger = page.getByRole('button', { name: 'עמודות', exact: true });
  await trigger.click();
  await expect(page.locator('main fieldset label')).toHaveText(['מספר', 'תאריך', 'סכום כולל מע״מ', 'לתשלום עד', 'מצב', 'פער לפני מע״מ']);
  await page.getByRole('checkbox', { name: 'תאריך' }).uncheck();
  await page.getByRole('checkbox', { name: 'לתשלום עד' }).uncheck();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(page.locator('main thead th')).toHaveText(['ספק', 'מספר', 'סכום כולל מע״מ', 'מצב', 'אצל מי ולמה', 'פער לפני מע״מ']);
  await expect(page).toHaveURL(/[?&]cols=/);
  await card(page, 'r-manager').click();
  await search(page).fill(`${PREFIX}MGRB`);
  await expectRows(page, ['MGRB']);
  const some = await save();
  expect([some.scope, some.filters]).toEqual(['אצל הניהול', `${PREFIX}MGRB`]);
  expect(some.heads).toEqual(['ספק', 'מספר', 'סכום כולל מע״מ (₪)', 'מצב', 'אצל מי ולמה', 'פער לפני מע״מ (₪)']);
  expect(some.body.map((l) => [l[1], agorot(l[2])])).toEqual([[`${PREFIX}MGRB`, totals.MGRB]]);
  expect([some.foot[0], agorot(some.foot[2])]).toEqual(['סך הכול, חשבונית אחת', await visibleTotal(page)]);

  await trigger.click();
  await page.getByRole('checkbox', { name: 'תאריך' }).check();
  await page.getByRole('checkbox', { name: 'לתשלום עד' }).check();
  await expect(page, 'every column again: nothing to keep in the address').not.toHaveURL(/[?&]cols=/);
  await page.context().close();
});

/* ───────────────────────────── phone, widths, languages, axe (acceptance 10, 11, 13, 14) ───────────────────────────── */

test('a phone: eight rows, all of them, fewer again; ₪ and its basis on every amount; the sheet at the foot; 44 px; no sideways scroll at 390 and 360', async ({ browser }) => {
  const total = ORDER.owner.length;
  const page = await open(browser, 'owner', { device: PHONE });
  await expectRows(page, ORDER.owner.slice(0, 8));
  await expect(countLine(page)).toHaveText(`מוצגות 8 מתוך ${total}`);
  const own = tight(await textOf(page, 'OWN'));
  const { totalInclVatAgorot, gapAgorot } = (await listOf(page, monthNow('full'))).rows.find((r) => r.id === fx.inv.OWN)!;
  expect(own).toContain(tight(amountText(totalInclVatAgorot, 'incl', 'he')));
  expect(own).toContain(tight(`פער לפני מע״מ ${ils(gapAgorot)}`));

  await openSummary(page, 'OWN');
  // The sheet stands at the foot, at most 72 % high, and the tapped row is whole above it.
  await expect
    .poll(async () => {
      const [sheet, tapped] = [await summary(page).boundingBox(), await row(page, 'OWN').boundingBox()];
      if (!sheet || !tapped) return [];
      return [Math.round(sheet.y + sheet.height) >= 844 - 1, sheet.height <= 844 * 0.72 + 1, tapped.y >= 0, tapped.y + tapped.height <= sheet.y + 1];
    })
    .toEqual([true, true, true, true]);
  await expect(decideIn(summary(page))).toHaveAttribute('href', deskHref('OWN', 'ownO'));
  expect(await axe(page), 'the sheet').toEqual([]);
  expect(await smallTargets(page), 'the sheet').toEqual([]);
  await summary(page).getByRole('button', { name: 'סגירה', exact: true }).click();
  await expect(summary(page)).toHaveCount(0);

  await page.getByRole('button', { name: `הציגו את כל ${total}` }).click();
  await expectRows(page, ORDER.owner);
  await expect(countLine(page)).toHaveText(`כל ${total} החשבוניות של החודש`);
  for (const key of ORDER.owner) expect(bare(await textOf(page, key)), key).toEqual([]);
  expect(await baseless(page), 'every ₪ has its VAT basis beside it').toEqual([]);
  expect(await smallTargets(page)).toEqual([]);
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: 'הציגו פחות' }).click();
  await expect(rows(page)).toHaveCount(8);

  // On a phone the cleared filter hands the focus to the first row, not to the search and its keyboard (SPEC §3.5).
  await search(page).fill(PREFIX);
  await expect(countLine(page)).toHaveText(`מוצגות 8 מתוך ${total} שמתאימות`);
  await search(page).fill('no such invoice');
  await page.getByRole('button', { name: 'נקו את הסינון' }).click();
  await expect(row(page, ORDER.owner[0]!)).toBeFocused();
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 }); // last: a resize may draw the screen again under a field being filled
    expect(await overflow(page), `at ${width}`).toBeLessThanOrEqual(0);
  }
  await page.context().close();
});

test('a phone, the bookkeeper: no dense rows, whatever was chosen, and ₪ and its basis on every amount', async ({ browser }) => {
  const page = await open(browser, 'bookkeeper', { device: PHONE, cookies: { rm_density: 'compact' } });
  await expect(rows(page)).toHaveCount(8);
  for (const key of ORDER.bookkeeper.slice(0, 6)) {
    const text = await textOf(page, key);
    expect(text, key).toMatch(/₪.*כולל מע״מ/);
    expect(bare(text), key).toEqual([]);
  }
  expect(await baseless(page)).toEqual([]);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.context().close();
});

test('a tablet has the rows of a phone, with no columns or density to choose, and keeps the file; a phone has none', async ({ browser }) => {
  const page = await open(browser, 'owner', { device: { ...PHONE, viewport: { width: 834, height: 1112 } } });
  await expect(rows(page)).toHaveCount(8);
  const menu = (name: string) => page.locator('main').getByRole('button', { name, exact: true });
  for (const name of ['עמודות', 'צפיפות']) await expect(menu(name), name).toBeHidden();
  await menu('ייצוא').tap();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'הורדת CSV (Excel)' }).tap()]);
  const lines = csvLines(readFileSync(await file.path(), 'utf8'));
  expect(lines.filter((l) => l[1]?.startsWith(PREFIX)).map((l) => l[1]!.replace(PREFIX, '')), 'every row, not the eight that are drawn').toEqual(ORDER.owner);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await smallTargets(page)).toEqual([]);
  await page.setViewportSize({ width: 767, height: 1112 });
  await expect(menu('ייצוא')).toBeHidden();
  await page.context().close();
});

/** The words of a cell that stand over the words of another cell of the same line. */
const collisions = (page: Page) =>
  page.locator('main tr').evaluateAll((lines) =>
    lines.flatMap((line) => {
      const words = [...line.children].filter((cell) => cell.checkVisibility() && cell.textContent).map((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return { text: cell.textContent, box: range.getBoundingClientRect() };
      });
      const meet = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
      return words.flatMap((a, i) => words.slice(i + 1).filter((b) => meet(a.box, b.box)).map((b) => `${a.text} | ${b.text}`));
    }),
  );

/** The VAT bases that are cut: "לפני" ends a line and the next one holds "מע״מ" alone. */
const cutBases = (page: Page) =>
  page.locator('main').evaluate((main) => {
    const cut: string[] = [];
    const texts = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode())
      for (const { index, 0: basis } of (text.nodeValue ?? '').matchAll(/(?:לפני|כולל)\sמע״מ|מע״מ\sבלבד/g)) {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + basis.length);
        const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        if (lines.size > 1) cut.push(text.nodeValue ?? '');
      }
    return cut;
  });

// Once with motion reduced, when globals.css puts off by a frame every size that has a transition: the bookkeeper's dense rows
// at 1280 wrap by the new sizes, and moved by 48 px.
for (const [width, reducedMotion, viewer] of [
  [1600, 'no-preference', 'owner'], [1440, 'no-preference', 'owner'], [1280, 'reduce', 'bookkeeper'], [1024, 'no-preference', 'owner'],
] as const) {
  // A wide desk has room for the whole table beside the summary; the others give up what the summary says.
  const wide = width === 1600;
  test(`at ${width} the summary stands beside the table, which ${wide ? 'stays whole' : 'gives up columns for it'}; the row does not move, and nothing scrolls sideways or prints over its neighbour`, async ({ browser }) => {
    const page = await open(browser, viewer, { device: { viewport: { width, height: 900 } } });
    await page.emulateMedia({ reducedMotion });
    const heads = () => page.locator('main thead th').evaluateAll((els) => els.filter((el) => el.checkVisibility()).map((el) => el.getAttribute('data-col')));
    const atRest = await heads();
    expect(atRest).toEqual(expect.arrayContaining(['supplier', 'date', 'total', 'due', 'status', 'who', 'gap']));
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await collisions(page)).toEqual([]);
    expect(await cutBases(page)).toEqual([]);

    // The cards above become one line and the rows above lose one: the pressed row stays under the pointer all the same.
    const pressed = row(page, 'MGR');
    await pressed.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const { y } = (await pressed.boundingBox())!;
    const moved = async () => Math.abs((await pressed.boundingBox())!.y - y);
    await openSummary(page, 'MGR');
    expect(await moved(), 'px, opened').toBeLessThanOrEqual(1);
    expect(await overflow(page), 'with the summary').toBeLessThanOrEqual(0);
    expect(await collisions(page), 'with the summary').toEqual([]);
    expect(await cutBases(page), 'with the summary').toEqual([]);
    // Beside the rows, not over them: the row and the summary share no column of pixels.
    const [r, s] = [(await pressed.boundingBox())!, (await summary(page).boundingBox())!];
    expect(s.x + s.width <= r.x + 1 || r.x + r.width <= s.x + 1).toBe(true);
    const beside = await heads();
    if (wide) expect(beside).toEqual(atRest);
    else for (const col of ['date', 'due']) expect(beside, col).not.toContain(col);
    expect(beside).toEqual(expect.arrayContaining(['supplier', 'total', 'status', 'who', 'gap']));
    expect(plain(await page.locator('main thead [data-col="who"]').innerText())).toBe(wide ? 'אצל מי ולמה' : 'אצל מי');
    expect((await cellOf(page, 'MGRB', 'who')).includes('חיוב על יותר ממה שהתקבל'), 'the reason').toBe(wide);
    expect(await card(page, 'r-manager').innerText().then((text) => text.includes('פער')), "the card's third line").toBe(wide);
    await page.keyboard.press('Escape');
    await expect(summary(page)).toHaveCount(0);
    expect(await moved(), 'px, closed').toBeLessThanOrEqual(1);
    if (wide) {
      // On a window wider than the page's column the summary ends with the column, and not out in the margin.
      await openSummary(page, 'MGR');
      await page.setViewportSize({ width: 1920, height: 900 });
      await expect.poll(async () => (await summary(page).boundingBox())!.x - (await register(page).boundingBox())!.x).toBe(0);
      expect(await overflow(page), 'at 1920').toBeLessThanOrEqual(0);
    }
    await page.context().close();
  });
}

test('Hebrew at 1440, three roles: ₪ at the left of its digits; axe clean, with the summary and without it', async ({ browser }) => {
  for (const viewer of VIEWERS) {
    const page = await open(browser, viewer);
    expect(await axe(page), viewer).toEqual([]);
    await openSummary(page, 'OWN');
    await expect(summary(page)).toContainText('פער של');
    expect(await expectShekelLeftOfDigits(page), viewer).toEqual([]);
    expect(await shekelNotLeft(page), viewer).toEqual([]);
    expect(await axe(page), `${viewer}, summary open`).toEqual([]);
    await page.context().close();
  }
});

test('English, three roles at 1440 and the owner on a phone: the screen\'s own words hold no Hebrew; axe clean, with the summary and without it', async ({ browser }) => {
  const HEBREW = /[\u0590-\u05ff]/;
  for (const [viewer, device] of [...VIEWERS.map((v) => [v, DESK] as const), ['owner', PHONE] as const]) {
    const page = await open(browser, viewer, { lang: 'en', device });
    await expect(page.getByRole('heading', { level: 1, name: 'Invoices', exact: true })).toBeVisible();
    await expect(lead(page).getByRole('link')).toHaveText(['Decide']);
    const { open: gaps } = await listOf(page, monthNow('full'));
    expect(await sentence(page)).toContain(plain(openAmountText(gaps.byRouting.find((r) => r.mine)!.openAgorot, 'en')));
    // Hebrew on the page is data (a supplier's name, an item, a unit): the sentence, the cards, the bar and the heads hold none.
    for (const part of [lead(page), countLine(page), page.getByRole('group', { name: /^Where the month's money is/ }), page.getByRole('group', { name: 'More lists' }), page.locator('main thead')])
      expect(plain(await part.innerText())).not.toMatch(HEBREW);
    for (const key of ['OWN', 'DUP'] as const) expect(await cellOf(page, key, 'who')).not.toMatch(HEBREW);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axe(page), viewer).toEqual([]);
    await openSummary(page, 'OWN');
    await expect(summary(page).getByRole('link', { name: 'Open the invoice' })).toBeVisible();
    expect(await axe(page), `${viewer}, summary open`).toEqual([]);
    await page.context().close();
  }
});

/* ───────────────────────────── the seeded demo, and who stays out ───────────────────────────── */

/** `?month=` of the demo's newest open gap (W2-02's rule): at a month's start the current month can be empty. */
const seededMonth = () =>
  withSql(async (sql) => {
    const [r] = await sql<{ off: number }[]>`
      select ((extract(year from (i.invoice_date at time zone 'Asia/Jerusalem')) * 12 + extract(month from (i.invoice_date at time zone 'Asia/Jerusalem')))
            - (extract(year from (now() at time zone 'Asia/Jerusalem')) * 12 + extract(month from (now() at time zone 'Asia/Jerusalem'))))::int as off
      from invoices i join match_runs m on m.invoice_id = i.id join discrepancies d on d.match_run_id = m.id join restaurants r on r.id = i.restaurant_id
      where r.name = ${DEMO_RESTAURANT_NAME} and i.invoice_number not like 'INV02%' and i.invoice_date is not null
        and d.resolution_status = 'open' and d.severity in ('warn', 'block') and d.delta_amount > 0
      order by i.invoice_date desc limit 1`;
    expect(r, 'the seed holds an invoice with an open gap').toBeTruthy();
    return r!.off;
  });

test('the seeded demo, three roles: the screen and the server agree on the cards, the rows and their order', async ({ browser }) => {
  const month = await seededMonth();
  for (const viewer of VIEWERS) {
    const page = await pageAs(browser, viewer);
    await page.goto(`/dashboard/invoices?month=${month}`);
    await settled(page);
    const list = await listOf(page, month);
    const all = await cardsOf(page);
    expect(all.length).toBeGreaterThan(1); // an empty page never passes
    expect(all.slice(0, -1).map((c) => [c.id, c.count, c.total]).sort()).toEqual(
      list.places.filter((p) => p.count > 0).map((p) => [p.id, p.count, p.totalInclVatAgorot || null]).sort(),
    );
    const expected = orderRows((list.rows as unknown as PlaceRowInput[]).filter((r) => inView(r, null)), viewer).map((r) => r.id);
    expect(expected.length).toBeGreaterThan(0);
    const ids = await rows(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-row-id')));
    expect(ids).toEqual(expected.slice(0, 50)); // the first page
    expect(await alarmFigures(page), viewer).toEqual([]);
    await page.context().close();
  }
});

test('the receiver and the chef never reach the list', async ({ browser }) => {
  for (const role of ['receiver', 'chef']) {
    const page = await pageAs(browser, role);
    const res = await page.goto(address('full'));
    const out = [403, 404].includes(res?.status() ?? 0) || !new URL(page.url()).pathname.startsWith('/dashboard/invoices');
    expect(out, `${role} reached the list`).toBe(true);
    await expect(register(page)).toHaveCount(0);
    await page.context().close();
  }
});
