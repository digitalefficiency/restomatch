import { resolveApprovalThresholds } from '../approvals/engine';
import { numericToAgorot } from '../integrations/accounting/common';
import { sql } from '@restomatch/db';

/**
 * Goods that arrived with no order (owner decision 21). The delivery is a `walk_in`
 * order plus its receipt: a draft until the owner or management says it was ordered,
 * `closed` once they did, `cancelled` when they said it was not.
 *
 * This file holds the rules every reader shares. It imports no reader.
 */

type SqlFragment = ReturnType<typeof sql>;

/** The internal key of the order row. Never an order number: no screen, letter, file or mail prints it. */
export const walkInRef = (receiptId: string) => `walk_in:${receiptId}`;

const IDENT = /^[a-z_][a-z0-9_]*$/i;
const t = (alias: string): SqlFragment => {
  if (!IDENT.test(alias)) throw new Error(`walkInRules: bad SQL alias ${JSON.stringify(alias)}`);
  return sql.raw(`"${alias}"`);
};

/** `<po>` is not a delivery without an order: what a list of ORDERS (drafts, reminders, prepared drafts) may show. */
export const notWalkInSql = (po = 'purchase_orders'): SqlFragment => sql`${t(po)}."kind" <> 'walk_in'`;

/**
 * A reader of receipts may count `<po>`: a regular order, or a delivery without an order that
 * was confirmed. Until then it changes no money, no stock and no document list.
 */
export const receiptCountsSql = (po = 'purchase_orders'): SqlFragment =>
  sql`(${t(po)}."kind" <> 'walk_in' OR ${t(po)}."status" NOT IN ('draft', 'cancelled'))`;

/**
 * The owner confirmed the delivery behind `<po>` (the last answer on its receipt decides).
 * An undo writes back the role whose confirmation still stands, or none.
 */
export const ownerConfirmedSql = (po = 'purchase_orders'): SqlFragment => sql`EXISTS (
  SELECT 1 FROM goods_receipts wg
   WHERE wg.po_id = ${t(po)}."id" AND wg.restaurant_id = ${t(po)}."restaurant_id"
     AND (SELECT wa.after ->> 'role' FROM audit_log wa
           WHERE wa.entity_type = 'goods_receipt' AND wa.entity_id = wg.id AND wa.restaurant_id = wg.restaurant_id
             AND wa.action IN ('receipt.walk_in_confirmed', 'receipt.walk_in_undone')
           ORDER BY wa.at DESC, wa.id DESC LIMIT 1) = 'owner')`;

/** The sum from which an invoice with no order is the owner's alone (settings `largeInvoiceWithoutPo`). */
export function ownerLimitOf(settings: { approvalThresholds?: unknown } | null | undefined): number {
  return resolveApprovalThresholds(settings?.approvalThresholds as never).largeInvoiceWithoutPo;
}

/** The engine's own comparison (`large-invoice-without-po`): agorot, the limit itself included. */
export function atOwnerLimit(
  settings: { approvalThresholds?: unknown } | null | undefined,
  totalInclVat: string | number | null | undefined,
): boolean {
  if (totalInclVat == null) return false;
  return (numericToAgorot(String(totalInclVat)) ?? 0) >= Math.round(ownerLimitOf(settings) * 100);
}
