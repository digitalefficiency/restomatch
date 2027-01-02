import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, eq, goodsReceipts, grLines, invoices, poLines, purchaseOrders, sql, testDbUrl } from '@restomatch/db';
import { walkInPriceSources } from '../receiving/walkInPrices';
import { resetDb, seedTenant, type Tenant } from './fixtures';
import { confirmWalkIn, countWalkIn, member, mut, type Caller } from './helpers/walk-in';

/** Goods without an order: another restaurant, and the roles that may not. */

const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const a = {} as Record<'owner' | 'manager' | 'receiver' | 'chef' | 'bookkeeper', Caller>;
let b: Caller;
let open: { poId: string; receiptId: string };
let counted: { poId: string; receiptId: string };
let bLine = '';

beforeAll(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
  for (const r of ['owner', 'manager', 'receiver', 'chef', 'bookkeeper'] as const) a[r] = await member(db, A.restaurantId, r);
  b = await member(db, B.restaurantId, 'owner');
  counted = await countWalkIn(b, B.supplierId, [{ name: 'גבינה', qty: 4 }]);
  open = await countWalkIn(b, B.supplierId, [{ name: 'חלב', qty: 2 }], { close: false });
  bLine = (await db.select({ id: grLines.id }).from(grLines).where(eq(grLines.grId, open.receiptId)))[0]!.id;
});
afterAll(() => resetDb(db));

const NOT_FOUND = { code: 'NOT_FOUND' };
const snapshot = async () =>
  JSON.stringify(
    await db.execute(sql`select po.id, po.status, po.updated_at, gr.status as g, (select count(*) from po_lines l where l.po_id = po.id) as n
      from purchase_orders po left join goods_receipts gr on gr.po_id = po.id where po.restaurant_id = ${B.restaurantId} order by po.id`),
  );

describe("another restaurant's delivery", () => {
  it('every call answers NOT_FOUND and nothing of it changes', async () => {
    const before = await snapshot();
    const v = { version: 'x', clientMutationId: randomUUID() };
    const o = a.owner.walkIn;
    await expect(o.start({ supplierId: B.supplierId, otherDelivery: true, clientMutationId: mut() })).rejects.toMatchObject(NOT_FOUND);
    await expect(o.discard({ receiptId: open.receiptId })).rejects.toMatchObject(NOT_FOUND);
    await expect(o.items({ receiptId: open.receiptId })).rejects.toMatchObject(NOT_FOUND);
    await expect(o.addLine({ receiptId: open.receiptId, name: 'x', unit: 'y' })).rejects.toMatchObject(NOT_FOUND);
    await expect(o.removeLine({ receiptId: open.receiptId, grLineId: bLine })).rejects.toMatchObject(NOT_FOUND);
    await expect(o.review({ poId: counted.poId })).rejects.toMatchObject(NOT_FOUND);
    await expect(o.confirm({ receiptId: counted.receiptId, ...v })).rejects.toMatchObject(NOT_FOUND);
    await expect(o.reject({ receiptId: counted.receiptId, ...v, clientMutationId: randomUUID() })).rejects.toMatchObject(NOT_FOUND);
    await expect(o.undo({ receiptId: counted.receiptId })).rejects.toMatchObject(NOT_FOUND);
    expect(await o.forInvoice({ invoiceId: B.invoiceId })).toBeNull();
    expect(await o.waiting()).toEqual([]);
    expect(JSON.stringify(await o.suppliers())).not.toContain(B.supplierId);
    expect(await snapshot()).toBe(before);
  });

  it("another restaurant's product and line are refused on one's own delivery", async () => {
    const own = await countWalkIn(a.receiver, A.supplierId, [], { close: false });
    await expect(a.receiver.walkIn.addLine({ receiptId: own.receiptId, name: 'x', unit: 'y', productId: B.productId })).rejects.toMatchObject(NOT_FOUND);
    await a.receiver.walkIn.removeLine({ receiptId: own.receiptId, grLineId: bLine }); // not on this receipt: a no-op
    expect(await db.select().from(grLines).where(eq(grLines.id, bLine))).toHaveLength(1);
    await a.receiver.walkIn.discard({ receiptId: own.receiptId });
  });

  it('the price sources of another restaurant are not read', async () => {
    await confirmWalkIn(b, counted);
    const ids = (await db.select({ id: poLines.id }).from(poLines).where(eq(poLines.poId, counted.poId))).map((l) => l.id);
    expect((await walkInPriceSources(db, B.restaurantId, ids)).size).toBe(1);
    expect((await walkInPriceSources(db, A.restaurantId, ids)).size).toBe(0);
  });
});

describe('roles', () => {
  it('a receiver counts and cannot answer, read the prices or list what waits', async () => {
    const d = await countWalkIn(a.receiver, A.supplierId, [{ name: 'גבינה', qty: 4 }]);
    const { version } = await a.manager.walkIn.review({ poId: d.poId });
    for (const c of [a.receiver, a.chef, a.bookkeeper]) {
      await expect(c.walkIn.confirm({ receiptId: d.receiptId, version, clientMutationId: mut() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.walkIn.reject({ receiptId: d.receiptId, version, clientMutationId: mut() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.walkIn.undo({ receiptId: d.receiptId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.walkIn.review({ poId: d.poId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.walkIn.waiting()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.walkIn.forInvoice({ invoiceId: A.invoiceId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, d.poId)))[0]!.status).toBe('draft');
  });

  it("the photo: another restaurant's file is not taken, and the kitchen sends none", async () => {
    const n = async () => (await db.select().from(invoices)).length;
    const before = await n();
    const input = { storagePath: `${B.restaurantId}/x.jpg`, sha256: 'cd'.repeat(32), clientMutationId: mut() };
    await expect(a.receiver.walkIn.photo(input)).rejects.toMatchObject(NOT_FOUND);
    await expect(a.chef.walkIn.photo({ ...input, storagePath: `${A.restaurantId}/x.jpg`, clientMutationId: mut() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await n()).toBe(before);
  });

  it('the kitchen and bookkeeping open nothing', async () => {
    const n = async () => (await db.select().from(goodsReceipts)).length;
    const before = await n();
    for (const c of [a.chef, a.bookkeeper]) {
      await expect(c.walkIn.start({ supplierId: A.supplierId, otherDelivery: true, clientMutationId: mut() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.walkIn.suppliers()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(await n()).toBe(before);
  });

  it('a regular receipt is not a delivery without an order', async () => {
    await expect(a.owner.walkIn.discard({ receiptId: A.grId })).rejects.toMatchObject(NOT_FOUND);
    await expect(a.owner.walkIn.review({ poId: A.poId })).rejects.toMatchObject(NOT_FOUND);
  });
});
