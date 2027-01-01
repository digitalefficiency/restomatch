import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, eq, goodsReceipts, grLines, invoiceLines, invoices, poLines, purchaseOrders, restaurants, supplierContractPrices, testDbUrl } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { latestSetChoice } from '../match/consolidatedChoice';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/** A month invoice is held against the contract too, each note by the contract of the day it came. Fixed dates (October 2026). */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const at = (day: number) => new Date(`2026-10-${String(day).padStart(2, '0')}T06:00:00Z`);
const caller = () => appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } satisfies AppContext);
const features = (contracts: boolean) => db.update(restaurants).set({ settings: { features: { consolidatedMatch: true, contracts } } as never }).where(eq(restaurants.id, A.restaurantId));

async function note(number: string, qty: number, price: number | null, when: Date, unit = 'kg') {
  const [po] = await db.insert(purchaseOrders).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, expectedDeliveryAt: when, status: 'closed', source: 'manual' }).returning();
  const [gr] = await db.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: po!.id, receivedAt: when, status: 'completed', notes: `ת.מ. ${number}` }).returning();
  const [pl] = await db.insert(poLines).values({ poId: po!.id, productId: A.productId, qtyOrdered: String(qty), unit, unitPriceExpected: price == null ? null : String(price) }).returning();
  await db.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: A.productId, qtyReceived: String(qty), qtyRejected: '0' });
  return gr!.id;
}
const contract = (price: number, from: string, to: string | null = null, o: { t?: Tenant; unit?: string } = {}) =>
  db.insert(supplierContractPrices).values({ restaurantId: (o.t ?? A).restaurantId, supplierId: (o.t ?? A).supplierId, productId: (o.t ?? A).productId, unit: o.unit ?? 'kg', contractPrice: price.toFixed(4), validFrom: from, validTo: to });
interface Line { qty: number; price: number; text?: string }
async function invoice(lines: Line[], o: { listed?: Array<{ number: string; totalExclVat?: number }>; subtotal?: number } = {}) {
  const subtotal = o.subtotal ?? lines.reduce((s, l) => s + l.qty * l.price, 0);
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: A.restaurantId, supplierId: A.supplierId, invoiceNumber: `C-${randomUUID().slice(0, 8)}`, invoiceDate: at(31), status: 'parsed', source: 'email',
      totalExclVat: subtotal.toFixed(2), vatAmount: (subtotal * 0.18).toFixed(2), totalInclVat: (subtotal * 1.18).toFixed(2),
      ocrPayload: { provider: 'reconciled', raw: { kind: 'consolidated', periodStart: '2026-10-01', periodEnd: '2026-10-31', deliveryNotes: o.listed ?? [] } } as never,
    })
    .returning();
  for (const l of lines) {
    await db.insert(invoiceLines).values({ invoiceId: inv!.id, productId: A.productId, rawDescription: l.text ?? 'עגבניה', qtyBilled: String(l.qty), unit: 'kg', unitPriceBilled: String(l.price), lineTotal: (l.qty * l.price).toFixed(2) });
  }
  return inv!.id;
}
const proposal = async (invoiceId: string) => (await caller().consolidated.proposal({ invoiceId }))!;
const asked = (p: { findings: Array<{ type: string; countsAsLeak: boolean; expected: number | null; actual: number | null; deltaAmount: number }> }) =>
  p.findings.filter((f) => f.countsAsLeak).map((f) => [f.type, f.actual, f.expected, f.deltaAmount]);

beforeEach(async () => {
  await resetDb(db);
  await seedPlans(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
  await features(true);
});

describe('the contract is the ceiling of a month invoice too', () => {
  it('ordered and billed at 12 with a contract of 10: 20 on 10 kg, as on an ordinary invoice', async () => {
    await note('9001', 10, 12, at(5));
    const id = await invoice([{ qty: 10, price: 12 }]);
    await contract(10, '2026-01-01');
    const p = await proposal(id);
    expect(asked(p)).toEqual([['PRICE_HIGHER', 12, 10, 20]]);
    expect(p).toMatchObject({ byContract: true, totals: { deliveryNotesIls: 100, invoiceSubtotalIls: 120, leakIls: 20 } });
  });
  it('without the feature, and with a contract of another restaurant, nothing changes', async () => {
    await note('9001', 10, 12, at(5));
    const id = await invoice([{ qty: 10, price: 12 }]);
    await contract(10, '2026-01-01', null, { t: B });
    expect(await proposal(id)).toMatchObject({ status: 'matched', findings: [] });
    await contract(10, '2026-01-01');
    await features(false);
    const p = await proposal(id);
    expect(p).toMatchObject({ status: 'matched', findings: [] });
    expect(p).not.toHaveProperty('byContract');
  });
  it('a price agreed in the middle of the month counts from its day, not for the whole month', async () => {
    await note('9001', 10, 12, at(5));
    await note('9002', 10, 12, at(20));
    await contract(12, '2026-01-01', '2026-10-14');
    await contract(10, '2026-10-15');
    const p = await proposal(await invoice([{ qty: 10, price: 12, text: 'עגבניה ת.מ. 9001' }, { qty: 10, price: 12, text: 'עגבניה ת.מ. 9002' }]));
    expect(asked(p)).toEqual([['PRICE_HIGHER', 12, 10, 20]]);
    // Billed as agreed, on one line for the month: 10 kg at 12 and 10 kg at 10.
    expect(await proposal(await invoice([{ qty: 20, price: 11 }]))).toMatchObject({ status: 'matched', findings: [] });
  });
  it('the day of a delivery is the day at the restaurant, and the last day of a contract still counts', async () => {
    await note('9001', 10, 12, new Date('2026-10-14T21:30:00Z')); // 15.10 00:30 in Israel
    await note('9002', 10, 12, new Date('2026-10-14T20:30:00Z')); // 14.10 23:30
    await contract(10, '2026-01-01', '2026-10-14');
    const p = await proposal(await invoice([{ qty: 10, price: 12, text: 'עגבניה ת.מ. 9001' }, { qty: 10, price: 12, text: 'עגבניה ת.מ. 9002' }]));
    expect(asked(p)).toEqual([['PRICE_HIGHER', 12, 10, 20]]);
  });
  it('an order below the contract stands, and an order with no price is read by the contract', async () => {
    await note('9001', 10, 9, at(5));
    await contract(10, '2026-01-01');
    const own = await proposal(await invoice([{ qty: 10, price: 9 }]));
    expect(asked(own)).toEqual([]);
    expect(own).not.toHaveProperty('byContract');
    expect(asked(await proposal(await invoice([{ qty: 10, price: 10 }])))).toEqual([['PRICE_HIGHER', 10, 9, 10]]);
    await db.update(poLines).set({ unitPriceExpected: null });
    expect(asked(await proposal(await invoice([{ qty: 10, price: 12 }])))).toEqual([['PRICE_HIGHER', 12, 10, 20]]);
  });
  it('a contract in another unit is converted, and one that cannot be does not apply', async () => {
    await note('9001', 10, 12, at(5));
    const id = await invoice([{ qty: 10, price: 12 }]);
    await contract(0.01, '2026-01-01', null, { unit: 'g' });
    expect(asked(await proposal(id))).toEqual([['PRICE_HIGHER', 12, 10, 20]]);
    await db.update(supplierContractPrices).set({ unit: 'box' });
    expect(asked(await proposal(id))).toEqual([]);
  });
  it('a paper of notes and sums: what came is worth the contract price', async () => {
    await note('9001', 10, 12, at(5));
    await contract(10, '2026-01-01');
    const p = await proposal(await invoice([], { listed: [{ number: '9001', totalExclVat: 120 }], subtotal: 120 }));
    expect(asked(p)).toEqual([['TOTAL_MISMATCH', 120, 100, 20]]);
    expect(p.byContract).toBe(true);
  });
  it('a paid invoice of the same month, billed by its order, is still known to bill its own notes', async () => {
    await note('9001', 10, 12, at(5));
    await note('9002', 10, 10, at(20));
    const paid = await invoice([{ qty: 10, price: 12, text: 'עגבניה ת.מ. 9001' }]);
    await db.update(invoices).set({ status: 'paid' }).where(eq(invoices.id, paid));
    const id = await invoice([{ qty: 10, price: 10, text: 'עגבניה ת.מ. 9002' }]);
    const others = async () => (await caller().consolidated.proposeSet({ invoiceId: id }))!.flags.sameMonth;
    expect(await others()).toEqual([]);
    await contract(10, '2026-01-01');
    expect(await others()).toEqual([]);
  });
  it('a checked invoice is no longer up to date when a lower contract is entered', async () => {
    await note('9001', 10, 12, at(5));
    const id = await invoice([{ qty: 10, price: 12 }]);
    const shown = (await caller().consolidated.proposeSet({ invoiceId: id }))!.shown;
    await caller().consolidated.chooseSet({ invoiceId: id, grIds: shown.grIds, seen: shown.seen, clientMutationId: randomUUID() });
    expect(await latestSetChoice(db, A.restaurantId, id)).toMatchObject({ clean: true, upToDate: true });
    await contract(10, '2026-01-01');
    expect(await latestSetChoice(db, A.restaurantId, id)).toMatchObject({ clean: false, upToDate: false });
  });
});
