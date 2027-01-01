import { sql } from '@restomatch/db';

/**
 * The number an order carries between the restaurant and its supplier, of the order the query names
 * `po`: the buyer's own, else the platform's. A `source_ref` with no platform is a key of this system
 * (a prepared draft, an order read out of a message): it is never shown to anyone. Null: the order has
 * no such number; one sent from here goes by `poRefOf` (supplierMessage.ts).
 */
export const supplierRefSql = (po = sql`"purchase_orders"`) =>
  sql<string | null>`COALESCE(NULLIF(btrim(${po}.customer_ref), ''), CASE WHEN ${po}.source_platform IS NOT NULL THEN NULLIF(btrim(${po}.source_ref), '') END)`;
