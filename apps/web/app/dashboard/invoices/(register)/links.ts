import { parseView, type ViewParam } from '@/lib/invoices/places';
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

/** The list on another month (0 = this month, -1 = the previous one); no view and no open summary. */
export function monthHref(monthOffset: number): string {
  return `${LIST_HREF}?month=${monthOffset}`;
}

/**
 * The invoice's page. It carries the place the person looks at (a place id), or the row's own place
 * in the whole month and in an old view that covers several places, so `[` and `]` walk that place.
 */
export function invoiceHref(row: Pick<RegisterRow, 'id' | 'place'>, view: ViewParam | null, monthOffset: number): string {
  const params = new URLSearchParams({ from: 'register' });
  const place = view != null && view === row.place ? view : row.place;
  if (place != null && parseView(place) != null) params.set('view', place);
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
