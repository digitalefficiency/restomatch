/**
 * What a supplier reads about an order, a price and an invoice: the credit letter and its reply page,
 * the order itself and the page that confirms it, the receipt's slip, the follow-up order, the payment
 * note, the notice that an order is cancelled. Orders, prices, matches and decisions are made by the
 * product's own actions, so the words are held against what the supplier was really shown:
 *  - a price is "in the order" only when the supplier's copy of the order carried it;
 *  - a price is agreed only when a person set it, not when the restaurant locked what it was billed;
 *  - an order number is named only when the supplier was given it, and only beside what is in that order;
 *  - an invoice's number is the one printed on it, also while another paper holds that number.
 * What the worker leaves behind is written here as it leaves it: a message that went out or failed, and
 * the mark on a second copy. The worker's own half is in apps/worker, `orderMessages.db.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and, createDb, discrepancies, eq, goodsReceipts, grLines, invoiceLines, invoices, matchRuns, notificationsOutbox, poLines, purchaseOrders, recoveryClaims,
  restaurants, sql, suppliers, testDbUrl, type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { loadClaimLetter, type ClaimLineReason } from '../claimPortal/service';
import { captureOrderDraft } from '../orders/captureOrder';
import { importPurchaseOrder } from '../orders/importPo';
import { buildClaimLetters } from '../recovery/letters';
import { createSupplierLink, loadSupplierOrder, resolveSupplierToken, submitSupplierAnswer } from '../supplierConfirm/service';
import { PILOT_FEATURES } from '../../../db/scripts/pilot-config';
import { vatAtRisk } from '../vat/vatAtRisk';
import { resetDb, seedTenant, type Tenant } from './fixtures';

const db = createDb(testDbUrl());
let T: Tenant;
const ownerOn = (conn: Database) => appRouter.createCaller({ db: conn, session: { userId: T.ownerUserId, restaurantId: T.restaurantId, role: 'owner' } } as unknown as AppContext);
const owner = () => ownerOn(db);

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
/** An order that came from a platform, where the supplier knows it as 600123. */
const platformOrder = (over: Record<string, unknown> = {}) =>
  importPurchaseOrder(db, {
    restaurantId: T.restaurantId,
    normalized: {
      externalId: '600123', platform: 'zestt', supplierExternalId: 'x', supplierName: T.supplierName, status: 'sent', totalEstimated: 85,
      lines: [{ rawDescription: 'tomato-L', qty: 10, unit: 'kg', unitPrice: 8.5, lineTotal: 85 }],
      ...over,
    } as never,
  });
/** The page where the supplier confirms the order. */
async function confirmPage(poId: string) {
  const open = await resolveSupplierToken(db, (await createSupplierLink(db, T.restaurantId, poId))!.token);
  if (!open.ok) throw new Error(open.error);
  return (await loadSupplierOrder(db, open.link))!;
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
    expect((await platformOrder()).status).toBe('sent');
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'order', poRef: '600123', orderDate: null }, page: { reason: 'orderPrice' } });
  });

  it('a platform’s order that was finished here: the price typed here is not the one the supplier sees there', async () => {
    // Its sum does not fit its lines, so it waits for a person, who corrects the price and records it.
    const order = await platformOrder({ totalEstimated: 200, lines: [{ rawDescription: 'tomato-L', qty: 10, unit: 'kg', unitPrice: 9.2, lineTotal: 92 }] });
    expect(order.status).toBe('draft');
    const [line] = await db.select({ id: poLines.id }).from(poLines).where(eq(poLines.poId, order.poId));
    await owner().orders.updateOrderLine({ lineId: line!.id, patch: { unitPriceExpected: 8.5 } });
    await owner().orders.placeOrder({ poId: order.poId, channel: 'none' });
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'ours', poRef: null, orderDate: null }, page: { reason: 'price' } });
  });

  it('a contract under the order’s price: the agreed price, and the order, where another price stands, is not named', async () => {
    await features({ orderPricesOut: true });
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'email' });
    await delivered(poId);
    await owner().contracts.create({ supplierId: T.supplierId, productId: T.productId, unit: 'kg', contractPrice: 8, validFrom: '2026-01-01' });
    await ask('PRICE_HIGHER');
    expect(await supplierReads()).toMatchObject({ letter: { priceBasis: 'agreed', poRef: null, orderDate: null }, page: { reason: 'agreedPrice' } });
  });
});

describe('a price the restaurant locked by itself', () => {
  /** Yesterday's bill, 10 kg at ₪10.00, is matched, and the prices are locked as they are. The supplier is not asked. */
  async function locked() {
    await features({ orderPricesOut: true, supplierConfirm: true });
    const poId = await draft();
    await owner().orders.placeOrder({ poId, channel: 'none' });
    await db.update(invoices).set({ invoiceDate: new Date(Date.now() - 86_400_000) }).where(eq(invoices.id, T.invoiceId));
    await owner().match.runForInvoice({ invoiceId: T.invoiceId });
    await db.update(purchaseOrders).set({ status: 'closed' }).where(eq(purchaseOrders.id, poId));
    expect(await owner().contracts.lockCurrentPrices({ supplierId: T.supplierId })).toMatchObject({ created: 1 });
    const [row] = await owner().contracts.list({ supplierId: T.supplierId });
    expect(row).toMatchObject({ contractPrice: '10.0000' });
    return row!;
  }
  /** Everything the supplier reads about that price: today's order at it, and today's bill, at ₪12.00. */
  async function reads() {
    const poId = await draft(10);
    const order = (await owner().orders.documentPreview({ poId })).emailText;
    await owner().orders.markSentManually({ poId, clientMutationId: randomUUID() });
    const page = await confirmPage(poId);
    const meeting = await owner().supplierPack.get({ supplierId: T.supplierId, months: 3 });
    await ask('PRICE_HIGHER', { invoiceId: await paper({ invoiceNumber: 'INV-L-2', invoiceDate: new Date() }, 12) });
    return {
      basis: (await supplierReads()).letter.priceBasis,
      order: order.includes('מחיר חוזה'),
      page: page.lines.map((l) => l.agreed),
      meeting: meeting.agreed!.items.map((i) => i.agreed),
      queue: (await owner().contracts.queue()).items.map((i) => i.kind !== 'alert' && i.locked),
    };
  }

  it('is never called agreed: not in the letter, the order, its page or the meeting, and the draft in the queue knows', async () => {
    await locked();
    expect(await reads()).toEqual({ basis: 'ours', order: false, page: [false], meeting: [], queue: [true] });
  });

  it('is one like any other after a person typed a price over it', async () => {
    const row = await locked();
    // The form sends the row back whole, its note as it was.
    await owner().contracts.update({ id: row.id, contractPrice: 10.5, unit: row.unit, validFrom: row.validFrom, validTo: row.validTo, note: row.note });
    await owner().contracts.update({ id: row.id, contractPrice: 10 });
    expect(await reads()).toEqual({ basis: 'agreed', order: true, page: [true], meeting: [10], queue: [false] });
  });

  it('stays a locked one when only its dates are changed', async () => {
    const row = await locked();
    await owner().contracts.update({ id: row.id, contractPrice: 10, unit: row.unit, validFrom: row.validFrom, validTo: null, note: row.note });
    expect((await reads()).basis).toBe('ours');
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

/** Another paper of the supplier, read after the seeded invoice: 10 kg at `price`. */
async function paper(values: Partial<typeof invoices.$inferInsert>, price = 10): Promise<string> {
  const [first] = await db.select().from(invoices).where(eq(invoices.id, T.invoiceId));
  const [row] = await db
    .insert(invoices)
    .values({
      restaurantId: T.restaurantId, supplierId: T.supplierId, invoiceDate: first!.invoiceDate,
      totalExclVat: (price * 10).toFixed(2), vatAmount: (price * 1.8).toFixed(2), totalInclVat: (price * 11.8).toFixed(2), status: 'parsed', source: 'photo',
      createdAt: new Date(first!.createdAt.getTime() + 60_000),
      ...values,
    })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: row!.id, productId: T.productId, rawDescription: 'tomato-L', qtyBilled: '10', unit: 'kg', unitPriceBilled: price.toFixed(2), lineTotal: (price * 10).toFixed(2) });
  return row!.id;
}
/** A paper with the number of the seeded invoice: what the reading job leaves while that one holds it. */
const sameNumber = (values: Partial<typeof invoices.$inferInsert> = {}) =>
  paper({ invoiceNumber: null, ocrPayload: { provider: 'reconciled', raw: { duplicateOf: { invoiceId: T.invoiceId, invoiceNumber: T.invoiceNumber } } } as never, ...values });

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

describe('the follow-up order after a short delivery', () => {
  /** 6 of 10 are counted at the door, the app prepares the follow-up by itself, and a person sends it with its prices. */
  async function followUp(poId: string) {
    await features({ orderPricesOut: true });
    const { receiptId } = await owner().receiving.startReceipt({ poId });
    const [line] = await db.select({ id: grLines.id }).from(grLines).where(eq(grLines.grId, receiptId));
    await owner().receiving.markGrLine({ grLineId: line!.id, qtyReceived: 6 });
    await owner().receiving.submitReceipt({ grId: receiptId });
    const [next] = await db.select().from(purchaseOrders).where(sql`${purchaseOrders.sourceRef} like 'au:A16b:%'`);
    await owner().orders.placeOrder({ poId: next!.id, channel: 'email' });
    const [message] = await db.select({ body: notificationsOutbox.body }).from(notificationsOutbox).where(eq(notificationsOutbox.dedupeKey, `po:${next!.id}:placed`));
    return { ours: next!.notes!.split('\n')[0], theirs: message!.body.split('\n').find((l) => l.includes('השלמה')) ?? null };
  }

  it('names the first order by the number the supplier got', async () => {
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'email' });
    await delivered(poId);
    expect((await followUp(poId)).theirs).toContain(`השלמה להזמנה #${numberOf(poId)}`);
  });

  it('a first order that came from a platform: by its number there', async () => {
    expect((await followUp((await platformOrder()).poId)).theirs).toContain('השלמה להזמנה #600123');
  });

  it('a first order only recorded here: the restaurant sees which one, the supplier is given no number', async () => {
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'none' });
    expect(await followUp(poId)).toEqual({ ours: `השלמה למשלוח חסר בהזמנה #${numberOf(poId)}`, theirs: null });
  });
});

describe('the page where the supplier confirms an order', () => {
  it('is headed by the number they know it by, and an order that gave them none gets its number there', async () => {
    await features({ supplierConfirm: true });
    const platform = await platformOrder();
    const recorded = await draft(8.5);
    await owner().orders.placeOrder({ poId: recorded, channel: 'none' });
    expect([(await confirmPage(platform.poId)).poNumber, (await confirmPage(recorded)).poNumber]).toEqual(['600123', numberOf(recorded)]);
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

  it('a draft that one person cancels while another presses send: it stays cancelled, and nothing waits to go out', async () => {
    const poId = await draft(8.5);
    let sending: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await ownerOn(tx as unknown as Database).orders.cancelOrder({ poId });
      // The other request comes in before this one is done.
      sending = owner().orders.placeOrder({ poId, channel: 'email' }).catch((e: { code?: string }) => e.code);
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(await sending).toBe('CONFLICT');
    const [po] = await db.select({ status: purchaseOrders.status }).from(purchaseOrders).where(eq(purchaseOrders.id, poId));
    expect([po!.status, await message(poId)]).toEqual(['cancelled', undefined]);
  });

  it('only recorded here: the supplier has no number of ours', async () => {
    const poId = await draft(8.5);
    await owner().orders.placeOrder({ poId, channel: 'none' });
    expect(await owner().orders.cancelOrder({ poId })).toMatchObject({ messageWithdrawn: false, supplierRef: null });
  });
});
