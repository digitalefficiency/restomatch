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
import { trpc } from '@/lib/trpc/client';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { sameDecisionFacts } from '../desk-state';
import type { QueueItem } from '../desk-types';
import { gapIntentsFor, messageIntentsFor, type GapDeps } from './host';
import type { DecisionTransport } from './runner';
import { gapDecisionStore, type GapStore, type MountRef } from './store';
import type { GapCallbacks } from './types';
import { gapViewOf, messageViewOf, type GapDecision, type GapMessage } from './view';

/** The five procedures a decision of one gap and its undo call, as the desk calls them (useMutation().mutateAsync). */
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
    () => ({ approve: (i) => a(i), reject: (i) => r(i), escalate: (i) => e(i), reopen: (i) => o(i), reopenMany: (i) => m(i) }),
    [a, r, e, o, m],
  );
}

/** The store, its state, the shared deps and this view's registration. */
function useGapHost(gapId: string | null, callbacks: GapCallbacks, viewerRole: string | null, given?: GapStore) {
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
  useLayoutEffect(() => store.mount(gapId, ref), [store, gapId, ref]);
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

  // The host's row goes into the store when its facts change; the same facts never twice, so a refusal's patch (the
  // new claim) survives the host's re-renders until the host reads the server again.
  const handed = useRef<QueueItem | null>(null);
  useEffect(() => {
    const last = handed.current;
    const held = store.getState().items.some((x) => x.id === gap.id);
    if (held && last && last.id === gap.id && sameDecisionFacts(last, gap)) return;
    handed.current = gap;
    store.dispatch({ type: 'rows/put', rows: [gap] });
  }, [store, gap]);

  return { ...gapViewOf(state, gap, viewerRole), ...gapIntentsFor(deps, ref, gap) };
}

export interface UseGapMessageInput extends GapCallbacks {
  viewerRole: string | null;
  store?: GapStore;
}

/**
 * The view of no gap (the invoice screen's slot `message`): the store's one undo message (the last decision, one at
 * a time) and the pass-on sheet of the gap whose "העבירו לבעלים" was pressed. "בטלו" takes the decision back
 * (`reopen`), never after the cap; the line after an undo is the one without "הפער חזר לתור".
 */
export function useGapMessage(input: UseGapMessageInput): GapMessage {
  const { store, state, ref, deps } = useGapHost(null, input, input.viewerRole, input.store);
  // The newest view of no gap presents; while none is registered yet (before the first commit), each may.
  const present = useSyncExternalStore(
    store.subscribe,
    () => {
      const p = store.presenter();
      return p === null || p === ref;
    },
    () => true,
  );
  return { ...messageViewOf(state), ...messageIntentsFor(deps, ref, state.undo?.sentAt), present };
}
