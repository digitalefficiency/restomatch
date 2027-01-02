import { and, eq, goodsReceipts, purchaseOrders, suppliers, type Database } from '@restomatch/db';
import { supplierOrderRefSql } from '../orders/supplierRef';

/** What the slip for the driver says of its order, beside the count itself. */
export interface DockSlipFacts {
  /** The order's number as the supplier knows it. Null: they were never given one, so no text names one. */
  poRef: string | null;
  supplierWhatsapp: string | null;
  /** Did this very person receive the delivery? Never who else did. */
  receivedByMe: boolean;
}

/**
 * The part of `receiving.dockSlip` that is known before the count: read together with the delivery's
 * page, so that at a back door with no signal the slip is built from it and from what was counted on
 * the phone. The same rows, for the same person; the procedure's own answer wins when it arrives.
 */
export async function dockSlipFacts(
  db: Database,
  who: { restaurantId: string; userId: string },
  poId: string,
): Promise<DockSlipFacts | null> {
  const [row] = await db
    .select({ poRef: supplierOrderRefSql(), supplierWhatsapp: suppliers.contactWhatsapp, receivedBy: goodsReceipts.receivedBy })
    .from(purchaseOrders)
    .leftJoin(suppliers, and(eq(suppliers.id, purchaseOrders.supplierId), eq(suppliers.restaurantId, who.restaurantId)))
    // At most one: an order has one receipt (goods_receipts_po_unique).
    .leftJoin(goodsReceipts, and(eq(goodsReceipts.poId, purchaseOrders.id), eq(goodsReceipts.restaurantId, who.restaurantId)))
    .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.restaurantId, who.restaurantId)))
    .limit(1);
  return row ? { poRef: row.poRef, supplierWhatsapp: row.supplierWhatsapp, receivedByMe: row.receivedBy === who.userId } : null;
}
