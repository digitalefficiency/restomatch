import { sql, type Database } from '@restomatch/db';

/**
 * AU-22 · the two reads of "הכנה לפגישה עם הספק" that no other chart has: the prices
 * that were paid to one supplier, and how many ordered lines came in full. Read only,
 * scoped to the restaurant, and dated by its own calendar days ([from, to] inclusive).
 * The leak and the spend are NOT read here: they come from `leak-views.ts`.
 */
export interface SupplierPeriod {
  supplierId: string;
  /** 'YYYY-MM-DD', the restaurant's calendar, inclusive. */
  from: string;
  to: string;
}

export interface SupplierPricePoint {
  productId: string;
  name: string;
  nameEn: string | null;
  category: string | null;
  /** The product's default unit: `price_history` is stored per that unit. */
  unit: string | null;
  /** The restaurant-local day of the invoice. */
  day: string;
  at: Date;
  /** Shekels before VAT, 4 decimals. */
  price: number;
  qty: number | null;
}

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));

const tzCte = (restaurantId: string) => sql`r AS (SELECT COALESCE(timezone, 'Asia/Jerusalem') AS tz FROM restaurants WHERE id = ${restaurantId})`;
const inPeriod = (column: ReturnType<typeof sql>, p: SupplierPeriod) =>
  sql`${column} >= (${p.from}::date::timestamp AT TIME ZONE r.tz) AND ${column} < ((${p.to}::date + 1)::timestamp AT TIME ZONE r.tz)`;

/** Every price paid to the supplier in the period, oldest first. */
export async function computeSupplierPrices(db: Database, restaurantId: string, p: SupplierPeriod): Promise<SupplierPricePoint[]> {
  const res = await db.execute(sql`
    WITH ${tzCte(restaurantId)}
    SELECT ph.product_id, pr.canonical_name, pr.name_en, pr.category, pr.default_unit,
           to_char(ph.observed_at AT TIME ZONE r.tz, 'YYYY-MM-DD') AS day, ph.observed_at, ph.unit_price, ph.qty
    FROM price_history ph
    CROSS JOIN r
    JOIN products pr ON pr.id = ph.product_id AND pr.restaurant_id = ${restaurantId}
    WHERE ph.restaurant_id = ${restaurantId} AND ph.supplier_id = ${p.supplierId}
      AND ph.unit_price > 0 AND ${inPeriod(sql`ph.observed_at`, p)}
    ORDER BY ph.observed_at, ph.id
  `);
  return rowsOf(res).map((r) => ({
    productId: String(r.product_id),
    name: String(r.canonical_name),
    nameEn: (r.name_en as string | null) ?? null,
    category: (r.category as string | null) ?? null,
    unit: (r.default_unit as string | null) ?? null,
    day: String(r.day),
    at: r.observed_at instanceof Date ? r.observed_at : new Date(String(r.observed_at)),
    price: Number(r.unit_price),
    qty: r.qty == null ? null : Number(r.qty),
  }));
}

/**
 * Ordered lines that were counted at the dock, and how many of them came in full: received
 * less sent back, is what was ordered, or under it by no more than `qtyPercent`, the
 * restaurant's own tolerance (as the engine says it: 9.86 kg of 10 is the order). There is one
 * receipt per order. A line nobody counted is unknown and stays out; an order opened at the
 * dock is its own delivery, so it says nothing about the supplier.
 *
 * `counted` is the caller's rule for a counted line, on the alias `gl`: the API passes the
 * one the match uses, `countedLineSql('gl')`. Goods that never came are 0 received with the
 * reason `missing`, so quantities alone would leave the worst lines out.
 */
export async function computeSupplierDeliveries(
  db: Database,
  restaurantId: string,
  p: SupplierPeriod,
  counted: ReturnType<typeof sql>,
  qtyPercent: number,
): Promise<{ lines: number; full: number }> {
  const res = await db.execute(sql`
    WITH ${tzCte(restaurantId)},
    l AS (
      SELECT pl.id, pl.qty_ordered AS ordered, SUM(gl.qty_received - COALESCE(gl.qty_rejected, 0)) AS kept
      FROM goods_receipts gr
      CROSS JOIN r
      JOIN purchase_orders po ON po.id = gr.po_id AND po.restaurant_id = ${restaurantId}
      JOIN po_lines pl ON pl.po_id = po.id
      JOIN gr_lines gl ON gl.gr_id = gr.id AND gl.po_line_id = pl.id
      WHERE gr.restaurant_id = ${restaurantId} AND po.supplier_id = ${p.supplierId} AND po.kind = 'standard'
        AND gr.status <> 'pending' AND ${inPeriod(sql`gr.received_at`, p)} AND pl.qty_ordered > 0
        AND ${counted}
      GROUP BY pl.id
    )
    SELECT COUNT(*) AS lines, COUNT(*) FILTER (WHERE ordered - kept <= ordered * ${qtyPercent}::numeric) AS complete FROM l
  `);
  const r = rowsOf(res)[0] ?? {};
  return { lines: Number(r.lines ?? 0), full: Number(r.complete ?? 0) };
}
