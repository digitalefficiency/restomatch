import { sql } from '@restomatch/db';
import { SKIPPED_NO_PROVIDER } from '../notifications/delivery';

const ORDERS = sql`"purchase_orders"`;

/**
 * The number an order carries between the restaurant and its supplier, of the order the query names
 * `po`: the buyer's own, else the platform's. A `source_ref` with no platform is a key of this system
 * (a prepared draft, an order read out of a message): it is never shown to anyone. Null: the order has
 * no such number. What a supplier reads goes by `supplierOrderRefSql`.
 */
export const supplierRefSql = (po = ORDERS) =>
  sql<string | null>`COALESCE(NULLIF(btrim(${po}.customer_ref), ''), CASE WHEN ${po}.source_platform IS NOT NULL THEN NULLIF(btrim(${po}.source_ref), '') END)`;

/**
 * Did this order reach its supplier from here? Our order message went out, or a person sent the order
 * from their own WhatsApp (no message row): the orders list's own rule (`orders.list` sendState). Not an
 * order only recorded here, not a message that waits or failed, not an order imported from a platform.
 */
const sentFromHereSql = (po = ORDERS) => sql`(${po}.status <> 'draft' AND ${po}.sent_at IS NOT NULL AND ${po}.sent_channel IS NOT NULL
  AND COALESCE((SELECT o.status = 'sent' FROM notifications_outbox o
    WHERE o.restaurant_id = ${po}.restaurant_id AND o.dedupe_key = 'po:' || ${po}.id::text || ':placed'
    ORDER BY o.created_at DESC LIMIT 1), true))`;

/**
 * The number the SUPPLIER knows the order by: `supplierRefSql`, else the one printed on the order that
 * left from here (`poRefOf`, supplierMessage.ts). Null: they were never given a number, so no text may name one.
 */
export const supplierOrderRefSql = (po = ORDERS) =>
  sql<string | null>`COALESCE(${supplierRefSql(po)}, CASE WHEN ${sentFromHereSql(po)} THEN upper(left(replace(${po}.id::text, '-', ''), 8)) END)`;

/** Our order message failed for good, so the order page says "not sent to the supplier" (`sendStateOf`'s `failed` and `skipped`). */
export const orderNeverLeftSql = (po = ORDERS) => sql<boolean>`EXISTS (SELECT 1 FROM notifications_outbox o
  WHERE o.restaurant_id = ${po}.restaurant_id AND o.dedupe_key = 'po:' || ${po}.id::text || ':placed'
    AND o.status <> 'sent' AND (o.status IN ('failed', 'cancelled') OR o.last_error = ${SKIPPED_NO_PROVIDER}))`;

/** The day the supplier got the order from here; null when it did not leave from here (`sent_at` is then the day somebody recorded it). */
export const supplierOrderDaySql = (po = ORDERS) => sql`CASE WHEN ${sentFromHereSql(po)} THEN ${po}.sent_at END`;
