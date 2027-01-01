import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, createDb, discrepancies, eq, goodsReceipts, invoiceLines, invoices, matchRuns, memberships, purchaseOrders, restaurants, sql, suppliers, testDbUrl, users, type Database } from '@restomatch/db';
import { appRouter } from '../index';
import { assertOwnerPayApprovals } from '../payRun/markPaid';
import { payApprovalFor } from '../approvals/payApproval';
import type { AppContext, Session } from '../context';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * W2-03 × G-15b: payRun.markPaid applies the owner pay-approval rule (₪5,000+ incl. VAT, or a
 * new supplier ⇒ owner only) to every invoice that still has to pass approve_for_payment.
 * Only while PAY_RUN_MARK_PAID is on; the flag-off order (NOT_FOUND → PRECONDITION_FAILED →
 * NOT_IMPLEMENTED) is pinned in payrun.attack.test.ts and is unchanged.
 */

const db: Database = createDb(testDbUrl());
let A: Tenant;
const prevFlag = process.env.PAY_RUN_MARK_PAID;

type InvStatus = (typeof invoices.$inferInsert)['status'];
async function invoice(
  totalInclVat: string | null,
  status: InvStatus,
  supplierId = A.supplierId,
  ocrTotal?: number,
) {
  const [row] = await db
    .insert(invoices)
    .values({
      restaurantId: A.restaurantId,
      supplierId,
      totalInclVat,
      status,
      source: 'manual',
      ...(ocrTotal !== undefined
        ? { ocrPayload: { provider: 'reconciled' as const, raw: { reconciled: { totals: { total: ocrTotal } } } } }
        : {}),
    })
    .returning({ id: invoices.id, status: invoices.status });
  // Checked against its goods: the pay run shows it as payable, so only this gate is in play.
  if (status !== 'paid') await db.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: row!.id, overallStatus: 'clean', totalDiscrepancyAmount: '0' });
  return { invoiceId: row!.id, expectedStatus: row!.status };
}
/** Back to what it was, so the same invoice can be asked about again. */
async function takeBack(invoiceId: string) {
  await appRouter
    .createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } })
    .payRun.unmarkPaid({ items: [{ invoiceId, expectedStatus: 'paid' }], reason: 'בדיקה חוזרת', clientMutationId: `cmid-og-${crypto.randomUUID()}` });
}
/** The gate alone: with no total there is nothing to mark, whoever asks (payment.noAmount comes first). */
async function gateAlone(invoiceId: string) {
  await expect(assertOwnerPayApprovals(db, { restaurantId: A.restaurantId, role: 'manager' }, [invoiceId])).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
}
async function newSupplier(name: string) {
  const [s] = await db.insert(suppliers).values({ restaurantId: A.restaurantId, name }).returning({ id: suppliers.id });
  return s!.id;
}
async function markLiveDuplicate(invoiceId: string) {
  const [mr] = await db
    .insert(matchRuns)
    .values({ restaurantId: A.restaurantId, invoiceId, overallStatus: 'blocked', totalDiscrepancyAmount: '0' })
    .returning();
  await db.insert(discrepancies).values({
    matchRunId: mr!.id,
    restaurantId: A.restaurantId,
    type: 'DUPLICATE_INVOICE',
    severity: 'block',
    resolutionStatus: 'open',
    deltaAmount: '0',
  });
}
/** A real manager of A (so audit rows carry a non-owner user). */
async function managerUser() {
  const [u] = await db.insert(users).values({ email: `mgr-${crypto.randomUUID()}@test.local`, name: 'מנהלת' }).returning({ id: users.id });
  await db.insert(memberships).values({ userId: u!.id, restaurantId: A.restaurantId, role: 'manager' });
  return u!.id;
}
function asManager(userId: string) {
  const ctx: AppContext = { db, session: { userId, restaurantId: A.restaurantId, role: 'manager' } };
  return appRouter.createCaller(ctx);
}
async function line(invoiceId: string, lineTotal: string, vatRate: string | null = null) {
  const [l] = await db
    .insert(invoiceLines)
    .values({ invoiceId, rawDescription: 'שמן זית', qtyBilled: '1', unit: 'יח', unitPriceBilled: lineTotal, lineTotal, vatRate })
    .returning({ id: invoiceLines.id });
  return l!.id;
}
function markPaid(
  role: Session['role'],
  item: { invoiceId: string; expectedStatus: InvStatus },
  ack: boolean | Array<'first_payment' | 'possible_duplicate'> = false,
  userId = A.ownerUserId,
) {
  const kinds = ack === true ? (['first_payment'] as const) : ack === false ? [] : ack;
  const ctx: AppContext = { db, session: { userId, restaurantId: A.restaurantId, role } };
  return appRouter
    .createCaller(ctx)
    .payRun.markPaid({
      items: [item as never],
      paidOn: '2026-11-20',
      method: 'bank_transfer',
      // A soft AU-14 warning (first_payment, possible_duplicate) runs before this gate: acknowledge it.
      ...(kinds.length ? { acknowledgedFlags: [{ invoiceId: item.invoiceId, kinds: [...kinds] }] } : {}),
      clientMutationId: `cmid-og-${crypto.randomUUID()}`,
    });
}

beforeAll(async () => {
  await resetDb(db);
  await seedPlans(db);
});
beforeEach(async () => {
  await resetDb(db);
  await seedPlans(db);
  A = await seedTenant(db, 'OG');
  await db
    .update(restaurants)
    .set({ settings: { features: { payRun: true } } as (typeof restaurants.$inferInsert)['settings'] })
    .where(eq(restaurants.id, A.restaurantId));
  // Known supplier: one earlier PAID invoice, so only the amount rule is in play below.
  await invoice('100.00', 'paid');
  process.env.PAY_RUN_MARK_PAID = '1';
});
afterEach(() => {
  if (prevFlag === undefined) delete process.env.PAY_RUN_MARK_PAID;
  else process.env.PAY_RUN_MARK_PAID = prevFlag;
});
afterAll(async () => {
  await resetDb(db);
});

describe('payRun.markPaid × owner pay-approval (G-15b)', () => {
  it('a manager on a matched ₪5,000.00 invoice ⇒ FORBIDDEN payment.ownerApprovalRequired', async () => {
    const item = await invoice('5000.00', 'matched');
    await expect(markPaid('manager', item)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      cause: { appCode: 'payment.ownerApprovalRequired' },
    });
  });

  it('a bookkeeper on a disputed ₪7,500.00 invoice ⇒ FORBIDDEN as well', async () => {
    const item = await invoice('7500.00', 'disputed');
    await expect(markPaid('bookkeeper', item)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('the owner passes the gate and marks it', async () => {
    const item = await invoice('5000.00', 'matched');
    await expect(markPaid('owner', item)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it('a manager under the threshold passes the gate', async () => {
    const item = await invoice('4999.99', 'matched');
    await expect(markPaid('manager', item)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it('an already-approved invoice is gated again (fail closed — review of #380)', async () => {
    const item = await invoice('9000.00', 'approved');
    await expect(markPaid('manager', item)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it('an unknown total (header NULL, no OCR total, no lines) ⇒ owner only (fail closed)', async () => {
    const item = await invoice(null, 'matched');
    await gateAlone(item.invoiceId);
    await expect(markPaid('manager', item)).rejects.toMatchObject({ cause: { appCode: 'payment.noAmount' } });
  });

  it('a header lowered below ₪5,000 under an OCR-read ₪12,000 ⇒ still owner only (the higher figure counts)', async () => {
    const item = await invoice('4999.00', 'matched', A.supplierId, 12000);
    await expect(markPaid('manager', item)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a header lowered below Σ lines incl. VAT ⇒ still owner only', async () => {
    const item = await invoice('4999.00', 'matched');
    await db.insert(invoiceLines).values({
      invoiceId: item.invoiceId,
      rawDescription: 'שמן זית',
      qtyBilled: '100',
      unit: 'יח',
      unitPriceBilled: '50',
      lineTotal: '5000.00',
      vatRate: '0.18',
    });
    await expect(markPaid('manager', item)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a total raised after approval (₪4,000 approved → ₪40,000) ⇒ re-gated, owner only', async () => {
    const item = await invoice('4000.00', 'approved');
    await expect(markPaid('manager', item)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
    await takeBack(item.invoiceId);
    await db.update(invoices).set({ totalInclVat: '40000.00' }).where(eq(invoices.id, item.invoiceId));
    await expect(markPaid('manager', item)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it("a 'parsed' invoice is gated too: ₪5,000+ and new-supplier ⇒ bookkeeper FORBIDDEN", async () => {
    const big = await invoice('5000.00', 'parsed');
    await expect(markPaid('bookkeeper', big)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const sid = await newSupplier('ספק חדש לגמרי');
    const fresh = await invoice('100.00', 'parsed', sid);
    await expect(markPaid('bookkeeper', fresh, true)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it('the refusal carries the code only — no amount, threshold or reason', async () => {
    const item = await invoice('5000.00', 'matched');
    const e = await markPaid('manager', item).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'FORBIDDEN', message: 'payment.ownerApprovalRequired' });
    expect((e as { cause: { appParams?: unknown } }).cause.appParams).toBeUndefined();
  });

  it('new supplier (owner 11.11): earlier UNPAID invoices are no history ⇒ owner only, even under ₪5,000', async () => {
    const sid = await newSupplier('ספק חדש');
    await invoice('300.00', 'approved', sid);
    await invoice('200.00', 'matched', sid);
    const item = await invoice('120.00', 'matched', sid);
    await expect(markPaid('manager', item, true)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it('new supplier: a PAID duplicate copy is no history; one real paid invoice is', async () => {
    const sid = await newSupplier('ספק עם עותק');
    const copy = await invoice('300.00', 'paid', sid);
    await markLiveDuplicate(copy.invoiceId);
    const item = await invoice('120.00', 'matched', sid);
    await expect(markPaid('manager', item, true)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await invoice('300.00', 'paid', sid);
    await expect(markPaid('manager', item, true)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  // ── review 2 of #380: no OCR document total ──
  it('P1: no OCR total, a manager lowers a hand line ⇒ owner only (figures changed by a non-owner)', async () => {
    const mgr = await managerUser();
    const item = await invoice('5900.00', 'matched');
    const l = await line(item.invoiceId, '5000.00');
    await asManager(mgr).receiving.updateInvoiceLine({ lineId: l, patch: { lineTotal: 100, unitPriceBilled: 100 } });
    await db.update(invoices).set({ totalInclVat: '118.00' }).where(eq(invoices.id, item.invoiceId));
    await expect(markPaid('manager', item, ['possible_duplicate'], mgr)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it('P2: no OCR total, a manager lowers a printed line and the header ⇒ owner only', async () => {
    const mgr = await managerUser();
    const item = await invoice('5900.00', 'matched');
    const l = await line(item.invoiceId, '5000.00');
    await asManager(mgr).receiving.updateInvoiceLine({ lineId: l, patch: { lineTotal: 100, unitPriceBilled: 100 } });
    await asManager(mgr).receiving.updateInvoiceHeader({ invoiceId: item.invoiceId, patch: { totalExclVat: 100, vatAmount: 18, totalInclVat: 118 } });
    await expect(markPaid('manager', item, ['possible_duplicate'], mgr)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it('…the same edits by the OWNER leave the figures trusted (₪118 ⇒ a manager may mark it)', async () => {
    const item = await invoice('5900.00', 'matched');
    const l = await line(item.invoiceId, '5000.00');
    const owner = appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } });
    await owner.receiving.updateInvoiceLine({ lineId: l, patch: { lineTotal: 100, unitPriceBilled: 100 } });
    await owner.receiving.updateInvoiceHeader({ invoiceId: item.invoiceId, patch: { totalExclVat: 100, vatAmount: 18, totalInclVat: 118 } });
    await expect(markPaid('manager', item, ['possible_duplicate'])).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it('P6: header NULL, no OCR total, Σ lines ₪100 ⇒ owner only (lines alone are never the basis)', async () => {
    const item = await invoice(null, 'matched');
    await line(item.invoiceId, '84.75', '0.18');
    await gateAlone(item.invoiceId);
    await expect(markPaid('manager', item)).rejects.toMatchObject({ cause: { appCode: 'payment.noAmount' } });
  });

  it('P6b: header NULL, a ₪0.00 line ⇒ owner only', async () => {
    const item = await invoice(null, 'matched');
    await line(item.invoiceId, '0.00');
    await gateAlone(item.invoiceId);
    await expect(markPaid('manager', item)).rejects.toMatchObject({ cause: { appCode: 'payment.noAmount' } });
  });

  it("Σ lines use the header's VAT chain: a VAT-exempt supplier's ₪4,300.00 stays under ₪5,000 ⇒ a manager may mark it", async () => {
    await db.update(suppliers).set({ vatRate: '0' }).where(eq(suppliers.id, A.supplierId));
    const item = await invoice('4300.00', 'matched');
    await line(item.invoiceId, '4300.00');
    await expect(markPaid('manager', item)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it("…and the PO's rate wins over the supplier's (latest match run)", async () => {
    const item = await invoice('4300.00', 'matched');
    await line(item.invoiceId, '4300.00');
    const [po] = await db
      .insert(purchaseOrders)
      .values({ restaurantId: A.restaurantId, supplierId: A.supplierId, status: 'closed', source: 'manual', vatRate: '0' })
      .returning({ id: purchaseOrders.id });
    await db.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: item.invoiceId, poId: po!.id, overallStatus: 'clean', totalDiscrepancyAmount: '0' });
    await expect(markPaid('manager', item)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  // ── review 3 of #380 ──
  const ocrPayload = (total: number, extra: Record<string, unknown> = {}) => ({
    provider: 'reconciled' as const,
    raw: { reconciled: { totals: { total } }, ...extra },
  });
  async function audit(userId: string, action: string, invoiceId: string, before: object = {}, after: object = {}) {
    await db.insert(auditLog).values({ restaurantId: A.restaurantId, userId, action, entityType: 'invoice', entityId: invoiceId, before, after });
  }

  it('retake by a non-owner, then an OCR re-read of a substituted ₪900 photo ⇒ still owner only', async () => {
    const mgr = await managerUser();
    const item = await invoice('8260.00', 'matched', A.supplierId, 8260);
    await audit(mgr, 'receiving.invoice_retaken', item.invoiceId, { status: 'matched' }, { status: 'ocr_pending' });
    // The re-read of the new photo: header and OCR both ₪900.
    await db.update(invoices).set({ totalInclVat: '900.00', ocrPayload: ocrPayload(900) }).where(eq(invoices.id, item.invoiceId));
    await expect(markPaid('manager', item, ['possible_duplicate'], mgr)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it('…the same retake by the OWNER is trusted (₪900 ⇒ a manager may mark it)', async () => {
    const item = await invoice('8260.00', 'matched', A.supplierId, 8260);
    await audit(A.ownerUserId, 'receiving.invoice_retaken', item.invoiceId, { status: 'matched' }, { status: 'ocr_pending' });
    await db.update(invoices).set({ totalInclVat: '900.00', ocrPayload: ocrPayload(900) }).where(eq(invoices.id, item.invoiceId));
    await expect(markPaid('manager', item, ['possible_duplicate'])).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it('a re-OCR request (G-09 invoice.reocr_requested) by a non-owner ⇒ owner only', async () => {
    const mgr = await managerUser();
    const item = await invoice('900.00', 'matched', A.supplierId, 900);
    await audit(mgr, 'invoice.reocr_requested', item.invoiceId);
    await expect(markPaid('manager', item, false, mgr)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('with a (misread) OCR total, a manager lowering a line down to it ⇒ owner only', async () => {
    const mgr = await managerUser();
    const item = await invoice('9440.00', 'matched', A.supplierId, 900); // OCR misread ₪900
    const l = await line(item.invoiceId, '8000.00');
    await asManager(mgr).receiving.updateInvoiceLine({ lineId: l, patch: { lineTotal: 700, unitPriceBilled: 700 } });
    await db.update(invoices).set({ totalInclVat: '826.00' }).where(eq(invoices.id, item.invoiceId));
    await expect(markPaid('manager', item, ['possible_duplicate'], mgr)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it("with a (misread) OCR total, a manager lowering the owner's corrected header ⇒ owner only (high-water)", async () => {
    const mgr = await managerUser();
    const item = await invoice('900.00', 'matched', A.supplierId, 900); // OCR misread ₪900
    const owner = appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } });
    await owner.receiving.updateInvoiceHeader({ invoiceId: item.invoiceId, patch: { totalExclVat: 7627.12, vatAmount: 1372.88, totalInclVat: 9000 } });
    await asManager(mgr).receiving.updateInvoiceHeader({ invoiceId: item.invoiceId, patch: { totalExclVat: 762.71, vatAmount: 137.29, totalInclVat: 900 } });
    await expect(markPaid('manager', item, ['possible_duplicate'], mgr)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it("an owner correction is trusted only when no higher figure remains: no OCR total, owner lowers ₪9,000 → ₪900 ⇒ a manager may mark it", async () => {
    const item = await invoice('9000.00', 'matched');
    const owner = appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } });
    await owner.receiving.updateInvoiceHeader({ invoiceId: item.invoiceId, patch: { totalExclVat: 762.71, vatAmount: 137.29, totalInclVat: 900 } });
    await expect(markPaid('manager', item, ['possible_duplicate'])).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it('…but with a higher OCR total still on the invoice (₪9,000 read, owner corrects to ₪900) it stays owner only — fail closed; the owner can still pay it', async () => {
    const item = await invoice('9000.00', 'matched', A.supplierId, 9000);
    const owner = appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } });
    await owner.receiving.updateInvoiceHeader({ invoiceId: item.invoiceId, patch: { totalExclVat: 762.71, vatAmount: 137.29, totalInclVat: 900 } });
    await expect(markPaid('manager', item, ['possible_duplicate'])).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
    await expect(markPaid('owner', item, ['possible_duplicate'])).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it("Σ lines VAT ignores a line's own rate (the header's rule): exempt supplier ₪4,300 + a 0.18 line ⇒ passes", async () => {
    await db.update(suppliers).set({ vatRate: '0' }).where(eq(suppliers.id, A.supplierId));
    const item = await invoice('4300.00', 'matched');
    await line(item.invoiceId, '4300.00', '0.18');
    await expect(markPaid('manager', item)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it("Σ lines VAT: the PO comes from the scan's receipt stamp when no run has one (invoiceOrderRef)", async () => {
    const [po] = await db
      .insert(purchaseOrders)
      .values({ restaurantId: A.restaurantId, supplierId: A.supplierId, status: 'closed', source: 'manual', vatRate: '0' })
      .returning({ id: purchaseOrders.id });
    const [gr] = await db.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: po!.id }).returning({ id: goodsReceipts.id });
    const item = await invoice('4300.00', 'matched');
    await db.update(invoices).set({ ocrPayload: { provider: 'reconciled', raw: { scanGrId: gr!.id } } }).where(eq(invoices.id, item.invoiceId));
    await line(item.invoiceId, '4300.00');
    await expect(markPaid('manager', item)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it('200 invoices: one batched audit read; the gate stays fast', async () => {
    const mgr = await managerUser();
    const map = new Map<string, string>();
    for (let i = 0; i < 200; i++) {
      const it = await invoice((100 + i).toFixed(2), 'matched');
      map.set(it.invoiceId, 'matched');
      if (i % 20 === 0) await audit(A.ownerUserId, 'receiving.invoice_header_updated', it.invoiceId, { totalInclVat: '100.00' }, { totalInclVat: (100 + i).toFixed(2) });
    }
    const t0 = performance.now();
    await assertOwnerPayApprovals(db, { restaurantId: A.restaurantId, role: 'manager' }, [...map.keys()]);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(15_000);
    void mgr;
  });

  // ── review 4 of #380 ──
  it('TOCTOU: a manager edit committed while the 200-item gate runs is seen (FOR SHARE on the batch rows)', async () => {
    const mgr = await managerUser();
    const map = new Map<string, string>();
    for (let i = 0; i < 199; i++) map.set((await invoice((100 + i).toFixed(2), 'matched')).invoiceId, 'matched');
    const target = await invoice('5900.00', 'matched'); // last in the batch
    const l = await line(target.invoiceId, '5000.00');
    map.set(target.invoiceId, 'matched');

    const writerDb = createDb(testDbUrl());
    let release!: () => void;
    const go = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    // The manager's edits (updateInvoiceLine + updateInvoiceHeader), committed only on `go`.
    const writer = writerDb.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM invoices WHERE id = ${target.invoiceId}::uuid FOR NO KEY UPDATE`);
      await tx.update(invoiceLines).set({ lineTotal: '100.00', unitPriceBilled: '100.00' }).where(eq(invoiceLines.id, l));
      await tx.update(invoices).set({ totalInclVat: '118.00' }).where(eq(invoices.id, target.invoiceId));
      await tx.insert(auditLog).values([
        { restaurantId: A.restaurantId, userId: mgr, action: 'receiving.invoice_line_updated', entityType: 'invoice_line', entityId: l,
          before: { invoiceId: target.invoiceId, lineTotal: '5000.00', totals: { totalInclVat: 5900 } },
          after: { invoiceId: target.invoiceId, lineTotal: '100.00', totals: { totalInclVat: 118 } } },
        { restaurantId: A.restaurantId, userId: mgr, action: 'receiving.invoice_header_updated', entityType: 'invoice', entityId: target.invoiceId,
          before: { totalInclVat: '5900.00' }, after: { totalInclVat: '118.00' } },
      ]);
      locked();
      await go;
    });
    await isLocked;
    const gate = db.transaction((tx) =>
      assertOwnerPayApprovals(tx as unknown as Database, { restaurantId: A.restaurantId, role: 'manager' }, [...map.keys()]),
    );
    const settled = gate.then(() => 'passed', (e: unknown) => e);
    // Commit the edit once the gate waits on the row lock (or after 150 ms if it never does).
    for (let t = 0; t < 30; t++) {
      const res = await writerDb.execute(sql`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation WHERE c.relname = 'invoices' AND NOT l.granted`);
      const n = (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows)[0] as { n: number };
      if (n.n > 0) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    release();
    await writer;
    await writerDb.$client.end();
    expect(await settled).toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it('Σ lines are never raised at a rate below the VAT printed on the document (supplier rate edited to 0, no invoice trail)', async () => {
    const mgr = await managerUser();
    // OCR misread the total as ₪507.40 but read the VAT ratio (77.40 / 430.00 = 18%); one ₪4,300 line.
    const item = await invoice('507.40', 'matched');
    await db
      .update(invoices)
      .set({ ocrPayload: { provider: 'reconciled', raw: { reconciled: { totals: { total: 507.4, subtotal: 430, vat: 77.4 } } } } })
      .where(eq(invoices.id, item.invoiceId));
    await line(item.invoiceId, '4300.00');
    await expect(markPaid('manager', item, false, mgr)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // The manager zeroes the supplier's rate: still owner only, and the change leaves an audit row.
    await asManager(mgr).suppliers.update({ supplierId: A.supplierId, patch: { vatRate: 0 } });
    await expect(markPaid('manager', item, false, mgr)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const trail = await db.select().from(auditLog).where(eq(auditLog.action, 'supplier.vat_rate_changed'));
    expect(trail).toHaveLength(1);
    expect(trail[0]).toMatchObject({ userId: mgr, entityId: A.supplierId, after: { vatRate: '0.0000' } });
  });

  it('an upper-case invoice id still finds its audit facts (uuid, not text)', async () => {
    const mgr = await managerUser();
    const item = await invoice('900.00', 'matched', A.supplierId, 900);
    await audit(mgr, 'receiving.invoice_retaken', item.invoiceId, { status: 'matched' }, { status: 'ocr_pending' });
    const upper = item.invoiceId.toUpperCase();
    expect((await payApprovalFor(db, A.restaurantId, upper))?.requiresOwner).toBe(true);
    await expect(
      db.transaction((tx) => assertOwnerPayApprovals(tx as unknown as Database, { restaurantId: A.restaurantId, role: 'manager' }, [upper])),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  // ── review 5 of #380 ──
  for (const probe of [
    { name: 'VAT misread as 13,729 on a ₪900 invoice', total: 900, subtotal: 762.71, vat: 13729, excl: '762.71' },
    { name: 'subtotal misread as ₪254.24 on a ₪3,000 invoice', total: 3000, subtotal: 254.24, vat: 457.63, excl: '2542.37' },
    { name: 'VAT read as the total on a ₪4,000 invoice', total: 4000, subtotal: 3389.83, vat: 4000, excl: '3389.83' },
  ]) {
    it(`a misread-high OCR VAT ratio is capped at the restaurant's rate (${probe.name}) ⇒ a manager / bookkeeper may mark it`, async () => {
      const item = await invoice(probe.total.toFixed(2), 'matched');
      await db
        .update(invoices)
        .set({ ocrPayload: { provider: 'reconciled', raw: { reconciled: { totals: { total: probe.total, subtotal: probe.subtotal, vat: probe.vat } } } } })
        .where(eq(invoices.id, item.invoiceId));
      await line(item.invoiceId, probe.excl);
      for (const role of ['manager', 'bookkeeper'] as const) {
        await expect(markPaid(role, item, ['possible_duplicate'])).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
        await takeBack(item.invoiceId);
      }
    });
  }

  it("concurrent supplier VAT edits leave a consistent before/after chain (the 'before' is read under the row lock)", async () => {
    const mgr = await managerUser();
    await db.update(suppliers).set({ vatRate: '0.1800' }).where(eq(suppliers.id, A.supplierId));
    const holder = createDb(testDbUrl());
    let release!: () => void;
    const go = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const isHeld = new Promise<void>((r) => (held = r));
    const hold = holder.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM suppliers WHERE id = ${A.supplierId}::uuid FOR UPDATE`);
      held();
      await go;
    });
    await isHeld;
    const rates = [0, 0.18, 0] as const;
    const edits = Promise.allSettled(rates.map((vatRate) => asManager(mgr).suppliers.update({ supplierId: A.supplierId, patch: { vatRate } })));
    // Let all three queue up behind the held row (each backend waiting on a lock — the first on
    // the holder's transaction id, the others on the tuple), then release it. A poll that times
    // out FAILS the test rather than releasing early.
    let waiting = 0;
    for (let t = 0; t < 500 && waiting < rates.length; t++) {
      const res = await holder.execute(
        sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`,
      );
      waiting = ((Array.isArray(res) ? res : (res as { rows: unknown[] }).rows)[0] as { n: number }).n;
      if (waiting < rates.length) await new Promise((r) => setTimeout(r, 10));
    }
    if (waiting < rates.length) {
      release();
      await hold;
      await holder.$client.end();
      throw new Error(`only ${waiting} of ${rates.length} supplier edits reached the row lock`);
    }
    release();
    await hold;
    await holder.$client.end();
    expect((await edits).every((e) => e.status === 'fulfilled')).toBe(true);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'supplier.vat_rate_changed'));
    const [final] = await db.select({ vatRate: suppliers.vatRate }).from(suppliers).where(eq(suppliers.id, A.supplierId));
    // Walk the chain from the starting value: every row's 'before' is the previous row's 'after'.
    let cur: string | null = '0.1800';
    const left = rows.map((r) => ({ before: (r.before as { vatRate: string | null }).vatRate, after: (r.after as { vatRate: string | null }).vatRate }));
    while (left.length) {
      const i = left.findIndex((x) => x.before === cur);
      expect(i, `a change from ${cur} (rows: ${JSON.stringify(left)})`).toBeGreaterThanOrEqual(0);
      cur = left[i]!.after;
      left.splice(i, 1);
    }
    expect(cur).toBe(final!.vatRate);
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });

  it('flag off ⇒ NOT_IMPLEMENTED before the gate, even for a manager on ₪5,000+', async () => {
    process.env.PAY_RUN_MARK_PAID = '0';
    const item = await invoice('5000.00', 'matched');
    await expect(markPaid('manager', item)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED', message: 'payRun.markPaidOff' });
  });
});
