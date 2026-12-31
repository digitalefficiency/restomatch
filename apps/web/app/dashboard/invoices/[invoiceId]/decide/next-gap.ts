import type { Locale } from '@/lib/i18n/config';
import type { invoices } from '@/lib/i18n/messages/invoices';
import type { Translator } from '@/lib/i18n/translate';
import type { GapRole, QueueRow } from '@/lib/invoices/types';
import { orderGaps } from '@/lib/invoices/places';
import { roleWord } from '@/lib/invoices/words';
import { decidableInOrder } from '@/app/dashboard/approvals/gap-decision';
import { decidesHere } from './takes';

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
export const mayReadQueue = (viewerRole: string | null): viewerRole is GapRole => viewerRole !== null && QUEUE_ROLES.has(viewerRole);

/** What the desk's store knows of the gaps. */
interface Known {
  done: ReadonlyMap<string, unknown>;
  inFlight: ReadonlySet<string>;
  elsewhere: ReadonlyMap<string, unknown>;
  hidden: ReadonlySet<string>;
}

/** The gaps decided in this tab, by the one before the screen or by someone else, that the queue may still have as open.
 *  Not those it held for `settled` before the queue was read: when the rows have one all the same, it is open again (an
 *  undo whose answer was lost). */
export const decidedMeanwhile = ({ done, inFlight, elsewhere, hidden }: Known, settled: ReadonlySet<string>): string[] => [
  ...done.keys(),
  ...inFlight,
  ...elsewhere.keys(),
  ...[...hidden].filter((id) => !settled.has(id)),
];

/**
 * The next gap out of `approvals.myQueue(NEXT_GAP_READ)`: the first in the desk's own order (the export's), past the
 * gaps decided here (`exclude`), those with no invoice to open, and an arrival with no order, which has nothing to
 * decide. When it is on the invoice at hand (`here`), it is the gap the screen goes on to by itself, INV-00's first of
 * the invoice: the desk goes role by role, and the button would name one gap while the dock's filled button holds
 * another.
 */
export function nextGapOf(
  rows: readonly QueueRow[],
  viewerRole: string | null,
  { exclude = [], here }: { exclude?: Iterable<string>; here?: string } = {},
): NextGap | null {
  if (!mayReadQueue(viewerRole)) return null;
  const open = decidableInOrder(rows.filter(decidesHere), viewerRole, { withInvoice: true, exclude });
  const first = open[0]?.invoiceId === here ? orderGaps(open.filter((r) => r.invoiceId === here), viewerRole)[0] : open[0];
  return first?.invoiceId ? { id: first.id, invoiceId: first.invoiceId, routing: first.routing } : null;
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
