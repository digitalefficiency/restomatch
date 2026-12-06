/**
 * INV-04 · the order of "the next gap the viewer may decide" (WORKPLAN S9): the viewer's own routing first, blocking
 * before warning, the longest wait first, and after the own routing the other roles in the desk's order of groups
 * (`compareInDeskOrder`, on INV-00's `compareGaps` and `placeOrder`), so the next gap is the next one the desk shows;
 * restricted to the gaps the viewer may decide now: `canAct` from the server, not decided here, and no page question open on the invoice
 * (the server refuses a decision while one is, #190). The invoice screen asks it for its "next gap" button (INV-05,
 * from `approvals.myQueue({ scope: 'all' })`); the desk asks it after a decision once its rows are grouped by who
 * decides (INV-04 slice 2). Pure: rows and the viewer in, rows out; it fetches nothing and reads no page.
 */
import { compareGaps, placeOrder, roleOfPlace } from '@/lib/invoices/places';
import type { GapRole } from '@/lib/invoices/types';
import { decisionBlockOf } from '../desk-facts';
import type { QueueItem } from '../desk-types';

/** The row facts the order reads (a queue row satisfies it). */
export type NextGapRow = Pick<
  QueueItem,
  'id' | 'severity' | 'since' | 'createdAt' | 'waitingOn' | 'routing' | 'canAct' | 'invoiceId' | 'pageQuestion'
>;

/** The roles that decide gaps; any other viewer (a receiver, a chef, no session) decides none. */
const GAP_ROLES: ReadonlySet<string> = new Set<GapRole>(['owner', 'manager', 'bookkeeper']);

function gapRoleOf(viewerRole: string | null | undefined): GapRole | null {
  return viewerRole != null && GAP_ROLES.has(viewerRole) ? (viewerRole as GapRole) : null;
}

export interface NextGapOptions {
  /** Gaps already decided here (in flight, or their undo is live): never "next". */
  exclude?: Iterable<string>;
  /** Only gaps on an invoice (`invoiceId` set): a host that opens the next gap's invoice screen (INV-05) cannot open
   *  a gap whose match run has none. Default false. */
  withInvoice?: boolean;
}

/**
 * The gaps `viewerRole` may decide, in the order a decision moves through them: own routing first (`waitingOn` is the
 * viewer's role), blocking before warning, the longest wait (`since`) first. The owner may decide every gap, so the
 * owner's list holds the other roles' gaps after the owner's own.
 */
export function decidableInOrder<R extends NextGapRow>(
  rows: readonly R[],
  viewerRole: string | null | undefined,
  opts: NextGapOptions = {},
): R[] {
  const viewer = gapRoleOf(viewerRole);
  if (!viewer) return [];
  const skip = new Set(opts.exclude ?? []);
  const candidates = rows.filter(
    (r) => r.canAct !== false && !skip.has(r.id) && decisionBlockOf(r) == null && (!opts.withInvoice || r.invoiceId != null),
  );
  return [...candidates].sort(compareInDeskOrder(viewer));
}

/**
 * The desk's order of gaps for `viewer` (its groups, top to bottom): the viewer's own routing first, then the other
 * roles in the places' order (`placeOrder`); inside a role, the gaps routed to it before the unrouted ones (a gap with
 * no routed role reads as the manager's); then blocking first, the longest wait first (`compareGaps`). The desk draws
 * its rows in it, and "the next gap" walks it (S9: one order, the one the desk itself uses).
 */
export function compareInDeskOrder(viewer: GapRole): (a: OrderRow, b: OrderRow) => number {
  const rank = new Map<GapRole, number>();
  placeOrder(viewer).forEach((p) => {
    const r = roleOfPlace(p);
    if (r && !rank.has(r)) rank.set(r, rank.size);
  });
  const routed = (x: OrderRow) => (x.waitingOn === x.routing ? 0 : 1);
  return (a, b) => (rank.get(a.routing) ?? 9) - (rank.get(b.routing) ?? 9) || routed(a) - routed(b) || compareGaps(a, b);
}

/** The row facts the desk's order reads. */
export type OrderRow = Pick<QueueItem, 'id' | 'severity' | 'since' | 'createdAt' | 'waitingOn' | 'routing'>;

/** The next gap `viewerRole` may decide (the first of `decidableInOrder`), or null when there is none. */
export function nextToDecide<R extends NextGapRow>(
  rows: readonly R[],
  viewerRole: string | null | undefined,
  opts: NextGapOptions = {},
): R | null {
  return decidableInOrder(rows, viewerRole, opts)[0] ?? null;
}
