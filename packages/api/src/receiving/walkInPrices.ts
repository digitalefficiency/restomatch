import { sql, type Database } from '@restomatch/db';
import type { ExpectedPriceSource } from '../orders/expectedPrice';

/** Where the expected price of a line came from; null: no price was known when the delivery was confirmed. */
export type WalkInPriceSource = ExpectedPriceSource | null;

const isSource = (v: unknown): v is ExpectedPriceSource => v === 'contract' || v === 'last_po' || v === 'list';

/**
 * The source of the expected price of each line of a delivery that came without an order
 * (order line id → source), as the confirmation recorded it. `po_lines` has no column for it, so
 * the audit row of the confirmation that stands now is the one record. A line of a regular
 * order, of a delivery nobody confirmed, or of another restaurant has no entry.
 */
export async function walkInPriceSources(
  db: Database,
  restaurantId: string,
  poLineIds: readonly string[],
): Promise<Map<string, WalkInPriceSource>> {
  const out = new Map<string, WalkInPriceSource>();
  const ids = [...new Set(poLineIds)];
  if (ids.length === 0) return out;
  const rows = (await db.execute(sql`
    SELECT pl.id AS line_id,
           (SELECT a.after -> 'prices' FROM audit_log a
             WHERE a.entity_type = 'goods_receipt' AND a.entity_id = gr.id AND a.restaurant_id = gr.restaurant_id
               AND a.action = 'receipt.walk_in_confirmed'
             ORDER BY a.at DESC, a.id DESC LIMIT 1) AS prices
      FROM po_lines pl
      JOIN purchase_orders po ON po.id = pl.po_id AND po.restaurant_id = ${restaurantId}::uuid
      JOIN goods_receipts gr ON gr.po_id = po.id AND gr.restaurant_id = po.restaurant_id
     WHERE pl.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
       AND po.kind = 'walk_in' AND po.status NOT IN ('draft', 'cancelled')
  `)) as unknown as Array<{ line_id: string; prices: unknown }>;
  for (const r of rows) {
    if (!Array.isArray(r.prices)) continue;
    const own = (r.prices as Array<{ lineId?: unknown; source?: unknown }>).find((p) => p?.lineId === r.line_id);
    if (own) out.set(r.line_id, isSource(own.source) ? own.source : null);
  }
  return out;
}
