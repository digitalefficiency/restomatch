/**
 * INV-04 · the host's callbacks of the exported decision (WORKPLAN S9: `onDecided`, `onUndone`, `onFailed`,
 * `onAsk(open)`, plus `onSent` for the moment a decision shows, `onSheet(open)` for the pass-on sheet and
 * `onUndoExpired` for focus when the undo message ends) and their events. Each event is delivered ONCE: to the view
 * whose press started it while that view is mounted, else to the newest mounted view of the same gap, else to the
 * view of no gap that presents the message (the newest); with none mounted it is dropped. A view of no gap can so get
 * an event about a gap its screen does not show (the host left it while the request ran): the event's row says which
 * invoice it is on. Types only.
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
  /** The pass-on sheet ("העבירו לבעלים") opened (true) or closed (false) for `gapId`, with why ('decided': the pass-on
   *  was sent). The sheet is drawn by the view of no gap that presents the message; the opening goes to the view whose
   *  button was pressed, so a host can make room for it first (the invoice screen closes its whole-screen dialog). */
  onSheet?(open: boolean, e: SheetEvent): void;
}

/**
 * Why the question (or the pass-on sheet) opened or closed. Opened: 'opened', or 'again' (pressed while it is open —
 * the reason already typed stays). Closed: 'back' ("חזרה", Escape, the sheet's close), 'decided' (a reason was picked,
 * or the pass-on was sent: the decision is sent), 'replaced' (another gap's question, sheet or decision), 'data' (the
 * gap came with other facts, or left), 'nav' (the host moved to another gap, or no view shows the gap any more),
 * 'other'.
 */
export type AskWhy = 'opened' | 'again' | 'back' | 'decided' | 'replaced' | 'data' | 'nav' | 'other';

export interface AskEvent {
  gapId: string;
  /** Where the press that opened it came from (`Origin`: the rows' keys, or a bar / card / dock button). */
  origin: Origin;
  why: AskWhy;
}

/** The pass-on sheet's event: the same fields as the question's. */
export type SheetEvent = AskEvent;
