/**
 * INV-04 slice 2 · the desk's "ניקוי הסינון" addresses (SPEC §5.5). Pure: the browser's search string in, an address out.
 * The invoice chip drops `invoice` alone; the empty state's way out drops every filter (the invoice and the view
 * filters). Everything else stays as it came: `sel` (the gap the desk opened on), the density `d`, the other view keys.
 */

/** The address keys that filter the desk: the invoice it opened on, and the view filters (lib/components/views). */
/**
 * The filtered empty state's title (SPEC §5.5): the invoice alone (`?invoice=` and no view filter) reads "כל הפערים
 * בחשבונית טופלו"; any view filter, which may hide the invoice's other gaps, reads "אין פער פתוח בסינון הזה". Never
 * "הכול מטופל" while a filter is set.
 */
export function filteredTitleKey(invoice: boolean, viewFiltered: boolean): 'desk.landingDone' | 'desk.emptyFiltered' {
  return invoice && !viewFiltered ? 'desk.landingDone' : 'desk.emptyFiltered';
}

export const FILTER_KEYS = ['invoice', 'sup', 'cat', 'type', 'sev', 'st'] as const;

/** The address as the browser has it now (`location.search`) with the keys in `drop` removed, the rest in their order:
 *  the desk moves `sel` with `history.replaceState`, so the server render's parameters are stale by then. */
export function clearedHref(search: string, drop: readonly string[], path: string): string {
  const params = new URLSearchParams(search);
  for (const key of drop) params.delete(key);
  const q = params.toString();
  return q ? `${path}?${q}` : path;
}
