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
 *
 * INV-04 slice 7: "הוחלט היום" comes after the role groups (`decidedGroupOf`), and J/K, prev/next and "N מתוך M" walk
 * the open rows in this order and then its rows (`stepPickable`, `placeOf`).
 */
import { placeOrder, roleOfPlace } from '@/lib/invoices/places';
import type { GapRole } from '@/lib/invoices/types';
import { isOpenRow, liveRows, stepOpen, type DeskState } from './desk-state';
import type { DecidedItem, DecidedList, QueueItem, QueueSummary } from './desk-types';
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

/** A group of the desk's open rows. "הוחלט היום" is a group of its own kind (`DecidedGroup`), drawn after these. */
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

/* ───────────────────────────── INV-04 slice 7 · "הוחלט היום" ───────────────────────────── */

/** "הוחלט היום": today's decisions under the desk's filters, less the gaps still drawn among the open rows. */
export interface DecidedGroup {
  kind: 'decided';
  /** The server's count of today's decisions, less the gaps drawn in place. */
  count: number;
  /** Today's decisions as "N מתוך M" counts them, each gap once: the group's count, and the gaps decided here that are
   *  still drawn in place (they left the open count at once, optimistic, whether the server's read holds them yet or
   *  not). A gap drawn open again (an undo) is the open count's alone, though a stale read may still list it. */
  placeCount: number;
  /** Their ₪ by VAT basis (the server's sum of the decisions' amounts), less the gaps drawn in place. */
  amountAgorot: DecidedList['amountAgorot'];
  /** Newest first (the server's order). */
  rows: DecidedItem[];
}

/**
 * "הוחלט היום" for the desk (WORKPLAN INV-04 slice 7; SPEC §5.2, §5.5): INV-00's `approvals.decided` under the desk's
 * filters, read with the summary and kept apart from the paged rows. A gap the desk still draws among its rows (a
 * decision taken here while its undo lives, DS3-04 Q4; a gap decided elsewhere until it is put aside) stays there: the
 * live copy wins, so no gap is drawn twice, and its decision is left out of the group's count and ₪ until the row
 * settles. Null when the read did not come. Pure.
 */
export function decidedGroupOf(s: DeskState, decided: DecidedList | null | undefined): DecidedGroup | null {
  if (!decided) return null;
  const drawn = new Set(s.items.filter((x) => !s.hidden.has(x.id)).map((x) => x.id));
  const amountAgorot = { ...decided.amountAgorot };
  let inPlace = 0;
  const rows: DecidedItem[] = [];
  for (const r of decided.rows) {
    if (!drawn.has(r.id)) {
      rows.push(r);
      continue;
    }
    inPlace += 1;
    amountAgorot[r.decision.basis] = Math.max(0, amountAgorot[r.decision.basis] - r.decision.amountAgorot);
  }
  let doneHere = 0;
  for (const id of s.done.keys()) if (drawn.has(id)) doneHere += 1;
  const count = Math.max(0, decided.count - inPlace);
  return { kind: 'decided', count, placeCount: count + doneHere, amountAgorot, rows };
}

/**
 * J/K and "הפער הקודם" / "הפער הבא" over every group: the open rows in the desk's order, then the decided rows, no
 * wrap; a row decided here (its undo live) or elsewhere is passed over, as `stepOpen` does. While the server holds more
 * open gaps, a step forward from an open row never lands on a decided one (null: the caller loads the next page first);
 * from a decided row it walks the decided rows, or back to the open ones. From no row: the first (+1) or last (−1).
 */
export function stepPickable(
  s: DeskState,
  fromId: string | null,
  delta: 1 | -1,
  order: readonly QueueItem[],
  decidedIds: readonly string[],
): string | null {
  if (decidedIds.length === 0) return stepOpen(s, fromId, delta, order);
  const decided = new Set(decidedIds);
  const seq = [
    ...order.map((x) => ({ id: x.id, pick: isOpenRow(s, x.id) })),
    ...decidedIds.map((id) => ({ id, pick: true })),
  ];
  const at = fromId == null ? -1 : seq.findIndex((x) => x.id === fromId);
  let target: string | null = null;
  if (at < 0) {
    const picks = seq.filter((x) => x.pick);
    target = (delta > 0 ? picks[0] : picks[picks.length - 1])?.id ?? null;
  } else {
    for (let i = at + delta; i >= 0 && i < seq.length; i += delta) {
      if (seq[i]!.pick) {
        target = seq[i]!.id;
        break;
      }
    }
  }
  const fromDecided = fromId != null && decided.has(fromId);
  if (target != null && delta > 0 && s.hasMore && decided.has(target) && !fromDecided) return null;
  return target;
}

/** PageUp / PageDown step three gaps (the reference's own step). */
export const PAGE_STEP = 3;

/**
 * INV-04 slice 10 · Home / End / PageUp / PageDown (SPEC §5.2) over the rows J/K walk: the open rows in the desk's order,
 * then "הוחלט היום". While the server holds more open gaps the decided rows wait behind them (as J/K): End is then the
 * last loaded open row. From a row J/K pass over (decided here, its undo live, or decided elsewhere, drawn in place),
 * PageUp / PageDown count from its place among the open rows, never from an edge, and go nowhere when no row lies that
 * way; from no row, or an unknown one, from the edge. Null when there is no row to go to. The target may be the row already picked (the caller then moves the
 * focus to it). Pure.
 */
export function jumpTarget(
  s: DeskState,
  fromId: string | null,
  to: 'first' | 'last' | 'pageUp' | 'pageDown',
  order: readonly QueueItem[],
  decidedIds: readonly string[],
): string | null {
  const open = order.filter((x) => isOpenRow(s, x.id)).map((x) => x.id);
  const fromDecided = fromId != null && decidedIds.includes(fromId);
  const seq = s.hasMore && !fromDecided ? open : [...open, ...decidedIds];
  if (seq.length === 0) return null;
  if (to === 'first') return seq[0]!;
  if (to === 'last') return seq[seq.length - 1]!;
  const at = fromId != null ? seq.indexOf(fromId) : -1;
  // A row drawn in place but not walked: the open rows before it; the next row after it is then seq[before]. With no
  // row that way (it is the last, or the first), nothing: as J and K there, never a step the other way.
  const drawnAt = at < 0 && fromId != null ? order.findIndex((x) => x.id === fromId) : -1;
  const before = drawnAt >= 0 ? order.slice(0, drawnAt).filter((x) => isOpenRow(s, x.id)).length : -1;
  if (before >= 0 && (to === 'pageDown' ? before >= seq.length : before === 0)) return null;
  const base = at >= 0 ? at : before >= 0 ? (to === 'pageDown' ? before - 1 : before) : to === 'pageDown' ? -1 : seq.length;
  return seq[Math.max(0, Math.min(seq.length - 1, base + (to === 'pageDown' ? PAGE_STEP : -PAGE_STEP)))] ?? null;
}

/**
 * "N מתוך M" over every group (SPEC §5.1: "the place counted over every group"): the open rows in the desk's order, then
 * "הוחלט היום". M is the server's open count over every routing (at least the loaded open rows) plus today's decisions,
 * each gap once (`placeCount`: a gap decided here leaves the open count at once and joins the server's decided count when
 * it is read again, its row in place for the undo meanwhile), so M holds through a decision and its undo window. A
 * decided gap's place comes after every open gap, those not loaded yet included. Null for a row that is neither open
 * nor in the group (decided here or elsewhere and drawn in place: the evidence says "הוחלט" then).
 */
export function placeOf(
  s: DeskState,
  id: string | null,
  order: readonly QueueItem[],
  decided: Pick<DecidedGroup, 'placeCount' | 'rows'> | null,
): { index: number; total: number } | null {
  if (id == null) return null;
  const open = order.filter((x) => isOpenRow(s, x.id));
  const openTotal = Math.max(serverOpenTotal(s.summary), open.length);
  const decidedRows = decided?.rows ?? [];
  const total = openTotal + Math.max(decided?.placeCount ?? 0, decidedRows.length);
  const i = open.findIndex((x) => x.id === id);
  if (i >= 0) return { index: i + 1, total };
  const j = decidedRows.findIndex((x) => x.id === id);
  return j >= 0 ? { index: openTotal + j + 1, total } : null;
}
