'use client';

/**
 * INV-04 · the exported decision's hooks (WORKPLAN S9) for a host with no queue — the invoice screen (INV-05). A
 * host gives the gap's queue row (never fetched here), the viewer's role and its callbacks; it gets the gap's
 * decision (state + intents) to hand to the views. Every view mounted for one gap, anywhere on the page, reads the
 * tab's one store (`gapDecisionStore()`), so a press in one shows in all and the undo outlives the view that made it.
 * Nothing here reads or writes the host's page: no address, no paging, no `queueSummary`.
 *
 * The desk decides through the same state machine, runner and intents with its own store and hooks (`use-desk.ts`);
 * these hooks add only what a host with no queue needs: the shared store, the views' registration (an event reaches
 * one live view, `host.ts`), and the row handed by the host.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { decisionCounts } from '@/lib/components/notifications/decision-counts';
import { trpc } from '@/lib/trpc/client';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import type { QueueItem } from '../desk-types';
import { gapIntentsFor, messageIntentsFor, type GapDeps } from './host';
import type { DecisionTransport } from './runner';
import { gapDecisionStore, type GapStore, type MountRef } from './store';
import type { GapCallbacks } from './types';
import { gapViewOf, messageViewOf, type GapDecision, type GapMessage } from './view';

/**
 * The five procedures a decision of one gap and its undo call, as the desk calls them (useMutation().mutateAsync). Each
 * is told to the numbers that count gaps (UI-13: the menu, the bell, the branch's row), which are read again after it.
 */
export function useDecisionTransport(): DecisionTransport {
  const approve = trpc.approvals.approve.useMutation();
  const reject = trpc.approvals.reject.useMutation();
  const escalate = trpc.approvals.escalate.useMutation();
  const reopen = trpc.approvals.reopen.useMutation();
  const reopenMany = trpc.approvals.reopenMany.useMutation();
  const a = approve.mutateAsync;
  const r = reject.mutateAsync;
  const e = escalate.mutateAsync;
  const o = reopen.mutateAsync;
  const m = reopenMany.mutateAsync;
  return useMemo(
    () => ({
      approve: (i) => decisionCounts.track(a(i)),
      reject: (i) => decisionCounts.track(r(i)),
      escalate: (i) => decisionCounts.track(e(i)),
      reopen: (i) => decisionCounts.track(o(i)),
      reopenMany: (i) => decisionCounts.track(m(i)),
    }),
    [a, r, e, o, m],
  );
}

/** The store, its state, the shared deps and this view's registration. */
function useGapHost(gapId: string | null, callbacks: GapCallbacks, viewerRole: string | null, given?: GapStore, modal = false) {
  const store = given ?? gapDecisionStore();
  const t = useT(approvals);
  const locale = useLocale();
  const transport = useDecisionTransport();
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getServerState);
  const ref = useRef<GapCallbacks>(callbacks) as MountRef;
  useEffect(() => {
    ref.current = callbacks;
  });
  // Registered before the first paint: the message's presenter is settled before anything is drawn twice.
  useLayoutEffect(() => store.mount(gapId, ref, { modal }), [store, gapId, ref, modal]);
  const deps: GapDeps = { store, transport, t, locale, viewerRole };
  return { store, state, ref, deps };
}

export interface UseGapDecisionInput extends GapCallbacks {
  /** The gap's queue row (`approvals.myQueue({ scope: 'all', invoiceIds })`), given by the host and never fetched. */
  gap: QueueItem;
  /** The viewer's role (`useNavViewer().role`): who may pass a gap on, and the refusal "passed to you". */
  viewerRole: string | null;
  /** A store of the host's own (tests); default the tab's store. */
  store?: GapStore;
}

/**
 * One gap's decision for a view of a host with no queue: its state (open, decided here, decided elsewhere, the
 * question, the note of a refusal) and its intents. Mount it in as many places as the host shows the gap: every mount
 * reads and drives one state. The callbacks of each mount are its own; each event reaches one mounted view.
 */
export function useGapDecision(input: UseGapDecisionInput): GapDecision {
  const { gap, viewerRole } = input;
  const { store, state, ref, deps } = useGapHost(gap.id, input, viewerRole, input.store);

  // The host's row goes into the store (after this view registered, before the first paint). The store keeps the last
  // row handed for the gap and takes a new one only when its decision facts differ, whichever view hands it: a
  // refusal's patch (the new claim), an "already decided" mark and a decided gap survive the host's re-renders and the
  // dock's and the dialog's remounts until the host reads the server again.
  useLayoutEffect(() => {
    store.put(gap);
  }, [store, gap]);

  return { ...gapViewOf(state, gap, viewerRole), ...gapIntentsFor(deps, ref, gap) };
}

export interface UseGapMessageInput extends GapCallbacks {
  viewerRole: string | null;
  /** This view is inside an open modal dialog (the invoice screen's whole-screen dialog, which makes the page behind it
   *  inert): while it is mounted it presents the message, whichever view of no gap mounted last. Default false. */
  modal?: boolean;
  store?: GapStore;
}

/**
 * The view of no gap (the invoice screen's slot `message`): the store's one undo message (the last decision, one at
 * a time) and the pass-on sheet of the gap whose "העבירו לבעלים" was pressed. "בטלו" takes the decision back
 * (`reopen`), never after the cap; the line after an undo is the one without "הפער חזר לתור".
 */
export function useGapMessage(input: UseGapMessageInput): GapMessage {
  const { store, state, ref, deps } = useGapHost(null, input, input.viewerRole, input.store, input.modal === true);
  // One view of no gap presents (the dialog's, else the newest); while none is registered yet (before the first
  // commit), each may.
  const present = useSyncExternalStore(
    store.subscribe,
    () => {
      const p = store.presenter();
      return p === null || p === ref;
    },
    () => true,
  );
  const sentAt = state.undo?.sentAt;
  return {
    ...messageViewOf(state),
    ...messageIntentsFor(deps, ref, sentAt),
    present,
    undoClock: sentAt === undefined ? null : store.undoClock(sentAt),
  };
}
