import { confirmedCopySql, isPurchaseSql, uuidOrNull } from '@restomatch/charts';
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
import type { SQL } from 'drizzle-orm';
import { bookkeeperProcedure, requireFeature, router } from '../trpc';
import { vatBasisOf, type VatBasis } from '../lib/claims';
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

/** The order the statuses are read in: what still needs a decision first. */
const CONTENT_STATUSES = [...EXPORTABLE_INVOICE_STATUSES].sort((a, b) => Number(b === 'disputed') - Number(a === 'disputed'));
/** How many of the file's rows the screen shows before the download. */
const FIRST_ROWS = 5;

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
        { header: 'אמינות הקריאה', value: (r) => r.ocrConfidence },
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
    const gaps = await openGapRows(ctx.db, ctx.session.restaurantId, ids);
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
    const inDisputeAgorot = gaps.reduce((acc, g) => acc + shekelStringToAgorot(g.amount), 0n);
    return {
      invoiceCount: rows.length,
      totalInclVat: totals?.total ?? '0.00',
      disputedCount: disputedIds.length,
      withOpenGapCount: gaps.length,
      amountInDispute: agorotToShekelString(inDisputeAgorot),
      /** What that sum is counted in; 'mixed' when its gaps are on several VAT bases. */
      amountInDisputeBasis: basisOfTypes(gaps.flatMap((g) => g.types)),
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
   * DS3-09: what is inside the file, for the screen before the download: count and ₪ incl. VAT per
   * status, and the file's first rows. The same query, order and columns as `invoicesCsv` (the
   * statuses add up to `summary`), in integer agorot; a row with no total counts and adds ₪0.
   */
  contents: exportProcedure.input(PeriodSchema).query(async ({ ctx, input }) => {
    const { rows, tz } = await fetchInvoices(ctx.db, ctx.session.restaurantId, input.from, input.to);
    const gaps = await openGapByInvoice(ctx.db, ctx.session.restaurantId, rows.slice(0, FIRST_ROWS).map((r) => r.id));
    const agorot = (v: string | null) => (v === null ? null : Number(shekelStringToAgorot(v)));
    const byStatus = CONTENT_STATUSES.map((status) => {
      const of = rows.filter((r) => r.status === status);
      return { status, count: of.length, totalInclVatAgorot: of.reduce((s, r) => s + (agorot(r.totalInclVat) ?? 0), 0) };
    }).filter((s) => s.count > 0);
    return {
      byStatus,
      firstRows: rows.slice(0, FIRST_ROWS).map((r) => ({
        id: r.id,
        invoiceNumber: r.invoiceNumber,
        date: r.invoiceDate ? localIsoDate(r.invoiceDate, tz) : null,
        supplierName: r.supplierName,
        supplierBusinessId: r.supplierBusinessId,
        exclVatAgorot: agorot(r.totalExclVat),
        vatAgorot: agorot(r.vatAmount),
        inclVatAgorot: agorot(r.totalInclVat),
        status: r.status as (typeof CONTENT_STATUSES)[number],
        openGapAgorot: agorot(gaps.get(r.id) ?? '0.00'),
      })),
    };
  }),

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
  // G-09 (round 14 M5 / rounds 15–16): a page "checked together" into another invoice of the
  // same document is exported once, AS its carrier — never its own row; the carrier carries
  // the document's number and date (carrierDocuments). Round 16 (#3): every filter is on
  // plain columns (the period on invoice_date) — a per-row subquery in WHERE priced the
  // statement past the JIT threshold (≈1.3 s of compile on every export). An UNDATED carrier
  // comes in through its own narrow branch and is placed by its pages' date.
  const base = and(
    eq(invoices.restaurantId, restaurantId),
    inArray(invoices.status, [...EXPORTABLE_INVOICE_STATUSES]),
    notDuplicate,
    notConfirmedCopySql,
    isPurchaseSql('invoices'),
    notIncludedSql,
  );
  const pick = {
    id: invoices.id,
    supplierId: invoices.supplierId,
    ownNumber: invoices.invoiceNumber,
    ownDate: invoices.invoiceDate,
    supplierName: suppliers.name,
    supplierBusinessId: suppliers.businessId,
    supplierVatRate: suppliers.vatRate,
    totalExclVat: invoices.totalExclVat,
    vatAmount: invoices.vatAmount,
    totalInclVat: invoices.totalInclVat,
    status: invoices.status,
    ocrConfidence: invoices.ocrConfidence,
    carrierOfRaw: carrierOfRawSql,
  };
  const scoped = and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, restaurantId));
  const [dated, undatedCarriers] = await Promise.all([
    db.select(pick).from(invoices).leftJoin(suppliers, scoped)
      .where(and(base, gte(invoices.invoiceDate, fromDate), lte(invoices.invoiceDate, toDate))),
    db.select(pick).from(invoices).leftJoin(suppliers, scoped)
      .where(and(base, isNull(invoices.invoiceDate), isCarrierSql)),
  ]);
  const docs = await carrierDocuments(db, restaurantId, [...dated, ...undatedCarriers]);
  const rows = [...dated, ...undatedCarriers]
    .map(({ ownNumber, ownDate, carrierOfRaw: _raw, ...r }) => {
      const doc = docs.get(r.id);
      return {
        ...r,
        // the carrier's own number (a person's correction wins), else its document's first
        invoiceNumber: ownNumber ?? doc?.headNumber ?? null,
        // the carrier's own date, else its earliest dated page
        invoiceDate: ownDate ?? doc?.headDate ?? null,
        /** G-09: the pages a carrier holds (live members only); null for an ordinary invoice. */
        carrierOf: doc && doc.members.length > 0 ? doc.members : null,
      };
    })
    .filter((r) => r.invoiceDate !== null && r.invoiceDate >= fromDate && r.invoiceDate <= toDate)
    .sort((a, b) => a.invoiceDate!.getTime() - b.invoiceDate!.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Checked invoices with no invoice date (OCR missed it) can't be placed in a
  // period, so no export carries them. Count the ones created in this period so
  // the UI can warn the bookkeeper instead of silently dropping them.
  const undated = await undatedRows(db, restaurantId, fromDate, toDate, and(inArray(invoices.status, [...EXPORTABLE_INVOICE_STATUSES]), notDuplicate, notConfirmedCopySql)!);
  return { rows, tz, undatedCount: undated.length };
}

/** AU-10 · not a paper a person ruled the same as another: exporting it would reclaim its VAT twice. */
export const notConfirmedCopySql = sql`not ${confirmedCopySql('invoices')}`;
/** G-09 · the carrier's recorded group (raw.carrierOf), as stored; null for any other invoice. */
const carrierOfRawSql = sql<unknown>`(${invoices.ocrPayload} -> 'raw' -> 'carrierOf')`;
/** G-09 · this invoice records a group (a jsonb key test on its own row, no subquery). */
const isCarrierSql = sql`coalesce((${invoices.ocrPayload} -> 'raw') ? 'carrierOf', false)`;

/**
 * G-09 (round 14 M5): not a page included in a live carrier (exported as that carrier) — the
 * charts rule (includedInLiveCarrierSql), written as a bare NOT EXISTS so the planner makes it
 * an anti-join (round 17 #2): nested in NOT(… AND EXISTS) it stayed a per-row SubPlan that
 * priced every export statement past jit_above_cost. uuidOrNull is null when the key is
 * absent or malformed, so no paidWith ⇒ no match ⇒ not included.
 */
export const notIncludedSql = sql`not exists (select 1 from invoices c
   where c.restaurant_id = ${invoices.restaurantId}
     and c.id = ${uuidOrNull(sql`${invoices.ocrPayload} -> 'raw' -> 'paidWith' ->> 'invoiceId'`)})`;

export interface CarrierDocument {
  /** Live pages (raw.carrierOf by id, still pointing back via raw.paidWith), arrival order. */
  members: string[];
  /** The number the document printed first (its earliest page that printed one). */
  headNumber: string | null;
  /** The earliest page's date (of those that printed one). */
  headDate: Date | null;
}

/**
 * G-09 (rounds 15–16): for the carriers among `rows` (raw.carrierOf recorded), their live
 * pages — ONE query for the whole batch, never a subquery per row. A carrier exports under
 * its own number and date, else its document's (CarrierDocument).
 */
export async function carrierDocuments(
  db: import('@restomatch/db').Database,
  restaurantId: string,
  rows: ReadonlyArray<{ id: string; carrierOfRaw: unknown }>,
): Promise<Map<string, CarrierDocument>> {
  const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const out = new Map<string, CarrierDocument>();
  for (const r of rows) if (Array.isArray(r.carrierOfRaw)) out.set(r.id, { members: [], headNumber: null, headDate: null });
  const pairs = rows.flatMap((r) => (Array.isArray(r.carrierOfRaw) ? r.carrierOfRaw.filter(isUuid).map((m) => [r.id, m] as const) : []));
  if (pairs.length === 0) return out;
  const found = (await db.execute(sql`
    select p.carrier::text as carrier, m.id::text as id, m.invoice_number, m.invoice_date
      from (values ${sql.join(pairs.map(([c, m]) => sql`(${c}::uuid, ${m}::uuid)`), sql`, `)}) as p(carrier, member)
      join ${invoices} m on m.id = p.member and m.restaurant_id = ${restaurantId}
                        and m.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' = p.carrier::text
     order by m.created_at, m.id`)) as unknown as Array<{ carrier: string; id: string; invoice_number: string | null; invoice_date: string | Date | null }>;
  for (const f of found) {
    const doc = out.get(f.carrier)!;
    doc.members.push(f.id);
    if (doc.headNumber === null && f.invoice_number) doc.headNumber = f.invoice_number;
    if (doc.headDate === null && f.invoice_date) doc.headDate = new Date(f.invoice_date);
  }
  return out;
}

/**
 * G-09 (round 16 #3): the invoices matching `where` with no date to place them in a period
 * — no invoice_date and, for a carrier, no dated page either — created in [start, end].
 * Included pages are never among them (exported as their carrier). One plain query plus one
 * batched page lookup for the carriers among them; arrival order.
 */
export async function undatedRows(
  db: import('@restomatch/db').Database,
  restaurantId: string,
  start: Date,
  end: Date,
  where: SQL,
): Promise<Array<{ id: string; totalInclVat: string | null; createdAt: Date }>> {
  const rows = await db
    .select({ id: invoices.id, totalInclVat: invoices.totalInclVat, createdAt: invoices.createdAt, carrierOfRaw: carrierOfRawSql })
    .from(invoices)
    .where(and(eq(invoices.restaurantId, restaurantId), isNull(invoices.invoiceDate), gte(invoices.createdAt, start), lte(invoices.createdAt, end), notIncludedSql, where))
    .orderBy(invoices.createdAt, invoices.id);
  const docs = await carrierDocuments(db, restaurantId, rows);
  return rows.filter((r) => !docs.get(r.id)?.headDate).map(({ carrierOfRaw: _raw, ...r }) => r);
}

/**
 * G-09 (round 16 #3): the invoices matching `where` placed in [start, end] by their document
 * date, else their arrival (COALESCE(invoice_date, created_at)) — plain columns for every
 * invoice, plus a narrow branch for undated carriers placed by their pages' date. Included
 * pages are never among them. Arrival order.
 */
export async function placedInPeriodRows(
  db: import('@restomatch/db').Database,
  restaurantId: string,
  start: Date,
  end: Date,
  where: SQL,
): Promise<Array<{ id: string; totalInclVat: string | null; createdAt: Date }>> {
  const pick = { id: invoices.id, totalInclVat: invoices.totalInclVat, createdAt: invoices.createdAt, carrierOfRaw: carrierOfRawSql };
  const placed = sql`COALESCE(${invoices.invoiceDate}, ${invoices.createdAt})`;
  const scope = and(eq(invoices.restaurantId, restaurantId), notIncludedSql, where);
  const [plain, undatedCarriers] = await Promise.all([
    db.select(pick).from(invoices).where(and(
      scope,
      sql`not (${invoices.invoiceDate} is null and ${isCarrierSql})`,
      sql`${placed} >= ${start.toISOString()}::timestamptz`,
      sql`${placed} <= ${end.toISOString()}::timestamptz`,
    )),
    db.select(pick).from(invoices).where(and(scope, isNull(invoices.invoiceDate), isCarrierSql)),
  ]);
  const docs = await carrierDocuments(db, restaurantId, undatedCarriers);
  const kept = undatedCarriers.filter((r) => {
    const at = docs.get(r.id)?.headDate ?? r.createdAt;
    return at >= start && at <= end;
  });
  return [...plain, ...kept]
    .map(({ carrierOfRaw: _raw, ...r }) => r)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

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
  return new Map((await openGapRows(db, restaurantId, invoiceIds)).map((r) => [r.invoiceId, r.amount]));
}

/** One basis, or 'mixed' when the gap types of a sum are on several. */
function basisOfTypes(types: readonly string[]): VatBasis | 'mixed' {
  const bases = new Set(types.map(vatBasisOf));
  return bases.size > 1 ? 'mixed' : ([...bases][0] ?? 'excl');
}

/** The open ₪ of each invoice, and the types of the gaps that add to it. */
async function openGapRows(
  db: import('@restomatch/db').Database,
  restaurantId: string,
  invoiceIds: string[],
): Promise<{ invoiceId: string; amount: string; types: string[] }[]> {
  if (invoiceIds.length === 0) return [];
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
      types: sql<string[] | null>`array_agg(distinct ${discrepancies.type}::text) filter (where coalesce(${discrepancies.deltaAmount}, 0) <> 0)`,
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
  return rows.map((r) => ({ invoiceId: r.invoiceId as string, amount: r.amount, types: r.types ?? [] }));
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
