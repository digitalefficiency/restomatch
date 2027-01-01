/**
 * leak-month-close: a closed month keeps its numbers.
 *
 * Every night (cron `leak-month-close-0415`) the job without a restaurant queues one job per
 * restaurant, so a slow or failing one never holds the others and each fits the 300 s of the
 * serverless runner. A restaurant's job does two things:
 *
 *  1. Closes. A month closes at 00:00 on LEAK_CLOSE_DAY of the next month, restaurant time zone.
 *     Every month whose closing has passed and that has no snapshot gets version 1: the report as
 *     computeLeakReportWithPartition gives it at that moment, and the leak of each invoice as the
 *     base for corrections. Only months during which the restaurant already worked here: its first
 *     document came in before that month's closing. Older ones (documents brought in later) stay live.
 *  2. Corrects. An invoice whose leak is no longer what the closing (plus its corrections so far)
 *     says gets one dated row: the signed difference and a code for what happened. A change and its
 *     reversal are two rows.
 *
 * A snapshot is never updated, deleted or replaced, so running twice writes nothing. Months are
 * independent (one transaction each): a month that fails is thrown at the end, the queue retries
 * it, and what still fails is in the morning's health digest.
 *
 * Runs on the owner DATABASE_URL like every job: the app's role may only read the two tables.
 */
import {
  closingInstantSql,
  computeCappedIssues,
  computeLeakReportWithPartition,
  heroLeakByInvoice,
  LEAK_CLOSE_SCHEMA,
  LEAK_FILTER,
  type ClosedInvoice,
  type LeakCorrectionCode,
  type LeakMonthPayload,
} from '@restomatch/charts';
import { sql, type Database } from '@restomatch/db';
import { jobDb } from '../db';
import { makeQueue, makeWorker, type WorkerJob } from '../queue';

export interface LeakMonthCloseJob {
  /** Absent = the nightly slot: queue one job per restaurant. */
  restaurantId?: string;
  /** Override "now" (ISO): tests / a manual run for a given day. */
  forDate?: string;
}

/** Months looked at, back from the last closed one: to close, and to correct. */
export const CATCH_UP_MONTHS = 24;
const ATTEMPTS = 3;

export interface RestaurantCloseResult {
  /** Months ('YYYY-MM') closed in this run. */
  closed: string[];
  /** Closed months with a changed invoice: the only ones computed again. */
  recomputed: string[];
  /** Correction rows written. */
  corrections: number;
  failed: { month: string; error: string }[];
}

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));
const agorot = (ils: number): number => Math.round(ils * 100);
const sum = (xs: Iterable<number>): number => [...xs].reduce((a, b) => a + b, 0);
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Mid-month noon UTC: the month view of the leak report (computeLeakReportWithPartition). */
const monthView = (month: string) => ({ period: 'this_month' as const, now: new Date(`${month}-15T12:00:00Z`) });

/**
 * One month, alone: the lock is the transaction's first statement, so its snapshot of the data is
 * taken only after another run of the same month has finished and its rows are visible.
 */
function monthTransaction<T>(db: Database, work: (tx: Database) => Promise<T>): Promise<T> {
  return db.transaction(
    async (txRaw) => {
      const tx = txRaw as unknown as Database;
      await tx.execute(sql`LOCK TABLE leak_month_snapshots IN SHARE ROW EXCLUSIVE MODE`);
      return work(tx);
    },
    { isolationLevel: 'repeatable read' },
  );
}

/* ───────────────────────── 1. closing ───────────────────────── */

/** Closes one month; false when it is closed already. Throws when its figures do not agree to the agora. */
async function closeMonth(db: Database, restaurantId: string, tz: string, month: string, now: Date): Promise<boolean> {
  return monthTransaction(db, async (tx) => {
    const { report, partition } = await computeLeakReportWithPartition(tx, restaurantId, month, { live: true });
    const perInvoice = await heroLeakByInvoice(tx, restaurantId, monthView(month));
    const leak = agorot(report.hero.leakIls);
    const invoicesSum = sum(perInvoice.values());
    if (invoicesSum !== leak || partition.heroAgorot !== leak) {
      throw new Error(`the month's leak is ${leak} agorot, its invoices say ${invoicesSum}, its money states ${partition.heroAgorot}`);
    }
    const invoices: Record<string, ClosedInvoice> = {};
    for (const r of rowsOf(
      await tx.execute(sql`
        SELECT i.id, i.invoice_number, s.name, s.name_en
        FROM invoices i
        LEFT JOIN suppliers s ON s.id = i.supplier_id AND s.restaurant_id = ${restaurantId}
        WHERE i.restaurant_id = ${restaurantId}
          AND COALESCE(i.invoice_date, i.created_at) >= ${report.hero.monthStart}::timestamptz
          AND COALESCE(i.invoice_date, i.created_at) < ${report.hero.monthEnd}::timestamptz
        ORDER BY i.id
      `),
    )) {
      const id = String(r.id);
      invoices[id] = {
        agorot: perInvoice.get(id) ?? 0,
        supplier: r.name == null ? null : String(r.name),
        supplierEn: r.name_en == null ? null : String(r.name_en),
        number: r.invoice_number == null ? null : String(r.invoice_number),
      };
    }
    const payload: LeakMonthPayload = {
      schema: LEAK_CLOSE_SCHEMA,
      timezone: tz,
      report,
      partition,
      issues: await computeCappedIssues(tx, restaurantId, report.hero.monthStart, report.hero.monthEnd),
      invoices,
    };
    const written = rowsOf(
      await tx.execute(sql`
        INSERT INTO leak_month_snapshots (restaurant_id, month, version, computed_at, leak_agorot, payload)
        VALUES (${restaurantId}::uuid, ${`${month}-01`}::date, 1, ${now.toISOString()}::timestamptz, ${leak}, ${JSON.stringify(payload)}::jsonb)
        ON CONFLICT (restaurant_id, month, version) DO NOTHING
        RETURNING id
      `),
    );
    return written.length > 0;
  });
}

/* ───────────────────────── 2. corrections ───────────────────────── */

interface KnownInvoice {
  /** What the closing and its corrections so far say. */
  agorot: number;
  /** Was it in the month, as far as they say? */
  inMonth: boolean;
  corrected: boolean;
}

/** A changed invoice, as it is today. */
interface InvoiceToday {
  exists: boolean;
  inMonth: boolean;
  arrivedAfterClosing: boolean;
  /** Its leak if the decision "a duplicate or not" were the other way round. */
  otherDecisionAgorot: number | null;
}

/** What happened to an invoice whose leak moved. Pure. */
export function correctionCode(was: KnownInvoice, today: InvoiceToday): LeakCorrectionCode {
  if (!today.exists) return 'deleted';
  if (!today.inMonth) return 'date_moved';
  if (!was.inMonth) return today.arrivedAfterClosing && !was.corrected ? 'late_invoice' : 'date_moved';
  // Of all decisions only "this is not a duplicate" changes the leak (LEAK_FILTER).
  return today.otherDecisionAgorot === was.agorot ? 'decision_changed' : 'rechecked';
}

interface ClosedMonthState {
  snapshotId: string;
  month: string;
  closedAt: string;
  known: Map<string, KnownInvoice>;
}

const UNKNOWN: KnownInvoice = { agorot: 0, inMonth: false, corrected: false };

/** The closings of the last CATCH_UP_MONTHS (or one of them), with what each invoice is known to be. */
async function closedMonths(db: Database, restaurantId: string, from: string, only?: string): Promise<ClosedMonthState[]> {
  const snaps = rowsOf(
    await db.execute(sql`
      SELECT DISTINCT ON (month) id, to_char(month, 'YYYY-MM') AS month, computed_at, payload -> 'invoices' AS invoices
      FROM leak_month_snapshots
      WHERE restaurant_id = ${restaurantId}::uuid AND month >= ${`${from}-01`}::date
        ${only ? sql`AND month = ${`${only}-01`}::date` : sql``}
      ORDER BY month, version DESC
    `),
  );
  const out = new Map<string, ClosedMonthState>();
  for (const s of snaps) {
    const known = new Map<string, KnownInvoice>();
    for (const [id, inv] of Object.entries(s.invoices as Record<string, ClosedInvoice>)) {
      known.set(id, { agorot: inv.agorot, inMonth: true, corrected: false });
    }
    out.set(String(s.id), { snapshotId: String(s.id), month: String(s.month), closedAt: new Date(String(s.computed_at)).toISOString(), known });
  }
  for (const c of rowsOf(
    await db.execute(sql`
      SELECT c.snapshot_id, c.entity_id, c.delta_agorot, c.reason
      FROM leak_month_corrections c
      JOIN leak_month_snapshots s ON s.id = c.snapshot_id
      WHERE c.restaurant_id = ${restaurantId}::uuid AND s.month >= ${`${from}-01`}::date AND c.entity_type = 'invoice'
      ORDER BY c.created_at, c.id
    `),
  )) {
    const known = out.get(String(c.snapshot_id))?.known;
    if (!known) continue;
    const id = String(c.entity_id);
    const delta = Number(c.delta_agorot);
    const left = c.reason === 'deleted' || (c.reason === 'date_moved' && delta < 0);
    known.set(id, { agorot: (known.get(id)?.agorot ?? 0) + delta, inMonth: !left, corrected: true });
  }
  return [...out.values()];
}

/** The ids whose leak today is not what is known. Pure. */
export function changedInvoices(known: ReadonlyMap<string, { agorot: number }>, today: ReadonlyMap<string, number>): string[] {
  return [...new Set([...known.keys(), ...today.keys()])].filter((id) => (today.get(id) ?? 0) !== (known.get(id)?.agorot ?? 0)).sort();
}

/** Every invoice's leak today, by month: one light query that only says WHICH months to compute again. */
async function leakByMonth(db: Database, restaurantId: string, tz: string, from: string): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of rowsOf(
    await db.execute(sql`
      SELECT i.id, to_char(COALESCE(i.invoice_date, i.created_at) AT TIME ZONE ${tz}, 'YYYY-MM') AS month,
             round(LEAST(SUM(ABS(d.delta_amount)), COALESCE(i.total_incl_vat, 0)) * 100)::bigint AS agorot
      FROM invoices i
      JOIN match_runs mr ON mr.invoice_id = i.id AND mr.restaurant_id = ${restaurantId}::uuid
      JOIN discrepancies d ON d.match_run_id = mr.id AND d.restaurant_id = ${restaurantId}::uuid
      WHERE i.restaurant_id = ${restaurantId}::uuid
        AND COALESCE(i.invoice_date, i.created_at) >= ${`${from}-01`}::timestamp AT TIME ZONE ${tz}
        AND ${LEAK_FILTER}
      GROUP BY i.id
    `),
  )) {
    const month = String(r.month);
    if (Number(r.agorot) === 0) continue;
    if (!out.has(month)) out.set(month, new Map());
    out.get(month)!.set(String(r.id), Number(r.agorot));
  }
  return out;
}

/** Writes what changed in one closed month; returns the number of rows. */
async function correctMonth(db: Database, restaurantId: string, tz: string, month: string, now: Date): Promise<number> {
  return monthTransaction(db, async (tx) => {
    const [state] = await closedMonths(tx, restaurantId, month, month);
    if (!state) return 0;
    const today = await heroLeakByInvoice(tx, restaurantId, monthView(month));
    const ids = changedInvoices(state.known, today);
    if (ids.length === 0) return 0;
    const facts = new Map<string, InvoiceToday>(
      rowsOf(
        await tx.execute(sql`
          SELECT i.id, i.created_at > ${state.closedAt}::timestamptz AS late,
                 to_char(COALESCE(i.invoice_date, i.created_at) AT TIME ZONE ${tz}, 'YYYY-MM') = ${month} AS in_month,
                 dup.n > 0 AS has_dup,
                 round(LEAST(COALESCE(dup.other, 0), COALESCE(i.total_incl_vat, 0)) * 100)::bigint AS other
          FROM invoices i
          CROSS JOIN LATERAL (
            SELECT COUNT(*) FILTER (WHERE d.type = 'DUPLICATE_INVOICE') AS n,
                   SUM(ABS(d.delta_amount)) FILTER (WHERE
                     CASE WHEN d.type = 'DUPLICATE_INVOICE' THEN d.severity IN ('warn','block') AND d.resolution_status = 'rejected'
                          ELSE ${LEAK_FILTER} END) AS other
            FROM match_runs mr
            JOIN discrepancies d ON d.match_run_id = mr.id AND d.restaurant_id = ${restaurantId}::uuid
            WHERE mr.invoice_id = i.id AND mr.restaurant_id = ${restaurantId}::uuid
          ) dup
          WHERE i.restaurant_id = ${restaurantId}::uuid
            AND i.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
        `),
      ).map((r) => [
        String(r.id),
        {
          exists: true,
          inMonth: Boolean(r.in_month),
          arrivedAfterClosing: Boolean(r.late),
          otherDecisionAgorot: r.has_dup ? Number(r.other) : null,
        },
      ]),
    );
    const gone: InvoiceToday = { exists: false, inMonth: false, arrivedAfterClosing: false, otherDecisionAgorot: null };
    const rows = ids.map((id) => {
      const was = state.known.get(id) ?? UNKNOWN;
      return sql`(${restaurantId}::uuid, ${state.snapshotId}::uuid, ${(today.get(id) ?? 0) - was.agorot}::bigint,
        ${correctionCode(was, facts.get(id) ?? gone)}, 'invoice', ${id}::uuid, ${now.toISOString()}::timestamptz)`;
    });
    await tx.execute(sql`
      INSERT INTO leak_month_corrections (restaurant_id, snapshot_id, delta_agorot, reason, entity_type, entity_id, created_at)
      VALUES ${sql.join(rows, sql`, `)}
    `);
    return rows.length;
  });
}

/* ───────────────────────── the run ───────────────────────── */

/** Close and correct one restaurant. A month's failure is in `failed`; the others go on. */
export async function closeRestaurantMonths(db: Database, restaurantId: string, now: Date = new Date()): Promise<RestaurantCloseResult> {
  const res: RestaurantCloseResult = { closed: [], recomputed: [], corrections: 0, failed: [] };
  const attempt = async (month: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (err) {
      res.failed.push({ month, error: errorText(err) });
    }
  };
  const months = rowsOf(
    await db.execute(sql`
      SELECT to_char(m.month, 'YYYY-MM') AS month, r.tz,
             EXISTS (SELECT 1 FROM leak_month_snapshots s WHERE s.restaurant_id = r.id AND s.month = m.month) AS closed,
             COALESCE(r.first_upload < ${closingInstantSql(sql`m.month`, sql`r.tz`)}, false) AS worked_here
      FROM (
        SELECT id, COALESCE(timezone, 'Asia/Jerusalem') AS tz,
               (SELECT MIN(i.created_at) FROM invoices i WHERE i.restaurant_id = restaurants.id) AS first_upload
        FROM restaurants WHERE id = ${restaurantId}::uuid
      ) r
      CROSS JOIN LATERAL (
        SELECT (date_trunc('month', ${now.toISOString()}::timestamptz AT TIME ZONE r.tz) - make_interval(months => g))::date AS month
        FROM generate_series(1, ${CATCH_UP_MONTHS + 1}::int) g
      ) m
      WHERE ${closingInstantSql(sql`m.month`, sql`r.tz`)} <= ${now.toISOString()}::timestamptz
      ORDER BY m.month DESC
      LIMIT ${CATCH_UP_MONTHS}
    `),
  ).reverse();
  if (months.length === 0) return res;
  const tz = String(months[0]!.tz);
  const from = String(months[0]!.month);

  // What was closed before this run first: a month closed below has nothing to correct yet.
  const before = await closedMonths(db, restaurantId, from);
  if (before.length > 0) {
    const today = await leakByMonth(db, restaurantId, tz, from);
    for (const s of before) {
      if (changedInvoices(s.known, today.get(s.month) ?? new Map()).length === 0) continue;
      await attempt(s.month, async () => {
        res.recomputed.push(s.month);
        res.corrections += await correctMonth(db, restaurantId, tz, s.month, now);
      });
    }
  }
  for (const m of months) {
    if (m.closed || !m.worked_here) continue;
    const month = String(m.month);
    await attempt(month, async () => {
      if (await closeMonth(db, restaurantId, tz, month, now)) res.closed.push(month);
    });
  }
  return res;
}

const queue = makeQueue<LeakMonthCloseJob>('leak-month-close');

/** One job per restaurant that has a document; a second slot of the same night adds none. */
async function queueRestaurants(db: Database, forDate?: string): Promise<{ queued: number }> {
  const night = (forDate ? new Date(forDate) : new Date()).toISOString().slice(0, 10);
  const ids = rowsOf(
    await db.execute(sql`SELECT r.id FROM restaurants r WHERE EXISTS (SELECT 1 FROM invoices i WHERE i.restaurant_id = r.id) ORDER BY r.id`),
  ).map((r) => String(r.id));
  for (const restaurantId of ids) {
    await queue.add('leak-month-close', { restaurantId, ...(forDate ? { forDate } : {}) }, { jobId: `leak-month-close:${restaurantId}:${night}`, attempts: ATTEMPTS });
  }
  console.log(`[leak-month-close] queued=${ids.length}`);
  return { queued: ids.length };
}

export function startLeakMonthCloseWorker() {
  return makeWorker<LeakMonthCloseJob>('leak-month-close', processLeakMonthClose);
}

/** The leak-month-close job: run by the worker loop (above) and by the serverless runner (handlers.ts). */
export async function processLeakMonthClose(job: WorkerJob<LeakMonthCloseJob>): Promise<RestaurantCloseResult | { queued: number }> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = jobDb(url);
  const { restaurantId, forDate } = job.data;
  if (!restaurantId) return queueRestaurants(db, forDate);
  const res = await closeRestaurantMonths(db, restaurantId, forDate ? new Date(forDate) : new Date());
  console.log(
    `[leak-month-close] restaurant=${restaurantId} closed=${res.closed.join(',') || '-'} corrections=${res.corrections} failed=${res.failed.length}`,
  );
  if (res.failed.length > 0) {
    throw new Error(`leak-month-close ${restaurantId}: ${res.failed.map((f) => `${f.month}: ${f.error}`).join('; ')}`);
  }
  return res;
}
