import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, auditLog, createDb, eq, goodsReceipts, purchaseOrders, sql, supplierConfirmLinks, supplierResponses, testDbUrl } from '@restomatch/db';
import { setChangesHandled } from '../orders/changesHandled';
import { createSupplierLink } from '../supplierConfirm/service';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { resetDb, seedTenant, type Tenant } from './fixtures';
import { restaurantTodayAt } from './helpers/il-day';

/** "טופל" on the supplier's changes: the order leaves "needs action", count and list together. */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const callerFor = (t: Tenant, role: Session['role'] = 'manager') =>
  appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as AppContext);

async function answered(t: Tenant, status: 'confirmed' | 'changes' | null, inDays = 20) {
  const [row] = await db
    .insert(purchaseOrders)
    .values({
      restaurantId: t.restaurantId,
      supplierId: t.supplierId,
      status: 'sent',
      source: 'manual',
      expectedDeliveryAt: restaurantTodayAt(12, { dayOffset: inDays }),
    })
    .returning({ id: purchaseOrders.id });
  const poId = row!.id;
  if (status) {
    await createSupplierLink(db, t.restaurantId, poId);
    const [link] = await db.select({ id: supplierConfirmLinks.id }).from(supplierConfirmLinks).where(eq(supplierConfirmLinks.poId, poId));
    await db.insert(supplierResponses).values({ restaurantId: t.restaurantId, poId, linkId: link!.id, status, lines: [] });
  }
  return poId;
}
const marksOf = (poId: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.entityType, 'purchase_order'), eq(auditLog.entityId, poId)));

/** Count and rows of "needs action", which must always agree. */
async function action(t: Tenant) {
  const c = callerFor(t);
  const ids = (await c.orders.list({ view: 'action', limit: 100 })).map((o) => o.id);
  expect((await c.orders.viewCounts()).action).toBe(ids.length);
  return ids;
}

describe('orders.setChangesHandled', () => {
  beforeAll(async () => {
    await resetDb(db);
    A = await seedTenant(db, 'A');
    B = await seedTenant(db, 'B');
  });
  afterAll(async () => {
    await resetDb(db);
  });

  it('marking takes the order out of "needs action"; undoing brings it back; both say who', async () => {
    const c = callerFor(A);
    const poId = await answered(A, 'changes');
    const other = await answered(A, 'changes');
    expect(await action(A)).toEqual(expect.arrayContaining([poId, other]));
    expect((await c.orders.get({ poId })).changesHandled).toBeNull();

    await c.orders.setChangesHandled({ poId, handled: true });
    const ids = await action(A);
    expect(ids).not.toContain(poId);
    expect(ids).toContain(other);
    const { changesHandled } = await c.orders.get({ poId });
    expect(changesHandled?.at).toBeInstanceOf(Date);
    expect(changesHandled?.by).toBeTruthy();
    const rows = await c.orders.list({ limit: 100 });
    expect(rows.find((o) => o.id === poId)).toMatchObject({ supplierAnswer: 'changes', supplierChangesHandled: true });
    expect(rows.find((o) => o.id === other)).toMatchObject({ supplierChangesHandled: false });

    await c.orders.setChangesHandled({ poId, handled: false });
    expect(await action(A)).toContain(poId);
    expect((await c.orders.get({ poId })).changesHandled).toBeNull();
    expect((await marksOf(poId)).map((m) => m.userId)).toEqual([A.ownerUserId, A.ownerUserId]);
  });

  it('a second identical tap writes nothing', async () => {
    const poId = await answered(A, 'changes');
    await callerFor(A).orders.setChangesHandled({ poId, handled: false });
    expect(await marksOf(poId)).toHaveLength(0);
    await callerFor(A).orders.setChangesHandled({ poId, handled: true });
    await callerFor(A).orders.setChangesHandled({ poId, handled: true });
    expect(await marksOf(poId)).toHaveLength(1);
  });

  it('two marks in one transaction keep their order: each has its own clock, not the start of the transaction', async () => {
    const poId = await answered(A, 'changes');
    const args = { restaurantId: A.restaurantId, userId: A.ownerUserId, poId };
    await db.transaction(async (tx) => {
      await setChangesHandled(tx as never, { ...args, handled: true });
      await setChangesHandled(tx as never, { ...args, handled: false });
    });
    const [clock] = (await db.execute(
      sql`select count(distinct at)::int as moments from audit_log where entity_id = ${poId}`,
    )) as unknown as Array<{ moments: number }>;
    expect(clock!.moments).toBe(2);
    expect((await callerFor(A).orders.get({ poId })).changesHandled).toBeNull();
  });

  it('a late order stays in "needs action" after its changes are handled', async () => {
    const poId = await answered(A, 'changes', -2);
    await callerFor(A).orders.setChangesHandled({ poId, handled: true });
    expect(await action(A)).toContain(poId);
  });

  it('refuses an order with nothing to handle: no answer, confirmed as is, received, cancelled', async () => {
    const received = await answered(A, 'changes');
    await db.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: received, receivedBy: A.ownerUserId, status: 'completed' });
    const cancelled = await answered(A, 'changes');
    await db.update(purchaseOrders).set({ status: 'cancelled' }).where(eq(purchaseOrders.id, cancelled));
    for (const poId of [await answered(A, null), await answered(A, 'confirmed'), received, cancelled]) {
      await expect(callerFor(A).orders.setChangesHandled({ poId, handled: true })).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(await marksOf(poId)).toHaveLength(0);
    }
  });

  it('the chef may mark; the receiver and the bookkeeper may not', async () => {
    const poId = await answered(A, 'changes');
    for (const role of ['receiver', 'bookkeeper'] as const) {
      await expect(callerFor(A, role).orders.setChangesHandled({ poId, handled: true })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    await expect(callerFor(A, 'chef').orders.setChangesHandled({ poId, handled: true })).resolves.toEqual({ handled: true });
  });

  it("tenant isolation: A cannot mark B's order, and a mark filed under A never moves B's", async () => {
    const poId = await answered(B, 'changes');
    await expect(callerFor(A).orders.setChangesHandled({ poId, handled: true })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await marksOf(poId)).toHaveLength(0);
    await db.insert(auditLog).values({
      restaurantId: A.restaurantId,
      userId: A.ownerUserId,
      action: 'order.supplier_changes_handled',
      entityType: 'purchase_order',
      entityId: poId,
    });
    expect(await action(B)).toContain(poId);
    expect((await callerFor(B).orders.get({ poId })).changesHandled).toBeNull();
  });
});
