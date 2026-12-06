/**
 * INV-04 slice 2 · the desk's "ניקוי הסינון" addresses (SPEC §5.5). Pure: the page's search params in, an address out.
 * The invoice chip drops `invoice` alone; the empty state's way out drops every filter (the invoice and the view
 * filters). Everything else stays as it came: `sel` (the gap the desk opened on), the density `d`, the other view keys.
 */

/** The address keys that filter the desk: the invoice it opened on, and the view filters (lib/components/views). */
export const FILTER_KEYS = ['invoice', 'sup', 'cat', 'type', 'sev', 'st'] as const;

/** The desk's address with the keys in `drop` removed, the rest in their order. */
export function hrefWithout(
  sp: Readonly<Record<string, string | readonly string[] | undefined>>,
  drop: readonly string[],
  path = '/dashboard/approvals',
): string {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    if (drop.includes(key) || value == null) continue;
    for (const v of typeof value === 'string' ? [value] : value) out.append(key, v);
  }
  const q = out.toString();
  return q ? `${path}?${q}` : path;
}
