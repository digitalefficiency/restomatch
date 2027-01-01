import { EMPTY_TABLE_STATE, writeTableState, type TableUrlState } from '@/lib/components/table/urlState';
import type { ViewParam } from '@/lib/invoices/places';
import type { RegisterRow } from './model';

/**
 * INV-02 · every address the invoices list writes (seams S4 and S8). The invoice screen reads
 * `from`, `view` and `month` for its way back and for the keys `[` `]`; the approvals desk reads
 * `invoice` and `sel`. Pure.
 */

export const LIST_HREF = '/dashboard/invoices';
/** The approvals desk with nothing selected ("למסך האישורים"). */
export const DESK_HREF = '/dashboard/approvals';
/** The inbox's own list of documents to check (the view "נכנסות"). */
export const INBOX_HREF = '/dashboard/inbox?filter=needs_review';

/** The list on another month (0 = this month, -1 = the previous one): the table keeps its columns and density, and no view and no summary go along. */
export function monthHref(monthOffset: number, { cols, density }: Partial<TableUrlState> = {}): string {
  const table = { ...EMPTY_TABLE_STATE, cols: cols ?? null, density: density ?? null };
  return `${LIST_HREF}?${writeTableState(table, new URLSearchParams({ month: String(monthOffset) })).toString()}`;
}

/**
 * The invoice's page. `view` goes along only when the person chose one: the pressed place, or the
 * row's own place under an old view that covers several. From the whole month there is none, so the
 * way back is the whole month and `[` `]` walk all of it.
 */
export function invoiceHref(row: Pick<RegisterRow, 'id' | 'place'>, view: ViewParam | null, monthOffset: number): string {
  const params = new URLSearchParams({ from: 'register' });
  if (view != null && row.place != null) params.set('view', row.place);
  params.set('month', String(monthOffset));
  return `${LIST_HREF}/${row.id}?${params.toString()}`;
}

/** The invoice's page from the list of invoices to complete (rows of every month). */
export function unreadHref(invoiceId: string): string {
  return `${LIST_HREF}/${invoiceId}?from=register&view=lines`;
}

/** "להחלטה": the approvals desk, open on this gap (seam S8). */
export function deskHref(invoiceId: string, gapId: string): string {
  return `${DESK_HREF}?${new URLSearchParams({ invoice: invoiceId, sel: gapId }).toString()}`;
}

/** "להחלטה על העמוד": a page of this invoice that is open in the inbox (G-09). */
export function pageQuestionHref(invoiceId: string): string {
  return `/dashboard/inbox/compare?${new URLSearchParams({ invoice: invoiceId }).toString()}`;
}
