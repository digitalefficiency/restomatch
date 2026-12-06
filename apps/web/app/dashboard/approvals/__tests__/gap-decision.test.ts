// INV-04 slice 1 · the exported decision (WORKPLAN S9; acceptance 9): the same requests as the desk, the guards, the
// undo's windows, the refusals, one state for several views (two mounts, a press in one shows in the other), each
// event delivered once, the store of a host with no queue, the order of the next gap, the words.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { createTranslator } from '@/lib/i18n/translate';
import { approveInput, decisionCall, escalateInput, initDeskState, rejectInput, reopenCall } from '../desk-state';
import type { QueueItem } from '../desk-types';
import { DecisionBar, gapDecisionOf } from '../decision-bar';
import {
  GapActions,
  GapReasons,
  GapUndoMessage,
  UNDO_CAP_MS,
  createDecisionStore,
  createGapStore,
  decidableInOrder,
  gapDecisionStore,
  gapIntentsFor,
  messageIntentsFor,
  nextToDecide,
  refusalText,
  runDecision,
  runUndo,
  undoneLine,
  useGapDecision,
  useGapMessage,
  type DecisionTransport,
  type GapDeps,
  type GapStore,
  type MountRef,
} from '../gap-decision';
import { NO_QUEUE_SUMMARY } from '../gap-decision/store';
import { gapViewOf as gapViewOfFn } from '../gap-decision/view';
import type { DeskController } from '../desk-types';

// ── the transport the hooks use: every request recorded, every answer chosen by the test ─────────────────────────
const h = vi.hoisted(() => ({
  sent: [] as Array<{ path: string; input: unknown }>,
  answer: (() => Promise.resolve({})) as (path: string, input: unknown) => Promise<unknown>,
  pressed: [] as Array<{ testid: string | undefined; onClick: ((e: { detail: number }) => void) | undefined }>,
}));
vi.mock('@/lib/trpc/client', () => {
  const procedure = (path: string) => ({
    useMutation: () => ({
      mutateAsync: (input: unknown) => {
        h.sent.push({ path, input });
        return h.answer(path, input);
      },
    }),
  });
  return {
    trpc: {
      approvals: {
        approve: procedure('approvals.approve'),
        reject: procedure('approvals.reject'),
        escalate: procedure('approvals.escalate'),
        reopen: procedure('approvals.reopen'),
        reopenMany: procedure('approvals.reopenMany'),
        decideMany: procedure('approvals.decideMany'),
        history: { useQuery: () => ({ isLoading: false, isError: false, data: [], refetch: () => undefined }) },
      },
    },
  };
});
// Every Button keeps its press, so a test presses the very handler a view drew (no DOM in this suite).
vi.mock('@/lib/components/Button', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/components/Button')>();
  const react = await import('react');
  const make = react.createElement as unknown as (type: unknown, props: Record<string, unknown>) => unknown;
  return {
    ...real,
    Button: (props: Record<string, unknown>) => {
      h.pressed.push({
        testid: props['data-testid'] as string | undefined,
        onClick: props.onClick as ((e: { detail: number }) => void) | undefined,
      });
      return make(real.Button, props);
    },
  };
});

// Loosely typed createElement: two @types/react majors are hoisted in the workspace (STATE.md).
const el = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const render = (node: ReactElement) => renderToStaticMarkup(el(I18nProvider, { locale: 'he' }, node));
const he = createTranslator('he', approvals);
const en = createTranslator('en', approvals);
const flush = () => new Promise((r) => setTimeout(r, 0));

const BASE: QueueItem = {
  id: '6f1c2a4e-0b6d-4c1e-9a55-0d6f3b8e7a01',
  type: 'PRICE_HIGHER',
  severity: 'warn',
  resolutionStatus: 'open',
  requiredRole: 'owner',
  deltaAmount: '104.80',
  expectedValue: '522.6000',
  actualValue: '575.0000',
  toleranceUsed: 'price: ±2% or ₪5',
  ruleName: null,
  ruleId: null,
  productName: 'בירה מהחבית',
  productNameEn: 'Draught beer',
  supplierName: 'משקאות שטיינברג',
  supplierNameEn: 'Steinberg Drinks',
  invoiceNumber: 'ST-24108',
  invoiceDueDate: null,
  invoiceStatus: 'matched',
  invoiceDate: null,
  hasScan: false,
  message: null,
  createdAt: new Date('2026-10-20T08:00:00.000Z'),
  matchRunId: 'mr-1',
  invoiceId: 'inv-1',
  invoiceLineId: 'line-1',
  lineDescription: null,
  lineDescriptionEn: null,
  qtyBilled: '2.000',
  billedUnit: 'חבית',
  unitPriceBilled: '575.0000',
  lineTotal: '1150.00',
  qtyOrdered: '2.000',
  orderedUnit: 'חבית',
  unitPriceExpected: '522.6000',
  qtyReceived: null,
  poId: 'po-1',
  poRef: null,
  poDate: null,
  claimable: true,
  claimAgorot: 10480,
  claimed: false,
  pageQuestion: false,
  canAct: true,
  waitingOn: 'owner',
  reason: { ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null },
  passedOn: null,
  routing: 'owner',
  since: new Date('2026-10-20T08:00:00.000Z'),
  claimBasis: 'excl',
};
const row = (o: Partial<QueueItem>): QueueItem => ({ ...BASE, ...o });
const MANAGERS = row({ id: '0e8d7c6b-5a49-4382-8170-6f5e4d3c2b1a', requiredRole: 'manager', waitingOn: 'manager', routing: 'manager' });

/** A transport that records like the hooks' one, for the plain-function tests. */
function recordingTransport(): DecisionTransport & { calls: Array<{ path: string; input: unknown }> } {
  const calls: Array<{ path: string; input: unknown }> = [];
  const call = (path: string) => (input: unknown) => {
    calls.push({ path, input });
    return h.answer(path, input);
  };
  return {
    calls,
    approve: call('approvals.approve'),
    reject: call('approvals.reject'),
    escalate: call('approvals.escalate'),
    reopen: call('approvals.reopen'),
    reopenMany: call('approvals.reopenMany'),
  };
}

function gapDeps(store: GapStore, viewerRole: string | null = 'owner') {
  const transport = recordingTransport();
  const deps: GapDeps = { store, transport, t: he, locale: 'he', viewerRole };
  return { deps, transport };
}

/** A view registered in `store`, with spies for every callback. */
function view(store: GapStore, gapId: string | null) {
  const cb = {
    onSent: vi.fn(),
    onDecided: vi.fn(),
    onFailed: vi.fn(),
    onUndone: vi.fn(),
    onUndoExpired: vi.fn(),
    onAsk: vi.fn(),
  };
  const ref: MountRef = { current: cb };
  const unmount = store.mount(gapId, ref);
  return { ref, cb, unmount };
}

beforeEach(() => {
  h.sent.length = 0;
  h.pressed.length = 0;
  h.answer = () => Promise.resolve({});
});
afterEach(() => {
  vi.useRealTimers();
});

// ── 1 · the requests are the desk's ─────────────────────────────────────────────────────────────────────────────

describe('the requests: the same procedure with the same input as the desk (decisionCall / reopenCall)', () => {
  it('claim → approve { discrepancyId, expectedStatus, seenClaimAgorot }', () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const v = view(store, BASE.id);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    expect(transport.calls).toEqual([{ path: 'approvals.approve', input: approveInput(BASE) }]);
    expect(transport.calls[0]!.input).toEqual(decisionCall(BASE, { procedure: 'approve' }).input);
  });

  it('pay as billed → reject { discrepancyId, reason, reasonCode } with the chip\'s words', () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const v = view(store, BASE.id);
    const d = gapIntentsFor(deps, v.ref, BASE);
    d.openReasons('pointer', 'bar');
    d.pay('price_agreed', he('reasons.price_agreed'), 'pointer');
    expect(transport.calls).toEqual([
      { path: 'approvals.reject', input: rejectInput(BASE, he('reasons.price_agreed'), 'price_agreed') },
    ]);
  });

  it('pass on → escalate { discrepancyId, note } through the sheet (the manager on a manager\'s gap)', () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store, 'manager');
    const gap = view(store, MANAGERS.id);
    const msg = view(store, null);
    gapIntentsFor(deps, gap.ref, MANAGERS).requestEscalate('bar');
    expect(store.getState().escalateFor).toEqual({ id: MANAGERS.id, origin: 'bar' });
    messageIntentsFor(deps, msg.ref, undefined).escalate('מחיר חריג', 'pointer');
    expect(store.getState().escalateFor).toBeNull();
    expect(transport.calls).toEqual([{ path: 'approvals.escalate', input: escalateInput(MANAGERS, 'מחיר חריג') }]);
  });

  it('the owner never gets the pass-on; the manager not on the owner\'s gap (vocab.canEscalate)', () => {
    const store = createGapStore();
    const owner = gapDeps(store, 'owner');
    const v = view(store, MANAGERS.id);
    gapIntentsFor(owner.deps, v.ref, MANAGERS).requestEscalate('bar');
    expect(store.getState().escalateFor).toBeNull();
    const manager = gapDeps(store, 'manager');
    gapIntentsFor(manager.deps, v.ref, BASE).requestEscalate('bar');
    expect(store.getState().escalateFor).toBeNull();
  });

  it('undo → reopen { discrepancyId } (reopenCall), and only before the cap', async () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const v = view(store, BASE.id);
    const msg = view(store, null);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const u = store.getState().undo!;
    expect(u.ids).toEqual([BASE.id]);
    messageIntentsFor(deps, msg.ref, u.sentAt).undoLast('pointer');
    expect(transport.calls.at(-1)).toEqual({ path: 'approvals.reopen', input: reopenCall(u)!.input });
    await flush();
    expect(store.getState().undo).toBeNull();
    expect(msg.cb.onUndone).toHaveBeenCalledTimes(1);
    expect(msg.cb.onUndone).toHaveBeenCalledWith({ ids: [BASE.id], message: 'ההחלטה בוטלה' });
  });
});

// ── 2 · guards, the undo's windows, refusals ────────────────────────────────────────────────────────────────────

describe('guards: one press is one decision', () => {
  it('a second press within 350 ms (any view of the store) and a gap in flight send nothing', () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const a = view(store, BASE.id);
    const b = view(store, BASE.id);
    gapIntentsFor(deps, a.ref, BASE).claim('pointer', 'bar');
    gapIntentsFor(deps, b.ref, BASE).claim('pointer', 'bar');
    expect(transport.calls).toHaveLength(1);
  });

  it('a page question (#190) holds claim and pay-as-billed, never the pass-on', () => {
    const held = row({ pageQuestion: true, requiredRole: 'manager', waitingOn: 'manager' });
    const store = createGapStore();
    const { deps, transport } = gapDeps(store, 'manager');
    const v = view(store, held.id);
    const d = gapIntentsFor(deps, v.ref, held);
    d.claim('pointer', 'bar');
    d.openReasons('pointer', 'bar');
    expect(store.getState().asking).toBeNull();
    expect(transport.calls).toHaveLength(0);
    d.requestEscalate('bar');
    expect(store.getState().escalateFor?.id).toBe(held.id);
  });

  it('runDecision refuses a row the store does not hold as open', () => {
    const store = createDecisionStore(initDeskState({ initial: [], initialSummary: NO_QUEUE_SUMMARY }));
    const transport = recordingTransport();
    const ok = runDecision(
      { store, transport, t: he, locale: 'he', viewerRole: 'owner' },
      { row: BASE, action: { procedure: 'approve' }, doneLabel: 'x', amountKind: 'claim', how: 'pointer', origin: 'bar' },
    );
    expect(ok).toBe(false);
    expect(transport.calls).toHaveLength(0);
  });
});

describe('the undo: offered 10 s, never asked of the server after the 12 s cap', () => {
  it('after the cap: no request, the undo ends, the message\'s view is told to move focus', async () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const v = view(store, BASE.id);
    const msg = view(store, null);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const u = store.getState().undo!;
    expect(u.capAt - u.sentAt).toBe(UNDO_CAP_MS);
    vi.useFakeTimers({ now: u.capAt });
    expect(runUndo(deps, 'pointer')).toBe('capped');
    expect(transport.calls.filter((c) => c.path === 'approvals.reopen')).toHaveLength(0);
    expect(store.getState().undo).toBeNull();
    vi.useRealTimers();
    expect(msg.cb.onUndoExpired).not.toHaveBeenCalled(); // runUndo's default ends it; the message's own path tells
  });

  it('the store of a host with no queue ends an undo nobody expired, a little after its cap', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-25T10:00:00.000Z') });
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().undo).not.toBeNull();
    await vi.advanceTimersByTimeAsync(UNDO_CAP_MS);
    expect(store.getState().undo).not.toBeNull(); // the message's own expiry (which moves focus) runs first
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.getState().undo).toBeNull();
    expect(store.getState().hidden.has(BASE.id)).toBe(true); // decided and settled, while a view still shows it
  });
});

describe('refusals roll back with the desk\'s words', () => {
  const conflict = (message: string) => Object.assign(new Error(message), { data: { code: 'CONFLICT' }, message });

  it('the amount changed: the gap is open again with the new claim, and the next press sends it', async () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const v = view(store, BASE.id);
    h.answer = () => Promise.reject(conflict('approvals.amountChanged:{"seenAgorot":10480,"nowAgorot":9000}'));
    const d = gapIntentsFor(deps, v.ref, BASE);
    d.claim('pointer', 'bar');
    await flush();
    const s = store.getState();
    expect(s.done.has(BASE.id)).toBe(false);
    expect(s.notes[BASE.id]).toEqual({ kind: 'amountChanged', amountAgorot: 9000 });
    expect(v.cb.onFailed).toHaveBeenCalledTimes(1);
    expect(v.cb.onFailed.mock.calls[0]![0].message).toBe(refusalText(he, 'he', { kind: 'amountChanged', nowAgorot: 9000 }, BASE));
    h.answer = () => Promise.resolve({});
    d.claim('pointer', 'bar');
    expect(transport.calls.at(-1)!.input).toEqual({ ...approveInput(BASE), seenClaimAgorot: 9000 });
  });

  it('decided elsewhere: the role that decided, never a name; "forbidden"; an error keeps "נסו שוב"', async () => {
    expect(refusalText(he, 'he', { kind: 'elsewhere', text: 'כבר הוחלט ע״י בעלים', result: 'x' }, BASE)).toBe('כבר הוחלט ע״י בעלים');
    expect(refusalText(he, 'he', { kind: 'forbidden' }, BASE)).toBe(he('card.forbidden'));
    expect(refusalText(he, 'he', { kind: 'error' }, BASE)).toBe(he('card.error'));
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const v = view(store, BASE.id);
    h.answer = () => Promise.reject(new Error('network'));
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    expect(store.getState().notes[BASE.id]).toEqual({ kind: 'error' });
    expect(store.lastDecisionAt).toBe(0); // a failure never holds the next press (D30)
    h.answer = () => Promise.resolve({});
    gapIntentsFor(deps, v.ref, BASE).retry('pointer');
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]!.input).toEqual(approveInput(BASE));
  });
});

// ── 3 · one state for several views; each event once ───────────────────────────────────────────────────────────

describe('acceptance 9: the buttons mounted twice for one gap, a press in one shows in the other', () => {
  /** A host's view, as the invoice screen mounts it: the dock steps aside while the question is open in the card. */
  function Mount({ slot, store }: { slot: 'dock' | 'card'; store: GapStore }) {
    const d = useGapDecision({ gap: BASE, viewerRole: 'owner', store });
    if (slot === 'dock') return el('div', { 'data-slot': 'dock' }, d.asking ? null : el(GapActions, { d, layout: 'dock', singleKeys: false }));
    return el('div', { 'data-slot': 'card' }, d.asking ? el(GapReasons, { d, layout: 'card', singleKeys: false }) : el(GapActions, { d, layout: 'card', singleKeys: false }));
  }
  function Message({ store }: { store: GapStore }) {
    const m = useGapMessage({ viewerRole: 'owner', store });
    return el('div', { 'data-slot': 'message' }, el(GapUndoMessage, { m }));
  }
  const page = (store: GapStore) => {
    h.pressed.length = 0;
    return render(el('div', null, el(Mount, { slot: 'dock', store }), el(Mount, { slot: 'card', store }), el(Message, { store })));
  };
  const slot = (html: string, name: string) => {
    const at = html.indexOf(`data-slot="${name}"`);
    const next = html.indexOf('data-slot=', at + 1);
    return html.slice(at, next < 0 ? undefined : next);
  };

  it('"שלמו כפי שחויב" pressed in the dock opens the question in the card', () => {
    const store = createGapStore();
    const before = page(store);
    expect(slot(before, 'dock')).toContain('data-testid="decide-reject"');
    expect(slot(before, 'card')).toContain('data-testid="decide-reject"');
    expect(before).not.toContain('data-testid="waive-reasons"');
    const dockReject = h.pressed.find((p) => p.testid === 'decide-reject'); // the dock renders first
    dockReject!.onClick!({ detail: 1 });
    const after = page(store);
    expect(slot(after, 'card')).toContain('data-testid="waive-reasons"');
    expect(slot(after, 'dock')).not.toContain('data-testid="decide-reject"');
    expect(h.sent).toHaveLength(0); // asking sends nothing
  });

  it('"בקשת זיכוי" pressed in the card: both views show it decided, the request is the desk\'s, the undo message is up', async () => {
    const store = createGapStore();
    page(store);
    const cardApprove = h.pressed.filter((p) => p.testid === 'decide-approve')[1]; // the card's
    cardApprove!.onClick!({ detail: 1 });
    expect(h.sent).toEqual([{ path: 'approvals.approve', input: approveInput(BASE) }]);
    const sending = page(store);
    expect(slot(sending, 'dock')).not.toContain('data-testid="decide-approve"');
    expect(slot(sending, 'card')).not.toContain('data-testid="decide-approve"');
    await flush();
    const decided = page(store);
    expect(slot(decided, 'message')).toContain('data-testid="approvals-undo"');
    expect(slot(decided, 'message')).toContain('נוסף לבקשת הזיכוי');
  });

  it('a double click (detail 2) is one decision', () => {
    const store = createGapStore();
    page(store);
    const approve = h.pressed.find((p) => p.testid === 'decide-approve');
    approve!.onClick!({ detail: 1 });
    approve!.onClick!({ detail: 2 });
    expect(h.sent).toHaveLength(1);
  });
});

describe('each event reaches one mounted view', () => {
  it('onSent / onDecided go to the view that was pressed, never to the other view of the gap', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const dock = view(store, BASE.id);
    const card = view(store, BASE.id);
    gapIntentsFor(deps, card.ref, BASE).claim('keyboard', 'bar');
    await flush();
    expect(card.cb.onSent).toHaveBeenCalledTimes(1);
    expect(card.cb.onDecided).toHaveBeenCalledTimes(1);
    expect(card.cb.onDecided.mock.calls[0]![0]).toMatchObject({
      gapId: BASE.id,
      procedure: 'approve',
      result: he('decision.approved'),
      how: 'keyboard',
      message: store.getState().undo!.text,
    });
    expect(dock.cb.onSent).not.toHaveBeenCalled();
    expect(dock.cb.onDecided).not.toHaveBeenCalled();
  });

  it('when the pressed view is gone, the event goes to another view of the gap, else to the message\'s view', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const dock = view(store, BASE.id);
    const card = view(store, BASE.id);
    const msg = view(store, null);
    gapIntentsFor(deps, dock.ref, BASE).claim('pointer', 'bar');
    dock.unmount();
    await flush();
    expect(card.cb.onDecided).toHaveBeenCalledTimes(1);
    expect(msg.cb.onDecided).not.toHaveBeenCalled();
    store.lastDecisionAt = 0;
    const other = row({ id: '1b2c3d4e-5f60-4718-9a2b-3c4d5e6f7081' });
    const lone = view(store, other.id);
    gapIntentsFor(deps, lone.ref, other).claim('pointer', 'bar');
    lone.unmount();
    await flush();
    expect(msg.cb.onDecided).toHaveBeenCalledTimes(1);
  });

  it('onAsk(true) once to the opener; onAsk(false) once when the question closes — also by itself, on the decision', () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const dock = view(store, BASE.id);
    const card = view(store, BASE.id);
    gapIntentsFor(deps, dock.ref, BASE).openReasons('pointer', 'bar');
    expect(dock.cb.onAsk).toHaveBeenCalledTimes(1);
    expect(dock.cb.onAsk).toHaveBeenCalledWith(true, { gapId: BASE.id, origin: 'bar', why: 'opened' });
    expect(card.cb.onAsk).not.toHaveBeenCalled();
    dock.unmount(); // the host hides the dock while the question is open
    gapIntentsFor(deps, card.ref, BASE).pay('negligible', he('reasons.negligible'), 'pointer');
    expect(card.cb.onAsk).toHaveBeenCalledTimes(1);
    expect(card.cb.onAsk).toHaveBeenCalledWith(false, { gapId: BASE.id, origin: 'bar', why: 'decided' });
  });

  it('a question closes when its gap comes with other facts ("the question closes whenever the data changes")', () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const card = view(store, BASE.id);
    gapIntentsFor(deps, card.ref, BASE).openReasons('pointer', 'bar');
    store.dispatch({ type: 'rows/put', rows: [{ ...BASE }] }); // the same facts: stays
    expect(store.getState().asking?.id).toBe(BASE.id);
    store.dispatch({ type: 'rows/put', rows: [row({ claimAgorot: 9000 })] });
    expect(store.getState().asking).toBeNull();
    expect(card.cb.onAsk).toHaveBeenLastCalledWith(false, { gapId: BASE.id, origin: 'bar', why: 'data' });
  });
});

// ── 4 · the store of a host with no queue ──────────────────────────────────────────────────────────────────────

describe('the store of a host with no queue', () => {
  it('forgets a gap once no view shows it and nothing about it is live (a stale "decided" never outlives it)', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    v.unmount();
    expect(store.getState().items.some((x) => x.id === BASE.id)).toBe(true); // its undo is live: kept
    store.dispatch({ type: 'undo/expire' });
    v.unmount(); // a second unregister is harmless; the prune after the expiry forgets it
    const again = view(store, BASE.id);
    again.unmount();
    expect(store.getState().items.some((x) => x.id === BASE.id)).toBe(false);
    expect(store.getState().hidden.has(BASE.id)).toBe(false);
  });

  it('a handed row replaces the store\'s and never clears a mark; rows/forget skips what is live', () => {
    const store = createGapStore();
    store.dispatch({ type: 'rows/put', rows: [BASE] });
    store.dispatch({ type: 'decide/start', ids: [BASE.id], how: 'pointer', result: 'x' });
    store.dispatch({ type: 'rows/put', rows: [row({ claimAgorot: 1 })] });
    expect(store.getState().items[0]!.claimAgorot).toBe(1);
    expect(store.getState().done.has(BASE.id)).toBe(true);
    store.dispatch({ type: 'rows/forget', ids: [BASE.id] });
    expect(store.getState().items).toHaveLength(1);
  });

  it('a server render reads the tab store\'s empty state, whatever the tab store holds', () => {
    const tab = gapDecisionStore();
    expect(tab).toBe(gapDecisionStore());
    expect(tab.getServerState().items).toHaveLength(0);
    tab.dispatch({ type: 'rows/put', rows: [BASE] });
    expect(tab.getState().items).toHaveLength(1);
    expect(tab.getServerState().items).toHaveLength(0);
    tab.dispatch({ type: 'rows/forget', ids: [BASE.id] });
  });
});

// ── 5 · the desk is the export's first user ────────────────────────────────────────────────────────────────────

describe('the desk\'s bar draws the exported views', () => {
  it('the bar\'s buttons are GapActions of the desk\'s current gap', () => {
    const c = {
      mode: 'single',
      rows: [{ row: BASE, state: 'open', result: null, current: true, checked: false, roving: true }],
      tiers: [],
      live: [BASE],
      current: BASE,
      currentState: 'open',
      next: null,
      position: { index: 1, total: 1 },
      canPrev: false,
      canNext: false,
      summary: { ...NO_QUEUE_SUMMARY, count: 1 },
      hasMore: false,
      loadingMore: false,
      siblings: [BASE],
      note: null,
      elsewhereText: null,
      asking: null,
      undo: null,
      announcement: '',
      selection: { ids: new Set<string>(), rows: [], sumAgorot: 0, disabled: false, reason: null, note: null, busy: false },
      escalateFor: null,
      keysOpen: false,
      focus: null,
      motion: null,
    } as unknown as DeskController;
    const bar = render(el(DecisionBar, { c, mode: 'single', singleKeys: false, wide: false, viewerRole: 'owner' }));
    const actions = render(el(GapActions, { d: gapDecisionOf(c, 'owner'), layout: 'single', singleKeys: false, blocked: null }));
    expect(bar).toContain(actions);
  });
});

// ── 6 · the order of the next gap the viewer may decide ─────────────────────────────────────────────────────────

describe('nextToDecide: own routing first, blocking before warning, the longest wait first', () => {
  const at = (iso: string) => new Date(iso);
  const g = (id: string, o: Partial<QueueItem>) => row({ id, ...o });
  const rows = [
    g('a', { waitingOn: 'manager', severity: 'block', since: at('2026-10-10T08:00:00Z'), canAct: true }),
    g('b', { waitingOn: 'owner', severity: 'warn', since: at('2026-10-01T08:00:00Z') }),
    g('c', { waitingOn: 'owner', severity: 'block', since: at('2026-10-20T08:00:00Z') }),
    g('d', { waitingOn: 'owner', severity: 'block', since: at('2026-10-05T08:00:00Z') }),
    g('e', { waitingOn: 'owner', severity: 'block', since: at('2026-09-01T08:00:00Z'), pageQuestion: true }),
    g('f', { waitingOn: 'bookkeeper', severity: 'block', since: at('2026-09-01T08:00:00Z'), canAct: false }),
  ];
  it('the owner: own blocking by wait, own warning, then the others\' (canAct)', () => {
    expect(decidableInOrder(rows, 'owner').map((r) => r.id)).toEqual(['d', 'c', 'b', 'a']);
    expect(nextToDecide(rows, 'owner')?.id).toBe('d');
  });
  it('excludes what was decided here, what the viewer may not decide, and a gap held by a page question', () => {
    expect(nextToDecide(rows, 'owner', { exclude: ['d', 'c'] })?.id).toBe('b');
    expect(decidableInOrder(rows, 'owner').some((r) => r.id === 'e' || r.id === 'f')).toBe(false);
  });
  it('the manager reads own routing first; a receiver or a chef decides nothing', () => {
    expect(nextToDecide(rows, 'manager')?.id).toBe('a');
    expect(decidableInOrder(rows, 'receiver')).toEqual([]);
    expect(nextToDecide(rows, null)).toBeNull();
  });
});

// ── 7 · the words ──────────────────────────────────────────────────────────────────────────────────────────────

describe('the words: the desk\'s, and the undo line without the queue for a host with no queue', () => {
  it('Hebrew and English', () => {
    expect(undoneLine(he, 'queue')).toBe('ההחלטה בוטלה · הפער חזר לתור');
    expect(undoneLine(he, 'screen')).toBe('ההחלטה בוטלה');
    expect(undoneLine(en, 'screen')).toBe('Decision undone');
    expect(undoneLine(he, 'screen')).not.toContain('לתור');
  });
});

// ── 8 · the desk's timing rules the runner keeps (DS3-04 decide() / undoLast()) ─────────────────────────────────

describe('the runner keeps the desk\'s timing rules', () => {
  it('onSent runs after the decision shows and before the request, with the state from before it', () => {
    const order: string[] = [];
    const s0 = initDeskState({ initial: [BASE], initialSummary: { ...NO_QUEUE_SUMMARY, count: 3 } });
    const store = createDecisionStore(s0);
    const transport = recordingTransport();
    const approve = transport.approve;
    transport.approve = (i) => {
      order.push('request');
      return approve(i);
    };
    runDecision(
      { store, transport, t: he, locale: 'he', viewerRole: 'owner' },
      { row: BASE, action: { procedure: 'approve' }, doneLabel: 'x', amountKind: 'claim', how: 'pointer', origin: 'bar' },
      {
        onSent: ({ before }) => {
          order.push('sent');
          expect(before.summary.count).toBe(3); // "נותרו" counts from before the decision
          expect(store.getState().done.has(BASE.id)).toBe(true); // it already shows as decided
          expect(store.getState().summary.count).toBe(2);
        },
      },
    );
    expect(order).toEqual(['sent', 'request']);
  });

  it('the cap counts from the moment the request is sent, not from the answer; the message shows from the answer', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-25T10:00:00.000Z') });
    const sentAt = Date.now();
    h.answer = () => new Promise((r) => setTimeout(() => r({}), 5_000));
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await vi.advanceTimersByTimeAsync(5_000);
    const u = store.getState().undo!;
    expect(u.sentAt).toBe(sentAt);
    expect(u.capAt).toBe(sentAt + 12_000);
    expect(u.shownAt).toBe(sentAt + 5_000);
  });

  it('one guard for the store: a press 349 ms after a decision is refused, a press after a failure is not', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-25T10:00:00.000Z') });
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const v = view(store, BASE.id);
    const other = row({ id: '2c3d4e5f-6071-4829-8a3b-4c5d6e7f8091' });
    const w = view(store, other.id);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await vi.advanceTimersByTimeAsync(349);
    gapIntentsFor(deps, w.ref, other).claim('pointer', 'bar');
    expect(transport.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    gapIntentsFor(deps, w.ref, other).claim('pointer', 'bar');
    expect(transport.calls).toHaveLength(2);
  });

  it('an expiry ends the undo the message drew, never a newer one it has not drawn yet', async () => {
    const store = createGapStore({ selfExpiry: false });
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    const msg = view(store, null);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const drawn = store.getState().undo!.sentAt;
    store.lastDecisionAt = 0;
    const other = row({ id: '3d4e5f60-7182-493a-9b4c-5d6e7f809102' });
    const w = view(store, other.id);
    await new Promise((r) => setTimeout(r, 2)); // a later sentAt
    gapIntentsFor(deps, w.ref, other).claim('pointer', 'bar');
    await flush();
    expect(store.getState().undo!.ids).toEqual([other.id]);
    messageIntentsFor(deps, msg.ref, drawn).expireUndo({ hadFocus: false });
    expect(store.getState().undo?.ids).toEqual([other.id]); // the newer undo stays
    expect(msg.cb.onUndoExpired).toHaveBeenCalledWith({ hadFocus: false });
  });
});

// ── 9 · refusals: the page question (#190) ─────────────────────────────────────────────────────────────────────

describe('a page question opened since the row was read: the block, never a retry', () => {
  it('CONFLICT invoice.pageQuestionOpen → the row is held, the bar draws the block, no "נסו שוב"', async () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const v = view(store, BASE.id);
    h.answer = () =>
      Promise.reject(Object.assign(new Error('page'), { data: { code: 'CONFLICT', appCode: 'invoice.pageQuestionOpen' } }));
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const s = store.getState();
    expect(s.items.find((x) => x.id === BASE.id)!.pageQuestion).toBe(true);
    expect(s.notes[BASE.id]).toBeUndefined();
    expect(s.retry[BASE.id]).toBeUndefined();
    expect(v.cb.onFailed.mock.calls[0]![0].outcome).toEqual({ kind: 'blocked' });
    expect(v.cb.onFailed.mock.calls[0]![0].message).toBe(he('card.pageQuestionBody'));
    h.answer = () => Promise.resolve({});
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    expect(transport.calls).toHaveLength(1); // held: claim sends nothing now
  });
});

// ── 10 · the message: one presenter per store ───────────────────────────────────────────────────────────────────

describe('the undo message shows once, in the newest view of no gap', () => {
  it('two message views (the pane\'s and the dialog\'s): the newest presents; when it leaves, the other does', () => {
    const store = createGapStore();
    const pane = view(store, null);
    expect(store.presenter()).toBe(pane.ref);
    const dialog = view(store, null);
    expect(store.presenter()).toBe(dialog.ref);
    dialog.unmount();
    expect(store.presenter()).toBe(pane.ref);
  });

  it('a registry change notifies the subscribers (the presenter flag is read again)', () => {
    const store = createGapStore();
    const seen = vi.fn();
    const off = store.subscribe(seen);
    const v = view(store, null);
    expect(seen).toHaveBeenCalled();
    seen.mockClear();
    v.unmount();
    expect(seen).toHaveBeenCalled();
    off();
  });

  it('GapUndoMessage draws nothing in a view that does not present, and continues the window from shownAt', async () => {
    const store = createGapStore({ selfExpiry: false });
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const u = store.getState().undo!;
    const m = (present: boolean) => ({ undo: u, escalateFor: null, present, undoLast: vi.fn(), expireUndo: vi.fn(), escalate: vi.fn(), closeEscalate: vi.fn() });
    expect(render(el(GapUndoMessage, { m: m(false) }))).toBe('');
    expect(render(el(GapUndoMessage, { m: m(true) }))).toContain('data-testid="approvals-undo"');
  });
});

// ── 11 · the parts of the buttons and the host with no queue ────────────────────────────────────────────────────

describe('GapActions: parts, and the form for a host with no queue', () => {
  const store = () => createGapStore();
  function drawn(g: QueueItem, props: Record<string, unknown>, viewerRole = 'manager') {
    const s = store();
    const { deps } = gapDeps(s, viewerRole);
    const v = view(s, g.id);
    s.dispatch({ type: 'rows/put', rows: [g] });
    const d = { ...gapViewOfState(s, g, viewerRole), ...gapIntentsFor(deps, v.ref, g) };
    return render(el(GapActions, { d, layout: 'card', singleKeys: false, ...props }));
  }
  const gapViewOfState = (s: GapStore, g: QueueItem, role: string) => gapViewOfFn(s.getState(), g, role);
  const MGR = row({ id: '4e5f6071-8293-4a4b-8c5d-6e7f80910213', requiredRole: 'manager', waitingOn: 'manager', routing: 'manager' });

  it('parts: the pair, the pass-on, or both', () => {
    const both = drawn(MGR, {});
    expect(both).toContain('data-testid="decide-pair"');
    expect(both).toContain('data-testid="decide-escalate"');
    const pair = drawn(MGR, { parts: 'pair' });
    expect(pair).toContain('data-testid="decide-pair"');
    expect(pair).not.toContain('data-testid="decide-escalate"');
    const esc = drawn(MGR, { parts: 'escalate' });
    expect(esc).not.toContain('data-testid="decide-pair"');
    expect(esc).toContain('data-testid="decide-escalate"');
  });

  it('a host with no queue: no "שייכו להזמנה" link and no "הסתירו"', () => {
    const link = row({ id: '5f607182-93a4-4b5c-9d6e-7f8091021324', type: 'UNORDERED_ARRIVAL' });
    expect(drawn(link, {}, 'owner')).toContain('data-testid="decide-link"');
    expect(drawn(link, { host: 'screen' }, 'owner')).toBe('');
    const s = store();
    const { deps } = gapDeps(s, 'owner');
    const v = view(s, BASE.id);
    s.dispatch({ type: 'rows/put', rows: [BASE] });
    s.dispatch({ type: 'decide/start', ids: [BASE.id], how: 'pointer', result: 'x' });
    s.dispatch({ type: 'decide/fail', ids: [BASE.id], outcome: { kind: 'elsewhere', text: 'כבר הוחלט ע״י בעלים', result: 'y' } });
    const d = { ...gapViewOfFn(s.getState(), BASE, 'owner'), ...gapIntentsFor(deps, v.ref, BASE) };
    expect(render(el(GapActions, { d, layout: 'card', singleKeys: false }))).toContain('data-testid="row-hide"');
    const screen = render(el(GapActions, { d, layout: 'card', singleKeys: false, host: 'screen' }));
    expect(screen).toContain('כבר הוחלט ע״י בעלים');
    expect(screen).not.toContain('data-testid="row-hide"');
  });

  it('the conflict variant never offers the pass-on (the manager on a gap decided elsewhere)', () => {
    const s = store();
    const { deps } = gapDeps(s, 'manager');
    const v = view(s, MGR.id);
    s.dispatch({ type: 'rows/put', rows: [MGR] });
    s.dispatch({ type: 'decide/start', ids: [MGR.id], how: 'pointer', result: 'x' });
    s.dispatch({ type: 'decide/fail', ids: [MGR.id], outcome: { kind: 'elsewhere', text: 'כבר הוחלט ע״י בעלים', result: 'y' } });
    const d = { ...gapViewOfFn(s.getState(), MGR, 'manager'), ...gapIntentsFor(deps, v.ref, MGR) };
    expect(render(el(GapActions, { d, layout: 'card', singleKeys: false }))).not.toContain('data-testid="decide-escalate"');
  });
});

// ── 12 · why the question opened or closed ──────────────────────────────────────────────────────────────────────

describe('onAsk says why', () => {
  it('again (pressed while open), back ("חזרה"), nav (the gap shown changed), replaced (another gap decided)', () => {
    const s = createGapStore();
    const { deps } = gapDeps(s);
    const v = view(s, BASE.id);
    const d = gapIntentsFor(deps, v.ref, BASE);
    d.openReasons('pointer', 'bar');
    d.openReasons('pointer', 'bar');
    expect(v.cb.onAsk).toHaveBeenLastCalledWith(true, { gapId: BASE.id, origin: 'bar', why: 'again' });
    d.closeReasons();
    expect(v.cb.onAsk).toHaveBeenLastCalledWith(false, { gapId: BASE.id, origin: 'bar', why: 'back' });
    d.openReasons('pointer', 'bar');
    s.dispatch({ type: 'ask/close', why: 'nav' });
    expect(v.cb.onAsk).toHaveBeenLastCalledWith(false, { gapId: BASE.id, origin: 'bar', why: 'nav' });
    d.openReasons('pointer', 'bar');
    const other = row({ id: '60718293-a4b5-4c6d-8e7f-809102132435' });
    const w = view(s, other.id);
    gapIntentsFor(deps, w.ref, other).claim('pointer', 'bar');
    expect(v.cb.onAsk).toHaveBeenLastCalledWith(false, { gapId: BASE.id, origin: 'bar', why: 'replaced' });
  });
});

// ── 13 · the stores' server snapshots ───────────────────────────────────────────────────────────────────────────

describe('server snapshots', () => {
  it('a host\'s own store: its state, the same object between calls until it changes', () => {
    const init = initDeskState({ initial: [BASE], initialSummary: NO_QUEUE_SUMMARY });
    const s = createDecisionStore(init);
    expect(s.getServerState()).toBe(init);
    expect(s.getServerState()).toBe(s.getServerState());
    const g = createGapStore({ init });
    expect(g.getServerState()).toBe(init);
  });
});

// ── 14 · the next gap on an invoice ─────────────────────────────────────────────────────────────────────────────

describe('nextToDecide: withInvoice', () => {
  it('skips a gap whose match run has no invoice when the host opens the next gap\'s invoice', () => {
    const noInvoice = row({ id: 'n1', invoiceId: null, severity: 'block', since: new Date('2026-09-01T00:00:00Z') });
    const onInvoice = row({ id: 'n2', severity: 'warn' });
    expect(nextToDecide([noInvoice, onInvoice], 'owner')?.id).toBe('n1');
    expect(nextToDecide([noInvoice, onInvoice], 'owner', { withInvoice: true })?.id).toBe('n2');
  });
});

// ── 15 · no stale "decided" mark outlives its views ─────────────────────────────────────────────────────────────

describe('a gap decided here and settled while no view shows it is forgotten', () => {
  it('the undo ended by the message\'s view (not the store\'s own timer) forgets the gap whose views are gone', async () => {
    const store = createGapStore({ selfExpiry: false });
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    const msg = view(store, null);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    v.unmount(); // the person moved to another invoice; the message travels
    expect(store.getState().items.some((x) => x.id === BASE.id)).toBe(true); // its undo is live
    messageIntentsFor(deps, msg.ref, store.getState().undo!.sentAt).expireUndo({ hadFocus: false });
    expect(store.getState().items.some((x) => x.id === BASE.id)).toBe(false);
    expect(store.getState().hidden.has(BASE.id)).toBe(false);
    // Shown again later (reopened elsewhere): its view reads the host's row as open, nothing of the old decision.
    const again = view(store, BASE.id);
    const d = gapViewOfFn(store.getState(), BASE, 'owner');
    expect(d.state).toBe('open');
    again.unmount();
  });
});
