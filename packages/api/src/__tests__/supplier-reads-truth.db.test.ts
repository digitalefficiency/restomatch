/**
 * What a supplier reads about an order, a price and an invoice: the credit letter and its reply page,
 * the receipt's slip, the payment note, the notice that an order is cancelled. Every case goes through
 * the product's own actions (order, send, match, decide), so the words are held against what the
 * supplier was really shown:
 *  - a price is "in the order" only when the supplier's copy of the order carried it;
 *  - an order number is named only when the supplier was given it, and only beside what is in that order;
 *  - an invoice's number is the one printed on it, also while another paper holds that number.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and, createDb, discrepancies, eq, goodsReceipts, grLines, invoiceLines, invoices, matchRuns, notificationsOutbox, poLines, purchaseOrders, recoveryClaims,
  restaurants, supplierContractPrices, suppliers, testDbUrl,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { loadClaimLetter, type ClaimLineReason } from '../claimPortal/service';
import { captureOrderDraft } from '../orders/captureOrder';
import { importPurchaseOrder } from '../orders/importPo';
import { buildClaimLetters } from '../recovery/letters';
import { createSupplierLink, resolveSupplierToken, submitSupplierAnswer } from '../supplierConfirm/service';
import { PILOT_FEATURES } from '../../../db/scripts/pilot-config';
import { vatAtRisk } from '../vat/vatAtRisk';
import { resetDb, seedTenant, type Tenant } from './fixtures';

const db = createDb(testDbUrl());
let T: Tenant;
const owner = () => appRouter.createCaller({ db, session: { userId: T.ownerUserId, restaurantId: T.restaurantId, role: 'owner' } } as unknown as AppContext);

const features = (extra: Record<string, boolean> = {}) =>
  db
    .update(restaurants)
    .set({ settings: { features: { ...Object.fromEntries(PILOT_FEATURES.map((k) => [k, true])), ...extra } } as never })
    .where(eq(restaurants.id, T.restaurantId));

beforeEach(async () => {
  await resetDb(db);
  T = await seedTenant(db, 'L');
  await features();
  await db.update(suppliers).set({ contactEmail: 'supplier@example.test' }).where(eq(suppliers.id, T.supplierId));
  // The seeded order, its delivery and its match make way: each case orders by itself.
  await db.delete(matchRuns).where(eq(matchRuns.invoiceId, T.invoiceId));
  await db.delete(goodsReceipts).where(eq(goodsReceipts.id, T.grId));
  await db.delete(purchaseOrders).where(eq(purchaseOrders.id, T.poId));
});
afterAll(async () => {
  await resetDb(db);
});

const numberOf = (poId: string) => poId.replace(/-/g, '').slice(0, 8).toUpperCase();

/** An order built on the screen: 10 kg at ₪8.50, where the invoice bills ₪10.00. */
async function draft(unitPriceExpected?: number): Promise<string> {
  const d = (await owner().orders.createDraft({
    supplierId: T.supplierId,
    lines: [{ productId: T.productId, qty: 10, unit: 'kg', ...(unitPriceExpected === undefined ? {} : { unitPriceExpected }) }],
  } as never)) as { id?: string; poId?: string };
  return d.id ?? d.poId!;
}
/** The worker's report on the order message: it went out, or why it did not. */
const delivered = (poId: string, status: 'sent' | 'failed' = 'sent', lastError: string | null = null) =>
  db.update(notificationsOutbox).set({ status, lastError }).where(eq(notificationsOutbox.relatedEntityId, poId));

/** The delivery is counted, the invoice is matched, and the gaps of `type` are decided "ask for a credit". */
async function ask(type: string, opts: { invoiceId?: string } = {}) {
  const invoiceId = opts.invoiceId ?? T.invoiceId;
  await owner().match.runForInvoice({ invoiceId });
  const rows = await db
    .select({ id: discrepancies.id, type: discrepancies.type })
    .from(discrepancies)
    .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
    .where(eq(matchRuns.invoiceId, invoiceId));
  const hits = rows.filter((r) => r.type === type);
  expect(hits, JSON.stringify(rows)).not.toHaveLength(0);
  for (const h of hits) await owner().approvals.approve({ discrepancyId: h.id });
}

/** The line of the letter, and the same line on the supplier's reply page after the letter went out. */
async function supplierReads() {
  const [letter] = await buildClaimLetters(db, T.restaurantId);
  const lines = [...letter!.beforePayment, ...letter!.forCredit];
  expect(lines).toHaveLength(1);
  const { type, severity, priceBasis, poRef, orderDate, invoiceNumber, invoiceDate } = lines[0]!;
  const now = new Date();
  await db.update(recoveryClaims).set({ status: 'letter_sent', letterSentAt: now }).where(eq(recoveryClaims.restaurantId, T.restaurantId));
  const view = await loadClaimLetter(db, {
    restaurantId: T.restaurantId,
    supplierId: T.supplierId,
    letterId: null,
    issuedAt: new Date(now.getTime() + 1_000),
    expiresAt: new Date(now.getTime() + 86_400_000),
  } as never);
  expect(view!.lines).toHaveLength(1);
  const page = view!.lines[0]!;
  return {
    letter: { type, severity, priceBasis, poRef, orderDate, invoiceNumber, invoiceDate },
    page: { reason: page.reason as ClaimLineReason, invoiceNumber: page.invoiceNumber, invoiceDate: page.invoiceDate },
  };
}

describe('the price a gap was compared with', () => {
  it('our message carried the prices: the price of the order, with its number and its day', async () => {
    await features({ orderPricesOut: true });
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'email' });
    await delivered(poId);
    const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId));
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({
      letter: { priceBasis: 'order', poRef: numberOf(poId), orderDate: po!.sentAt!.toISOString() },
      page: { reason: 'orderPrice' },
    });
  });

  it('a first restaurant sends its order without prices: the price is the one in our books, and no order is named for it', async () => {
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'email' });
    await delivered(poId);
    const [message] = await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.relatedEntityId, poId));
    expect(message!.body).not.toMatch(/₪|8\.5/);
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'ours', poRef: null, orderDate: null }, page: { reason: 'price' } });
  });

  it('the message never left, or still waits: nothing of it was shown', async () => {
    await features({ orderPricesOut: true });
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'email' });
    await ask('PRICE_HIGHER');
    const waits = await buildClaimLetters(db, T.restaurantId);
    expect(waits[0]!.beforePayment[0]).toMatchObject({ priceBasis: 'ours', poRef: null, orderDate: null });
    await delivered(poId, 'failed', 'skipped_no_provider');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'ours', poRef: null, orderDate: null }, page: { reason: 'price' } });
  });

  it('sent by a person from their own phone: what they wrote is not known, so the price is ours', async () => {
    const poId = await draft(8.5);
    await owner().orders.markSentManually({ poId, clientMutationId: randomUUID() });
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'ours', poRef: null, orderDate: null }, page: { reason: 'price' } });
  });

  it('an order only recorded here: no number of ours, no day of ours', async () => {
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'none' });
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'ours', poRef: null, orderDate: null }, page: { reason: 'price' } });
  });

  it('a price the app filled in by itself is not "in the order"', async () => {
    // The product's last ordered price, from an order of long ago.
    const old = await draft(8.5);
    await owner().orders.placeOrder({ poId: old, channel: 'none' });
    const days = (n: number) => new Date(Date.now() - n * 86_400_000);
    await db.update(purchaseOrders).set({ status: 'closed', sentAt: days(41), expectedDeliveryAt: days(40) }).where(eq(purchaseOrders.id, old));
    const parser = { parseText: async () => ({ supplierName: T.supplierName, lines: [{ productName: 'tomato-L', qty: 10, unit: 'kg' }] }) } as never;
    const read = (await captureOrderDraft(db, { restaurantId: T.restaurantId, text: '10 kg', parser, source: 'manual', supplierId: T.supplierId, createdBy: T.ownerUserId })) as { poId: string };
    await owner().orders.placeOrder({ poId: read.poId, channel: 'none' });
    const [line] = await db.select({ price: poLines.unitPriceExpected }).from(poLines).where(eq(poLines.poId, read.poId));
    expect(Number(line!.price)).toBe(8.5);
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'ours', poRef: null, orderDate: null }, page: { reason: 'price' } });
  });

  it('the supplier answered the order on its page, where the prices are: the price of the order', async () => {
    await features({ supplierConfirm: true });
    const poId = await draft(8.5);
    await owner().orders.markSentManually({ poId, clientMutationId: randomUUID() });
    const link = await createSupplierLink(db, T.restaurantId, poId);
    const open = await resolveSupplierToken(db, link!.token);
    const lines = await db.select({ poLineId: poLines.id }).from(poLines).where(eq(poLines.poId, poId));
    if (!open.ok) throw new Error(open.error);
    expect(await submitSupplierAnswer(db, open.link, { intent: 'as_ordered', lines })).toMatchObject({ ok: true, status: 'confirmed' });
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'order', poRef: numberOf(poId) }, page: { reason: 'orderPrice' } });
  });

  it('an order that came from a platform: its own price and its own number; the day is not ours to give', async () => {
    const order = await importPurchaseOrder(db, {
      restaurantId: T.restaurantId,
      normalized: {
        externalId: '600123', platform: 'zestt', supplierExternalId: 'x', supplierName: T.supplierName, status: 'sent', totalEstimated: 85,
        lines: [{ rawDescription: 'tomato-L', qty: 10, unit: 'kg', unitPrice: 8.5, lineTotal: 85 }],
      } as never,
    });
    if (order.status === 'draft') await owner().orders.placeOrder({ poId: order.poId, channel: 'none' });
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'order', poRef: '600123', orderDate: null }, page: { reason: 'orderPrice' } });
  });

  it('a contract under the order’s price: the agreed price, and the order, where another price stands, is not named', async () => {
    await features({ orderPricesOut: true });
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'email' });
    await delivered(poId);
    await db.insert(supplierContractPrices).values({
      restaurantId: T.restaurantId, supplierId: T.supplierId, productId: T.productId, unit: 'kg', contractPrice: '8.0', validFrom: '2026-01-01',
    });
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'agreed', poRef: null, orderDate: null }, page: { reason: 'agreedPrice' } });
  });
});

async function counted(poId: string, received: number): Promise<string> {
  const [line] = await db.select({ id: poLines.id }).from(poLines).where(eq(poLines.poId, poId));
  const [gr] = await db
    .insert(goodsReceipts)
    .values({ restaurantId: T.restaurantId, poId, receivedBy: T.ownerUserId, status: 'completed' })
    .returning();
  await db.insert(grLines).values({ grId: gr!.id, poLineId: line!.id, qtyReceived: String(received), qtyRejected: '0' });
  return gr!.id;
}

describe('the quantity a gap is about', () => {
  it('the number of an order that left from here is named beside a quantity, with the day it left', async () => {
    const poId = await draft(10);
    await owner().orders.placeOrder({ poId, channel: 'email' });
    await delivered(poId);
    const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId));
    await counted(poId, 8);
    await ask('QTY_OVER');
    expect(await supplierReads()).toMatchObject({
      letter: { type: 'QTY_OVER', severity: 'block', priceBasis: null, poRef: numberOf(poId), orderDate: po!.sentAt!.toISOString() },
      page: { reason: 'quantity' },
    });
  });

  it('more came than was ordered, and all of it is billed: the page never says it did not arrive', async () => {
    const poId = await draft(10);
    await db.update(poLines).set({ qtyOrdered: '8' }).where(eq(poLines.poId, poId));
    await owner().orders.placeOrder({ poId, channel: 'none' });
    await counted(poId, 10);
    await ask('QTY_OVER');
    expect(await supplierReads()).toMatchObject({ letter: { type: 'QTY_OVER', severity: 'warn', poRef: null, orderDate: null }, page: { reason: 'overOrder' } });
  });
});

/** Another paper with the number of the seeded invoice: what the reading job leaves while that one holds it. */
async function sameNumber(values: Partial<typeof invoices.$inferInsert> = {}): Promise<string> {
  const [first] = await db.select().from(invoices).where(eq(invoices.id, T.invoiceId));
  const [copy] = await db
    .insert(invoices)
    .values({
      restaurantId: T.restaurantId, supplierId: T.supplierId, invoiceNumber: null, invoiceDate: first!.invoiceDate,
      totalExclVat: '100.00', vatAmount: '18.00', totalInclVat: '118.00', status: 'parsed', source: 'photo',
      ocrPayload: { provider: 'reconciled', raw: { duplicateOf: { invoiceId: T.invoiceId, invoiceNumber: T.invoiceNumber } } } as never,
      createdAt: new Date(first!.createdAt.getTime() + 60_000),
      ...values,
    })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: copy!.id, productId: T.productId, rawDescription: 'rescan', qtyBilled: '10', unit: 'kg', unitPriceBilled: '10.00', lineTotal: '100.00' });
  return copy!.id;
}

describe('the invoice a gap is on', () => {
  it('a second copy of an invoice shows the number printed on it', async () => {
    await ask('DUPLICATE_INVOICE', { invoiceId: await sameNumber() });
    expect(await supplierReads()).toMatchObject({ letter: { invoiceNumber: T.invoiceNumber }, page: { reason: 'duplicate', invoiceNumber: T.invoiceNumber } });
  });

  it('the payment note and the request for an allocation number name it by that number too', async () => {
    const id = await sameNumber({ invoiceDate: new Date('2026-12-20T10:00:00Z'), totalExclVat: '8000.00', vatAmount: '1440.00', totalInclVat: '9440.00' });
    const note = await owner().payRun.remittanceText({ supplierId: T.supplierId, invoiceIds: [id], paidOn: '2026-12-27' });
    expect(note.he.split('\n').find((l) => l.startsWith('• '))).toContain(`חשבונית ${T.invoiceNumber} · `);
    const risk = await vatAtRisk(db, T.restaurantId, 'all', { now: new Date('2026-12-27T10:00:00Z') });
    expect(risk.rows.find((r) => r.invoiceId === id)!.invoiceNumber).toBe(T.invoiceNumber);
  });

  it('a number nobody could read stays unknown, and so does a day that was not printed', async () => {
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'none' });
    await db
      .update(invoices)
      .set({ invoiceNumber: null, invoiceDate: null, ocrPayload: { provider: 'reconciled', raw: {} } as never })
      .where(and(eq(invoices.id, T.invoiceId), eq(invoices.restaurantId, T.restaurantId)));
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { invoiceNumber: null, invoiceDate: null }, page: { invoiceNumber: null, invoiceDate: null } });
  });
});

describe('the slip that goes with the driver', () => {
  it('names the order by the number the supplier got, and names none when they got none', async () => {
    const sent = await draft(10);
    await owner().orders.placeOrder({ poId: sent, channel: 'email' });
    await delivered(sent);
    const recorded = await draft(10);
    await owner().orders.placeOrder({ poId: recorded, channel: 'none' });
    const numberOn = async (poId: string) => {
      const slip = await owner().receiving.dockSlip({ grId: await counted(poId, 8) });
      if (!slip.enabled) throw new Error('the slip is off');
      return slip.header.poRef;
    };
    expect([await numberOn(sent), await numberOn(recorded)]).toEqual([numberOf(sent), null]);
  });
});

describe('an order that is cancelled', () => {
  const placed = async () => {
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'email' });
    return poId;
  };
  const message = async (poId: string) => (await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.relatedEntityId, poId)))[0]?.status;

  it('its message still waits: the message is taken back, and there is nothing to tell the supplier', async () => {
    const poId = await placed();
    expect(await owner().orders.cancelOrder({ poId })).toMatchObject({ messageWithdrawn: true, supplierRef: null });
    expect(await message(poId)).toBe('cancelled');
  });

  it.each([
    ['a try to send it failed', { attemptCount: 1 }],
    ['it is being sent this second', { status: 'sending' as const }],
  ])('%s: it is not tried again, but the supplier may have it', async (_, row) => {
    const poId = await placed();
    await db.update(notificationsOutbox).set(row).where(eq(notificationsOutbox.relatedEntityId, poId));
    expect(await owner().orders.cancelOrder({ poId })).toMatchObject({ messageWithdrawn: false, supplierRef: null });
    expect(await message(poId)).toBe('cancelled');
  });

  it('its message left: it stays sent, and the notice names the number the supplier got', async () => {
    const poId = await placed();
    await delivered(poId);
    expect(await owner().orders.cancelOrder({ poId })).toMatchObject({ messageWithdrawn: false, supplierRef: numberOf(poId) });
    expect(await message(poId)).toBe('sent');
  });

  it('only recorded here: the supplier has no number of ours', async () => {
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'none' });
    expect(await owner().orders.cancelOrder({ poId })).toMatchObject({ messageWithdrawn: false, supplierRef: null });
  });
});
