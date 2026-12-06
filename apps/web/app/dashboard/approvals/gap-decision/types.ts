/**
 * INV-04 · the host's callbacks of the exported decision (WORKPLAN S9: `onDecided`, `onUndone`, `onFailed`,
 * `onAsk(open)`, plus `onSent` for the moment a decision shows and `onUndoExpired` for focus when the undo message
 * ends) and their events. Each event is delivered ONCE: to the view whose press started it while that view is
 * mounted, else to another mounted view of the same gap, else to a mounted view of no gap (the undo message); with
 * none mounted it is dropped. Types only.
 */
import type { DeskState, FailureOutcome } from '../desk-state';
import type { How, Origin, QueueItem } from '../desk-types';
import type { DecisionProcedure } from '../vocab';
import type { DecisionFigure } from './runner';

/** A decision of one gap. */
export interface GapEvent {
  gapId: string;
  /** The row the decision was taken on (with what a refusal patched into it). */
  row: QueueItem;
  procedure: DecisionProcedure;
  /** The decision's done label: "נוסף לבקשת הזיכוי", "שולם כפי שחויב", "העותק לא ישולם", "נבדק", "הועבר לבעלים". */
  result: string;
  how: How;
  origin: Origin;
}

export interface GapSentEvent extends GapEvent {
  /** The store's state just before the decision showed: a host with a queue counts "what is left" and finds the next
   *  gap in it (a decision lowers the optimistic counts at once). A host with no queue can ignore it. */
  before: DeskState;
}

export interface GapDecidedEvent extends GapEvent {
  /** The undo message's words, the desk's "{verb} · {amount} {basis}" (or the verb alone): say it (≤ 8 words). */
  message: string;
  /** The figure the decision names, with its VAT basis; null when it names none. */
  amount: DecisionFigure;
}

export interface GapFailedEvent extends GapEvent {
  /** Why the server refused it: amount changed, passed to you, decided elsewhere (by which role), forbidden, error. */
  outcome: FailureOutcome;
  /** The refusal in the desk's words, one line. */
  message: string;
}

export interface GapUndoneEvent {
  /** The gaps that are open again. */
  ids: string[];
  /** The line to say: "ההחלטה בוטלה" (a host with no queue). */
  message: string;
}

export interface GapCallbacks {
  /** The decision shows at once and its request is sent (the gap reads as decided until the server answers). */
  onSent?(e: GapSentEvent): void;
  /** The server took the decision; the undo message is up. Refresh what shows the gap here. */
  onDecided?(e: GapDecidedEvent): void;
  /** The server refused the decision or the request failed; the decision is rolled back and the note is shown. */
  onFailed?(e: GapFailedEvent): void;
  /** The undo went through: the gaps are open again. Refresh what shows them. */
  onUndone?(e: GapUndoneEvent): void;
  /** The undo message's time is up. `hadFocus`: the focus was inside it — move it to a control in sight. */
  onUndoExpired?(info: { hadFocus: boolean }): void;
  /** The reasons question opened (true) or closed (false) for `gapId`, with why: the host moves focus by it (open:
   *  to the first reason; closed by 'back': to "שלמו כפי שחויב"; closed by 'decided': where the decision sends it). */
  onAsk?(open: boolean, e: AskEvent): void;
}

/**
 * Why the question opened or closed. Opened: 'opened', or 'again' ("שלמו כפי שחויב" pressed while it is open — the
 * reason already typed stays). Closed: 'back' ("חזרה", Escape), 'decided' (a reason was picked: the decision is sent),
 * 'replaced' (another gap's question or decision), 'data' (the gap came with other facts, or left), 'nav' (the host
 * moved to another gap), 'other'.
 */
export type AskWhy = 'opened' | 'again' | 'back' | 'decided' | 'replaced' | 'data' | 'nav' | 'other';

export interface AskEvent {
  gapId: string;
  /** Where the press that opened it came from (`Origin`: the rows' keys, or a bar / card / dock button). */
  origin: Origin;
  why: AskWhy;
}
