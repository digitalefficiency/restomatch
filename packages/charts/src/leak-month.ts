import { sql, type Database } from '@restomatch/db';
import type { LeakHero } from './leak-hero';
import type { LeakPartition } from './leak-ledger';
import type { LeakReport } from './leak-report';
import { computeLeakSummary, computeLeakTrend, type LeakTrendPoint, type ViewCompare, type ViewSpec } from './leak-views';

/**
 * A closed month keeps its numbers.
 *
 * A month closes once, on LEAK_CLOSE_DAY of the next month (restaurant time zone): the job
 * leak-month-close writes one `leak_month_snapshots` row with everything the report's first part
 * shows together. From then on `readClosedLeakMonth` is the ONE place that says what the month's
 * number is: computeLeakHero, computeLeakReportWithPartition, readLeakSummary and readLeakTrend all
 * ask it first, so no screen, file or answer can compute a closed month again. What changes later is
 * a dated row of `leak_month_corrections` beside the number, never a new number.
 *
 * What closes is the gaps of the month: not its purchases, and not the bookkeeping.
 */

/**
 * The day of the next month on which a month closes, at 00:00 in the restaurant's time zone: after the
 * list of missing documents (the 8th), so that what arrives in the first days is in the number. The
 * report goes out that morning: cron.ts, the automations registry and the words name the day too, and
 * their tests fail until they follow this line.
 */
export const LEAK_CLOSE_DAY = 10;
export const LEAK_CLOSE_SCHEMA = 'leak-month-close/v1';

/** What happened to a closed month afterwards: a code, the words are the screen's. */
export const LEAK_CORRECTION_CODES = ['late_invoice', 'decision_changed', 'rechecked', 'date_moved', 'deleted'] as const;
export type LeakCorrectionCode = (typeof LEAK_CORRECTION_CODES)[number];

/** Leak by discrepancy type after the per-invoice cap (computeCappedIssues): Σ = the month's leak. */
export interface LeakIssueRow {
  type: string;
  count: number;
  amountAgorot: number;
}

/** An invoice of the month as it was at the closing: the base every later correction is measured from. */
export interface ClosedInvoice {
  agorot: number;
  supplier: string | null;
  supplierEn: string | null;
  number: string | null;
}

/** `leak_month_snapshots.payload`. */
export interface LeakMonthPayload {
  schema: typeof LEAK_CLOSE_SCHEMA;
  timezone: string;
  report: LeakReport;
  partition: LeakPartition;
  issues: LeakIssueRow[];
  /** Every invoice of the month, a clean one too: what is absent here arrived or moved in later. */
  invoices: Record<string, ClosedInvoice>;
}

export interface ClosedLeakMonth extends Pick<LeakMonthPayload, 'report' | 'partition' | 'issues'> {
  snapshotId: string;
  /** 'YYYY-MM'. */
  month: string;
  closedAt: string;
  leakAgorot: number;
}

type SQL = ReturnType<typeof sql>;
type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));
const iso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();
const str = (v: unknown): string | null => (v == null ? null : String(v));

const tzOf = (restaurantId: string): SQL =>
  sql`(SELECT COALESCE(timezone, 'Asia/Jerusalem') FROM restaurants WHERE id = ${restaurantId})`;

/** The 00:00 at which `month` (a date, its first day) closes. */
export const closingInstantSql = (month: SQL, tz: SQL): SQL =>
  sql`(((${month} + interval '1 month')::date + ${LEAK_CLOSE_DAY - 1}::int)::timestamp AT TIME ZONE ${tz})`;

/** 00:00 on the 1st of the next month: when `month` has ended. */
const monthEndSql = (month: SQL, tz: SQL): SQL => sql`((${month} + interval '1 month')::timestamp AT TIME ZONE ${tz})`;

/**
 * Did the restaurant already work here during `month`: did its first document come in before the month
 * ended? THE rule of which months ever close: a month loaded afterwards may be half loaded.
 */
export const workedInMonthSql = (restaurantId: string, month: SQL, tz: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM invoices i WHERE i.restaurant_id = ${restaurantId}::uuid AND i.created_at < ${monthEndSql(month, tz)})`;

/** Which month: by name, as the month of `now` shifted, or by the exact instants it runs between. */
export type LeakMonthRef = string | { now: Date; offset: number } | { from: string; to: string };

function monthSql(restaurantId: string, ref: LeakMonthRef): SQL {
  if (typeof ref === 'string') return sql`${`${ref}-01`}::date`;
  const tz = tzOf(restaurantId);
  if ('now' in ref) {
    return sql`(date_trunc('month', ${ref.now.toISOString()}::timestamptz AT TIME ZONE ${tz}) + make_interval(months => ${ref.offset}::int))::date`;
  }
  return sql`(SELECT x.lo::date FROM (SELECT ${ref.from}::timestamptz AT TIME ZONE ${tz} AS lo, ${ref.to}::timestamptz AT TIME ZONE ${tz} AS hi) x
    WHERE x.lo = date_trunc('month', x.lo) AND x.hi = x.lo + interval '1 month')`;
}

/** THE reader of a closed month (the latest version); null while the month has no closing. */
export async function readClosedLeakMonth(db: Database, restaurantId: string, ref: LeakMonthRef): Promise<ClosedLeakMonth | null> {
  const [r] = rowsOf(
    await db.execute(sql`
      SELECT id, to_char(month, 'YYYY-MM') AS month, computed_at, leak_agorot, payload - 'invoices' AS payload
      FROM leak_month_snapshots
      WHERE restaurant_id = ${restaurantId} AND month = ${monthSql(restaurantId, ref)}
      ORDER BY version DESC
      LIMIT 1
    `),
  );
  if (!r) return null;
  const p = r.payload as LeakMonthPayload;
  // A closing nobody can read must never fall back to a number computed today.
  if (p.schema !== LEAK_CLOSE_SCHEMA) throw new Error(`leak month ${String(r.month)}: unknown payload "${String(p.schema)}"`);
  const closedAt = iso(r.computed_at);
  return {
    snapshotId: String(r.id),
    month: String(r.month),
    closedAt,
    leakAgorot: Number(r.leak_agorot),
    report: { ...p.report, hero: { ...p.report.hero, closedAt } },
    partition: p.partition,
    issues: p.issues,
  };
}

/* ───────────────────────── the state of a month ───────────────────────── */

export interface LeakCorrection {
  id: string;
  /** When it was recorded (ISO). */
  at: string;
  /** Signed: above 0 the month's gaps grew. */
  deltaAgorot: number;
  code: LeakCorrectionCode;
  /** null = the invoice is no longer there. */
  invoiceId: string | null;
  invoiceNumber: string | null;
  supplierName: string | null;
  supplierNameEn: string | null;
}

export type LeakMonthClose =
  | { state: 'closed'; month: string; closedAt: string; leakAgorot: number; corrections: LeakCorrection[]; correctionsAgorot: number }
  | {
      /**
       * open = its closing day is ahead · due = the day has come and the night run has not closed it yet ·
       * updating = it ended before the restaurant worked here, so it never closes.
       */
      state: 'open' | 'due' | 'updating';
      month: string;
      /** 'YYYY-MM-DD', restaurant time. */
      closesOn: string;
    };

/** Is the month closed, and what was corrected since; or when it will close. */
export async function readLeakMonthClose(db: Database, restaurantId: string, month: string, now: Date = new Date()): Promise<LeakMonthClose> {
  const closed = await readClosedLeakMonth(db, restaurantId, month);
  if (closed) {
    const corrections = rowsOf(
      await db.execute(sql`
        SELECT c.id, c.created_at, c.delta_agorot, c.reason, i.id AS invoice_id,
               CASE WHEN i.id IS NULL THEN b.was ->> 'number' ELSE i.invoice_number END AS number,
               CASE WHEN i.id IS NULL THEN b.was ->> 'supplier' ELSE s.name END AS supplier,
               CASE WHEN i.id IS NULL THEN b.was ->> 'supplierEn' ELSE s.name_en END AS supplier_en
        FROM leak_month_corrections c
        JOIN leak_month_snapshots m ON m.id = c.snapshot_id AND m.restaurant_id = ${restaurantId}
        CROSS JOIN LATERAL (SELECT m.payload -> 'invoices' -> c.entity_id::text AS was) b
        LEFT JOIN invoices i ON i.id = c.entity_id AND i.restaurant_id = ${restaurantId}
        LEFT JOIN suppliers s ON s.id = i.supplier_id AND s.restaurant_id = ${restaurantId}
        WHERE c.restaurant_id = ${restaurantId} AND c.snapshot_id = ${closed.snapshotId}::uuid
        ORDER BY c.created_at, c.id
      `),
    ).map((r) => ({
      id: String(r.id),
      at: iso(r.created_at),
      deltaAgorot: Number(r.delta_agorot),
      code: String(r.reason) as LeakCorrectionCode,
      invoiceId: str(r.invoice_id),
      invoiceNumber: str(r.number),
      supplierName: str(r.supplier),
      supplierNameEn: str(r.supplier_en),
    }));
    return {
      state: 'closed',
      month,
      closedAt: closed.closedAt,
      leakAgorot: closed.leakAgorot,
      corrections,
      correctionsAgorot: corrections.reduce((a, c) => a + c.deltaAgorot, 0),
    };
  }
  const first = sql`${`${month}-01`}::date`;
  const tz = tzOf(restaurantId);
  const [r] = rowsOf(
    await db.execute(sql`
      SELECT to_char((${first} + interval '1 month')::date + ${LEAK_CLOSE_DAY - 1}::int, 'YYYY-MM-DD') AS closes_on,
             ${closingInstantSql(first, tz)} > ${now.toISOString()}::timestamptz AS ahead,
             ${monthEndSql(first, tz)} <= ${now.toISOString()}::timestamptz AS ended,
             ${workedInMonthSql(restaurantId, first, tz)} AS worked
    `),
  );
  // A month that ended before the restaurant worked here never closes: it must not promise a day.
  return { state: r!.ended && !r!.worked ? 'updating' : r!.ahead ? 'open' : 'due', month, closesOn: String(r!.closes_on) };
}

/* ───────────────────────── the views' readers ───────────────────────── */

const hasFilters = (spec: ViewSpec): boolean => Object.values(spec.filters ?? {}).some((v) => Array.isArray(v) && v.length > 0);
const DAY_MS = 86_400_000;

/** computeLeakSummary, except that a window which is exactly one closed month gives the month's own number. */
export async function readLeakSummary(db: Database, restaurantId: string, spec: ViewSpec, compare: ViewCompare = 'off'): Promise<LeakHero> {
  const live = await computeLeakSummary(db, restaurantId, spec, compare);
  const days = (Date.parse(live.monthEnd) - Date.parse(live.monthStart)) / DAY_MS;
  if (hasFilters(spec) || days < 27.5 || days > 31.5) return live;
  const closed = await readClosedLeakMonth(db, restaurantId, { from: live.monthStart, to: live.monthEnd });
  return closed?.report.hero ?? live;
}

/** computeLeakTrend, except that the bar of a closed month is the month's own number. */
export async function readLeakTrend(
  db: Database,
  restaurantId: string,
  spec: ViewSpec,
  compare: ViewCompare = 'off',
): Promise<{ bucket: 'day' | 'month'; points: LeakTrendPoint[] }> {
  const live = await computeLeakTrend(db, restaurantId, spec, compare);
  if (live.bucket !== 'month' || compare !== 'off' || hasFilters(spec)) return live;
  // Only a whole month is the month: a custom range may start or end inside one.
  const [a, b] = spec.period === 'custom' ? [spec.from!, spec.to!].sort() : ['0000-01-01', '9999-12-31'];
  const closed = new Map(
    rowsOf(
      await db.execute(sql`
        SELECT DISTINCT ON (month) (month::timestamp AT TIME ZONE ${tzOf(restaurantId)}) AS at, leak_agorot,
               payload -> 'report' -> 'hero' ->> 'spendIls' AS spend
        FROM leak_month_snapshots
        WHERE restaurant_id = ${restaurantId}
          AND to_char(month, 'YYYY-MM-DD') >= ${a!}
          AND to_char((month + interval '1 month')::date - 1, 'YYYY-MM-DD') <= ${b!}
        ORDER BY month, version DESC
      `),
    ).map((r) => [iso(r.at), { leakIls: Number(r.leak_agorot) / 100, spendIls: Number(r.spend) }]),
  );
  return { ...live, points: live.points.map((p) => ({ ...p, ...closed.get(p.bucketStart) })) };
}
