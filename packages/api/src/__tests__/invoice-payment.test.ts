import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HELD_FOR_RECEIPTS_KEY } from '@restomatch/charts';
import {
  and,
  auditLog,
  discrepancies,
  eq,
  inArray,
  ingestChannels,
  ingestDocuments,
  ingestMessages,
  invoiceLines,
  invoices,
  matchRuns,
  restaurants,
  suppliers,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { daysBetweenIn } from '../invoices';
import { payByOf } from '../invoices/payment';
import { dueDateFromTerms, jerusalemDayKey, parsePaymentTerms } from '../lib/dueDate';
import type { HoldReason } from '../routers/payRun';
import { allocationThreshold, vatAtRisk } from '../vat/vatAtRisk';
import { resetDb } from './fixtures';
import { addGap, type Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';
import { restaurantDateKey, restaurantDaysAgo, restaurantTodayAt } from './helpers/il-day';

/**
 * INV-00 slice 2 · the invoice screen's payment block (`invoices.detail.payment`, `.allocation`,
 * `.payBy`) and the list rows' `allocationMissing` / `payBy`, pinned against the pay run's own
 * answers (`payRun.list`) on fixtures seeded here: `payment` says "held" exactly where the pay
 * run holds the invoice, with the pay run's hold kinds in its order; `allocationMissing` is the
 * pay run's `missing_allocation` hold (vatAtRisk()'s rule, never `allocationRequired && !number`);
 * `payBy` is the pay run's own date and source (`computeDueDate`), and `late` exactly where the pay
 * run puts the invoice under "באיחור". Seeded with the owner
 * connection; every procedure under test runs on the RLS app role.
 */
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;

/** The fixture invoices of A, by name. */
const inv: Record<string, string> = {};
/** The hold kinds the pay run gives each unpaid invoice of the fixture (it pins the fixture too). */
const EXPECTED_HOLDS: Record<string, string[]> = {
  gap: ['decision'],
  escalated: ['decision'],
  // Several open gaps of one routing (the manager's), none passed on.
  twoWarns: ['decision'],
  blockOlder: ['decision'],
  blockNewer: ['decision'],
  zeroOlder: ['decision'],
  mixed: ['decision', 'missing_allocation'],
  // A held copy is left out of the allocation rule, though it is above the threshold with no number.
  dup: ['duplicate'],
  dupHeld: ['duplicate'],
  noRun: ['pending_link'],
  linkGap: ['pending_link'],
  consolidated: ['pending_link'],
  count: ['awaiting_count'],
  review: ['awaiting_review'],
  question: ['awaiting_question'],
  allocMissing: ['missing_allocation'],
  allocMalformed: ['missing_allocation'],
  allocValid: [],
  atThreshold: [],
  credit: [],
  clean: [],
  // By when they are to be paid: until yesterday, and until today.
  lateDue: [],
  lastDay: [],
  claim: [],
  approved: [],
  zeroTwin: [],
  missingOnInvoice: [],
  // G-09: a page checked together into a live carrier is held for that alone (its ₪ is the
  // carrier's), though it is above the threshold with no number; the carrier itself is payable.
  carrier: [],
  included: ['included_in'],
  // A carrier that is itself included elsewhere is an open question: a page hold, never "included
  // in"; with no run of its own it also waits for its link.
  brokenCarrier: ['page_question', 'pending_link', 'missing_allocation'],
  // A carrier whose included page waits in the inbox is held through its document (openPageQuestionSql's
  // group rule); the page itself is held for its carrier alone.
  groupCarrier: ['page_question'],
  groupPage: ['included_in'],
  // A page whose carrier is gone (or whose carrier id is malformed) is no included page: an open
  // question for the pay run, waiting for its link, and missing its number.
  carrierGone: ['page_question', 'pending_link', 'missing_allocation'],
  carrierMalformed: ['page_question', 'pending_link', 'missing_allocation'],
  // A page of it waits for a person in the inbox: the page hold, and its open gap's decision hold
  // is not shown beside it (the server refuses the decision until the page is answered).
  pageOpen: ['page_question'],
};
const ROLES = ['owner', 'manager', 'bookkeeper'] as const satisfies ReadonlyArray<UserRole>;

let termsSupplierId: string;
let thresholdIls: number;
let printedDue: string;
let dupDueDate: Date;
let requestAt: Date;
let pageGap: string;

/** A writer as the desk calls it: the RLS app role, with the owner connection as adminDb (escalate reads owners). */
function deskCaller(T: Desk, role: UserRole) {
  const ctx: AppContext = { db: appDb, adminDb: ownerDb, session: { userId: T.users[role], restaurantId: T.restaurantId, role } };
  return appRouter.createCaller(ctx);
}

type InvoiceStatus = NonNullable<(typeof invoices.$inferInsert)['status']>;

/** One invoice of A dated today (₪ before VAT `excl`, VAT 18%), with a match run unless `run: false`. */
async function addInvoice(
  name: string,
  o: {
    status?: InvoiceStatus;
    excl?: number;
    allocationNumber?: string | null;
    dueDate?: Date | null;
    supplierId?: string;
    ocrPayload?: Record<string, unknown> | null;
    run?: boolean;
  } = {},
): Promise<{ invoiceId: string; matchRunId: string | null }> {
  const excl = o.excl ?? 400;
  const vat = Math.round(excl * 18) / 100;
  const [row] = await ownerDb
    .insert(invoices)
    .values({
      restaurantId: A.restaurantId,
      supplierId: o.supplierId ?? A.supplierId,
      invoiceNumber: `PAY-${name}`,
      invoiceDate: restaurantTodayAt(12),
      dueDate: o.dueDate ?? null,
      totalExclVat: excl.toFixed(2),
      vatAmount: vat.toFixed(2),
      totalInclVat: (excl + vat).toFixed(2),
      allocationNumber: o.allocationNumber ?? null,
      status: o.status ?? 'matched',
      source: 'photo',
      ocrPayload: (o.ocrPayload ?? null) as never,
      createdBy: A.ownerUserId,
    })
    .returning();
  inv[name] = row!.id;
  if (o.run === false) return { invoiceId: row!.id, matchRunId: null };
  const [mr] = await ownerDb
    .insert(matchRuns)
    .values({ restaurantId: A.restaurantId, invoiceId: row!.id, overallStatus: 'clean', totalDiscrepancyAmount: '0' })
    .returning();
  return { invoiceId: row!.id, matchRunId: mr!.id };
}

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
  ({ A, B } = await seedTwo(ownerDb, 'PY'));
  // payRun.list answers only with the pay run on (and the allocation chase, `vatAtRisk`).
  await ownerDb
    .update(restaurants)
    .set({ settings: { features: { all: true } } as never })
    .where(inArray(restaurants.id, [A.restaurantId, B.restaurantId]));
  thresholdIls = allocationThreshold(restaurantDateKey())!;
  const above = thresholdIls + 1000;
  const [s] = await ownerDb
    .insert(suppliers)
    .values({ restaurantId: A.restaurantId, name: 'ספק שוטף PYA', paymentTerms: 'שוטף+30' })
    .returning();
  termsSupplierId = s!.id;
  printedDue = restaurantDateKey({ dayOffset: 21 });
  dupDueDate = restaurantTodayAt(12, { dayOffset: 10 });

  // An open gap: the seeded invoice's open PRICE_HIGHER (warn, ₪100, the manager's), three days old.
  inv.gap = A.invoiceId;
  await ownerDb.update(discrepancies).set({ createdAt: restaurantDaysAgo(3) }).where(eq(discrepancies.id, A.discrepancyId));
  // A gap of five days the manager passed on to the owner today: still undecided (escalated).
  const esc = await addInvoice('escalated');
  const escGap = await addGap(ownerDb, A, esc.matchRunId!, { deltaAmount: '70.00' });
  await deskCaller(A, 'manager').approvals.escalate({ discrepancyId: escGap });
  await ownerDb.update(discrepancies).set({ createdAt: restaurantDaysAgo(5) }).where(eq(discrepancies.id, escGap));
  // Several open gaps of one routing (the manager's), none passed on: two warnings (6 and 2 days
  // old); a blocking gap older than a warning (4 and 1); an older warning beside a newer blocking gap
  // (7 and 2), where the contract's leading gap (blocking first) is not the oldest finding; an older
  // ₪0 check (a UNIT_MISMATCH, not the twin) beside a newer priced warning (6 and 2), which the pay
  // run's oldest finding skips (it needs |Δ| > 0).
  type SeveralGap = { days: number; severity: 'warn' | 'block'; delta: string; type?: 'UNIT_MISMATCH' };
  const several = async (name: string, gaps: SeveralGap[]) => {
    const created = await addInvoice(name);
    for (const g of gaps) {
      const id = await addGap(ownerDb, A, created.matchRunId!, { deltaAmount: g.delta, severity: g.severity, type: g.type });
      await ownerDb.update(discrepancies).set({ createdAt: restaurantDaysAgo(g.days) }).where(eq(discrepancies.id, id));
    }
  };
  await several('twoWarns', [{ days: 6, severity: 'warn', delta: '20.00' }, { days: 2, severity: 'warn', delta: '30.00' }]);
  await several('blockOlder', [{ days: 4, severity: 'block', delta: '25.00' }, { days: 1, severity: 'warn', delta: '15.00' }]);
  await several('blockNewer', [{ days: 7, severity: 'warn', delta: '35.00' }, { days: 2, severity: 'block', delta: '45.00' }]);
  await several('zeroOlder', [{ days: 6, severity: 'warn', delta: '0.00', type: 'UNIT_MISMATCH' }, { days: 2, severity: 'warn', delta: '30.00' }]);
  // An open gap AND a missing allocation number: two holds, in the pay run's order.
  const mixed = await addInvoice('mixed', { excl: above });
  await addGap(ownerDb, A, mixed.matchRunId!, { deltaAmount: '60.00' });
  // An undecided duplicate (the engine routes it to the bookkeeper): the copy is held. Above the
  // allocation threshold with no number, and a typed due date.
  const dup = await addInvoice('dup', { excl: above, dueDate: dupDueDate });
  await addGap(ownerDb, A, dup.matchRunId!, { type: 'DUPLICATE_INVOICE', deltaAmount: (above * 1.18).toFixed(2), requiresRole: 'bookkeeper' });
  // A duplicate the bookkeeper confirmed: the copy stays held, with nothing left to decide.
  const dupHeld = await addInvoice('dupHeld', { excl: 500 });
  const dupHeldGap = await addGap(ownerDb, A, dupHeld.matchRunId!, { type: 'DUPLICATE_INVOICE', deltaAmount: '590.00', requiresRole: 'bookkeeper' });
  await deskCaller(A, 'bookkeeper').approvals.approve({ discrepancyId: dupHeldGap });
  // No match run: waits for its link (the supplier has agreed terms).
  await addInvoice('noRun', { status: 'parsed', run: false, supplierId: termsSupplierId });
  // A run with an open unordered arrival and an open price gap: the link holds it, not the gap.
  const linkGap = await addInvoice('linkGap');
  await addGap(ownerDb, A, linkGap.matchRunId!, { type: 'UNORDERED_ARRIVAL', deltaAmount: '472.00' });
  await addGap(ownerDb, A, linkGap.matchRunId!, { deltaAmount: '30.00' });
  // A consolidated invoice waiting for its delivery notes (its review reason is the marker only).
  await addInvoice('consolidated', { status: 'parsed', run: false, ocrPayload: { raw: { kind: 'consolidated', reviewReasons: ['consolidated'] } } });
  // A receiving scan held for its receipt's count (#94): the receipt is still pending.
  await addInvoice('count', { status: 'parsed', run: false, ocrPayload: { raw: { [HELD_FOR_RECEIPTS_KEY]: [A.grId] } } });
  // Held by the OCR for a person, with no question open.
  await addInvoice('review', { status: 'parsed', run: false, ocrPayload: { raw: { reviewReasons: ['low_confidence'] } } });
  // A "זה אותו מוצר?" question: an unlinked invoice line.
  const q = await addInvoice('question', { status: 'parsed', run: false, ocrPayload: { raw: { reviewReasons: ['unlinked'] } } });
  await ownerDb.insert(invoiceLines).values({
    invoiceId: q.invoiceId,
    productId: null,
    rawDescription: 'פריט לא מקושר',
    qtyBilled: '1',
    unit: 'kg',
    unitPriceBilled: '10',
    lineTotal: '10.00',
  });
  // Above the allocation threshold with no number (and a printed due date, no agreed terms).
  await addInvoice('allocMissing', { excl: above, ocrPayload: { raw: { printedDueDate: printedDue } } });
  // Above the threshold with a malformed number: missing all the same.
  await addInvoice('allocMalformed', { excl: above, allocationNumber: ' 12345 ' });
  // Above the threshold with a well-formed number (dashes as printed are ignored).
  await addInvoice('allocValid', { excl: above, allocationNumber: '123-456-789' });
  // Exactly at the threshold with no number: the rule is "above".
  await addInvoice('atThreshold', { excl: thresholdIls });
  // A credit invoice: never missing a number, whatever its size.
  await addInvoice('credit', { excl: -above });
  // Clean and payable (agreed terms).
  await addInvoice('clean', { supplierId: termsSupplierId });
  // The day to pay by was yesterday; it is today; and it was yesterday for one that was paid.
  await addInvoice('lateDue', { dueDate: restaurantTodayAt(12, { dayOffset: -1 }) });
  await addInvoice('lastDay', { dueDate: restaurantTodayAt(12) });
  await addInvoice('latePaid', { status: 'paid', dueDate: restaurantTodayAt(12, { dayOffset: -1 }) });
  // A gap a person accepted: a credit to ask for, not a hold.
  const claim = await addInvoice('claim');
  const claimGap = await addGap(ownerDb, A, claim.matchRunId!, { deltaAmount: '40.00' });
  await deskCaller(A, 'manager').approvals.approve({ discrepancyId: claimGap });
  // Approved for payment.
  await addInvoice('approved', { status: 'approved' });
  // Its only open row is the engine's ₪0 QTY_SHORT twin: nothing to decide.
  const twin = await addInvoice('zeroTwin');
  await addGap(ownerDb, A, twin.matchRunId!, { type: 'QTY_SHORT', deltaAmount: '0' });
  // Its only open gap is a MISSING_ON_INVOICE: never a leak, never a payment hold.
  const moi = await addInvoice('missingOnInvoice');
  await addGap(ownerDb, A, moi.matchRunId!, { type: 'MISSING_ON_INVOICE', deltaAmount: '25.00' });
  // Marked paid, above the threshold with no number: its VAT stays at risk (agreed terms).
  await addInvoice('paid', { status: 'paid', excl: above, supplierId: termsSupplierId });
  // Still being read, above the threshold with no number.
  await addInvoice('ocr', { status: 'ocr_pending', run: false, excl: above });
  // G-09 · multi-page documents (#190). A page "checked together" into a live carrier, above the
  // threshold with no number; a page whose carrier is itself included (a broken chain); and an
  // invoice one of whose pages waits for a person in the inbox (an open page flag).
  const carrier = await addInvoice('carrier');
  // An included page has no match run of its own (resolve.ts deletes it; the carrier's run holds the
  // document's lines), so it is seeded without one, as `parsed`.
  await addInvoice('included', { status: 'parsed', run: false, excl: above, ocrPayload: { raw: { paidWith: { invoiceId: carrier.invoiceId } } } });
  await addInvoice('brokenCarrier', { status: 'parsed', run: false, excl: above, ocrPayload: { raw: { paidWith: { invoiceId: inv.included } } } });
  // An included page being read again (a scan attached to it): its state stays `included`, but
  // the pay run lists nothing in OCR.
  await addInvoice('includedReread', { status: 'ocr_pending', run: false, excl: above, ocrPayload: { raw: { paidWith: { invoiceId: carrier.invoiceId } } } });
  // A document whose page waits in the inbox: its carrier (raw.carrierOf) and its included page.
  const groupPage = await addInvoice('groupPage', { status: 'parsed', run: false });
  const groupCarrier = await addInvoice('groupCarrier', { ocrPayload: { raw: { carrierOf: [groupPage.invoiceId] } } });
  await ownerDb
    .update(invoices)
    .set({ ocrPayload: { raw: { paidWith: { invoiceId: groupCarrier.invoiceId } } } as never })
    .where(eq(invoices.id, groupPage.invoiceId));
  // A page whose carrier no longer exists, and one whose carrier id is not an id at all.
  await addInvoice('carrierGone', { status: 'parsed', run: false, excl: above, ocrPayload: { raw: { paidWith: { invoiceId: '00000000-0000-4000-8000-000000000000' } } } });
  await addInvoice('carrierMalformed', { status: 'parsed', run: false, excl: above, ocrPayload: { raw: { paidWith: { invoiceId: 'not-an-invoice' } } } });
  const paged = await addInvoice('pageOpen');
  const [channel] = await ownerDb
    .insert(ingestChannels)
    .values({ restaurantId: A.restaurantId, kind: 'whatsapp', tokenHash: 'inv-payment-page-channel', tokenHint: 'py' })
    .returning({ id: ingestChannels.id });
  const [message] = await ownerDb
    .insert(ingestMessages)
    .values({
      restaurantId: A.restaurantId,
      channelId: channel!.id,
      kind: 'whatsapp',
      provider: 'stub',
      providerMessageId: 'inv-payment-page-1',
      sender: '+972500000001',
      senderAllowed: true,
      status: 'accepted',
    })
    .returning({ id: ingestMessages.id });
  await ownerDb
    .insert(ingestDocuments)
    .values({ restaurantId: A.restaurantId, messageId: message!.id, invoiceId: paged.invoiceId, status: 'registered', error: 'page_other_invoice' });
  await ownerDb
    .insert(ingestDocuments)
    .values({ restaurantId: A.restaurantId, messageId: message!.id, invoiceId: inv.groupPage!, status: 'registered', error: 'page_other_invoice' });
  // …with an open gap of the manager's.
  pageGap = await addGap(ownerDb, A, paged.matchRunId!, { deltaAmount: '45.00' });

  // The number was asked of the supplier for two of them (the allocation chase's own write).
  await callerOn(appDb, A, 'owner').vat.markRequested({
    supplierId: A.supplierId,
    invoiceIds: [inv.allocMissing!, inv.allocValid!],
    channel: 'copy',
    clientMutationId: 'inv-payment-request-1',
  });
  const [req] = await ownerDb
    .select({ at: auditLog.at })
    .from(auditLog)
    .where(and(eq(auditLog.action, 'vat.allocation_requested'), eq(auditLog.entityId, inv.allocMissing!)));
  requestAt = req!.at;
});
afterAll(async () => {
  await resetDb(ownerDb);
});

const kindsOf = (holds: ReadonlyArray<{ kind: string }>) => holds.map((h) => h.kind);
const nameOf = (id: string) => Object.entries(inv).find(([, v]) => v === id)?.[0] ?? id;

describe('the fixture, as the pay run reads it', () => {
  it('payRun.list lists exactly the unpaid invoices out of OCR, each with the holds the fixture sets', async () => {
    const run = await callerOn(appDb, A, 'owner').payRun.list();
    expect(run.enabled).toBe(true);
    const got = Object.fromEntries(run.rows.map((r) => [nameOf(r.invoiceId), kindsOf(r.holds)]));
    expect(got).toEqual(EXPECTED_HOLDS);
    expect(run.rows.map((r) => r.invoiceId)).not.toContain(B.invoiceId);
  });

  it('the canonical states the payment block is built from', async () => {
    const { rows } = await callerOn(appDb, A, 'owner').invoices.list({});
    const state = Object.fromEntries(rows.map((r) => [nameOf(r.id), r.state]));
    expect(state).toMatchObject({
      gap: 'flagged_open',
      escalated: 'flagged_open',
      dup: 'held_duplicate',
      dupHeld: 'held_duplicate',
      atThreshold: 'clean',
      noRun: 'awaiting_link',
      linkGap: 'awaiting_link',
      count: 'awaiting_count',
      allocMissing: 'clean',
      credit: 'clean',
      clean: 'clean',
      lateDue: 'clean',
      lastDay: 'clean',
      latePaid: 'paid',
      claim: 'claim_open',
      approved: 'approved',
      zeroTwin: 'clean',
      missingOnInvoice: 'clean',
      paid: 'paid',
      ocr: 'in_ocr',
      carrier: 'clean',
      included: 'included',
      // Its carrier exists, so the canonical state says included; the pay run reads the chain as open.
      brokenCarrier: 'included',
      includedReread: 'included',
      groupCarrier: 'clean',
      groupPage: 'included',
      // No such carrier: not included (the state's rule), so it waits for its link.
      carrierGone: 'awaiting_link',
      carrierMalformed: 'awaiting_link',
      pageOpen: 'flagged_open',
    });
  });
});

describe('invoices.detail.payment = the pay run (parity, every unpaid invoice the pay run lists)', () => {
  for (const role of ROLES) {
    it(`${role}: held exactly where the pay run holds it, with its hold kinds in order; allocationMissing and payBy are the pay run's`, async () => {
      const c = callerOn(appDb, A, role);
      const run = await c.payRun.list();
      const list = await c.invoices.list({});
      const rowOf = new Map(list.rows.map((r) => [r.id, r]));
      expect(run.rows.length).toBe(Object.keys(EXPECTED_HOLDS).length);
      for (const p of run.rows) {
        const name = nameOf(p.invoiceId);
        const d = await c.invoices.detail({ invoiceId: p.invoiceId });
        const kinds = kindsOf(p.holds);
        expect(d.payment, name).toEqual({
          status: kinds.length > 0 ? 'held' : 'payable',
          reasons: kinds,
          onlyOpenGap: kinds.length === 1 && kinds[0] === 'decision',
        });
        const payBy = p.dueSource === 'unknown' ? null : { date: p.dueDate, source: p.dueSource, late: p.bucket === 'overdue' };
        expect(d.payBy, name).toEqual(payBy);
        const row = rowOf.get(p.invoiceId);
        expect(row, name).toBeDefined();
        // The pay run's missing_allocation hold, but never on an included page (the lead's decision,
        // 06.12.2026): a broken chain is held for its number by the pay run, not by the area.
        expect(row!.allocationMissing, name).toBe(row!.state !== 'included' && kinds.includes('missing_allocation'));
        expect(row!.payBy, name).toEqual(payBy);
        // The detail's allocation block reads the same rule as the row.
        expect(d.allocation?.missing, name).toBe(row!.allocationMissing);
      }
    }, 120_000);
  }

  it("'held' exactly where payRun.list returns a hold, over every unpaid invoice of the month (one still being read included)", async () => {
    const c = callerOn(appDb, A, 'owner');
    const held = new Map((await c.payRun.list()).rows.map((r) => [r.invoiceId, r.holds.length > 0]));
    const unpaid = (await c.invoices.list({})).rows.filter((r) => r.state !== 'paid');
    expect(unpaid.map((r) => r.id)).toContain(inv.ocr);
    for (const r of unpaid) {
      const d = await c.invoices.detail({ invoiceId: r.id });
      expect([nameOf(r.id), d.payment!.status === 'held'], 'held').toEqual([nameOf(r.id), held.get(r.id) === true]);
    }
  });

  it("a decision hold: where the open gaps have one routing and none was passed on, the pay run's role, days and canAct are the holding's; after a pass-on only the days differ (expected)", async () => {
    const [r] = await ownerDb.select({ tz: restaurants.timezone }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const zone = r!.tz;
    type DecisionHold = Extract<HoldReason, { kind: 'decision' }>;
    for (const role of ROLES) {
      const c = callerOn(appDb, A, role);
      const run = await c.payRun.list();
      const decision = (name: string) =>
        run.rows.find((x) => x.invoiceId === inv[name])!.holds.find((h): h is DecisionHold => h.kind === 'decision')!;
      for (const name of ['gap', 'mixed']) {
        const h = (await c.invoices.detail({ invoiceId: inv[name]! })).holding!;
        const hold = decision(name);
        expect({ role: hold.waitingFor, days: hold.days, canAct: hold.canAct }, `${role} ${name}`).toEqual({
          role: h.role,
          days: daysBetweenIn(h.since, new Date(), zone),
          canAct: h.canAct,
        });
      }
      expect(decision('gap').days, role).toBe(3);
      // Several gaps of one routing: the holding's leading gap is blocking first, then the oldest
      // (WORKPLAN, "The leading gap"); the pay run counts from the oldest open finding. They agree
      // where the leading gap is that finding…
      for (const [name, days] of [['twoWarns', 6], ['blockOlder', 4]] as const) {
        const h = (await c.invoices.detail({ invoiceId: inv[name]! })).holding!;
        const hold = decision(name);
        expect({ role: hold.waitingFor, days: hold.days, canAct: hold.canAct }, `${role} ${name}`).toEqual({
          role: h.role,
          days: daysBetweenIn(h.since, new Date(), zone),
          canAct: h.canAct,
        });
        expect(hold.days, `${role} ${name}`).toBe(days);
      }
      // …and differ where a newer blocking gap leads beside an older warning: the holding counts the
      // blocking gap's 2 days, the pay run the warning's 7 (as built: the leading gap's). These rows
      // are backdated by hand: a match run writes all of an invoice's gaps in one transaction
      // (`match/persist.ts`, `created_at` = that transaction's now()) and a re-match rewrites them
      // all, so on real data an invoice's gaps share one creation time and the two rules agree.
      const hb = (await c.invoices.detail({ invoiceId: inv.blockNewer! })).holding!;
      const pb = decision('blockNewer');
      expect([pb.waitingFor, pb.days], role).toEqual([hb.role, 7]);
      expect([hb.severity, daysBetweenIn(hb.since, new Date(), zone)], role).toEqual(['block', 2]);
      // The same split where an older ₪0 check leads beside a newer priced warning: the holding counts
      // the check's 6 days (an undecided gap of the queue's own row set), the pay run the warning's 2,
      // because its oldest finding must carry a ₪ (|Δ| > 0). Backdated like the case above.
      const hz = (await c.invoices.detail({ invoiceId: inv.zeroOlder! })).holding!;
      const pz = decision('zeroOlder');
      expect([pz.waitingFor, pz.days], role).toEqual([hz.role, 2]);
      expect([hz.severity, hz.openCount, hz.openAgorot.excl, daysBetweenIn(hz.since, new Date(), zone)], role).toEqual(['warn', 2, 3000, 6]);
      // Passed on: the same role, but the pay run counts from the gap's creation and the holding from the pass-on.
      const h = (await c.invoices.detail({ invoiceId: inv.escalated! })).holding!;
      const hold = decision('escalated');
      expect(hold.waitingFor, role).toBe(h.role);
      expect(hold.days, role).toBe(5);
      expect(daysBetweenIn(h.since, new Date(), zone), role).toBe(0);
      expect(h.passedOn, role).toMatchObject({ byRole: 'manager', waitedDays: 5, carried: false });
    }
  });

  it('onlyOpenGap: true for a decision hold alone (open or passed on), false behind a duplicate, a link or a missing number', async () => {
    const c = callerOn(appDb, A, 'owner');
    const only = async (name: string) => (await c.invoices.detail({ invoiceId: inv[name]! })).payment?.onlyOpenGap;
    expect(await only('gap')).toBe(true);
    expect(await only('escalated')).toBe(true);
    // An open gap is behind each of these holds, and deciding it would not release the invoice.
    expect(await only('dup')).toBe(false);
    expect(await only('dupHeld')).toBe(false);
    expect(await only('linkGap')).toBe(false);
    expect(await only('mixed')).toBe(false);
    // Nothing holds these.
    expect(await only('clean')).toBe(false);
    expect(await only('missingOnInvoice')).toBe(false);
  });
});

describe('payment outside the pay run', () => {
  it("a paid invoice is 'paid' and a read in progress is 'reading': no reasons, and the pay run lists neither", async () => {
    const c = callerOn(appDb, A, 'owner');
    const listed = new Set((await c.payRun.list()).rows.map((r) => r.invoiceId));
    expect(listed.has(inv.paid!)).toBe(false);
    expect(listed.has(inv.ocr!)).toBe(false);
    expect(listed.has(inv.includedReread!)).toBe(false);
    expect((await c.invoices.detail({ invoiceId: inv.paid! })).payment).toEqual({ status: 'paid', reasons: [], onlyOpenGap: false });
    expect((await c.invoices.detail({ invoiceId: inv.ocr! })).payment).toEqual({ status: 'reading', reasons: [], onlyOpenGap: false });
    // Read again while included in another invoice: being read, whatever its state says.
    const reread = await c.invoices.detail({ invoiceId: inv.includedReread! });
    expect([reread.state, reread.payment]).toEqual(['included', { status: 'reading', reasons: [], onlyOpenGap: false }]);
    expect(reread.allocation?.missing).toBe(false);
  });

  it('a paid invoice is never missing a number (the pay run lists none), though vatAtRisk() lists it; nor is a read in progress', async () => {
    const c = callerOn(appDb, A, 'owner');
    const rows = new Map((await c.invoices.list({})).rows.map((r) => [r.id, r]));
    // Premise: vatAtRisk() itself lists it (above the threshold, no number).
    expect((await vatAtRisk(ownerDb, A.restaurantId, 'all')).rows.map((r) => r.invoiceId)).toContain(inv.paid);
    expect([rows.get(inv.paid!)!.allocationMissing, rows.get(inv.paid!)!.allocationRequestedAt]).toEqual([false, null]);
    expect((await c.invoices.detail({ invoiceId: inv.paid! })).allocation).toMatchObject({ required: true, missing: false, vatAtRiskAgorot: null });
    // Being read: above the threshold (required), yet left out of the pay run's rule.
    expect(rows.get(inv.ocr!)!.allocationMissing).toBe(false);
    expect((await c.invoices.detail({ invoiceId: inv.ocr! })).allocation).toMatchObject({ required: true, missing: false });
  });
});

describe('invoices.detail.allocation', () => {
  const vatAgorot = () => Math.round((thresholdIls + 1000) * 18);

  it('above the threshold with no number: required, missing, the VAT at risk in agorot, and when it was asked for', async () => {
    const d = await callerOn(appDb, A, 'owner').invoices.detail({ invoiceId: inv.allocMissing! });
    expect(d.allocation).toEqual({
      required: true,
      number: null,
      valid: false,
      missing: true,
      vatAtRiskAgorot: vatAgorot(),
      requestedAt: requestAt,
    });
  });

  it('a malformed number counts as missing (stored trimmed, never well-formed); never asked for → requestedAt null', async () => {
    const d = await callerOn(appDb, A, 'owner').invoices.detail({ invoiceId: inv.allocMalformed! });
    expect(d.allocation).toEqual({
      required: true,
      number: '12345',
      valid: false,
      missing: true,
      vatAtRiskAgorot: vatAgorot(),
      requestedAt: null,
    });
  });

  it('a well-formed number: not missing, and no VAT at risk nor request time even though it was asked for', async () => {
    const d = await callerOn(appDb, A, 'owner').invoices.detail({ invoiceId: inv.allocValid! });
    expect(d.allocation).toEqual({
      required: true,
      number: '123-456-789',
      valid: true,
      missing: false,
      vatAtRiskAgorot: null,
      requestedAt: null,
    });
  });

  it('a held duplicate copy is left out: above the threshold with no number, required yet never missing', async () => {
    const c = callerOn(appDb, A, 'owner');
    expect((await c.invoices.detail({ invoiceId: inv.dup! })).allocation).toEqual({
      required: true,
      number: null,
      valid: false,
      missing: false,
      vatAtRiskAgorot: null,
      requestedAt: null,
    });
    const row = (await c.invoices.list({})).rows.find((r) => r.id === inv.dup)!;
    expect(row).toMatchObject({ allocationRequired: true, allocationMissing: false, allocationRequestedAt: null });
  });

  it('exactly at the threshold: neither required nor missing (the rule is "above")', async () => {
    const d = await callerOn(appDb, A, 'owner').invoices.detail({ invoiceId: inv.atThreshold! });
    expect(d.allocation).toEqual({ required: false, number: null, valid: false, missing: false, vatAtRiskAgorot: null, requestedAt: null });
    expect(d.payment).toEqual({ status: 'payable', reasons: [], onlyOpenGap: false });
  });

  it('a credit invoice is never missing a number; one under the threshold is not required to carry one', async () => {
    const c = callerOn(appDb, A, 'owner');
    expect((await c.invoices.detail({ invoiceId: inv.credit! })).allocation).toEqual({
      required: false,
      number: null,
      valid: false,
      missing: false,
      vatAtRiskAgorot: null,
      requestedAt: null,
    });
    expect((await c.invoices.detail({ invoiceId: inv.gap! })).allocation).toEqual({
      required: false,
      number: null,
      valid: false,
      missing: false,
      vatAtRiskAgorot: null,
      requestedAt: null,
    });
  });

  it("the list row's allocationMissing / allocationRequestedAt equal the detail's allocation block, for every invoice of the month", async () => {
    for (const role of ROLES) {
      const c = callerOn(appDb, A, role);
      const { rows } = await c.invoices.list({});
      expect(rows.length).toBe(Object.keys(inv).length);
      for (const r of rows) {
        const a = (await c.invoices.detail({ invoiceId: r.id })).allocation!;
        expect([nameOf(r.id), r.allocationMissing, r.allocationRequestedAt]).toEqual([nameOf(r.id), a.missing, a.requestedAt]);
        expect(r.allocationRequired, nameOf(r.id)).toBe(a.required);
      }
      expect(rows.find((r) => r.id === inv.allocMissing)!.allocationRequestedAt).toEqual(requestAt);
    }
  }, 120_000);
});

describe('payBy: the pay run\'s own date and its source; the row\'s dueDate stays the typed one', () => {
  it('typed, agreed terms, printed and unknown', async () => {
    const c = callerOn(appDb, A, 'owner');
    const rows = new Map((await c.invoices.list({})).rows.map((r) => [r.id, r]));
    const agreed = dueDateFromTerms(restaurantDateKey(), parsePaymentTerms('שוטף+30'))!;
    const cases: Array<[string, { date: string; source: string; late: boolean } | null]> = [
      ['dup', { date: restaurantDateKey({ dayOffset: 10 }), source: 'explicit', late: false }],
      ['noRun', { date: agreed, source: 'agreed', late: false }],
      ['clean', { date: agreed, source: 'agreed', late: false }],
      ['paid', { date: agreed, source: 'agreed', late: false }],
      ['allocMissing', { date: printedDue, source: 'printed', late: false }],
      ['gap', null],
      ['ocr', null],
    ];
    for (const [name, payBy] of cases) {
      expect((await c.invoices.detail({ invoiceId: inv[name]! })).payBy, name).toEqual(payBy);
      expect(rows.get(inv[name]!)!.payBy, name).toEqual(payBy);
    }
    // `dueDate` keeps its value: only the date a person typed.
    expect(rows.get(inv.dup!)!.dueDate).toEqual(dupDueDate);
    for (const name of ['noRun', 'clean', 'paid', 'allocMissing', 'gap']) expect(rows.get(inv[name]!)!.dueDate, name).toBeNull();
  });

  it('late: once the day has passed, as the pay run says; on the day itself not yet, and never for one that was paid', async () => {
    for (const role of ROLES) {
      const c = callerOn(appDb, A, role);
      const rows = new Map((await c.invoices.list({})).rows.map((r) => [r.id, r]));
      const yesterday = restaurantDateKey({ dayOffset: -1 });
      for (const [name, date, late] of [['lateDue', yesterday, true], ['lastDay', restaurantDateKey(), false], ['latePaid', yesterday, false]] as const) {
        const payBy = { date, source: 'explicit', late };
        expect(rows.get(inv[name]!)!.payBy, `${role} ${name}`).toEqual(payBy);
        expect((await c.invoices.detail({ invoiceId: inv[name]! })).payBy, `${role} ${name}`).toEqual(payBy);
      }
    }
  });

  it('late is a day of the calendar in Israel, whatever the hour in UTC', () => {
    const facts = { invoiceAt: new Date('2026-12-01T10:00:00Z'), supplierTerms: null, dueDate: null, printedDueDate: '2026-12-31', invStatus: 'matched' };
    const dayOf = (now: string) => jerusalemDayKey(new Date(now))!;
    const late = (now: string, over: Partial<typeof facts> = {}) => payByOf({ ...facts, ...over }, dayOf(now))?.late;
    expect(late('2026-12-31T21:59:00Z')).toBe(false); // 23:59 of the last day
    expect(late('2026-12-31T22:00:00Z')).toBe(true); // 00:00 of the day after, still the last day in UTC
    expect(late('2027-06-01T12:00:00Z', { invStatus: 'paid' })).toBe(false);
    expect(payByOf({ ...facts, printedDueDate: null }, dayOf('2027-06-01T12:00:00Z'))).toBeNull();
  });
});

describe('G-09 · a page waiting in the inbox: pageQuestionOpen on every read, as the queue row says', () => {
  it('the list rows, invoices.holding and invoices.detail say it for the page-held invoices only; canAct and decideGapId stay the role’s; the receiver reads null', async () => {
    // Its own page (pageOpen, groupPage) or a page of its document (groupCarrier, by the group rule).
    const PAGED = new Set([inv.pageOpen!, inv.groupPage!, inv.groupCarrier!]);
    for (const role of ROLES) {
      const c = callerOn(appDb, A, role);
      const list = await c.invoices.list({});
      expect(new Set(list.rows.filter((r) => r.pageQuestionOpen).map((r) => r.id)), role).toEqual(PAGED);
      const row = list.rows.find((r) => r.id === inv.pageOpen)!;
      const may = role !== 'bookkeeper';
      // The holding is the role's, as on the queue row: only "להחלטה" must not send anyone there.
      expect(row.holding, role).toMatchObject({ role: 'manager', canAct: may, decideGapId: may ? pageGap : null, leadingGapId: pageGap });
      const entries = await c.invoices.holding({ invoiceIds: list.rows.map((r) => r.id) });
      for (const e of entries) expect([nameOf(e.invoiceId), e.pageQuestionOpen], role).toEqual([nameOf(e.invoiceId), PAGED.has(e.invoiceId)]);
      for (const name of ['pageOpen', 'groupCarrier', 'clean', 'included']) {
        const d = await c.invoices.detail({ invoiceId: inv[name]! });
        expect([name, d.pageQuestionOpen], role).toEqual([name, PAGED.has(inv[name]!)]);
      }
      // The desk's row of the same gap says the same.
      const q = (await c.approvals.myQueue({ scope: 'all', limit: 100 })).find((x) => x.id === pageGap)!;
      expect([q.pageQuestion, q.canAct], role).toEqual([true, may]);
    }
    // The receiver reads invoices.detail: every new field null.
    const r = await callerOn(appDb, A, 'receiver').invoices.detail({ invoiceId: inv.pageOpen! });
    expect([r.pageQuestionOpen, r.includedIn]).toEqual([null, null]);
  }, 120_000);
});

describe('G-09 · a page included in another invoice, on the list: no place, never summed, never missing a number', () => {
  it('has no place and sits in no place’s count or sum; the allocationMissing count leaves it out, as the register’s tabs do', async () => {
    for (const role of ROLES) {
      const c = callerOn(appDb, A, role);
      const list = await c.invoices.list({});
      const rows = new Map(list.rows.map((r) => [r.id, r]));
      const included = rows.get(inv.included!)!;
      const broken = rows.get(inv.brokenCarrier!)!;
      // In the month's rows, with no place (it carries no money of its own), never summed.
      expect([included.state, included.tab, included.place], role).toEqual(['included', 'included', null]);
      expect([broken.state, broken.place], role).toEqual(['included', null]);
      // A page whose carrier is gone is no included page: it waits for its link and is counted.
      expect([rows.get(inv.carrierGone!)!.state, rows.get(inv.carrierGone!)!.place, rows.get(inv.carrierGone!)!.allocationMissing], role).toEqual([
        'awaiting_link',
        'wait',
        true,
      ]);
      // Every other row has a place; the places partition them, and only them.
      const placed = list.rows.filter((r) => r.state !== 'included');
      expect(placed.every((r) => r.place !== null), role).toBe(true);
      expect(list.places.reduce((n, p) => n + p.count, 0), role).toBe(placed.length);
      expect(list.places.reduce((n, p) => n + p.totalInclVatAgorot, 0), role).toBe(
        placed.reduce((n, r) => n + r.totalInclVatAgorot, 0),
      );
      for (const p of list.places) expect(p.byState.included, `${role} ${p.id}`).toBe(0);
      // The pay run holds the live carrier's page for that alone: not for its number, though its VAT is at risk.
      expect(included.allocationMissing, role).toBe(false);
      // Nor the broken chain, though the pay run holds it for its number (the lead's decision): no
      // included page is ever missing one, on the row, in the count or on the detail.
      expect([broken.allocationMissing, broken.allocationRequestedAt], role).toEqual([false, null]);
      for (const r of list.rows) if (r.state === 'included') expect([nameOf(r.id), r.allocationMissing], role).toEqual([nameOf(r.id), false]);
      const brokenDetail = await c.invoices.detail({ invoiceId: inv.brokenCarrier! });
      expect([brokenDetail.allocation?.missing, brokenDetail.allocation?.vatAtRiskAgorot], role).toEqual([false, null]);
      expect(list.counts.allocationMissing, role).toBe(list.rows.filter((r) => r.allocationMissing).length);
      expect((await c.invoices.counts({})).allocationMissing, role).toBe(list.counts.allocationMissing);
      // invoices.detail.includedIn: the stored paidWith's invoice in this restaurant, with its number
      // (whatever that carrier's own state); none for a gone or malformed carrier, or a plain invoice.
      const includedIn = async (name: string) => (await c.invoices.detail({ invoiceId: inv[name]! })).includedIn;
      expect(await includedIn('included'), role).toEqual({ invoiceId: inv.carrier, number: 'PAY-carrier' });
      expect(await includedIn('brokenCarrier'), role).toEqual({ invoiceId: inv.included, number: 'PAY-included' });
      expect(await includedIn('groupPage'), role).toEqual({ invoiceId: inv.groupCarrier, number: 'PAY-groupCarrier' });
      for (const name of ['carrierGone', 'carrierMalformed', 'clean', 'carrier']) expect([name, await includedIn(name)], role).toEqual([name, null]);
      // As the register counts it: in no tab, and out of the money totals.
      expect(list.counts.noAllocation, role).toBe(list.rows.filter((r) => !r.hasAllocation && r.state !== 'in_ocr' && r.state !== 'included').length);
    }
  }, 120_000);
});
