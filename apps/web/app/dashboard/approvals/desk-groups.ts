/**
 * INV-04 slice 2 · the desk's rows by who decides (WORKPLAN INV-04 slice 2; SPEC §5.2, §5.5). The viewer's own group
 * comes first ("אצלכם"), then the other roles in the places' order (`placeOrder`, the list's and the invoice
 * screen's); inside a group, the gaps routed to the role before the unrouted ones, then blocking before warning and
 * the longest wait first (`compareInDeskOrder`, on INV-00's `compareGaps`). A group's count and ₪ are the server's (`queueSummary.byRouting`), never a sum of the loaded rows: the
 * desk loads pages of 50 and a later page's rows slot into their groups when they come. Rows are grouped by
 * `row.routing`, the role the server counts them in (a gap with no routed role is the manager's), so a group's rows
 * and its count agree. Pure: state and the viewer in, groups out; it fetches nothing.
 *
 * "The next gap after a decision" is the exported decision's `nextToDecide` (WORKPLAN S9: one order, the one the desk
 * itself uses): the first gap the viewer may decide, own routing first — never a row the viewer may only read.
 */
import { placeOrder, roleOfPlace } from '@/lib/invoices/places';
import type { GapRole } from '@/lib/invoices/types';
import { liveRows, type DeskState } from './desk-state';
import type { QueueItem, QueueSummary } from './desk-types';
import { compareInDeskOrder, nextToDecide } from './gap-decision/next-gap';

/** One routing of the open gaps, as the server counts it (`queueSummary.byRouting`). */
export type RoutingEntry = QueueSummary['byRouting'][number];

const GAP_ROLES: readonly GapRole[] = ['owner', 'manager', 'bookkeeper'];

/** The viewer's role when it decides gaps (owner, manager, bookkeeper); null for any other role or no session. */
export function gapRoleOf(viewerRole: string | null | undefined): GapRole | null {
  return GAP_ROLES.find((r) => r === viewerRole) ?? null;
}

/** The roles in the order the desk shows their groups: the viewer's own first, then the others (owner, manager,
 *  bookkeeper), as `placeOrder` has them. A viewer who decides no gap reads the owner's order. */
export function roleOrder(viewerRole: string | null | undefined): GapRole[] {
  return placeOrder(gapRoleOf(viewerRole) ?? 'owner')
    .map((p) => roleOfPlace(p))
    .filter((r): r is GapRole => r != null);
}

/** A group of the desk: the open gaps routed to one role. */
export interface RoleGroup {
  kind: 'role';
  role: GapRole;
  /** The viewer's own routing ("אצלכם"). */
  mine: boolean;
  /** The viewer may decide gaps routed here. */
  canAct: boolean;
  /** The server's count of the open gaps routed here, under the desk's filters, and of them the unrouted ones. */
  count: number;
  unroutedCount: number;
  /** Their claimable ₪ by VAT basis, integer agorot (the server's). */
  openAgorot: RoutingEntry['openAgorot'];
  /** The loaded rows routed here (hidden ones aside: decided here and settled), in the group's order. */
  rows: QueueItem[];
}

/** A group of the desk. "הוחלט היום" joins as its own kind in slice 7. */
export type DeskGroup = RoleGroup;

const NO_AGOROT: RoutingEntry['openAgorot'] = { excl: 0, incl: 0, vat: 0 };

/**
 * The desk's groups for the viewer, in order. The viewer's own group is always there (it may be empty: "nothing is
 * waiting for you"); another role's group shows when the server counts gaps there or rows routed there are loaded.
 */
export function groupsOf(s: DeskState, viewerRole: string | null | undefined): DeskGroup[] {
  const viewer = gapRoleOf(viewerRole);
  const entries = new Map(s.summary.byRouting.map((e) => [e.role, e] as const));
  const visible = s.items.filter((x) => !s.hidden.has(x.id));
  const byDesk = compareInDeskOrder(viewer ?? 'owner');
  const groups: DeskGroup[] = [];
  for (const role of roleOrder(viewerRole)) {
    // Inside a group: the gaps routed to the role before the unrouted ones, then blocking first, the longest wait first.
    const rows = visible.filter((x) => x.routing === role).sort(byDesk);
    const entry = entries.get(role);
    const own = viewer != null && role === viewer;
    if (!own && rows.length === 0 && (entry?.count ?? 0) === 0) continue;
    groups.push({
      kind: 'role',
      role,
      mine: entry?.mine ?? own,
      canAct: entry?.canAct ?? (rows.some((x) => x.canAct !== false) || viewer === 'owner' || own),
      count: entry?.count ?? 0,
      unroutedCount: entry?.unroutedCount ?? 0,
      openAgorot: entry?.openAgorot ?? NO_AGOROT,
      rows,
    });
  }
  return groups;
}

/** The visible rows (hidden ones aside) in the desk's order: group by group, each in its order. The selectors that
 *  step, count and pick the current row read this order. */
export function orderedRows(s: DeskState, viewerRole: string | null | undefined): QueueItem[] {
  return groupsOf(s, viewerRole).flatMap((g) => g.rows);
}

/** The next gap after deciding: the first the viewer may decide (own routing first, blocking first, the longest
 *  wait first), never one in `exclude`; null when the viewer may decide none of the loaded rows. */
export function nextAfterDecision(
  s: DeskState,
  viewerRole: string | null | undefined,
  exclude: Iterable<string> = [],
): string | null {
  return nextToDecide(liveRows(s), viewerRole, { exclude })?.id ?? null;
}

/** The server's count of every open gap under the desk's filters, all routings (the head's and "N מתוך M"'s total). */
export function serverOpenTotal(summary: Pick<QueueSummary, 'byRouting'>): number {
  return summary.byRouting.reduce((n, e) => n + e.count, 0);
}
