/**
 * INV-04 · what one gap's decision looks like at a moment (WORKPLAN S9), read from a decision store's state: the
 * row (with what a refusal patched into it), whether it is open, decided here or decided elsewhere, the question and
 * the sheet, the note of a refusal, the #190 block, and what the viewer may do. Pure; the views draw from it and every
 * view of one gap reads the same state, so they agree.
 */
import type { UndoClock } from '@/lib/components/desk/undoTimer';
import { barKindOf, decisionBlockOf, type BarKind, type DecisionBlock } from '../desk-facts';
import { rowStateOf, type DeskState } from '../desk-state';
import type { How, Origin, QueueItem, ReasonsDraft, RowNote, RowState, UndoView } from '../desk-types';
import { canEscalate, type WaiveReason } from '../vocab';

/** One gap's decision, as the views draw it. */
export interface GapDecisionView {
  /** The store's row (patched by a refusal: the new claim, "passed to you"), else the host's row. */
  row: QueueItem;
  /** open · done (decided here: in flight, or its undo is live) · elsewhere (decided by someone else) · null (gone:
   *  decided here and settled, or hidden). A store that does not hold the row yet reads the host's row as open. */
  state: RowState | null;
  /** The done label (decided here) or the result of the decision made elsewhere; null while open. */
  result: string | null;
  inFlight: boolean;
  /** The reasons question is open for this gap (one question at a time per store), with its draft when a host with no
   *  queue keeps one ("אחר" open, its words). */
  asking: { origin: Origin; draft?: ReasonsDraft } | null;
  /** The pass-on sheet is open for this gap. */
  escalating: { origin: Origin } | null;
  /** A refusal's or a failure's note (amount changed, passed to you, error with retry, forbidden, a batch's note). */
  note: RowNote | null;
  /** Decided elsewhere: the sentence that says by which role (`card.decidedBy…`). */
  elsewhereText: string | null;
  /** #190: an open page question on the invoice holds every decision but a pass-on. */
  blocked: DecisionBlock | null;
  /** The server's `canAct` for the viewer (the owner may decide every gap; the others only their own). */
  canAct: boolean;
  /** "העבירו לבעלים" is offered (vocab.canEscalate: any role but the owner, on a gap it may decide that is not the
   *  owner's). */
  canEscalate: boolean;
  /** Which buttons the gap's kind has (claim + pay, hold the copy, review, link to an order). */
  barKind: BarKind;
}

/** What a view does on one gap. The desk's controller (`DeskController`) has the same members for its current gap. */
export interface GapDecisionIntents {
  claim(how: How, origin: Origin): void;
  openReasons(how: How, origin: Origin): void;
  closeReasons(): void;
  pay(code: WaiveReason, reason: string, how: How): void;
  requestEscalate(origin: Origin): void;
  retry(how?: How): void;
  hideElsewhere(): void;
  /** The question's draft changed ("אחר" opened or closed, a word typed): kept in the store (a host with no queue; the
   *  desk's reasons row keeps its own). */
  draftReasons?(draft: ReasonsDraft): void;
}

export type GapDecision = GapDecisionView & GapDecisionIntents;

/** The one message of a store (the undo, one at a time) and its pass-on sheet: what a view of no gap shows. */
export interface GapMessageView {
  undo: UndoView | null;
  escalateFor: { row: QueueItem; origin: Origin } | null;
}
export interface GapMessageIntents {
  undoLast(how: How): void;
  expireUndo(info: { hadFocus: boolean }): void;
  escalate(note: string | undefined, how?: How): void;
  closeEscalate(): void;
  /** The toast reports its clock (start, pause, resume) for the undo it draws, so the next view presenting the message
   *  continues it. */
  noteUndoClock?(clock: UndoClock): void;
}
/** `present`: this view draws the message. Several views of no gap may be mounted (the invoice screen mounts one in
 *  its whole-screen dialog too); the message shows once, in the newest (`GapStore.presenter`). `undoClock`: the clock
 *  the toast of the view that presented the live undo before this one left (paused or running), or null. */
export type GapMessage = GapMessageView & GapMessageIntents & { present: boolean; undoClock?: UndoClock | null };

/** One gap's view from a store's state and the host's row. */
export function gapViewOf(s: DeskState, gap: QueueItem, viewerRole: string | null): GapDecisionView {
  const held = s.items.find((x) => x.id === gap.id);
  const row = held ?? gap;
  const state: RowState | null = held ? rowStateOf(s, gap.id) : 'open';
  const done = s.done.get(gap.id);
  const away = s.elsewhere.get(gap.id);
  const canAct = row.canAct !== false;
  return {
    row,
    state,
    result: done?.result ?? away?.result ?? null,
    inFlight: s.inFlight.has(gap.id),
    asking:
      s.asking && s.asking.id === gap.id
        ? s.asking.draft
          ? { origin: s.asking.origin, draft: s.asking.draft }
          : { origin: s.asking.origin }
        : null,
    escalating: s.escalateFor && s.escalateFor.id === gap.id ? { origin: s.escalateFor.origin } : null,
    note: s.notes[gap.id] ?? null,
    elsewhereText: away?.text ?? null,
    blocked: decisionBlockOf(row),
    canAct,
    canEscalate: state !== 'elsewhere' && canEscalate(row.requiredRole, viewerRole) && canAct,
    barKind: barKindOf(row),
  };
}

/** The store's message: its live undo and the pass-on sheet with its row. */
export function messageViewOf(s: DeskState): GapMessageView {
  const e = s.escalateFor;
  const row = e ? s.items.find((x) => x.id === e.id) : undefined;
  return { undo: s.undo, escalateFor: e && row ? { row, origin: e.origin } : null };
}
