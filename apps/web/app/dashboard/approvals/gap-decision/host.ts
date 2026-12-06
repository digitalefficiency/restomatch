/**
 * INV-04 · the intents of a host with no queue (WORKPLAN S9), wired to the views that registered in its store: each
 * event of a decision reaches ONE mounted view — the one whose press started it while it is mounted, else another
 * view of the same gap, else the view of no gap (the undo message); with none mounted it is dropped. The React hooks
 * (`use-gap-decision.ts`) call these; tests call them too. Pure of React.
 */
import type { How, Origin, QueueItem } from '../desk-types';
import type { WaiveReason } from '../vocab';
import {
  claimGap,
  closeEscalate,
  closeReasons,
  hideElsewhere,
  openReasonsFor,
  payAsBilled,
  requestEscalate,
  retryDecision,
  sendEscalation,
  type IntentHost,
} from './intents';
import { endUndo, runDecision, runUndo, type DecisionDeps, type SentEvent } from './runner';
import { ensureRow, type GapStore, type MountRef } from './store';
import type { GapCallbacks, GapEvent } from './types';
import type { GapDecisionIntents, GapMessageIntents } from './view';
import { refusalText, undoneLine } from './words';

/** What a host with no queue decides through: the shared deps over a store whose views register. */
export type GapDeps = DecisionDeps & { store: GapStore };

/** Delivers one event to one live view: `from` while it is mounted, else another view of the gap, else the view of no
 *  gap. */
export function deliverer(store: GapStore, from: MountRef) {
  return function deliver<K extends keyof GapCallbacks>(
    gapId: string | null,
    name: K,
    ...args: Parameters<NonNullable<GapCallbacks[K]>>
  ): void {
    const to = store.liveMount(gapId, from);
    const fn = to?.current[name] as ((...a: Parameters<NonNullable<GapCallbacks[K]>>) => void) | undefined;
    fn?.(...args);
  };
}

/** The runner's event as the host reads it: the gap, its procedure and its done label. */
export function gapEventOf(e: Omit<SentEvent, 'before'>): GapEvent {
  return { gapId: e.row.id, row: e.row, procedure: e.action.procedure, result: e.doneLabel, how: e.how, origin: e.origin };
}

/** The runner with the host's callbacks: onSent, onDecided (with the undo message's words) and onFailed (with the
 *  refusal's words), each delivered once. */
export function intentHost(deps: GapDeps, from: MountRef): IntentHost {
  const deliver = deliverer(deps.store, from);
  return {
    decide: (args) =>
      runDecision(deps, args, {
        onSent: (e) => deliver(e.row.id, 'onSent', { ...gapEventOf(e), before: e.before }),
        onDecided: (e) => deliver(e.row.id, 'onDecided', { ...gapEventOf(e), message: e.message, amount: e.amount }),
        onFailed: (e) =>
          deliver(e.row.id, 'onFailed', {
            ...gapEventOf(e),
            outcome: e.outcome,
            message: refusalText(deps.t, deps.locale, e.outcome, e.row),
          }),
      }),
  };
}

/** The intents of one view of `gap` (registered as `from`). The host's row goes into the store before an action needs
 *  it (a decision reads its row there). */
export function gapIntentsFor(deps: GapDeps, from: MountRef, gap: QueueItem): GapDecisionIntents {
  const { store } = deps;
  const host = intentHost(deps, from);
  const ready = () => ensureRow(store, gap);
  return {
    claim(how: How, origin: Origin) {
      ready();
      claimGap(deps, host, gap.id, how, origin);
    },
    openReasons(_how: How, origin: Origin) {
      ready();
      store.noteAsker(from);
      if (!openReasonsFor(deps, gap.id, origin)) store.noteAsker(null);
    },
    closeReasons() {
      closeReasons(deps);
    },
    pay(code: WaiveReason, reason: string, how: How) {
      payAsBilled(deps, host, code, reason, how, gap.id);
    },
    requestEscalate(origin: Origin) {
      ready();
      requestEscalate(deps, gap.id, origin);
    },
    retry(how?: How) {
      retryDecision(deps, host, gap.id, how);
    },
    hideElsewhere() {
      hideElsewhere(deps, gap.id);
    },
  };
}

/** The intents of the view of no gap (registered as `from`): the undo message and the pass-on sheet. `shownUndoAt` is
 *  the `sentAt` of the undo that view draws (its expiry ends that one, never a newer one). */
export function messageIntentsFor(deps: GapDeps, from: MountRef, shownUndoAt: number | undefined): GapMessageIntents {
  const { store, t } = deps;
  const deliver = deliverer(store, from);
  return {
    undoLast(how: How) {
      runUndo(deps, how, {
        onCapPassed: (u) => {
          endUndo(store, u.sentAt);
          deliver(null, 'onUndoExpired', { hadFocus: true });
        },
        onUndone: (e) => deliver(null, 'onUndone', { ids: e.ids, message: undoneLine(t, 'screen') }),
      });
    },
    expireUndo(info: { hadFocus: boolean }) {
      endUndo(store, shownUndoAt);
      deliver(null, 'onUndoExpired', info);
    },
    escalate(note: string | undefined, how?: How) {
      sendEscalation(deps, intentHost(deps, from), note, how);
    },
    closeEscalate() {
      closeEscalate(deps);
    },
  };
}
