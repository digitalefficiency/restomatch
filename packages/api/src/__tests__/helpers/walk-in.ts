import { randomUUID } from 'node:crypto';
import { memberships, sql, users, type Database, type UserRole } from '@restomatch/db';
import { appRouter } from '../../index';
import type { AppContext } from '../../context';

export type Caller = ReturnType<typeof appRouter.createCaller>;

/** One more member of the restaurant, and their caller. */
export async function member(db: Database, restaurantId: string, role: UserRole): Promise<Caller> {
  const [u] = await db.insert(users).values({ email: `${role}-${randomUUID()}@walk-in.test`, name: role, emailVerified: new Date() }).returning({ id: users.id });
  await db.insert(memberships).values({ userId: u!.id, restaurantId, role });
  return appRouter.createCaller({ db, session: { userId: u!.id, restaurantId, role } } as AppContext);
}

export const mut = () => randomUUID();

export interface Item {
  name: string;
  unit?: string;
  productId?: string | null;
  supplierSku?: string | null;
  qty: number;
  rejected?: number;
}

/** Open a delivery without an order, count the items, and (unless asked) close the count. */
export async function countWalkIn(c: Caller, supplierId: string, items: readonly Item[], opts: { close?: boolean; invoiceIds?: string[] } = {}) {
  const started = await c.walkIn.start({ supplierId, otherDelivery: true, clientMutationId: mut() });
  if (started.status !== 'started') throw new Error('not started');
  for (const i of items) {
    const line = await c.walkIn.addLine({ receiptId: started.receiptId, name: i.name, unit: i.unit ?? 'ק״ג', productId: i.productId, supplierSku: i.supplierSku });
    await c.receiving.markGrLine({
      grLineId: line.grLineId,
      qtyReceived: i.qty,
      qtyRejected: i.rejected ?? 0,
      ...(i.rejected ? { rejectReason: 'damaged' } : {}),
      clientMutationId: mut(),
    });
  }
  if (opts.close !== false) await c.receiving.submitReceipt({ grId: started.receiptId, invoiceIds: opts.invoiceIds, clientMutationId: mut() });
  return started;
}

export async function confirmWalkIn(c: Caller, d: { poId: string; receiptId: string }, invoiceId?: string) {
  const { version } = await c.walkIn.review({ poId: d.poId });
  return c.walkIn.confirm({ receiptId: d.receiptId, version, invoiceId, clientMutationId: mut() });
}

export const queuedMatches = async (db: Database) =>
  (await db.execute(sql`
    select payload->>'invoiceId' as "invoiceId", payload->>'poId' as "poId", dedupe_key as "dedupeKey"
      from job_queue where queue = 'match-invoice' order by created_at`)) as unknown as Array<{ invoiceId: string; poId: string | null; dedupeKey: string | null }>;
