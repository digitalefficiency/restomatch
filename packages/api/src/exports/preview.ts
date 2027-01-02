import { creditNoteDocumentSql, creditNoteWaitingSql, recordedDeliveryNoteSql } from '@restomatch/charts';
import { and, creditNotes, eq, gte, inArray, invoices, lte, not, sql, type Database } from '@restomatch/db';
import { isFeatureOn } from '../lib/featureGate';
import { carrierCoverageMany } from '../documents/resolve';
import { fetchInvoices, notConfirmedCopySql, placedInPeriodRows, unacceptedDuplicate, undatedRows } from '../routers/exports';
import { EXPORTABLE_INVOICE_STATUSES, exportPeriodBounds } from './period';

/**
 * W3-05b · `exports.preview`: what an accounting export of [from, to] will hold,
 * and every invoice of the period it will NOT hold, by reason, BEFORE the
 * download. The included set is exactly `fetchInvoices` (the CSV / 1000 file's
 * own query), so the preview can never disagree with the file.
 *
 * Money is integer agorot, summed from the NUMERIC(12,2) strings (no float math).
 * Read-only; every query is scoped by `restaurant_id`.
 */

/** Why an invoice of the period is not in the file (or not in the 1000 file). */
export type ExcludedReason =
  /** Not checked yet (in OCR, or parsed and not matched): the numbers may still change. */
  | 'notChecked'
  /** A supplier's credit note not recorded yet: no purchase, and no credit in the file either. */
  | 'creditNote'
  /** Flagged as a duplicate copy and not waived, or ruled a copy by a person (AU-10): exporting it would book the purchase twice. */
  | 'duplicate'
  /** Checked but no invoice date (OCR missed it): it can't be placed in a period. */
  | 'undated'
  /** In the CSV, but the 1000 file needs an invoice number and a total. */
  | 'notInUniform';

export const EXCLUDED_REASONS: readonly ExcludedReason[] = ['notChecked', 'creditNote', 'duplicate', 'undated', 'notInUniform'];

/** At most this many ids per reason (for fix links); `count` is always the full number. */
export const PREVIEW_ID_LIMIT = 20;

export interface ExcludedGroup {
  reason: ExcludedReason;
  count: number;
  /** Σ total incl. VAT of the group, integer agorot (a missing total counts 0). */
  totalInclVatAgorot: number;
  invoiceIds: string[];
}

export interface ExportPreview {
  from: string;
  to: string;
  /** Invoices in the file (= `invoicesCsv` rows). */
  invoiceCount: number;
  totalInclVatAgorot: number;
  vatAgorot: number;
  /** In the file with an open gap (`disputed`): the file's status column flags them. */
  disputedCount: number;
  /** Groups with count > 0 only, in EXCLUDED_REASONS order. */
  excluded: ExcludedGroup[];
  /** Credit notes recorded in the range: the file carries purchases only, so none of them is in it. */
  recordedCredits: number;
  /** The credits desk is on here: where a waiting credit note is recorded. */
  creditsDesk: boolean;
  /** In the file, but the supplier has no ח״פ (the 1000 file's field stays empty). */
  missingBusinessId: { count: number; supplierIds: string[] };
  /**
   * G-09 (round 15 M5): in the file at its carrier's printed total, which a person accepted
   * as SHORT of the document's lines when checking its pages together ("acceptShortTotal").
   * The file books what the carrier prints; this names those documents before the download.
   */
  shortTotal: { count: number; invoiceIds: string[] };
}

/** 2-dp NUMERIC string → integer agorot, exact. */
export function toAgorot(v: string | null | undefined): number {
  if (v == null || v === '') return 0;
  const neg = v.startsWith('-');
  const [int = '0', frac = ''] = v.replace('-', '').split('.');
  const ag = Number(int || '0') * 100 + Number((frac + '00').slice(0, 2));
  return neg ? -ag : ag;
}

const group = (reason: ExcludedReason, rows: ReadonlyArray<{ id: string; totalInclVat: string | null }>): ExcludedGroup => ({
  reason,
  count: rows.length,
  totalInclVatAgorot: rows.reduce((t, r) => t + toAgorot(r.totalInclVat), 0),
  invoiceIds: rows.slice(0, PREVIEW_ID_LIMIT).map((r) => r.id),
});

export async function computeExportPreview(db: Database, restaurantId: string, from: string, to: string): Promise<ExportPreview> {
  const { rows, tz } = await fetchInvoices(db, restaurantId, from, to);
  const { start, end } = exportPeriodBounds(from, to, tz);
  const exportable = [...EXPORTABLE_INVOICE_STATUSES];
  const dup = sql`exists ${unacceptedDuplicate(db, restaurantId)}`;
  const notDup = sql`not exists ${unacceptedDuplicate(db, restaurantId)}`;
  // G-09 (rounds 15–16): placed by the document's date (a carrier's own, else its earliest
  // dated page), never a page included in a carrier — the file's own rules (fetchInvoices),
  // on plain columns plus a narrow branch for undated carriers (no per-row subquery).
  const uncheckedWhere = and(not(inArray(invoices.status, exportable)), sql`not ${creditNoteDocumentSql('invoices')}`, sql`not ${recordedDeliveryNoteSql('invoices')}`, notConfirmedCopySql)!;
  const [notChecked, creditNote, flagged, ruledCopies, undated] = await Promise.all([
    placedInPeriodRows(db, restaurantId, start, end, uncheckedWhere),
    placedInPeriodRows(db, restaurantId, start, end, creditNoteWaitingSql('invoices')),
    placedInPeriodRows(db, restaurantId, start, end, and(inArray(invoices.status, exportable), dup, notConfirmedCopySql)!),
    // On its own: an OR with the finding's subquery made it run per row, past the JIT threshold.
    placedInPeriodRows(db, restaurantId, start, end, not(notConfirmedCopySql)),
    // The same rule as fetchInvoices' undatedCount (checked, no date, created in the period, not a duplicate).
    undatedRows(db, restaurantId, start, end, and(inArray(invoices.status, exportable), notDup, notConfirmedCopySql)!),
  ]);
  // The 1000 file's own filter (routers/exports.ts uniform1000): number + total required.
  const notInUniform = rows.filter((r) => !r.invoiceNumber || r.totalInclVat === null);
  const noBizId = rows.filter((r) => !r.supplierBusinessId);
  const [[credits], creditsDesk] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(creditNotes)
      .where(and(eq(creditNotes.restaurantId, restaurantId), gte(creditNotes.issuedOn, from), lte(creditNotes.issuedOn, to))),
    isFeatureOn(db, restaurantId, 'recovery'),
  ]);
  const supplierIds = [...new Set(noBizId.map((r) => r.supplierId).filter((s): s is string => !!s))];
  // G-09 (rounds 15–16): carriers whose printed total is short of their document's lines —
  // the answer's own coverage rule, judged on each group as it is now, in ONE query.
  const covered = await carrierCoverageMany(
    db,
    restaurantId,
    rows.filter((r) => r.carrierOf && r.carrierOf.length > 0).map((r) => ({ carrier: r.id, members: r.carrierOf! })),
  );
  const short = rows.filter((r) => covered.get(r.id)?.ok === false).map((r) => r.id);

  return {
    from,
    to,
    invoiceCount: rows.length,
    totalInclVatAgorot: rows.reduce((t, r) => t + toAgorot(r.totalInclVat), 0),
    vatAgorot: rows.reduce((t, r) => t + toAgorot(r.vatAmount), 0),
    disputedCount: rows.filter((r) => r.status === 'disputed').length,
    excluded: [
      group('notChecked', notChecked),
      group('creditNote', creditNote),
      group('duplicate', [...flagged, ...ruledCopies]),
      group('undated', undated),
      group('notInUniform', notInUniform),
    ].filter((g) => g.count > 0),
    recordedCredits: Number(credits?.n ?? 0),
    creditsDesk,
    missingBusinessId: { count: noBizId.length, supplierIds: supplierIds.slice(0, PREVIEW_ID_LIMIT) },
    shortTotal: { count: short.length, invoiceIds: short.slice(0, PREVIEW_ID_LIMIT) },
  };
}
