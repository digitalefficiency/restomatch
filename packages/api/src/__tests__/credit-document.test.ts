/**
 * A supplier's credit note that arrived as a document, counted once. The example of the PR: a credit
 * of ₪30,000 before VAT (₪35,400 with it). Each number is pinned before the press, after it, and
 * after "a regular invoice after all".
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { computeLeakBreakdown, computeLeakHero } from '@restomatch/charts';
import { createDb, creditNotes, eq, invoiceLines, invoices, recoveryClaims, testDbUrl } from '@restomatch/db';
import { appRouter } from '../index';
import { computeSupplierLedger } from '../ledger/ledger';
import { reconcileSupplierStatement } from '../ledger/statementData';
import { purchasesInPeriod } from '../inventory/data';
import { invoiceStateOf } from '../invoices/state';
import { vatAtRisk } from '../vat/vatAtRisk';
import { addClaim, setSettings } from './au03-helpers';
import { resetDb, seedTenant, type Tenant } from './fixtures';
import { restaurantTodayAt } from './helpers/il-day';

const db = createDb(testDbUrl());
let A: Tenant;
const caller = () => appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as never);
const today = () => restaurantTodayAt(11);
const day = () => today().toISOString().slice(0, 10);
const PERIOD = { from: '2000-01-01', to: '2100-12-31' };

async function document(over: Partial<typeof invoices.$inferInsert> = {}, raw: Record<string, unknown> = {}): Promise<string> {
  const [row] = await db
    .insert(invoices)
    .values({
      restaurantId: A.restaurantId,
      supplierId: A.supplierId,
      invoiceNumber: 'CN-30000',
      invoiceDate: today(),
      totalExclVat: '30000.00',
      vatAmount: '5400.00',
      totalInclVat: '35400.00',
      status: 'parsed',
      source: 'photo',
      ocrPayload: { raw: { kind: 'credit_note', reviewReasons: ['doc_kind_credit_note'], ...raw } } as never,
      ...over,
    })
    .returning({ id: invoices.id });
  return row!.id;
}

/** The invoices area and the home page: what the month adds up, and what it says waits. */
async function screens() {
  const c = caller();
  const [list, awaiting, noAllocation, counts, hero, breakdown] = await Promise.all([
    c.invoices.list({}),
    c.invoices.list({ tab: 'awaiting' }),
    c.invoices.list({ tab: 'noAllocation' }),
    c.invoices.counts({}),
    computeLeakHero(db, A.restaurantId),
    computeLeakBreakdown(db, A.restaurantId),
  ]);
  expect(counts).toEqual(list.counts);
  expect(noAllocation.rows).toHaveLength(list.counts.noAllocation);
  return {
    registerTotal: list.totals.totalInclVatAgorot,
    placesTotal: list.places.reduce((n, p) => n + p.totalInclVatAgorot, 0),
    placed: list.places.reduce((n, p) => n + p.count, 0),
    waitingTab: list.counts.awaiting,
    waitingTabTotal: awaiting.totals.totalInclVatAgorot,
    noAllocation: list.counts.noAllocation,
    homePending: [hero.pendingLinkCount, hero.pendingLinkIls],
    homeQuestions: [hero.awaitingQuestionCount, hero.awaitingQuestionIls],
    homeAwaitingCount: [hero.awaitingCountCount, hero.awaitingCountIls],
    homeSpend: hero.spendIls,
    homePendingList: breakdown.filter((r) => r.pendingLink).length,
  };
}

/** Every sum of purchases, and the statement's view of one credit of ₪35,400. */
async function numbers() {
  const c = caller();
  const [ledger, vat, close, preview, statement, queue, docs, pay, food] = await Promise.all([
    computeSupplierLedger(db, A.restaurantId, A.supplierId, 1),
    vatAtRisk(db, A.restaurantId, 'all'),
    c.close.checklist({ month: day().slice(0, 7) }),
    c.exports.preview(PERIOD),
    reconcileSupplierStatement(db, A.restaurantId, A.supplierId, [
      { date: day(), number: 'CN-30000', amountAgorot: 3_540_000, kind: 'credit' } as never,
    ]),
    c.invoices.needsLines(),
    c.recovery.creditDocuments(),
    c.payRun.list({} as never),
    purchasesInPeriod(db, A.restaurantId, 'Asia/Jerusalem', PERIOD.from, PERIOD.to),
  ]);
  return {
    openBalance: ledger.months[0]!.openBalanceAgorot,
    vatAtRisk: vat.totalVatAtRisk,
    foodPurchases: food.purchasesAgorot,
    unchecked: close.unchecked,
    closeWaiting: close.heldDocuments.creditNotes,
    previewWaiting: preview.excluded.find((g) => g.reason === 'creditNote')?.count ?? 0,
    previewUnchecked: preview.excluded.find((g) => g.reason === 'notChecked')?.count ?? 0,
    statement: { flags: statement.flags.map((f) => f.kind), matchedCredits: statement.matched.credits },
    queued: queue.rows.filter((r) => r.reviewReasons.includes('doc_kind_credit_note')).length,
    onDesk: docs.length,
    payable: JSON.stringify(pay).includes('CN-30000'),
  };
}

beforeEach(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'CD');
  await setSettings(db, A, { features: { all: true } });
});
afterAll(() => resetDb(db));

describe('a credit of ₪30,000 before VAT, ₪35,400 with it', () => {
  it('is in no sum before the press and after it, and never disappears quietly', async () => {
    const without = await numbers();
    const id = await document();
    const before = await numbers();
    expect(before).toMatchObject({
      openBalance: without.openBalance,
      vatAtRisk: without.vatAtRisk,
      foodPurchases: without.foodPurchases,
      unchecked: without.unchecked,
      previewUnchecked: without.previewUnchecked,
      closeWaiting: 1,
      previewWaiting: 1,
      queued: 1,
      onDesk: 1,
      payable: false,
      // The supplier's statement lists it, we have not recorded it: said once, as a credit.
      statement: { flags: ['credit_unrecorded'], matchedCredits: 0 },
    });

    await caller().recovery.recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: 3_000_000 });
    const after = await numbers();
    expect(after).toMatchObject({
      openBalance: without.openBalance,
      vatAtRisk: without.vatAtRisk,
      foodPurchases: without.foodPurchases,
      unchecked: without.unchecked,
      closeWaiting: 0,
      previewWaiting: 0,
      queued: 0,
      onDesk: 0,
      payable: false,
      statement: { flags: [], matchedCredits: 1 },
    });
    const notes = await db.select().from(creditNotes).where(eq(creditNotes.restaurantId, A.restaurantId));
    expect(notes).toHaveLength(1);
    // The accountant's file carries purchases only: the preview says a recorded credit is not in it.
    expect(await caller().exports.preview(PERIOD)).toMatchObject({ recordedCredits: 1, creditsDesk: true });
    expect(notes[0]).toMatchObject({ amountAgorot: 3_000_000, number: 'CN-30000', idempotencyKey: id });
  });

  it('"a regular invoice after all" puts the same ₪35,400 back into the sums', async () => {
    const without = await numbers();
    const id = await document();
    await caller().recovery.creditDocumentIsInvoice({ invoiceId: id });
    const after = await numbers();
    expect(after.openBalance - without.openBalance).toBe(3_540_000);
    expect(Math.round((after.vatAtRisk - without.vatAtRisk) * 100)).toBe(540_000);
    expect(after.foodPurchases - without.foodPurchases).toBe(3_000_000);
    expect(after).toMatchObject({ closeWaiting: 0, previewWaiting: 0, queued: 0, onDesk: 0 });
    // Nothing else held it: it goes on to the match, as the read itself would have sent it.
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    expect(row!.status).toBe('matched');
  });

  it('one that something else holds too goes back into the sums and keeps waiting', async () => {
    const id = await document({}, { reviewReasons: ['doc_kind_credit_note', 'total_mismatch'] });
    expect(await caller().recovery.creditDocumentIsInvoice({ invoiceId: id })).toEqual({ matching: false });
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    expect(row!.status).toBe('parsed');
    expect((row!.ocrPayload as unknown as { raw: unknown }).raw).toMatchObject({ kind: 'tax_invoice', reviewReasons: ['total_mismatch'] });
  });
});

it('a credit note a person ruled a copy waits for nobody and is in no sum', async () => {
  const without = await numbers();
  await document({}, { duplicateOf: { invoiceId: crypto.randomUUID(), invoiceNumber: 'CN-30000', basis: 'cross_channel' } });
  const now = await numbers();
  expect(now).toMatchObject({
    openBalance: without.openBalance,
    vatAtRisk: without.vatAtRisk,
    foodPurchases: without.foodPurchases,
    unchecked: without.unchecked,
    closeWaiting: 0,
    previewWaiting: 0,
    queued: 0,
    onDesk: 0,
    payable: false,
  });
});

// A credit note's line has no order behind it, so an unlinked one is normal.
describe.each([['with no lines', false], ['with an unlinked line', true]])('the invoices area and the home page, a credit note %s', (_name, unlinked) => {
  const place = async () => {
    const id = await document({}, unlinked ? { reviewReasons: ['doc_kind_credit_note', 'unlinked'] } : {});
    if (unlinked)
      await db.insert(invoiceLines).values({ invoiceId: id, rawDescription: 'זיכוי על סחורה', qtyBilled: '1', unit: 'unit', unitPriceBilled: '30000.00', lineTotal: '30000.00' } as never);
    return id;
  };
  const row = async (id: string) => (await caller().invoices.list({})).rows.find((r) => r.id === id);

  it('waiting: in the waiting tab under its own word, and in no total', async () => {
    const without = await screens();
    const id = await place();
    expect(await screens()).toEqual({ ...without, waitingTab: without.waitingTab + 1, placed: without.placed + 1 });
    const fact = { state: 'awaiting_link', notPurchase: true, creditNote: 'waiting', payBy: null };
    expect(await row(id)).toMatchObject({ ...fact, tab: 'awaiting', place: 'wait' });
    expect(await caller().invoices.detail({ invoiceId: id })).toMatchObject({ ...fact, payment: null });
    expect(await invoiceStateOf(db, A.restaurantId, id)).toMatchObject({ pendingLink: false, awaitingCount: false });
  });

  it('recorded: it waits for nobody, and can still be opened from the list', async () => {
    const without = await screens();
    const id = await place();
    await caller().recovery.recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: 3_000_000 });
    expect(await screens()).toEqual(without);
    const fact = { state: 'included', notPurchase: true, creditNote: 'recorded', payBy: null };
    expect(await row(id)).toMatchObject({ ...fact, tab: 'included', place: null });
    expect(await caller().invoices.detail({ invoiceId: id })).toMatchObject({ ...fact, payment: null, includedIn: null });
  });

  it('"a regular invoice after all": back in every one of them', async () => {
    const without = await screens();
    const id = await place();
    await caller().recovery.creditDocumentIsInvoice({ invoiceId: id });
    const after = await screens();
    // Counted, and waiting where any photographed invoice waits: a product question for an unlinked
    // line (the waiting tab), else its delivery's count (the held tab). Never spend before a match.
    const waits = unlinked ? 'homeQuestions' : 'homeAwaitingCount';
    expect(after).toEqual({
      ...without,
      registerTotal: without.registerTotal + 3_540_000,
      placesTotal: without.placesTotal + 3_540_000,
      placed: without.placed + 1,
      waitingTab: without.waitingTab + (unlinked ? 1 : 0),
      waitingTabTotal: without.waitingTabTotal + (unlinked ? 3_540_000 : 0),
      noAllocation: without.noAllocation + 1,
      [waits]: [without[waits][0]! + 1, without[waits][1]! + 35_400],
    });
    expect(await row(id)).toMatchObject({ notPurchase: false, creditNote: null });
  });
});

describe.each(['delivery_note', 'quote', 'receipt'])('a held %s', (kind) => {
  it('is no purchase either, and the close says it is there', async () => {
    const without = await numbers();
    const area = await screens();
    await document({}, { kind, reviewReasons: [`doc_kind_${kind}`] });
    const now = await numbers();
    // It still waits for a person in the list, under the word of today, and adds nothing up.
    expect(await screens()).toEqual({ ...area, waitingTab: area.waitingTab + 1, placed: area.placed + 1 });
    expect(now).toMatchObject({ openBalance: without.openBalance, vatAtRisk: without.vatAtRisk, foodPurchases: without.foodPurchases, unchecked: without.unchecked, onDesk: 0, payable: false });
    expect((await caller().close.checklist({ month: day().slice(0, 7) })).heldDocuments).toEqual({ creditNotes: 0, other: 1 });
  });
});

it('a tax invoice-receipt is a purchase: it stays in the sums', async () => {
  const without = await numbers();
  await document({}, { kind: 'tax_invoice_receipt' });
  expect((await numbers()).openBalance - without.openBalance).toBe(3_540_000);
});

describe('the printed sum', () => {
  const one = async () => (await caller().recovery.creditDocuments())[0]!;
  it.each([
    ['with VAT', { totalExclVat: '30000.00', totalInclVat: '35400.00' }, { printedAgorot: 3_540_000, vat: 'incl', exclVatAgorot: 3_000_000 }],
    ['printed with a minus', { totalExclVat: '-30000.00', vatAmount: '-5400.00', totalInclVat: '-35400.00' }, { printedAgorot: 3_540_000, vat: 'incl', exclVatAgorot: 3_000_000 }],
    ['before VAT only', { totalExclVat: '30000.00', vatAmount: null, totalInclVat: null }, { printedAgorot: 3_000_000, vat: 'excl', exclVatAgorot: 3_000_000 }],
    ['with VAT only', { totalExclVat: null, vatAmount: null, totalInclVat: '35400.00' }, { printedAgorot: 3_540_000, vat: 'incl', exclVatAgorot: 3_000_000 }],
    ['not read', { totalExclVat: null, vatAmount: null, totalInclVat: null }, { printedAgorot: null, vat: null, exclVatAgorot: null }],
  ] as const)('%s', async (_name, totals, want) => {
    await document(totals as never);
    expect(await one()).toMatchObject(want);
  });

  it('is compared only with requests on its own basis', async () => {
    const fits = await addClaim(db, A, { amountAgorot: 3_000_000, status: 'letter_sent' });
    const withVat = await addClaim(db, A, { amountAgorot: 3_540_000, status: 'letter_sent', type: 'DUPLICATE_INVOICE' });
    const id = await document();
    const d = await one();
    expect(d).toMatchObject({ basis: 'exact_single', proposal: [{ claimId: fits, agorot: 3_000_000 }], remainderAgorot: 0 });
    expect(d.openClaims.map((c) => c.claimId)).toEqual([fits]);
    await expect(
      caller().recovery.recordCreditDocument({ invoiceId: id, claimIds: [withVat], expectedExclVatAgorot: 3_000_000 }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await caller().recovery.recordCreditDocument({ invoiceId: id, claimIds: [fits], expectedExclVatAgorot: 3_000_000 });
    const [claim] = await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, fits));
    expect(claim).toMatchObject({ status: 'credited', creditedAgorot: 3_000_000 });
  });

  it('two documents never propose the same request twice', async () => {
    await addClaim(db, A, { amountAgorot: 3_000_000, status: 'letter_sent' });
    await document();
    await document({ invoiceNumber: 'CN-2' });
    const docs = await caller().recovery.creditDocuments();
    expect(docs.reduce((n, d) => n + d.proposal.reduce((m, p) => m + p.agorot, 0), 0)).toBe(3_000_000);
  });
});
