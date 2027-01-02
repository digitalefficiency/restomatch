import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, goodsReceipts, grLines, poLines, priceHistory, products, purchaseOrders, restaurants, sql, suppliers, testDbUrl } from '@restomatch/db';
import { computeSupplierDeliveries, computeSupplierPrices } from '../supplierPack';

const db = createDb(testDbUrl());
async function reset() {
  for (const t of [grLines, goodsReceipts, priceHistory, poLines, purchaseOrders, products, suppliers, restaurants]) await db.delete(t);
}
async function tenant(name: string) {
  const [r] = await db.insert(restaurants).values({ name }).returning();
  const [s] = await db.insert(suppliers).values({ restaurantId: r!.id, name: `ספק ${name}` }).returning();
  const [p] = await db.insert(products).values({ restaurantId: r!.id, canonicalName: `מוצר ${name}`, defaultUnit: 'ק״ג', supplierId: s!.id }).returning();
  return { rid: r!.id, sid: s!.id, pid: p!.id };
}
type T = Awaited<ReturnType<typeof tenant>>;
const price = (t: T, at: string, unitPrice: string, over: Partial<T> = {}) =>
  db.insert(priceHistory).values({ restaurantId: t.rid, supplierId: over.sid ?? t.sid, productId: over.pid ?? t.pid, observedAt: new Date(at), unitPrice, qty: '2' });
async function delivery(t: T, at: string, rows: Array<{ ordered: number; received: number; rejected?: number; missing?: boolean }>, o: { kind?: 'standard' | 'walk_in'; status?: 'pending' | 'completed' } = {}) {
  const [po] = await db.insert(purchaseOrders).values({ restaurantId: t.rid, supplierId: t.sid, status: 'closed', source: 'manual', kind: o.kind ?? 'standard' }).returning();
  const [gr] = await db.insert(goodsReceipts).values({ restaurantId: t.rid, poId: po!.id, receivedAt: new Date(at), status: o.status ?? 'completed' }).returning();
  for (const r of rows) {
    const [pl] = await db.insert(poLines).values({ poId: po!.id, productId: t.pid, qtyOrdered: String(r.ordered), unit: 'kg' }).returning();
    await db.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, qtyReceived: String(r.received), qtyRejected: String(r.rejected ?? 0), rejectReason: r.missing ? 'missing' : null });
  }
}
const H1 = { from: '2026-01-01', to: '2026-06-30' };
/** What the count screen leaves on a counted line. The API's own rule is tested with the screen's actions, in supplier-pack.db.test.ts. */
const counted = sql`(gl.qty_received > 0 OR gl.qty_rejected > 0 OR gl.reject_reason IS NOT NULL)`;
let A: T;
beforeEach(async () => {
  await reset();
  A = await tenant('A');
});
afterAll(reset);

describe('computeSupplierPrices', () => {
  it("reads the supplier's prices inside the Israeli days of the period, oldest first", async () => {
    await price(A, '2025-12-31T21:59:00Z', '1'); // 31.12, 23:59 in Israel
    await price(A, '2026-06-30T20:59:00Z', '3'); // 30.06, 23:59
    await price(A, '2025-12-31T22:00:00Z', '2'); // 01.01, 00:00
    await price(A, '2026-06-30T21:00:00Z', '4'); // 01.07, 00:00
    const rows = await computeSupplierPrices(db, A.rid, { supplierId: A.sid, ...H1 });
    expect(rows.map((r) => [r.day, r.price, r.qty])).toEqual([['2026-01-01', 2, 2], ['2026-06-30', 3, 2]]);
    expect(rows[0]).toMatchObject({ productId: A.pid, name: 'מוצר A', unit: 'ק״ג' });
  });
  it('never another restaurant, never another supplier', async () => {
    const B = await tenant('B');
    const [other] = await db.insert(suppliers).values({ restaurantId: A.rid, name: 'אחר' }).returning();
    await price(B, '2026-02-01T10:00:00Z', '9');
    await price(A, '2026-02-01T10:00:00Z', '9', { sid: other!.id });
    expect(await computeSupplierPrices(db, A.rid, { supplierId: A.sid, ...H1 })).toEqual([]);
    expect(await computeSupplierPrices(db, A.rid, { supplierId: B.sid, ...H1 })).toEqual([]);
  });
});

describe('computeSupplierDeliveries', () => {
  it('a line that came short or was sent back in part is not full', async () => {
    await delivery(A, '2026-03-01T08:00:00Z', [{ ordered: 10, received: 10 }, { ordered: 10, received: 6 }, { ordered: 5, received: 5, rejected: 1 }, { ordered: 4, received: 6 }]);
    expect(await computeSupplierDeliveries(db, A.rid, { supplierId: A.sid, ...H1 }, counted, 0.03)).toEqual({ lines: 4, full: 2 });
  });
  it("goods that are weighed: a few grams under the order is the order, up to the restaurant's own percentage", async () => {
    await delivery(A, '2026-03-01T08:00:00Z', [{ ordered: 10, received: 9.86 }, { ordered: 10, received: 9.7 }, { ordered: 10, received: 9.6 }, { ordered: 10, received: 9 }, { ordered: 2, received: 1 }]);
    const at = (qtyPercent: number) => computeSupplierDeliveries(db, A.rid, { supplierId: A.sid, ...H1 }, counted, qtyPercent);
    expect(await at(0.03)).toEqual({ lines: 5, full: 2 });
    expect(await at(0.05)).toEqual({ lines: 5, full: 3 });
    expect(await at(0)).toEqual({ lines: 5, full: 0 });
  });
  it('a line nobody counted is unknown; a line marked missing did not come', async () => {
    await delivery(A, '2026-03-01T08:00:00Z', [{ ordered: 10, received: 0 }, { ordered: 10, received: 0, missing: true }]);
    expect(await computeSupplierDeliveries(db, A.rid, { supplierId: A.sid, ...H1 }, counted, 0.03)).toEqual({ lines: 1, full: 0 });
  });
  it('an open count, a delivery without an order, another period and another restaurant stay out', async () => {
    const B = await tenant('B');
    const full = [{ ordered: 1, received: 1 }];
    await delivery(A, '2026-03-01T08:00:00Z', full, { status: 'pending' });
    await delivery(A, '2026-03-01T08:00:00Z', full, { kind: 'walk_in' });
    await delivery(A, '2026-07-01T08:00:00Z', full);
    await delivery(B, '2026-03-01T08:00:00Z', full);
    expect(await computeSupplierDeliveries(db, A.rid, { supplierId: A.sid, ...H1 }, counted, 0.03)).toEqual({ lines: 0, full: 0 });
  });
});
