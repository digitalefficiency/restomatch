import {
  and,
  asc,
  discrepancies,
  eq,
  grLines,
  inArray,
  invoiceLines,
  isNotNull,
  matchRuns,
  ne,
  poLines,
  products,
  purchaseOrders,
  sql,
  type Database,
} from '@restomatch/db';
import { chargeKeyCovers } from '../catalog/linkQuestions';
import { countedLineSql } from '../match/receiptTruth';
import type { BackorderLineInput } from './backorder';

export interface DeliveredLine extends BackorderLineInput {
  /** As the order calls it, else the product's own name. Empty: a line with no name at all. */
  name: string;
  nameEn: string | null;
  /** Somebody counted it, so 0 says that it did not come. Nobody did: nothing is known about it. */
  counted: boolean;
  unitPriceExpected: string | null;
}

/**
 * What came of each item of an order, and what was billed for it. ONE reader for the completion draft
 * (autopilot.ts) and for the question to the supplier (stockQuestion.ts), so the two never disagree.
 * A delivery fee the restaurant marked as a charge, and a line with no name, are no goods: never missing
 * (buildMatchInput's rule).
 */

export async function deliveredLines(
  db: Database,
  args: { restaurantId: string; poId: string; goodsReceiptId: string },
): Promise<DeliveredLine[]> {
  const ordered = await db
    .select({
      id: poLines.id,
      productId: poLines.productId,
      rawDescription: poLines.rawDescription,
      name: sql<string | null>`coalesce(nullif(btrim(${poLines.rawDescription}), ''), ${products.canonicalName})`,
      nameEn: sql<string | null>`coalesce(${products.nameEn}, ${poLines.rawDescriptionEn})`,
      unit: poLines.unit,
      qtyOrdered: poLines.qtyOrdered,
      unitPriceExpected: poLines.unitPriceExpected,
    })
    .from(poLines)
    .innerJoin(purchaseOrders, and(eq(purchaseOrders.id, poLines.poId), eq(purchaseOrders.restaurantId, args.restaurantId)))
    .leftJoin(products, eq(products.id, poLines.productId))
    .where(
      and(
        eq(poLines.poId, args.poId),
        sql`not (${poLines.productId} is null and (${chargeKeyCovers(args.restaurantId, sql`${purchaseOrders.supplierId}`, sql`${poLines.supplierSku}`, sql`${poLines.rawDescription}`)}
          or (${poLines.supplierSku} is null and coalesce(btrim(${poLines.rawDescription}), '') = '')))`,
      ),
    )
    .orderBy(sql`${poLines.rawDescription} ASC NULLS LAST`, asc(poLines.id));
  if (ordered.length === 0) return [];

  const received = await db
    .select({ poLineId: grLines.poLineId, qty: sql<string>`sum(${grLines.qtyReceived})`, counted: sql<boolean>`bool_or(${countedLineSql()})` })
    .from(grLines)
    .where(and(eq(grLines.grId, args.goodsReceiptId), isNotNull(grLines.poLineId)))
    .groupBy(grLines.poLineId);
  const receivedBy = new Map(received.map((r) => [r.poLineId!, { qty: Number(r.qty), counted: r.counted === true }]));

  // Billed-not-received (engine.ts, read-only): a QTY_OVER on this order line
  // stores the billed quantity in `actual_value`, ALREADY CONVERTED to the order's
  // unit. Every status but 'rejected' counts (an escalated/resolved one is a
  // credit request in progress). Per invoice the newest run's value wins (a
  // re-match is not a second bill); across invoices the bills ADD UP.
  const over = await db
    .select({ poLineId: discrepancies.poLineId, invoiceId: matchRuns.invoiceId, actual: discrepancies.actualValue })
    .from(discrepancies)
    .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, args.restaurantId)))
    .where(
      and(
        eq(discrepancies.restaurantId, args.restaurantId),
        eq(discrepancies.type, 'QTY_OVER'),
        ne(discrepancies.resolutionStatus, 'rejected'),
        inArray(
          discrepancies.poLineId,
          ordered.map((l) => l.id),
        ),
      ),
    );
  const overByLineInvoice = new Map<string, number>(); // `${poLineId}|${invoiceId}` → billed
  for (const o of over) {
    if (!o.poLineId || o.actual == null) continue;
    const k = `${o.poLineId}|${o.invoiceId ?? ''}`;
    overByLineInvoice.set(k, Math.max(overByLineInvoice.get(k) ?? 0, Number(o.actual)));
  }
  const billedBy = new Map<string, number>();
  for (const [k, v] of overByLineInvoice) {
    const line = k.split('|')[0]!;
    billedBy.set(line, (billedBy.get(line) ?? 0) + v);
  }

  // Invoices already matched against this receipt: what each billed per product,
  // in case a stale run lacks the QTY_OVER. Only lines in the ORDER's unit are
  // summed; a line in another unit (case vs unit, g vs kg) cannot be compared
  // here, so the order line is treated as billed in full — never re-ordered.
  const runs = await db
    .select({ invoiceId: matchRuns.invoiceId })
    .from(matchRuns)
    .where(and(eq(matchRuns.restaurantId, args.restaurantId), eq(matchRuns.grId, args.goodsReceiptId)));
  const invoiceIds = [...new Set(runs.map((r) => r.invoiceId).filter((x): x is string => !!x))];
  const billedByProductUnit = new Map<string, number>(); // `${productId}|${unit}` → Σ over invoices
  const productsWithOtherUnit = new Set<string>(); // `${productId}|${orderUnit}` billed in a different unit
  if (invoiceIds.length > 0) {
    const lines = await db
      .select({ productId: invoiceLines.productId, unit: invoiceLines.unit, qty: invoiceLines.qtyBilled })
      .from(invoiceLines)
      .where(and(inArray(invoiceLines.invoiceId, invoiceIds), isNotNull(invoiceLines.productId)));
    for (const r of lines) {
      const k = `${r.productId}|${r.unit}`;
      billedByProductUnit.set(k, (billedByProductUnit.get(k) ?? 0) + Number(r.qty));
    }
    for (const l of ordered) {
      if (!l.productId) continue;
      if (lines.some((r) => r.productId === l.productId && r.unit !== l.unit)) productsWithOtherUnit.add(`${l.productId}|${l.unit}`);
    }
  }
  const matched = invoiceIds.length > 0;

  return ordered.map((l) => {
    const qtyOrdered = Number(l.qtyOrdered);
    const key = l.productId ? `${l.productId}|${l.unit}` : null;
    const otherUnit = key ? productsWithOtherUnit.has(key) : false;
    const fromInvoice = key ? (billedByProductUnit.get(key) ?? 0) : 0;
    const billed = otherUnit ? qtyOrdered : Math.max(billedBy.get(l.id) ?? 0, fromInvoice);
    return {
      poLineId: l.id,
      productId: l.productId,
      description: l.rawDescription ?? '',
      name: l.name ?? '',
      nameEn: l.nameEn,
      unit: l.unit,
      qtyOrdered,
      qtyReceived: receivedBy.get(l.id)?.qty ?? 0,
      counted: receivedBy.get(l.id)?.counted ?? false,
      // null = no invoice yet; a matched receipt without a billed line billed nothing for it.
      qtyBilled: matched || billedBy.has(l.id) ? billed : null,
      unitPriceExpected: l.unitPriceExpected,
    };
  });
}
