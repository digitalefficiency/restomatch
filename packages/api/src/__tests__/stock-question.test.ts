import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and,
  auditLog,
  createDb,
  discrepancies,
  eq,
  grLines,
  invoiceLines,
  invoices,
  matchRuns,
  notificationsOutbox,
  poLines,
  products,
  purchaseOrders,
  recoveryClaims,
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

type Line = { name: string; productId?: string; ordered: number; /** null: nobody counted it. */ came: number | null; unit?: string; /** The order's price, ₪10 unless said. */ price?: number };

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
      .values({ poId, productId: l.productId ?? null, rawDescription: l.name, qtyOrdered: String(l.ordered), unit: l.unit ?? 'ק״ג', unitPriceExpected: String(l.price ?? 10) })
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
  return inv!.id;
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

describe('what did not come and was not billed is no leak, no credit request, and holds no payment', () => {
  const owner = () => callerFor(A, 'owner');
  const gaps = (invoiceId: string) =>
    db
      .select({ id: discrepancies.id, type: discrepancies.type, severity: discrepancies.severity, delta: discrepancies.deltaAmount, status: discrepancies.resolutionStatus, role: discrepancies.requiresRole })
      .from(discrepancies)
      .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
      .where(eq(matchRuns.invoiceId, invoiceId));
  const leak = async () => (await owner().owner.leakHero()).leakIls!;
  const waiting = async (invoiceId: string) => (await owner().approvals.myQueue({ limit: 100, scope: 'all', invoiceIds: [invoiceId] })).map((d) => d.type);
  const claimed = async (invoiceId: string) =>
    (await db.select({ agorot: recoveryClaims.amountAgorot }).from(recoveryClaims).where(eq(recoveryClaims.invoiceId, invoiceId))).map((c) => c.agorot);
  const paying = async (invoiceId: string) => {
    const row = (await owner().payRun.list()).rows.find((r) => r.invoiceId === invoiceId)!;
    return { holds: row.holds.map((h) => h.kind), disputed: row.pendingIls, credit: row.creditIls };
  };
  /** What the invoice's own story says of the check: the gaps found, and whether part of the goods did not come. */
  const story = async (invoiceId: string) =>
    (await owner().invoices.history({ invoiceId })).events.flatMap((e) => (e.kind === 'checked' ? [[e.gapsFound, e.cameShort ?? false]] : []));
  let before: number;
  beforeEach(async () => {
    await db.update(restaurants).set({ settings: { features: { payRun: true, recovery: true } } as never }).where(eq(restaurants.id, A.restaurantId));
    before = await leak(); // the fixture's own invoice
  });
  const onions = (over: Partial<Line> = {}): Line[] => [{ name: 'בצל', productId: onion, ordered: 10, came: 8, ...over }];

  it('ordered 10, came 8, billed 8: nobody has to decide, and the question is ready', async () => {
    const d = await deliver(A, onions());
    const invoiceId = await bill(A, d.grId, [{ name: 'בצל', productId: onion, qty: 8 }]);
    expect(await gaps(invoiceId)).toMatchObject([{ type: 'QTY_SHORT', severity: 'warn', delta: '20.00', status: 'accepted', role: null }]);
    expect(await leak()).toBe(before);
    expect(await waiting(invoiceId)).toEqual([]);
    expect(await paying(invoiceId)).toEqual({ holds: [], disputed: 0, credit: 0 });
    expect(await claimed(invoiceId)).toEqual([]);
    expect(await story(invoiceId)).toEqual([[0, true]]);
    expect(await owner().orders.threeWay({ poId: d.poId })).toMatchObject({ gapTotalIls: 0, lines: [{ ordered: 10, received: 8, billed: 8, gapIls: 0 }] });
    expect(shape(await ask(d.poId))).toEqual([['בצל', 10, 8]]);
  });

  it('billed for all 10: a gap of ₪20 that waits, and a credit request once it is approved', async () => {
    const d = await deliver(A, onions());
    const invoiceId = await bill(A, d.grId, [{ name: 'בצל', productId: onion, qty: 10 }]);
    expect(await leak()).toBe(before + 20);
    expect(await waiting(invoiceId)).toEqual(['QTY_OVER']);
    expect(await story(invoiceId)).toEqual([[1, false]]);
    expect(await paying(invoiceId)).toEqual({ holds: ['decision'], disputed: 20, credit: 0 });
    const [gap] = (await gaps(invoiceId)).filter((g) => g.type === 'QTY_OVER');
    await owner().approvals.approve({ discrepancyId: gap!.id });
    expect(await claimed(invoiceId)).toEqual([2000]);
    expect(await ask(d.poId)).toBeNull();
  });

  it('came 8 of 10 and billed at ₪10 in place of ₪8: the price is the leak, not the goods', async () => {
    const d = await deliver(A, onions({ price: 8 }));
    const invoiceId = await bill(A, d.grId, [{ name: 'בצל', productId: onion, qty: 8 }]);
    expect((await gaps(invoiceId)).map((g) => `${g.type} ${g.delta}`).sort()).toEqual(['PRICE_HIGHER 16.00', 'QTY_SHORT 16.00']);
    expect(await leak()).toBe(before + 16);
    expect(await waiting(invoiceId)).toEqual(['PRICE_HIGHER']);
    expect(await story(invoiceId)).toEqual([[1, true]]);
    expect(await paying(invoiceId)).toMatchObject({ holds: ['decision'], disputed: 16 });
    const [price] = (await gaps(invoiceId)).filter((g) => g.type === 'PRICE_HIGHER');
    await owner().approvals.approve({ discrepancyId: price!.id });
    expect(await claimed(invoiceId)).toEqual([1600]);
    expect(shape(await ask(d.poId))).toEqual([['בצל', 10, 8]]);
  });

  it('a gap that was open before this rule is in no sum, and is closed by the next check or by a person', async () => {
    const d = await deliver(A, onions());
    const invoiceId = await bill(A, d.grId, [{ name: 'בצל', productId: onion, qty: 8 }]);
    const reopen = async () => {
      const [g] = await gaps(invoiceId);
      await db.update(discrepancies).set({ resolutionStatus: 'open', requiresRole: 'manager', ruleId: 'cumulative-medium', resolvedAt: null, resolvedBy: null }).where(eq(discrepancies.id, g!.id));
      return g!.id;
    };
    const id = await reopen();
    expect([await leak(), await waiting(invoiceId), (await paying(invoiceId)).disputed]).toEqual([before, ['QTY_SHORT'], 0]);
    await callerFor(A).approvals.approve({ discrepancyId: id });
    expect([await claimed(invoiceId), await waiting(invoiceId)]).toEqual([[], []]);
    await reopen();
    await owner().match.runForInvoice({ invoiceId });
    expect(await gaps(invoiceId)).toMatchObject([{ type: 'QTY_SHORT', status: 'accepted', role: null }]);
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
