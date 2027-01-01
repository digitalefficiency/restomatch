/**
 * The approvals desk's state machine (DS3-04 spec §2.6; eng.md §2.2-§2.5). Pure: state and an action in, a new state
 * out — no React, no tRPC client, no URL. `use-desk.ts` owns the side effects (the six mutations, `?sel=`, the summary
 * refresh) and dispatches these transitions; the views never read this module. The pure halves of those side effects
 * live here too, so they are tested field by field: the six mutations' inputs (spec §5.4, typed against the router)
 * and where `?sel=` returns after a failure.
 *
 * The desk never removes a row: a decided row is `done` while its undo lives, then `hidden`, so a failure or an undo
 * puts it back exactly where it was (server order is never changed). Only a host with no queue (INV-04, the exported
 * decision's store) forgets rows, with `rows/forget`, once no view of it shows them and `keepsRow` lets them go. Every
 * summary move goes through `adjustSummary`, in integer agorot, and a rollback adds back exactly what the start took
 * away (R11: `decideMany` is atomic).
 */
import type { inferRouterInputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api'; // type-only (G-16 client-api-value-import safe)
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import type { Translator } from '@/lib/i18n/translate';
import { conflictText, parseAmountChanged } from './conflicts';
import { batchBasisBlock } from './desk-facts';
import type {
  DeskControllerInput,
  FocusIntent,
  How,
  Motion,
  Origin,
  QueueItem,
  QueueRowView,
  QueueSummary,
  ReasonsDraft,
  RowNote,
  RowState,
  UndoView,
} from './desk-types';
import { parseDecidedConflict, resolutionLabel, type WaiveReason } from './vocab';

type T = Translator<typeof approvalsHe>;
/** The six decision procedures' inputs, as the router declares them (tsc checks every builder below against them). */
type ApprovalsInput = inferRouterInputs<AppRouter>['approvals'];

/** = the server page (page.tsx myQueue limit 50; [invoiceId]/page.tsx 50): "has more" is right on first paint. */
export const PAGE = 50;
/** The in-flight mark of a bulk / group decision (one at a time). Never a row id (ids are uuids). */
export const BATCH_KEY = 'batch';
/** A duplicate's ₪ (incl. VAT) and a VAT gap's ₪ (the VAT itself) are reported apart from the claimable total (D32). */
const OUTSIDE_CLAIMABLE_TOTAL: ReadonlySet<string> = new Set(['DUPLICATE_INVOICE', 'VAT_MISMATCH']);

/** One decision's procedure and input (spec §5.4): the same procedure with the same input as today. */
export type Decide =
  | { procedure: 'approve' }
  | { procedure: 'reject'; reason: string; reasonCode: WaiveReason | 'reviewed' }
  | { procedure: 'escalate'; note?: string };

/** What "נסו שוב" repeats for a row whose decision did not save (card.error). */
export interface RetryInfo {
  action: Decide;
  doneLabel: string;
  /** The figure the toast names: the claim (claim variant) or |Δ| (the rest), P6. */
  amountKind: 'claim' | 'delta';
}

export type BatchOrigin = 'selection' | 'group';

export interface DeskState {
  /** Loaded rows, server order, never reordered. */
  items: QueueItem[];
  /** Gone from view (decided and settled, or "הסתירו"). */
  hidden: ReadonlySet<string>;
  /** Decided by me while the decision is in flight or its undo is live: a done row. */
  done: ReadonlyMap<string, { result: string }>;
  /** CONFLICT "decided elsewhere": the sentence (`card.decidedBy…`) and the row's result (resolutionLabel). */
  elsewhere: ReadonlyMap<string, { text: string; result: string }>;
  summary: QueueSummary;
  hasMore: boolean;
  loadingMore: boolean;
  /** Ids whose decision request is pending, and BATCH_KEY while a batch is. */
  inFlight: ReadonlySet<string>;
  notes: Readonly<Record<string, RowNote>>;
  /** Per row: the decision "נסו שוב" repeats (only after an error outcome). */
  retry: Readonly<Record<string, RetryInfo>>;
  /** The reasons row (R9): it belongs to one gap and closes on every select / move / nav and on a decision. */
  /** INV-04: `draft` (optional) is the reasons row's draft of a host with no queue (`ask/draft`); the desk's row keeps
   *  its own. */
  asking: { id: string; origin: Origin; draft?: ReasonsDraft } | null;
  undo: UndoView | null;
  announcement: string;
  /** The bulk selection (desk at ≥ 1280 px only). */
  checked: ReadonlySet<string>;
  /** The BatchBar note of a refused selection (desk.batchConflict | batchError | batchUnknown). */
  batchNote: string | null;
  escalateFor: { id: string; origin: Origin } | null;
  keysOpen: boolean;
  focus: FocusIntent | null;
  motion: Motion;
}

/** The decision outcome when a request fails (eng.md §2.5; order of the checks as list.tsx:279-309). */
export type FailureOutcome =
  | { kind: 'amountChanged'; nowAgorot: number } // CONFLICT + parseAmountChanged(message)
  | { kind: 'escalatedToYou' } // CONFLICT, decided-conflict status 'escalated', and the viewer is the owner
  | { kind: 'elsewhere'; text: string; result: string } // CONFLICT + a decided-conflict → conflictText + resolutionLabel
  | { kind: 'forbidden' } // FORBIDDEN
  // CONFLICT appCode 'invoice.pageQuestionOpen' (#190): a page question opened on the invoice since the row was read.
  // The row is held (pageQuestion), so the bar shows the block and its link to the inbox — never a retry that the
  // server refuses again.
  | { kind: 'blocked' }
  | { kind: 'error' }; // anything else (network, 500, offline): retry

/** The shape of a failed tRPC call the outcome reads (TRPCClientError: `data.code`, `data.appCode`, `message`). */
export interface DecisionError {
  data?: { code?: string; appCode?: string | null } | null;
  message?: string;
}

/** The server's named refusal while a page of the invoice waits in the inbox (packages/api errors.ts, #190). */
export const PAGE_QUESTION_OPEN = 'invoice.pageQuestionOpen';

export type DeskAction =
  | { type: 'decide/start'; ids: string[]; how: How; result: string }
  | { type: 'decide/ok'; ids: string[]; undo: UndoView }
  | { type: 'decide/fail'; ids: string[]; outcome: FailureOutcome; retry?: RetryInfo | null }
  | { type: 'batch/start'; ids: string[]; origin: BatchOrigin; result: string }
  | { type: 'batch/ok'; ids: string[]; undo: UndoView }
  | { type: 'batch/fail'; ids: string[]; origin: BatchOrigin; note: string }
  | { type: 'undo/start'; sentAt: number }
  | { type: 'undo/ok'; ids: string[]; sentAt: number; how: How }
  /** `unknown` (INV-04, optional, the reducer ignores it): the reopen failed without a server answer (the network), so
   *  whether it went through is not known. */
  | { type: 'undo/fail'; sentAt: number; text: string; unknown?: boolean }
  | { type: 'undo/expire'; sentAt?: number }
  | { type: 'summary/set'; summary: QueueSummary }
  | { type: 'rows/append'; rows: QueueItem[]; hasMore: boolean }
  | { type: 'rows/reset'; rows: QueueItem[]; hasMore: boolean }
  | { type: 'loadMore/busy'; busy: boolean }
  | { type: 'ask/open'; id: string; origin: Origin }
  /** `why` (INV-04, optional, the reducer ignores it): 'nav' when the question closes because the shown gap changed
   *  from outside (R9) — not "חזרה" — so a host does not move focus for it. */
  | { type: 'ask/close'; why?: 'nav' }
  /** INV-04: the open question's draft ("אחר" open, its words), for a host with no queue. Nothing when no question is
   *  open. Pressing "שלמו כפי שחויב" again on the same gap keeps it. */
  | { type: 'ask/draft'; draft: ReasonsDraft }
  | { type: 'check/toggle'; id: string }
  | { type: 'check/clear' }
  | { type: 'escalate/open'; id: string; origin: Origin }
  /** `why` (INV-04, optional, the reducer ignores it): 'sent' when the sheet closes as its pass-on is sent, 'nav' when
   *  no view shows its gap any more; without it, the sheet was closed without sending. */
  | { type: 'escalate/close'; why?: 'nav' | 'sent' }
  | { type: 'keys/open'; open: boolean }
  | { type: 'elsewhere/hide'; id: string }
  | { type: 'focus/set'; focus: FocusIntent | null }
  | { type: 'announce'; text: string }
  /** The pure half of select() / move() / the prev-next buttons (the hook writes `?sel=`): the reasons row closes
   *  first (R9); the motion and, when given, the focus intent are set. */
  | { type: 'nav'; motion: Motion; focus?: FocusIntent | null }
  /** INV-04 (S9): a host with no queue hands the rows it shows (the gap's row is given, never fetched). A new id is
   *  appended; a known id takes the handed row; when the gap whose question is open comes with other facts, the
   *  question closes ("the question closes whenever the data changes", SPEC §2.7). No row is reordered. Without
   *  `release` no mark is cleared. With it (the store's `put`: the host read the server since, and the gap's decision
   *  facts are not the ones it handed last) the handed ids' `hidden` and `elsewhere` marks go, so the server's new row
   *  shows. A `done` mark never goes: its decision is in flight or its undo is live. */
  | { type: 'rows/put'; rows: QueueItem[]; release?: boolean }
  /** INV-04 slice 6: a gap the viewer passed on stays a row (SPEC §5.3): out of `done`, so no settle or expiry hides
   *  it, and its server row in place (the owner's now: read-only to the passer). The summary keeps what the decision
   *  took: the gap left the passer's routing. */
  | { type: 'pass/keep'; id: string; row?: QueueItem }
  /** INV-04 (S9): rows no view shows any more: forgotten with their notes and marks, except an id `keepsRow` keeps. */
  | { type: 'rows/forget'; ids: string[] };

export function initDeskState(input: Pick<DeskControllerInput, 'initial' | 'initialSummary'>): DeskState {
  return {
    items: input.initial,
    hidden: new Set(),
    done: new Map(),
    elsewhere: new Map(),
    summary: input.initialSummary,
    hasMore: input.initial.length >= PAGE,
    loadingMore: false,
    inFlight: new Set(),
    notes: {},
    retry: {},
    asking: null,
    undo: null,
    announcement: '',
    checked: new Set(),
    batchNote: null,
    escalateFor: null,
    keysOpen: false,
    focus: null,
    motion: null,
  };
}

// ── summary ───────────────────────────────────────────────────────────────────────────────────

/**
 * The optimistic totals of one decided (−1) or restored (+1) row: list.tsx:197-214 with VAT_MISMATCH joining
 * DUPLICATE_INVOICE outside `claimableIls` (D32; the dup/VAT lines update on refreshSummary). Integer agorot inside;
 * nothing goes below 0. INV-04: the row's routing in `byRouting` moves with it (its count, its unrouted count, its
 * claim in the row's VAT basis); an entry is kept at 0, never dropped, so a rollback adds back exactly what the start
 * took. `invoices` moves with the refresh after the decision settles, never here.
 */
export function adjustSummary(
  s: QueueSummary,
  d: Pick<QueueItem, 'type' | 'severity' | 'claimable' | 'claimAgorot'> &
    Partial<Pick<QueueItem, 'routing' | 'waitingOn' | 'claimBasis' | 'requiredRole' | 'canAct'>>,
  sign: 1 | -1,
): QueueSummary {
  const claim = Number.isFinite(d.claimAgorot) ? Math.trunc(d.claimAgorot) : 0;
  const byRouting =
    d.routing == null
      ? s.byRouting
      : s.byRouting.map((e) =>
          e.role !== d.routing
            ? e
            : {
                ...e,
                count: Math.max(0, e.count + sign),
                actCount: d.canAct !== false ? Math.max(0, e.actCount + sign) : e.actCount,
                unroutedCount: d.waitingOn === 'unrouted' ? Math.max(0, e.unroutedCount + sign) : e.unroutedCount,
                openAgorot:
                  d.claimable && d.claimBasis
                    ? { ...e.openAgorot, [d.claimBasis]: Math.max(0, e.openAgorot[d.claimBasis] + sign * claim) }
                    : e.openAgorot,
              },
        );
  // The server's "mine" figures count routed gaps only (awaiting.ts: `requiredRole !== null`): an unrouted gap moves
  // its routing's entry and nothing else.
  if (d.requiredRole === null) return { ...s, byRouting };
  return {
    ...s,
    byRouting,
    count: Math.max(0, s.count + sign),
    blockers: Math.max(0, s.blockers + (d.severity === 'block' ? sign : 0)),
    toDecide: d.claimable ? { ...s.toDecide, count: Math.max(0, s.toDecide.count + sign) } : s.toDecide,
    toReview: d.claimable ? s.toReview : { count: Math.max(0, s.toReview.count + sign) },
    claimableIls:
      !d.claimable || OUTSIDE_CLAIMABLE_TOTAL.has(d.type)
        ? s.claimableIls
        : Math.max(0, Math.round(s.claimableIls * 100) + sign * claim) / 100,
  };
}

// ── selectors ─────────────────────────────────────────────────────────────────────────────────

const openId = (s: DeskState, id: string): boolean => !s.hidden.has(id) && !s.done.has(id) && !s.elsewhere.has(id);
const rowOf = (s: DeskState, id: string): QueueItem | undefined => s.items.find((x) => x.id === id);

/** Loaded, not hidden, not decided by me, not decided elsewhere. */
export function isOpenRow(s: DeskState, id: string): boolean {
  return openId(s, id) && s.items.some((x) => x.id === id);
}

export function liveRows(s: DeskState): QueueItem[] {
  return s.items.filter((x) => openId(s, x.id));
}

/**
 * INV-04: whether a host with no queue must keep `id`'s row when no view shows it. It keeps a row while a decision on
 * it is in flight or its undo is live (`done`), while its question or its pass-on sheet is open, and once it is
 * `hidden` (decided here and settled, or put aside). A hidden row is a tombstone: a stale copy of the gap handed
 * again, with the facts handed before, must not show it open. The rest (a refusal's note and patch, "already decided
 * elsewhere") lives while a view of the gap is mounted, across its remounts, and is forgotten with the row once none
 * is: when the host shows the gap again it hands the server's row, and the server refuses a stale decision again.
 */
export function keepsRow(s: DeskState, id: string): boolean {
  return (
    s.inFlight.has(id) ||
    s.done.has(id) ||
    s.hidden.has(id) ||
    s.asking?.id === id ||
    s.escalateFor?.id === id ||
    s.undo?.ids.includes(id) === true
  );
}

/** open | done | elsewhere; null for a hidden or unknown row. */
export function rowStateOf(s: DeskState, id: string): RowState | null {
  if (s.hidden.has(id) || !s.items.some((x) => x.id === id)) return null;
  if (s.done.has(id)) return 'done';
  if (s.elsewhere.has(id)) return 'elsewhere';
  return 'open';
}

/** The queue column's rows (not hidden), in `order` (INV-04: the desk's order by who decides, `desk-groups.ts`;
 *  default the server's). `roving` sits on exactly one open row: the current one if it is open, else the first open
 *  row (none when nothing is open). */
export function rowsView(s: DeskState, currentId: string | null, order: readonly QueueItem[] = s.items): QueueRowView[] {
  const visible = order.filter((x) => !s.hidden.has(x.id));
  const rovingId =
    currentId != null && openId(s, currentId) && visible.some((x) => x.id === currentId)
      ? currentId
      : (visible.find((x) => openId(s, x.id))?.id ?? null);
  return visible.map((row) => {
    const done = s.done.get(row.id);
    const away = s.elsewhere.get(row.id);
    const state: RowState = done ? 'done' : away ? 'elsewhere' : 'open';
    return {
      row,
      state,
      result: done?.result ?? away?.result ?? null,
      current: row.id === currentId,
      checked: state === 'open' && s.checked.has(row.id),
      roving: row.id === rovingId,
    };
  });
}

/** `?sel=` → the current row: `sel` if it is open or decided elsewhere, else the first live row in `order` (INV-04:
 *  the desk's order, where it may be a row the viewer only reads; default the server's). Never writes the URL. */
export function resolveCurrent(s: DeskState, sel: string | null, order: readonly QueueItem[] = s.items): QueueItem | null {
  if (sel != null && !s.hidden.has(sel) && !s.done.has(sel)) {
    const row = rowOf(s, sel);
    if (row) return row;
  }
  return order.find((x) => openId(s, x.id)) ?? null;
}

/** J/K and prev/next: the nearest open row in that direction, done and elsewhere rows skipped, no wrap. From no row
 *  (or an unknown one): the first open row for +1, the last for −1. */
export function stepOpen(
  s: DeskState,
  fromId: string | null,
  delta: 1 | -1,
  order: readonly QueueItem[] = s.items,
): string | null {
  const at = fromId == null ? -1 : order.findIndex((x) => x.id === fromId);
  if (at < 0) {
    const live = order.filter((x) => openId(s, x.id));
    return (delta > 0 ? live[0] : live[live.length - 1])?.id ?? null;
  }
  for (let i = at + delta; i >= 0 && i < order.length; i += delta) {
    const x = order[i]!;
    if (openId(s, x.id)) return x.id;
  }
  return null;
}

/** "3 מתוך 12": 1-based in the live rows of `order`; total = max(`total`, live.length), `total` defaulting to
 *  summary.count (INV-04: the server's count over every routing). Null when current is not open. */
export function positionOf(
  s: DeskState,
  currentId: string | null,
  order: readonly QueueItem[] = s.items,
  total: number = s.summary.count,
): { index: number; total: number } | null {
  if (currentId == null) return null;
  const live = order.filter((x) => openId(s, x.id));
  const i = live.findIndex((x) => x.id === currentId);
  if (i < 0) return null;
  return { index: i + 1, total: Math.max(total, live.length) };
}

/** One replay id per attempt on the same selection (list.tsx:396-429): the same sorted ids keep the id, others get
 *  a fresh one, so a re-tap after a lost response replays (the server answers with the first result). */
export function batchMutationId(
  prev: { key: string; id: string } | null,
  ids: string[],
  fresh: () => string,
): { key: string; id: string } {
  const key = [...ids].sort().join(',');
  return prev?.key === key ? prev : { key, id: fresh() };
}

/** Why a row cannot join a bulk selection or "approve the whole invoice": a block row, or a VAT gap (R6). */
export function batchRefusalOf(row: Pick<QueueItem, 'severity' | 'type'>): 'block' | 'vat' | null {
  return row.severity === 'block' ? 'block' : batchBasisBlock(row);
}

/** The gap the reasons row decides (R9): asking.id while it is open, else nothing — pay() never decides another gap. */
export function askingRow(s: DeskState): QueueItem | null {
  if (!s.asking || !isOpenRow(s, s.asking.id)) return null;
  return rowOf(s, s.asking.id) ?? null;
}

/** Focus after a decision (§5.3): no next gap → the empty state; a keyboard-activated bar button, or a shortcut pressed
 *  with focus on the bar (R15) → the next primary; else the next row (narrow and single resolve a row to the primary).
 *  `hasMore` (optional, default false): no LOADED gap is next but the server holds more — the queue is not empty, so
 *  focus stays (→ the fallback chain if its element goes) until the next page brings its first gap up. */
export function focusAfterDecision(p: { how: How; origin: Origin; nextId: string | null; hasMore?: boolean }): FocusIntent {
  if (p.nextId == null) return p.hasMore ? { to: 'stay' } : { to: 'empty' };
  if (p.origin === 'bar' && p.how !== 'pointer') return { to: 'primary' };
  return { to: 'row', id: p.nextId };
}

/** A `how` handed over by a caller, or the fallback: a view may pass a click handler's event where `how` is optional
 *  (`onClick={c.retry}`), and only the three `How` words count. */
export function howOr(x: unknown, fallback: How): How {
  return x === 'pointer' || x === 'keyboard' || x === 'key' ? x : fallback;
}

// ── the mutation inputs (spec §5.4: the same procedure with the same input as list.tsx) ───────────────

/** The row fields a decision's input reads. */
type DecidedRow = Pick<QueueItem, 'id' | 'resolutionStatus' | 'claimAgorot'>;

/** Claim / hold the copy: `approve` with the status and the claim the decider saw (list.tsx:244-248). */
export function approveInput(row: DecidedRow): ApprovalsInput['approve'] {
  return {
    discrepancyId: row.id,
    expectedStatus: row.resolutionStatus as 'open' | 'escalated',
    seenClaimAgorot: row.claimAgorot,
  };
}

/** Review / pay as billed: `reject` with the reason text and its code (list.tsx:250-254). */
export function rejectInput(
  row: Pick<QueueItem, 'id'>,
  reason: string,
  reasonCode: WaiveReason | 'reviewed',
): ApprovalsInput['reject'] {
  return { discrepancyId: row.id, reason, reasonCode };
}

/** Escalate: `escalate` with the Sheet's note — the key is sent even when the note is undefined (list.tsx:255). */
export function escalateInput(row: Pick<QueueItem, 'id'>, note: string | undefined): ApprovalsInput['escalate'] {
  return { discrepancyId: row.id, note };
}

/** Bulk / group approve: ONE `decideMany`, all-or-nothing, with the attempt's replay id (list.tsx:418-430). */
export function decideManyInput(
  rows: ReadonlyArray<Pick<QueueItem, 'id' | 'resolutionStatus'>>,
  clientMutationId: string,
): ApprovalsInput['decideMany'] {
  return {
    items: rows.map((r) => ({
      discrepancyId: r.id,
      expectedStatus: r.resolutionStatus as 'open' | 'escalated',
    })),
    decision: 'accepted',
    clientMutationId,
  };
}

export type DecisionCall =
  | { procedure: 'approve'; input: ApprovalsInput['approve'] }
  | { procedure: 'reject'; input: ApprovalsInput['reject'] }
  | { procedure: 'escalate'; input: ApprovalsInput['escalate'] };

/** One decision → its procedure and input. */
export function decisionCall(row: DecidedRow, action: Decide): DecisionCall {
  switch (action.procedure) {
    case 'approve':
      return { procedure: 'approve', input: approveInput(row) };
    case 'reject':
      return { procedure: 'reject', input: rejectInput(row, action.reason, action.reasonCode) };
    case 'escalate':
      return { procedure: 'escalate', input: escalateInput(row, action.note) };
  }
}

export type ReopenCall =
  | { procedure: 'reopen'; input: ApprovalsInput['reopen'] }
  | { procedure: 'reopenMany'; input: ApprovalsInput['reopenMany'] };

/** Undo → `reopen` its one gap, or `reopenMany` every gap of a bulk / group decision (list.tsx:320, :329). Null when
 *  the undo names no gap. */
export function reopenCall(u: Pick<UndoView, 'ids' | 'bulk'>): ReopenCall | null {
  const first = u.ids[0];
  if (first === undefined) return null;
  return u.bulk
    ? { procedure: 'reopenMany', input: { discrepancyIds: u.ids } }
    : { procedure: 'reopen', input: { discrepancyId: first } };
}

// ── rolling back after a failure ─────────────────────────────────────────────────────────────

/**
 * A failed decision: `?sel=` returns to the failed gap and focus goes to its bar (§5.3: "הסתירו" for decided
 * elsewhere, else its primary) — only when the decision moved the current gap away (`advance`) and the user has not
 * moved since: `?sel=` still names `landedOn`, the gap the decision itself went to (the next loaded gap, or the next
 * page's first gap once the controller brought it up; null while that page is still loading). Null: nothing moves.
 */
export function decideFailBack(p: {
  advance: boolean;
  sel: string | null;
  landedOn: string | null;
  id: string;
  outcome: FailureOutcome['kind'];
}): { sel: string; focus: FocusIntent } | null {
  if (!p.advance || p.sel !== p.landedOn) return null;
  return { sel: p.id, focus: p.outcome === 'elsewhere' ? { to: 'hide' } : { to: 'primary' } };
}

/**
 * A refused batch → the gap `?sel=` returns to (R11, §2.6): origin `group`, when the batch moved the current gap away
 * and `?sel=` still names `target` (where the batch went: the next loaded gap, or the next page's first gap once it
 * landed), → the group's first gap, whose bar shows the note. A selection's refusal leaves the current gap where it is
 * (the BatchBar note speaks, §5.3). Null: `?sel=` stays.
 */
export function batchFailSel(p: {
  origin: BatchOrigin;
  advance: boolean;
  sel: string | null;
  target: string | null;
  ids: readonly string[];
}): string | null {
  if (p.origin !== 'group' || !p.advance || p.sel !== p.target) return null;
  return p.ids[0] ?? null;
}

/** A refused `decideMany` → its note (as list.tsx:441-449); `unknown`: the batch may or may not have committed, so the
 *  queue reloads. */
export function batchFailureOf(err: DecisionError | null | undefined): {
  note: 'desk.batchConflict' | 'desk.batchError' | 'desk.batchUnknown';
  unknown: boolean;
} {
  const code = err?.data?.code;
  if (code === 'CONFLICT') return { note: 'desk.batchConflict', unknown: false };
  if (code === 'FORBIDDEN' || code === 'BAD_REQUEST') return { note: 'desk.batchError', unknown: false };
  return { note: 'desk.batchUnknown', unknown: true };
}

/** A failed decision → its outcome, in today's order: held by a page question (#190), amount changed, escalated to me
 *  (owner), decided elsewhere, FORBIDDEN, then any other error (retry). A CONFLICT whose message parses as none of
 *  them is an error. */
export function failureOutcome(
  err: DecisionError | null | undefined,
  d: Pick<QueueItem, 'id'>,
  viewerRole: string | null,
  t: T,
  locale: 'he' | 'en',
): FailureOutcome {
  const code = err?.data?.code;
  if (code === 'CONFLICT' && err?.data?.appCode === PAGE_QUESTION_OPEN) return { kind: 'blocked' };
  const conflict = code === 'CONFLICT' ? parseDecidedConflict(err?.message) : null;
  const moved = code === 'CONFLICT' ? parseAmountChanged(err?.message) : null;
  if (moved) return { kind: 'amountChanged', nowAgorot: moved.nowAgorot };
  // A colleague escalated this gap to ME while I looked at it: it is still a decision, now mine.
  if (conflict && conflict.status === 'escalated' && viewerRole === 'owner') return { kind: 'escalatedToYou' };
  if (conflict) return { kind: 'elsewhere', text: conflictText(t, conflict, locale), result: resolutionLabel(t, conflict.status) };
  if (code === 'FORBIDDEN') return { kind: 'forbidden' };
  return { kind: 'error' };
}

// ── the reducer ───────────────────────────────────────────────────────────────────────────────

function withIds(set: ReadonlySet<string>, ids: Iterable<string>): ReadonlySet<string> {
  const out = new Set(set);
  for (const id of ids) out.add(id);
  return out;
}

function withoutIds(set: ReadonlySet<string>, ids: Iterable<string>): ReadonlySet<string> {
  const out = new Set(set);
  for (const id of ids) out.delete(id);
  return out;
}

function omitIds<V>(o: Readonly<Record<string, V>>, ids: readonly string[]): Readonly<Record<string, V>> {
  if (!ids.some((id) => Object.prototype.hasOwnProperty.call(o, id))) return o;
  const out: Record<string, V> = { ...o };
  for (const id of ids) delete out[id];
  return out;
}

function patchRow(items: QueueItem[], id: string, patch: Partial<QueueItem>): QueueItem[] {
  return items.map((x) => (x.id === id ? { ...x, ...patch } : x));
}

/** Done rows whose decision has settled and that `keep` does not name → hidden (their undo is gone). */
function hideSettled(s: DeskState, inFlight: ReadonlySet<string>, keep: readonly string[]): Pick<DeskState, 'hidden' | 'done'> {
  const hidden = new Set(s.hidden);
  const done = new Map(s.done);
  for (const id of s.done.keys()) {
    if (keep.includes(id) || inFlight.has(id)) continue;
    hidden.add(id);
    done.delete(id);
  }
  return { hidden, done };
}

/** decide/start and batch/start: the rows turn done at once and leave the totals (optimistic, SPEC §9). */
function markDone(s: DeskState, ids: string[], result: string): Pick<DeskState, 'done' | 'summary'> {
  const done = new Map(s.done);
  let summary = s.summary;
  for (const id of ids) {
    const row = rowOf(s, id);
    if (row) summary = adjustSummary(summary, row, -1);
    done.set(id, { result });
  }
  return { done, summary };
}

/** A rollback: the rows that were done are open again and add back exactly what markDone took. */
function reopenRows(s: DeskState, ids: readonly string[]): Pick<DeskState, 'done' | 'summary'> {
  const done = new Map(s.done);
  let summary = s.summary;
  for (const id of ids) {
    if (!done.has(id)) continue;
    const row = rowOf(s, id);
    if (row) summary = adjustSummary(summary, row, 1);
    done.delete(id);
  }
  return { done, summary };
}

/** decide/ok and batch/ok: the new undo replaces the older one, whose done rows are hidden — unless a NEWER decision's
 *  undo is already up (responses out of order): then these rows' window is gone and they are hidden at once. */
function settleOk(s: DeskState, ids: string[], undo: UndoView, inFlight: ReadonlySet<string>): DeskState {
  if (s.undo && s.undo.sentAt > undo.sentAt) {
    const settled = ids.filter((id) => s.done.has(id));
    const done = new Map(s.done);
    for (const id of settled) done.delete(id);
    return { ...s, inFlight, hidden: withIds(s.hidden, settled), done };
  }
  return { ...s, inFlight, ...hideSettled(s, inFlight, ids), undo };
}

export function deskReducer(s: DeskState, a: DeskAction): DeskState {
  switch (a.type) {
    case 'decide/start': {
      const ids = a.ids.filter((id) => isOpenRow(s, id));
      if (ids.length === 0) return s;
      return {
        ...s,
        ...markDone(s, ids, a.result),
        inFlight: withIds(s.inFlight, ids),
        notes: omitIds(s.notes, ids),
        retry: omitIds(s.retry, ids),
        checked: withoutIds(s.checked, ids),
        asking: null,
        motion: a.how === 'pointer' ? 'next' : null,
      };
    }
    case 'decide/ok':
      return settleOk(s, a.ids, a.undo, withoutIds(s.inFlight, a.ids));
    case 'decide/fail': {
      const reopened = reopenRows(s, a.ids);
      const done = reopened.done;
      let summary = reopened.summary;
      let items = s.items;
      const elsewhere = new Map(s.elsewhere);
      const notes: Record<string, RowNote> = { ...s.notes };
      const retry: Record<string, RetryInfo> = { ...s.retry };
      const o = a.outcome;
      for (const id of a.ids) {
        if (o.kind === 'amountChanged') {
          // The claimable ₪ changed under the decider: show the new figure, decide again.
          items = patchRow(items, id, { claimAgorot: o.nowAgorot });
          notes[id] = { kind: 'amountChanged', amountAgorot: o.nowAgorot };
        } else if (o.kind === 'escalatedToYou') {
          // Passed to the owner while it was open: the owner's gap now, in the owner's group, its count moving with it
          // (INV-04 slice 4). The server records no "in place of" for it, so the owner's decision names none.
          const was = items.find((x) => x.id === id);
          items = patchRow(items, id, {
            resolutionStatus: 'escalated',
            requiredRole: 'owner',
            canAct: true,
            waitingOn: 'owner',
            routing: 'owner',
          });
          const now = items.find((x) => x.id === id);
          if (was && now && was.routing !== now.routing) summary = adjustSummary(adjustSummary(summary, was, -1), now, 1);
          notes[id] = { kind: 'escalatedToYou' };
        } else if (o.kind === 'elsewhere') {
          elsewhere.set(id, { text: o.text, result: o.result });
        } else if (o.kind === 'blocked') {
          // Held now: the bar draws the block (decisionBlockOf) with its link; nothing to retry.
          items = patchRow(items, id, { pageQuestion: true });
        } else if (o.kind === 'error') {
          notes[id] = { kind: 'error' };
          if (a.retry) retry[id] = a.retry;
        } else {
          notes[id] = { kind: 'forbidden' };
        }
      }
      return {
        ...s,
        items,
        done,
        summary,
        elsewhere,
        notes,
        retry,
        inFlight: withoutIds(s.inFlight, a.ids),
        hidden: withoutIds(s.hidden, a.ids),
        motion: null,
      };
    }
    case 'batch/start': {
      const ids = a.ids.filter((id) => isOpenRow(s, id));
      if (ids.length === 0) return s;
      return {
        ...s,
        ...markDone(s, ids, a.result),
        inFlight: withIds(s.inFlight, [...ids, BATCH_KEY]),
        notes: omitIds(s.notes, ids),
        retry: omitIds(s.retry, ids),
        checked: a.origin === 'selection' ? new Set() : withoutIds(s.checked, ids),
        batchNote: null,
        asking: null,
        motion: null,
      };
    }
    case 'batch/ok':
      return settleOk(s, a.ids, a.undo, withoutIds(s.inFlight, [...a.ids, BATCH_KEY]));
    case 'batch/fail': {
      const back: DeskState = {
        ...s,
        ...reopenRows(s, a.ids),
        inFlight: withoutIds(s.inFlight, [...a.ids, BATCH_KEY]),
        hidden: withoutIds(s.hidden, a.ids),
      };
      if (a.origin === 'selection') {
        // The selection comes back with the BatchBar's note (decideMany is atomic: nothing was decided).
        return { ...back, checked: new Set(a.ids.filter((id) => isOpenRow(back, id))), batchNote: a.note };
      }
      // "Approve the whole invoice": the note shows in the bar of each gap of the refused group.
      const notes: Record<string, RowNote> = { ...s.notes };
      for (const id of a.ids) notes[id] = { kind: 'batchError', text: a.note };
      return { ...back, notes };
    }
    case 'undo/start':
      if (!s.undo || s.undo.sentAt !== a.sentAt || s.undo.busy) return s;
      return { ...s, undo: { ...s.undo, busy: true } };
    case 'undo/ok': {
      // The undone rows are open again — also when a newer decision's success already hid them.
      const done = new Map(s.done);
      const hidden = new Set(s.hidden);
      let summary = s.summary;
      for (const id of a.ids) {
        if (!done.has(id) && !hidden.has(id)) continue;
        const row = rowOf(s, id);
        if (row) summary = adjustSummary(summary, row, 1);
        done.delete(id);
        hidden.delete(id);
      }
      const undo = s.undo && s.undo.sentAt === a.sentAt ? null : s.undo;
      return { ...s, done, hidden, summary, undo, motion: a.how === 'pointer' ? 'prev' : null };
    }
    case 'undo/fail':
      if (!s.undo || s.undo.sentAt !== a.sentAt) return s;
      return { ...s, undo: { ...s.undo, text: a.text, failed: true, busy: false } };
    case 'undo/expire': {
      if (!s.undo || (a.sentAt !== undefined && s.undo.sentAt !== a.sentAt)) return s;
      return { ...s, ...hideSettled(s, s.inFlight, []), undo: null };
    }
    case 'summary/set':
      return { ...s, summary: a.summary };
    case 'rows/append': {
      // Keyset paging can return a row the client already holds: de-duplicate by id (list.tsx:381-384).
      const seen = new Set(s.items.map((x) => x.id));
      const fresh = a.rows.filter((x) => !seen.has(x.id));
      return { ...s, items: fresh.length > 0 ? [...s.items, ...fresh] : s.items, hasMore: a.hasMore };
    }
    case 'rows/reset': {
      // list.tsx:399-410: the fresh first page replaces everything. A decision still in flight keeps its done mark,
      // so its row never shows as open while the request runs.
      const done = new Map([...s.done].filter(([id]) => s.inFlight.has(id)));
      return {
        ...s,
        items: a.rows,
        hasMore: a.hasMore,
        hidden: new Set(),
        done,
        elsewhere: new Map(),
        checked: new Set(),
      };
    }
    case 'loadMore/busy':
      return s.loadingMore === a.busy ? s : { ...s, loadingMore: a.busy };
    case 'ask/open': {
      if (!isOpenRow(s, a.id)) return s;
      const draft = s.asking?.id === a.id ? s.asking.draft : undefined;
      return { ...s, asking: draft ? { id: a.id, origin: a.origin, draft } : { id: a.id, origin: a.origin } };
    }
    case 'ask/draft':
      return s.asking ? { ...s, asking: { ...s.asking, draft: a.draft } } : s;
    case 'ask/close':
      return s.asking ? { ...s, asking: null } : s;
    case 'check/toggle': {
      const row = rowOf(s, a.id);
      // R6 and §5.7: block rows, VAT gaps, rows not mine and rows not open never join a selection.
      if (!row || !isOpenRow(s, a.id) || row.canAct === false || batchRefusalOf(row) != null) return s;
      const checked = new Set(s.checked);
      if (checked.has(a.id)) checked.delete(a.id);
      else checked.add(a.id);
      return { ...s, checked, batchNote: null };
    }
    case 'check/clear':
      if (s.checked.size === 0 && s.batchNote == null) return s;
      return { ...s, checked: new Set(), batchNote: null };
    case 'escalate/open':
      if (!isOpenRow(s, a.id)) return s;
      return { ...s, escalateFor: { id: a.id, origin: a.origin } };
    case 'escalate/close':
      return s.escalateFor ? { ...s, escalateFor: null } : s;
    case 'keys/open':
      return s.keysOpen === a.open ? s : { ...s, keysOpen: a.open };
    case 'elsewhere/hide': {
      if (!s.elsewhere.has(a.id)) return s;
      const elsewhere = new Map(s.elsewhere);
      elsewhere.delete(a.id);
      return { ...s, elsewhere, hidden: withIds(s.hidden, [a.id]) };
    }
    case 'focus/set':
      return s.focus === a.focus ? s : { ...s, focus: a.focus };
    case 'announce':
      return { ...s, announcement: a.text };
    case 'nav':
      return { ...s, asking: null, motion: a.motion, focus: a.focus === undefined ? s.focus : a.focus };
    case 'pass/keep': {
      if (!s.done.has(a.id) && !s.hidden.has(a.id)) return s;
      const done = new Map(s.done);
      done.delete(a.id);
      const row = a.row;
      return {
        ...s,
        done,
        hidden: s.hidden.has(a.id) ? withoutIds(s.hidden, [a.id]) : s.hidden,
        items: row ? s.items.map((x) => (x.id === a.id ? row : x)) : s.items,
      };
    }
    case 'rows/put': {
      const handed = new Map<string, QueueItem>();
      for (const r of a.rows) handed.set(r.id, r);
      let changed = false;
      const items = s.items.map((x) => {
        const r = handed.get(x.id);
        if (!r || r === x) return x;
        changed = true;
        return r;
      });
      const known = new Set(s.items.map((x) => x.id));
      const fresh = [...handed.values()].filter((r) => !known.has(r.id));
      const ids = [...handed.keys()];
      const released = a.release === true && ids.some((id) => s.hidden.has(id) || s.elsewhere.has(id));
      if (!changed && fresh.length === 0 && !released) return s;
      const askedRow = s.asking ? rowOf(s, s.asking.id) : undefined;
      const askedNow = s.asking ? handed.get(s.asking.id) : undefined;
      const askingStays = !askedRow || !askedNow || sameDecisionFacts(askedRow, askedNow);
      const next: DeskState = {
        ...s,
        items: fresh.length > 0 ? [...items, ...fresh] : items,
        asking: askingStays ? s.asking : null,
      };
      if (!released) return next;
      return { ...next, hidden: withoutIds(s.hidden, ids), elsewhere: new Map([...s.elsewhere].filter(([id]) => !handed.has(id))) };
    }
    case 'rows/forget': {
      const gone = new Set(a.ids.filter((id) => !keepsRow(s, id) && s.items.some((x) => x.id === id)));
      if (gone.size === 0) return s;
      const elsewhere = new Map([...s.elsewhere].filter(([id]) => !gone.has(id)));
      return {
        ...s,
        items: s.items.filter((x) => !gone.has(x.id)),
        hidden: withoutIds(s.hidden, gone),
        elsewhere,
        notes: omitIds(s.notes, [...gone]),
        retry: omitIds(s.retry, [...gone]),
        checked: withoutIds(s.checked, gone),
      };
    }
  }
}

/** The facts a decision reads off a row (its input, its variant, who may take it): equal facts, the same decision. */
export function sameDecisionFacts(a: QueueItem, b: QueueItem): boolean {
  return (
    a.type === b.type &&
    a.severity === b.severity &&
    a.resolutionStatus === b.resolutionStatus &&
    a.requiredRole === b.requiredRole &&
    a.canAct === b.canAct &&
    a.claimable === b.claimable &&
    a.claimAgorot === b.claimAgorot &&
    a.claimed === b.claimed &&
    a.deltaAmount === b.deltaAmount &&
    a.pageQuestion === b.pageQuestion &&
    a.invoiceId === b.invoiceId
  );
}
