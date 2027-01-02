import { expectedSourceOf } from '@restomatch/charts';
import { sql, type Database } from '@restomatch/db';
import { contractInForce, contractPriceInUnit, indexContracts } from '../contracts/core';
import { loadContractsInForce } from '../contracts/load';
import { decimalToScaled } from '../orders/document/build';
import { ilsFromAgorot } from '../orders/document/format';

/**
 * What the billed price of a PRICE_HIGHER gap was compared with, in words the supplier can check. The
 * letter and the reply page ask here, so they never name an order or an agreement that is not there:
 *  - `order`: the order's own price, and the supplier's copy of the order showed it;
 *  - `agreed`: the contract price in force on the invoice's day, or on the day the goods came, unless the
 *    restaurant locked it by itself (the last price billed, which nobody put to the supplier);
 *  - `usual`: this supplier's own prices of the last 90 days (the p90 rule);
 *  - `ours`: any other price in the restaurant's books (an order that carried no prices, a locked or a last price, the price list).
 */
export type LetterPriceBasis = 'order' | 'agreed' | 'usual' | 'ours';

interface PriceRow {
  id: string;
  supplier_id: string | null;
  product_id: string | null;
  tolerance_used: string | null;
  expected: string | null;
  order_price: string | null;
  order_unit: string | null;
  platform: boolean;
  answered: boolean;
  message: string | null;
  days: string | null;
}

/** NUMERIC(12,4) as an integer, so two prices compare exactly. */
const units4 = (v: string | null) => decimalToScaled(v, 4);

/**
 * Did the supplier see this price on the order? An order that came from a platform already sent carries
 * the platform's own price (one that came in as a draft was edited and recorded here, and its price may
 * be ours); the confirmation page always shows prices, so an answer there saw it; our message says it or
 * does not. An order sent by hand leaves no copy: nobody can tell, so no.
 */
function shownOnOrder(r: PriceRow): boolean {
  if (r.platform || r.answered) return true;
  const price = decimalToScaled(r.order_price, 2);
  return r.message !== null && price !== null && r.message.includes(`× ${ilsFromAgorot(price)}`);
}

/** The basis of each PRICE_HIGHER gap among `discrepancyIds`; the others have no entry. At most two reads. */
export async function priceBasesOf(db: Database, restaurantId: string, discrepancyIds: readonly string[]): Promise<Map<string, LetterPriceBasis>> {
  const out = new Map<string, LetterPriceBasis>();
  if (discrepancyIds.length === 0) return out;
  const res = await db.execute(sql`
    SELECT d.id, i.supplier_id, d.product_id, d.tolerance_used, d.expected_value::text AS expected,
           pl.unit_price_expected::text AS order_price, pl.unit AS order_unit,
           (po.source_platform IS NOT NULL AND po.sent_at IS NULL) AS platform,
           EXISTS (SELECT 1 FROM supplier_responses a WHERE a.po_id = po.id AND a.restaurant_id = ${restaurantId}) AS answered,
           (SELECT o.body FROM notifications_outbox o
             WHERE o.restaurant_id = ${restaurantId} AND o.dedupe_key = 'po:' || po.id::text || ':placed' AND o.status = 'sent'
             ORDER BY o.created_at DESC LIMIT 1) AS message,
           -- The engine holds a line against the contract of the invoice's day; a month invoice, of the day the goods came.
           (SELECT string_agg(DISTINCT to_char(t.at AT TIME ZONE COALESCE(r.timezone, 'Asia/Jerusalem'), 'YYYY-MM-DD'), ',') FROM (
              SELECT COALESCE(i.invoice_date, i.created_at) AS at
              UNION ALL
              SELECT gr.received_at FROM gr_lines gl
              JOIN goods_receipts gr ON gr.id = gl.gr_id AND gr.restaurant_id = ${restaurantId}
              WHERE gl.po_line_id = pl.id
            ) t WHERE t.at IS NOT NULL) AS days
    FROM discrepancies d
    JOIN restaurants r ON r.id = d.restaurant_id
    LEFT JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
    LEFT JOIN invoices i ON i.id = mr.invoice_id AND i.restaurant_id = ${restaurantId}
    LEFT JOIN (po_lines pl JOIN purchase_orders po ON po.id = pl.po_id AND po.restaurant_id = ${restaurantId}) ON pl.id = d.po_line_id
    WHERE d.restaurant_id = ${restaurantId} AND d.type = 'PRICE_HIGHER'
      AND d.id IN (${sql.join(discrepancyIds.map((id) => sql`${id}::uuid`), sql`, `)})
  `);
  const rows = (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as PriceRow[];
  const open: PriceRow[] = [];
  for (const r of rows) {
    if (expectedSourceOf('PRICE_HIGHER', r.tolerance_used) === 'p90') out.set(r.id, 'usual');
    else if (r.order_price !== null && units4(r.order_price) === units4(r.expected) && shownOnOrder(r)) out.set(r.id, 'order');
    else open.push(r);
  }
  const held = open.filter((r) => r.supplier_id && r.product_id && r.order_unit && r.days);
  const days = held.flatMap((r) => r.days!.split(',')).sort();
  const contracts = indexContracts(
    await loadContractsInForce(
      db,
      restaurantId,
      [...new Set(held.map((r) => r.supplier_id!))],
      [...new Set(held.map((r) => r.product_id!))],
      days[0] ?? '',
      days.at(-1) ?? '',
    ),
  );
  for (const r of open) {
    const agreed = (r.days ?? '').split(',').some((day) => {
      const contract = contractInForce(contracts.get(`${r.supplier_id}:${r.product_id}`) ?? [], day);
      const price = contract && !contract.locked && r.order_unit ? contractPriceInUnit(contract, r.order_unit) : null;
      return price !== null && Math.round(price * 10_000) === units4(r.expected);
    });
    out.set(r.id, agreed ? 'agreed' : 'ours');
  }
  return out;
}
