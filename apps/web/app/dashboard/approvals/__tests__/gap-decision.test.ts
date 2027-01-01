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
  decisionMessage,
  inPlaceEnding,
  UNDO_VISIBLE_MS,
  messageViewOf,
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
import { NO_QUEUE_SUMMARY, SELF_EXPIRY_GRACE_MS } from '../gap-decision/store';
import { UNDO_FAILED_MS } from '../undo-window';
import { continueUndoClock, startUndoClock } from '@/lib/components/desk/undoTimer';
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
  shared: false,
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
function view(store: GapStore, gapId: string | null, opts?: { modal?: boolean }) {
  const cb = {
    onSent: vi.fn(),
    onDecided: vi.fn(),
    onFailed: vi.fn(),
    onUndone: vi.fn(),
    onUndoExpired: vi.fn(),
    onAsk: vi.fn(),
    onSheet: vi.fn(),
  };
  const ref: MountRef = { current: cb };
  const unmount = store.mount(gapId, ref, opts);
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

  it('INV-04: a gap the viewer may not decide (canAct false) sends nothing: claim, the question, the pass-on, runDecision', () => {
    // The desk lists every open gap (scope 'all'): the manager reads the owner's gap and may decide none of it.
    const notMine = row({ canAct: false, requiredRole: 'owner', waitingOn: 'owner', routing: 'owner' });
    const store = createGapStore();
    const { deps, transport } = gapDeps(store, 'manager');
    const v = view(store, notMine.id);
    store.put(notMine);
    const d = gapIntentsFor(deps, v.ref, notMine);
    d.claim('pointer', 'bar');
    d.openReasons('pointer', 'bar');
    expect(store.getState().asking).toBeNull();
    d.requestEscalate('bar');
    expect(store.getState().escalateFor).toBeNull();
    expect(transport.calls).toHaveLength(0);
    expect(v.cb.onSent).not.toHaveBeenCalled();
    // The runner refuses it too, with the row held as open.
    const held = createDecisionStore(initDeskState({ initial: [notMine], initialSummary: NO_QUEUE_SUMMARY }));
    const ok = runDecision(
      { store: held, transport, t: he, locale: 'he', viewerRole: 'manager' },
      { row: notMine, action: { procedure: 'approve' }, doneLabel: 'x', amountKind: 'claim', how: 'pointer', origin: 'bar' },
    );
    expect(ok).toBe(false);
    expect(transport.calls).toHaveLength(0);
    expect(held.getState().done.size).toBe(0);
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
  it('keeps a gap decided here as hidden once no view shows it: a stale copy handed again stays decided, the server\'s row with other facts shows it again', async () => {
    const store = createGapStore({ selfExpiry: false });
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    store.put(BASE);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    v.unmount();
    v.unmount(); // a second unregister is harmless
    await flush();
    expect(store.getState().items.some((x) => x.id === BASE.id)).toBe(true); // its undo is live: kept
    store.dispatch({ type: 'undo/expire' });
    await flush();
    expect(store.getState().hidden.has(BASE.id)).toBe(true); // decided and settled: a tombstone, not forgotten
    // Back to the invoice on a cached page: the same row again. The gap stays decided: no live buttons.
    const again = view(store, BASE.id);
    store.put({ ...BASE });
    expect(gapViewOfFn(store.getState(), BASE, 'owner').state).toBeNull();
    // The host read the server and the gap came with other facts: the mark goes and the server's row shows.
    const fresh = row({ claimAgorot: 9000 });
    store.put(fresh);
    expect(gapViewOfFn(store.getState(), fresh, 'owner')).toMatchObject({ state: 'open', row: fresh });
    again.unmount();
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
      groups: [],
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
    g('a', { waitingOn: 'manager', routing: 'manager', severity: 'block', since: at('2026-10-10T08:00:00Z'), canAct: true }),
    g('b', { waitingOn: 'owner', routing: 'owner', severity: 'warn', since: at('2026-10-01T08:00:00Z') }),
    g('c', { waitingOn: 'owner', routing: 'owner', severity: 'block', since: at('2026-10-20T08:00:00Z') }),
    g('d', { waitingOn: 'owner', routing: 'owner', severity: 'block', since: at('2026-10-05T08:00:00Z') }),
    g('e', { waitingOn: 'owner', routing: 'owner', severity: 'block', since: at('2026-09-01T08:00:00Z'), pageQuestion: true }),
    g('f', { waitingOn: 'bookkeeper', routing: 'bookkeeper', severity: 'block', since: at('2026-09-01T08:00:00Z'), canAct: false }),
  ];
  it('the owner: own blocking by wait, own warning, then the others\' (canAct)', () => {
    expect(decidableInOrder(rows, 'owner').map((r) => r.id)).toEqual(['d', 'c', 'b', 'a']);
    expect(nextToDecide(rows, 'owner')?.id).toBe('d');
  });
  it('excludes what was decided here, what the viewer may not decide, and a gap held by a page question', () => {
    expect(nextToDecide(rows, 'owner', { exclude: ['d', 'c'] })?.id).toBe('b');
    expect(decidableInOrder(rows, 'owner').some((r) => r.id === 'e' || r.id === 'f')).toBe(false);
  });
  it('after the own routing, the other roles in the desk\'s order of groups (the manager\'s before bookkeeping\'s)', () => {
    const others = [
      g('k', { waitingOn: 'bookkeeper', routing: 'bookkeeper', severity: 'block', since: at('2026-09-01T08:00:00Z') }),
      g('m', { waitingOn: 'manager', routing: 'manager', severity: 'warn', since: at('2026-10-10T08:00:00Z') }),
      g('u', { waitingOn: 'unrouted', routing: 'manager', requiredRole: null, severity: 'block', since: at('2026-09-01T08:00:00Z') }),
    ];
    expect(decidableInOrder(others, 'owner').map((r) => r.id)).toEqual(['m', 'u', 'k']);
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

  it('a host with no queue: "שלמו כפי שחויב" with no "שייכו להזמנה" link, and no "הסתירו"', () => {
    const link = row({ id: '5f607182-93a4-4b5c-9d6e-7f8091021324', type: 'UNORDERED_ARRIVAL' });
    const desk = drawn(link, {}, 'owner');
    expect(desk).toContain('data-testid="decide-link"');
    expect(desk).toContain('data-testid="decide-reject"');
    const onScreen = drawn(link, { host: 'screen' }, 'owner');
    expect(onScreen).not.toContain('data-testid="decide-link"');
    expect(onScreen).toContain('data-testid="decide-reject"');
    expect(onScreen).toContain('data-desk-primary');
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

// ── 15 · when no view shows a gap any more ──────────────────────────────────────────────────────────────────────

describe('when no view shows a gap any more', () => {
  it('after the commit: a gap that carries nothing is forgotten; a decided one stays hidden once the message\'s view ends its undo', async () => {
    const store = createGapStore({ selfExpiry: false });
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    const m = view(store, MANAGERS.id);
    const msg = view(store, null);
    store.put(BASE);
    store.put(MANAGERS);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    v.unmount(); // the person moved to another invoice; the message travels
    m.unmount();
    expect(store.getState().items.some((x) => x.id === MANAGERS.id)).toBe(true); // never inside a cleanup
    await flush();
    expect(store.getState().items.some((x) => x.id === MANAGERS.id)).toBe(false); // nothing about it: forgotten
    expect(store.getState().items.some((x) => x.id === BASE.id)).toBe(true); // its undo is live
    messageIntentsFor(deps, msg.ref, store.getState().undo!.sentAt).expireUndo({ hadFocus: false });
    await flush();
    expect(store.getState().hidden.has(BASE.id)).toBe(true);
    expect(store.getState().items.some((x) => x.id === BASE.id)).toBe(true);
  });
});

// ── 16 · the rows a host hands: the last one per gap; remounts change nothing ─────────────────────────────────

describe('put: the store keeps the last row handed for each gap and takes a new one only with other facts', () => {
  const conflict = (message: string) => Object.assign(new Error(message), { data: { code: 'CONFLICT' }, message });
  const decided = (o: Record<string, unknown> = {}) =>
    `approvals.decided:${JSON.stringify({ status: 'accepted', role: 'manager', name: null, at: null, self: false, ...o })}`;

  it('a refusal\'s patch survives the dock put back with the host\'s old row, and the next press sends the new claim', async () => {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store);
    const card = view(store, BASE.id);
    let dock = view(store, BASE.id);
    store.put(BASE);
    h.answer = () => Promise.reject(conflict('approvals.amountChanged:{"seenAgorot":10480,"nowAgorot":9000}'));
    gapIntentsFor(deps, dock.ref, BASE).claim('pointer', 'bar');
    await flush();
    expect(store.getState().items[0]!.claimAgorot).toBe(9000);
    // "שלמו כפי שחויב" hides the dock and "חזרה" puts it back: a new mount hands the host's old row again (a host
    // that copies its row hands the same facts in another object).
    dock.unmount();
    dock = view(store, BASE.id);
    store.put(BASE);
    store.put({ ...BASE });
    await flush();
    expect(store.getState().items[0]!.claimAgorot).toBe(9000);
    expect(store.getState().notes[BASE.id]).toEqual({ kind: 'amountChanged', amountAgorot: 9000 });
    h.answer = () => Promise.resolve({});
    gapIntentsFor(deps, dock.ref, BASE).claim('pointer', 'bar');
    expect(transport.calls.at(-1)!.input).toEqual({ ...approveInput(BASE), seenClaimAgorot: 9000 });
    await flush();
    card.unmount();
    dock.unmount();
  });

  it('the server\'s row with other facts replaces a patched one; a row with the same facts is taken only when unpatched', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    store.put(BASE);
    const renamed = { ...BASE, supplierName: 'משקאות שטיינברג בע״מ' };
    store.put(renamed); // unpatched, the same facts, another field changed: taken, for that field
    expect(store.getState().items[0]).toBe(renamed);
    h.answer = () => Promise.reject(conflict('approvals.amountChanged:{"seenAgorot":10480,"nowAgorot":9000}'));
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const patched = store.getState().items[0]!;
    store.put({ ...BASE });
    expect(store.getState().items[0]).toBe(patched);
    const fresh = row({ claimAgorot: 9000 });
    store.put(fresh);
    expect(store.getState().items[0]).toBe(fresh);
    expect(gapViewOfFn(store.getState(), fresh, 'owner').state).toBe('open');
    v.unmount();
  });

  it('a host that hands a fresh copy of the row on every render never loops: a copy changes nothing and notifies nobody', () => {
    const store = createGapStore();
    store.put(BASE);
    const held = store.getState().items[0];
    const listener = vi.fn();
    const off = store.subscribe(listener);
    for (let i = 0; i < 5; i++) store.put({ ...BASE, createdAt: new Date(BASE.createdAt), reason: { ...BASE.reason } });
    expect(listener).not.toHaveBeenCalled();
    expect(store.getState().items[0]).toBe(held);
    off();
  });

  it('the question stays open across a remount with the same facts and closes when the facts change (why "data")', () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const card = view(store, BASE.id);
    store.put(BASE);
    gapIntentsFor(deps, card.ref, BASE).openReasons('pointer', 'bar');
    expect(store.getState().asking?.id).toBe(BASE.id);
    const dock = view(store, BASE.id);
    store.put({ ...BASE });
    expect(store.getState().asking?.id).toBe(BASE.id);
    store.put(row({ claimAgorot: 9000 }));
    expect(store.getState().asking).toBeNull();
    expect(card.cb.onAsk).toHaveBeenLastCalledWith(false, { gapId: BASE.id, origin: 'bar', why: 'data' });
    card.unmount();
    dock.unmount();
  });

  it('"already decided" survives a remount; the server\'s row with other facts releases it', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    let v = view(store, BASE.id);
    store.put(BASE);
    h.answer = () => Promise.reject(conflict(decided()));
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    expect(gapViewOfFn(store.getState(), BASE, 'owner').state).toBe('elsewhere');
    v.unmount();
    v = view(store, BASE.id);
    store.put(BASE);
    await flush();
    expect(gapViewOfFn(store.getState(), BASE, 'owner').state).toBe('elsewhere');
    store.put(row({ claimAgorot: 9000 }));
    expect(gapViewOfFn(store.getState(), BASE, 'owner').state).toBe('open');
    v.unmount();
  });

  it('a view replaced in one commit keeps its gap\'s note; leaving forgets it, and the gap shown again is the host\'s row', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const a = view(store, BASE.id);
    store.put(BASE);
    h.answer = () => Promise.reject(new Error('network'));
    gapIntentsFor(deps, a.ref, BASE).claim('pointer', 'bar');
    await flush();
    expect(store.getState().notes[BASE.id]).toEqual({ kind: 'error' });
    a.unmount();
    const b = view(store, BASE.id); // the re-keyed card, in the same commit
    await flush();
    expect(store.getState().notes[BASE.id]).toEqual({ kind: 'error' });
    expect(store.getState().retry[BASE.id]).toBeDefined();
    b.unmount();
    await flush();
    expect(store.getState().items.some((x) => x.id === BASE.id)).toBe(false);
    expect(store.getState().notes[BASE.id]).toBeUndefined();
    const c = view(store, BASE.id);
    store.put(BASE);
    expect(gapViewOfFn(store.getState(), BASE, 'owner')).toMatchObject({ state: 'open', note: null });
    c.unmount();
  });

  it('leaving a gap closes its question and its pass-on sheet (why "nav"), told to the message\'s view', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store, 'manager');
    const msg = view(store, null);
    const card = view(store, MANAGERS.id);
    store.put(MANAGERS);
    gapIntentsFor(deps, card.ref, MANAGERS).openReasons('pointer', 'bar');
    card.unmount();
    expect(store.getState().asking?.id).toBe(MANAGERS.id); // never inside a cleanup
    await flush();
    expect(store.getState().asking).toBeNull();
    expect(msg.cb.onAsk).toHaveBeenCalledWith(false, { gapId: MANAGERS.id, origin: 'bar', why: 'nav' });
    const again = view(store, MANAGERS.id);
    store.put(MANAGERS);
    gapIntentsFor(deps, again.ref, MANAGERS).requestEscalate('bar');
    expect(store.getState().escalateFor?.id).toBe(MANAGERS.id);
    again.unmount();
    await flush();
    expect(store.getState().escalateFor).toBeNull();
    expect(msg.cb.onSheet).toHaveBeenCalledWith(false, { gapId: MANAGERS.id, origin: 'bar', why: 'nav' });
    msg.unmount();
  });

  it('key 2 on a review or a held gap opens no question and tells nobody (focus moves only on onAsk)', () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const rows = [
      row({ id: 'r-review', type: 'PRICE_LOWER', claimable: false, claimAgorot: 0 }),
      row({ id: 'r-held', pageQuestion: true }),
    ];
    for (const g of rows) {
      const v = view(store, g.id);
      store.put(g);
      gapIntentsFor(deps, v.ref, g).openReasons('key', 'queue');
      expect(store.getState().asking).toBeNull();
      expect(v.cb.onAsk).not.toHaveBeenCalled();
      v.unmount();
    }
  });

  it('key 2 on an invoice without an order asks why it is paid as billed', () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const g = row({ id: 'r-link', type: 'UNORDERED_ARRIVAL', claimable: false, claimAgorot: 0 });
    const v = view(store, g.id);
    store.put(g);
    gapIntentsFor(deps, v.ref, g).openReasons('key', 'queue');
    expect(store.getState().asking?.id).toBe('r-link');
    v.unmount();
  });
});

// ── 17 · events, the presenter, the pass-on sheet, a failed undo ─────────────────────────────────────────────

describe('an event whose gap no view shows goes to the view of no gap that presents', () => {
  it('the newest, or the one inside the open dialog even when the page\'s view mounted again behind it', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const pane = view(store, null);
    const dialog = view(store, null, { modal: true });
    const pane2 = view(store, null); // the page's view mounted again behind the dialog (the layouts swap at 1024 px)
    expect(store.presenter()).toBe(dialog.ref);
    const v = view(store, BASE.id);
    store.put(BASE);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    v.unmount(); // left before the answer
    await flush();
    expect(dialog.cb.onDecided).toHaveBeenCalledTimes(1);
    expect(pane.cb.onDecided).not.toHaveBeenCalled();
    expect(pane2.cb.onDecided).not.toHaveBeenCalled();
    dialog.unmount();
    expect(store.presenter()).toBe(pane2.ref);
    pane.unmount();
    pane2.unmount();
  });
});

describe('onSheet: the pass-on sheet opened (to the view that pressed) and closed, with why', () => {
  it('opened, back (closed without sending), decided (sent)', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store, 'manager');
    const msg = view(store, null);
    const card = view(store, MANAGERS.id);
    store.put(MANAGERS);
    const d = gapIntentsFor(deps, card.ref, MANAGERS);
    d.requestEscalate('bar');
    expect(card.cb.onSheet).toHaveBeenCalledWith(true, { gapId: MANAGERS.id, origin: 'bar', why: 'opened' });
    messageIntentsFor(deps, msg.ref, undefined).closeEscalate();
    expect(card.cb.onSheet).toHaveBeenLastCalledWith(false, { gapId: MANAGERS.id, origin: 'bar', why: 'back' });
    d.requestEscalate('bar');
    messageIntentsFor(deps, msg.ref, undefined).escalate('מחיר חריג', 'pointer');
    expect(card.cb.onSheet).toHaveBeenLastCalledWith(false, { gapId: MANAGERS.id, origin: 'bar', why: 'decided' });
    expect(card.cb.onSheet).toHaveBeenCalledTimes(4);
    expect(msg.cb.onSheet).not.toHaveBeenCalled();
    await flush();
    card.unmount();
    msg.unmount();
  });

  it('a pass-on the store refuses (the owner) notes no opener for the next press', () => {
    const store = createGapStore();
    const owner = gapDeps(store, 'owner');
    const manager = gapDeps(store, 'manager');
    const a = view(store, MANAGERS.id);
    const b = view(store, MANAGERS.id);
    store.put(MANAGERS);
    gapIntentsFor(owner.deps, a.ref, MANAGERS).requestEscalate('bar'); // refused: nothing opens, nothing noted
    gapIntentsFor(manager.deps, b.ref, MANAGERS).requestEscalate('bar');
    expect(b.cb.onSheet).toHaveBeenCalledWith(true, { gapId: MANAGERS.id, origin: 'bar', why: 'opened' });
    expect(a.cb.onSheet).not.toHaveBeenCalled();
    a.unmount();
    b.unmount();
  });
});

describe('a failed undo\'s text is the toast\'s to end while one shows it', () => {
  it('with a view presenting, the store never cuts it short (a toast mounted again counts from its own mount); without one, it ends it', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-25T10:00:00.000Z') });
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    const msg = view(store, null);
    store.put(BASE);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await vi.advanceTimersByTimeAsync(0);
    h.answer = () => Promise.reject(Object.assign(new Error('forbidden'), { data: { code: 'FORBIDDEN' } }));
    messageIntentsFor(deps, msg.ref, store.getState().undo!.sentAt).undoLast('pointer');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().undo?.failed).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_FAILED_MS + SELF_EXPIRY_GRACE_MS + 1_000);
    expect(store.getState().undo?.failed).toBe(true); // shown: the toast ends it, not the store
    msg.unmount(); // no view presents it any more
    await vi.advanceTimersByTimeAsync(UNDO_FAILED_MS);
    expect(store.getState().undo).not.toBeNull();
    await vi.advanceTimersByTimeAsync(SELF_EXPIRY_GRACE_MS + 1);
    expect(store.getState().undo).toBeNull();
    v.unmount();
  });
});

describe('an undo whose answer was lost: whether the gap is decided is not known', () => {
  it('after a network failure the host\'s next row is taken whatever its facts; after a server refusal the gap stays decided', async () => {
    for (const [why, error, shows] of [
      ['network', new Error('fetch failed'), 'open'],
      ['refused', Object.assign(new Error('forbidden'), { data: { code: 'FORBIDDEN' } }), null],
    ] as const) {
      const store = createGapStore({ selfExpiry: false });
      const { deps } = gapDeps(store);
      const v = view(store, BASE.id);
      const msg = view(store, null);
      store.put(BASE);
      h.answer = () => Promise.resolve({});
      gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
      await flush();
      const sentAt = store.getState().undo!.sentAt;
      h.answer = () => Promise.reject(error);
      messageIntentsFor(deps, msg.ref, sentAt).undoLast('pointer');
      await flush();
      expect(store.getState().undo?.failed, why).toBe(true);
      store.put({ ...BASE }); // while the failed text shows the gap is still done: nothing released yet
      expect(store.getState().done.has(BASE.id), why).toBe(true);
      messageIntentsFor(deps, msg.ref, sentAt).expireUndo({ hadFocus: false });
      expect(store.getState().hidden.has(BASE.id), why).toBe(true);
      store.put({ ...BASE }); // the host reads the server again: the gap is open with the same facts
      expect(gapViewOfFn(store.getState(), BASE, 'owner').state, why).toBe(shows);
      v.unmount();
      msg.unmount();
    }
  });
});

describe('a late failure of an older undo marks nothing', () => {
  it('the failure of an undo a newer decision replaced leaves the newer gaps decided', async () => {
    const store = createGapStore({ selfExpiry: false });
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    const m = view(store, MANAGERS.id);
    store.put(BASE);
    store.put(MANAGERS);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const older = store.getState().undo!.sentAt;
    vi.useFakeTimers({ now: Date.now() + 1_000 }); // past the 350 ms guard
    gapIntentsFor(deps, m.ref, MANAGERS).claim('pointer', 'bar');
    vi.useRealTimers();
    await flush();
    expect(store.getState().undo!.ids).toEqual([MANAGERS.id]);
    store.dispatch({ type: 'undo/fail', sentAt: older, text: 'x', unknown: true }); // ignored by the reducer
    store.dispatch({ type: 'undo/expire' });
    expect(store.getState().hidden.has(MANAGERS.id)).toBe(true);
    store.put({ ...MANAGERS });
    expect(gapViewOfFn(store.getState(), MANAGERS, 'owner').state).toBeNull();
    v.unmount();
    m.unmount();
  });
});

describe('a failed undo ends by itself when no message ends it', () => {
  it('after its text time and the grace; its gap stays decided', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-25T10:00:00.000Z') });
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    const msg = view(store, null);
    store.put(BASE);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await vi.advanceTimersByTimeAsync(0);
    h.answer = () => Promise.reject(Object.assign(new Error('forbidden'), { data: { code: 'FORBIDDEN' } }));
    messageIntentsFor(deps, msg.ref, store.getState().undo!.sentAt).undoLast('pointer');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().undo?.failed).toBe(true);
    msg.unmount(); // the person left before the answer: no toast ends it
    v.unmount();
    await vi.advanceTimersByTimeAsync(UNDO_FAILED_MS);
    expect(store.getState().undo).not.toBeNull();
    await vi.advanceTimersByTimeAsync(SELF_EXPIRY_GRACE_MS + 1);
    expect(store.getState().undo).toBeNull();
    expect(store.getState().hidden.has(BASE.id)).toBe(true);
  });
});

// ── 18 · the reasons draft, and the toast's clock ───────────────────────────────────────────────────────────────

describe('the reasons draft lives in the store of a host with no queue', () => {
  it('a view mounted again shows it as typed; "שלמו כפי שחויב" again keeps it; closing drops it; another gap cannot write it', () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const card = view(store, BASE.id);
    store.put(BASE);
    store.put(MANAGERS);
    const d1 = gapIntentsFor(deps, card.ref, BASE);
    d1.openReasons('pointer', 'bar');
    d1.draftReasons!({ otherOpen: true, text: 'סוכם בטלפון' });
    const again = view(store, BASE.id); // the card mounted again (the layouts swap)
    const d = { ...gapViewOfFn(store.getState(), BASE, 'owner'), ...gapIntentsFor(deps, again.ref, BASE) };
    expect(d.asking).toEqual({ origin: 'bar', draft: { otherOpen: true, text: 'סוכם בטלפון' } });
    expect(render(el(GapReasons, { d, layout: 'card', singleKeys: false }))).toContain('סוכם בטלפון</textarea>');
    d1.openReasons('pointer', 'bar'); // pressed again while open
    expect(store.getState().asking?.draft).toEqual({ otherOpen: true, text: 'סוכם בטלפון' });
    gapIntentsFor(deps, card.ref, MANAGERS).draftReasons!({ otherOpen: false, text: 'x' });
    expect(store.getState().asking?.draft).toEqual({ otherOpen: true, text: 'סוכם בטלפון' });
    d1.closeReasons();
    d1.openReasons('pointer', 'bar');
    expect(store.getState().asking?.draft).toBeUndefined();
    card.unmount();
    again.unmount();
  });

  it('the desk\'s bar keeps its own draft (no draft intent): the reasons row there is uncontrolled, as DS3-04\'s', () => {
    const c = {
      mode: 'desk',
      rows: [{ row: BASE, state: 'open', result: null, current: true, checked: false, roving: true }],
      live: [BASE],
      current: BASE,
      currentState: 'open',
      note: null,
      elsewhereText: null,
      asking: { id: BASE.id, origin: 'bar' },
      undo: null,
      selection: { ids: new Set<string>(), rows: [], sumAgorot: 0, disabled: true, reason: null, note: null, busy: false },
      escalateFor: null,
    } as unknown as DeskController;
    const d = gapDecisionOf(c, 'owner')!;
    expect(d.draftReasons).toBeUndefined();
    expect(d.asking).toEqual({ origin: 'bar' });
  });
});

describe('GapReasons: controlled only with a draft intent', () => {
  it('with it (a host with no queue) the draft in the state draws; without it (the desk) a draft in the state is ignored', () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    store.put(BASE);
    const intents = gapIntentsFor(deps, v.ref, BASE);
    intents.openReasons('pointer', 'bar');
    intents.draftReasons!({ otherOpen: true, text: 'נוסח חופשי' });
    const shown = gapViewOfFn(store.getState(), BASE, 'owner');
    const controlled = render(el(GapReasons, { d: { ...shown, ...intents }, layout: 'card', singleKeys: false }));
    expect(controlled).toContain('נוסח חופשי</textarea>');
    expect(controlled).toContain('aria-pressed="true"');
    const deskLike = { ...intents };
    delete deskLike.draftReasons;
    const own = render(el(GapReasons, { d: { ...shown, ...deskLike }, layout: 'card', singleKeys: false }));
    expect(own).not.toContain('<textarea');
    expect(own).toContain('aria-pressed="false"');
    v.unmount();
  });
});

describe('the toast\'s clock continues from the view before it', () => {
  it('through useGapMessage: the clock the store keeps for the live undo reaches the toast', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    store.put(BASE);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const u = store.getState().undo!;
    store.noteUndoClock(u.sentAt, { endsAt: 0, capAt: u.capAt, paused: true, remaining: 4_000, visibleMs: UNDO_VISIBLE_MS });
    function Message() {
      const m = useGapMessage({ viewerRole: 'owner', store });
      return el(GapUndoMessage, { m });
    }
    const html = render(el(Message));
    expect(html).toContain('data-undo-state="running"');
    expect(html).toContain('data-undo-left-ms="4000"');
    v.unmount();
  });

  it('GapUndoMessage hands the kept clock to the toast: a paused clock resumes with its time left, not a fresh 10 s', async () => {
    const store = createGapStore();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    const msg = view(store, null);
    store.put(BASE);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const u = store.getState().undo!;
    // The toast that presented it before (the dialog's) left a paused clock with 3 s left.
    store.noteUndoClock(u.sentAt, { endsAt: 0, capAt: u.capAt, paused: true, remaining: 3_000, visibleMs: UNDO_VISIBLE_MS });
    const m = {
      ...messageViewOf(store.getState()),
      ...messageIntentsFor(deps, msg.ref, u.sentAt),
      present: true,
      undoClock: store.undoClock(u.sentAt),
    };
    const kept = render(el(GapUndoMessage, { m }));
    expect(kept).toContain('data-undo-state="running"');
    expect(kept).toContain('data-undo-left-ms="3000"');
    // Without a kept clock: the window from shownAt, close to the full 10 s.
    const fresh = render(el(GapUndoMessage, { m: { ...m, undoClock: null } }));
    expect(Number(/data-undo-left-ms="(\d+)"/.exec(fresh)![1])).toBeGreaterThan(9_000);
    v.unmount();
    msg.unmount();
  });

  it('its pause, at least 800 ms, never past the cap; a first mount starts as before', () => {
    const cap = 13_000;
    const paused = { endsAt: 9_000, capAt: cap, paused: true, remaining: 5_000, visibleMs: 10_000 };
    expect(continueUndoClock(paused, 1_000, 6_000, cap, 10_000)).toMatchObject({ endsAt: 11_000, paused: false });
    const running = { endsAt: 6_100, capAt: cap, paused: false, remaining: 100, visibleMs: 10_000 };
    expect(continueUndoClock(running, 1_000, 6_000, cap, 10_000).endsAt).toBe(6_800);
    expect(continueUndoClock({ ...paused, remaining: 9_000 }, 1_000, 6_000, cap, 10_000).endsAt).toBe(cap);
    expect(continueUndoClock(null, 1_000, 4_000, cap, 10_000).endsAt).toBe(11_000);
    expect(continueUndoClock(undefined, 5_000, 5_000, cap, 10_000)).toEqual(startUndoClock(5_000, cap, 10_000));
    expect(continueUndoClock({ ...paused, capAt: 99_000 }, 1_000, 4_000, cap, 10_000).endsAt).toBe(11_000);
  });

  it('the store keeps the clock for its own undo only, and the message hands it to the toast', async () => {
    const store = createGapStore();
    const c = startUndoClock(0, 12_000, 10_000);
    store.noteUndoClock(5, c);
    expect(store.undoClock(5)).toBe(c);
    expect(store.undoClock(6)).toBeNull();
    const { deps } = gapDeps(store);
    const v = view(store, BASE.id);
    const msg = view(store, null);
    store.put(BASE);
    gapIntentsFor(deps, v.ref, BASE).claim('pointer', 'bar');
    await flush();
    const sentAt = store.getState().undo!.sentAt;
    const left = { ...c, capAt: store.getState().undo!.capAt, paused: true, remaining: 4_000 };
    messageIntentsFor(deps, msg.ref, sentAt).noteUndoClock!(left);
    expect(store.undoClock(sentAt)).toBe(left);
    messageIntentsFor(deps, msg.ref, undefined).noteUndoClock!(c); // no undo drawn: nothing kept
    expect(store.undoClock(sentAt)).toBe(left);
    v.unmount();
    msg.unmount();
  });
});

describe('INV-04 slice 6: pass/keep is a settling action of the tab store', () => {
  it('a kept pass-on of a gap no view shows any more stays while its undo lives, then is forgotten like a settled decision', async () => {
    const store = createGapStore();
    const held = () => store.getState().items.some((x) => x.id === MANAGERS.id);
    const v = view(store, MANAGERS.id);
    store.put(MANAGERS);
    store.dispatch({ type: 'decide/start', ids: [MANAGERS.id], how: 'pointer', result: 'הועבר לבעלים' });
    const sentAt = Date.now();
    const undo = { text: 'הועבר לבעלים', sentAt, capAt: sentAt + UNDO_CAP_MS, instant: true, failed: false, busy: false, ids: [MANAGERS.id], bulk: false };
    store.dispatch({ type: 'decide/ok', ids: [MANAGERS.id], undo });
    v.unmount();
    store.dispatch({ type: 'pass/keep', id: MANAGERS.id, row: { ...MANAGERS, requiredRole: 'owner', waitingOn: 'owner', routing: 'owner', canAct: false } });
    await flush();
    expect(held()).toBe(true); // its undo is live: "בטלו" can still bring it back
    store.dispatch({ type: 'undo/expire', sentAt });
    await flush();
    expect(held()).toBe(false);
  });
});

describe('INV-04 slice 4: the owner deciding another role\'s gap', () => {
  const BOOKS = row({ id: '1f9e8d7c-6b5a-4493-8281-7a6f5e4d3c2b', requiredRole: 'bookkeeper', waitingOn: 'bookkeeper', routing: 'bookkeeper' });
  const UNROUTED = row({ id: '2a0f9e8d-7c6b-4504-9392-8b7a6f5e4d3c', requiredRole: null, waitingOn: 'unrouted', routing: 'manager' });

  async function decided(r: QueueItem, viewerRole: string) {
    const store = createGapStore();
    const { deps, transport } = gapDeps(store, viewerRole);
    const v = view(store, r.id);
    gapIntentsFor(deps, v.ref, r).claim('pointer', 'bar');
    await flush();
    const e = v.cb.onDecided.mock.calls[0]?.[0] as { message: string } | undefined;
    return { message: e?.message ?? null, toast: store.getState().undo?.text ?? null, calls: transport.calls };
  }

  it('the owner on the manager\'s gap and on bookkeeping\'s: the message ends with "החלטתם במקום …", the same input is sent', async () => {
    const m = await decided(MANAGERS, 'owner');
    expect(m.message).toMatch(/, החלטתם במקום הניהול$/);
    expect(m.toast).toBe(m.message);
    expect(m.calls).toEqual([{ path: 'approvals.approve', input: { discrepancyId: MANAGERS.id, expectedStatus: 'open', seenClaimAgorot: MANAGERS.claimAgorot } }]);
    const b = await decided(BOOKS, 'owner');
    expect(b.message).toMatch(/, החלטתם במקום הנהלת החשבונות$/);
  });

  it('nothing on a gap the rules sent to a manager who does not exist: the owner decides it in nobody\'s place', async () => {
    // As the server answers in a restaurant with no manager: the stored role stays, whose it is is the owner.
    const alone = { ...MANAGERS, waitingOn: 'owner', routing: 'owner' } as const;
    expect(inPlaceEnding(alone, 'owner', 'he')).toBeNull();
    const d = await decided(alone, 'owner');
    expect(d.message).not.toContain('במקום');
    expect(d.toast).toBe(d.message);
    expect(d.calls.map((c) => c.path)).toEqual(['approvals.approve']);
  });

  it('nothing for the owner\'s own gap, a gap with no routed role, or a viewer who is not the owner', async () => {
    expect((await decided(BASE, 'owner')).message).not.toContain('במקום');
    expect((await decided(UNROUTED, 'owner')).message).not.toContain('במקום');
    expect((await decided(MANAGERS, 'manager')).message).not.toContain('במקום');
  });

  it('the words are one function for every host', () => {
    expect(inPlaceEnding(MANAGERS, 'owner', 'he')).toBe('החלטתם במקום הניהול');
    expect(inPlaceEnding(BOOKS, 'owner', 'he')).toBe('החלטתם במקום הנהלת החשבונות');
    expect(inPlaceEnding(BASE, 'owner', 'he')).toBeNull();
    expect(inPlaceEnding(MANAGERS, 'bookkeeper', 'he')).toBeNull();
    expect(decisionMessage(he, 'he', 'נבדק', null, MANAGERS, 'owner')).toBe('נבדק, החלטתם במקום הניהול');
  });
});
