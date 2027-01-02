import { purchaseOrders, sql } from '@restomatch/db';
import { latestReceiptStatusSql } from '../lib/deliveryState';
import { addCalendarDaysInTz, startOfDayInTz } from '../lib/time';
import { changesHandledSql } from './changesHandled';
import { notWalkInSql } from '../receiving/walkInRules';

type SQL = ReturnType<typeof sql>;

/**
 * The orders list as a queue (W2-06 §5.6, orders-15): five views with live
 * counts, one definition shared by `orders.viewCounts` and `orders.list`, so a
 * tab's count always equals the rows it shows.
 *
 * - drafts: every unsent draft;
 * - late:   sent/confirmed, no completed receipt, expected before today;
 * - today:  the same, expected today (restaurant-local);
 * - week:   the same, expected from today through the next 7 days;
 * - action: drafts + late + changed by the supplier (what needs someone now). Changed =
 *   the order is still open and the supplier's latest answer is "with changes"; it
 *   leaves the view when someone marks the changes as handled, or when the goods arrive.
 */
export const ORDER_VIEWS = ['action', 'today', 'late', 'drafts', 'week'] as const;
export type OrderView = (typeof ORDER_VIEWS)[number];

export function orderViewConditions(restaurantId: string, tz: string, now: Date = new Date()): Record<OrderView, SQL> {
  const receipt = latestReceiptStatusSql(restaurantId);
  const dayStart = startOfDayInTz(now, tz);
  const tomorrow = addCalendarDaysInTz(dayStart, 1, tz);
  const weekEnd = addCalendarDaysInTz(dayStart, 8, tz);
  const open = sql`(${purchaseOrders.status} in ('sent','confirmed') and coalesce(${receipt}, 'pending') not in ('completed','partial'))`;
  const at = purchaseOrders.expectedDeliveryAt;
  // The outer id is spelled out, as in latestReceiptStatusSql: Drizzle leaves a column
  // unqualified in a single-table select (viewCounts), where it would bind to r.id.
  const answer = sql`(select r.status from supplier_responses r where r.po_id = "purchase_orders"."id"
    and r.restaurant_id = ${restaurantId} order by r.submitted_at desc limit 1)`;
  const changed = sql`(${open} and ${answer} = 'changes' and not ${changesHandledSql(restaurantId)})`;
  // A delivery that came without an order is not an order draft (receiving/walkInRules).
  const drafts = sql`(${purchaseOrders.status} = 'draft' and ${notWalkInSql()})`;
  const late = sql`(${open} and ${at} < ${dayStart.toISOString()}::timestamptz)`;
  return {
    drafts,
    late,
    today: sql`(${open} and ${at} >= ${dayStart.toISOString()}::timestamptz and ${at} < ${tomorrow.toISOString()}::timestamptz)`,
    week: sql`(${open} and ${at} >= ${dayStart.toISOString()}::timestamptz and ${at} < ${weekEnd.toISOString()}::timestamptz)`,
    action: sql`(${drafts} or ${late} or ${changed})`,
  };
}
