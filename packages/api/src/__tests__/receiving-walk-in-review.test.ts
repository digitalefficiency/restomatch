import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, discrepancies, eq, goodsReceipts, invoices, matchRuns, purchaseOrders, restaurants, sql, suppliers, testDbUrl, type Database } from '@restomatch/db';
import { deliveryNoteCoverage } from '../ledger/coverage';
import { consolidatedReads } from '../match/consolidatedReads';
import { loadOrderDocument } from '../orders/document/load';
import { lockReceipt } from '../receiving/matchTriggers';
import { buildClaimLetters } from '../recovery/letters';
import { materializeClaims } from '../recovery/service';
import { resetDb, seedTenant, type Tenant } from './fixtures';
import { confirmWalkIn, countWalkIn, member, mut, type Caller } from './helpers/walk-in';

/** Goods without an order: what waits on the home, the internal key that nobody reads, and the order of the locks. */

const db = createDb(testDbUrl());
const DAY = 86_400_000;
let A: Tenant;
let S = '';
let owner: Caller;
let manager: Caller;
let receiver: Caller;

beforeEach(async () => {
  await resetDb(db);
  await db.execute(sql`delete from job_queue`);
  A = await seedTenant(db, 'A');
  await db.update(restaurants).set({ settings: { features: { all: true } } as never }).where(eq(restaurants.id, A.restaurantId));
  S = (await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ירקות הגליל' }).returning({ id: suppliers.id }))[0]!.id;
  owner = await member(db, A.restaurantId, 'owner');
  manager = await member(db, A.restaurantId, 'manager');
  receiver = await member(db, A.restaurantId, 'receiver');
});
afterAll(() => resetDb(db));

const TOMATO = { name: 'עגבניות שרי', qty: 8 };
const waiting = async (c: Caller) => (await c.walkIn.waiting()).map((w) => w.poId);

/** Deliveries management confirmed in the last weeks, whose invoice has not come. */
async function confirmedEarlier(n: number) {
  const pos = await db
    .insert(purchaseOrders)
    .values(Array.from({ length: n }, (_, i) => ({ restaurantId: A.restaurantId, supplierId: S, kind: 'walk_in' as const, status: 'closed' as const, source: 'manual' as const, sourceRef: `walk_in:old-${i}` })))
    .returning({ id: purchaseOrders.id });
  await db.insert(goodsReceipts).values(pos.map((p, i) => ({ restaurantId: A.restaurantId, poId: p.id, status: 'completed' as const, receivedAt: new Date(Date.now() - DAY - i * 3_600_000) })));
}
async function invoice(o: { total: string; scanGrId?: string; status?: 'matched' | 'paid'; daysAgo?: number; poId?: string }) {
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: A.restaurantId, supplierId: S, invoiceNumber: mut().slice(0, 8), invoiceDate: new Date(Date.now() - (o.daysAgo ?? 0) * DAY), totalInclVat: o.total,
      source: 'photo', status: o.status ?? 'matched', ocrPayload: { raw: o.scanGrId ? { scanGrId: o.scanGrId } : {} } as never,
    })
    .returning({ id: invoices.id });
  await db.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: inv!.id, poId: o.poId ?? null, overallStatus: 'blocked' });
  return inv!.id;
}

describe('what waits on the home', () => {
  it('55 confirmed deliveries with no invoice never hide the one counted today', async () => {
    await confirmedEarlier(55);
    const d = await countWalkIn(receiver, S, [TOMATO]);
    expect(await waiting(manager)).toEqual([d.poId]);
    expect(await waiting(owner)).toEqual([d.poId]);
    for (const c of [owner, manager]) expect((await c.tasks.mine()).tasks.find((t) => t.title === 'walkIn')).toMatchObject({ count: 1 });
  });

  it('a confirmed one waits again only for an unpaid invoice at the limit that may be its own, until the owner confirms', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    await confirmWalkIn(manager, d);
    expect(await waiting(owner)).toEqual([]);
    await invoice({ total: '4999.99', scanGrId: d.receiptId });
    await invoice({ total: '9000.00', scanGrId: d.receiptId, status: 'paid' });
    await invoice({ total: '9000.00', daysAgo: 40 });
    await invoice({ total: '9000.00', poId: A.poId });
    expect(await waiting(owner)).toEqual([]);
    await invoice({ total: '5000.00', scanGrId: d.receiptId, daysAgo: 40 }); // photographed here: its date does not matter
    expect(await waiting(owner)).toEqual([d.poId]);
    await confirmWalkIn(owner, d);
    expect(await waiting(owner)).toEqual([]);
  });
});

it('the internal key is in no letter, dock slip, coverage, month comparison or order document', async () => {
  const d = await countWalkIn(receiver, S, [TOMATO]);
  const inv = await invoice({ total: '118.00', scanGrId: d.receiptId });
  await confirmWalkIn(owner, d);
  const [run] = await db.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: inv, poId: d.poId, grId: d.receiptId, overallStatus: 'minor' }).returning({ id: matchRuns.id });
  const [gap] = await db
    .insert(discrepancies)
    .values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'QTY_OVER', severity: 'warn', deltaAmount: '12.34', resolutionStatus: 'accepted', resolvedAt: new Date() })
    .returning({ id: discrepancies.id });
  await materializeClaims(db, { restaurantId: A.restaurantId, discrepancyIds: [gap!.id], actorId: A.ownerUserId });
  const [from, to] = [new Date(Date.now() - DAY), new Date(Date.now() + DAY)];
  const letters = (await buildClaimLetters(db, A.restaurantId)).filter((l) => l.supplierId === S);
  const slip = await owner.receiving.dockSlip({ grId: d.receiptId });
  const coverage = await deliveryNoteCoverage(db, A.restaurantId, S, from, to);
  const notes = await consolidatedReads(db, A.restaurantId).deliveryNotes({ supplierId: S, from, to });
  const document = await loadOrderDocument(db, A.restaurantId, d.poId, { mode: 'preview', userId: null });
  expect(letters).toHaveLength(1);
  expect(slip.enabled).toBe(true);
  expect([coverage.length, notes.length]).toEqual([1, 1]);
  expect(document).not.toBeNull();
  for (const shown of [letters, slip, coverage, notes, document]) expect(JSON.stringify(shown)).not.toContain('walk_in');
});

describe('the locks: the invoice, then the receipt', () => {
  /** A job that holds the invoice and then wants the receipt, while the answer is being given. */
  async function against(invoiceId: string, receiptId: string, answer: () => Promise<unknown>) {
    let pending!: Promise<unknown>;
    await db.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      await tx.execute(sql`set local lock_timeout = '3s'`);
      await tx.execute(sql`select 1 from invoices where id = ${invoiceId}::uuid for no key update`);
      pending = answer().then(() => 'done', (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 400));
      await lockReceipt(tx, receiptId);
    });
    expect(await pending).toBe('done');
  }

  it('confirming and taking it back never hold the receipt while they wait for the invoice', async () => {
    const d = await countWalkIn(receiver, S, [TOMATO]);
    const inv = await invoice({ total: '118.00', scanGrId: d.receiptId });
    await against(inv, d.receiptId, () => confirmWalkIn(manager, d));
    await against(inv, d.receiptId, () => manager.walkIn.undo({ receiptId: d.receiptId }));
  });
});
