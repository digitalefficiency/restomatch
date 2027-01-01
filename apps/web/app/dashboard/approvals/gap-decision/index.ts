/**
 * INV-04 · the decision a second screen can mount (WORKPLAN S9). The one entry file: the invoice screen (INV-05)
 * imports from here only. The desk decides through the same parts (its bar draws these views, its controller runs the
 * same runner and intents on the same state machine), so a decision from the invoice screen is the desk's own: the
 * same procedure, the same input, the same words, the same undo.
 *
 * How a host with no queue uses it (the invoice screen):
 * - per view of a gap (a card, the phone's dock, the dialog's foot): `const d = useGapDecision({ gap, viewerRole,
 *   onDecided, onFailed, onAsk, … })`, then `<GapActions d={d} layout="card" host="screen" singleKeys={false} />`
 *   (`parts` splits the pair from the pass-on; 'dock' is the layout of the dock and of the dialog's foot), and where
 *   the question belongs `<GapReasons d={d} layout="card" singleKeys={false} />` (it draws only while `d.asking`),
 *   with `<GapNotes d={d} />` for a refusal's note (draw it in one view of the gap) and `<GapClaimNote row={d.row}
 *   id="…" />` + `claimDescribedBy` where the claim differs from the gap;
 * - for no gap (the slot `message`, mounted in up to two places): `const m = useGapMessage({ viewerRole, modal,
 *   onUndone, onUndoExpired })` (`modal: true` for the view inside the whole-screen dialog), then `<GapUndoMessage
 *   m={m} />` and `<GapEscalateSheet m={m} />` — one view presents them (the dialog's, else the newest), the others
 *   draw nothing, and the next one continues the undo's clock (its pause included);
 * - focus: `onAsk(open, { why })` says when the question opened or closed and why, `onSheet(open, { why })` the same
 *   for the pass-on sheet (open it, then make room: close the dialog); `focusTargetIn(root, …)` finds the first
 *   reason, the "אחר" field, "שלמו כפי שחויב", the primary or "בטלו" inside the host's own container;
 * - the next gap the viewer may decide: `nextToDecide(rows, viewerRole, { withInvoice: true })` over
 *   `approvals.myQueue({ scope: 'all' })`.
 * Every view of one gap shows one state (the tab's store); each event reaches one mounted view (types.ts). The store
 * keeps the last row handed for each gap and takes a new one only with other decision facts, so a view mounted again
 * with the host's old row changes nothing (a refusal's patch, "already decided", the typed reason stay); when no view
 * shows a gap any more, its question and sheet close and what it carried is forgotten, except a gap decided here,
 * which stays decided against a stale copy of the page (store.ts). Nothing here reads or writes the host's page: not
 * its address, not a queue's paging, not `queueSummary`.
 *
 * A gap the viewer may not decide (`canAct` false: the desk lists the other roles' gaps too) draws the read-only
 * sentence in place of its buttons (`GapActions`, variant 'readOnly'; `readOnlyForm` 'short' for a dialog's foot) and
 * sends no request (slice 3).
 */

// The decision of one gap, and the message (undo, pass-on sheet) of a host with no queue.
export { useGapDecision, useGapMessage, useDecisionTransport } from './use-gap-decision';
export type { UseGapDecisionInput, UseGapMessageInput } from './use-gap-decision';
export type { GapDecision, GapDecisionView, GapDecisionIntents, GapMessage, GapMessageView, GapMessageIntents } from './view';
export { gapViewOf, messageViewOf } from './view';
export type {
  GapCallbacks,
  GapEvent,
  GapSentEvent,
  GapDecidedEvent,
  GapFailedEvent,
  GapUndoneEvent,
  AskEvent,
  AskWhy,
  SheetEvent,
} from './types';

// The views.
export {
  GapActions,
  GapNotes,
  GapReasons,
  GapUndoMessage,
  GapEscalateSheet,
  GapClaimNote,
  focusTargetIn,
  variantOf,
  claimNoteShown,
} from './views';
export type { GapLayout, GapVariant, GapActionsProps, GapReasonsProps, GapUndoMessageProps, DecisionBlockText } from './views';

// The order of the next gap the viewer may decide.
export { decidableInOrder, nextToDecide } from './next-gap';
export type { NextGapRow, NextGapOptions } from './next-gap';

// The words.
export { undoneLine, refusalText, blockText, readOnlySentence, inPlaceEnding, decisionMessage } from './words';
export type { DecisionHostKind } from './words';

// The store, the runner and the intents (a host of its own, and tests).
export { createGapStore, createDecisionStore, gapDecisionStore, NO_QUEUE_SUMMARY, SELF_EXPIRY_GRACE_MS } from './store';
export type { DecisionStore, GapStore, GapStoreOptions, MountRef } from './store';
export { runDecision, runUndo, endUndo } from './runner';
export { gapIntentsFor, messageIntentsFor, intentHost, deliverer } from './host';
export type { GapDeps } from './host';
export type { DecisionDeps, DecisionTransport, DecisionArgs, DecisionHooks, DecisionFigure, UndoHooks } from './runner';

// The desk's pure builders: the requests a decision sends (a test feeds the same queue row to the desk and here).
export { approveInput, rejectInput, escalateInput, decisionCall, reopenCall, failureOutcome } from '../desk-state';
export type { Decide, DecisionCall, ReopenCall, FailureOutcome, DeskState } from '../desk-state';
export { PAGE_QUESTION_OPEN } from '../desk-state';

// The undo's windows (no number changes: 10 s visible, never asked after 12 s, the server allows 15 s).
export { UNDO_VISIBLE_MS, UNDO_CAP_MS, REOPEN_WINDOW_MS, DOUBLE_ACTIVATION_MS } from '../undo-window';

// The queue row and the words the views take.
export type { QueueItem, How, Origin, RowNote, RowState, UndoView } from '../desk-types';
export type { WaiveReason } from '../vocab';
