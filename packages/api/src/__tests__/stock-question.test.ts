import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and,
  auditLog,
  createDb,
  eq,
  grLines,
  invoiceLines,
  invoices,
  notificationsOutbox,
  poLines,
  products,
  purchaseOrders,
  restaurants,
  suppliers,
  testDbUrl,
} from '@restomatch/db';
import { localDateKeyInTz } from '../lib/time';
import { stockQuestion, stockQuestionText } from '../orders/stockQuestion';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/**
 * Goods that did not come and were not billed: no credit request, but a question to the supplier whether they are
 * out of them (owner, 02.01.2027). Deliveries here are closed through the real receiving procedures.
 */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
let cherry: string;
let onion: string;
let seq = 0;

const callerFor = (t: Tenant, role: Session['role'] = 'manager') =>
  appRouter.createCaller({ db, adminDb: db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as unknown as AppContext);

const today = () => localDateKeyInTz(new Date(), 'Asia/Jerusalem').split('-').reverse().join('.');

type Line = { name: string; productId?: string; ordered: number; /** null: nobody counted it. */ came: number | null; unit?: string };

/** An order sent from here, and its delivery counted and closed. */
async function deliver(t: Tenant, lines: Line[]) {
  const [po] = await db
    .insert(purchaseOrders)
    .values({ restaurantId: t.restaurantId, supplierId: t.supplierId, status: 'sent', source: 'manual', sentAt: new Date(), sentChannel: 'whatsapp', expectedDeliveryAt: new Date() })
    .returning({ id: purchaseOrders.id });
  const poId = po!.id;
  const c = callerFor(t, 'receiver');
  const poLineIds: string[] = [];
  for (const l of lines) {
    const [row] = await db
      .insert(poLines)
      .values({ poId, productId: l.productId ?? null, rawDescription: l.name, qtyOrdered: String(l.ordered), unit: l.unit ?? 'ק״ג', unitPriceExpected: '10' })
      .returning({ id: poLines.id });
    poLineIds.push(row!.id);
  }
  const { receiptId } = await c.receiving.startReceipt({ poId });
  const grOf = new Map((await db.select().from(grLines).where(eq(grLines.grId, receiptId))).map((l) => [l.poLineId, l.id]));
  for (const [i, l] of lines.entries()) {
    if (l.came === null) continue;
    await c.receiving.markGrLine({ grLineId: grOf.get(poLineIds[i]!)!, qtyReceived: l.came, qtyRejected: 0, ...(l.came === 0 ? { outcome: 'missing' as const } : {}) });
  }
  const closed = await c.receiving.submitReceipt({ grId: receiptId, clientMutationId: randomUUID(), ...(lines.some((l) => l.came === null) ? { closeAs: 'partial' as const } : {}) });
  return { poId, grId: receiptId, poLineIds, status: closed.status, grLineOf: (i: number) => grOf.get(poLineIds[i]!)! };
}

/** The supplier's invoice, photographed at that delivery, and checked by the engine. */
async function bill(t: Tenant, grId: string, lines: Array<{ name: string; productId: string; qty: number; unit?: string }>) {
  const sum = lines.reduce((n, l) => n + l.qty * 10, 0);
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId,
      supplierId: t.supplierId,
      invoiceNumber: `SQ-${++seq}`,
      invoiceDate: new Date(),
      totalExclVat: sum.toFixed(2),
      vatAmount: (sum * 0.18).toFixed(2),
      totalInclVat: (sum * 1.18).toFixed(2),
      status: 'parsed',
      source: 'photo',
      ocrPayload: { provider: 'claude_vision', raw: { scanGrId: grId } },
      createdBy: t.ownerUserId,
    })
    .returning({ id: invoices.id });
  await db.insert(invoiceLines).values(
    lines.map((l) => ({ invoiceId: inv!.id, productId: l.productId, rawDescription: l.name, qtyBilled: String(l.qty), unit: l.unit ?? 'ק״ג', unitPriceBilled: '10', lineTotal: String(l.qty * 10) })),
  );
  await callerFor(t, 'owner').match.runForInvoice({ invoiceId: inv!.id });
}

const ask = (poId: string, t = A) => callerFor(t).orders.stockQuestion({ poId });
const shape = (q: Awaited<ReturnType<typeof ask>>) => q?.lines.map((l) => [l.name, l.ordered, l.received]) ?? null;
const marks = (t: Tenant) => db.select().from(auditLog).where(and(eq(auditLog.restaurantId, t.restaurantId), eq(auditLog.action, 'order.stock_asked')));
const draftOf = async (grId: string) =>
  (await db.select({ id: purchaseOrders.id, status: purchaseOrders.status }).from(purchaseOrders).where(eq(purchaseOrders.sourceRef, `au:A16b:${grId}`)))[0]!;

beforeEach(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
  const [c, o] = await db
    .insert(products)
    .values([
      { restaurantId: A.restaurantId, canonicalName: 'עגבניות שרי', nameEn: 'Cherry tomatoes', category: 'ירקות', defaultUnit: 'ק״ג' },
      { restaurantId: A.restaurantId, canonicalName: 'בצל', category: 'ירקות', defaultUnit: 'ק״ג' },
    ])
    .returning({ id: products.id });
  cherry = c!.id;
  onion = o!.id;
  await db.update(suppliers).set({ name: 'ירקות השדה', contactWhatsapp: '054-1234567', contactEmail: 'orders@field.test' }).where(eq(suppliers.id, A.supplierId));
});
afterAll(async () => {
  await resetDb(db);
});

describe('orders.stockQuestion: what did not come', () => {
  it('names each missing item, with the order number the supplier knows, and sends nothing', async () => {
    const before = (await db.select().from(notificationsOutbox)).length;
    const d = await deliver(A, [
      { name: 'עגבניות שרי', productId: cherry, ordered: 10, came: 8 },
      { name: 'בצל', productId: onion, ordered: 5, came: 0 },
      { name: 'מלפפון', ordered: 4, came: 4 },
    ]);
    expect(d.status).toBe('partial');
    const q = (await ask(d.poId))!;
    expect(q).toMatchObject({ poId: d.poId, supplierName: 'ירקות השדה', askedAt: null });
    expect(q.lines).toEqual([
      { poLineId: d.poLineIds[1], name: 'בצל', nameEn: null, unit: 'ק״ג', ordered: 5, received: 0 },
      { poLineId: d.poLineIds[0], name: 'עגבניות שרי', nameEn: 'Cherry tomatoes', unit: 'ק״ג', ordered: 10, received: 8 },
    ]);
    const day = today();
    expect(q.text).toBe(
      [
        'שלום ירקות השדה,',
        '',
        `במשלוח מיום ${day} (הזמנה ${d.poId.slice(0, 8).toUpperCase()}) לא קיבלנו את כל מה שהזמנו:`,
        '• בצל: הזמנו 5 ק״ג, לא קיבלנו',
        '• עגבניות שרי: הזמנו 10 ק״ג, קיבלנו 8',
        '',
        'האם יש אצלכם חוסר במלאי, ומתי אפשר לקבל את מה שחסר?',
        '',
        'תודה רבה,',
        'Resto A',
      ].join('\n'),
    );
    expect(q.text).not.toMatch(/₪|חשבונית|זיכוי|דריש|תביע|חייב/);
    expect(q.waHref).toBe(`https://wa.me/972541234567?text=${encodeURIComponent(q.text)}`);
    expect(q.mailtoHref).toMatch(/^mailto:orders(@|%40)field\.test\?subject=/);
    expect(decodeURIComponent(q.mailtoHref!)).toContain(`פריטים שלא הגיעו במשלוח מיום ${day} · Resto A`);
    // Only the restaurant's own messages about the draft it got ready: none to the supplier.
    const out = (await db.select().from(notificationsOutbox)).slice(before);
    expect(out.filter((o) => o.relatedEntityType === 'supplier')).toEqual([]);
  });

  it('an order that nobody sent from here carries no number the supplier never saw', async () => {
    const d = await deliver(A, [{ name: 'בצל', productId: onion, ordered: 5, came: 0 }]);
    await db.update(purchaseOrders).set({ sentChannel: null }).where(eq(purchaseOrders.id, d.poId));
    const q = (await ask(d.poId))!;
    expect(q.text).toContain(`במשלוח מיום ${today()} לא קיבלנו`);
    expect(q.text).not.toContain('הזמנה ');
  });

  it('no phone and no e-mail: the text stands by itself', async () => {
    await db.update(suppliers).set({ contactWhatsapp: null, contactEmail: null }).where(eq(suppliers.id, A.supplierId));
    const d = await deliver(A, [{ name: 'בצל', productId: onion, ordered: 5, came: 0 }]);
    expect(await ask(d.poId)).toMatchObject({ waHref: null, mailtoHref: null });
  });

  it('billed only for what came: still a question. Billed in full: a credit request, and no question', async () => {
    const short = await deliver(A, [{ name: 'בצל', productId: onion, ordered: 10, came: 8 }]);
    await bill(A, short.grId, [{ name: 'בצל', productId: onion, qty: 8 }]);
    expect(shape(await ask(short.poId))).toEqual([['בצל', 10, 8]]);

    const billed = await deliver(A, [{ name: 'בצל', productId: onion, ordered: 10, came: 8 }]);
    await bill(A, billed.grId, [{ name: 'בצל', productId: onion, qty: 10 }]);
    expect(await ask(billed.poId)).toBeNull();

    const half = await deliver(A, [
      { name: 'בצל', productId: onion, ordered: 10, came: 6 },
      { name: 'עגבניות שרי', productId: cherry, ordered: 10, came: 5 },
    ]);
    await bill(A, half.grId, [
      { name: 'בצל', productId: onion, qty: 10 },
      { name: 'עגבניות שרי', productId: cherry, qty: 7 },
    ]);
    expect(shape(await ask(half.poId))).toEqual([['עגבניות שרי', 10, 5]]);
  });

  it('never claims that an item nobody counted did not come, nor a few grams under a weighed order', async () => {
    const d = await deliver(A, [
      { name: 'בצל', productId: onion, ordered: 5, came: null },
      { name: 'עגבניות שרי', productId: cherry, ordered: 10, came: 9.86 },
    ]);
    expect(d.status).toBe('partial');
    expect(await ask(d.poId)).toBeNull();
    const full = await deliver(A, [{ name: 'עגבניות שרי', productId: cherry, ordered: 10, came: 9.86 }]);
    expect(full.status).toBe('completed');
    expect(await ask(full.poId)).toBeNull();
  });

  it('a delivery fee the restaurant marked as a charge is no missing item, and is not ordered again', async () => {
    await db
      .update(restaurants)
      .set({ settings: { chargeKeys: [{ supplierId: A.supplierId, sku: null, nameKey: 'דמי משלוח' }] } as never })
      .where(eq(restaurants.id, A.restaurantId));
    const d = await deliver(A, [
      { name: 'דמי משלוח', ordered: 1, came: 0, unit: 'יחידה' },
      { name: 'בצל', productId: onion, ordered: 5, came: 2 },
    ]);
    expect(shape(await ask(d.poId))).toEqual([['בצל', 5, 2]]);
    const lines = await db.select({ name: poLines.rawDescription }).from(poLines).where(eq(poLines.poId, (await draftOf(d.grId)).id));
    expect(lines).toEqual([{ name: 'בצל' }]);
  });

  it('asks for two weeks after the delivery, and not while it is counted again', async () => {
    const d = await deliver(A, [{ name: 'בצל', productId: onion, ordered: 5, came: 0 }]);
    const at = (days: number) => stockQuestion(db, { restaurantId: A.restaurantId, poId: d.poId, now: new Date(Date.now() + days * 86_400_000) });
    expect(await at(13)).not.toBeNull();
    expect(await at(15)).toBeNull();
    await callerFor(A, 'receiver').receiving.startReceipt({ poId: d.poId, reopen: true });
    expect(await ask(d.poId)).toBeNull();
  });
});

describe('the completion draft asks the same question', () => {
  it('on the draft and on the order it completes; once it is sent, nobody asks any more', async () => {
    const d = await deliver(A, [{ name: 'בצל', productId: onion, ordered: 5, came: 2 }]);
    const draft = await draftOf(d.grId);
    expect(draft.status).toBe('draft');
    const onOrder = await ask(d.poId);
    expect(onOrder).not.toBeNull();
    expect(await ask(draft.id)).toEqual(onOrder);

    await callerFor(A).orders.markStockAsked({ poId: draft.id });
    expect((await marks(A)).map((m) => m.entityId)).toEqual([d.poId]); // one question, one mark
    expect((await ask(d.poId))!.askedAt).toBeInstanceOf(Date);

    await db.update(purchaseOrders).set({ status: 'sent', sentAt: new Date() }).where(eq(purchaseOrders.id, draft.id));
    expect(await ask(draft.id)).toBeNull();
    expect(await ask(d.poId)).toBeNull();
    // A cancelled completion order leaves the goods missing.
    await db.update(purchaseOrders).set({ status: 'cancelled' }).where(eq(purchaseOrders.id, draft.id));
    expect(await ask(draft.id)).toBeNull();
    expect(shape(await ask(d.poId))).toEqual([['בצל', 5, 2]]);
  });
});

describe('orders.markStockAsked', () => {
  it('remembers when the question was taken out, until something else is missing', async () => {
    const d = await deliver(A, [
      { name: 'בצל', productId: onion, ordered: 5, came: 0 },
      { name: 'עגבניות שרי', productId: cherry, ordered: 10, came: 8 },
    ]);
    const { askedAt } = await callerFor(A).orders.markStockAsked({ poId: d.poId });
    expect((await ask(d.poId))!.askedAt).toEqual(askedAt);
    const [mark] = await marks(A);
    expect(mark).toMatchObject({ entityType: 'purchase_order', entityId: d.poId, userId: A.ownerUserId });
    expect(mark!.after).toEqual({ received: { [d.poLineIds[0]!]: 0, [d.poLineIds[1]!]: 8 } });

    // Two more kilos came on the next truck: what is missing now was never asked about.
    const c = callerFor(A, 'receiver');
    await c.receiving.startReceipt({ poId: d.poId, reopen: true });
    await c.receiving.markGrLine({ grLineId: d.grLineOf(0), qtyReceived: 2, qtyRejected: 0 });
    await c.receiving.submitReceipt({ grId: d.grId, clientMutationId: randomUUID() });
    expect(await ask(d.poId)).toMatchObject({ askedAt: null });
    expect(shape(await ask(d.poId))).toEqual([['בצל', 5, 2], ['עגבניות שרי', 10, 8]]);
  });

  it('writes nothing when there is nothing to ask', async () => {
    const d = await deliver(A, [{ name: 'בצל', productId: onion, ordered: 5, came: 5 }]);
    expect(await callerFor(A).orders.markStockAsked({ poId: d.poId })).toEqual({ askedAt: null });
    expect(await marks(A)).toEqual([]);
  });

  it('whoever writes orders may ask; the receiver and the bookkeeper may not', async () => {
    const d = await deliver(A, [{ name: 'בצל', productId: onion, ordered: 5, came: 0 }]);
    for (const role of ['owner', 'manager', 'chef'] as const) {
      expect(await callerFor(A, role).orders.stockQuestion({ poId: d.poId })).not.toBeNull();
      expect((await callerFor(A, role).orders.markStockAsked({ poId: d.poId })).askedAt).toBeInstanceOf(Date);
    }
    for (const role of ['receiver', 'bookkeeper'] as const) {
      await expect(callerFor(A, role).orders.stockQuestion({ poId: d.poId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(callerFor(A, role).orders.markStockAsked({ poId: d.poId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });

  it("A never reads or marks B's order, nor B's completion draft", async () => {
    const d = await deliver(B, [{ name: 'סוד של B', ordered: 5, came: 0 }]);
    const draft = await draftOf(d.grId);
    for (const poId of [d.poId, draft.id]) {
      await expect(callerFor(A).orders.stockQuestion({ poId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(callerFor(A).orders.markStockAsked({ poId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      // The service itself filters by restaurant too.
      expect(await stockQuestion(db, { restaurantId: A.restaurantId, poId })).toBeNull();
    }
    expect([...(await marks(A)), ...(await marks(B))]).toEqual([]);
    // An order of A whose reference was made to look like a completion of B's delivery.
    const [forged] = await db
      .insert(purchaseOrders)
      .values({ restaurantId: A.restaurantId, supplierId: A.supplierId, status: 'draft', source: 'manual', sourceRef: `au:A16b:${d.grId}` })
      .returning({ id: purchaseOrders.id });
    expect(await ask(forged!.id)).toBeNull();
    expect(shape(await ask(d.poId, B))).toEqual([['סוד של B', 5, 0]]);
  });
});

describe('stockQuestionText', () => {
  it('keeps numbers beside a Latin name on their side, and groups thousands as the order did', () => {
    const text = stockQuestionText({
      supplierName: 'Tnuva',
      restaurantName: 'בית הקפה',
      day: '2027-01-02',
      orderRef: null,
      lines: [{ name: 'Coca-Cola 1.5L', unit: 'יחידה', ordered: 1250, received: 1000.5 }],
    });
    expect(text.split('\n')[0]).toBe('שלום Tnuva,');
    expect(text).toContain('במשלוח מיום 02.01.2027 לא קיבלנו את כל מה שהזמנו:');
    expect(text.replace(/[\u2068\u2069]/g, '')).toContain('• Coca-Cola 1.5L: הזמנו 1,250 יחידה, קיבלנו 1,000.5');
  });
});
