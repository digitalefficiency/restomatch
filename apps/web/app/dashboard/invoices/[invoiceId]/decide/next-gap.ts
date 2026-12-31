import type { Locale } from '@/lib/i18n/config';
import type { invoices } from '@/lib/i18n/messages/invoices';
import type { Translator } from '@/lib/i18n/translate';
import type { GapRole, QueueRow } from '@/lib/invoices/types';
import { roleWord } from '@/lib/invoices/words';
import { nextToDecide } from '@/app/dashboard/approvals/gap-decision';

/** The next gap the viewer may decide: which one, on which invoice, and at whom it waits. */
export interface NextGap {
  id: string;
  invoiceId: string;
  /** The role the desk groups it under (an unrouted gap is the manager's). */
  routing: GapRole;
}

/** The queue read the next gap comes from: every role's rows, at the read's cap (`routers/approvals.ts`, limit ≤ 100). */
export const NEXT_GAP_READ = { scope: 'all', limit: 100 } as const;

/** The roles the server lets read the queue (it refuses the others): no other role is ever asked about a next gap. */
const QUEUE_ROLES: ReadonlySet<string> = new Set<GapRole>(['owner', 'manager', 'bookkeeper']);
export const mayReadQueue = (viewerRole: string | null): boolean => viewerRole !== null && QUEUE_ROLES.has(viewerRole);

/**
 * The next gap out of `approvals.myQueue(NEXT_GAP_READ)`, in the desk's own order (the export's `nextToDecide`: the
 * viewer's own first, blocking first, the longest wait first), past the gaps decided here (`exclude`) and those with no
 * invoice to open.
 */
export function nextGapOf(rows: readonly QueueRow[], viewerRole: string | null, exclude: Iterable<string> = []): NextGap | null {
  const row = nextToDecide(rows, viewerRole, { withInvoice: true, exclude });
  return row?.invoiceId ? { id: row.id, invoiceId: row.invoiceId, routing: row.routing } : null;
}

/**
 * The next gap's address: its invoice's screen with the origin the person came from, and without the list's `view` and
 * `month`, since it may be in another place or month (the screen works the month out from the invoice's date).
 */
export function nextGapHref(next: Pick<NextGap, 'invoiceId'>, from: string | null): string {
  const path = `/dashboard/invoices/${encodeURIComponent(next.invoiceId)}`;
  return from ? `${path}?${new URLSearchParams({ from }).toString()}` : path;
}

/** The button's words: "לפער הבא שמחכה לכם", "לפער הבא, אצל הניהול"; the bookkeeper's gap names no role (decide.ts). */
export function nextGapLabel(
  next: Pick<NextGap, 'routing'>,
  viewerRole: string | null,
  t: Translator<(typeof invoices)['he']>,
  locale: Locale,
): string {
  if (next.routing === viewerRole) return t('decide.actions.nextMine');
  if (next.routing === 'bookkeeper') return t('decide.actions.nextPlain');
  return t('decide.actions.nextAt', { role: roleWord(next.routing, 'the', locale) });
}
