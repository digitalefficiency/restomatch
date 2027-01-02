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
 *   shows (`put`). The store keeps the last row handed for each gap and takes a new one only when its decision facts
 *   differ, so a remounted view handing its old row again changes nothing. After each commit it forgets the gaps no
 *   view shows any more (closing their question or sheet first) unless `keepsRow` keeps them, and it ends an undo at
 *   its cap by itself when no undo message expired it first.
 * The store is the desk's state machine with one question, one pass-on sheet and one undo at a time: a decision closes
 * any question, and a newer decision settles the older undo.
 * No React here; the hooks read a store with `useSyncExternalStore`.
 */
import type { UndoClock } from '@/lib/components/desk/undoTimer';
import { initDeskState, isOpenRow, keepsRow, deskReducer, sameDecisionFacts, type DeskAction, type DeskState } from '../desk-state';
import type { QueueItem, QueueSummary } from '../desk-types';
import { UNDO_FAILED_MS } from '../undo-window';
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
  /** Registers a mounted view of `gapId` (null: a view of no gap — the undo message, or a queue host). `modal`: a view of
   *  no gap inside an open modal dialog (the invoice screen's whole-screen dialog, which makes the page behind it
   *  inert). Returns its unregister. Registering or leaving notifies the subscribers (the presenter may change). */
  mount(gapId: string | null, ref: MountRef, opts?: { modal?: boolean }): () => void;
  /** The view an event of `gapId` goes to: `preferred` while it is mounted (as a view of this gap or of no gap), else
   *  the newest live view of the gap, else the presenter (the newest view of no gap), else none. An event may so reach
   *  a view of no gap on a screen that does not show its gap (the event's row says which invoice it is on). */
  liveMount(gapId: string | null, preferred?: MountRef | null): MountRef | null;
  /** Whether any view of `gapId` is mounted. */
  mounted(gapId: string): boolean;
  /** The view of no gap that draws the message (the undo, the pass-on sheet): the newest one mounted inside an open
   *  modal, else the newest one mounted. Two are mounted at once while the invoice screen's whole-screen dialog is open;
   *  the message shows once, in the dialog's, even when the page's own view mounted again behind it. */
  presenter(): MountRef | null;
  /** The view that is about to open the reasons question or the pass-on sheet: `onAsk(true)` / `onSheet(true)` go to
   *  it, and the closing event too while it is mounted. */
  noteAsker(ref: MountRef | null): void;
  /**
   * Hands the host's row of its gap (a host with no queue). The store keeps the last row handed for each gap and takes
   * a new one only when its decision facts (`sameDecisionFacts`) differ from it: the new row replaces the held one (a
   * refusal's patch gives way to the server's newer row), a question on the gap closes when its facts changed, and a
   * mark the store left on it (hidden, decided elsewhere) is released. The same facts again — from any view, new or
   * old, handing the row it was given — change nothing, so a refusal's patch, an "already decided" mark and a decided
   * gap survive the dock's and the dialog's remounts and a stale copy of the page. (With the same facts, an unpatched
   * held row still takes the newer object, for its other fields.)
   */
  put(row: QueueItem): void;
  /** The clock the undo message's toast left for the undo sent at `sentAt` (its pause included), so that the next view
   *  presenting the message continues it; null when none did. */
  undoClock(sentAt: number): UndoClock | null;
  /** The toast reports its clock for the undo sent at `sentAt` on every change (start, pause, resume). */
  noteUndoClock(sentAt: number, clock: UndoClock): void;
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
  supplierChecks: null,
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

/** Two values of a queue row's field are the same: the same value, the same instant, or the same plain content. */
function sameValue(x: unknown, y: unknown): boolean {
  if (Object.is(x, y)) return true;
  if (x instanceof Date && y instanceof Date) return x.getTime() === y.getTime();
  if (x != null && y != null && typeof x === 'object' && typeof y === 'object') return JSON.stringify(x) === JSON.stringify(y);
  return false;
}

/** Every field of two rows is the same (a copy of a row, or the same row read again). */
function sameRowContent(a: QueueItem, b: QueueItem): boolean {
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameValue(x[k], y[k])) return false;
  return true;
}

/** The transitions after which a row may have become forgettable (its decision settled, failed or was taken back, its
 *  question or sheet closed): the store looks again, after the commit, for rows no view shows. Never after `rows/put`
 *  — a host's row is wanted until its view mounts. */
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
  'pass/keep',
]);

/** After the undo's cap (or a failed undo's text time) the store ends it by itself, when no undo message did: a little
 *  later, so a mounted message's own expiry (which moves focus) always runs first. */
export const SELF_EXPIRY_GRACE_MS = 500;

/** Why a question that was open closed, from the action that closed it. */
function askClosedWhy(action: DeskAction, askedId: string): AskWhy {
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

/** Why the pass-on sheet that was open closed, from the action that closed it. */
function sheetClosedWhy(action: DeskAction): AskWhy {
  switch (action.type) {
    case 'escalate/close':
      return action.why === 'sent' ? 'decided' : action.why === 'nav' ? 'nav' : 'back';
    case 'escalate/open':
      return 'replaced';
    case 'rows/put':
    case 'rows/reset':
    case 'rows/forget':
      return 'data';
    default:
      return 'other';
  }
}

export interface GapStoreOptions {
  /** The state to start from (the desk: its server page). Default: no rows, `NO_QUEUE_SUMMARY`. */
  init?: DeskState;
  /** 'initial': a server render reads `init` whatever the store holds (the tab's store). Default 'live'. */
  server?: 'live' | 'initial';
  /** Forget rows no view shows (after the commit, as `keepsRow` allows), closing the question or sheet of a gap no
   *  view shows first (a host with no queue). Default true. */
  prune?: boolean;
  /** End an undo nobody expired a little after its cap, and a failed undo after its text time (a host with no queue).
   *  Default true. */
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
  /** The views of no gap mounted inside an open modal. */
  const modal = new Set<MountRef>();
  /** The last row the host handed for each gap (`put`). */
  const handed = new Map<string, QueueItem>();
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let timedFor: string | null = null;
  /** Who opened the question or the sheet that is open now, and who is opening the next one. */
  let asker: MountRef | null = null;
  let sheetOpener: MountRef | null = null;
  let nextAsker: MountRef | null = null;
  let toastClock: { sentAt: number; clock: UndoClock } | null = null;
  let pruneQueued = false;
  /** Gaps whose undo failed without a server answer: whether they are decided is not known, so the next row the host
   *  hands for one is taken whatever its facts (a decided gap stays hidden otherwise, even when its reopen went
   *  through). */
  const uncertain = new Set<string>();

  /** The newest live view of `key`. */
  const newest = (key: string): MountRef | null => {
    const own = views.get(key) ?? [];
    return own[own.length - 1] ?? null;
  };

  /**
   * Forgets what no view shows any more. It runs after the commit (a microtask), never inside a view's cleanup: a
   * view replaced in one commit (a re-keyed card, a slot moved by the layout, the dock put back, React's strict
   * double mount) has its new registration in place by then. First the question and the pass-on sheet of a gap no
   * view shows close, as on the desk when the gap shown changes (R9: 'nav'); then the rows `keepsRow` lets go.
   */
  function prune(): void {
    if (!pruning) return;
    const asked = base.getState().asking;
    if (asked && !mounted(asked.id)) store.dispatch({ type: 'ask/close', why: 'nav' });
    const sheet = base.getState().escalateFor;
    if (sheet && !mounted(sheet.id)) store.dispatch({ type: 'escalate/close', why: 'nav' });
    const s = base.getState();
    const ids = s.items.filter((x) => !mounted(x.id) && !keepsRow(s, x.id)).map((x) => x.id);
    if (ids.length === 0) return;
    store.dispatch({ type: 'rows/forget', ids });
    const left = base.getState().items;
    for (const id of ids) if (!left.some((x) => x.id === id)) handed.delete(id);
  }

  function schedulePrune(): void {
    if (!pruning || pruneQueued) return;
    pruneQueued = true;
    queueMicrotask(() => {
      try {
        prune();
      } finally {
        pruneQueued = false;
      }
    });
  }

  /** The view of no gap that presents the message: the newest inside an open modal, else the newest. */
  function presenterOf(): MountRef | null {
    const none = views.get('') ?? [];
    for (let i = none.length - 1; i >= 0; i--) if (modal.has(none[i]!)) return none[i]!;
    return none[none.length - 1] ?? null;
  }

  /**
   * Arms (or disarms) the self-expiry of the live undo: a little after its cap; a failed undo after its text time,
   * but only while no view presents it — a toast ends the text it shows, counted from its own mount, and a toast
   * mounted again during the text (the dialog opened or closed) must not be cut short by the store.
   */
  function watchUndo(): void {
    if (!selfExpiry) return;
    const u = base.getState().undo;
    const shown = u?.failed === true && presenterOf() != null;
    const key = u ? `${u.sentAt}${u.failed ? (shown ? ':failed:shown' : ':failed') : ''}` : null;
    if (key === timedFor) return;
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = null;
    timedFor = key;
    if (u == null || shown || typeof setTimeout === 'undefined') return;
    const sentAt = u.sentAt;
    const wait = u.failed ? UNDO_FAILED_MS + SELF_EXPIRY_GRACE_MS : Math.max(0, u.capAt + SELF_EXPIRY_GRACE_MS - Date.now());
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
      to?.current.onAsk?.(false, { gapId: before.id, origin: before.origin, why: askClosedWhy(action, before.id) });
    }
    if (after) {
      const again = same;
      if (!again || nextAsker) asker = nextAsker ?? asker;
      nextAsker = null;
      store.liveMount(after.id, asker)?.current.onAsk?.(true, { gapId: after.id, origin: after.origin, why: again ? 'again' : 'opened' });
    }
  }

  /** The pass-on sheet opened or closed: `onSheet` reaches one live view of its gap, with why and from where. */
  function announceSheet(before: DeskState['escalateFor'], after: DeskState['escalateFor'], action: DeskAction): void {
    const same = (before?.id ?? null) === (after?.id ?? null);
    if (same && !(action.type === 'escalate/open' && after)) return;
    if (before && !same) {
      const to = store.liveMount(before.id, sheetOpener);
      sheetOpener = null;
      to?.current.onSheet?.(false, { gapId: before.id, origin: before.origin, why: sheetClosedWhy(action) });
    }
    if (after) {
      const again = same;
      if (!again || nextAsker) sheetOpener = nextAsker ?? sheetOpener;
      nextAsker = null;
      store.liveMount(after.id, sheetOpener)?.current.onSheet?.(true, { gapId: after.id, origin: after.origin, why: again ? 'again' : 'opened' });
    }
  }

  function changed(): void {
    watchUndo(); // the presenter may have changed: a failed undo's text is the store's to end only when none shows it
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
      const before = base.getState();
      base.dispatch(action);
      const after = base.getState();
      // Only the live undo's own failure: a late failure of an older undo names gaps the reducer no longer holds for it.
      if (action.type === 'undo/fail' && action.unknown && before.undo?.sentAt === action.sentAt) {
        for (const id of before.undo.ids) uncertain.add(id);
      }
      watchUndo();
      announceAsking(before.asking, after.asking, action);
      announceSheet(before.escalateFor, after.escalateFor, action);
      if (SETTLING.has(action.type)) schedulePrune();
    },
    get lastDecisionAt() {
      return base.lastDecisionAt;
    },
    set lastDecisionAt(v: number) {
      base.lastDecisionAt = v;
    },
    mount(gapId, ref, opts) {
      const k = keyOf(gapId);
      views.set(k, [...(views.get(k) ?? []), ref]);
      if (k === '' && opts?.modal) modal.add(ref);
      if (k === '') changed();
      return () => {
        const own = views.get(k) ?? [];
        if (!own.includes(ref)) return;
        const left = own.filter((r) => r !== ref);
        if (left.length > 0) views.set(k, left);
        else views.delete(k);
        modal.delete(ref);
        if (k === '') changed();
        schedulePrune();
      };
    },
    liveMount(gapId, preferred) {
      const own = views.get(keyOf(gapId)) ?? [];
      const none = views.get('') ?? [];
      if (preferred && (own.includes(preferred) || none.includes(preferred))) return preferred;
      return (gapId == null ? null : newest(gapId)) ?? store.presenter();
    },
    mounted,
    presenter: presenterOf,
    noteAsker(ref) {
      nextAsker = ref;
    },
    put(row) {
      const s = base.getState();
      const held = s.items.find((x) => x.id === row.id);
      // What the host handed last; a row that reached the store another way counts as handed as it is held.
      const last = handed.get(row.id) ?? held;
      // After an undo whose answer was lost, the host's next row is taken whatever its facts (once its decision has
      // settled: a done mark is never released).
      const unsure = uncertain.has(row.id) && !s.done.has(row.id);
      if (unsure) uncertain.delete(row.id);
      if (!unsure && held && last && sameDecisionFacts(last, row)) {
        // Nothing new about the decision. A held row no refusal patched takes the host's row when another of its
        // fields changed — never for a mere copy, so a host that hands a fresh object on every render never loops.
        if (held === last && !sameRowContent(held, row)) {
          handed.set(row.id, row);
          store.dispatch({ type: 'rows/put', rows: [row] });
        }
        return;
      }
      handed.set(row.id, row);
      store.dispatch({ type: 'rows/put', rows: [row], release: held != null });
    },
    undoClock(sentAt) {
      return toastClock && toastClock.sentAt === sentAt ? toastClock.clock : null;
    },
    noteUndoClock(sentAt, clock) {
      toastClock = { sentAt, clock };
    },
  };
  return store;
}

let tabStore: GapStore | null = null;

/**
 * The tab's store for hosts with no queue (S9: one state per gap for every view of it). Lazily created, one per
 * browser tab. On the server it is created too (a client component renders there), but it is never written while
 * rendering, and a server render reads only its initial state (`server: 'initial'`).
 * It is not keyed to the signed-in user (no client hook under /dashboard names the user): after a sign-out and a new
 * sign-in in the same tab it may still hold the gaps decided before (hidden, never drawn) and, until its 12 s cap, the
 * last undo, whose "בטלו" the server refuses to anyone but its decider.
 */
export function gapDecisionStore(): GapStore {
  tabStore ??= createGapStore({ server: 'initial' });
  return tabStore;
}

/** Puts a host's row into the store when it is not there yet (a decision needs its row: `decide/start` reads it). A
 *  registering store takes it through `put` (the last row handed). */
export function ensureRow(store: DecisionStore, row: QueueItem): void {
  if ('put' in store && typeof (store as GapStore).put === 'function') {
    (store as GapStore).put(row);
    return;
  }
  const s = store.getState();
  if (!s.items.some((x) => x.id === row.id)) store.dispatch({ type: 'rows/put', rows: [row] });
}

export { isOpenRow };
