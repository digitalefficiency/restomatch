import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, creditNotes, discrepancies, eq, invoices, paymentDeductions, recoveryClaims, suppliers, testDbUrl } from '@restomatch/db';
import { allocateDeductions, creditKey, gapKey, supplierPayments, type SupplierPayment } from '../payRun/supplierPayments';
import { materializeClaims } from '../recovery/service';
import { inclVatAgorot } from '../recovery/creditUse';
import { addGap, addInvoice, seedDesk, type Desk } from './approvals-desk.fixtures';
import { resetDb } from './fixtures';

/** What each supplier is paid. For every supplier: totals less what came off = what is paid, to the agora. */
const db = createDb(testDbUrl());
let A: Desk;
let B: Desk;

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
function adds(p: SupplierPayment) {
  for (const i of p.invoices) {
    expect(i.totalAgorot - i.deductedAgorot).toBe(i.payAgorot);
    expect(i.payAgorot).toBeGreaterThanOrEqual(0);
    expect(sum(p.deductions.filter((d) => d.invoiceId === i.invoiceId).map((d) => d.amountAgorot))).toBe(i.deductedAgorot);
  }
  expect(sum(p.invoices.map((i) => i.totalAgorot)) - sum(p.deductions.map((d) => d.amountAgorot))).toBe(p.payAgorot);
}
async function credit(t: Desk, agorot: number, over: Partial<typeof creditNotes.$inferInsert> = {}): Promise<string> {
  const [n] = await db.insert(creditNotes).values({ restaurantId: t.restaurantId, supplierId: t.supplierId, amountAgorot: agorot, issuedOn: '2026-12-01', number: `CN-${agorot}`, ...over }).returning();
  return n!.id;
}
async function gap(t: Desk, matchRunId: string, ils: string, type: 'PRICE_HIGHER' | 'VAT_MISMATCH' = 'PRICE_HIGHER'): Promise<string> {
  const id = await addGap(db, t, matchRunId, { deltaAmount: ils, type });
  await db.update(discrepancies).set({ resolutionStatus: 'accepted', resolvedAt: new Date() }).where(eq(discrepancies.id, id));
  await materializeClaims(db, { restaurantId: t.restaurantId, discrepancyIds: [id], actorId: t.ownerUserId });
  return (await db.select().from(recoveryClaims).where(eq(recoveryClaims.discrepancyId, id)))[0]!.id;
}

beforeEach(async () => {
  await resetDb(db);
  A = await seedDesk(db, 'SPA');
  B = await seedDesk(db, 'SPB');
  for (const t of [A, B]) await db.update(suppliers).set({ vatRate: '0.1800' }).where(eq(suppliers.id, t.supplierId));
});
afterAll(() => resetDb(db));

describe('allocateDeductions', () => {
  const inv = (invoiceId: string, totalAgorot: number) => ({ invoiceId, totalAgorot });
  it('gaps come off their own invoice first, credits fill what is left, and the rest waits', () => {
    const t = allocateDeductions(
      [inv('a', 1000), inv('b', 500)],
      [{ key: 'g', invoiceId: 'b', claimId: 'g', owedAgorot: 100, leftAgorot: 118, status: 'claimed' }],
      [{ key: 'c', creditNoteId: 'c', leftAgorot: 2000 }],
    );
    expect(t.map((x) => [x.kind, x.invoiceId, x.amountAgorot])).toEqual([['gap', 'b', 118], ['credit', 'a', 1000], ['credit', 'b', 382]]);
  });
  it('a gap above its invoice takes only the invoice, and only that share of the request', () => {
    const [t] = allocateDeductions([inv('a', 59)], [{ key: 'g', invoiceId: 'a', claimId: 'g', owedAgorot: 100, leftAgorot: 118, status: 'claimed' }], []);
    expect(t).toMatchObject({ amountAgorot: 59, claimAgorot: 50, closes: false });
  });
  it('a negative or empty total is never below zero', () => {
    expect(allocateDeductions([inv('a', 0), inv('b', -500)], [], [{ key: 'c', creditNoteId: 'c', leftAgorot: 10 }])).toEqual([]);
  });
});

describe('inclVatAgorot', () => {
  it('rounds half up, and leaves a sum that has VAT, or is VAT, as it is', () => {
    expect(inclVatAgorot(100, 'excl', 1800)).toBe(118);
    expect(inclVatAgorot(25, 'excl', 1800)).toBe(30); // 29.5
    expect(inclVatAgorot(25, 'excl', 0)).toBe(25);
    expect(inclVatAgorot(25, 'incl', 1800)).toBe(25);
    expect(inclVatAgorot(25, 'vat', 1800)).toBe(25);
  });
});

describe('supplierPayments', () => {
  it('three invoices, one credit and one accepted gap', async () => {
    const one = await addInvoice(db, A, '1', { totalInclVat: '1180.00' });
    const two = await addInvoice(db, A, '2', { totalInclVat: '590.00' });
    const three = await addInvoice(db, A, '3', { totalInclVat: '236.00' });
    const claim = await gap(A, two.matchRunId, '50.00');
    const note = await credit(A, 20_000);
    const [p, ...rest] = await supplierPayments(db, A.restaurantId, { invoiceIds: [one, two, three].map((i) => i.invoiceId) });
    expect(rest).toEqual([]);
    adds(p!);
    expect(p!.payAgorot).toBe(200_600 - 23_600 - 5_900);
    expect(p!.options).toEqual([
      expect.objectContaining({ key: gapKey(claim), number: 'DESK-2', told: false, leftAgorot: 5_900, takenAgorot: 5_900, on: true }),
      expect.objectContaining({ key: creditKey(note), number: 'CN-20000', leftAgorot: 23_600, takenAgorot: 23_600, on: true }),
    ]);
    const [without] = await supplierPayments(db, A.restaurantId, { invoiceIds: [one.invoiceId, two.invoiceId], leaveOut: [creditKey(note), gapKey(claim)] });
    expect(without).toMatchObject({ payAgorot: 177_000, deductions: [] });
    expect(without!.options.map((o) => [o.on, o.takenAgorot])).toEqual([[false, 0], [false, 0]]);
  });

  it('a credit is worth its document’s total; a 0% supplier’s credit stays as it is; a credit line never comes off', async () => {
    const i = await addInvoice(db, A, '1', { totalInclVat: '1180.00' });
    const doc = await addInvoice(db, A, 'doc', { totalInclVat: '-35.41' });
    await credit(A, 3_000, { idempotencyKey: doc.invoiceId, number: 'D' });
    await credit(A, 10_000, { source: 'invoice_line', number: 'L', createdAt: new Date() });
    expect((await supplierPayments(db, A.restaurantId, { invoiceIds: [i.invoiceId] }))[0]!.deductions.map((d) => [d.number, d.amountAgorot])).toEqual([['D', 3_541]]);
    await db.update(suppliers).set({ vatRate: '0.0000' }).where(eq(suppliers.id, A.supplierId));
    await credit(A, 1_000, { number: 'Z', issuedOn: '2026-12-02' });
    expect((await supplierPayments(db, A.restaurantId, { invoiceIds: [i.invoiceId] }))[0]!.deductions.map((d) => [d.number, d.amountAgorot])).toEqual([['D', 3_541], ['Z', 1_000]]);
  });

  it('a sum of VAT comes off as it is, and a request the supplier disputes does not come off by itself', async () => {
    const i = await addInvoice(db, A, '1', { totalInclVat: '1180.00' });
    await gap(A, i.matchRunId, '18.00', 'VAT_MISMATCH');
    const disputed = await gap(A, i.matchRunId, '100.00');
    await db.update(recoveryClaims).set({ status: 'disputed' }).where(eq(recoveryClaims.id, disputed));
    expect((await supplierPayments(db, A.restaurantId, { invoiceIds: [i.invoiceId] }))[0]!.deductions.map((d) => d.amountAgorot)).toEqual([1_800]);
  });

  it('a paid invoice shows what came off it, not what could', async () => {
    const i = await addInvoice(db, A, '1', { totalInclVat: '100.00', status: 'paid' });
    const used = await credit(A, 1_000);
    await credit(A, 5_000);
    await db.insert(paymentDeductions).values({ restaurantId: A.restaurantId, invoiceId: i.invoiceId, creditNoteId: used, amountAgorot: 1_180 });
    const [p] = await supplierPayments(db, A.restaurantId, { invoiceIds: [i.invoiceId] });
    adds(p!);
    expect(p).toMatchObject({ payAgorot: 8_820, options: [] });
  });

  it('another restaurant’s invoice, credit and request are not there', async () => {
    const mine = await addInvoice(db, A, '1', { totalInclVat: '1180.00' });
    const theirs = await addInvoice(db, B, '1', { totalInclVat: '1180.00' });
    await credit(B, 20_000);
    await gap(B, theirs.matchRunId, '50.00');
    const all = await supplierPayments(db, A.restaurantId, { invoiceIds: [mine.invoiceId, theirs.invoiceId] });
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ supplierId: A.supplierId, payAgorot: 118_000, options: [] });
  });

  it('an invoice with no supplier is a payment of its own, with nothing to take off', async () => {
    const i = await addInvoice(db, A, '1');
    await db.update(invoices).set({ supplierId: null }).where(eq(invoices.id, i.invoiceId));
    await credit(A, 20_000);
    expect(await supplierPayments(db, A.restaurantId, { invoiceIds: [i.invoiceId] })).toMatchObject([{ supplierId: '', payAgorot: 117_000, options: [] }]);
  });
});
