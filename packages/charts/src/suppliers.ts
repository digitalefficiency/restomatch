import {
  and,
  count,
  discrepancies,
  eq,
  gte,
  inArray,
  invoices,
  matchRuns,
  sql,
  suppliers,
  type Database,
} from '@restomatch/db';
import { LEAK_FILTER } from './leak-views';

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));

export interface SupplierScorecard {
  supplierId: string;
  supplierName: string;
  /** English display name (0028) — null when not translated yet. */
  supplierNameEn: string | null;
  matchRunsCount: number;
  cleanMatchPct: number;
  avgPriceDeltaPct: number;
  duplicateInvoicesCount: number;
  trend: 'up' | 'down' | 'flat';
}

export interface ComputeSupplierScorecardsOptions {
  /** Look back this many days when computing aggregates. Default 90. */
  windowDays?: number;
}

export async function computeSupplierScorecards(
  db: Database,
  restaurantId: string,
  options: ComputeSupplierScorecardsOptions = {},
): Promise<SupplierScorecard[]> {
  const windowDays = options.windowDays ?? 90;
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

  const supplierRows = await db
    .select({ id: suppliers.id, name: suppliers.name, nameEn: suppliers.nameEn })
    .from(suppliers)
    .where(eq(suppliers.restaurantId, restaurantId));

  const half = new Date(Date.now() - (windowDays / 2) * 24 * 60 * 60 * 1000);

  // Match runs in the window, and in its second half — clean vs total
  const clean = sql`${matchRuns.overallStatus} = 'clean'`;
  const recent = sql`${matchRuns.runAt} >= ${half.toISOString()}::timestamptz`;
  const runs = await db
    .select({
      supplierId: invoices.supplierId,
      total: count(matchRuns.id),
      clean: sql<string>`COUNT(*) FILTER (WHERE ${clean})`,
      recentTotal: sql<string>`COUNT(*) FILTER (WHERE ${recent})`,
      recentClean: sql<string>`COUNT(*) FILTER (WHERE ${recent} AND ${clean})`,
    })
    .from(matchRuns)
    .innerJoin(invoices, eq(invoices.id, matchRuns.invoiceId))
    .where(and(eq(matchRuns.restaurantId, restaurantId), gte(matchRuns.runAt, since)))
    .groupBy(invoices.supplierId);

  // Avg price delta % from PRICE_HIGHER discrepancies for each supplier's invoices
  const prices = await db
    .select({
      supplierId: invoices.supplierId,
      avgDelta: sql<string>`COALESCE(AVG(
          CASE
            WHEN ${discrepancies.expectedValue} > 0
            THEN (${discrepancies.actualValue} - ${discrepancies.expectedValue}) / ${discrepancies.expectedValue}
            ELSE 0
          END
        ), 0)`.as('avg_delta'),
    })
    .from(discrepancies)
    .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
    .innerJoin(invoices, eq(invoices.id, matchRuns.invoiceId))
    .where(
      and(
        eq(discrepancies.restaurantId, restaurantId),
        inArray(discrepancies.type, ['PRICE_HIGHER', 'PRICE_LOWER']),
        gte(discrepancies.createdAt, since),
      ),
    )
    .groupBy(invoices.supplierId);

  // Duplicate invoices: the findings the leak counts (LEAK_FILTER), so one the
  // bookkeeper rejected as "not a duplicate" is not held against the supplier.
  const duplicates = rowsOf(
    await db.execute(sql`
        SELECT i.supplier_id, COUNT(*) AS c
        FROM discrepancies d
        JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
        JOIN invoices i ON i.id = mr.invoice_id AND i.restaurant_id = ${restaurantId}
        WHERE d.restaurant_id = ${restaurantId}
          AND d.type = 'DUPLICATE_INVOICE'
          AND ${LEAK_FILTER}
          AND d.created_at >= ${since.toISOString()}::timestamptz
        GROUP BY i.supplier_id
      `),
  );

  const runsOf = new Map(runs.map((r) => [r.supplierId, r]));
  const priceOf = new Map(prices.map((r) => [r.supplierId, r]));
  const duplicatesOf = new Map(duplicates.map((r) => [r.supplier_id as string | null, r]));

  const scorecards = supplierRows.map((s): SupplierScorecard => {
    const r = runsOf.get(s.id);
    const total = Number(r?.total ?? 0);
    const cleanMatchPct = total === 0 ? 0 : Math.round((Number(r!.clean) / total) * 1000) / 10;

    // Trend: compare second-half-window vs first-half-window cleanPct
    const recentTotal = Number(r?.recentTotal ?? 0);
    const recentPct = recentTotal === 0 ? cleanMatchPct : (Number(r!.recentClean) / recentTotal) * 100;
    const trend: 'up' | 'down' | 'flat' =
      recentPct - cleanMatchPct > 3 ? 'up' : recentPct - cleanMatchPct < -3 ? 'down' : 'flat';

    return {
      supplierId: s.id,
      supplierName: s.name,
      supplierNameEn: s.nameEn ?? null,
      matchRunsCount: total,
      cleanMatchPct,
      avgPriceDeltaPct: Number(priceOf.get(s.id)?.avgDelta ?? 0),
      duplicateInvoicesCount: Number(duplicatesOf.get(s.id)?.c ?? 0),
      trend,
    };
  });

  scorecards.sort((a, b) => b.matchRunsCount - a.matchRunsCount);
  return scorecards;
}
