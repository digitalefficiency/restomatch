import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, eq, goodsReceipts, grLines, invoices, matchRuns, poLines, purchaseOrders, restaurants, testDbUrl } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { computeMonthlyReport } from '../reports/monthly';
import { monthWindow } from '../routers/close';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/**
 * W3-05a `close.checklist`: the month-close figures that have no other home —
 * unchecked invoices, pending consolidated invoices, delivery notes no invoice
 * covers. Tenant-scoped (another restaurant's rows never count).
 */

const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const MONTH = '2026-09';

function callerFor(t: Tenant, role: Session['role'] = 'owner') {
  const session: Session = { userId: t.ownerUserId, restaurantId: t.restaurantId, role };
  const ctx: AppContext = { db, session };
  return appRouter.createCaller(ctx);
}

async function invoice(
  t: Tenant,
  v: { day: string; incl: string | null; status: 'ocr_pending' | 'parsed' | 'matched' | 'approved'; consolidated?: boolean },
) {
  // 'matched'/'approved' fixtures get a real, clean match run: "checked" is EXISTS(match_runs)
  // (lifecycle INVOICE_CHECKED), never the status column.
  const [row] = await db
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId,
      supplierId: t.supplierId,
      invoiceNumber: `C-${Math.random().toString(36).slice(2, 10)}`,
      invoiceDate: new Date(`${v.day}T10:00:00+03:00`),
      totalInclVat: v.incl,
      status: v.status,
      source: 'photo',
      ...(v.consolidated ? { ocrPayload: { raw: { kind: 'consolidated' } } as never } : {}),
    })
    .returning({ id: invoices.id });
  if (v.status === 'matched' || v.status === 'approved') {
    await db.insert(matchRuns).values({
      restaurantId: t.restaurantId,
      poId: t.poId,
      grId: t.grId,
      invoiceId: row!.id,
      overallStatus: 'clean',
      totalDiscrepancyAmount: '0.00',
    });
  }
  return row!.id;
}

/** A delivery note on its own PO (one receipt per PO), ₪8.50 per unit, no invoice. */
async function note(t: Tenant, day: string, qty: string) {
  const at = new Date(`${day}T08:00:00+03:00`);
  const [po] = await db
    .insert(purchaseOrders)
    .values({ restaurantId: t.restaurantId, supplierId: t.supplierId, expectedDeliveryAt: at, status: 'sent', source: 'manual' })
    .returning({ id: purchaseOrders.id });
  const [line] = await db
    .insert(poLines)
    .values({ poId: po!.id, rawDescription: 'עגבניות', qtyOrdered: qty, unit: 'kg', unitPriceExpected: '8.5' })
    .returning({ id: poLines.id });
  const [gr] = await db
    .insert(goodsReceipts)
    .values({
      restaurantId: t.restaurantId,
      poId: po!.id,
      receivedBy: t.ownerUserId,
      status: 'completed',
      receivedAt: at,
    })
    .returning({ id: goodsReceipts.id });
  await db.insert(grLines).values({ grId: gr!.id, poLineId: line!.id, qtyReceived: qty, qtyRejected: '0' });
}

beforeEach(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
});

afterAll(async () => {
  await (db as unknown as { $client?: { end?: () => Promise<void> } }).$client?.end?.();
});

describe('close.checklist (DB)', () => {
  it('unchecked = the register’s awaiting tab for the month, incl. VAT, agora-exact; checked and other months stay out', async () => {
    await invoice(A, { day: '2026-09-03', incl: '117.10', status: 'ocr_pending' });
    await invoice(A, { day: '2026-09-30', incl: '0.20', status: 'parsed' });
    await invoice(A, { day: '2026-09-12', incl: null, status: 'ocr_pending' }); // not read yet: counted, ₪0
    await invoice(A, { day: '2026-09-15', incl: '999.00', status: 'matched' }); // has a match run → checked
    await invoice(A, { day: '2026-10-01', incl: '50.00', status: 'parsed' }); // October (Israel time)
    await invoice(B, { day: '2026-09-05', incl: '777.00', status: 'parsed' }); // other tenant

    const r = await callerFor(A, 'bookkeeper').close.checklist({ month: MONTH });
    expect(r.month).toBe(MONTH);
    expect(r.unchecked).toEqual({ count: 3, amountIls: 117.3 });
    // One home per number: the same figure as the register's awaiting tab at the step's link.
    const reg = await callerFor(A, 'bookkeeper').invoices.list({ monthOffset: r.monthOffset });
    expect(reg.counts.awaiting).toBe(r.unchecked.count);
  });

  it('an invoice waiting for its delivery’s count is not checked yet: the step counts it, as the list at its link does', async () => {
    const counted = await invoice(A, { day: '2026-09-10', incl: '585.00', status: 'parsed' });
    await invoice(A, { day: '2026-09-11', incl: '40.00', status: 'parsed' });
    // A count is open on the delivery, and the read holds the invoice for it (ocrInvoice).
    await db.update(goodsReceipts).set({ status: 'pending' }).where(eq(goodsReceipts.id, A.grId));
    await db.update(invoices).set({ ocrPayload: { raw: { heldForReceipts: [A.grId] } } as never }).where(eq(invoices.id, counted));

    const r = await callerFor(A, 'bookkeeper').close.checklist({ month: MONTH });
    const reg = await callerFor(A, 'bookkeeper').invoices.list({ monthOffset: r.monthOffset });
    expect(reg.rows.find((x) => x.id === counted)!.state).toBe('awaiting_count');
    expect(r.unchecked).toEqual({ count: 2, amountIls: 625 });
    // `?view=awaiting` opens the place "waiting", whose invoices these are.
    expect(reg.places.find((p) => p.id === 'wait')).toMatchObject({ count: 2, totalInclVatAgorot: 62_500 });
    // And the month's report asks for it: never "nothing open" while an invoice waits for a count.
    const nextActions = async () => (await computeMonthlyReport(db, A.restaurantId, MONTH)).nextActions;
    expect(await nextActions()).toEqual([
      { code: 'linkPending', params: { count: 1 } },
      { code: 'finishCounts', params: { count: 1 } },
    ]);

    await db.update(goodsReceipts).set({ status: 'completed' }).where(eq(goodsReceipts.id, A.grId));
  });

  it('pending consolidated invoices are their own T4 step, never also counted as unchecked (T2); settled ones drop out', async () => {
    const first = await invoice(A, { day: '2026-09-02', incl: '1000.00', status: 'parsed', consolidated: true });
    await invoice(A, { day: '2026-09-20', incl: '250.50', status: 'ocr_pending', consolidated: true });
    await invoice(A, { day: '2026-09-21', incl: '400.00', status: 'approved', consolidated: true });
    await invoice(B, { day: '2026-09-02', incl: '1.00', status: 'parsed', consolidated: true });

    const r = await callerFor(A).close.checklist({ month: MONTH });
    expect(r.consolidated).toEqual({ count: 2, amountIls: 1250.5, firstInvoiceId: first });
    // Never the same ₪ twice, and a T4 invoice never raised as a T2 alarm.
    expect(r.unchecked).toEqual({ count: 0, amountIls: 0 });
    // The register's awaiting tab (step 1's link) shows step 1 plus step 4's two awaiting rows.
    const reg = await callerFor(A).invoices.list({ monthOffset: r.monthOffset });
    expect(reg.counts.awaiting).toBe(r.unchecked.count + 2);
  });

  it('delivery notes no invoice covers: null while the ledger flag is off, else the reused coverage rule', async () => {
    await note(A, '2026-09-10', '4'); // 4 × ₪8.50 (PO price) = ₪34
    await note(B, '2026-09-10', '9');
    expect((await callerFor(A).close.checklist({ month: MONTH })).deliveryNotes).toBeNull();

    // Both tenants on: B's uncovered note (9 × ₪8.50) must never reach A's figure.
    for (const t of [A, B]) {
      await db
        .update(restaurants)
        .set({ settings: { features: { supplierLedger: true } } as never })
        .where(eq(restaurants.id, t.restaurantId));
    }
    const r = await callerFor(A).close.checklist({ month: MONTH });
    expect(r.deliveryNotes).toEqual({ count: 1, amountIls: 34 });
    expect((await callerFor(B).close.checklist({ month: MONTH })).deliveryNotes).toEqual({ count: 1, amountIls: 76.5 });
  });

  it('an empty month is all zeros (the page shows it calm, never as an alarm)', async () => {
    const r = await callerFor(A).close.checklist({ month: '2026-06' });
    expect(r.unchecked).toEqual({ count: 0, amountIls: 0 });
    expect(r.consolidated).toEqual({ count: 0, amountIls: 0, firstInvoiceId: null });
  });

  it('receiver and chef are refused (no purchase ₪)', async () => {
    await expect(callerFor(A, 'receiver').close.checklist({ month: MONTH })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(callerFor(A, 'chef').close.checklist({ month: MONTH })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects a malformed month', async () => {
    await expect(callerFor(A).close.checklist({ month: '2026-13' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('rejects a month outside the register range instead of returning another month under its label', async () => {
    // The month in Israel, as the register counts it: on a month's last evening it is the next one there two or three hours before it is in UTC.
    const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' })
      .format(new Date())
      .split('-')
      .map(Number) as [number, number];
    const ym = (back: number) => {
      const d = new Date(Date.UTC(year, month - 1 - back, 15));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    };
    await expect(callerFor(A).close.checklist({ month: ym(-2) })).rejects.toMatchObject({ code: 'BAD_REQUEST' }); // future
    await expect(callerFor(A).close.checklist({ month: ym(30) })).rejects.toMatchObject({ code: 'BAD_REQUEST' }); // > 24 back
    const ok = await callerFor(A).close.checklist({ month: ym(24) });
    expect(ok.month).toBe(ym(24));
    expect(ok.monthOffset).toBe(-24);
  });
});

describe('monthWindow', () => {
  it('is the month on the Israel wall clock (summer and winter offsets)', () => {
    const { start, end } = monthWindow('2026-10', 'Asia/Jerusalem');
    expect(start.toISOString()).toBe('2026-09-30T21:00:00.000Z'); // IDT (+3)
    expect(end.toISOString()).toBe('2026-10-31T22:00:00.000Z'); // IST (+2)
    expect(monthWindow('2026-12', 'Asia/Jerusalem').end.toISOString()).toBe('2026-12-31T22:00:00.000Z');
  });
});
