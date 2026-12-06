import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import type { Status as ResolutionStatus } from '@/lib/components/views/state';
import type {
  AgorotByBasis,
  DecisionRecord,
  GapRole,
  GapSeverity,
  Holding,
  InvoiceHoldingEntry,
} from '@/lib/invoices/types';

/**
 * INV-03 · the pay run's pure model (no React, no I/O): which group every held invoice sits in,
 * in which order, with which sums, and where "להחלטה" jumps.
 *
 * Two reads, each for what it owns (WORKPLAN, INV-03, "No server seam"):
 *  - `payRun.list` (unchanged): the hold reasons in the server's order, the dates, the sums and
 *    the counts. Its own `waitingFor` / `days` on a decision hold are NOT used: they are defined
 *    differently from the area's rule (the oldest finding, days from creation).
 *  - `invoices.holding` (INV-00): everything about who holds a row — the group's role, `mine`,
 *    `canAct`, the wait, the rule, `decideGapId`, the pass-on, `consolidated`, and the result of
 *    a decided gap on a payable row (`lastDecision`).
 *
 * Every sum is integer agorot (`Math.round(₪ × 100)`, as the server sums them); counts never
 * come from the number of rows of a total the server already counts (an invoice included in
 * another is listed and counted in no tile, no group and no sum).
 */

type Out = inferRouterOutputs<AppRouter>;
export type PayRunList = Out['payRun']['list'];
export type PayRunRow = PayRunList['rows'][number];
export type HoldReason = PayRunRow['holds'][number];
export type HoldKind = HoldReason['kind'];

/** Where an invoice sits by its FIRST hold reason (the server's order, `holdReasonsOf`). */
export type ReasonPlace = 'included' | 'holding' | 'link' | 'alloc' | 'other';

/**
 * "reason → group", one typed table of the ten hold reasons. A new hold kind on the server
 * fails the type check here until it has a place.
 *  - `holding`: a decision group, of `invoices.holding`'s role, while it returns a holding for
 *    the invoice (a gap of it still waits for a decision). The duplicate is the one reason that
 *    splits so: an undecided duplicate waits for a decision (the only rule that routes to the
 *    bookkeeper), a held copy with nothing left to decide sits with the other reasons.
 *  - `link`: "ממתינות לשיוך"; `alloc`: "חסר מספר הקצאה";
 *  - `other`: the last group, the reasons the mock-up does not draw (an open page among them);
 *  - `included`: at the end of the last group, outside every sum and count.
 */
export const PLACE_OF_REASON = {
  included_in: 'included',
  page_question: 'other',
  duplicate: 'holding',
  pending_link: 'link',
  awaiting_count: 'other',
  awaiting_question: 'other',
  awaiting_review: 'other',
  note_billed_twice: 'other',
  decision: 'holding',
  missing_allocation: 'alloc',
} as const satisfies Readonly<Record<HoldKind, ReasonPlace>>;

/** The groups, in no particular order: the viewer's own decisions, a role's, and the three others. */
export type GroupId = 'mine' | GapRole | 'link' | 'alloc' | 'other';

/** The order of the groups for every viewer (SPEC §6.3). */
export const GROUP_ORDER = ['mine', 'owner', 'manager', 'bookkeeper', 'link', 'alloc', 'other'] as const satisfies readonly GroupId[];
// Compile-time completeness: a new gap role on the server fails here until it has a place in the order
// (otherwise its rows would leave every group, and the groups would stop adding up to the held tile).
type MissingGroup = Exclude<GroupId, (typeof GROUP_ORDER)[number]>;
const groupOrderComplete: [MissingGroup] extends [never] ? true : never = true;
void groupOrderComplete;

export type GroupKind = 'decision' | 'link' | 'alloc' | 'other';

/** The dot before a group's name: red when one of its gaps blocks payment, amber when it waits for a person, grey otherwise. */
export type GroupDot = 'block' | 'warn' | 'neutral';

/** One held invoice as the screen draws it. */
export interface HeldRow {
  row: PayRunRow;
  /** The reason that placed it (the first in the server's order). */
  first: HoldReason;
  /** The other reasons, said as words in the row. */
  others: HoldReason[];
  /** `invoices.holding`'s entry; null when its call failed (the row then has no role). */
  entry: InvoiceHoldingEntry | null;
  /** The entry's holding (null: no gap waits for a decision, or no entry). */
  holding: Holding | null;
  /** The invoice's total incl. VAT, integer agorot. */
  agorot: number;
}

/** What the head of a decision group offers the viewer. */
export type GroupAction =
  /** "להחלטה" to the desk on one gap; `filled` on the first group the viewer may decide. */
  | { kind: 'decide'; invoiceId: string; gapId: string; filled: boolean }
  /** "לקריאה בלבד": the viewer may decide none of the group's gaps. */
  | { kind: 'readOnly' }
  /**
   * Every invoice of the group the viewer may decide waits for a page in the inbox first (the
   * server refuses its gaps until then): "להחלטה על העמוד", secondary, to that page (SPEC §2.7, §8.24).
   */
  | { kind: 'page'; invoiceId: string };

export interface Group {
  id: GroupId;
  kind: GroupKind;
  /** A decision group's role (the viewer's own for 'mine'); null for the three others. */
  role: GapRole | null;
  /** The held invoices of the group, in its order. */
  rows: HeldRow[];
  /** The last group only: invoices included in another invoice (in no count and no sum). */
  included: HeldRow[];
  /** Number of held invoices (never the included ones). */
  count: number;
  /** Σ their totals incl. VAT, integer agorot. */
  sumAgorot: number;
  dot: GroupDot;
  /** Decision groups only. */
  action: GroupAction | null;
}

/** One payable invoice ("ניתן לשלם"). */
export interface PayableRow {
  row: PayRunRow;
  entry: InvoiceHoldingEntry | null;
  agorot: number;
  /** The last decision in force on one of its gaps (the row's note), or null. */
  decision: DecisionRecord | null;
}

/** The sentence beside the tiles, summed from the invoices held for a decision (the decision groups). */
export interface HoldSum {
  kind: 'sum';
  /** Σ open gaps (the desk's rows) of those invoices. */
  gaps: number;
  /** Σ their open ₪ by VAT basis, integer agorot (a duplicate's is incl. VAT; never added across bases). */
  open: AgorotByBasis;
  /** Number of those invoices. */
  invoices: number;
  /** Σ their totals incl. VAT, integer agorot (an unknown total adds nothing). */
  invoiceAgorot: number;
  /** How many of those invoices have no total (`payRun.list` sends 0): the sentence then says the count, not ₪. */
  unknownInvoices: number;
}

/**
 * The sentence's three states (decision 6 said in words, so it must stay true):
 *  - `sum`: gaps of ₪X hold invoices of ₪Y;
 *  - `none`: no invoice is held for a decision ("אין פער שמחזיק חשבונית.");
 *  - `unknown`: an invoice `payRun.list` holds for a decision (or a duplicate) came back without
 *    `invoices.holding`'s entry (its call failed): no sum is printed rather than a short one.
 */
export type HoldSentence = HoldSum | { kind: 'none' } | { kind: 'unknown'; unread: number };

/** The credit to offset before paying (`totals.creditIls`), by VAT basis. */
export interface CreditByBasis {
  /** Σ of every row's `creditIls`, integer agorot (the server's own sum, included rows among them). */
  agorot: number;
  /** The same ₪ split by VAT basis; null when a row's split could not be proved (then no basis is guessed). */
  byBasis: AgorotByBasis | null;
}

export interface PayRunModel {
  groups: Group[];
  payable: PayableRow[];
  sentence: HoldSentence;
  /** Σ of the groups' sums and counts (the held tile's figures, to the agora). */
  heldAgorot: number;
  heldCount: number;
  /** Σ of the payable rows (the payable tile and the table's totals row). */
  payableAgorot: number;
  /** The restaurant's zone the entries count days in (null: no entry came back). */
  timeZone: string | null;
  credit: CreditByBasis;
}

/** ₪ (a shekel number at agora precision, as `payRun.list` returns it) → integer agorot. */
export const agorotOf = (ils: number): number => Math.round(ils * 100);

/**
 * A claim line still waiting for a decision: pending, not credit. The server's `UNDECIDED_STATUSES`
 * (= the lifecycle's `DISCREPANCY_DECIDABLE`), which `@restomatch/api` does not export (asked of INV-00
 * in the pull request); typed against the web's resolution statuses, so a renamed status fails the build.
 */
export const UNDECIDED_CLAIM_STATUSES = ['open', 'escalated'] as const satisfies readonly ResolutionStatus[];
const UNDECIDED_CLAIM = new Set<string>(UNDECIDED_CLAIM_STATUSES);

/**
 * A row's credit (`creditIls`) by VAT basis, integer agorot. The server sums the claim lines that
 * are neither a duplicate copy nor undecided (`payRunStatusOf`), each on its own basis, and never
 * says the split; it is rebuilt here from `claims` and accepted only when it adds up to `creditIls`
 * to the agora. Otherwise, when every non-duplicate claim line of the row is on one basis, the
 * whole credit is on it. Otherwise null: the basis is not known, and none is guessed.
 */
export function creditByBasis(row: Pick<PayRunRow, 'creditIls' | 'claims'>): AgorotByBasis | null {
  const want = agorotOf(row.creditIls);
  const out: AgorotByBasis = { excl: 0, incl: 0, vat: 0 };
  if (want <= 0) return out;
  const lines = row.claims.filter((c) => c.type !== 'DUPLICATE_INVOICE');
  for (const c of lines) if (!UNDECIDED_CLAIM.has(c.resolutionStatus)) out[c.basis] += agorotOf(c.amount);
  if (out.excl + out.incl + out.vat === want) return out;
  const bases = new Set(lines.map((c) => c.basis));
  const [only, ...more] = [...bases];
  if (only && more.length === 0) {
    const whole: AgorotByBasis = { excl: 0, incl: 0, vat: 0 };
    whole[only] = want;
    return whole;
  }
  return null;
}

/** How many rows have no total (`payRun.list` sends 0 for an invoice without one). */
export function unknownCount(rows: readonly { agorot: number }[]): number {
  return rows.reduce((n, r) => n + (r.agorot === 0 ? 1 : 0), 0);
}

/**
 * Every row's total is unknown: a sum over them reads "לא זמין", never ₪0.00. Not "the sum is 0": an
 * invoice and its credit note can cancel to a real ₪0.00, which prints as such.
 */
export function allUnknown(rows: readonly { agorot: number }[]): boolean {
  return rows.length > 0 && unknownCount(rows) === rows.length;
}

const SEVERITY_RANK: Readonly<Record<GapSeverity, number>> = { block: 0, warn: 1, info: 2 };

/** The place of one held row: its first reason's, the duplicate and the decision split by `holding`. */
export function placeOfRow(first: HoldReason, holding: Holding | null): 'included' | GroupId {
  const place = PLACE_OF_REASON[first.kind];
  if (place === 'holding') {
    // No holding: a held copy with nothing left to decide, or a decision whose holding could not be
    // read (its call failed, or it was decided between the two reads): no role, so no decision group.
    if (!holding) return 'other';
    return holding.mine ? 'mine' : holding.role;
  }
  return place;
}

/** An instant in ms, or null when missing or unreadable (a bad date must never break the order). */
function msOf(d: Date | string | null | undefined): number | null {
  if (d == null) return null;
  const t = (d instanceof Date ? d : new Date(d)).getTime();
  return Number.isFinite(t) ? t : null;
}

/** Earlier first; a missing or unreadable time last (a total order, as INV-00's `places.ts` sorts). */
function earlierFirst(a: Date | string | null | undefined, b: Date | string | null | undefined): number {
  const x = msOf(a);
  const y = msOf(b);
  if (x === y) return 0;
  if (x == null) return 1;
  if (y == null) return -1;
  return x - y;
}

const severityRank = (s: GapSeverity | null | undefined): number => (s != null ? (SEVERITY_RANK[s] ?? 3) : 3);

/** Decision groups: the longest wait first, then blocking before warning, then the due date, then the number. */
function byLongestWait(a: HeldRow, b: HeldRow): number {
  return earlierFirst(a.holding?.since, b.holding?.since) || severityRank(a.holding?.severity) - severityRank(b.holding?.severity) || byDue(a, b);
}

/** The other groups keep the server's order: the due date ascending (none last), then the date, then the number. */
function byDue(a: HeldRow, b: HeldRow): number {
  const da = a.row.dueDate;
  const db = b.row.dueDate;
  if (da !== db) {
    if (da == null) return 1;
    if (db == null) return -1;
    return da < db ? -1 : 1;
  }
  return (
    a.row.invoiceDate.localeCompare(b.row.invoiceDate) ||
    (a.row.invoiceNumber ?? '').localeCompare(b.row.invoiceNumber ?? '') ||
    a.row.invoiceId.localeCompare(b.row.invoiceId)
  );
}

function kindOf(id: GroupId): GroupKind {
  return id === 'link' || id === 'alloc' || id === 'other' ? id : 'decision';
}

/** The longest-waiting row of `rows` (the decision groups' order), or null when none. */
function longestWaiting(rows: readonly HeldRow[]): HeldRow | null {
  return rows.reduce<HeldRow | null>((best, r) => (best === null || byLongestWait(r, best) < 0 ? r : best), null);
}

/**
 * What the head of a decision group offers. "להחלטה" opens the `decideGapId` of the group's
 * longest-waiting invoice the viewer may decide, computed on its own (never "the first row"). An
 * invoice with a page open in the inbox is skipped: the server refuses its gaps until the page is
 * answered, and no screen sends a person to decide them (SPEC §2.7). When every invoice the viewer
 * may decide waits for its page, the head offers that page instead; when the viewer may decide
 * none, it reads "לקריאה בלבד". `filled` is decided by the caller.
 */
function actionOf(rows: readonly HeldRow[]): { kind: 'decide'; invoiceId: string; gapId: string } | Exclude<GroupAction, { kind: 'decide' }> {
  const decidable = rows.filter((r) => r.holding?.decideGapId);
  const jump = longestWaiting(decidable.filter((r) => !r.entry?.pageQuestionOpen));
  if (jump) return { kind: 'decide', invoiceId: jump.row.invoiceId, gapId: jump.holding!.decideGapId! };
  const paged = longestWaiting(decidable);
  return paged ? { kind: 'page', invoiceId: paged.row.invoiceId } : { kind: 'readOnly' };
}

/**
 * The ids to ask `invoices.holding` for, in calls of at most `max` ids, the held rows first
 * (WORKPLAN, INV-03, slice 3: `payRun.list` has no upper bound).
 */
export function holdingChunks(rows: readonly PayRunRow[], max: number): string[][] {
  // The model's own test of "payable" (no hold of any kind), so both read the same rows.
  const held = rows.filter((r) => r.holds.length > 0).map((r) => r.invoiceId);
  const payable = rows.filter((r) => r.holds.length === 0).map((r) => r.invoiceId);
  const ids = [...new Set([...held, ...payable])];
  const size = Math.max(1, Math.floor(max));
  const out: string[][] = [];
  for (let at = 0; at < ids.length; at += size) out.push(ids.slice(at, at + size));
  return out;
}

/**
 * The whole screen's model. `entries` are `invoices.holding`'s answers by invoice id (an id whose
 * call failed is simply absent). Pure: the same input gives the same model.
 */
export function buildPayRun(
  rows: readonly PayRunRow[],
  entries: ReadonlyMap<string, InvoiceHoldingEntry>,
): PayRunModel {
  const groups = new Map<GroupId, Group>();
  const included: HeldRow[] = [];
  const payable: PayableRow[] = [];
  let timeZone: string | null = null;
  // Rows held for a decision (or as a duplicate) whose `invoices.holding` entry did not come back.
  let unread = 0;

  for (const row of rows) {
    const entry = entries.get(row.invoiceId) ?? null;
    if (entry && timeZone == null) timeZone = entry.timeZone;
    const agorot = agorotOf(row.totalInclVat);
    const [first, ...others] = row.holds;
    if (!first) {
      // No hold of any kind: payable (`selectable`).
      payable.push({ row, entry, agorot, decision: entry?.lastDecision ?? null });
      continue;
    }
    const holding = entry?.holding ?? null;
    if (!entry && PLACE_OF_REASON[first.kind] === 'holding') unread += 1;
    const held: HeldRow = { row, first, others, entry, holding, agorot };
    const place = placeOfRow(first, holding);
    if (place === 'included') {
      included.push(held);
      continue;
    }
    let g = groups.get(place);
    if (!g) {
      const kind = kindOf(place);
      g = {
        id: place,
        kind,
        role: kind === 'decision' ? (place === 'mine' ? (holding?.role ?? null) : (place as GapRole)) : null,
        rows: [],
        included: [],
        count: 0,
        sumAgorot: 0,
        dot: kind === 'alloc' ? 'warn' : 'neutral',
        action: null,
      };
      groups.set(place, g);
    }
    g.rows.push(held);
    g.count += 1;
    g.sumAgorot += agorot;
  }

  // The last group holds the included invoices at its end, also when it holds nothing else.
  if (included.length > 0) {
    let other = groups.get('other');
    if (!other) {
      other = { id: 'other', kind: 'other', role: null, rows: [], included: [], count: 0, sumAgorot: 0, dot: 'neutral', action: null };
      groups.set('other', other);
    }
    other.included = [...included].sort(byDue);
  }

  // GROUP_ORDER is complete at compile time; a group it does not list would still be drawn (last),
  // never dropped from the sums.
  const listed: readonly GroupId[] = GROUP_ORDER;
  const ordered = [
    ...GROUP_ORDER.map((id) => groups.get(id)).filter((g): g is Group => g !== undefined),
    ...[...groups.values()].filter((g) => !listed.includes(g.id)),
  ];
  let filledGiven = false;
  for (const g of ordered) {
    if (g.kind === 'decision') {
      g.rows.sort(byLongestWait);
      g.dot = g.rows.some((r) => r.holding?.worstSeverity === 'block') ? 'block' : 'warn';
      const action = actionOf(g.rows);
      if (action.kind === 'decide') {
        g.action = { ...action, filled: !filledGiven };
        filledGiven = true;
      } else {
        g.action = action;
      }
    } else {
      g.rows.sort(byDue);
    }
  }

  const decisionRows = ordered.filter((g) => g.kind === 'decision').flatMap((g) => g.rows);
  const sentence: HoldSentence =
    unread > 0
      ? { kind: 'unknown', unread }
      : decisionRows.length === 0
        ? { kind: 'none' }
        : decisionRows.reduce<HoldSum>(
            (s, r) => ({
              kind: 'sum',
              gaps: s.gaps + (r.holding?.openCount ?? 0),
              open: {
                excl: s.open.excl + (r.holding?.openAgorot.excl ?? 0),
                incl: s.open.incl + (r.holding?.openAgorot.incl ?? 0),
                vat: s.open.vat + (r.holding?.openAgorot.vat ?? 0),
              },
              invoices: s.invoices + 1,
              invoiceAgorot: s.invoiceAgorot + r.agorot,
              unknownInvoices: s.unknownInvoices + (r.agorot === 0 ? 1 : 0),
            }),
            { kind: 'sum', gaps: 0, open: { excl: 0, incl: 0, vat: 0 }, invoices: 0, invoiceAgorot: 0, unknownInvoices: 0 },
          );

  // The credit line: Σ every row's credit (the server adds the included rows' too), split by basis.
  let creditAgorot = 0;
  let creditSplit: AgorotByBasis | null = { excl: 0, incl: 0, vat: 0 };
  for (const row of rows) {
    if (agorotOf(row.creditIls) <= 0) continue;
    creditAgorot += agorotOf(row.creditIls);
    const part = creditByBasis(row);
    creditSplit = part && creditSplit ? { excl: creditSplit.excl + part.excl, incl: creditSplit.incl + part.incl, vat: creditSplit.vat + part.vat } : null;
  }

  return {
    groups: ordered,
    payable,
    sentence,
    credit: { agorot: creditAgorot, byBasis: creditSplit },
    heldAgorot: ordered.reduce((s, g) => s + g.sumAgorot, 0),
    heldCount: ordered.reduce((s, g) => s + g.count, 0),
    payableAgorot: payable.reduce((s, p) => s + p.agorot, 0),
    timeZone,
  };
}
