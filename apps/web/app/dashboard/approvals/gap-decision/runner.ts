/**
 * INV-04 · the async half of one decision and of the undo (WORKPLAN S9), taken out of the desk's queue controller
 * (DS3-04 `use-desk.ts` decide() / undoLast() / expireUndo()) so that the desk and the invoice screen decide through
 * one implementation. Every decision calls the same procedure with the same input as before, built by the desk's pure
 * `decisionCall` / `reopenCall`; a decision shows at once (`decide/start`) and rolls back exactly on failure
 * (`decide/fail` with `failureOutcome`); the undo is offered for 10 s and never asked of the server after the 12 s cap
 * (undo-window.ts). No number of the undo changes.
 *
 * What a host does around a decision (the desk: move `?sel=`, focus, the next page, the announcer, the summary
 * refresh; the invoice screen: refresh its cards, speak) arrives as per-call hooks. Nothing here reads or writes the
 * host's page: no address, no paging, no `queueSummary`.
 */
import type { inferRouterInputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api'; // type-only (G-16 client-api-value-import safe)
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import type { Translator } from '@/lib/i18n/translate';
import { decisionBlockOf, type AmountBasis } from '../desk-facts';
import {
  decisionCall,
  failureOutcome,
  isOpenRow,
  reopenCall,
  type Decide,
  type DecisionError,
  type DeskState,
  type FailureOutcome,
} from '../desk-state';
import { decisionAmount, toastText } from '../desk-text';
import type { How, Origin, QueueItem, UndoView } from '../desk-types';
import { DOUBLE_ACTIVATION_MS, UNDO_CAP_MS } from '../undo-window';
import type { DecisionStore } from './store';
import { decisionMessage } from './words';

type T = Translator<typeof approvalsHe>;
type ApprovalsInput = inferRouterInputs<AppRouter>['approvals'];

/** The four procedures a decision of one gap and its undo call (the desk's batch adds decideMany / reopenMany). */
export interface DecisionTransport {
  approve(input: ApprovalsInput['approve']): Promise<unknown>;
  reject(input: ApprovalsInput['reject']): Promise<unknown>;
  escalate(input: ApprovalsInput['escalate']): Promise<unknown>;
  reopen(input: ApprovalsInput['reopen']): Promise<unknown>;
  reopenMany(input: ApprovalsInput['reopenMany']): Promise<unknown>;
}

/** What every decision of a host shares. */
export interface DecisionDeps {
  store: DecisionStore;
  transport: DecisionTransport;
  t: T;
  locale: 'he' | 'en';
  /** The viewer's role: a refusal reads it (a gap passed on to the owner while the owner looked at it). */
  viewerRole: string | null;
}

/** One decision: the gap's row, the procedure with its input's parts, the words, and how it was taken. */
export interface DecisionArgs {
  row: QueueItem;
  action: Decide;
  /** The decision's done label (the toast's verb, the done row's result). */
  doneLabel: string;
  /** The figure the toast names: the claim (claim variant) or |Δ| (the rest), P6. */
  amountKind: 'claim' | 'delta';
  how: How;
  origin: Origin;
}

/** The figure a decision names, with its VAT basis (null when it names none, R5). */
export type DecisionFigure = { agorot: bigint; basis: AmountBasis } | null;

export interface SentEvent extends DecisionArgs {
  /** The state just before the decision showed (the desk counts "נותרו" from it and finds the next gap in it). */
  before: DeskState;
}
export interface DecidedEvent extends DecisionArgs {
  amount: DecisionFigure;
  /** The undo message's text: the desk's "{verb} · {amount} {basis}" (or the verb alone). */
  message: string;
  undo: UndoView;
}
export interface FailedEvent extends DecisionArgs {
  outcome: FailureOutcome;
}

export interface DecisionHooks {
  /** The decision shows (`decide/start` dispatched) and its request is being sent. */
  onSent?(e: SentEvent): void;
  /** The server took it; the undo is offered. */
  onDecided?(e: DecidedEvent): void;
  /** The server refused it (or the request failed); the store rolled it back. */
  onFailed?(e: FailedEvent): void;
}

function send(transport: DecisionTransport, row: QueueItem, action: Decide): Promise<unknown> {
  const req = decisionCall(row, action);
  switch (req.procedure) {
    case 'approve':
      return transport.approve(req.input);
    case 'reject':
      return transport.reject(req.input);
    case 'escalate':
      return transport.escalate(req.input);
  }
}

/**
 * One decision (DS3-04 decide(), unchanged in what it sends and when): refused without a request while the gap is in
 * flight or not open, within the double-activation window, or — for anything but a pass-on — while a page question
 * holds its invoice (#190, P13). Returns whether it was sent.
 */
export function runDecision(deps: DecisionDeps, args: DecisionArgs, hooks: DecisionHooks = {}): boolean {
  const { store, transport, t, locale, viewerRole } = deps;
  const d = args.row;
  const before = store.getState();
  if (before.inFlight.has(d.id) || !isOpenRow(before, d.id)) return false;
  // A gap the viewer may only read is never sent (the server would refuse it as FORBIDDEN).
  if (d.canAct === false) return false;
  if (Date.now() - store.lastDecisionAt < DOUBLE_ACTIVATION_MS) return false;
  if (args.action.procedure !== 'escalate' && decisionBlockOf(d)) return false;
  store.lastDecisionAt = Date.now();
  store.dispatch({ type: 'decide/start', ids: [d.id], how: args.how, result: args.doneLabel });
  hooks.onSent?.({ ...args, before });
  const sentAt = Date.now();
  send(transport, d, args.action).then(
    () => {
      const amount = decisionAmount(d, args.amountKind);
      const undo: UndoView = {
        // The owner on another role's gap: "…, החלטתם במקום הניהול" (INV-04 slice 4); a pass-on names none.
        text:
          args.action.procedure === 'escalate'
            ? toastText(t, locale, args.doneLabel, amount)
            : decisionMessage(t, locale, args.doneLabel, amount, d, viewerRole),
        sentAt,
        capAt: sentAt + UNDO_CAP_MS,
        shownAt: Date.now(),
        instant: args.how !== 'pointer',
        failed: false,
        busy: false,
        ids: [d.id],
        bulk: false,
      };
      store.dispatch({ type: 'decide/ok', ids: [d.id], undo });
      hooks.onDecided?.({ ...args, amount, message: undo.text, undo });
    },
    (err: unknown) => {
      store.lastDecisionAt = 0;
      const outcome = failureOutcome(err as DecisionError | null, d, viewerRole, t, locale);
      store.dispatch({
        type: 'decide/fail',
        ids: [d.id],
        outcome,
        retry: outcome.kind === 'error' ? { action: args.action, doneLabel: args.doneLabel, amountKind: args.amountKind } : null,
      });
      hooks.onFailed?.({ ...args, outcome });
    },
  );
  return true;
}

export interface UndoneEvent {
  /** The gaps that are open again (one, or a bulk decision's). */
  ids: string[];
  how: How;
}

export interface UndoHooks {
  /** The undo's cap has passed: nothing is asked of the server. Default: the undo ends (`undo/expire`). */
  onCapPassed?(u: UndoView): void;
  onUndone?(e: UndoneEvent): void;
  onUndoFailed?(): void;
}

/**
 * Takes the last decision back (DS3-04 undoLast(), unchanged): only the live undo of this store, never after its cap
 * (UNDO_CAP_MS, 3 s before the server's REOPEN_WINDOW_MS), `reopen` for one gap and `reopenMany` for a bulk decision.
 * The server refuses anyone but the decider. Returns what happened.
 */
export function runUndo(deps: DecisionDeps, how: How, hooks: UndoHooks = {}): 'sent' | 'capped' | 'none' {
  const { store, transport, t } = deps;
  const u = store.getState().undo;
  if (!u || u.failed || u.busy) return 'none';
  const first = u.ids[0];
  const req = reopenCall(u);
  if (!first || !req) return 'none';
  if (Date.now() >= u.capAt) {
    if (hooks.onCapPassed) hooks.onCapPassed(u);
    else store.dispatch({ type: 'undo/expire', sentAt: u.sentAt });
    return 'capped';
  }
  store.dispatch({ type: 'undo/start', sentAt: u.sentAt });
  const call: Promise<unknown> = req.procedure === 'reopenMany' ? transport.reopenMany(req.input) : transport.reopen(req.input);
  call.then(
    () => {
      store.dispatch({ type: 'undo/ok', ids: u.ids, sentAt: u.sentAt, how });
      hooks.onUndone?.({ ids: u.ids, how });
    },
    (err: unknown) => {
      // No server code (a refusal carries one): the reopen may have gone through, the answer was lost.
      const unknown = (err as { data?: { code?: unknown } } | null)?.data?.code == null;
      store.dispatch({ type: 'undo/fail', sentAt: u.sentAt, text: t('undo.failed'), unknown });
      hooks.onUndoFailed?.();
    },
  );
  return 'sent';
}

/**
 * The undo message's time is up (its own timer, or the cap): that undo ends and its decided rows settle. `sentAt` is
 * the undo the message shows, so its expiry never ends a newer decision's undo that it has not drawn yet; undefined
 * ends the live one (as DS3-04 did).
 */
export function endUndo(store: DecisionStore, sentAt: number | undefined): void {
  store.dispatch({ type: 'undo/expire', sentAt });
}
