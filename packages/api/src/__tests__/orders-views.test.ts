import { testDbUrl } from '@restomatch/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, eq, goodsReceipts, purchaseOrders, supplierConfirmLinks, supplierResponses } from '@restomatch/db';
import { createSupplierLink } from '../supplierConfirm/service';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { ORDER_VIEWS } from '../orders/views';
import { resetDb, seedTenant, type Tenant } from './fixtures';
import { restaurantTodayAt } from './helpers/il-day';

/** W2-06 §5.6 — queue views: each tab's count equals the rows it lists; tenant-isolated. */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const callerFor = (t: Tenant, role: Session['role'] = 'manager') =>
  appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as AppContext);

async function po(t: Tenant, status: 'draft' | 'sent' | 'cancelled', inDays: number | null) {
  const [row] = await db
    .insert(purchaseOrders)
    .values({
      restaurantId: t.restaurantId,
      supplierId: t.supplierId,
      status,
      source: 'manual',
      // The restaurant's calendar day (never the runner clock): noon, N days from today.
      expectedDeliveryAt: inDays === null ? null : restaurantTodayAt(12, { dayOffset: inDays }),
    })
    .returning({ id: purchaseOrders.id });
  return row!.id;
}

describe('orders.viewCounts / orders.list({ view })', () => {
  beforeAll(async () => {
    await resetDb(db);
    A = await seedTenant(db, 'A');
    B = await seedTenant(db, 'B');
    await po(A, 'draft', null);
    await po(A, 'draft', 2);
    await po(A, 'sent', -3); // late
    await po(A, 'sent', 3); // this week
    await po(A, 'sent', 20); // later
    await po(A, 'cancelled', -3); // never counted
    const received = await po(A, 'sent', -2); // late but received → not late
    await db.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: received, receivedBy: A.ownerUserId, status: 'completed' });
    for (let i = 0; i < 4; i++) await po(B, 'draft', -1); // B's noise
  });
  afterAll(async () => {
    await resetDb(db);
  });

  it('each count equals the rows its view lists', async () => {
    const c = callerFor(A);
    const counts = await c.orders.viewCounts();
    for (const view of ORDER_VIEWS) {
      const rows = await c.orders.list({ view, limit: 100 });
      expect(rows.length, view).toBe(counts[view]);
    }
    expect(counts.drafts).toBe(2);
    // The fixture PO (sent today, with a pending receipt) counts as today, not late.
    expect(counts.late).toBe(1);
    expect(counts.action).toBe(counts.drafts + counts.late);
    expect(counts.week).toBeGreaterThanOrEqual(1);
  });

  it("A's counts never include B's orders (and the reverse)", async () => {
    const b = await callerFor(B).orders.viewCounts();
    expect(b.drafts).toBe(4);
    const a = await callerFor(A).orders.viewCounts();
    expect(a.drafts).toBe(2);
  });

  it("the supplier's answer: column values and the answer filter", async () => {
    const confirmed = await po(A, 'sent', 1);
    const changed = await po(A, 'sent', 1);
    for (const [poId, status, lines] of [
      [confirmed, 'confirmed', []],
      [changed, 'changes', [{ poLineId: A.poLineId }, { poLineId: A.poLineId }]],
    ] as const) {
      await createSupplierLink(db, A.restaurantId, poId);
      const [link] = await db.select({ id: supplierConfirmLinks.id }).from(supplierConfirmLinks).where(eq(supplierConfirmLinks.poId, poId));
      await db.insert(supplierResponses).values({
        restaurantId: A.restaurantId,
        poId,
        linkId: link!.id,
        status,
        lines: lines as never,
      });
    }
    const c = callerFor(A);
    const all = await c.orders.list({ limit: 100 });
    expect(all.find((o) => o.id === confirmed)).toMatchObject({ supplierAnswer: 'confirmed' });
    expect(all.find((o) => o.id === changed)).toMatchObject({ supplierAnswer: 'changes', supplierAnswerChanges: 2 });
    expect((await c.orders.list({ answer: 'confirmed', limit: 100 })).map((o) => o.id)).toEqual([confirmed]);
    expect((await c.orders.list({ answer: 'changes', limit: 100 })).map((o) => o.id)).toEqual([changed]);
    const pending = await c.orders.list({ answer: 'pending', limit: 100 });
    expect(pending.map((o) => o.id)).not.toContain(confirmed);
    expect(pending.every((o) => o.status === 'sent' || o.status === 'confirmed')).toBe(true);
  });

  /** The supplier's answer to an order of `t`, stored as the supplier page stores it. */
  async function answer(t: Tenant, poId: string, status: 'confirmed' | 'changes', lines: { poLineId: string }[] = []) {
    await createSupplierLink(db, t.restaurantId, poId);
    const [link] = await db.select({ id: supplierConfirmLinks.id }).from(supplierConfirmLinks).where(eq(supplierConfirmLinks.poId, poId));
    await db.insert(supplierResponses).values({ restaurantId: t.restaurantId, poId, linkId: link!.id, status, lines: lines as never });
  }

  it('UNSLOP-05: an open order the supplier changed needs action, until the goods arrive', async () => {
    const c = callerFor(A);
    const before = await c.orders.viewCounts();
    const actionIds = async () => (await c.orders.list({ view: 'action', limit: 100 })).map((o) => o.id);

    const changed = await po(A, 'sent', 20);
    await answer(A, changed, 'changes', [{ poLineId: A.poLineId }]);
    const noteOnly = await po(A, 'sent', 20);
    await answer(A, noteOnly, 'changes'); // no line changed, only a note: still something to read
    const lateToo = await po(A, 'sent', -1); // late AND changed: one row, counted once
    await answer(A, lateToo, 'changes', [{ poLineId: A.poLineId }]);
    const confirmed = await po(A, 'sent', 20);
    await answer(A, confirmed, 'confirmed');
    const cancelled = await po(A, 'sent', 20);
    await answer(A, cancelled, 'changes', [{ poLineId: A.poLineId }]);
    await db.update(purchaseOrders).set({ status: 'cancelled' }).where(eq(purchaseOrders.id, cancelled));

    expect((await c.orders.viewCounts()).action).toBe(before.action + 3);
    const ids = await actionIds();
    expect(ids).toEqual(expect.arrayContaining([changed, noteOnly, lateToo]));
    expect(ids).not.toContain(confirmed);
    expect(ids).not.toContain(cancelled);
    expect(ids.length).toBe(before.action + 3);

    await db.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: changed, receivedBy: A.ownerUserId, status: 'completed' });
    expect((await c.orders.viewCounts()).action).toBe(before.action + 2);
    expect(await actionIds()).not.toContain(changed);
  });

  it("UNSLOP-05: B's changed order is never in A's view or count, nor an answer filed under another restaurant", async () => {
    const a = callerFor(A);
    const b = callerFor(B);
    const [beforeA, beforeB] = [await a.orders.viewCounts(), await b.orders.viewCounts()];
    const changedB = await po(B, 'sent', 20);
    await answer(B, changedB, 'changes', [{ poLineId: B.poLineId }]);
    expect((await a.orders.viewCounts()).action).toBe(beforeA.action);
    expect((await b.orders.viewCounts()).action).toBe(beforeB.action + 1);
    expect((await a.orders.list({ view: 'action', limit: 100 })).map((o) => o.id)).not.toContain(changedB);
    expect((await b.orders.list({ view: 'action', limit: 100 })).map((o) => o.id)).toContain(changedB);

    // The database refuses an answer that names A's order under B, so it can never move A's count.
    const plainA = await po(A, 'sent', 20);
    await createSupplierLink(db, A.restaurantId, plainA);
    const [link] = await db.select({ id: supplierConfirmLinks.id }).from(supplierConfirmLinks).where(eq(supplierConfirmLinks.poId, plainA));
    await expect(
      db.insert(supplierResponses).values({ restaurantId: B.restaurantId, poId: plainA, linkId: link!.id, status: 'changes', lines: [] }),
    ).rejects.toThrow(/same_tenant/);
    expect((await a.orders.viewCounts()).action).toBe(beforeA.action);
  });

  it('UNSLOP-05: `late` on a row says the same as the "late" view', async () => {
    const c = callerFor(A);
    const lateIds = (await c.orders.list({ view: 'late', limit: 100 })).map((o) => o.id).sort();
    const flagged = (await c.orders.list({ limit: 100 })).filter((o) => o.late).map((o) => o.id).sort();
    expect(lateIds.length).toBeGreaterThan(0);
    expect(flagged).toEqual(lateIds);
  });
});
