import { includedInLiveCarrierSql } from '@restomatch/charts';
import { z } from 'zod';
import {
  and,
  count,
  desc,
  discrepancies,
  eq,
  gte,
  inArray,
  invoices,
  isNull,
  lte,
  matchRuns,
  ne,
  restaurants,
  sql,
  suppliers,
} from '@restomatch/db';
import { alias } from 'drizzle-orm/pg-core';
import { bookkeeperProcedure, requireFeature, router } from '../trpc';
import { discrepancyDecidableSql } from '../lifecycle/predicates';

/** Bookkeeping exports require the accounting_export plan feature. */
const exportProcedure = bookkeeperProcedure.use(requireFeature('accounting_export'));
import { toCsv } from '../exports/csv';
import { toUniform1000Lines, type Uniform1000Invoice } from '../exports/uniform-1000';
import { computeExportPreview, type ExportPreview } from '../exports/preview';
import {
  DEFAULT_EXPORT_TZ,
  EXPORTABLE_INVOICE_STATUSES,
  exportPeriodBounds,
  localIsoDate,
} from '../exports/period';

/** The CSV's human status column (the raw `status` column stays for tooling). */
const STATUS_HE: Record<string, string> = {
  matched: 'נבדקה',
  approved: 'אושרה לתשלום',
  paid: 'שולמה',
  disputed: 'פער פתוח',
};

const PeriodSchema = z.object({
  from: z.string().date(),
  to: z.string().date(),
});

export const exportsRouter = router({
  /**
   * CSV — every checked invoice in a period (see EXPORTABLE_INVOICE_STATUSES).
   * Format: invoice_number, date, supplier, totalExclVat, vat, totalInclVat, status, ocr_confidence.
   */
  invoicesCsv: exportProcedure
    .input(PeriodSchema)
    .query(async ({ ctx, input }) => {
      const { rows, tz, undatedCount } = await fetchInvoices(
        ctx.db,
        ctx.session.restaurantId,
        input.from,
        input.to,
      );
      const gaps = await openGapByInvoice(
        ctx.db,
        ctx.session.restaurantId,
        rows.map((r) => r.id),
      );
      const csv = toCsv(rows, [
        { header: 'מס׳ חשבונית', value: (r) => r.invoiceNumber },
        { header: 'תאריך', value: (r) => (r.invoiceDate ? localIsoDate(r.invoiceDate, tz) : null) },
        { header: 'ספק', value: (r) => r.supplierName },
        { header: 'ח.פ.', value: (r) => r.supplierBusinessId },
        { header: 'סכום ללא מע״מ', value: (r) => r.totalExclVat },
        { header: 'מע״מ', value: (r) => r.vatAmount },
        { header: 'סה״כ עם מע״מ', value: (r) => r.totalInclVat },
        { header: 'סטטוס', value: (r) => r.status },
        { header: 'מצב', value: (r) => STATUS_HE[r.status] ?? r.status },
        { header: '₪ בבירור מול ספקים', value: (r) => gaps.get(r.id) ?? '0.00' },
        { header: 'אמינות OCR', value: (r) => r.ocrConfidence },
      ]);
      return {
        filename: `restomatch-invoices-${input.from}-to-${input.to}.csv`,
        content: csv,
        rowCount: rows.length,
        undatedCount,
      };
    }),

  /**
   * What an export of this period will contain, BEFORE the download (W2-14):
   * invoice count, their total incl. VAT, how many carry an open gap and the ₪
   * in dispute (Σ |delta| of the open/escalated gaps on each invoice's latest
   * match run), plus the dated-out count. Money is summed in Postgres NUMERIC
   * and returned as a 2-dp shekel string (no float math).
   */
  summary: exportProcedure.input(PeriodSchema).query(async ({ ctx, input }) => {
    const { rows, undatedCount } = await fetchInvoices(
      ctx.db,
      ctx.session.restaurantId,
      input.from,
      input.to,
    );
    const ids = rows.map((r) => r.id);
    const gaps = await openGapByInvoice(ctx.db, ctx.session.restaurantId, ids);
    const [totals] = ids.length
      ? await ctx.db
          .select({
            total: sql<string>`coalesce(sum(${invoices.totalInclVat}), 0)::numeric(14,2)::text`,
          })
          .from(invoices)
          .where(and(eq(invoices.restaurantId, ctx.session.restaurantId), inArray(invoices.id, ids)))
      : [{ total: '0.00' }];
    const disputedIds = rows.filter((r) => r.status === 'disputed').map((r) => r.id);
    // Σ in integer agorot (each value is a 2-dp NUMERIC string from Postgres).
    const inDisputeAgorot = [...gaps.values()].reduce((acc, v) => acc + shekelStringToAgorot(v), 0n);
    return {
      invoiceCount: rows.length,
      totalInclVat: totals?.total ?? '0.00',
      disputedCount: disputedIds.length,
      withOpenGapCount: gaps.size,
      amountInDispute: agorotToShekelString(inDisputeAgorot),
      undatedCount,
      missingTotalCount: rows.filter((r) => r.totalInclVat === null).length,
      missingBusinessIdCount: rows.filter((r) => !r.supplierBusinessId).length,
    };
  }),

  /**
   * W3-05b: the export BEFORE the download — count, ₪ incl. VAT, VAT, disputed,
   * and every invoice of the period left out, by reason (ids for fix links).
   * The included set is `fetchInvoices`, the file's own query. See exports/preview.ts.
   */
  preview: exportProcedure
    .input(PeriodSchema)
    .query(({ ctx, input }): Promise<ExportPreview> =>
      computeExportPreview(ctx.db, ctx.session.restaurantId, input.from, input.to),
    ),

  /**
   * Israeli uniform file (קובץ 1000) — record type C100 only for now.
   * Returns the raw text body; caller wraps in a download response.
   */
  uniform1000: exportProcedure
    .input(PeriodSchema)
    .query(async ({ ctx, input }) => {
      const { rows, tz, undatedCount } = await fetchInvoices(
        ctx.db,
        ctx.session.restaurantId,
        input.from,
        input.to,
      );
      const lines: Uniform1000Invoice[] = rows
        .filter((r) => r.invoiceNumber && r.invoiceDate && r.totalInclVat !== null)
        .map((r) => ({
          invoiceNumber: r.invoiceNumber!,
          invoiceDate: localIsoDate(r.invoiceDate as Date, tz),
          supplierBusinessId: r.supplierBusinessId ?? '',
          supplierName: r.supplierName ?? '',
          totalExclVat: Number(r.totalExclVat ?? 0),
          vatAmount: Number(r.vatAmount ?? 0),
          totalInclVat: Number(r.totalInclVat ?? 0),
        }));

      const content = toUniform1000Lines(lines);
      return {
        filename: `restomatch-1000-${input.from}-to-${input.to}.txt`,
        content,
        rowCount: lines.length,
        undatedCount,
      };
    }),
});

export async function fetchInvoices(
  db: import('@restomatch/db').Database,
  restaurantId: string,
  from: string,
  to: string,
) {
  // Calendar days in the restaurant's timezone, the same month the dashboard hero uses.
  const [restaurant] = await db
    .select({ timezone: restaurants.timezone })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const tz = restaurant?.timezone || DEFAULT_EXPORT_TZ;
  const { start: fromDate, end: toDate } = exportPeriodBounds(from, to, tz);
  const notDuplicate = sql`not exists ${unacceptedDuplicate(db, restaurantId)}`;
  // G-09 (round 14 M5 / round 15): a page "checked together" into another invoice of the same
  // document is exported once, AS its carrier — never its own row; the carrier carries the
  // document's number and date (documentNumberSql / documentDateSql).
  const notIncluded = notIncludedSql;
  const documentNumber = documentNumberSql;
  const documentDate = documentDateSql;
  const rows = await db
    .select({
      id: invoices.id,
      supplierId: invoices.supplierId,
      invoiceNumber: documentNumber,
      invoiceDate: documentDate,
      supplierName: suppliers.name,
      supplierBusinessId: suppliers.businessId,
      supplierVatRate: suppliers.vatRate,
      totalExclVat: invoices.totalExclVat,
      vatAmount: invoices.vatAmount,
      totalInclVat: invoices.totalInclVat,
      status: invoices.status,
      ocrConfidence: invoices.ocrConfidence,
      /** G-09: the pages a carrier holds (live members only); null for an ordinary invoice. */
      carrierOf: sql<string[] | null>`(select array_agg(m.id::text order by m.created_at, m.id) from invoices m where ${carrierMemberSql})`,
    })
    .from(invoices)
    .leftJoin(
      suppliers,
      and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, restaurantId)),
    )
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        inArray(invoices.status, [...EXPORTABLE_INVOICE_STATUSES]),
        sql`${documentDate} >= ${fromDate.toISOString()}::timestamptz`,
        sql`${documentDate} <= ${toDate.toISOString()}::timestamptz`,
        notDuplicate,
        notIncluded,
      ),
    )
    .orderBy(documentDate, invoices.id);

  // Checked invoices with no invoice date (OCR missed it) can't be placed in a
  // period, so no export carries them. Count the ones created in this period so
  // the UI can warn the bookkeeper instead of silently dropping them.
  const [undated] = await db
    .select({ n: count() })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        inArray(invoices.status, [...EXPORTABLE_INVOICE_STATUSES]),
        sql`${documentDate} is null`,
        gte(invoices.createdAt, fromDate),
        lte(invoices.createdAt, toDate),
        notDuplicate,
        notIncluded,
      ),
    );
  return { rows, tz, undatedCount: Number(undated?.n ?? 0) };
}

/**
 * G-09 · the pages a carrier recorded as its document (raw.carrierOf, by id) that still
 * point back at it (raw.paidWith) — `m` is the member alias, `invoices` the carrier.
 */
const carrierMemberSql = sql`(m.restaurant_id = ${invoices.restaurantId}
       and jsonb_typeof(${invoices.ocrPayload} -> 'raw' -> 'carrierOf') = 'array'
       and m.id = any(array(select jsonb_array_elements_text(${invoices.ocrPayload} -> 'raw' -> 'carrierOf'))::uuid[])
       and m.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' = ${invoices.id}::text)`;

/** G-09 (round 14 M5): not a page included in a live carrier (exported as that carrier). */
export const notIncludedSql = sql`not ${includedInLiveCarrierSql('invoices')}`;

/**
 * G-09 (round 15 M5): the number the document printed — its head page's (the earliest page
 * of the carrier's group that printed one), else the carrier's own. The answer refuses a
 * group whose pages print different numbers (numbers_differ), so this never picks between two.
 */
export const documentNumberSql = sql<string | null>`coalesce((
    select m.invoice_number from invoices m where ${carrierMemberSql} and m.invoice_number is not null
     order by m.created_at, m.id limit 1), ${invoices.invoiceNumber})`;

/**
 * G-09 (round 15 M5): the document's date — the carrier's own, else its earliest dated page
 * (a continuation carrier rarely prints a date). Places it in a period, orders the file and
 * is the date the file carries; an undated carrier with a dated page is never "undated".
 */
export const documentDateSql = sql<Date | null>`coalesce(${invoices.invoiceDate}, (
    select m.invoice_date from invoices m where ${carrierMemberSql} and m.invoice_date is not null
     order by m.created_at, m.id limit 1))`.mapWith(invoices.invoiceDate);

/**
 * Correlated subquery: the invoice's LATEST match run flagged it
 * DUPLICATE_INVOICE and nobody waived that (approvals "Reject" = `rejected` =
 * "not a duplicate, let it go"). Open/escalated means undecided and
 * `accepted`/`resolved` means the duplicate was confirmed and claimed: either
 * way the copy stays `disputed` forever and exporting it would book the same
 * purchase twice. Only the latest run counts, so a re-match that clears the
 * flag (e.g. after fixing a misread invoice number) brings the invoice back.
 */
export function unacceptedDuplicate(db: import('@restomatch/db').Database, restaurantId: string) {
  const latestRun = alias(matchRuns, 'latest_run');
  const latestRunId = db
    .select({ id: latestRun.id })
    .from(latestRun)
    .where(and(eq(latestRun.invoiceId, invoices.id), eq(latestRun.restaurantId, restaurantId)))
    .orderBy(desc(latestRun.runAt))
    .limit(1);
  return db
    .select({ one: sql`1` })
    .from(discrepancies)
    .where(
      and(
        eq(discrepancies.matchRunId, sql`${latestRunId}`),
        eq(discrepancies.restaurantId, restaurantId),
        eq(discrepancies.type, 'DUPLICATE_INVOICE'),
        ne(discrepancies.resolutionStatus, 'rejected'),
      ),
    );
}

/**
 * invoiceId → Σ |delta_amount| (2-dp shekel string) of the open or escalated
 * gaps on that invoice's LATEST match run. Invoices with none are absent.
 */
export async function openGapByInvoice(
  db: import('@restomatch/db').Database,
  restaurantId: string,
  invoiceIds: string[],
): Promise<Map<string, string>> {
  if (invoiceIds.length === 0) return new Map();
  const latest = db
    .selectDistinctOn([matchRuns.invoiceId], { id: matchRuns.id, invoiceId: matchRuns.invoiceId })
    .from(matchRuns)
    .where(and(eq(matchRuns.restaurantId, restaurantId), inArray(matchRuns.invoiceId, invoiceIds)))
    .orderBy(matchRuns.invoiceId, desc(matchRuns.runAt))
    .as('latest');
  const rows = await db
    .select({
      invoiceId: latest.invoiceId,
      amount: sql<string>`sum(abs(coalesce(${discrepancies.deltaAmount}, 0)))::numeric(14,2)::text`,
    })
    .from(discrepancies)
    .innerJoin(latest, eq(latest.id, discrepancies.matchRunId))
    .where(
      and(
        eq(discrepancies.restaurantId, restaurantId),
        // Undecided gaps (open/escalated): the lifecycle predicate, not a literal.
        discrepancyDecidableSql(discrepancies.resolutionStatus),
      ),
    )
    .groupBy(latest.invoiceId);
  return new Map(rows.map((r) => [r.invoiceId as string, r.amount]));
}

/** "1234.50" / "-3.1" → integer agorot (exact; no float). */
function shekelStringToAgorot(v: string): bigint {
  const neg = v.startsWith('-');
  const [int = '0', frac = ''] = v.replace('-', '').split('.');
  const ag = BigInt(int || '0') * 100n + BigInt((frac + '00').slice(0, 2));
  return neg ? -ag : ag;
}

/** Integer agorot → "1234.50". */
function agorotToShekelString(ag: bigint): string {
  const neg = ag < 0n;
  const abs = neg ? -ag : ag;
  return `${neg ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}
