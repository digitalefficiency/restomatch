import { and, auditLog, desc, eq, goodsReceipts, gte, purchaseOrders, restaurants, sql, suppliers, type Database } from '@restomatch/db';
import { recordAudit } from '../audit';
import { mailtoLink, waMeLink } from '../briefs/links';
import { localDateKeyInTz } from '../lib/time';
import { bidiName } from '../notifications/copy/fill';
import { cameShort, qtyToleranceOf } from '../receiving/asOrdered';
import { backorderSourceRef, isBackorderSourceRef } from './prepared';
import { deliveredLines } from './shortLines';
import { formatOrderQty } from './supplierMessage';
import { supplierOrderRefSql } from './supplierRef';

/**
 * Goods that did not come and were not billed are no credit request (owner, 02.01.2027). What helps is to know
 * whether the supplier is out of them: this is the question, ready for the person's OWN WhatsApp or mail. The
 * server sends nothing to a supplier; it only records that the question was taken out (`order.stock_asked`).
 */
const ASKED = 'order.stock_asked';
/** Later than this nobody asks about the delivery any more: the goods came, or were bought elsewhere. */
const ASK_DAYS = 14;

export interface StockQuestionLine {
  poLineId: string;
  name: string;
  nameEn: string | null;
  unit: string;
  ordered: number;
  received: number;
}

export interface StockQuestion {
  /** The order whose delivery came short: on a completion draft's page, the one it completes. */
  poId: string;
  supplierName: string;
  supplierNameEn: string | null;
  lines: StockQuestionLine[];
  /** Hebrew, whatever the screen's language: it goes to an Israeli supplier. */
  text: string;
  waHref: string | null;
  mailtoHref: string | null;
  /** When somebody last took the question out about these very items. */
  askedAt: Date | null;
}

/** No ₪, no invoice and nothing that blames: the restaurant only asks when the rest comes. */
export function stockQuestionText(args: {
  supplierName: string;
  restaurantName: string;
  /** 'YYYY-MM-DD', the delivery's day at the restaurant. */
  day: string;
  orderRef: string | null;
  lines: ReadonlyArray<Pick<StockQuestionLine, 'name' | 'unit' | 'ordered' | 'received'>>;
}): string {
  return [
    `שלום ${bidiName(args.supplierName, 'he', ',')},`,
    '',
    `במשלוח מיום ${args.day.split('-').reverse().join('.')}${args.orderRef ? ` (הזמנה ${args.orderRef})` : ''} לא קיבלנו את כל מה שהזמנו:`,
    ...args.lines.map(
      (l) => `• ${bidiName(l.name, 'he', ':')}: הזמנו ${formatOrderQty(l.ordered)} ${l.unit}, ${l.received > 0 ? `קיבלנו ${formatOrderQty(l.received)}` : 'לא קיבלנו'}`,
    ),
    '',
    'האם יש אצלכם חוסר במלאי, ומתי אפשר לקבל את מה שחסר?',
    '',
    'תודה רבה,',
    args.restaurantName,
  ].join('\n');
}

/**
 * What to ask the supplier about one order's delivery; null when there is nothing to ask. `poId` is the order
 * that came short, or the draft that completes it. The caller has checked that it is the restaurant's.
 */
export async function stockQuestion(
  db: Database,
  args: { restaurantId: string; poId: string; now?: Date },
): Promise<StockQuestion | null> {
  const { restaurantId, poId, now = new Date() } = args;
  const [asked] = await db
    .select({ status: purchaseOrders.status, sourceRef: purchaseOrders.sourceRef })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.restaurantId, restaurantId)))
    .limit(1);
  if (!asked) return null;
  // A sent completion order asks for the goods by itself.
  const completes = isBackorderSourceRef(asked.sourceRef) ? asked.sourceRef!.slice(backorderSourceRef('').length) : null;
  if (completes && asked.status !== 'draft') return null;

  const [d] = await db
    .select({
      receiptId: goodsReceipts.id,
      receivedAt: goodsReceipts.receivedAt,
      poId: purchaseOrders.id,
      orderRef: supplierOrderRefSql(),
      supplierName: suppliers.name,
      supplierNameEn: suppliers.nameEn,
      whatsapp: suppliers.contactWhatsapp,
      email: suppliers.contactEmail,
      restaurantName: restaurants.name,
      tz: restaurants.timezone,
      settings: restaurants.settings,
      // Ordered again: the completion order of this delivery was sent.
      completed: sql<boolean>`exists (select 1 from ${purchaseOrders} c where c.restaurant_id = ${restaurantId}
        and c.source_ref = ${backorderSourceRef('')} || ${goodsReceipts.id}::text and c.status not in ('draft', 'cancelled'))`,
    })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, and(eq(purchaseOrders.id, goodsReceipts.poId), eq(purchaseOrders.restaurantId, restaurantId)))
    .innerJoin(suppliers, and(eq(suppliers.id, purchaseOrders.supplierId), eq(suppliers.restaurantId, restaurantId)))
    .innerJoin(restaurants, eq(restaurants.id, restaurantId))
    .where(
      and(
        eq(goodsReceipts.restaurantId, restaurantId),
        completes ? sql`${goodsReceipts.id}::text = ${completes}` : eq(goodsReceipts.poId, poId),
        eq(goodsReceipts.status, 'partial'),
        gte(goodsReceipts.updatedAt, new Date(now.getTime() - ASK_DAYS * 86_400_000)),
      ),
    )
    .limit(1);
  if (!d || d.completed) return null;

  const tol = qtyToleranceOf(d.settings);
  const lines: StockQuestionLine[] = (await deliveredLines(db, { restaurantId, poId: d.poId, goodsReceiptId: d.receiptId }))
    // Billed in full although it did not come: a credit request asks for the money, and nobody asks for both.
    .filter((l) => l.counted && cameShort(l.qtyOrdered, l.qtyReceived, tol) && cameShort(l.qtyOrdered, Math.max(l.qtyReceived, l.qtyBilled ?? 0), tol))
    .map((l) => ({ poLineId: l.poLineId, name: l.name, nameEn: l.nameEn, unit: l.unit, ordered: l.qtyOrdered, received: l.qtyReceived }));
  if (lines.length === 0) return null;

  const [mark] = await db
    .select({ at: auditLog.at, after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.restaurantId, restaurantId), eq(auditLog.entityType, 'purchase_order'), eq(auditLog.entityId, d.poId), eq(auditLog.action, ASKED)))
    .orderBy(desc(auditLog.at))
    .limit(1);
  const then = (mark?.after as { received?: Record<string, number> } | null | undefined)?.received ?? {};

  const day = localDateKeyInTz(d.receivedAt, d.tz);
  const text = stockQuestionText({ supplierName: d.supplierName, restaurantName: d.restaurantName, day, orderRef: d.orderRef, lines });
  return {
    poId: d.poId,
    supplierName: d.supplierName,
    supplierNameEn: d.supplierNameEn,
    lines,
    text,
    waHref: waMeLink(d.whatsapp, text),
    mailtoHref: mailtoLink(d.email, `פריטים שלא הגיעו במשלוח מיום ${day.split('-').reverse().join('.')} · ${d.restaurantName}`, text),
    // More came since, or another item is missing: that was another question.
    askedAt: mark && lines.every((l) => then[l.poLineId] === l.received) ? mark.at : null,
  };
}

/** The question left for the person's own WhatsApp, mail or clipboard. Nothing to ask any more: nothing is written. */
export async function markStockAsked(
  db: Database,
  args: { restaurantId: string; userId: string; poId: string },
): Promise<{ askedAt: Date | null }> {
  const q = await stockQuestion(db, args);
  if (!q) return { askedAt: null };
  const at = new Date();
  await recordAudit(db, {
    restaurantId: args.restaurantId,
    userId: args.userId,
    action: ASKED,
    entityType: 'purchase_order',
    entityId: q.poId,
    after: { received: Object.fromEntries(q.lines.map((l) => [l.poLineId, l.received])) },
    at,
  });
  return { askedAt: at };
}
