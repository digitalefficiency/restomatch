import { LEAK_FILTER } from '@restomatch/charts';
import { sql, type Database } from '@restomatch/db';
import { discrepancyDecidableSql } from '../lifecycle/predicates';

/**
 * The evening's "found today" ₪ (money review G; moved here from endOfDayReport.ts so the job and
 * the preview read one function), per invoice then summed, each invoice capped at its total incl.
 * VAT like the hero:
 *  • open credits — the claimable rule on findings still open/escalated: warn/block,
 *    a leak type (LEAK_FILTER; every never-claimable type is outside it, so a
 *    MISSING_ON_INVOICE or an under-charge is never "money to get back"), |Δ| > 0;
 *  • caught today — the hero's LEAK_FILTER on today's findings, same cap.
 * An info line never counts.
 */
export async function endOfDayFigures(
  db: Database,
  restaurantId: string,
  startToday: Date,
  /** End of the report day (exclusive). Bounds "caught today" for a catch-up run after midnight. */
  endOfDay?: Date,
): Promise<{ openCount: number; openIls: number; todayCount: number; todayIls: number; todayTypes: string[] }> {
  const agg = async (where: ReturnType<typeof sql>) => {
    const res = await db.execute(sql`
      SELECT COALESCE(SUM(x.n), 0)::int AS cnt, COALESCE(SUM(x.capped), 0) AS total, string_agg(x.types, ',') AS types
      FROM (
        SELECT COUNT(*) AS n,
               string_agg(DISTINCT d.type::text, ',') AS types,
               LEAST(SUM(ABS(d.delta_amount)), GREATEST(COALESCE(i.total_incl_vat, SUM(ABS(d.delta_amount))), 0)) AS capped
        FROM discrepancies d
        JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
        LEFT JOIN invoices i ON i.id = mr.invoice_id AND i.restaurant_id = ${restaurantId}
        WHERE d.restaurant_id = ${restaurantId}
          AND ${LEAK_FILTER}
          AND ABS(d.delta_amount) > 0
          AND ${where}
        GROUP BY mr.invoice_id, i.total_incl_vat
      ) x
    `);
    const rows = (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as Array<Record<string, unknown>>;
    return {
      cnt: Number(rows[0]?.cnt ?? 0),
      total: Math.round(Number(rows[0]?.total ?? 0) * 100) / 100,
      types: [...new Set(String(rows[0]?.types ?? '').split(',').filter(Boolean))],
    };
  };
  const open = await agg(discrepancyDecidableSql(sql`d.resolution_status`));
  const today = await agg(
    endOfDay
      ? sql`d.created_at >= ${startToday.toISOString()}::timestamptz AND d.created_at < ${endOfDay.toISOString()}::timestamptz`
      : sql`d.created_at >= ${startToday.toISOString()}::timestamptz`,
  );
  return { openCount: open.cnt, openIls: open.total, todayCount: today.cnt, todayIls: today.total, todayTypes: today.types };
}
