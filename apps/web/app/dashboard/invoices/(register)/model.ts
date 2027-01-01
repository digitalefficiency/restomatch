import type { Locale } from '@/lib/i18n/config';
import type { GapRole, InvoiceListOutput, InvoiceListRow, MonthOpenGaps, PlaceSummary } from '@/lib/invoices/types';

/**
 * INV-02 · what the invoices list draws. Every fact comes from `invoices.list` as the server sent
 * it (integer agorot, dates as `Date`); the places, their order and their sums are never worked
 * out here (`lib/invoices/places.ts`), and the words of a gap are `lib/invoices/words.ts`.
 */

/** One invoice of the month, exactly as `invoices.list` returns it. */
export type RegisterRow = InvoiceListRow;

/**
 * Why an invoice still waits for a person (`invoices.needsLines`): its read failed, it was read
 * without lines, or it is held for a check. Its row says this in place of the link sentence.
 */
export type UnreadReason = 'ocr_failed' | 'no_lines' | 'held';

/** The month the client draws. */
export interface ListData {
  /** Every row the server sent, an `included` page too (the screen draws none of those). */
  rows: RegisterRow[];
  places: PlaceSummary[];
  open: MonthOpenGaps;
  /** On the present month: the newest earlier one that still holds gaps of the viewer's own, and how many. */
  earlier: InvoiceListOutput['earlier'];
  /** The month's total, incl. VAT: the "כל החודש" card. */
  totalInclVatAgorot: number;
}

/** What the words of a row need beside the row. */
export interface RowContext {
  viewer: GapRole;
  now: Date;
  /** The restaurant's zone (`invoices.list` `timeZone`). */
  timeZone: string;
  locale: Locale;
  /** By invoice id; a row that is not here waits for nobody's reading. */
  unread: Readonly<Record<string, UnreadReason>>;
  /** Consolidated invoices are released for payment here (the feature `consolidatedMatch`). */
  releases?: boolean;
}
