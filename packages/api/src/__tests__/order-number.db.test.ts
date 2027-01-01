/**
 * The number of an order, on every read that prints one: the approvals queue, the decided list, the
 * receipt's slip (which goes to the supplier), a supplier's delivery notes and the missing-documents
 * report built on them. An order read out of a message, or a draft this system prepared, keeps a key
 * of this system in `source_ref`: it is nobody's order number. What goes to the supplier also carries
 * the number printed on an order that left from here; the lists of this system have a name of their own for it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDb,
  discrepancies,
  eq,
  goodsReceipts,
  purchaseOrders,
  restaurants,
  sql,
  testDbUrl,
} from '@restomatch/db';
import { loadDecided } from '../invoices/history';
import { deliveryNoteCoverage } from '../ledger/coverage';
import { consolidatedReads } from '../match/consolidatedReads';
import { callerAs, seedDesk, type Desk } from './approvals-desk.fixtures';
import { resetDb } from './fixtures';

const db = createDb(testDbUrl());
const RECEIVED = new Date('2026-11-10T08:00:00Z');
const FROM = new Date('2026-11-01T00:00:00Z');
const TO = new Date('2026-12-01T00:00:00Z');
let A: Desk;

beforeAll(async () => {
  await resetDb(db);
  A = await seedDesk(db, 'ON');
  await db
    .update(restaurants)
    .set({ settings: sql`jsonb_set(coalesce(${restaurants.settings}, '{}'::jsonb), '{features}', '{"dockSlip": true}'::jsonb)` })
    .where(eq(restaurants.id, A.restaurantId));
  await db.update(goodsReceipts).set({ status: 'completed', receivedAt: RECEIVED, notes: 'ת.מ. 5501' }).where(eq(goodsReceipts.id, A.grId));
  const gap = { restaurantId: A.restaurantId, matchRunId: A.matchRunId, type: 'PRICE_HIGHER', severity: 'warn', requiresRole: 'manager', poLineId: A.poLineId, invoiceLineId: A.invoiceLineId, deltaAmount: '15.00' } as const;
  await db.insert(discrepancies).values([
    { ...gap, resolutionStatus: 'open' },
    { ...gap, resolutionStatus: 'rejected', resolvedAt: new Date(), resolvedBy: A.ownerUserId },
  ]);
});
afterAll(async () => {
  await resetDb(db);
  await db.$client.end();
});

/** What each read says of A's one order: on our own lists, and on what goes to the supplier. */
async function numbers() {
  const owner = callerAs(db, A, 'owner');
  const queue = (await owner.approvals.myQueue({ scope: 'all' })).filter((r) => r.poId === A.poId);
  const decided = (await loadDecided(db, { restaurantId: A.restaurantId, userId: A.ownerUserId }, { period: 'week' })).rows.filter((r) => r.poId === A.poId);
  const slip = await owner.receiving.dockSlip({ grId: A.grId });
  const covered = await deliveryNoteCoverage(db, A.restaurantId, A.supplierId, FROM, TO);
  const notes = await consolidatedReads(db, A.restaurantId).deliveryNotes({ supplierId: A.supplierId, from: FROM, to: TO });
  expect([queue.length, decided.length, covered.length, notes.length].every((n) => n > 0)).toBe(true); // each read has the order
  const said = (rows: Array<{ poRef: string | null }>) => [...new Set(rows.map((x) => x.poRef))];
  return { ours: said([...queue, ...decided]), theirs: said([...covered, ...notes, slip.enabled ? slip.header : { poRef: 'the slip is off' }]) };
}

describe('the number of an order', () => {
  const set = (order: Partial<typeof purchaseOrders.$inferInsert>) =>
    db
      .update(purchaseOrders)
      .set({ sourceRef: null, sourcePlatform: null, customerRef: null, sentAt: null, sentChannel: null, ...order })
      .where(eq(purchaseOrders.id, A.poId));

  it.each([
    ['read out of a message: none', { sourceRef: 'capture:3f2a9b1c' }, null],
    ['prepared by this system: none', { sourceRef: 'au:A16:s1:2026-11-08' }, null],
    ['typed here: none', {}, null],
    ['imported: the platform’s', { sourcePlatform: 'zestt' as const, sourceRef: '600123' }, '600123'],
    ['imported, and the buyer has one: the buyer’s', { sourcePlatform: 'zestt' as const, sourceRef: '600123', customerRef: 'K-7' }, 'K-7'],
  ])('%s, the same on every read', async (_, order, number) => {
    await set(order);
    expect(await numbers()).toEqual({ ours: [number], theirs: [number] });
  });

  it('sent from here, with a key of this system: what goes to the supplier has the number their order had', async () => {
    await set({ sourceRef: 'capture:3f2a9b1c', status: 'sent', sentAt: RECEIVED, sentChannel: 'whatsapp' });
    expect(await numbers()).toEqual({ ours: [null], theirs: [A.poId.replace(/-/g, '').slice(0, 8).toUpperCase()] });
  });
});
