import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  auditLog, createDb, discrepancies, eq, goodsReceipts, grLines, invoiceLines, invoices, matchRuns, notificationsOutbox, poLines, priceHistory, products,
  purchaseOrders, recoveryClaims, restaurants, supplierContractPrices, suppliers, testDbUrl, users,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { visualOrder } from '../reports/bidi';
import { PACK_SECTIONS } from '../supplierPack/document';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';
import { pdfPages } from './helpers/pdf-text';
import { restaurantDateKey } from './helpers/il-day';

/** AU-22 · the pack on real rows: every number against the page it must equal, and what may never leave. */
const db = createDb(testDbUrl());
let A: Tenant;
const caller = (role: Session['role'] = 'owner') => appRouter.createCaller({ db, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role } } satisfies AppContext);
/** Noon of a day in the month `back` months before this one. */
function on(back: number, day: number): Date {
  const [y, m] = restaurantDateKey({ dayOffset: 0 }).split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 - back, day, 10));
}
type Gap = { type: (typeof discrepancies.$inferInsert)['type']; delta: number };
async function invoice(at: Date, price: number, o: { gaps?: Gap[]; supplierId?: string; qty?: number | null } = {}) {
  const supplierId = o.supplierId ?? A.supplierId;
  const qty = o.qty === undefined ? 10 : o.qty;
  const total = price * 10;
  const [inv] = await db.insert(invoices).values({ restaurantId: A.restaurantId, supplierId, invoiceNumber: `P-${randomUUID().slice(0, 8)}`, invoiceDate: at, status: 'matched', source: 'photo', totalExclVat: total.toFixed(2), vatAmount: (total * 0.18).toFixed(2), totalInclVat: (total * 1.18).toFixed(2) }).returning();
  await db.insert(invoiceLines).values({ invoiceId: inv!.id, productId: A.productId, rawDescription: 'עגבניה', qtyBilled: '10', unit: 'kg', unitPriceBilled: String(price), lineTotal: total.toFixed(2) });
  await db.insert(priceHistory).values({ restaurantId: A.restaurantId, supplierId, productId: A.productId, observedAt: at, unitPrice: String(price), qty: qty === null ? null : String(qty), sourceInvoiceId: inv!.id });
  const [run] = await db.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: inv!.id, overallStatus: 'major' }).returning();
  const ids: string[] = [];
  for (const g of o.gaps ?? []) {
    const [d] = await db.insert(discrepancies).values({ restaurantId: A.restaurantId, matchRunId: run!.id, type: g.type, severity: 'warn', productId: A.productId, deltaAmount: String(g.delta), resolutionStatus: 'accepted', resolutionNote: 'הערה סודית של ההנהלה', resolvedBy: A.ownerUserId }).returning();
    ids.push(d!.id);
  }
  return { id: inv!.id, gaps: ids };
}
const claim = (inv: { id: string; gaps: string[] }, agorot: number, sent: Date, credited: Date | null) =>
  db.insert(recoveryClaims).values({ restaurantId: A.restaurantId, discrepancyId: inv.gaps[0]!, supplierId: A.supplierId, invoiceId: inv.id, status: credited ? 'credited' : 'letter_sent', amountAgorot: agorot, creditedAgorot: credited ? agorot : 0, claimedAt: sent, letterSentAt: sent, creditedAt: credited, note: 'הערה סודית של ההנהלה' });
const get = (months: 3 | 6 | 12 = 6) => caller().supplierPack.get({ supplierId: A.supplierId, months });

/** 30 → 36 ₪ over half a year, with gaps on two invoices. */
async function halfYear() {
  const first = await invoice(on(6, 3), 30);
  await invoice(on(5, 3), 30);
  const third = await invoice(on(3, 3), 36, { gaps: [{ type: 'PRICE_HIGHER', delta: 60 }, { type: 'MISSING_ON_INVOICE', delta: 55 }, { type: 'QTY_SHORT', delta: 21 }] });
  const fourth = await invoice(on(2, 3), 36, { gaps: [{ type: 'QTY_OVER', delta: 36 }] });
  const last = await invoice(on(1, 20), 36, { gaps: [{ type: 'PRICE_HIGHER', delta: 12.5 }] });
  return { first, third, fourth, last };
}

beforeEach(async () => {
  await resetDb(db);
  await seedPlans(db);
  A = await seedTenant(db, 'A');
  await db.update(restaurants).set({ settings: { features: { supplierLeakCard: true, contracts: true, recovery: true } } as never });
});
afterAll(async () => resetDb(db));

describe('supplierPack.get', () => {
  it('prices, purchases and the estimate of the half year', async () => {
    await halfYear();
    const p = await get();
    expect(p).toMatchObject({ from: restaurantDateKeyOf(on(6, 1)), preparedOn: restaurantDateKey({ dayOffset: 0 }), restaurant: 'Resto A' });
    expect(p.prices).toMatchObject([{ name: 'עגבניה A', first: 30, last: 36, change: 0.2, qty: 50 }]);
    expect(p.spend.totalAgorot).toBe(168_000);
    expect(p.spend.months.map((m) => m.agorot)).toEqual([30_000, 30_000, 0, 36_000, 36_000, 36_000]);
    expect(p.risen.items).toMatchObject([{ from: 30, to: 36, change: 0.2 }]);
    expect(p.risen.totalAgorot).toBeGreaterThan(0);
    // This month's own invoice (the fixture's) is not in it.
    expect((await get(3)).spend.totalAgorot).toBe(108_000);
    // Before the restaurant's first invoice nothing is known, and that is not 0.
    expect((await get(12)).spend.months.map((m) => m.agorot)).toEqual([...Array<null>(6).fill(null), 30_000, 30_000, 0, 36_000, 36_000, 36_000]);
  });
  it('the leak equals the leak page for the same supplier and dates, and stands alone', async () => {
    await halfYear();
    const [other] = await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק אחר' }).returning();
    await invoice(on(2, 5), 40, { supplierId: other!.id, gaps: [{ type: 'PRICE_HIGHER', delta: 77 }] });
    for (const months of [3, 6, 12] as const) {
      const p = await get(months);
      const view = { period: 'custom' as const, from: p.from, to: p.to };
      const all = await caller().owner.leakGrouped({ view, groupBy: 'supplier', compare: 'off' });
      const row = all.rows.find((r) => r.key === A.supplierId)!;
      expect([p.record.leakAgorot, p.record.leakCount]).toEqual([Math.round(row.leakIls * 100), row.count]);
      const summary = await caller().owner.leakSummary({ view: { ...view, filters: { supplierIds: [A.supplierId] } }, compare: 'off' });
      expect(p.record.leakAgorot).toBe(Math.round(summary.current.leakIls! * 100));
      expect(p.record.byType.reduce((s, t) => s + t.agorot, 0)).toBe(p.record.leakAgorot);
    }
    const p = await get();
    expect(p.record.leakAgorot).toBe(10_850); // 60 + 36 + 12.5; what was never billed (a whole line, or the part that did not come) is not in it
    const sum = p.record.leakAgorot! + p.risen.totalAgorot!;
    expect(JSON.stringify(p)).not.toContain(`:${sum}`);
  });
  it('agreed against billed: the lines above the agreed price, and when it ends', async () => {
    await halfYear();
    await db.insert(supplierContractPrices).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, productId: A.productId, unit: 'kg', contractPrice: '31', validFrom: restaurantDateKeyOf(on(12, 1)), validTo: restaurantDateKey({ dayOffset: 30 }) });
    const p = await get();
    expect(p.agreed).toMatchObject({ lines: 3, overAgorot: 15_000, items: [{ agreed: 31, lastPaid: 36, lines: 3, overAgorot: 15_000, endsOn: restaurantDateKey({ dayOffset: 30 }) }] });
    await db.update(restaurants).set({ settings: { features: { supplierLeakCard: true } } as never });
    expect((await get()).agreed).toBeNull();
  });
  it('requests, credits and the days between them', async () => {
    const h = await halfYear();
    await claim(h.third, 6000, on(3, 5), on(3, 9));
    await claim(h.last, 1250, on(1, 21), null);
    let r = (await get()).record;
    expect(r).toMatchObject({ sent: { count: 2, agorot: 7250 }, credited: { count: 1, agorot: 6000 }, medianDays: null });
    await claim(h.fourth, 3600, on(2, 5), on(2, 15));
    const more = await invoice(on(2, 8), 36, { gaps: [{ type: 'PRICE_HIGHER', delta: 10 }] });
    await claim(more, 1000, on(2, 9), on(2, 16));
    r = (await get()).record;
    expect(r).toMatchObject({ credited: { count: 3, agorot: 10_600 }, medianDays: 7 });
  });
  it('a supplier without purchases: no number is made up', async () => {
    const [empty] = await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק חדש' }).returning();
    const p = await caller().supplierPack.get({ supplierId: empty!.id, months: 12 });
    expect(p).toMatchObject({ spend: { totalAgorot: null }, prices: [], risen: { items: [], totalAgorot: null }, record: { leakAgorot: null, medianDays: null }, deliveries: { share: null } });
  });
  it('goods that never came are a line that did not arrive in full, as the count screen saves them', async () => {
    const [po] = await db.insert(purchaseOrders).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, status: 'sent', source: 'manual' }).returning();
    for (const qtyOrdered of ['10', '4', '6']) await db.insert(poLines).values({ poId: po!.id, productId: A.productId, qtyOrdered, unit: 'kg' });
    const { receiptId } = await caller().receiving.startReceipt({ poId: po!.id });
    const lines = await db
      .select({ id: grLines.id, ordered: poLines.qtyOrdered })
      .from(grLines)
      .innerJoin(poLines, eq(poLines.id, grLines.poLineId))
      .where(eq(grLines.grId, receiptId));
    const lineOf = (qty: number) => lines.find((l) => Number(l.ordered) === qty)!.id;
    await caller().receiving.markGrLine({ grLineId: lineOf(10), qtyReceived: 9.86 }); // weighed: inside the tolerance
    await caller().receiving.markGrLine({ grLineId: lineOf(4), qtyReceived: 0, outcome: 'missing' });
    // The third line is left alone: nobody knows whether it came.
    await caller().receiving.submitReceipt({ grId: receiptId, closeAs: 'partial', clientMutationId: randomUUID() });
    await db.update(goodsReceipts).set({ receivedAt: on(1, 12) }).where(eq(goodsReceipts.id, receiptId));
    expect((await get()).deliveries).toEqual({ lines: 2, full: 1, share: 0.5 });
  });
  it('is counted once a day, and switched off with the card it replaces', async () => {
    await get();
    await get(12);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'supplier.pack_opened'))).toHaveLength(1);
    await db.update(restaurants).set({ settings: {} as never });
    await expect(get()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('what leaves the restaurant', () => {
  it('the PDF names this supplier and never a note, a person, a decision or another supplier', async () => {
    const h = await halfYear();
    await claim(h.third, 6000, on(3, 5), null);
    await db.update(users).set({ name: 'דנה כהן' });
    await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק מתחרה' });
    const [foreign] = await db.select().from(suppliers).where(eq(suppliers.name, 'ספק מתחרה'));
    await invoice(on(2, 6), 20, { supplierId: foreign!.id });
    const { base64, filename } = await caller().supplierPack.pdf({ supplierId: A.supplierId, months: 6, sections: [...PACK_SECTIONS] });
    expect(filename).toMatch(/^supplier-meeting-[\d-]+\.pdf$/);
    const text = (await pdfPages(Buffer.from(base64, 'base64'))).join('\n');
    const shown = (s: string) => text.includes(visualOrder(s, 'rtl'));
    for (const s of ['ספק A', 'עגבניה A', 'Resto A', 'הרישום שלנו']) expect([s, shown(s)]).toEqual([s, true]);
    for (const s of ['סודית', 'ההנהלה', 'דנה', 'כהן', 'מתחרה', 'אושר', 'Owner', '20.00']) expect([s, shown(s)]).toEqual([s, false]);
    const [log] = await db.select().from(auditLog).where(eq(auditLog.action, 'supplier.pack_exported'));
    expect(log!.after).toMatchObject({ sections: [...PACK_SECTIONS] });
  });
  it('the reply is a draft: nothing is queued', async () => {
    await halfYear();
    await db.insert(supplierContractPrices).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, productId: A.productId, unit: 'kg', contractPrice: '31', validFrom: restaurantDateKeyOf(on(12, 1)) });
    const before = (await db.select().from(notificationsOutbox)).length;
    const d = await caller().supplierPack.replyDraft({ supplierId: A.supplierId, productId: A.productId, months: 6 });
    expect(d.text).toBe('שלום ספק A, המחיר של עגבניה A עלה מ-30.00 ₪ ל-36.00 ₪ לק״ג, לפני מע״מ. המחיר שסוכם בינינו הוא 31.00 ₪ לק״ג. נשמח להסבר על השינוי. תודה, Resto A');
    expect(await db.select().from(notificationsOutbox)).toHaveLength(before);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'supplier.reply_drafted'))).toHaveLength(1);
    await expect(caller().supplierPack.replyDraft({ supplierId: A.supplierId, productId: randomUUID(), months: 6 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

function restaurantDateKeyOf(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(d);
}
