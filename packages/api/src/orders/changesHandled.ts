import { TRPCError } from '@trpc/server';
import { sql, type Database } from '@restomatch/db';
import { recordAudit } from '../audit';
import { latestReceiptStatusSql } from '../lib/deliveryState';
import { lockPo } from './manualSend';

/**
 * "טופל" on an order the supplier changed (owner decision, UNSLOP-05): someone settled the
 * change with the supplier, so the order leaves "needs action" before the goods arrive.
 *
 * The mark lives in the append-only audit log, like `order.sent_manually`: the latest of the
 * two actions below decides, and the row says who and when. A supplier answers an order once
 * (UNIQUE po_id on supplier_responses), so a mark can never hide a newer answer.
 */
const HANDLED = 'order.supplier_changes_handled';
const REOPENED = 'order.supplier_changes_reopened';

type SQL = ReturnType<typeof sql>;

/** Newest mark first. The order id is passed as SQL, so the same text serves a list and one order. */
const marks = (restaurantId: string, poId: SQL): SQL => sql`from audit_log a
  where a.entity_type = 'purchase_order' and a.entity_id = ${poId} and a.restaurant_id = ${restaurantId}
    and a.action in (${HANDLED}, ${REOPENED})
  order by a.at desc limit 1`;

/** True when the changes are marked as handled. For queries over purchase_orders. */
export function changesHandledSql(restaurantId: string): SQL {
  return sql`coalesce((select a.action = ${HANDLED} ${marks(restaurantId, sql`"purchase_orders"."id"`)}), false)`;
}

/** Who marked the changes of one order as handled, and when; null when they are not marked. */
export async function readChangesHandled(
  db: Database,
  restaurantId: string,
  poId: string,
): Promise<{ at: Date; by: string | null } | null> {
  const [row] = (await db.execute(
    sql`select a.action, a.at, (select coalesce(u.name, u.email) from users u where u.id = a.user_id) as by
      ${marks(restaurantId, sql`${poId}::uuid`)}`,
  )) as unknown as Array<{ action: string; at: Date | string; by: string | null }>;
  return row?.action === HANDLED ? { at: new Date(row.at), by: row.by } : null;
}

/** Mark or unmark. Only an open order with changes from the supplier has something to handle. */
export async function setChangesHandled(
  db: Database,
  args: { restaurantId: string; userId: string; poId: string; handled: boolean },
): Promise<{ handled: boolean }> {
  const { restaurantId, userId, poId, handled } = args;
  const po = await lockPo(db, restaurantId, poId);
  if (!po) throw new TRPCError({ code: 'NOT_FOUND', message: 'purchase order not found' });
  const [state] = (await db.execute(
    sql`select ${latestReceiptStatusSql(restaurantId)} as receipt,
        exists (select 1 from supplier_responses r where r.po_id = ${poId} and r.restaurant_id = ${restaurantId}
          and r.status = 'changes') as changed
      from purchase_orders where id = ${poId} and restaurant_id = ${restaurantId}`,
  )) as unknown as Array<{ receipt: string | null; changed: boolean }>;
  const open =
    (po.status === 'sent' || po.status === 'confirmed') && state?.receipt !== 'completed' && state?.receipt !== 'partial';
  if (!open || !state?.changed) {
    throw new TRPCError({ code: 'CONFLICT', message: 'ORDER_NO_OPEN_CHANGES: אין בהזמנה שינויים פתוחים של הספק' });
  }
  const current = (await readChangesHandled(db, restaurantId, poId)) !== null;
  if (current !== handled) {
    await recordAudit(db, {
      restaurantId,
      userId,
      action: handled ? HANDLED : REOPENED,
      entityType: 'purchase_order',
      entityId: poId,
      // The clock under the row lock, not the transaction's start: two quick taps keep their order.
      at: sql`clock_timestamp()`,
    });
  }
  return { handled };
}
