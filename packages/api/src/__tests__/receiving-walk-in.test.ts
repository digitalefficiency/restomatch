import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  auditLog,
  createDb,
  eq,
  goodsReceipts,
  grLines,
  invoiceLines,
  invoices,
  matchRuns,
  poLines,
  purchaseOrders,
  restaurants,
  sql,
  supplierCatalogItems,
  supplierContractPrices,
  suppliers,
  testDbUrl,
} from '@restomatch/db';
import { walkInPriceSources } from '../receiving/walkInPrices';
import { deliveryNoteCoverage } from '../ledger/coverage';
import { loadDraft } from '../orders/drafts';
import { looseScanId } from '../ingest/looseRef';
import { resetDb, seedTenant, type Tenant } from './fixtures';
import { confirmWalkIn, countWalkIn, member, mut, queuedMatches, type Caller } from './helpers/walk-in';

/** Goods that arrived with no order (owner decision 21): the door, the count, the answer, and who may read it. */

const db = createDb(testDbUrl());
let A: Tenant;
let S = ''; // a supplier with no order
let owner: Caller;
let manager: Caller;
let receiver: Caller;

beforeEach(async () => {
  await resetDb(db);
  await db.execute(sql`delete from job_queue`);
  A = await seedTenant(db, 'A');
  const [s] = await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ירקות הגליל' }).returning({ id: suppliers.id });
  S = s!.id;
  owner = await member(db, A.restaurantId, 'owner');
  manager = await member(db, A.restaurantId, 'manager');
  receiver = await member(db, A.restaurantId, 'receiver');
});
afterAll(() => resetDb(db));

const TOMATO = { name: 'עגבניות שרי', qty: 8 };
const poOf = async (id: string) => (await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)))[0]!;
const linesOf = (poId: string) => db.select().from(poLines).where(eq(poLines.poId, poId));
const auditOf = (receiptId: string, action: string) =>
  db.select().from(auditLog).where(sql`${auditLog.entityId} = ${receiptId} and ${auditLog.action} = ${action}`);

async function arrival(o: { total?: string; qty?: string; scanGrId?: string; productId?: string; unitPrice?: string; supplierId?: string } = {}) {
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: A.restaurantId,
      supplierId: o.supplierId ?? S,
      invoiceNumber: `W-${Math.random().toString(36).slice(2, 8)}`,
      invoiceDate: new Date(),
      totalInclVat: o.total ?? '118.00',
      source: o.scanGrId ? 'photo' : 'email',
      status: 'matched',
      ocrPayload: { provider: 'reconciled', raw: o.scanGrId ? { scanGrId: o.scanGrId } : {} } as never,
    })
    .returning({ id: invoices.id });
  await db.insert(invoiceLines).values({
    invoiceId: inv!.id,
    productId: o.productId ?? null,
    rawDescription: 'עגבניות שרי',
    qtyBilled: o.qty ?? '10',
    unit: 'ק״ג',
    unitPriceBilled: o.unitPrice ?? '10',
    lineTotal: '100',
  });
  await db.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: inv!.id, poId: null, overallStatus: 'blocked' });
  return inv!.id;
}

describe('at the door', () => {
  it('one transaction makes the draft order and the open receipt, keyed internally', async () => {
    const r = await receiver.walkIn.start({ supplierId: S, clientMutationId: mut() });
    if (r.status !== 'started') throw new Error('not started');
    const po = await poOf(r.poId);
    expect(po).toMatchObject({ status: 'draft', kind: 'walk_in', sourceRef: `walk_in:${r.receiptId}`, supplierId: S });
    const [gr] = await db.select().from(goodsReceipts).where(eq(goodsReceipts.id, r.receiptId));
    expect(gr).toMatchObject({ status: 'pending', poId: r.poId });
  });

  it('a second press, a reload and a second phone get the same delivery', async () => {
    const key = mut();
    const one = await receiver.walkIn.start({ supplierId: S, clientMutationId: key });
    const again = await receiver.walkIn.start({ supplierId: S, clientMutationId: key });
    const reload = await receiver.walkIn.start({ supplierId: S, clientMutationId: mut() });
    const [x, y] = await Promise.all([
      manager.walkIn.start({ supplierId: S, clientMutationId: mut() }),
      owner.walkIn.start({ supplierId: S, clientMutationId: mut() }),
    ]);
    for (const r of [again, reload, x, y]) expect(r).toMatchObject({ receiptId: (one as { receiptId: string }).receiptId });
    expect(await db.select().from(purchaseOrders).where(eq(purchaseOrders.supplierId, S))).toHaveLength(1);
  });

  it('two phones at the same moment make one delivery', async () => {
    await Promise.all([receiver, manager, owner].map((c) => c.walkIn.start({ supplierId: S, clientMutationId: mut() })));
    expect(await db.select().from(purchaseOrders).where(eq(purchaseOrders.supplierId, S))).toHaveLength(1);
  });

  it('an open order of these days is offered first', async () => {
    const r = await receiver.walkIn.start({ supplierId: A.supplierId, clientMutationId: mut() });
    expect(r).toMatchObject({ status: 'open_orders', orders: [{ poId: A.poId, lineCount: 1 }] });
    const other = await receiver.walkIn.start({ supplierId: A.supplierId, otherDelivery: true, clientMutationId: mut() });
    expect(other.status).toBe('started');
  });

  it('suppliers: the recent one first, with its open order, and no ₪', async () => {
    const list = await receiver.walkIn.suppliers();
    expect(list.map((s) => s.id)).toEqual([A.supplierId, S]);
    expect(list[0]).toMatchObject({ recent: true, openOrders: [{ poId: A.poId }] });
    expect(JSON.stringify(list)).not.toMatch(/price|total|ils/i);
  });

  it('an empty delivery can be dropped; a counted one cannot', async () => {
    const empty = await receiver.walkIn.start({ supplierId: S, clientMutationId: mut() });
    if (empty.status !== 'started') throw new Error('x');
    await receiver.walkIn.discard({ receiptId: empty.receiptId });
    expect(await db.select().from(purchaseOrders).where(eq(purchaseOrders.supplierId, S))).toHaveLength(0);
    const d = await countWalkIn(receiver, S, [TOMATO], { close: false });
    await expect(receiver.walkIn.discard({ receiptId: d.receiptId })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('a supplier who is not in the list', () => {
  const sha = 'ab'.repeat(32);
  it("the receiver's photo waits with the incoming invoices, and the answer says nothing of it", async () => {
    const r = await receiver.walkIn.photo({ storagePath: `${A.restaurantId}/${looseScanId(A.restaurantId, sha)}.jpg`, sha256: sha, clientMutationId: mut() });
    expect(r).toEqual({ ok: true });
    expect(await db.select().from(purchaseOrders).where(eq(purchaseOrders.kind, 'walk_in'))).toHaveLength(0);
  });
});

describe('the order screens', () => {
  it('open, edit and load nothing of it before the answer', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    await expect(owner.orders.get({ poId: d.poId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(owner.orders.addOrderLine({ poId: d.poId, line: { rawDescription: 'x', qty: 1, unit: 'יח׳' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await loadDraft(db, A.restaurantId, d.poId)).toBeNull();
    await confirmWalkIn(manager, d);
    expect(await owner.orders.get({ poId: d.poId })).toMatchObject({ po: { status: 'closed' } });
  });
});

describe('the count', () => {
  it('offers names and units from the invoice, never its quantities or prices', async () => {
    const d = await countWalkIn(receiver, S, [], { close: false });
    await arrival({ scanGrId: d.receiptId, qty: '37', unitPrice: '91.25' });
    const r = await receiver.walkIn.items({ receiptId: d.receiptId });
    expect(r.invoiceRead).toBe(true);
    expect(r.items[0]).toMatchObject({ name: 'עגבניות שרי', unit: 'ק״ג', from: 'invoice' });
    expect(JSON.stringify(r)).not.toMatch(/37|91\.25|qty|price/i);
  });

  it('offers the guide and then the catalogue of the supplier, without ₪', async () => {
    await db.insert(supplierCatalogItems).values({ restaurantId: A.restaurantId, supplierId: S, supplierNameRaw: 'מלפפון', unit: 'ק״ג', listPrice: '4.44' });
    const d = await countWalkIn(receiver, S, [], { close: false });
    const r = await receiver.walkIn.items({ receiptId: d.receiptId });
    expect(r.items).toMatchObject([{ name: 'מלפפון', from: 'list' }]);
    expect(JSON.stringify(r)).not.toContain('4.44');
  });

  it('the same item twice is one line', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO], { close: false });
    const again = await receiver.walkIn.addLine({ receiptId: d.receiptId, name: ' עגבניות  שרי', unit: 'ק״ג' });
    expect(again.alreadyExisted).toBe(true);
    expect(await linesOf(d.poId)).toHaveLength(1);
  });

  it('nothing counted, or an item left uncounted, cannot be closed, not even as partial', async () => {
    const d = await countWalkIn(receiver, S, [], { close: false });
    await expect(receiver.receiving.submitReceipt({ grId: d.receiptId, clientMutationId: mut() })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await receiver.walkIn.addLine({ receiptId: d.receiptId, name: 'בצל', unit: 'ק״ג' });
    for (const closeAs of [undefined, 'partial'] as const) {
      await expect(receiver.receiving.submitReceipt({ grId: d.receiptId, closeAs, clientMutationId: mut() })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    }
    // Callers from before W2-05 send no mutation id: the rule is the same.
    await expect(receiver.receiving.submitReceipt({ grId: d.receiptId })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('closes complete, shows no ordered quantity, and takes no more items', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const gr = await receiver.receiving.getReceipt({ grId: d.receiptId });
    expect(gr.status).toBe('completed');
    expect(gr.lines[0]).toMatchObject({ orderedQty: null, qtyReceived: '8.000' });
    await expect(receiver.walkIn.addLine({ receiptId: d.receiptId, name: 'בצל', unit: 'ק״ג' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(receiver.walkIn.removeLine({ receiptId: d.receiptId, grLineId: gr.lines[0]!.grLineId })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('is on "היום" while open and once received, never late, and resumable', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO], { close: false });
    await db.update(purchaseOrders).set({ createdAt: new Date(Date.now() - 3 * 86_400_000) }).where(eq(purchaseOrders.id, d.poId));
    const row = async () => (await receiver.receiving.todayExpectations({ includeLate: true })).find((r) => r.poId === d.poId);
    expect(await row()).toMatchObject({ walkIn: true, late: false, receiptStatus: 'pending', receiptId: d.receiptId });
    expect(await receiver.receiving.startReceipt({ poId: d.poId })).toMatchObject({ receiptId: d.receiptId, alreadyExisted: true });
    await receiver.receiving.submitReceipt({ grId: d.receiptId, clientMutationId: mut() });
    expect(await row()).toMatchObject({ walkIn: true, late: false, receiptStatus: 'completed' });
    await confirmWalkIn(manager, d);
    expect(await row()).toMatchObject({ walkIn: true, late: false, receiptStatus: 'completed' });
  });
});

describe('until it is confirmed it is not an order', () => {
  it('no order list, draft count, edit, send, merge or removal touches it', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const [line] = await linesOf(d.poId);
    const list = await owner.orders.list({});
    expect(JSON.stringify(list)).not.toContain(d.poId);
    expect(await owner.orders.viewCounts()).toMatchObject({ drafts: 0 });
    await expect(owner.orders.updateOrderLine({ poLineId: line!.id, patch: { qtyOrdered: 99 } } as never)).rejects.toThrow();
    await expect(owner.orders.deleteOrderLine({ poLineId: line!.id } as never)).rejects.toThrow();
    await expect(owner.orders.placeOrder({ poId: d.poId } as never)).rejects.toThrow();
    await expect(owner.orders.cancelOrder({ poId: d.poId } as never)).rejects.toThrow();
    expect(await poOf(d.poId)).toMatchObject({ status: 'draft', sentAt: null });
    expect(await linesOf(d.poId)).toHaveLength(1);
  });

  it('no document list and no price history counts it before the answer; both answers decide', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const notes = async () => JSON.stringify(await deliveryNoteCoverage(db, A.restaurantId, S, new Date(Date.now() - 86_400_000), new Date(Date.now() + 86_400_000)));
    expect(await notes()).not.toContain(d.receiptId);
    await confirmWalkIn(manager, d);
    expect(await notes()).toContain(d.receiptId);
  });
});

describe('the answer', () => {
  it('ordered: the counted quantity, the contract price before the list, one re-match, one audit row', async () => {
    await db.update(restaurants).set({ settings: { features: { contracts: true } } as never }).where(eq(restaurants.id, A.restaurantId));
    await db.insert(supplierContractPrices).values({ restaurantId: A.restaurantId, supplierId: S, productId: A.productId, contractPrice: '7', validFrom: '2020-01-01' });
    await db.insert(supplierCatalogItems).values({ restaurantId: A.restaurantId, supplierId: S, productId: A.productId, supplierNameRaw: 'עגבניה', unit: 'ק״ג', listPrice: '9' });
    const d = await countWalkIn(receiver, S, [{ ...TOMATO, productId: A.productId, rejected: 1 }, { name: 'בצל', qty: 3 }]);
    const inv = await arrival({ scanGrId: d.receiptId, productId: A.productId });
    await db.execute(sql`delete from job_queue`);

    const review = await manager.walkIn.review({ poId: d.poId });
    expect(review).toMatchObject({ state: 'waiting', canConfirm: true, countedByRole: 'receiver', invoice: { id: inv, scanned: true } });
    expect(review.lines).toMatchObject([
      { name: 'בצל', qty: 3, expectedPrice: null, priceSource: null },
      { name: 'עגבניות שרי', qty: 8, rejected: 1, expectedPrice: 7, priceSource: 'contract' },
    ]);
    await manager.walkIn.confirm({ receiptId: d.receiptId, version: review.version, clientMutationId: mut() });

    expect(await poOf(d.poId)).toMatchObject({ status: 'closed', sentAt: null, sentChannel: null, totalEstimated: null });
    const lines = await linesOf(d.poId);
    const by = (name: string) => lines.find((l) => l.rawDescription === name)!;
    expect(by('עגבניות שרי')).toMatchObject({ qtyOrdered: '8.000', unitPriceExpected: '7.0000' });
    expect(by('בצל')).toMatchObject({ qtyOrdered: '3.000', unitPriceExpected: null });
    expect((await queuedMatches(db)).map((q) => q.invoiceId)).toEqual([inv]);
    expect(await auditOf(d.receiptId, 'receipt.walk_in_confirmed')).toHaveLength(1);
    const sources = await walkInPriceSources(db, A.restaurantId, lines.map((l) => l.id));
    expect(sources.get(by('עגבניות שרי').id)).toBe('contract');
    expect(sources.get(by('בצל').id)).toBeNull();
    expect(await walkInPriceSources(db, A.restaurantId, [A.poLineId])).toEqual(new Map());
  });

  it('a second press of the same answer changes nothing', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    await arrival({ scanGrId: d.receiptId });
    await db.execute(sql`delete from job_queue`);
    const { version } = await manager.walkIn.review({ poId: d.poId });
    const answer = { receiptId: d.receiptId, version, clientMutationId: mut() };
    await manager.walkIn.confirm(answer);
    await manager.walkIn.confirm(answer);
    expect(await queuedMatches(db)).toHaveLength(1);
    expect(await auditOf(d.receiptId, 'receipt.walk_in_confirmed')).toHaveLength(1);
  });

  it('never the price of the invoice: unknown stays unknown', async () => {
    const d = await countWalkIn(receiver, S, [{ ...TOMATO, productId: A.productId }]);
    await arrival({ scanGrId: d.receiptId, productId: A.productId, unitPrice: '55' });
    await confirmWalkIn(manager, d);
    expect((await linesOf(d.poId))[0]!.unitPriceExpected).toBeNull();
  });

  it('not ordered: the delivery is closed out, no re-match, and the invoice stays as it was', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const inv = await arrival({ scanGrId: d.receiptId });
    await db.execute(sql`delete from job_queue`);
    const { version } = await manager.walkIn.review({ poId: d.poId });
    await manager.walkIn.reject({ receiptId: d.receiptId, version, clientMutationId: mut() });
    expect(await poOf(d.poId)).toMatchObject({ status: 'cancelled' });
    expect(await queuedMatches(db)).toHaveLength(0);
    expect((await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, inv)))[0]!.poId).toBeNull();
    expect(JSON.stringify(await owner.orders.list({}))).not.toContain(d.poId);
  });

  it('undo takes either answer back, with the quantities and prices, and matches again once', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const inv = await arrival({ scanGrId: d.receiptId });
    await confirmWalkIn(manager, d);
    await db.execute(sql`delete from job_queue`);
    await expect(owner.walkIn.undo({ receiptId: d.receiptId })).rejects.toMatchObject({ code: 'CONFLICT' }); // not their answer
    await manager.walkIn.undo({ receiptId: d.receiptId });
    expect(await poOf(d.poId)).toMatchObject({ status: 'draft' });
    expect((await linesOf(d.poId))[0]).toMatchObject({ qtyOrdered: '0.000', unitPriceExpected: null });
    expect((await queuedMatches(db)).map((q) => q.invoiceId)).toEqual([inv]);
    await expect(manager.walkIn.undo({ receiptId: d.receiptId })).rejects.toMatchObject({ code: 'CONFLICT' });
    const { version, state } = await manager.walkIn.review({ poId: d.poId });
    expect(state).toBe('waiting');
    await manager.walkIn.reject({ receiptId: d.receiptId, version, clientMutationId: mut() });
    await manager.walkIn.undo({ receiptId: d.receiptId });
    expect((await manager.walkIn.review({ poId: d.poId })).state).toBe('waiting');
  });

  it('a screen that is out of date is refused', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const { version } = await manager.walkIn.review({ poId: d.poId });
    await arrival({ scanGrId: d.receiptId }); // an invoice came while the screen was open
    await expect(manager.walkIn.confirm({ receiptId: d.receiptId, version, clientMutationId: mut() })).rejects.toMatchObject({ code: 'CONFLICT' });
    const fresh = await manager.walkIn.review({ poId: d.poId });
    await owner.walkIn.confirm({ receiptId: d.receiptId, version: fresh.version, clientMutationId: mut() });
    await expect(manager.walkIn.confirm({ receiptId: d.receiptId, version: fresh.version, clientMutationId: mut() })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a delivery still being counted has no answer yet', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO], { close: false });
    const r = await manager.walkIn.review({ poId: d.poId });
    expect(r).toMatchObject({ state: 'counting', canConfirm: false, canReject: false });
    await expect(manager.walkIn.confirm({ receiptId: d.receiptId, version: r.version, clientMutationId: mut() })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe("the owner's limit (₪5,000 including VAT)", () => {
  it('at the limit management cannot answer; the owner can', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const inv = await arrival({ scanGrId: d.receiptId, total: '5000.00' });
    const r = await manager.walkIn.review({ poId: d.poId });
    expect(r).toMatchObject({ ownerOnly: true, canConfirm: false, canReject: false, ownerLimit: 5000 });
    for (const answer of ['confirm', 'reject'] as const) {
      await expect(manager.walkIn[answer]({ receiptId: d.receiptId, version: r.version, clientMutationId: mut() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await owner.walkIn.forInvoice({ invoiceId: inv }))?.canConfirm).toBe(true);
    await confirmWalkIn(owner, d);
    expect((await poOf(d.poId)).status).toBe('closed');
  });

  it('one agora below the limit management answers', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    await arrival({ scanGrId: d.receiptId, total: '4999.99' });
    await confirmWalkIn(manager, d);
    expect((await poOf(d.poId)).status).toBe('closed');
  });

  it('management confirmed, then a large invoice came: it waits for the owner', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    await confirmWalkIn(manager, d);
    await arrival({ total: '6000.00' });
    expect(await manager.walkIn.review({ poId: d.poId })).toMatchObject({ state: 'owner', canConfirm: false });
    expect((await owner.walkIn.waiting()).map((w) => w.poId)).toEqual([d.poId]);
    await db.execute(sql`delete from job_queue`);
    await confirmWalkIn(owner, d);
    expect(await queuedMatches(db)).toHaveLength(1);
    expect((await owner.walkIn.review({ poId: d.poId })).state).toBe('confirmed');
  });
});

describe('the home task', () => {
  it('one row for who may answer, ₪ only when every delivery has its invoice', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const row = async (c: Caller) => (await c.tasks.mine()).tasks.find((t) => t.title === 'walkIn');
    expect(await row(manager)).toMatchObject({ count: 1, ilsAgorot: null, deepLink: `/dashboard/receiving?receipt=${d.poId}` });
    expect(await row(receiver)).toBeUndefined();
    await arrival({ scanGrId: d.receiptId, total: '5900.00' });
    expect(await row(owner)).toMatchObject({ count: 1, ilsAgorot: 590_000 });
    expect(await row(manager)).toBeUndefined(); // at the limit it is the owner's
    await confirmWalkIn(owner, d);
    expect(await row(owner)).toBeUndefined();
  });
});

it('the receiver reads no ₪ of it anywhere', async () => {
  const d = await countWalkIn(receiver, S, [{ ...TOMATO, productId: A.productId }]);
  await db.insert(supplierCatalogItems).values({ restaurantId: A.restaurantId, supplierId: S, productId: A.productId, supplierNameRaw: 'עגבניה', unit: 'ק״ג', listPrice: '76.54' });
  await confirmWalkIn(owner, d);
  const all = JSON.stringify([
    await receiver.receiving.getPo({ poId: d.poId }),
    await receiver.receiving.getReceipt({ grId: d.receiptId }),
    await receiver.receiving.todayExpectations({}),
    await receiver.walkIn.suppliers(),
  ]);
  expect(all).not.toContain('76.54');
  expect(all).not.toContain('walk_in:');
  expect((await db.select().from(grLines).where(eq(grLines.grId, d.receiptId)))[0]!.qtyReceived).toBe('8.000');
});
