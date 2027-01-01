import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  auditLog, createDb, desc, discrepancies, eq, goodsReceipts, grLines, invoiceLines, invoices, matchRuns, notificationsOutbox,
  poLines, purchaseOrders, recoveryClaims, restaurants, sql, supplierContractPrices, testDbUrl,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { resolveExpectedPrice } from '../orders/expectedPrice';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';
import { restaurantDateKey } from './helpers/il-day';

/** AU-15 · from three "המחיר עודכן בהסכמה" to one contract price, through the real decisions and the real match. */
const db = createDb(testDbUrl());
let A: Tenant;
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const dayKey = (n: number) => restaurantDateKey({ dayOffset: n });
const caller = (role: Session['role'] = 'owner') => appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role } } satisfies AppContext);
const settings = (o: { contracts?: boolean; option?: boolean } = {}) =>
  db.update(restaurants).set({ settings: { features: { contracts: o.contracts ?? true, consolidatedMatch: true }, ...(o.option === undefined ? {} : { automations: { ruleSuggestions: o.option } }) } as never }).where(eq(restaurants.id, A.restaurantId));

/** One order, its delivery and its invoice, matched by the engine. */
async function delivery(o: { billed: number; ordered: number; days: number; orderUnit?: string; billedUnit?: string; qty?: number; billedQty?: number }) {
  const when = daysAgo(o.days);
  const qty = o.qty ?? 10;
  const [po] = await db.insert(purchaseOrders).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, expectedDeliveryAt: when, status: 'closed', source: 'manual' }).returning();
  const [pl] = await db.insert(poLines).values({ poId: po!.id, productId: A.productId, qtyOrdered: String(qty), unit: o.orderUnit ?? 'kg', unitPriceExpected: String(o.ordered) }).returning();
  const [gr] = await db.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: po!.id, receivedAt: when, status: 'completed' }).returning();
  await db.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: A.productId, qtyReceived: String(qty), qtyRejected: '0' });
  const billedQty = o.billedQty ?? qty;
  const total = billedQty * o.billed;
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: A.restaurantId, supplierId: A.supplierId, invoiceNumber: `S-${randomUUID().slice(0, 8)}`, invoiceDate: when, status: 'parsed', source: 'photo',
      totalExclVat: total.toFixed(2), vatAmount: (total * 0.18).toFixed(2), totalInclVat: (total * 1.18).toFixed(2),
    })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: inv!.id, productId: A.productId, rawDescription: 'עגבניה', qtyBilled: String(billedQty), unit: o.billedUnit ?? 'kg', unitPriceBilled: String(o.billed), lineTotal: total.toFixed(2) });
  await caller().match.runForInvoice({ invoiceId: inv!.id });
  return inv!.id;
}
const gapsOf = async (invoiceId: string) => {
  const [run] = await db.select({ id: matchRuns.id }).from(matchRuns).where(eq(matchRuns.invoiceId, invoiceId)).orderBy(desc(matchRuns.runAt)).limit(1);
  return (await db.select().from(discrepancies).where(eq(discrepancies.matchRunId, run!.id))).filter((d) => d.type === 'PRICE_HIGHER');
};
async function agreed(o: Parameters<typeof delivery>[0], reasonCode: 'price_agreed' | 'negligible' = 'price_agreed') {
  const invoiceId = await delivery(o);
  const [gap] = await gapsOf(invoiceId);
  await caller().approvals.reject({ discrepancyId: gap!.id, reasonCode, reason: 'סוכם בטלפון' });
  return { invoiceId, discrepancyId: gap!.id };
}
const three = async () => [await agreed({ billed: 41.8, ordered: 38, days: 15 }), await agreed({ billed: 42.1, ordered: 38, days: 8 }), await agreed({ billed: 42, ordered: 38, days: 1 })];
const list = async (role: Session['role'] = 'owner') => (await caller(role).suggestions.list()).items;
const audits = (prefix = 'suggestion.%') => db.select().from(auditLog).where(sql`${auditLog.action} like ${prefix}`).orderBy(auditLog.at);
const accept = (o: Partial<{ key: string; contractPrice: number; validFrom: string; clientMutationId: string }> & { key: string }, role: Session['role'] = 'owner') =>
  caller(role).suggestions.acceptContractPrice({ contractPrice: 42, validFrom: dayKey(0), clientMutationId: randomUUID(), ...o });
/** Every row a past sum is made of. */
const past = async () => JSON.stringify(await Promise.all([db.select().from(discrepancies).orderBy(discrepancies.id), db.select().from(matchRuns).orderBy(matchRuns.id), db.select().from(recoveryClaims).orderBy(recoveryClaims.id), db.select().from(invoices).orderBy(invoices.id), db.select().from(poLines).orderBy(poLines.id)]));

beforeEach(async () => {
  await resetDb(db);
  await seedPlans(db);
  A = await seedTenant(db, 'A');
  await db.delete(goodsReceipts).where(eq(goodsReceipts.id, A.grId)); // today's own order would be a second candidate
  await db.delete(purchaseOrders).where(eq(purchaseOrders.id, A.poId));
  await settings();
});
afterAll(async () => resetDb(db));

describe('suggestions.list', () => {
  it('three agreed prices of one product become one proposal with its evidence', async () => {
    const waived = await three();
    const res = await caller().suggestions.list();
    expect(res).toMatchObject({ canAccept: true, canDismiss: true });
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ kind: 'contract_price', supplierName: A.supplierName, productName: 'עגבניה A', unit: 'kg', price: 42, min: 41.8, max: 42.1 });
    expect(res.items[0]!.evidence.map((e) => e.invoiceId).sort()).toEqual(waived.map((w) => w.invoiceId).sort());
  });
  it('the manager sees it and may put it aside, the bookkeeper only sees it', async () => {
    await three();
    expect(await caller('manager').suggestions.list()).toMatchObject({ canAccept: false, canDismiss: true, items: [{ price: 42 }] });
    expect(await caller('bookkeeper').suggestions.list()).toMatchObject({ canAccept: false, canDismiss: false, items: [{ price: 42 }] });
  });
  it('another reason does not count, and neither does a decision that was taken back', async () => {
    await agreed({ billed: 42, ordered: 38, days: 15 });
    await agreed({ billed: 42, ordered: 38, days: 8 });
    await agreed({ billed: 42, ordered: 38, days: 3 }, 'negligible');
    expect(await list()).toEqual([]);
    const third = await agreed({ billed: 42, ordered: 38, days: 1 });
    expect(await list()).toHaveLength(1);
    await caller().approvals.reopen({ discrepancyId: third.discrepancyId });
    expect(await list()).toEqual([]);
  });
  it('an invoice checked again keeps its decision, and is still one invoice', async () => {
    const [first] = await three();
    await caller().match.runForInvoice({ invoiceId: first!.invoiceId });
    const after = await gapsOf(first!.invoiceId);
    expect(after[0]!.id).not.toBe(first!.discrepancyId);
    expect((await list())[0]!.evidence).toHaveLength(3);
    await db.delete(invoices).where(eq(invoices.id, first!.invoiceId));
    expect(await list()).toEqual([]);
  });
  it('billed by the gram, ordered by the kilo: the price is per kilo', async () => {
    for (const days of [1, 8, 15]) await agreed({ billed: 0.042, billedUnit: 'g', billedQty: 10_000, ordered: 38, days });
    expect((await list())[0]).toMatchObject({ unit: 'kg', price: 42 });
  });
  it('the option off: nothing to show, and nothing can be done', async () => {
    await three();
    const key = (await list())[0]!.key;
    await settings({ option: false });
    expect(await list()).toEqual([]);
    await expect(accept({ key })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller().suggestions.dismiss({ key, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await settings({ contracts: false });
    expect(await list()).toEqual([]);
    await expect(accept({ key })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('suggestions.acceptContractPrice', () => {
  it('writes one contract price from today and moves no row of the past', async () => {
    await three();
    const [s] = await list();
    const before = await past();
    const outbox = await db.select().from(notificationsOutbox);
    const input = { key: s!.key, contractPrice: 42, validFrom: dayKey(0), clientMutationId: randomUUID() };
    const res = await caller().suggestions.acceptContractPrice(input);
    expect(await caller().suggestions.acceptContractPrice(input)).toEqual(res); // the same click again
    const rows = await db.select().from(supplierContractPrices);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: res.contractId, supplierId: A.supplierId, productId: A.productId, unit: 'kg', contractPrice: '42.0000', validFrom: dayKey(0), validTo: null, source: 'manual' });
    expect(await past()).toBe(before);
    expect(await db.select().from(notificationsOutbox)).toHaveLength(outbox.length);
    const log = await audits();
    expect(log.map((a) => a.action)).toEqual(['suggestion.accepted']);
    expect(log[0]!.after).toMatchObject({ key: s!.key, contractPrice: 42, validFrom: dayKey(0), waives: 3, automationId: 'A20' });
    expect(await list()).toEqual([]);
  });
  it('checked again after the price was accepted, a past invoice keeps its gap', async () => {
    const past = await delivery({ billed: 45, ordered: 38, days: 20 });
    const before = (await gapsOf(past)).map((g) => [g.expectedValue, g.actualValue, g.deltaAmount]);
    await three();
    await accept({ key: (await list())[0]!.key });
    await caller().match.runForInvoice({ invoiceId: past });
    expect((await gapsOf(past)).map((g) => [g.expectedValue, g.actualValue, g.deltaAmount])).toEqual(before);
  });
  it('from a later day', async () => {
    await three();
    await accept({ key: (await list())[0]!.key, validFrom: dayKey(5) });
    expect((await db.select().from(supplierContractPrices))[0]).toMatchObject({ validFrom: dayKey(5), contractPrice: '42.0000' });
    expect(await list()).toEqual([]);
  });
  it('never from a past day, never by management, never twice', async () => {
    await three();
    const key = (await list())[0]!.key;
    await expect(accept({ key, validFrom: dayKey(-1) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(accept({ key }, 'manager')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await accept({ key });
    await expect(accept({ key })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.select().from(supplierContractPrices)).toHaveLength(1);
  });
  it('a proposal that no longer holds is refused and writes nothing', async () => {
    const waived = await three();
    const key = (await list())[0]!.key;
    await caller().approvals.reopen({ discrepancyId: waived[2]!.discrepancyId });
    await expect(accept({ key })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.select().from(supplierContractPrices)).toEqual([]);
    expect(await audits()).toEqual([]);
  });
  it('two clicks at once make one price', async () => {
    await three();
    const key = (await list())[0]!.key;
    const res = await Promise.allSettled([accept({ key, contractPrice: 42 }), accept({ key, contractPrice: 41 })]);
    expect(res.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await audits('suggestion.accepted')).toHaveLength(1);
  });
});

describe('what an accepted price does to the next invoice', () => {
  const settled = async () => {
    await three();
    await accept({ key: (await list())[0]!.key });
  };
  it('an order built on it is not flagged at the agreed price, and is above it', async () => {
    await settled();
    const line = { productId: A.productId, unit: 'kg' };
    const expected = [...(await resolveExpectedPrice(db, { restaurantId: A.restaurantId, supplierId: A.supplierId, at: new Date(), lines: [line] })).values()][0]!;
    expect(expected).toMatchObject({ unitPrice: 42, source: 'contract' });
    expect(await gapsOf(await delivery({ billed: 42, ordered: expected.unitPrice, days: 0 }))).toEqual([]);
    expect((await gapsOf(await delivery({ billed: 46, ordered: expected.unitPrice, days: 0 }))).map((g) => [Number(g.expectedValue), Number(g.deltaAmount)])).toEqual([[42, 40]]);
  });
  it('an order with its own lower price is still flagged: the contract is a ceiling', async () => {
    await settled();
    expect((await gapsOf(await delivery({ billed: 42, ordered: 38, days: 0 }))).map((g) => Number(g.expectedValue))).toEqual([38]);
  });
  it('a month invoice reads it too', async () => {
    await settled();
    const month = async (billed: number) => {
      const [po] = await db.insert(purchaseOrders).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, expectedDeliveryAt: new Date(), status: 'closed', source: 'manual' }).returning();
      const number = String(9000 + Math.round(billed * 10));
      const [gr] = await db.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: po!.id, receivedAt: new Date(), status: 'completed', notes: `ת.מ. ${number}` }).returning();
      const [pl] = await db.insert(poLines).values({ poId: po!.id, productId: A.productId, qtyOrdered: '10', unit: 'kg', unitPriceExpected: '50' }).returning();
      await db.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: A.productId, qtyReceived: '10', qtyRejected: '0' });
      const total = billed * 10;
      const [inv] = await db.insert(invoices).values({
        restaurantId: A.restaurantId, supplierId: A.supplierId, invoiceNumber: `M-${number}`, invoiceDate: new Date(), status: 'parsed', source: 'email',
        totalExclVat: total.toFixed(2), vatAmount: (total * 0.18).toFixed(2), totalInclVat: (total * 1.18).toFixed(2),
        ocrPayload: { provider: 'reconciled', raw: { kind: 'consolidated', periodStart: dayKey(-1), periodEnd: dayKey(1), deliveryNotes: [{ number }] } } as never,
      }).returning();
      await db.insert(invoiceLines).values({ invoiceId: inv!.id, productId: A.productId, rawDescription: `עגבניה ת.מ. ${number}`, qtyBilled: '10', unit: 'kg', unitPriceBilled: String(billed), lineTotal: total.toFixed(2) });
      const p = (await caller().consolidated.proposal({ invoiceId: inv!.id }))!;
      return p.findings.filter((f) => f.countsAsLeak).map((f) => [f.type, f.actual, f.expected, f.deltaAmount]);
    };
    expect(await month(42)).toEqual([]);
    expect(await month(46)).toEqual([['PRICE_HIGHER', 46, 42, 40]]);
  });
});

describe('suggestions.dismiss and undo', () => {
  it('put aside by management: one audit row, hidden for 90 days, back at once when undone', async () => {
    await three();
    const key = (await list())[0]!.key;
    const input = { key, clientMutationId: randomUUID() };
    await caller('manager').suggestions.dismiss(input);
    await caller('manager').suggestions.dismiss(input);
    expect((await audits()).map((a) => [a.action, (a.after as { automationId: string }).automationId])).toEqual([['suggestion.dismissed', 'A20']]);
    expect(await list()).toEqual([]);
    await expect(accept({ key })).rejects.toMatchObject({ code: 'CONFLICT' });
    await caller('manager').suggestions.undo({ key, clientMutationId: randomUUID() });
    expect(await list()).toHaveLength(1);
  });
  it('an accepted price taken back: the contract is gone and the proposal is back', async () => {
    await three();
    const key = (await list())[0]!.key;
    await accept({ key });
    await expect(caller('manager').suggestions.undo({ key, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await caller().suggestions.undo({ key, clientMutationId: randomUUID() });
    expect(await db.select().from(supplierContractPrices)).toEqual([]);
    expect(await list()).toHaveLength(1);
  });
  it('a price that already started today gets its own price back', async () => {
    await three();
    const [row] = await db.insert(supplierContractPrices).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, productId: A.productId, unit: 'ק״ג', contractPrice: '39.0000', validFrom: dayKey(0) }).returning();
    const key = (await list())[0]!.key;
    await accept({ key });
    await caller().suggestions.undo({ key, clientMutationId: randomUUID() });
    expect(await db.select().from(supplierContractPrices)).toMatchObject([{ id: row!.id, unit: 'ק״ג', contractPrice: '39.0000' }]);
  });
  it('a price changed since, or an undo that comes late, is left alone', async () => {
    await three();
    const key = (await list())[0]!.key;
    await expect(caller().suggestions.undo({ key, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'CONFLICT' });
    const { contractId } = await accept({ key });
    await caller().contracts.update({ id: contractId, contractPrice: 41 });
    await expect(caller().suggestions.undo({ key, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.select().from(supplierContractPrices)).toMatchObject([{ contractPrice: '41.0000' }]);
  });
});
