'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { trpc } from '@/lib/trpc/client';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { singleKeysEnabled } from '@/lib/prefs';
import { useTableUrlState } from '@/lib/components/table/useTableUrlState';
import { batchBasisBlock, decisionBlockOf, remainingAfter } from './desk-facts';
import {
  decidedGroupOf,
  gapRoleOf,
  groupsOf,
  nextAfterDecision,
  orderedRows,
  placeOf,
  stepPickable,
} from './desk-groups';
import {
  BATCH_KEY,
  PAGE,
  batchFailSel,
  batchFailureOf,
  batchMutationId,
  batchRefusalOf,
  decideFailBack,
  decideManyInput,
  focusAfterDecision,
  howOr,
  initDeskState,
  isOpenRow,
  liveRows,
  resolveCurrent,
  rowStateOf,
  rowsView,
  stepOpen,
  type BatchOrigin,
  type DecisionError,
} from './desk-state';
import { announceDecided, announceDecidedNoNext, announceNoneMine, batchToastText, ilsText, mayDecideCount } from './desk-text';
import type {
  DecidedGroupView,
  DecidedList,
  DeskController,
  DeskControllerInput,
  FocusIntent,
  How,
  Motion,
  Origin,
  QueueItem,
} from './desk-types';
import {
  claimGap,
  closeReasons as closeReasonsOf,
  hideElsewhere as hideElsewhereOf,
  openReasonsFor,
  payAsBilled,
  requestEscalate as requestEscalateOf,
  retryDecision,
  sendEscalation as sendEscalationOf,
  type IntentHost,
} from './gap-decision/intents';
import { intentHost, type GapDeps } from './gap-decision/host';
import { endUndo, runUndo } from './gap-decision/runner';
import { createGapStore, type MountRef } from './gap-decision/store';
import type { GapCallbacks } from './gap-decision/types';
import { useDecisionTransport } from './gap-decision/use-gap-decision';
import { inPlaceEnding, readOnlySentence } from './gap-decision/words';
import { BULK_CAP_AGOROT, bulkSelection, groupByInvoice, groupPrimary, newClientMutationId } from './groups';
import { makeSummaryRefresher } from './summaryRefresh';
import { DOUBLE_ACTIVATION_MS, UNDO_CAP_MS } from './undo-window';
import type { WaiveReason } from './vocab';

/** The undo toast's root (UndoToast, `data-testid="approvals-undo"`). */
const UNDO_TOAST = '[data-testid="approvals-undo"]';

/** Is focus inside `selector`? Read at the moment of the action, before anything re-renders. */
function focusWithin(selector: string): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.activeElement;
  return el instanceof Element && el.closest(selector) != null;
}

/** Is focus in the desk's rows grid? Decides where a J/K/↑/↓ leaves focus (§5.2): rows → the new row; the bar and the
 *  narrow / landing evidence → it stays. Read at the keydown, before anything re-renders. */
function focusInRows(): boolean {
  return focusWithin('[data-desk-rows]');
}

/** What the next page brought for the gap after the last loaded one: its first new row (null: none came), or a
 *  failed request (the server still holds more; nobody knows the next gap). */
type NextPage = { ok: true; first: QueueItem | null } | { ok: false };

/**
 * The approvals desk's controller (DS3-04 spec §2.7). Owns the queue and its side effects — the summary refresh,
 * `?sel=`, paging, the bulk decision, focus — and hands the views a `DeskController`: plain data plus intents. The
 * views render purely from it; focus is emitted as an intent that `DeskView` resolves (§5.3).
 *
 * One gap's decision is the exported decision's (INV-04 S9, `gap-decision/`): the desk's state lives in a decision
 * store over the same `deskReducer`, and a decision, the undo and the bar's intents run the export's runner and intents
 * with the desk's hooks (move `?sel=`, focus, the next page, the announcer, the summary refresh). So the desk is the
 * export's first user, and the invoice screen decides through the same code.
 *
 * Every decision calls the same procedure with the same input as before (§5.4): approve {discrepancyId,
 * expectedStatus, seenClaimAgorot}, reject {discrepancyId, reason, reasonCode}, escalate {discrepancyId, note},
 * decideMany {items, decision: 'accepted', clientMutationId}, reopen {discrepancyId}, reopenMany {discrepancyIds} —
 * built by the pure `decisionCall` / `decideManyInput` / `reopenCall` of desk-state.ts. A decision shows at once
 * (optimistic) and rolls back exactly on failure.
 */
export function useDesk(input: DeskControllerInput): DeskController {
  const { filters, viewerRole, mode, wide } = input;
  const t = useT(approvals);
  const locale = useLocale();
  const utils = trpc.useUtils();
  const router = useRouter();
  // The desk's own decision store (one per mount, as the reducer was): its state is the server page it was seeded with.
  // It keeps its rows (no pruning) and draws its own undo toast (no self-expiry).
  const [store] = useState(() => createGapStore({ init: initDeskState(input), prune: false, selfExpiry: false }));
  const s = useSyncExternalStore(store.subscribe, store.getState, store.getServerState);
  const dispatch = store.dispatch;
  const [url, updateUrl] = useTableUrlState();

  const transport = useDecisionTransport();
  const decideMany = trpc.approvals.decideMany.useMutation();
  const deps: GapDeps = { store, transport, t, locale, viewerRole };

  /** Server totals after a decision settles (counts only — page 1 is never refetched). */
  // main's refresher (summaryRefresh.ts, #360): only the newest refresh lands, and each one cancels the request in
  // flight, so react-query cannot dedup an undo's refresh onto the approve's stale request. On top, the desk's hold:
  // a refresh asked for before an optimistic change may no longer land (holdSummary) — `askedHold` is the hold in
  // force when the newest refresh was asked for (an older one never lands anyway).
  const holdSeq = useRef(0);
  const askedHold = useRef(0);
  const refresher = useMemo(
    () =>
      makeSummaryRefresher({
        cancel: () => utils.approvals.queueSummary.cancel(filters),
        fetch: async () => {
          const hold = askedHold.current;
          return { hold, value: await utils.approvals.queueSummary.fetch(filters, { staleTime: 0 }) };
        },
        apply: ({ hold, value }) => {
          if (hold === holdSeq.current) dispatch({ type: 'summary/set', summary: value });
        },
      }),
    [utils, filters, dispatch],
  );
  // INV-04 slice 7: "הוחלט היום" (INV-00's `approvals.decided` under the same filters), held apart from the store's paged
  // rows and refreshed with the summary after every settle, by the same refresher (only the newest read lands). Finance
  // roles only: the read is theirs.
  const [decided, setDecided] = useState<DecidedList | null>(input.initialDecided ?? null);
  const decidedRef = useRef(decided);
  decidedRef.current = decided;
  const readsDecided = gapRoleOf(viewerRole) != null;
  const decidedRefresher = useMemo(() => {
    const decidedInput = { period: 'today' as const, ...filters };
    return makeSummaryRefresher<DecidedList>({
      cancel: () => utils.approvals.decided.cancel(decidedInput),
      fetch: () => utils.approvals.decided.fetch(decidedInput, { staleTime: 0 }),
      apply: (value) => setDecided(value),
    });
  }, [utils, filters]);
  const refreshSummary = useCallback(() => {
    askedHold.current = holdSeq.current;
    if (readsDecided) void decidedRefresher();
    return refresher();
  }, [refresher, decidedRefresher, readsDecided]);
  /** An optimistic change is about to move the totals: a refresh asked for before it would land server totals that
   *  still count these rows, and a rollback would then add them back twice — it may no longer land. Every decision
   *  settles with a refresh of its own (OK or failure), so the head is corrected right after. */
  const holdSummary = () => {
    holdSeq.current += 1;
  };

  // The current gap = `?sel=` when it is open or decided elsewhere, else the first open row. Resolved, never written:
  // nothing touches the URL on load (consent-clearance:55, W1-04:248-259).
  // INV-04 slice 2: the desk's order, by who decides (the viewer's own group first, `desk-groups.ts`); J/K, the position
  // and the default current row read it. The default may be a row the viewer only reads (SPEC §5.5).
  const sel = url.sel;
  const order = useMemo(() => orderedRows(s, viewerRole), [s, viewerRole]);
  // INV-04 slice 7: "הוחלט היום" comes after the role groups; `?sel=` may name one of its gaps, picked and never decided
  // again (`current` is null then: the bar's intents act on nothing).
  const decidedGroup = useMemo(() => decidedGroupOf(s, decided), [s, decided]);
  const decidedPick = sel != null ? (decidedGroup?.rows.find((r) => r.id === sel) ?? null) : null;
  const current = decidedPick ? null : resolveCurrent(s, sel, order);

  // The latest values for handlers and async callbacks (a decision's response reads the state of its own time): the
  // store's state is current between renders too.
  const stateRef = { get current() { return store.getState(); } };
  const selRef = useRef(sel);
  selRef.current = sel;
  const currentRef = useRef(current);
  currentRef.current = current;
  /** The picked gap: the current one, else the one picked from "הוחלט היום" (J/K and focus step from it). */
  const pickedRef = useRef<string | null>(null);
  pickedRef.current = current?.id ?? decidedPick?.id ?? null;
  /** The ids of "הוחלט היום" as drawn now: the store's state between renders and the last decided read. */
  const decidedIdsNow = (): string[] =>
    decidedGroupOf(store.getState(), decidedRef.current)?.rows.map((r) => r.id) ?? [];
  /** The undo the toast shows (this render's): its expiry never ends a newer one that has not rendered yet. */
  const renderedUndo = useRef(s.undo);
  renderedUndo.current = s.undo;
  // The 350 ms double-activation guard (reset when a decision failed or met a CONFLICT, D30) is the store's
  // `lastDecisionAt`: one decision, a bulk decision and the export's runner share it.
  /** One replay id per attempt on the same selection (decideMany's clientMutationId). */
  const batchAttempt = useRef<{ key: string; id: string } | null>(null);
  /** Counts announcements: one built later (when the next page lands) never replaces a newer one. */
  const announceSeq = useRef(0);
  /** INV-04 slice 6: the gaps passed on here and kept as rows (their undo reads them again). */
  const keptPassOns = useRef(new Set<string>());
  /** A read-only refusal's sentence, set a moment after the announcer is emptied (refuse()). */
  const refuseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (refuseTimer.current) clearTimeout(refuseTimer.current);
    },
    [],
  );

  /** `?sel=` through the table URL state (replaceState, other parameters kept); null removes it. */
  const writeSel = (id: string | null) => {
    selRef.current = id;
    updateUrl({ sel: id });
  };
  const setFocus = (focus: FocusIntent | null) => dispatch({ type: 'focus/set', focus });
  const announce = (text: string) => {
    announceSeq.current += 1;
    dispatch({ type: 'announce', text });
  };

  // No multi-select below 1280 px (§5.7, R13/P3): the selection clears when the window narrows.
  useEffect(() => {
    if (!wide) dispatch({ type: 'check/clear' });
  }, [wide, dispatch]);

  // R9: the reasons row belongs to one gap. select / move / prev-next close it themselves; when `?sel=` changes from
  // outside (Back, another table hook) it closes here, so the keys never stay in "asking" for a gap not shown.
  const askingId = s.asking?.id ?? null;
  const currentId = current?.id ?? null;
  useEffect(() => {
    if (askingId != null && askingId !== currentId) dispatch({ type: 'ask/close', why: 'nav' });
  }, [askingId, currentId, dispatch]);

  /* ───────────────────────── one decision ───────────────────────── */

  /**
   * One decision runs through the exported decision (gap-decision: the runner's guards, optimistic start, request,
   * undo and rollback), with the desk as the host: the desk is one registered view of its store, and these are its
   * callbacks — DS3-04's decide(), unchanged. When it shows: `?sel=` moves to the next gap and focus follows how it was
   * decided (the next page brings the next gap when none is loaded). When the server takes it: the announcer names the
   * next gap and the head is refreshed. When it is refused: `?sel=` comes back to the gap (if the user has not moved)
   * and the head is refreshed. What one decision needs from its start to its answer is kept per gap (one decision per
   * gap is in flight at a time).
   */
  interface DecisionCtx {
    next: QueueItem | null;
    /** The announcer's "נותרו" counts from before the decision (list.tsx:261). */
    countBefore: number;
    advance: boolean;
    /** No loaded gap comes next, but the server holds more: the next page brings the next gap. */
    awaitingPage: boolean;
    /** Where `?sel=` went because of this decision (the next loaded gap, or the next page's first once it came up). A
     *  failure rolls back while `?sel=` still names it (the user has not moved). */
    landedOn: string | null;
    nextPage: Promise<NextPage> | null;
  }
  const pending = useRef(new Map<string, DecisionCtx>());

  const deskCallbacks: GapCallbacks = {
    onSent: ({ before: st, row: d, how, origin }) => {
      // The next gap: the first the viewer may decide (S9's nextToDecide), never a row it only reads.
      const nextId = nextAfterDecision(st, viewerRole, [d.id]);
      const ctx: DecisionCtx = {
        next: nextId ? (st.items.find((x) => x.id === nextId) ?? null) : null,
        // INV-04 slice 10: the gaps the viewer may decide, as the bar's hint counts them.
        countBefore: mayDecideCount(st.summary),
        advance: currentRef.current?.id === d.id,
        awaitingPage: nextId == null && st.hasMore,
        landedOn: nextId,
        nextPage: null,
      };
      pending.current.set(d.id, ctx);
      holdSummary();
      if (ctx.advance) {
        writeSel(nextId);
        setFocus(focusAfterDecision({ how, origin, nextId, hasMore: st.hasMore }));
        if (ctx.awaitingPage) {
          ctx.nextPage = continueOnNextPage(
            (id) => focusAfterDecision({ how, origin, nextId: id }),
            (id) => {
              ctx.landedOn = id;
            },
          );
        }
      }
    },
    onDecided: ({ row: d, result: doneLabel, amount, procedure }) => {
      const ctx = pending.current.get(d.id);
      pending.current.delete(d.id);
      // The owner on another role's gap: the first sentence ends with "החלטתם במקום …" (never on a pass-on).
      const inPlace = procedure === 'escalate' ? null : inPlaceEnding(d, viewerRole, locale);
      // INV-04 slice 6: a gap passed on stays a row, the owner's now, read-only to the role that passed it.
      if (procedure === 'escalate') void keepPassedOn(d);
      const remaining = remainingAfter(ctx?.countBefore ?? 0);
      const page = ctx?.nextPage ?? null;
      if (page) {
        // The next gap is the next page's first: name it once the page has landed — "אין עוד פערים" only when the page
        // brought no new gap, and no claim at all when it failed.
        const seq = announceSeq.current;
        void page.then((p) => {
          if (seq !== announceSeq.current) return; // a newer announcement has spoken since
          announce(
            !p.ok
              ? announceDecidedNoNext(t, locale, doneLabel, d, amount, singleKeysEnabled(), inPlace)
              : !p.first && othersOpen(d.id)
                ? announceNoneMine(t, locale, doneLabel, d, amount, singleKeysEnabled(), inPlace)
                : announceDecided(t, locale, doneLabel, d, amount, p.first, remaining, singleKeysEnabled(), inPlace),
          );
        });
      } else if (ctx?.awaitingPage) {
        announce(announceDecidedNoNext(t, locale, doneLabel, d, amount, singleKeysEnabled(), inPlace));
      } else if (!ctx?.next && othersOpen(d.id)) {
        // Nothing more the viewer may decide, while the others' gaps stay open: never "אין עוד פערים".
        announce(announceNoneMine(t, locale, doneLabel, d, amount, singleKeysEnabled(), inPlace));
      } else {
        announce(announceDecided(t, locale, doneLabel, d, amount, ctx?.next ?? null, remaining, singleKeysEnabled(), inPlace));
      }
      void refreshSummary();
    },
    onFailed: ({ row: d, outcome }) => {
      const ctx = pending.current.get(d.id);
      pending.current.delete(d.id);
      // The user has not moved: back to the failed gap, its bar speaks (§5.3).
      const back = decideFailBack({
        advance: ctx?.advance ?? false,
        sel: selRef.current,
        landedOn: ctx?.landedOn ?? null,
        id: d.id,
        outcome: outcome.kind,
      });
      if (back) {
        writeSel(back.sel);
        setFocus(back.focus);
      }
      void refreshSummary(); // every outcome: the server's totals replace whatever landed while it was in flight
    },
    onAsk: (open, { gapId, origin, why }) => {
      // Pointer or keyboard alike, the first chip takes focus (§5.3, W1-07:228).
      if (open) {
        setFocus({ to: 'firstChip' });
        return;
      }
      // "חזרה" or Escape: origin queue at the desk → back to the row's cell; the bar (and narrow / landing) → "שלמו כפי
      // שחויב". A question closed by a decision, a move or new rows leaves focus to them.
      if (why === 'back') {
        setFocus(mode === 'desk' && wide && origin === 'queue' ? { to: 'row', id: gapId } : { to: 'reject' });
      }
    },
  };
  /** The desk as a view of its store (of no gap: every event of its store reaches it). */
  const deskView = useRef<GapCallbacks>(deskCallbacks) as MountRef;
  deskView.current = deskCallbacks;
  useLayoutEffect(() => store.mount(null, deskView), [store, deskView]);

  /** The export's intents act through the desk's view, and a row linked to its order opens the invoice screen. */
  const host: IntentHost = {
    ...intentHost(deps, deskView),
    // Key 1 does what it does today: it opens the invoice to link it to its order (P11a).
    onLink: (row) => router.push(row.invoiceId ? `/dashboard/invoices/${row.invoiceId}` : '/dashboard/invoices'),
  };

  /* ───────────────────────── bulk and group (optimistic, R11) ───────────────────────── */

  async function reloadQueue() {
    try {
      const fresh = await utils.approvals.myQueue.fetch({ limit: PAGE, ...filters, scope: 'all' }, { staleTime: 0 });
      dispatch({ type: 'rows/reset', rows: fresh, hasMore: fresh.length >= PAGE });
    } catch {
      /* the note already says the outcome is unknown */
    }
    void refreshSummary();
  }

  /**
   * Bulk approve (exec-desktop-08): ONE server call, all-or-nothing. The server refuses a blocking row and any
   * invoice over ₪200 on its own; the UI never offers those (BatchBar / group primary), so a refusal here is a race.
   * Only rows still open join (exactly the rows batch/start marks, so a rollback restores exactly them).
   */
  function decideBatch(rows: QueueItem[], origin: BatchOrigin, how: How): void {
    const st = stateRef.current;
    const open = rows.filter((r) => isOpenRow(st, r.id));
    if (open.length === 0 || st.inFlight.has(BATCH_KEY)) return;
    if (Date.now() - store.lastDecisionAt < DOUBLE_ACTIVATION_MS) return;
    store.lastDecisionAt = Date.now();
    const ids = open.map((r) => r.id);
    batchAttempt.current = batchMutationId(batchAttempt.current, ids, newClientMutationId);
    const clientMutationId = batchAttempt.current.id;
    const sumAgorot = open.reduce((n, r) => n + (r.claimable ? Math.max(0, r.claimAgorot) : 0), 0);
    const verb = origin === 'group' ? t('desk.groupApproveDone') : t('decision.approved');
    const cur = currentRef.current;
    const advance = cur != null && ids.includes(cur.id);
    const target = advance ? nextAfterDecision(st, viewerRole, ids) : (cur?.id ?? null);
    const awaitingPage = advance && target == null && st.hasMore;
    // Where `?sel=` went (as decide()): a group refusal returns while `?sel=` still names it.
    let landedOn: string | null = target;
    dispatch({ type: 'batch/start', ids, origin, result: t('decision.approved') });
    holdSummary();
    if (advance) writeSel(target);
    setFocus(target ? { to: 'row', id: target } : awaitingPage ? { to: 'stay' } : { to: 'empty' });
    if (awaitingPage) {
      void continueOnNextPage(
        (id) => ({ to: 'row', id }),
        (id) => {
          landedOn = id;
        },
      );
    }
    const sentAt = Date.now();
    decideMany.mutateAsync(decideManyInput(open, clientMutationId)).then(
      () => {
        batchAttempt.current = null;
        const text = batchToastText(t, locale, open.length, sumAgorot);
        dispatch({
          type: 'batch/ok',
          ids,
          undo: {
            text,
            sentAt,
            capAt: sentAt + UNDO_CAP_MS,
            instant: how !== 'pointer', // key and keyboard changes never animate (§4.10)
            failed: false,
            busy: false,
            ids,
            bulk: true,
          },
        });
        announce(`${verb} · ${text}`);
        void refreshSummary();
      },
      (err: unknown) => {
        store.lastDecisionAt = 0;
        const failure = batchFailureOf(err as DecisionError | null);
        const note = t(failure.note);
        dispatch({ type: 'batch/fail', ids, origin, note });
        const back = batchFailSel({ origin, advance, sel: selRef.current, target: landedOn, ids });
        if (back != null) {
          // The user has not moved: back to the refused invoice's first gap, its bar shows the note.
          writeSel(back);
          setFocus({ to: 'primary' });
        }
        // A selection's note sits in the BatchBar, which is no live region and goes once a reload clears the
        // selection (batchUnknown): the announcer says it.
        if (origin === 'selection') announce(note);
        // Network / server error: the batch may or may not have committed — reload (it refreshes the totals too).
        if (failure.unknown) void reloadQueue();
        else void refreshSummary();
      },
    );
  }

  /* ───────────────────────── undo ───────────────────────── */

  /** Z or "בטלו": the export's runner takes the last decision back (never after the cap), with the desk's focus. */
  function undoLast(how: How): void {
    runUndo(deps, how, {
      // Never ask the server after the cap. The toast goes: a click or Enter on its button had focus inside it, and so
      // had a Z pressed there — focus moves on (§5.3), never to body.
      onCapPassed: () => expireUndo({ hadFocus: how !== 'key' || focusWithin(UNDO_TOAST) }),
      onUndone: ({ ids }) => {
        const first = ids[0];
        if (!first) return;
        // A pass-on undone: the server put the gap back where it was; read it again (it was kept as the owner's row).
        const passed = ids.filter((id) => keptPassOns.current.delete(id));
        if (passed.length > 0) void rereadRows(passed);
        writeSel(first);
        setFocus({ to: 'row', id: first });
        announce(t('undo.undone'));
        void refreshSummary();
      },
    });
  }

  function expireUndo(info: { hadFocus: boolean }): void {
    endUndo(store, renderedUndo.current?.sentAt);
    if (!info.hadFocus) return;
    const picked = pickedRef.current;
    setFocus(picked ? { to: 'row', id: picked } : { to: 'empty' });
  }

  /* ───────────────────────── paging ───────────────────────── */

  /** The page request in flight: a second caller shares it (one page at a time). */
  const fetching = useRef<Promise<{ fresh: QueueItem[]; hasMore: boolean }> | null>(null);

  /** Keyset paging after the last LOADED row (decided or not — the server recomputes its sort key from the row), so
   *  rows decided elsewhere never make the next page skip anything. Resolves with the rows that were new and the
   *  page's own "has more" (the state has not re-rendered yet when the caller reads it). */
  function fetchMore(): Promise<{ fresh: QueueItem[]; hasMore: boolean }> {
    if (fetching.current) return fetching.current;
    const st = stateRef.current;
    const last = st.items[st.items.length - 1];
    if (!last) return Promise.resolve({ fresh: [], hasMore: st.hasMore });
    dispatch({ type: 'loadMore/busy', busy: true });
    const page = (async () => {
      try {
        const next = await utils.approvals.myQueue.fetch(
          { limit: PAGE, ...filters, scope: 'all', afterId: last.id },
          { staleTime: 0 },
        );
        const seen = new Set(stateRef.current.items.map((x) => x.id));
        const hasMore = next.length >= PAGE;
        dispatch({ type: 'rows/append', rows: next, hasMore });
        return { fresh: next.filter((x) => !seen.has(x.id)), hasMore };
      } finally {
        fetching.current = null;
        dispatch({ type: 'loadMore/busy', busy: false });
      }
    })();
    fetching.current = page;
    return page;
  }

  function loadMore(): void {
    fetchMore().then(
      ({ fresh, hasMore }) => {
        // The LoadMore button unmounts once nothing is left: the first new row takes focus if it was lost (§5.3) —
        // the first in the desk's order (the page's rows slot into their groups).
        const ids = new Set(fresh.map((x) => x.id));
        const first = orderedRows(stateRef.current, viewerRole).find((x) => ids.has(x.id));
        if (!hasMore && first) setFocus({ to: 'row', id: first.id, onlyIfLost: true });
      },
      () => {
        /* the rows shown stay right; LoadMore keeps its button, so the next click retries */
      },
    );
  }

  /**
   * The last loaded gap is gone (decided, or hidden) while the server holds more: load the next page and bring its
   * first gap up — unless the user moved meanwhile. On narrow and on the landing there is no LoadMore button (the rows
   * are desk-only), so without this the next page would be out of reach (today's list shows LoadMore at every width).
   * `onGo(id)` runs just before the first gap is brought up (the caller's rollback follows it). Resolves with what the
   * page brought (the announcer names that first gap).
   */
  function continueOnNextPage(focusFor: (id: string) => FocusIntent, onGo?: (id: string) => void): Promise<NextPage> {
    if (!stateRef.current.hasMore) return Promise.resolve({ ok: true, first: null });
    return fetchMore().then(
      (): NextPage | Promise<NextPage> => {
        // The first gap the viewer may decide once the page is in (a new row may be one it only reads).
        const st = stateRef.current;
        const nextId = nextAfterDecision(st, viewerRole);
        const first = nextId ? (st.items.find((x) => x.id === nextId) ?? null) : null;
        // A page of gaps the viewer only reads: the next one it may decide can be further on (pages of 50, in the
        // server's order). The pages end, so this does too.
        if (!first && st.hasMore) return continueOnNextPage(focusFor, onGo);
        if (first && selRef.current == null) {
          onGo?.(first.id);
          go(first.id, null, focusFor(first.id));
        }
        return { ok: true, first };
      },
      (): NextPage => ({ ok: false }), // the empty state stays; the queue head still counts what the server holds
    );
  }

  /* ───────────────────────── moving ───────────────────────── */

  function go(id: string | null, motion: Motion, focus: FocusIntent | undefined): void {
    writeSel(id);
    dispatch({ type: 'nav', motion, focus });
  }

  function move(delta: 1 | -1, how: How, via: 'key' | 'nav', from?: string): void {
    const st = stateRef.current;
    const keyFromRows = via === 'key' && focusInRows();
    const focusFor = (id: string): FocusIntent =>
      via === 'nav' ? { to: 'navFallback', from: delta > 0 ? 'next' : 'prev' } : keyFromRows ? { to: 'row', id } : { to: 'stay' };
    const motion: Motion = how === 'pointer' ? (delta > 0 ? 'next' : 'prev') : null;
    // A key on another row's cell or checkbox steps from that row, as list.tsx:486-488 stepped from the focused card.
    const fromId = typeof from === 'string' ? from : pickedRef.current;
    // INV-04 slice 7: the open rows in the desk's order, then "הוחלט היום" — never past open gaps still on the server.
    const decidedIds = decidedIdsNow();
    const target = stepPickable(st, fromId, delta, orderedRows(st, viewerRole), decidedIds);
    if (target) {
      go(target, motion, focusFor(target));
      return;
    }
    if (delta > 0 && st.hasMore && !(fromId != null && decidedIds.includes(fromId))) {
      // The last live row with more on the server: load, then step (§5.1). The reasons row closes now (R9).
      if (st.asking) dispatch({ type: 'ask/close' });
      const selBefore = selRef.current;
      fetchMore().then(
        ({ fresh }) => {
          // The page's rows slot into their groups: step again in the new order. When they all slotted in before this
          // row (an earlier group: the server pages in its own order), the first of them in the desk's order.
          const after = stateRef.current;
          const ord = orderedRows(after, viewerRole);
          const freshIds = new Set(fresh.map((x) => x.id));
          const next =
            stepOpen(after, fromId, delta, ord) ??
            ord.find((x) => freshIds.has(x.id) && isOpenRow(after, x.id))?.id ??
            // Nothing more on the server: on to "הוחלט היום".
            (after.hasMore ? null : (decidedIdsNow()[0] ?? null));
          if (next && selRef.current === selBefore) go(next, motion, focusFor(next));
        },
        () => {
          /* nothing new arrived: the gap stays */
        },
      );
    }
  }

  function select(id: string): void {
    // Done and elsewhere rows: a click does nothing (Q4). A gap of "הוחלט היום" is picked (INV-04 slice 7).
    if (!isOpenRow(stateRef.current, id) && !decidedIdsNow().includes(id)) return;
    go(id, null, undefined);
  }

  /** Enter / O on a row cell (§5.2): the evidence heading, through the focus chain. A row that is open and not current
   *  is selected first — its heading renders with the selection, and the intent is applied after that render. */
  function focusHeading(id?: string): void {
    const pickable = (x: string) => isOpenRow(stateRef.current, x) || decidedIdsNow().includes(x);
    if (typeof id === 'string' && id !== pickedRef.current && pickable(id)) {
      go(id, null, { to: 'heading' });
      return;
    }
    setFocus({ to: 'heading' });
  }

  /**
   * INV-04 slice 3: 1, 2 or 3 on a gap the viewer may not decide says why ("ההחלטה אצל הבעלים, ואין צורך בפעולה
   * מצדכם.") and decides nothing. The announcer is emptied first and the sentence set a moment later, so a second press
   * says it again (the mock-up's `say`). The sentence on the bar nudges (400 ms), never under reduced motion.
   */
  function refuse(): void {
    const cur = currentRef.current;
    if (!cur || cur.canAct !== false) return;
    const text = readOnlySentence(cur, 'full', locale);
    announce('');
    const seq = announceSeq.current;
    if (refuseTimer.current) clearTimeout(refuseTimer.current);
    refuseTimer.current = setTimeout(() => {
      refuseTimer.current = null;
      if (seq === announceSeq.current) announce(text);
    }, REANNOUNCE_MS);
    nudgeReadOnly();
  }

  /**
   * INV-04 slice 10: Home / End / PageUp / PageDown (SPEC §5.2), over the rows J/K walk: the open rows in the desk's
   * order, then "הוחלט היום". While the server holds more open gaps the decided rows wait behind them (as J/K): End is
   * then the last loaded open row. Focus follows the row, as for J/K from the rows.
   */
  function jump(to: 'first' | 'last' | 'pageUp' | 'pageDown', from?: string): void {
    const st = stateRef.current;
    const open = orderedRows(st, viewerRole)
      .filter((x) => isOpenRow(st, x.id))
      .map((x) => x.id);
    const decided = decidedIdsNow();
    const fromId = from ?? pickedRef.current;
    const fromDecided = fromId != null && decided.includes(fromId);
    const seq = st.hasMore && !fromDecided ? open : [...open, ...decided];
    if (seq.length === 0) return;
    const at = fromId != null ? seq.indexOf(fromId) : -1;
    const base = at >= 0 ? at : to === 'pageDown' ? -1 : seq.length;
    const target =
      to === 'first'
        ? seq[0]
        : to === 'last'
          ? seq[seq.length - 1]
          : seq[Math.max(0, Math.min(seq.length - 1, base + (to === 'pageDown' ? PAGE_STEP : -PAGE_STEP)))];
    if (!target || target === pickedRef.current) return;
    if (st.asking) dispatch({ type: 'ask/close' });
    go(target, null, { to: 'row', id: target });
  }

  /** Another loaded gap is still open (the others' gaps, which the viewer may only read, among them). */
  function othersOpen(decidedId: string): boolean {
    return liveRows(stateRef.current).some((x) => x.id !== decidedId);
  }

  /** The server's rows of these gaps' invoices (one read per invoice), or none when it does not answer. */
  async function serverRowsOf(ids: readonly string[]): Promise<QueueItem[]> {
    const invoiceIds = [
      ...new Set(ids.map((id) => stateRef.current.items.find((x) => x.id === id)?.invoiceId).filter((x): x is string => !!x)),
    ];
    if (invoiceIds.length === 0) return [];
    try {
      const rows = await utils.approvals.myQueue.fetch({ limit: PAGE, invoiceIds, scope: 'all' }, { staleTime: 0 });
      return rows.filter((r) => ids.includes(r.id));
    } catch {
      return [];
    }
  }

  /** INV-04 slice 6: the gap passed on, as the server now has it (the owner's, `passedOn`, the note); with no answer,
   *  the facts the pass-on set. */
  async function keepPassedOn(d: QueueItem): Promise<void> {
    const [row] = await serverRowsOf([d.id]);
    const st = stateRef.current;
    if (!st.done.has(d.id) && !st.hidden.has(d.id)) return; // undone meanwhile: the row is back as it was
    keptPassOns.current.add(d.id);
    dispatch({ type: 'pass/keep', id: d.id, row: row ?? passedOnFacts(d, viewerRole) });
  }

  /** A pass-on undone: the server's rows again (routing, `canAct`, no `passedOn`). */
  async function rereadRows(ids: readonly string[]): Promise<void> {
    const rows = await serverRowsOf(ids);
    if (rows.length > 0) dispatch({ type: 'rows/put', rows, release: true });
  }

  /* ───────────────────────── the bar's actions ───────────────────────── */

  // The export's intents (gap-decision/intents.ts) on the current gap; the desk adds its focus.

  function claim(how: How, origin: Origin): void {
    const cur = currentRef.current;
    if (cur) claimGap(deps, host, cur.id, how, origin);
  }

  /** The question opens; the first chip takes focus (the desk's `onAsk`). */
  function openReasons(_how: How, origin: Origin): void {
    const cur = currentRef.current;
    if (!cur) return;
    store.noteAsker(deskView);
    if (!openReasonsFor(deps, cur.id, origin)) store.noteAsker(null);
  }

  /** The question closes; focus returns by its origin (the desk's `onAsk`, why 'back'). */
  function closeReasons(): void {
    closeReasonsOf(deps);
  }

  function pay(code: WaiveReason, reason: string, how: How): void {
    payAsBilled(deps, host, code, reason, how); // decides asking.id only (R9)
  }

  function requestEscalate(origin: Origin): void {
    const cur = currentRef.current;
    if (cur) requestEscalateOf(deps, cur.id, origin); // the owner never sees it
  }

  function sendEscalation(note: string | undefined, how?: How): void {
    // The Sheet's send button: keyboard-like unless the view says it was a pointer click; focus per
    // focusAfterDecision (§5.3).
    sendEscalationOf(deps, host, note, how);
  }

  function retry(how?: How): void {
    // "נסו שוב" sits in the bar's alert: the same decision again, focus as for a bar action of that kind.
    const cur = currentRef.current;
    if (cur) retryDecision(deps, host, cur.id, how);
  }

  function hideElsewhere(): void {
    const st = stateRef.current;
    const cur = currentRef.current;
    if (!cur || !st.elsewhere.has(cur.id)) return;
    const nextId = nextAfterDecision(st, viewerRole, [cur.id]);
    hideElsewhereOf(deps, cur.id);
    writeSel(nextId);
    // No loaded gap next but more on the server: not empty — focus stays until the next page brings its first gap.
    setFocus(nextId ? { to: 'row', id: nextId } : st.hasMore ? { to: 'stay' } : { to: 'empty' });
    if (nextId == null) void continueOnNextPage((id) => ({ to: 'row', id }));
  }

  /* ───────────────────────── bulk selection ───────────────────────── */

  function toggleChecked(id: string): void {
    if (mode !== 'desk' || !wide) return; // no multi-select below 1280 px or on the landing (§5.7)
    const st = stateRef.current;
    const row = st.items.find((x) => x.id === id);
    if (!row || !isOpenRow(st, id) || row.canAct === false) return;
    const why = batchRefusalOf(row);
    if (why) {
      announce(why === 'block' ? t('desk.batchBlock') : t('desk.batchVat'));
      return;
    }
    dispatch({ type: 'check/toggle', id });
  }

  const live = liveRows(s);
  const checkedIds: ReadonlySet<string> = new Set(live.filter((x) => s.checked.has(x.id)).map((x) => x.id));
  const bulk = bulkSelection(live, checkedIds);
  const vatPicked = bulk.rows.some((r) => batchBasisBlock(r) != null);
  const batchBusy = s.inFlight.has(BATCH_KEY);
  const batchReason = bulk.blocked.some((b) => b.why === 'block')
    ? t('desk.batchBlock')
    : vatPicked
      ? t('desk.batchVat')
      : bulk.blocked.some((b) => b.why === 'cannotAct')
        ? t('desk.batchCannotAct')
        : bulk.blocked.some((b) => b.why === 'over_cap')
          ? t('desk.batchOverCap', { cap: ilsText(locale, BULK_CAP_AGOROT) })
          : null;
  const selectionDisabled = bulk.disabled || vatPicked || batchBusy;

  function approveChecked(how?: How): void {
    if (mode !== 'desk' || selectionDisabled || bulk.rows.length === 0) return;
    decideBatch(bulk.rows, 'selection', howOr(how, 'pointer'));
  }

  function approveInvoice(invoiceId: string, how?: How): void {
    // Only the gaps the viewer may decide ("Kept": approving the whole invoice for rows the viewer may decide).
    const rows = liveRows(stateRef.current).filter((x) => x.invoiceId === invoiceId && x.canAct !== false);
    const g = groupByInvoice(rows)[0];
    // §5.8: never with a block row or a VAT gap (R6), only when the group primary is allowed (≤ the cap, ₪ > 0).
    if (!g || rows.some((r) => batchRefusalOf(r) != null || decisionBlockOf(r) != null) || !groupPrimary(g).ok) return;
    decideBatch(rows, 'group', howOr(how, 'pointer'));
  }

  /* ───────────────────────── the view's data ───────────────────────── */

  const currentState = current ? rowStateOf(s, current.id) : null;
  // The desk's one tab stop: a gap picked from "הוחלט היום" holds it; with no open row, the group's first row does.
  const rowsAll = rowsView(s, current?.id ?? null, order);
  const rows = decidedPick ? rowsAll.map((v) => (v.roving ? { ...v, roving: false } : v)) : rowsAll;
  const decidedRoving = decidedPick?.id ?? (rows.some((v) => v.roving) ? null : (decidedGroup?.rows[0]?.id ?? null));
  const decidedView: DecidedGroupView | null = decidedGroup
    ? {
        kind: 'decided',
        count: decidedGroup.count,
        amountAgorot: decidedGroup.amountAgorot,
        rows: decidedGroup.rows.map((row) => ({
          row,
          current: row.id === decidedPick?.id,
          roving: row.id === decidedRoving,
        })),
      }
    : null;
  const decidedIds = decidedGroup?.rows.map((r) => r.id) ?? [];
  const pickedId = current?.id ?? decidedPick?.id ?? null;
  const byId = new Map(rows.map((v) => [v.row.id, v] as const));
  const groups = groupsOf(s, viewerRole).map((g) => ({
    ...g,
    rows: g.rows.map((x) => byId.get(x.id)).filter((v): v is NonNullable<typeof v> => v != null),
  }));
  const nextId = current && currentState === 'open' ? nextAfterDecision(s, viewerRole, [current.id]) : null;
  const next = nextId ? (s.items.find((x) => x.id === nextId) ?? null) : null;
  // The invoice's other gaps the viewer may decide (the group primary, "approve the whole invoice"): never a row it only
  // reads.
  const siblings = current
    ? live.filter(
        (x) => x.canAct !== false && (current.invoiceId ? x.invoiceId === current.invoiceId : x.id === current.id),
      )
    : [];
  const escalateRow = s.escalateFor ? s.items.find((x) => x.id === s.escalateFor?.id) : undefined;

  return {
    mode,
    rows,
    groups,
    live,
    current,
    decided: decidedPick,
    decidedGroup: decidedView,
    currentState,
    next,
    position: placeOf(s, pickedId, order, decidedGroup),
    canPrev: pickedId != null && stepPickable(s, pickedId, -1, order, decidedIds) != null,
    // From a decided gap, the end of "הוחלט היום" is the end (the next page of open gaps comes from the open rows).
    canNext:
      pickedId != null &&
      (stepPickable(s, pickedId, 1, order, decidedIds) != null || (s.hasMore && decidedPick == null)),
    summary: s.summary,
    hasMore: s.hasMore,
    loadingMore: s.loadingMore,
    loadingNext: current == null && decidedPick == null && s.loadingMore && s.hasMore,
    siblings,
    note: current ? (s.notes[current.id] ?? null) : null,
    elsewhereText: current ? (s.elsewhere.get(current.id)?.text ?? null) : null,
    asking: s.asking,
    undo: s.undo,
    announcement: s.announcement,
    selection: {
      ids: checkedIds,
      rows: bulk.rows,
      sumAgorot: bulk.sumAgorot,
      disabled: selectionDisabled,
      reason: batchReason,
      note: s.batchNote,
      busy: batchBusy,
    },
    escalateFor: s.escalateFor && escalateRow ? { row: escalateRow, origin: s.escalateFor.origin } : null,
    keysOpen: s.keysOpen,
    focus: s.focus,
    motion: s.motion,

    select,
    move,
    claim,
    openReasons,
    closeReasons,
    pay,
    requestEscalate,
    escalate: sendEscalation,
    closeEscalate: () => dispatch({ type: 'escalate/close' }),
    undoLast,
    expireUndo,
    toggleChecked,
    clearChecked: () => dispatch({ type: 'check/clear' }),
    approveChecked,
    approveInvoice,
    hideElsewhere,
    retry,
    loadMore,
    setKeysOpen: (open: boolean) => dispatch({ type: 'keys/open', open }),
    focusQueue: () => {
      const picked = pickedRef.current;
      if (picked) setFocus({ to: 'row', id: picked });
    },
    focusHeading,
    refuse,
    jump,
    consumeFocus: () => setFocus(null),
  };
}

/** A passed-on gap's facts when the server's row did not come: the owner's now, read-only to anyone else. */
function passedOnFacts(d: QueueItem, viewerRole: string | null): QueueItem {
  const now = new Date();
  return {
    ...d,
    requiredRole: 'owner',
    waitingOn: 'owner',
    routing: 'owner',
    resolutionStatus: 'escalated',
    canAct: viewerRole === 'owner',
    since: now,
    passedOn: { byRole: gapRoleOf(viewerRole), at: now, waitedDays: null, carried: false },
  };
}

/** PageUp / PageDown step three gaps (the reference's own step). */
const PAGE_STEP = 3;

/** The pause between emptying the announcer and the sentence: long enough for a screen reader to hear a change. */
const REANNOUNCE_MS = 60;

/** The read-only sentence's nudge (the reference: 400 ms, −5 px, +3 px, back), never under reduced motion. */
function nudgeReadOnly(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.querySelector<HTMLElement>('[data-desk] [data-testid="gap-readonly"]');
  el?.animate?.(
    [
      { transform: 'translateX(0)' },
      { transform: 'translateX(-5px)', offset: 0.3 },
      { transform: 'translateX(3px)', offset: 0.6 },
      { transform: 'translateX(0)' },
    ],
    { duration: 400, easing: 'ease-out' },
  );
}
