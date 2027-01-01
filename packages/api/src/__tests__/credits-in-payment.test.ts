import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and, applyAuditImmutableRls, applyAuthCredentialTables, applyCoreTenantRls, auditLog, createDb, creditNotes, discrepancies, ensureRlsAppRole, eq, invoiceLines, invoices, paymentDeductions,
  recoveryClaims, recoveryEvents, restaurants, sql, suppliers, testDbUrl, type Database, type UserRole,
} from '@restomatch/db';
import { computeLeakHero } from '@restomatch/charts';
import { appRouter } from '../index';
import { lockRecovery, materializeClaims, returnedInMonth } from '../recovery/service';
import { creditsOf } from '../recovery/creditUse';
import { creditKey, gapKey } from '../payRun/supplierPayments';
import { addGap, addInvoice, seedDesk, type Desk } from './approvals-desk.fixtures';
import { resetDb, seedPlans } from './fixtures';

/**
 * A credit comes off the payment, once. On the RLS-enforced app role, like production. The supplier's
 * VAT is 18%. Every test ends with the same check: each supplier's totals less what came off = paid.
 */
const URL = testDbUrl();
const ownerDb = createDb(URL);
let appDb: Database;
let A: Desk;
let B: Desk;

const as = (role: UserRole, t = A) => appRouter.createCaller({ db: appDb, adminDb: ownerDb, session: { userId: t.users[role], restaurantId: t.restaurantId, role } });
const key = () => `press-${randomUUID()}`;
const INV = async (id: string) => (await ownerDb.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const CLAIM = async (id: string) => (await ownerDb.select().from(recoveryClaims).where(eq(recoveryClaims.id, id)))[0]!;
const LEDGER = (t = A) => ownerDb.select().from(paymentDeductions).where(eq(paymentDeductions.restaurantId, t.restaurantId));
const inv = (n: string, total: string, t = A) => addInvoice(ownerDb, t, n, { totalInclVat: total });
const left = async (id: string) => (await creditsOf(ownerDb, A.restaurantId, { creditNoteIds: [id] }))[0]!.leftAgorot;

/** A gap a person accepted: its request exists, like after every decision. */
async function gap(matchRunId: string, ils: string, t = A): Promise<string> {
  const d = await addGap(ownerDb, t, matchRunId, { deltaAmount: ils });
  await ownerDb.update(discrepancies).set({ resolutionStatus: 'accepted', resolvedAt: new Date(), resolvedBy: t.ownerUserId }).where(eq(discrepancies.id, d));
  await materializeClaims(ownerDb, { restaurantId: t.restaurantId, discrepancyIds: [d], actorId: t.ownerUserId });
  return (await ownerDb.select().from(recoveryClaims).where(eq(recoveryClaims.discrepancyId, d)))[0]!.id;
}
/** A credit with no request behind it, before VAT. */
async function credit(agorot: number, number: string | null, t = A, over: Partial<typeof creditNotes.$inferInsert> = {}): Promise<string> {
  const [n] = await ownerDb.insert(creditNotes).values({ restaurantId: t.restaurantId, supplierId: t.supplierId, amountAgorot: agorot, issuedOn: '2026-12-01', number, ...over }).returning();
  return n!.id;
}
/** A credit note the person typed over chosen requests. */
const typed = async (claimIds: string[], agorot: number, number: string) =>
  (await as('bookkeeper').recovery.recordCreditNote({ claimIds, supplierId: A.supplierId, printedAgorot: agorot, vat: 'excl', number, issuedOn: '2026-12-02' })).creditNoteId;

type Opts = { leaveOut?: string[]; role?: UserRole; id?: string; t?: Desk; method?: 'check' | 'cash' | 'bank_transfer' };
async function request(ids: string[], o: Opts = {}) {
  const c = as(o.role ?? 'owner', o.t);
  const shown = await c.payRun.deductions({ invoiceIds: ids, leaveOut: o.leaveOut });
  const rows = await Promise.all(ids.map(INV));
  const payOf = new Map(shown.flatMap((x) => x.invoices).map((i) => [i.invoiceId, i.payAgorot]));
  const kinds = ['first_payment', 'possible_duplicate', 'unusual_amount'] as const;
  return {
    items: rows.map((r) => ({ invoiceId: r.id, expectedStatus: r.status, expectedTotalAgorot: Math.round(Number(r.totalInclVat) * 100), expectedPayAgorot: payOf.get(r.id)! })),
    paidOn: '2026-12-28',
    method: o.method ?? ('check' as const),
    acknowledgedFlags: ids.map((invoiceId) => ({ invoiceId, kinds: [...kinds] })),
    leaveOut: o.leaveOut,
    seen: shown.flatMap((s) => s.deductions.map((d) => ({ key: d.claimId ? gapKey(d.claimId) : creditKey(d.creditNoteId!), invoiceId: d.invoiceId, amountAgorot: d.amountAgorot }))),
    clientMutationId: o.id ?? key(),
  };
}
const pay = async (ids: string[], o: Opts = {}) => as(o.role ?? 'owner', o.t).payRun.markPaid(await request(ids, o));
const undo = (ids: string[], undoOf?: string) =>
  as('owner').payRun.unmarkPaid({ items: ids.map((invoiceId) => ({ invoiceId, expectedStatus: 'paid' })), ...(undoOf ? { undoOf } : { reason: 'טעות בסימון' }), clientMutationId: key() });
/** Everything the undo has to bring back. */
async function everything() {
  const strip = <T extends { updatedAt?: unknown }>(r: T) => ({ ...r, updatedAt: null });
  return {
    invoices: (await ownerDb.select().from(invoices).orderBy(invoices.id)).map(strip),
    claims: (await ownerDb.select().from(recoveryClaims).orderBy(recoveryClaims.id)).map(strip),
    credits: (await creditsOf(ownerDb, A.restaurantId, 'all')).map((c) => [c.creditNoteId, c.leftAgorot, c.valueAgorot]),
    ledger: await LEDGER(),
  };
}

beforeAll(async () => {
  await applyCoreTenantRls(URL);
  await applyAuditImmutableRls(URL);
  await applyAuthCredentialTables(URL);
  appDb = createDb(await ensureRlsAppRole(URL));
});
beforeEach(async () => {
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedDesk(ownerDb, 'CA');
  B = await seedDesk(ownerDb, 'CB');
  await ownerDb.update(suppliers).set({ vatRate: '0.1800' });
  await ownerDb.update(restaurants).set({ settings: { features: { payRun: true, recovery: true, all: true } } as never });
});
afterAll(() => resetDb(ownerDb));

/** For every paid invoice: total − what came off = paid, never below zero. No credit gave more than it is worth. */
async function adds() {
  const ledger = await LEDGER();
  for (const i of await ownerDb.select().from(invoices).where(and(eq(invoices.restaurantId, A.restaurantId), eq(invoices.status, 'paid')))) {
    if (i.paidAmount === null) continue; // an old paid invoice of the fixtures, never marked here
    const off = ledger.filter((l) => l.invoiceId === i.id).reduce((n, l) => n + l.amountAgorot, 0);
    expect(Math.round(Number(i.totalInclVat) * 100) - off).toBe(Math.round(Number(i.paidAmount) * 100));
    expect(Number(i.paidAmount)).toBeGreaterThanOrEqual(0);
  }
  for (const c of await creditsOf(ownerDb, A.restaurantId, 'all')) {
    const money = ledger.filter((l) => l.creditNoteId === c.creditNoteId).reduce((n, l) => n + l.amountAgorot, 0);
    expect(money).toBeLessThanOrEqual(c.valueAgorot + 2 * ledger.length);
  }
}

describe('what comes off', () => {
  it('three invoices, one credit, one accepted gap: the supplier gets the rest, to the agora', async () => {
    const [one, two, three] = [await inv('1', '1180.00'), await inv('2', '590.00'), await inv('3', '236.00')];
    const g = await gap(two.matchRunId, '50.00');
    const n = await credit(20_000, 'CN-1');
    const ids = [one, two, three].map((i) => i.invoiceId);
    const done = await pay(ids);
    expect(done).toMatchObject({ totalAgorot: 200_600, payAgorot: 171_100 });
    expect((await Promise.all(ids.map(INV))).reduce((s, i) => s + Math.round(Number(i.paidAmount) * 100), 0)).toBe(171_100);
    expect(await CLAIM(g)).toMatchObject({ status: 'recovered', creditedAgorot: 5_000, creditNoteId: null });
    expect(await left(n)).toBe(0);
    await adds();
  });

  it('the day it came back is the day of the payment; the leak itself does not move', async () => {
    const i = await inv('1', '1180.00');
    await gap(i.matchRunId, '50.00');
    const before = await computeLeakHero(ownerDb, A.restaurantId);
    const back = () => returnedInMonth(ownerDb, A.restaurantId, { now: new Date('2026-12-30T10:00:00Z') });
    expect((await back()).returnedAgorot).toBe(0);
    await pay([i.invoiceId]);
    expect((await back()).returnedAgorot).toBe(5_000);
    const after = await computeLeakHero(ownerDb, A.restaurantId);
    expect(after.leakIls).toBe(before.leakIls);
  });

  it('nothing is left to transfer: paid 0, and the method is offset', async () => {
    const i = await inv('1', '118.00');
    const n = await credit(20_000, 'CN-1');
    await pay([i.invoiceId]);
    expect(await INV(i.invoiceId)).toMatchObject({ status: 'paid', paidAmount: '0.00', paymentMethod: 'offset' });
    expect(await left(n)).toBe(11_800);
    await adds();
  });

  it('a screen that does not say what comes off takes nothing off', async () => {
    const i = await inv('1', '1180.00');
    await credit(20_000, 'CN-1');
    const { leaveOut: _, seen: __, ...old } = await request([i.invoiceId]);
    await as('owner').payRun.markPaid({ ...old, items: old.items.map(({ expectedPayAgorot: ___, ...x }) => x) });
    expect((await INV(i.invoiceId)).paidAmount).toBe('1180.00');
    expect(await LEDGER()).toEqual([]);
  });
});

describe('each agora once, in any order', () => {
  it('credit first, then the payment: its request closes, and the next payment has nothing to take', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const old = await addInvoice(ownerDb, A, 'old', { status: 'paid', totalInclVat: '500.00' });
    await ownerDb.update(invoices).set({ paidAmount: '500.00', paidAt: new Date('2026-12-01'), paymentMethod: 'cash' }).where(eq(invoices.id, old.invoiceId));
    const g = await gap(old.matchRunId, '100.00');
    const n = await typed([g], 10_000, 'CN-1');
    expect((await CLAIM(g)).status).toBe('credited');
    await pay([one.invoiceId]);
    expect(await CLAIM(g)).toMatchObject({ status: 'recovered', creditedAgorot: 10_000, creditNoteId: n });
    expect((await pay([two.invoiceId])).payAgorot).toBe(118_000);
    expect(await LEDGER()).toHaveLength(1);
    await adds();
  });

  it('a gap came off, then its credit note arrives: it closes the request and does not come off again', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const g = await gap(one.matchRunId, '100.00');
    await pay([one.invoiceId]);
    const list = async () => (await as('bookkeeper').recovery.list({})).find((c) => c.id === g)!;
    expect(await list()).toMatchObject({ status: 'recovered', outstandingAgorot: 0, awaitingDocumentAgorot: 10_000 });
    const n = await typed([g], 10_000, 'CN-1');
    expect(await list()).toMatchObject({ status: 'recovered', awaitingDocumentAgorot: 0, creditNoteNumber: 'CN-1', creditedAgorot: 10_000 });
    expect(await left(n)).toBe(0);
    expect((await pay([two.invoiceId])).payAgorot).toBe(118_000);
    await expect(typed([g], 10_000, 'CN-2')).rejects.toMatchObject({ code: 'CONFLICT' });
    await adds();
  });

  it('the same as a document: the gap is proposed, the press closes it, and it does not come off', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const g = await gap(one.matchRunId, '100.00');
    await pay([one.invoiceId]);
    const [doc] = await ownerDb
      .insert(invoices)
      .values({ restaurantId: A.restaurantId, supplierId: A.supplierId, invoiceNumber: 'CN-9', invoiceDate: new Date('2026-12-29'), totalExclVat: '100.00', vatAmount: '18.00', totalInclVat: '118.00', status: 'parsed', source: 'photo', ocrPayload: { raw: { kind: 'credit_note' } } as never })
      .returning();
    const [shown] = await as('bookkeeper').recovery.creditDocuments();
    expect(shown!.proposal).toEqual([{ claimId: g, agorot: 10_000 }]);
    const out = await as('bookkeeper').recovery.recordCreditDocument({ invoiceId: doc!.id, claimIds: [g], expectedExclVatAgorot: 10_000 });
    expect(await left(out.creditNoteId)).toBe(0);
    expect((await pay([two.invoiceId])).payAgorot).toBe(118_000);
    // Nothing was paid by it, so the press can still be taken back: the gap waits for its document again.
    await as('bookkeeper').recovery.undoCreditDocument({ invoiceId: doc!.id });
    expect((await as('bookkeeper').recovery.list({})).find((c) => c.id === g)).toMatchObject({ status: 'recovered', awaitingDocumentAgorot: 10_000, creditNoteNumber: null });
    expect(await as('bookkeeper').recovery.creditDocuments()).toHaveLength(1);
  });

  it('the invoice and the credits desk say what came off, and what still waits for its paper', async () => {
    const i = await inv('1', '1180.00');
    const g = await gap(i.matchRunId, '100.00');
    await credit(10_000, 'CN-1');
    await pay([i.invoiceId]);
    const paid = async () => (await as('bookkeeper').invoices.detail({ invoiceId: i.invoiceId })).paymentRecord!.paid!;
    const row = async () => (await as('bookkeeper').recovery.list({})).find((c) => c.id === g)!;
    expect(await paid()).toMatchObject({ agorot: 94_400, cameOff: [{ kind: 'gap', agorot: 11_800, waitsForDocument: true }, { kind: 'credit', number: 'CN-1', agorot: 11_800, waitsForDocument: false }] });
    expect(await row()).toMatchObject({ cameOff: true, awaitingDocumentAgorot: 10_000 });
    await typed([g], 10_000, 'CN-2');
    expect((await paid()).cameOff[0]).toMatchObject({ kind: 'gap', number: 'CN-2', waitsForDocument: false });
    expect(await row()).toMatchObject({ cameOff: true, awaitingDocumentAgorot: 0 });
  });

  it('a credit for more than the gap that came off: only the rest comes off later', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const g = await gap(one.matchRunId, '100.00');
    await pay([one.invoiceId]);
    const n = await typed([g], 15_000, 'CN-1');
    expect(await left(n)).toBe(5_900);
    expect((await CLAIM(g)).status).toBe('recovered');
    expect((await pay([two.invoiceId])).payAgorot).toBe(118_000 - 5_900);
    expect((await CLAIM(g)).status).toBe('recovered');
    await adds();
  });

  it('a credit for part of the gap that came off: the rest still waits for a document, nothing more comes off', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const g = await gap(one.matchRunId, '100.00');
    await pay([one.invoiceId]);
    const n = await typed([g], 3_333, 'CN-1');
    expect(await left(n)).toBe(0);
    const row = (await as('bookkeeper').recovery.list({})).find((c) => c.id === g)!;
    expect(Math.abs(row.awaitingDocumentAgorot - 6_667)).toBeLessThanOrEqual(1);
    const m = await typed([g], 6_667, 'CN-2');
    expect(await left(m)).toBe(0);
    expect((await as('bookkeeper').recovery.list({})).find((c) => c.id === g)!.awaitingDocumentAgorot).toBe(0);
    expect((await LEDGER()).reduce((s, l) => s + l.amountAgorot, 0)).toBe(11_800);
    expect((await pay([two.invoiceId])).payAgorot).toBe(118_000);
  });

  it('a partial credit: both parts come off once, and the request closes only then', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '590.00')];
    const g = await gap(one.matchRunId, '100.00');
    const n = await typed([g], 4_000, 'CN-1');
    // The credit is left out: the rest of the gap comes off, the credit waits, the request stays open.
    await pay([one.invoiceId], { leaveOut: [creditKey(n)] });
    expect((await INV(one.invoiceId)).paidAmount).toBe('1109.20');
    expect(await CLAIM(g)).toMatchObject({ status: 'credited', creditedAgorot: 10_000, recoveredAt: null });
    await pay([two.invoiceId]);
    expect((await INV(two.invoiceId)).paidAmount).toBe('542.80');
    expect((await CLAIM(g)).status).toBe('recovered');
    await adds();
  });

  it('a credit larger than the payment waits with its rest; its request closes when all of it was used', async () => {
    const [one, two] = [await inv('1', '59.00'), await inv('2', '590.00')];
    const g = await gap(two.matchRunId, '100.00');
    const n = await typed([g], 10_000, 'CN-1');
    await pay([one.invoiceId]);
    expect(await left(n)).toBe(5_900);
    expect((await CLAIM(g)).status).toBe('credited');
    await pay([two.invoiceId]);
    expect((await INV(two.invoiceId)).paidAmount).toBe('531.00');
    expect(await left(n)).toBe(0);
    expect((await CLAIM(g)).status).toBe('recovered');
    await adds();
  });

  it('a credit line inside an invoice never comes off: the invoice’s total has it already', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1062.00')];
    const g = await gap(one.matchRunId, '100.00');
    const [line] = await ownerDb.insert(invoiceLines).values({ invoiceId: two.invoiceId, rawDescription: 'זיכוי', qtyBilled: '1', unit: 'יח', unitPriceBilled: '-100', lineTotal: '-100.00' } as never).returning();
    await as('bookkeeper').recovery.recordCreditNote({ claimIds: [g], invoiceLineId: line!.id });
    const shown = await as('owner').payRun.deductions({ invoiceIds: [one.invoiceId, two.invoiceId] });
    expect(shown[0]).toMatchObject({ deductions: [], options: [], payAgorot: 118_000 + 106_200 });
    const done = await pay([one.invoiceId, two.invoiceId]);
    expect(done.payAgorot).toBe(224_200);
    expect((await CLAIM(g)).status).toBe('recovered');
    await undo([one.invoiceId, two.invoiceId], done.markId);
    expect((await CLAIM(g)).status).toBe('credited');
  });

  it('the same press twice is one payment; two people at once make one', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    await addInvoice(ownerDb, A, 'old', { status: 'paid' });
    const n = await credit(10_000, 'CN-1');
    const press = await request([one.invoiceId]);
    const [a, b] = [await as('owner').payRun.markPaid(press), await as('owner').payRun.markPaid(press)];
    expect(b).toEqual(a);
    expect(await LEDGER()).toHaveLength(1);
    await undo([one.invoiceId], a.markId);
    // Two different invoices, one credit: the second press reads that the credit is gone.
    const [x, y] = [await request([one.invoiceId]), await request([two.invoiceId], { role: 'bookkeeper' })];
    const both = await Promise.allSettled([as('owner').payRun.markPaid(x), as('bookkeeper').payRun.markPaid(y)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'CONFLICT', cause: { appCode: 'payment.changed' } });
    expect(await LEDGER()).toHaveLength(1);
    expect(await left(n)).toBe(0);
    await adds();
  });

  it('a credit that a person closed as money back before does not come off', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const [g, h] = [await gap(one.matchRunId, '100.00'), await gap(one.matchRunId, '50.00')];
    const n = await typed([g, h], 15_000, 'CN-1');
    await as('bookkeeper').recovery.transition({ claimIds: [g], to: 'recovered' });
    expect(await left(n)).toBe(5_900);
    expect((await pay([two.invoiceId])).payAgorot).toBe(118_000 - 5_900);
  });

  it('a VAT rate that changes later does not bring a used credit back', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const n = await credit(10_000, 'CN-1');
    await pay([one.invoiceId]);
    await ownerDb.update(suppliers).set({ vatRate: '0.1900' });
    expect(await left(n)).toBe(0);
    expect((await pay([two.invoiceId])).payAgorot).toBe(118_000);
  });
});

/** A credit line of `ils` inside an invoice, recorded over these requests. */
async function lineCredit(invoiceId: string, claimIds: string[], ils: string) {
  const [line] = await ownerDb.insert(invoiceLines).values({ invoiceId, rawDescription: 'זיכוי', qtyBilled: '1', unit: 'יח', unitPriceBilled: `-${ils}`, lineTotal: `-${ils}` } as never).returning();
  await as('bookkeeper').recovery.recordCreditNote({ claimIds, invoiceLineId: line!.id });
}

describe('the VAT of a gap is its own line’s', () => {
  /** The gap's line, with the VAT rate printed on it. */
  async function onLine(claimId: string, invoiceId: string, vatRate: string | null) {
    const [line] = await ownerDb.insert(invoiceLines).values({ invoiceId, rawDescription: 'עגבניות', qtyBilled: '1', unit: 'ק״ג', unitPriceBilled: '50', lineTotal: '50.00', vatRate } as never).returning();
    await ownerDb.update(discrepancies).set({ invoiceLineId: line!.id }).where(eq(discrepancies.id, (await CLAIM(claimId)).discrepancyId));
  }
  it('vegetables at 0% beside a line at 18%, one supplier: each at its own rate, and the undo is exact', async () => {
    const i = await inv('1', '1180.00');
    const [veg, oil] = [await gap(i.matchRunId, '50.00'), await gap(i.matchRunId, '20.00')];
    await onLine(veg, i.invoiceId, '0');
    await onLine(oil, i.invoiceId, '0.18');
    const before = await everything();
    const done = await pay([i.invoiceId]);
    expect(done.payAgorot).toBe(118_000 - 5_000 - 2_360);
    expect(await CLAIM(veg)).toMatchObject({ status: 'recovered', creditedAgorot: 5_000 });
    const list = await as('bookkeeper').recovery.list({});
    expect(list.find((c) => c.id === veg)!.awaitingDocumentAgorot).toBe(5_000);
    expect(list.find((c) => c.id === oil)!.awaitingDocumentAgorot).toBe(2_000);
    // Its paper arrives for part of it, and then the payment is taken back: the rest is owed again, the paper is a credit.
    const n = await typed([veg], 3_000, 'CN-V');
    expect(await left(n)).toBe(0);
    await undo([i.invoiceId], done.markId);
    expect(await CLAIM(veg)).toMatchObject({ status: 'credited', creditedAgorot: 3_000 });
    expect(await left(n)).toBe(3_000);
    expect((await CLAIM(oil)).status).toBe('claimed');
    expect((await everything()).invoices).toEqual(before.invoices);
  });
  it('an invoice that prints VAT 0.00', async () => {
    const i = await inv('1', '500.00');
    await ownerDb.update(invoices).set({ totalExclVat: '500.00', vatAmount: '0.00' }).where(eq(invoices.id, i.invoiceId));
    await ownerDb.update(suppliers).set({ vatRate: null });
    await gap(i.matchRunId, '50.00');
    expect((await pay([i.invoiceId])).payAgorot).toBe(45_000);
  });
  it('a credit typed before VAT: over VAT-free requests its value is the same sum; over mixed ones each part at its own rate', async () => {
    const i = await inv('1', '1180.00');
    const [veg, oil] = [await gap(i.matchRunId, '50.00'), await gap(i.matchRunId, '20.00')];
    await onLine(veg, i.invoiceId, '0');
    expect(await left(await typed([veg], 4_000, 'CN-1'))).toBe(4_000);
    expect(await left(await typed([veg, oil], 3_000, 'CN-2'))).toBe(1_000 + 2_360);
  });
});

describe('two credits behind one request, one of them a line inside an invoice', () => {
  it('typed first, line last: the line’s invoice is paid, and the typed credit still waits', async () => {
    const [one, two, three] = [await inv('1', '1180.00'), await inv('2', '1109.20'), await inv('3', '590.00')];
    const g = await gap(one.matchRunId, '100.00');
    const n = await typed([g], 4_000, 'CN-1');
    await lineCredit(two.invoiceId, [g], '60.00');
    const before = await everything();
    const first = await pay([two.invoiceId], { leaveOut: [creditKey(n)] });
    expect((await CLAIM(g)).status).toBe('credited');
    expect(await left(n)).toBe(4_720);
    const last = await pay([three.invoiceId]);
    expect(last.payAgorot).toBe(59_000 - 4_720);
    expect((await CLAIM(g)).status).toBe('recovered');
    await adds();
    // Taken back in either order, everything is as it was.
    await undo([two.invoiceId]);
    expect((await CLAIM(g)).status).toBe('credited');
    await undo([three.invoiceId], last.markId);
    expect(await everything()).toEqual(before);
    expect(first.markId).not.toBe(last.markId);
  });
  it('a payment smaller than the typed credit: the rest waits', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '20.00')];
    const g = await gap(one.matchRunId, '100.00');
    const n = await typed([g], 4_000, 'CN-1');
    await lineCredit(two.invoiceId, [g], '60.00');
    await pay([two.invoiceId]);
    expect(await left(n)).toBe(2_720);
    expect((await CLAIM(g)).status).toBe('credited');
  });
  it('line first, typed last: the request closes when both were used', async () => {
    const [one, two, three] = [await inv('1', '1180.00'), await inv('2', '1109.20'), await inv('3', '590.00')];
    const g = await gap(one.matchRunId, '100.00');
    await lineCredit(two.invoiceId, [g], '60.00');
    const n = await typed([g], 4_000, 'CN-1');
    const before = await everything();
    const first = await pay([three.invoiceId]);
    expect(await left(n)).toBe(0);
    expect((await CLAIM(g)).status).toBe('credited');
    const last = await pay([two.invoiceId]);
    expect((await CLAIM(g)).status).toBe('recovered');
    await undo([three.invoiceId]);
    expect((await CLAIM(g)).status).toBe('credited');
    await undo([two.invoiceId], last.markId);
    expect(await everything()).toEqual(before);
    expect(first.markId).not.toBe(last.markId);
  });
  it('both in one payment: it closes at once, and the undo is exact', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1109.20')];
    const g = await gap(one.matchRunId, '100.00');
    await lineCredit(two.invoiceId, [g], '60.00');
    await typed([g], 4_000, 'CN-1');
    const before = await everything();
    const done = await pay([two.invoiceId]);
    expect((await CLAIM(g)).status).toBe('recovered');
    await undo([two.invoiceId], done.markId);
    expect(await everything()).toEqual(before);
  });
});

describe('a credit over requests of different bases', () => {
  it('the copy that a person closed as money back counts incl. VAT, the rest waits', async () => {
    const one = await inv('1', '1180.00');
    const d = await addGap(ownerDb, A, one.matchRunId, { deltaAmount: '1180.00', type: 'DUPLICATE_INVOICE' });
    await ownerDb.update(discrepancies).set({ resolutionStatus: 'accepted', resolvedAt: new Date(), resolvedBy: A.ownerUserId }).where(eq(discrepancies.id, d));
    await materializeClaims(ownerDb, { restaurantId: A.restaurantId, discrepancyIds: [d], actorId: A.ownerUserId });
    const copy = (await ownerDb.select().from(recoveryClaims).where(eq(recoveryClaims.discrepancyId, d)))[0]!;
    expect(copy.amountAgorot).toBe(118_000);
    const other = await inv('2', '5900.00');
    const g = await gap(other.matchRunId, '1000.00');
    const n = await typed([copy.id, g], 200_000, 'CN-1');
    expect(await left(n)).toBe(236_000);
    await as('bookkeeper').recovery.transition({ claimIds: [copy.id], to: 'recovered' });
    expect(await left(n)).toBe(118_000);
  });
});

describe('a credit typed with no number, and then its paper', () => {
  const paper = async (number: string | null, excl = '100.00', incl = '118.00', t = A) =>
    (await ownerDb
      .insert(invoices)
      .values({ restaurantId: t.restaurantId, supplierId: t.supplierId, invoiceNumber: number, invoiceDate: new Date('2026-12-20'), totalExclVat: excl, vatAmount: '18.00', totalInclVat: incl, status: 'parsed', source: 'photo', ocrPayload: { raw: { kind: 'credit_note' } } as never })
      .returning())[0]!.id;
  const docs = () => as('bookkeeper').recovery.creditDocuments();
  const record = (invoiceId: string, another?: boolean) => as('bookkeeper').recovery.recordCreditDocument({ invoiceId, claimIds: [], expectedExclVatAgorot: 10_000, another });

  it('asks first; the same one is tied and comes off once', async () => {
    const n = await credit(10_000, null);
    const doc = await paper('CN-5');
    expect(await docs()).toMatchObject([{ invoiceId: doc, state: 'maybe' }]);
    await expect(record(doc)).rejects.toMatchObject({ code: 'CONFLICT', message: 'maybe_recorded' });
    expect(await as('bookkeeper').recovery.confirmCreditDocumentRecorded({ invoiceId: doc })).toEqual({ creditNoteId: n });
    expect((await as('bookkeeper').recovery.credits()).waiting).toMatchObject([{ creditNoteId: n, number: 'CN-5', leftAgorot: 11_800 }]);
    // And back: it asks again.
    await as('bookkeeper').recovery.undoCreditDocument({ invoiceId: doc });
    expect(await docs()).toMatchObject([{ state: 'maybe' }]);
  });
  it('a person says it is another one: both are credits', async () => {
    await credit(10_000, null);
    const doc = await paper('CN-5');
    await record(doc, true);
    expect((await as('bookkeeper').recovery.credits()).waiting.map((c) => c.leftAgorot)).toEqual([11_800, 11_800]);
  });
  it('a paper with no number, and a typed one that has it; two agorot of rounding', async () => {
    await credit(9_998, 'CN-7');
    await paper(null);
    expect(await docs()).toMatchObject([{ state: 'maybe' }]);
  });
  it('no question: another sum, both have a number, another supplier or restaurant, or already tied to a paper', async () => {
    await credit(20_000, null);
    await credit(10_000, 'CN-1');
    await credit(10_000, null, B);
    await credit(10_000, null, A, { idempotencyKey: await paper('OLD') });
    await ownerDb.update(invoices).set({ status: 'matched' }).where(eq(invoices.invoiceNumber, 'OLD'));
    const doc = await paper('CN-5');
    expect((await docs()).find((d) => d.invoiceId === doc)).toMatchObject({ state: 'open' });
  });
});

describe('a stale screen marks nothing', () => {
  it.each([
    ['a credit arrived since', async () => void (await credit(1_000, 'NEW'))],
    ['a credit was settled outside since', async (n: string) => void (await as('bookkeeper').recovery.settleCredit({ creditNoteId: n }))],
  ])('%s', async (_, change) => {
    const i = await inv('1', '1180.00');
    const n = await credit(10_000, 'CN-1');
    const press = await request([i.invoiceId]);
    await change(n);
    await expect(as('owner').payRun.markPaid(press)).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'payment.changed' } });
    expect((await INV(i.invoiceId)).status).toBe('matched');
    expect((await LEDGER()).filter((l) => l.invoiceId)).toEqual([]);
  });
  it('an amount, a row or an invoice made up by the caller', async () => {
    const i = await inv('1', '1180.00');
    await credit(10_000, 'CN-1');
    const press = await request([i.invoiceId]);
    const [row] = press.seen;
    for (const seen of [[{ ...row!, amountAgorot: 100_000 }], [row!, row!], [{ ...row!, key: creditKey(randomUUID()) }], []])
      await expect(as('owner').payRun.markPaid({ ...press, clientMutationId: key(), seen })).rejects.toMatchObject({ cause: { appCode: 'payment.changed' } });
  });
});

describe('a file that went to the bank before the credit arrived', () => {
  it('the sum on each invoice is enough; another sum marks nothing and names the invoice', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '590.00')];
    const g = await gap(two.matchRunId, '50.00');
    const { seen: _, ...press } = await request([one.invoiceId, two.invoiceId]);
    const late = await credit(10_000, 'LATE');
    // Same day on both: whichever the plan puts the late credit on is the one that is named.
    const [now] = await as('owner').payRun.deductions({ invoiceIds: [one.invoiceId, two.invoiceId] });
    const hit = now!.deductions.find((d) => d.creditNoteId === late)!.invoiceId;
    const number = now!.invoices.find((i) => i.invoiceId === hit)!.number;
    await expect(as('owner').payRun.markPaid(press)).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'payment.changed', appParams: { invoiceId: hit, invoiceNumber: number } } });
    expect(await LEDGER()).toEqual([]);
    // The transfer was really made: the late credit is left out by its key, and waits.
    const done = await as('owner').payRun.markPaid({ ...press, leaveOut: [creditKey(late)], clientMutationId: key() });
    expect(done.payAgorot).toBe(118_000 + 59_000 - 5_900);
    expect(await left(late)).toBe(11_800);
    expect((await CLAIM(g)).status).toBe('recovered');
    await adds();
  });
});

describe('two people at the same moment', () => {
  it('a writer that holds the invoice row and then takes the recovery lock, and a marking: both finish', async () => {
    const i = await inv('1', '1180.00');
    await credit(10_000, 'CN-1');
    const press = await request([i.invoiceId]);
    let marking: Promise<unknown>;
    await ownerDb.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      await tx.execute(sql`SELECT 1 FROM invoices WHERE id = ${i.invoiceId}::uuid FOR NO KEY UPDATE`);
      marking = as('owner').payRun.markPaid(press);
      marking.catch(() => undefined);
      await new Promise((r) => setTimeout(r, 400)); // the marking waits for the row by now
      await lockRecovery(tx, A.restaurantId);
    });
    await expect(marking!).resolves.toMatchObject({ payAgorot: 106_200 });
  });

  it('a marking and a press on the credits desk, same supplier', async () => {
    for (let k = 0; k < 5; k += 1) {
      const i = await inv(`M${k}`, '1180.00');
      const [doc] = await ownerDb
        .insert(invoices)
        .values({ restaurantId: A.restaurantId, supplierId: A.supplierId, invoiceNumber: `CN-${k}`, invoiceDate: new Date('2026-12-20'), totalExclVat: '100.00', vatAmount: '18.00', totalInclVat: '118.00', status: 'parsed', source: 'photo', ocrPayload: { raw: { kind: 'credit_note' } } as never })
        .returning();
      const press = await request([i.invoiceId]);
      const both = await Promise.allSettled([as('owner').payRun.markPaid(press), as('bookkeeper').recovery.creditDocumentIsInvoice({ invoiceId: doc!.id })]);
      expect(both.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    }
  });
});

describe('what a press took out waits', () => {
  it('a credit left out comes off the next payment', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const n = await credit(10_000, 'CN-1');
    expect((await pay([one.invoiceId], { leaveOut: [creditKey(n)] })).payAgorot).toBe(118_000);
    expect((await pay([two.invoiceId])).payAgorot).toBe(106_200);
    await adds();
  });
  it('a gap left out is asked for as a credit, like before', async () => {
    const i = await inv('1', '1180.00');
    const g = await gap(i.matchRunId, '100.00');
    await pay([i.invoiceId], { leaveOut: [gapKey(g)] });
    expect((await CLAIM(g)).status).toBe('claimed');
    const [letter] = await as('bookkeeper').recovery.letters();
    expect(letter).toMatchObject({ beforePayment: [], forCreditAgorot: 10_000 });
  });
});

describe('the undo brings everything back', () => {
  it('invoices, requests, credits and the ledger, exactly', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '590.00')];
    const g = await gap(one.matchRunId, '100.00');
    const h = await gap(two.matchRunId, '80.00');
    await ownerDb.update(recoveryClaims).set({ note: 'הערה שלי' }).where(eq(recoveryClaims.id, g));
    const k = await gap(one.matchRunId, '30.00');
    await typed([h], 3_000, 'CN-1');
    await typed([k], 3_000, 'CN-2');
    await credit(70_000, 'CN-3', A, { totalAgorot: 82_600 });
    const before = await everything();
    const done = await pay([one.invoiceId, two.invoiceId]);
    expect(await everything()).not.toEqual(before);
    await adds();
    await undo([one.invoiceId, two.invoiceId], done.markId);
    expect(await everything()).toEqual(before);
    // And it can be paid again, the same.
    expect((await pay([one.invoiceId, two.invoiceId])).payAgorot).toBe(done.payAgorot);
  });

  it('two payments used one credit: undoing the first opens its request again', async () => {
    const [one, two] = [await inv('1', '59.00'), await inv('2', '590.00')];
    const g = await gap(two.matchRunId, '100.00');
    const n = await typed([g], 10_000, 'CN-1');
    const first = await pay([one.invoiceId]);
    await pay([two.invoiceId]);
    expect((await CLAIM(g)).status).toBe('recovered');
    await undo([one.invoiceId], first.markId);
    expect(await left(n)).toBe(5_900);
    expect(await CLAIM(g)).toMatchObject({ status: 'credited', recoveredAt: null });
    await pay([one.invoiceId]);
    expect((await CLAIM(g)).status).toBe('recovered');
    await adds();
  });

  it('a document arrived for the gap in between: after the undo it is a credit, and it comes off once', async () => {
    const i = await inv('1', '1180.00');
    const g = await gap(i.matchRunId, '100.00');
    await pay([i.invoiceId]);
    const n = await typed([g], 10_000, 'CN-1');
    await undo([i.invoiceId]);
    expect(await CLAIM(g)).toMatchObject({ status: 'credited', creditedAgorot: 10_000, creditNoteId: n, recoveredAt: null });
    expect(await left(n)).toBe(11_800);
    expect((await pay([i.invoiceId])).payAgorot).toBe(106_200);
    expect((await CLAIM(g)).status).toBe('recovered');
    await adds();
  });

  it('a document for part of it arrived in between: the other part is owed again', async () => {
    const i = await inv('1', '1180.00');
    const g = await gap(i.matchRunId, '100.00');
    await pay([i.invoiceId]);
    await typed([g], 4_000, 'CN-1');
    await undo([i.invoiceId]);
    expect(await CLAIM(g)).toMatchObject({ status: 'credited', creditedAgorot: 4_000 });
    expect((await pay([i.invoiceId])).payAgorot).toBe(106_200);
    await adds();
  });
});

describe('what came off is not asked for again', () => {
  it('letters, reminders, the supplier’s page and the desk’s owed sum', async () => {
    const i = await inv('1', '1180.00');
    const g = await gap(i.matchRunId, '100.00');
    const c = as('bookkeeper');
    expect((await c.recovery.letters())[0]!.beforePaymentAgorot).toBe(10_000);
    await pay([i.invoiceId]);
    expect(await c.recovery.letters()).toEqual([]);
    const { summary } = await c.recovery.summary();
    expect(summary).toMatchObject({ outstandingAgorot: 0, recoveredAgorot: 10_000, overdueCount: 0, writtenOffAgorot: 0 });
    await expect(c.recovery.transition({ claimIds: [g], to: 'letter_sent' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('the payment note names each once, and asks only for the paper', async () => {
    const [one, two] = [await inv('1', '100.00'), await inv('2', '1180.00')];
    await gap(two.matchRunId, '100.00');
    await credit(20_000, 'CN-77');
    await pay([one.invoiceId, two.invoiceId]);
    const note = await as('bookkeeper').payRun.remittanceText({ supplierId: A.supplierId, invoiceIds: [one.invoiceId, two.invoiceId] });
    expect(note.he.match(/CN-77/g)).toHaveLength(1);
    expect(note.he.match(/בקשת זיכוי/g)).toHaveLength(1);
    expect(note.he).toContain('נשמח לקבל חשבונית זיכוי');
    expect(note.netIls).toBe(1280 - 118 - 236);
  });
});

describe('the owner’s rule looks at the full total', () => {
  it('a credit does not bring a payment under ₪5,000', async () => {
    await addInvoice(ownerDb, A, 'old', { status: 'paid' });
    const i = await inv('1', '5900.00');
    await credit(200_000, 'CN-1');
    await expect(pay([i.invoiceId], { role: 'bookkeeper' })).rejects.toMatchObject({ cause: { appCode: 'payment.ownerApprovalRequired' } });
    expect((await pay([i.invoiceId])).payAgorot).toBe(590_000 - 236_000);
  });
});

describe('settled outside the system', () => {
  it('once, with an undo, with no request behind it', async () => {
    const i = await inv('1', '1180.00');
    const n = await credit(10_000, 'CN-1');
    const c = as('bookkeeper');
    const before = await everything();
    expect((await c.recovery.credits()).waiting.map((x) => x.leftAgorot)).toEqual([11_800]);
    const s = await c.recovery.settleCredit({ creditNoteId: n });
    expect(s.amountAgorot).toBe(11_800);
    await expect(c.recovery.settleCredit({ creditNoteId: n })).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'credit.alreadyUsed' } });
    expect(await c.recovery.credits()).toMatchObject({ waiting: [], used: [{ creditNoteId: n, how: 'outside', settlementId: s.settlementId }] });
    expect((await as('owner').payRun.deductions({ invoiceIds: [i.invoiceId] }))[0]!.payAgorot).toBe(118_000);
    await c.recovery.unsettleCredit({ settlementId: s.settlementId });
    expect(await everything()).toEqual(before);
    expect((await pay([i.invoiceId])).payAgorot).toBe(106_200);
  });
  it('its request closes and opens with it; a part that came off stays', async () => {
    const [one, two] = [await inv('1', '59.00'), await inv('2', '590.00')];
    const g = await gap(two.matchRunId, '100.00');
    const n = await typed([g], 10_000, 'CN-1');
    await pay([one.invoiceId]);
    const s = await as('bookkeeper').recovery.settleCredit({ creditNoteId: n });
    expect(s.amountAgorot).toBe(5_900);
    expect((await CLAIM(g)).status).toBe('recovered');
    await as('bookkeeper').recovery.unsettleCredit({ settlementId: s.settlementId });
    expect((await CLAIM(g)).status).toBe('credited');
    // The undo of a settlement is never a way to remove a payment's row.
    const [row] = await LEDGER();
    await expect(as('bookkeeper').recovery.unsettleCredit({ settlementId: row!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('taking a recorded credit document back', () => {
  async function document(number: string, t = A) {
    const [d] = await ownerDb
      .insert(invoices)
      .values({ restaurantId: t.restaurantId, supplierId: t.supplierId, invoiceNumber: number, invoiceDate: new Date('2026-12-02'), totalExclVat: '100.00', vatAmount: '18.00', totalInclVat: '118.00', status: 'parsed', source: 'photo', ocrPayload: { raw: { kind: 'credit_note' } } as never })
      .returning();
    return d!.id;
  }
  it('the request is again what it was, until money came off by it', async () => {
    const [one, two] = [await inv('1', '1180.00'), await inv('2', '1180.00')];
    const g = await gap(one.matchRunId, '100.00');
    const c = as('bookkeeper');
    const doc = await document('CN-5');
    const before = await everything();
    await c.recovery.recordCreditDocument({ invoiceId: doc, claimIds: [g], expectedExclVatAgorot: 10_000 });
    expect((await CLAIM(g)).status).toBe('credited');
    await c.recovery.undoCreditDocument({ invoiceId: doc });
    expect(await everything()).toEqual(before);
    await expect(c.recovery.undoCreditDocument({ invoiceId: doc })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await c.recovery.recordCreditDocument({ invoiceId: doc, claimIds: [g], expectedExclVatAgorot: 10_000 });
    await pay([two.invoiceId]);
    await expect(c.recovery.undoCreditDocument({ invoiceId: doc })).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'credit.inUse' } });
  });
});

describe('attacks', () => {
  it('another restaurant’s invoice, credit, request and settlement do not exist', async () => {
    const mine = await inv('1', '1180.00');
    const theirs = await inv('1', '1180.00', B);
    const [n, g] = [await credit(10_000, 'B-1', B), await gap(theirs.matchRunId, '100.00', B)];
    const s = await as('bookkeeper', B).recovery.settleCredit({ creditNoteId: n });
    const c = as('owner');
    await expect(c.payRun.deductions({ invoiceIds: [mine.invoiceId, theirs.invoiceId] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(c.recovery.settleCredit({ creditNoteId: n })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(c.recovery.unsettleCredit({ settlementId: s.settlementId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(c.recovery.undoCreditDocument({ invoiceId: theirs.invoiceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await c.recovery.credits()).toEqual({ waiting: [], used: [] });
    const press = await request([mine.invoiceId]);
    for (const k of [creditKey(n), gapKey(g)])
      await expect(c.payRun.markPaid({ ...press, clientMutationId: key(), seen: [{ key: k, invoiceId: mine.invoiceId, amountAgorot: 100 }] })).rejects.toMatchObject({ cause: { appCode: 'payment.changed' } });
    expect(await LEDGER(B)).toHaveLength(1);
  });
  it.each(['receiver', 'chef'] as const)('the %s sees and does none of it', async (role) => {
    const i = await inv('1', '1180.00');
    const n = await credit(10_000, 'CN-1');
    const press = await request([i.invoiceId]);
    const c = as(role);
    for (const call of [
      () => c.payRun.deductions({ invoiceIds: [i.invoiceId] }),
      () => c.payRun.markPaid(press),
      () => c.recovery.credits(),
      () => c.recovery.settleCredit({ creditNoteId: n }),
      () => c.recovery.unsettleCredit({ settlementId: n }),
      () => c.recovery.undoCreditDocument({ invoiceId: i.invoiceId }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await LEDGER()).toEqual([]);
  });
  it('every money press leaves one audit row', async () => {
    const n = await credit(10_000, 'CN-1');
    const s = await as('bookkeeper').recovery.settleCredit({ creditNoteId: n });
    await as('bookkeeper').recovery.unsettleCredit({ settlementId: s.settlementId });
    const rows = await ownerDb.select().from(auditLog).where(eq(auditLog.entityId, n)).orderBy(auditLog.at);
    expect(rows.map((r) => [r.action, r.userId])).toEqual([['recovery.credit_settled', A.users.bookkeeper], ['recovery.credit_settle_undone', A.users.bookkeeper]]);
    expect(await ownerDb.select().from(recoveryEvents)).toEqual([]);
  });
});
