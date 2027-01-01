import { and, discrepancies, eq, invoices, matchRuns, sql, type Database, type UserRole } from '@restomatch/db';
import { notZeroShortTwin } from '@restomatch/charts';
import { discrepancyDecidableSql } from '../lifecycle/predicates';
import { managerArrivalSql, type HeldRoles } from './holders';
import { byRoutingOf } from './holding';

/**
 * INV-02, second round · the way from the present month of the invoices list to the gaps an earlier
 * month still holds. On the first days of a month the list opens on invoices with no gap, while
 * last month's wait for the viewer and the menu counts them; nothing on the screen led there.
 *
 * It counts what `invoices.list.open` of that month counts (`monthOpenOf`: the desk's row set, with
 * the viewer's own group from `byRoutingOf`, so a role nobody holds is the owner's), and a month is
 * cut as `monthInvoicesCte` cuts it. A count only and no ₪: nothing here reads a leak, so it is one
 * light statement beside the list's own.
 */
export interface EarlierMonth {
  /** The list's `monthOffset` of that month: -1 is the one before this. */
  monthOffset: number;
  /** The viewer's own open gaps there, as the month's own sentence counts them. */
  count: number;
}

/** `invoices.list` opens no older month than this one. */
const MONTHS_BACK = 24;

/** The newest month before the present one with a gap that is the viewer's own, or null. */
export async function earlierMonthOf(
  db: Database,
  session: { restaurantId: string; role: UserRole },
  { held, now, timeZone }: { held: HeldRoles; now: Date; timeZone: string },
): Promise<EarlierMonth | null> {
  const dated = sql`COALESCE(${invoices.invoiceDate}, ${invoices.createdAt})`;
  /** The first moment of the present month on the restaurant's clock, and its month in numbers. */
  const present = sql`date_trunc('month', ${now.toISOString()}::timestamptz AT TIME ZONE ${timeZone})`;
  const monthNo = (local: typeof present) => sql`(extract(year FROM ${local}) * 12 + extract(month FROM ${local}))`;
  const rows = await db
    .select({
      back: sql<number>`(${monthNo(present)} - ${monthNo(sql`(${dated} AT TIME ZONE ${timeZone})`)})::int`,
      routing: discrepancies.requiresRole,
      count: sql<number>`count(*)::int`,
      /** Of them, what the manager shares with the owner (`byRoutingOf` reads it for the manager alone). */
      shared: sql<number>`count(*) filter (where ${managerArrivalSql(sql`${discrepancies}`)})::int`,
    })
    .from(discrepancies)
    .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, session.restaurantId)))
    .innerJoin(invoices, and(eq(invoices.id, matchRuns.invoiceId), eq(invoices.restaurantId, session.restaurantId)))
    .where(
      and(
        eq(discrepancies.restaurantId, session.restaurantId),
        discrepancyDecidableSql(discrepancies.resolutionStatus),
        notZeroShortTwin(),
        sql`${dated} < ${present} AT TIME ZONE ${timeZone}`,
        sql`${dated} >= (${present} - make_interval(months => ${MONTHS_BACK}::int)) AT TIME ZONE ${timeZone}`,
      ),
    )
    .groupBy(sql`1`, sql`2`)
    .orderBy(sql`1`);

  for (const back of new Set(rows.map((r) => r.back))) {
    const month = rows.filter((r) => r.back === back).map((r) => ({ role: r.routing ?? ('unrouted' as const), count: r.count, actCount: session.role === 'manager' ? r.shared : 0, ils: null })); // only whose they are is read
    const own = byRoutingOf(month, session.role, held).find((g) => g.mine);
    if (own) return { monthOffset: -back, count: own.count };
  }
  return null;
}
