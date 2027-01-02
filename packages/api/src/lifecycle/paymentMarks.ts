import { sql, type Database } from '@restomatch/db';
import { rowsOf } from './capabilities';

/**
 * How an invoice came to be paid: its last move into `paid`, as the audit row of that move recorded
 * it. `from` is the status it left, and the only one an undo may put back: a payable invoice can be
 * `parsed` (a consolidated invoice a person released), `matched`, `disputed` or `approved`, and a
 * wrong target would lock it against checks or change what its release was given for.
 */
export interface PaymentMark {
  invoiceId: string;
  from: string;
  userId: string | null;
  /** When it was recorded (never the day of the payment). */
  at: Date;
  payload: Record<string, unknown>;
}

/** The standing mark of each invoice; an invoice whose payment left no record is absent. */
export async function paymentMarks(db: Pick<Database, 'execute'>, restaurantId: string, invoiceIds: readonly string[]): Promise<Map<string, PaymentMark>> {
  const out = new Map<string, PaymentMark>();
  const ids = [...new Set(invoiceIds)];
  if (ids.length === 0) return out;
  const res = await db.execute(sql`
    SELECT DISTINCT ON (a.entity_id) a.entity_id, a.action, a.user_id, a.at, a.before ->> 'status' AS was, a.after -> 'payload' AS payload
    FROM audit_log a
    WHERE a.restaurant_id = ${restaurantId}::uuid AND a.entity_type = 'invoice'
      AND a.entity_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
      AND a.action IN ('invoice.marked_paid', 'invoice.external_sync', 'invoice.unmarked_paid')
    ORDER BY a.entity_id, a.at DESC, a.id DESC
  `);
  for (const r of rowsOf(res)) {
    // The last word was an undo: nothing stands.
    if (r.action === 'invoice.unmarked_paid' || typeof r.was !== 'string') continue;
    out.set(String(r.entity_id), {
      invoiceId: String(r.entity_id),
      from: r.was,
      userId: r.user_id == null ? null : String(r.user_id),
      at: r.at instanceof Date ? r.at : new Date(String(r.at)),
      payload: (r.payload && typeof r.payload === 'object' ? r.payload : {}) as Record<string, unknown>,
    });
  }
  return out;
}
