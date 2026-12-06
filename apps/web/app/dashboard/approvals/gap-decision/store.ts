/**
 * INV-04 · the decision store (WORKPLAN S9: "one state for several views"). The state of every gap's decision (in
 * flight, the reasons question, the pass-on sheet, the undo, a refusal) lives here, outside the views, keyed by the
 * gap's id, so that every view mounted for one gap shows one state and the undo outlives the view that made it.
 *
 * The state machine is the desk's own, unchanged: DS3-04's `DeskState` + `deskReducer` (desk-state.ts). A store only
 * holds it outside React so that several mounts can read and drive it. Views register in a `GapStore`, and each event
 * of a decision reaches one live view (`liveMount`). Two kinds of host use one:
 * - the desk (`createGapStore({ init })`, one per desk mount): its rows are the queue page; it keeps them (no pruning)
 *   and draws its own undo toast (no self-expiry, whose timer could race the toast's own focus handling at the cap);
 * - a host with no queue (`gapDecisionStore()`, one per browser tab): the invoice screen (INV-05) hands it the rows it
 *   shows (`rows/put`); it forgets a gap once no view of it is mounted and nothing about it is live (`rows/forget`),
 *   and it ends an undo at its cap by itself when no undo message expired it first.
 * No React here; the hooks read a store with `useSyncExternalStore`.
 */
import { initDeskState, isOpenRow, deskReducer, type DeskAction, type DeskState } from '../desk-state';
import type { QueueItem, QueueSummary } from '../desk-types';
import type { AskWhy, GapCallbacks } from './types';

/** A mounted view: its callbacks, kept current by the view (a React ref object). */
export interface MountRef {
  current: GapCallbacks;
}

export interface DecisionStore {
  /** The latest state (also between renders: an async callback reads the state of its own time). */
  getState(): DeskState;
  /** What a server render reads. A host's own store: its state (the server page), the same object until it changes.
   *  The tab's store: always the empty state it started with, so nothing of one request's decisions can reach another
   *  request's HTML. */
  getServerState(): DeskState;
  subscribe(listener: () => void): () => void;
  dispatch(action: DeskAction): void;
  /** The double-activation guard (undo-window DOUBLE_ACTIVATION_MS): the time of the last decision of this store,
   *  shared by every view and every key handler that decides through it, a bulk decision included; 0 after a failure
   *  (D30). */
  lastDecisionAt: number;
}

/** A store whose views register: an event reaches one live view, and one view of no gap presents the message. */
export interface GapStore extends DecisionStore {
  /** Registers a mounted view of `gapId` (null: a view of no gap — the undo message, or a queue host). Returns its
   *  unregister. Registering or leaving notifies the subscribers (the presenter may change). */
  mount(gapId: string | null, ref: MountRef): () => void;
  /** The view an event of `gapId` goes to: `preferred` while it is mounted (as a view of this gap or of no gap), else
   *  the first live view of the gap, else the first live view of no gap, else none. */
  liveMount(gapId: string | null, preferred?: MountRef | null): MountRef | null;
  /** Whether any view of `gapId` is mounted. */
  mounted(gapId: string): boolean;
  /** The view of no gap that draws the message (the undo, the pass-on sheet): the newest one mounted. Two are mounted
   *  at once while the invoice screen's whole-screen dialog is open; the message shows once, in the newest. */
  presenter(): MountRef | null;
  /** The view that is about to open the reasons question: `onAsk(true)` goes to it, and `onAsk(false)` too while it
   *  is mounted when the question closes. */
  noteAsker(ref: MountRef | null): void;
}

/**
 * The summary a store with no queue carries. The reducer keeps its optimistic counts in step with the decisions
 * (adjustSummary); nothing reads them: a host with no queue has no head, and the export never reads or writes the
 * host's `queueSummary` (S9).
 */
export const NO_QUEUE_SUMMARY: QueueSummary = {
  count: 0,
  blockers: 0,
  oldestAt: null,
  claimableIls: 0,
  duplicateIls: 0,
  vatIls: 0,
  toDecide: { count: 0, amountIls: 0 },
  toReview: { count: 0 },
  pageHeld: { count: 0 },
  others: { count: 0, amountIls: 0, byRole: [] },
  byRouting: [],
  invoices: { count: 0, totalInclVatAgorot: 0 },
  timeZone: 'Asia/Jerusalem',
};

/** A store over `init`. `server: 'initial'` freezes what a server render reads at `init` (the tab's store). */
export function createDecisionStore(init: DeskState, opts: { server?: 'live' | 'initial' } = {}): DecisionStore {
  let state = init;
  const listeners = new Set<() => void>();
  const frozen = opts.server === 'initial';
  return {
    getState: () => state,
    getServerState: () => (frozen ? init : state),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch(action) {
      const next = deskReducer(state, action);
      if (next === state) return;
      state = next;
      for (const l of [...listeners]) l();
    },
    lastDecisionAt: 0,
  };
}

/** Nothing about `id` is live: no request in flight, no undo that names it, no question or sheet open on it. */
function idle(s: DeskState, id: string): boolean {
  if (s.inFlight.has(id) || s.done.has(id)) return false;
  if (s.asking?.id === id || s.escalateFor?.id === id) return false;
  if (s.undo?.ids.includes(id)) return false;
  return true;
}

/** The transitions after which a row may have become idle (its decision settled, failed or was taken back, its
 *  question or sheet closed): the store forgets such rows when no view shows them. Never after `rows/put` — a host's
 *  row is wanted until its view mounts. */
const SETTLING: ReadonlySet<DeskAction['type']> = new Set<DeskAction['type']>([
  'decide/ok',
  'decide/fail',
  'batch/ok',
  'batch/fail',
  'undo/ok',
  'undo/expire',
  'elsewhere/hide',
  'ask/close',
  'escalate/close',
]);

/** After the undo's cap the store ends it by itself, when no undo message did: a little later than the cap, so a
 *  mounted message's own expiry (which moves focus) always runs first. */
export const SELF_EXPIRY_GRACE_MS = 500;

/** Why a question that was open closed, from the action that closed it. */
function closedWhy(action: DeskAction, askedId: string): AskWhy {
  switch (action.type) {
    case 'ask/close':
      return action.why === 'nav' ? 'nav' : 'back';
    case 'decide/start':
    case 'batch/start':
      return action.ids.includes(askedId) ? 'decided' : 'replaced';
    case 'ask/open':
      return 'replaced';
    case 'rows/put':
    case 'rows/reset':
    case 'rows/forget':
      return 'data';
    case 'nav':
      return 'nav';
    default:
      return 'other';
  }
}

export interface GapStoreOptions {
  /** The state to start from (the desk: its server page). Default: no rows, `NO_QUEUE_SUMMARY`. */
  init?: DeskState;
  /** 'initial': a server render reads `init` whatever the store holds (the tab's store). Default 'live'. */
  server?: 'live' | 'initial';
  /** Forget rows no view shows once idle (a host with no queue). Default true. */
  prune?: boolean;
  /** End an undo nobody expired a little after its cap (a host with no queue). Default true. */
  selfExpiry?: boolean;
}

/** A store whose views register (see `GapStore`). */
export function createGapStore(opts: GapStoreOptions = {}): GapStore {
  const { prune: pruning = true, selfExpiry = true } = opts;
  const base = createDecisionStore(opts.init ?? initDeskState({ initial: [], initialSummary: NO_QUEUE_SUMMARY }), {
    server: opts.server,
  });
  const views = new Map<string, MountRef[]>(); // '' = views of no gap
  const keyOf = (gapId: string | null) => gapId ?? '';
  const mounted = (id: string) => (views.get(id)?.length ?? 0) > 0;
  const registry = new Set<() => void>();
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let timedFor: number | null = null;
  /** Who opened the question that is open now, and who is opening the next one. */
  let asker: MountRef | null = null;
  let nextAsker: MountRef | null = null;

  function prune(): void {
    if (!pruning) return;
    const s = base.getState();
    const ids = s.items.filter((x) => !mounted(x.id) && idle(s, x.id)).map((x) => x.id);
    if (ids.length > 0) store.dispatch({ type: 'rows/forget', ids });
  }

  /** Arms (or disarms) the self-expiry of the live undo. */
  function watchUndo(): void {
    if (!selfExpiry) return;
    const u = base.getState().undo;
    const sentAt = u && !u.failed ? u.sentAt : null;
    if (sentAt === timedFor) return;
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = null;
    timedFor = sentAt;
    if (u == null || sentAt == null || typeof setTimeout === 'undefined') return;
    const wait = Math.max(0, u.capAt + SELF_EXPIRY_GRACE_MS - Date.now());
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      timedFor = null;
      store.dispatch({ type: 'undo/expire', sentAt });
    }, wait);
  }

  /** The question opened or closed: `onAsk` reaches one live view of it, with why and from where. */
  function announceAsking(before: DeskState['asking'], after: DeskState['asking'], action: DeskAction): void {
    const same = (before?.id ?? null) === (after?.id ?? null);
    if (same && !(action.type === 'ask/open' && after)) return;
    if (before && !same) {
      const to = store.liveMount(before.id, asker);
      asker = null;
      to?.current.onAsk?.(false, { gapId: before.id, origin: before.origin, why: closedWhy(action, before.id) });
    }
    if (after) {
      const again = same;
      if (!again || nextAsker) asker = nextAsker ?? asker;
      nextAsker = null;
      store.liveMount(after.id, asker)?.current.onAsk?.(true, { gapId: after.id, origin: after.origin, why: again ? 'again' : 'opened' });
    }
  }

  function changed(): void {
    for (const l of [...registry]) l();
  }

  const store: GapStore = {
    getState: base.getState,
    getServerState: base.getServerState,
    subscribe(listener) {
      const offState = base.subscribe(listener);
      registry.add(listener);
      return () => {
        offState();
        registry.delete(listener);
      };
    },
    dispatch(action) {
      const before = base.getState().asking;
      base.dispatch(action);
      watchUndo();
      announceAsking(before, base.getState().asking, action);
      if (SETTLING.has(action.type)) prune();
    },
    get lastDecisionAt() {
      return base.lastDecisionAt;
    },
    set lastDecisionAt(v: number) {
      base.lastDecisionAt = v;
    },
    mount(gapId, ref) {
      const k = keyOf(gapId);
      views.set(k, [...(views.get(k) ?? []), ref]);
      if (k === '') changed();
      return () => {
        const own = views.get(k) ?? [];
        if (!own.includes(ref)) return;
        const left = own.filter((r) => r !== ref);
        if (left.length > 0) views.set(k, left);
        else views.delete(k);
        if (k === '') changed();
        prune();
      };
    },
    liveMount(gapId, preferred) {
      const own = views.get(keyOf(gapId)) ?? [];
      const none = views.get('') ?? [];
      if (preferred && (own.includes(preferred) || none.includes(preferred))) return preferred;
      return own[0] ?? none[0] ?? null;
    },
    mounted,
    presenter() {
      const none = views.get('') ?? [];
      return none[none.length - 1] ?? null;
    },
    noteAsker(ref) {
      nextAsker = ref;
    },
  };
  return store;
}

let tabStore: GapStore | null = null;

/**
 * The tab's store for hosts with no queue (S9: one state per gap for every view of it). Lazily created, one per
 * browser tab. On the server it is created too (a client component renders there), but it is never written while
 * rendering, and a server render reads only its initial state (`server: 'initial'`).
 */
export function gapDecisionStore(): GapStore {
  tabStore ??= createGapStore({ server: 'initial' });
  return tabStore;
}

/** Puts a host's row into the store when it is not there yet (a decision needs its row: `decide/start` reads it). */
export function ensureRow(store: DecisionStore, row: QueueItem): void {
  const s = store.getState();
  if (!s.items.some((x) => x.id === row.id)) store.dispatch({ type: 'rows/put', rows: [row] });
}

export { isOpenRow };
