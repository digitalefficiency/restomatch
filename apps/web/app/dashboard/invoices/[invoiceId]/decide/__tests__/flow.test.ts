// INV-05 · what follows a decision on the invoice screen: the screen reads itself again and is waited for, the words are
// said once, the focus goes to a control that is there, and an answer that comes late moves nothing (SPEC §2.6, §2.7,
// §4.5; acceptance 7, 8, 9). The page is a stand-in here; what stands where on a real one is e2e/INV-05.spec.ts's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GapCallbacks } from '@/app/dashboard/approvals/gap-decision';
import type { QueueRow } from '@/lib/invoices/types';
import type { Screen } from '../../screen-controller';
import type { Place } from '../place';
import { GAP, OTHER_GAP, row } from './rows';

/** What flow.ts remembers for the tab begins anew with every test. */
let ofTheTab: typeof import('../flow');
let NEXT_GAP_WAIT_MS: number;

type Args<K extends keyof GapCallbacks> = Parameters<NonNullable<GapCallbacks[K]>>;
type Failed = Args<'onFailed'>[0];

function setup() {
  /** Everything the flow did, in order. */
  const did: string[] = [];
  const page = { cards: new Set([GAP]), dialog: false, lost: false, free: true, undisturbed: true, byPointer: false };
  const reads: Array<() => void> = [];
  const queue: Array<{ resolve: (rows: QueueRow[]) => void; reject: (e: Error) => void }> = [];
  let onTop: (() => void) | null = null;

  const screen: Screen = {
    closeDialog: () => {
      page.dialog = false;
      did.push('close dialog');
    },
    toTop: (focus) => {
      did.push('to top');
      onTop = focus && 'focus' in focus ? () => focus.focus() : null;
    },
    refresh: () => {
      did.push('read');
      return new Promise<void>((resolve) => reads.push(resolve));
    },
    holdStep: () => undefined,
    hideDock: () => undefined,
    say: (text) => did.push(`say ${text}`),
  };
  const place = {
    dialogOpen: () => page.dialog,
    hasCard: (id: string) => page.cards.has(id),
    currentGap: () => GAP,
    draw: () => did.push('draw'),
    focusIsLost: () => page.lost,
    focusIsFree: () => page.free || page.lost,
    freeFocus: () => {
      page.free = true;
    },
    /** Only somebody who went on by themselves has something to keep: elsewhere the focus moves. */
    hold: () => () => void (page.free || page.lost || did.push('keep in sight')),
    undoButton: () => 'the undo button',
    restOf: () => null,
    land: (spot: string, id: string | null, o?: { scroll?: boolean }) =>
      did.push(`focus ${spot} of ${id === GAP ? 'the gap' : String(id)}${o?.scroll === false ? ', no scroll' : ''}`),
    showNote: () => did.push('show note'),
  } as unknown as Place;
  const presses = {
    get undisturbed() {
      return page.undisturbed;
    },
    get byPointer() {
      return page.byPointer;
    },
    ended: (undo: unknown, hadFocus: boolean) => void did.push(`${String(undo)} ends${hadFocus ? ', focused' : ''}`),
  };
  const flow = new ofTheTab.Flow({
    screen,
    place,
    presses,
    readQueue: () => {
      did.push('ask for the queue');
      return new Promise((resolve, reject) => queue.push({ resolve, reject }));
    },
  });
  flow.onScreen();
  const flush = () => vi.advanceTimersByTimeAsync(0);
  return {
    did,
    page,
    flow,
    on: flow.callbacks as Required<GapCallbacks>,
    flush,
    /** The screen's reads asked for so far land. */
    land: async () => {
      for (const done of reads.splice(0)) done();
      await flush();
    },
    queue,
    top: () => onTop?.(),
    since: (n: number) => did.slice(n),
  };
}

const event = (over: object = {}) => ({ gapId: GAP, row: row(), procedure: 'approve', result: 'אושר', how: 'pointer', origin: 'bar', ...over });
const decidedEvent = (over: object = {}) => ({ ...event(over), message: 'אושר · ₪104.80', amount: null }) as unknown as Args<'onDecided'>[0];
const sentEvent = (over: object = {}) => ({ ...event(over), before: {} }) as unknown as Args<'onSent'>[0];
const failedEvent = (kind: Failed['outcome']['kind'], over: object = {}) =>
  ({ ...event(over), outcome: { kind }, message: `note: ${kind}` }) as unknown as Failed;
const undoneEvent = (id = GAP) => ({ ids: [id], message: 'ההחלטה בוטלה.' }) as Args<'onUndone'>[0];

beforeEach(async () => {
  vi.resetModules();
  ofTheTab = await import('../flow');
  NEXT_GAP_WAIT_MS = ofTheTab.NEXT_GAP_WAIT_MS;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a decision goes out', () => {
  it('the pressed button is gone: what replaced it is drawn first, then the card takes the focus', () => {
    const s = setup();
    s.on.onSent(sentEvent());
    expect(s.did).toEqual(['draw', 'focus card of the gap']);
  });

  it('from inside the whole-screen dialog: it closes, the data is at its top, and only then something takes the focus', () => {
    const s = setup();
    s.page.dialog = true;
    s.on.onSent(sentEvent());
    expect(s.did).toEqual(['close dialog', 'to top']);
    s.top();
    expect(s.did).toEqual(['close dialog', 'to top', 'focus card of the gap']);
  });
});

describe('the server took it', () => {
  it('says the message, reads the screen, and waits for it before the focus goes to the next gap\'s button', async () => {
    const s = setup();
    s.on.onDecided(decidedEvent());
    expect(s.did).toEqual(['say אושר · ₪104.80', 'read']);
    // The queue is another request, a moment later: calls of one tick travel together and the card would wait for it.
    await s.flush();
    expect(s.did.at(-1)).toBe('ask for the queue');
    s.queue[0]!.resolve([row({ id: OTHER_GAP })]);
    await s.flush();
    expect(s.did.some((d) => d.startsWith('focus'))).toBe(false); // the screen's read has not landed
    await s.land();
    expect(s.since(3)).toEqual(['draw', 'focus card of the gap', 'draw', 'focus next of the gap']);
    expect(s.flow.after).toBe(GAP);
    expect(s.flow.rows).toHaveLength(1);
  });

  it('a slow queue: the card holds the focus meanwhile, and the button takes it when it comes', async () => {
    const s = setup();
    s.on.onDecided(decidedEvent());
    await s.flush();
    await s.land();
    expect(s.did.at(-1)).toBe('focus card of the gap');
    await vi.advanceTimersByTimeAsync(NEXT_GAP_WAIT_MS - 1);
    expect(s.did.at(-1)).toBe('focus card of the gap');
    s.queue[0]!.resolve([row({ id: OTHER_GAP })]);
    await s.flush();
    expect(s.did.at(-1)).toBe('focus next of the gap');
  });

  it('a queue that takes too long: somebody may be reading by now, so the button only shows', async () => {
    const s = setup();
    s.on.onDecided(decidedEvent());
    await s.land();
    await vi.advanceTimersByTimeAsync(NEXT_GAP_WAIT_MS);
    const n = s.did.length;
    s.queue[0]!.resolve([row({ id: OTHER_GAP })]);
    await s.flush();
    expect(s.flow.rows).toHaveLength(1);
    expect(s.since(n)).toEqual([]);
  });

  it('a queue that cannot be read leaves no button and nothing else', async () => {
    const s = setup();
    s.on.onDecided(decidedEvent());
    await s.flush();
    s.queue[0]!.reject(new Error('offline'));
    await s.land();
    expect(s.flow.rows).toBeNull();
    expect(s.did.at(-1)).toBe('focus next of the gap'); // place falls back to the card
  });

  it('a person who went on acting is not pulled back', async () => {
    const s = setup();
    s.on.onDecided(decidedEvent());
    s.on.onSent(sentEvent({ gapId: OTHER_GAP }));
    const n = s.did.length;
    await s.flush();
    s.queue[0]!.resolve([]);
    await s.land();
    await vi.advanceTimersByTimeAsync(NEXT_GAP_WAIT_MS);
    expect(s.since(n).filter((d) => d.startsWith('focus'))).toEqual([]);
  });

  it('a person who went on by keyboard to another gap keeps it in sight, whatever the answer adds above it', async () => {
    const s = setup();
    s.on.onSent(sentEvent());
    s.page.undisturbed = false;
    s.page.free = false;
    const n = s.did.length;
    s.on.onDecided(decidedEvent());
    await s.flush();
    await s.land();
    s.queue[0]!.resolve([row({ id: OTHER_GAP })]); // and the button to the next gap
    await s.flush();
    expect(s.since(n)).toEqual(['say אושר · ₪104.80', 'read', 'ask for the queue', 'draw', 'draw', 'keep in sight']);
  });

  it('a person who scrolled or moved the focus: it moves only when it was lost, and the page never does', async () => {
    const moved = setup();
    moved.page.undisturbed = false;
    moved.on.onDecided(decidedEvent());
    await moved.flush();
    moved.queue[0]!.resolve([]);
    await moved.land();
    expect(moved.did.some((d) => d.startsWith('focus'))).toBe(false);

    const lost = setup();
    lost.page.undisturbed = false;
    lost.page.lost = true;
    lost.on.onDecided(decidedEvent());
    await lost.flush();
    lost.queue[0]!.resolve([]);
    await lost.land();
    expect(lost.did.at(-1)).toBe('focus next of the gap, no scroll');
  });

  it('two on their way at once: only the last one sent takes the focus and the button to the next gap, in either order', async () => {
    const s = setup();
    s.page.cards.add(OTHER_GAP);
    s.on.onSent(sentEvent());
    s.on.onSent(sentEvent({ gapId: OTHER_GAP }));
    s.on.onDecided(decidedEvent({ gapId: OTHER_GAP }));
    await s.flush();
    s.queue[0]!.resolve([]);
    await s.land();
    expect(s.did.at(-1)).toBe(`focus next of ${OTHER_GAP}`);
    const n = s.did.length;
    // The first one's answer comes last: said, and its card drawn. Nothing else.
    s.on.onDecided(decidedEvent());
    await s.land();
    await s.flush();
    expect(s.since(n)).toEqual(['say אושר · ₪104.80', 'read', 'draw']);
    expect(s.flow.after).toBe(OTHER_GAP);

    const inOrder = setup();
    inOrder.page.cards.add(OTHER_GAP);
    inOrder.on.onSent(sentEvent());
    inOrder.on.onSent(sentEvent({ gapId: OTHER_GAP }));
    const m = inOrder.did.length;
    inOrder.on.onDecided(decidedEvent());
    await inOrder.land();
    expect(inOrder.since(m)).toEqual(['say אושר · ₪104.80', 'read', 'draw']);
  });

  it('a refusal keeps the page: the answer of another gap that comes after it does not take it away', async () => {
    const s = setup();
    s.page.cards.add(OTHER_GAP);
    s.on.onSent(sentEvent());
    s.on.onSent(sentEvent({ gapId: OTHER_GAP }));
    s.on.onFailed(failedEvent('amountChanged'));
    await s.land();
    expect(s.did.slice(-2)).toEqual(['focus primary of the gap', 'show note']);
    const n = s.did.length;
    s.on.onDecided(decidedEvent({ gapId: OTHER_GAP }));
    await s.land();
    expect(s.since(n)).toEqual(['say אושר · ₪104.80', 'read', 'draw']);
  });

  it('a gap passed on stays open with the owner: its card takes the focus, and no next gap is asked for', async () => {
    const s = setup();
    s.on.onDecided(decidedEvent({ procedure: 'escalate' }));
    await s.land();
    expect(s.did).toEqual(['say אושר · ₪104.80', 'read', 'draw', 'focus card of the gap']);
    expect(s.flow.after).toBeNull();
  });

  it('the person is on another invoice by now: the words are said, and this screen is left alone', async () => {
    const s = setup();
    s.page.cards.clear();
    s.on.onDecided(decidedEvent());
    await s.land();
    expect(s.did).toEqual(['say אושר · ₪104.80']);
  });

  it('a screen that has left the page takes no focus', async () => {
    const s = setup();
    const leave = s.flow.onScreen();
    s.on.onDecided(decidedEvent());
    leave();
    await s.flush();
    s.queue[0]!.resolve([]);
    await s.land();
    expect(s.did.some((d) => d.startsWith('focus'))).toBe(false);
  });

  it('an older render that came in between and still offers the gap: the screen is read once more', async () => {
    const s = setup();
    const gone = s.flow.offers(GAP); // the card still draws the gap as one to decide
    s.on.onDecided(decidedEvent());
    await s.flush();
    s.queue[0]!.resolve([]);
    await s.land();
    expect(s.did.filter((d) => d === 'read')).toHaveLength(2);
    gone();
    await s.land();
    expect(s.did.at(-1)).toBe('focus next of the gap');
    expect(s.did.filter((d) => d === 'read')).toHaveLength(2);
  });
});

describe('the server refused', () => {
  it.each(['amountChanged', 'escalatedToYou'] as const)('%s: said, shown on the card, read again, and back to the claim', async (kind) => {
    const s = setup();
    s.on.onFailed(failedEvent(kind));
    expect(s.did).toEqual([`say note: ${kind}`, 'read', 'draw', 'show note']);
    await s.land();
    expect(s.since(4)).toEqual(['draw', 'focus primary of the gap', 'show note']);
  });

  it('an unknown outcome: its note is an alert and says itself; the screen reads what is true', async () => {
    const s = setup();
    s.on.onFailed(failedEvent('error'));
    expect(s.did).toEqual(['read', 'draw', 'show note']);
    await s.land();
    expect(s.did).toContain('focus primary of the gap');
  });

  it('forbidden: nothing to read again, and the focus does not stay on the button that is gone', () => {
    const s = setup();
    s.on.onFailed(failedEvent('forbidden'));
    expect(s.did).toEqual(['draw', 'focus primary of the gap', 'show note']);
  });

  // On the claim, the next Enter would ask a credit for what was to be paid, or decide what was to be passed on.
  it.each([
    ['reject', 'pay'],
    ['escalate', 'escalate'],
  ] as const)('a refused %s gives the focus back to its own button, never to the claim', async (procedure, button) => {
    for (const kind of ['error', 'forbidden', 'escalatedToYou'] as const) {
      const s = setup();
      s.on.onFailed(failedEvent(kind, { procedure }));
      await s.land();
      expect(s.did.filter((d) => d.startsWith('focus')), kind).toEqual([`focus ${button} of the gap`]);
    }
  });

  it('a page of the invoice waits: the note\'s link is the way on', () => {
    const s = setup();
    s.on.onFailed(failedEvent('blocked'));
    expect(s.did).toEqual(['say note: blocked', 'draw', 'focus primary of the gap', 'show note']);
  });

  it('someone else decided first: the desk\'s sentence stays on the card, with the button to the next gap', async () => {
    const s = setup();
    s.on.onFailed(failedEvent('elsewhere'));
    expect(s.flow.elsewhere).toEqual({ id: GAP, text: 'note: elsewhere' });
    expect(s.flow.after).toBe(GAP);
    await s.flush();
    s.queue[0]!.resolve([]);
    await s.land();
    expect(s.did.slice(-2)).toEqual(['focus next of the gap', 'show note']);
    // The next decision here clears it.
    s.on.onSent(sentEvent());
    expect(s.flow.elsewhere).toBeNull();
  });

  it.each(['amountChanged', 'elsewhere', 'error', 'blocked'] as const)(
    '%s, while the person types the reason of another gap: said and read, and the focus stays, in sight',
    async (kind) => {
      const s = setup();
      s.on.onSent(sentEvent());
      s.page.free = false;
      const n = s.did.length;
      s.on.onFailed(failedEvent(kind));
      await s.flush();
      await s.land();
      s.queue[0]?.resolve([]);
      await s.flush();
      expect(s.since(n)).toEqual(
        {
          amountChanged: ['say note: amountChanged', 'read', 'draw', 'keep in sight'],
          elsewhere: ['say note: elsewhere', 'read', 'ask for the queue', 'draw', 'keep in sight'],
          error: ['read', 'draw', 'keep in sight'], // its note is an alert on the card
          blocked: ['say note: blocked'],
        }[kind],
      );
      // The other gap is still the one the screen attends to.
      s.page.cards.add(OTHER_GAP);
      s.page.free = true;
      s.on.onDecided(decidedEvent({ gapId: OTHER_GAP }));
      expect(s.did.filter((d) => d.startsWith('focus')).length).toBeLessThanOrEqual(1);
    },
  );

  it('a person who scrolled while it was on its way is brought back to it once; one who then goes on is left alone', async () => {
    const s = setup();
    s.on.onSent(sentEvent());
    s.page.undisturbed = false;
    s.on.onFailed(failedEvent('amountChanged'));
    expect(s.did.at(-1)).toBe('show note');
    // Until the read lands they scroll away again.
    const n = s.did.length;
    s.page.lost = true;
    await s.land();
    expect(s.since(n)).toEqual(['draw', 'focus primary of the gap, no scroll']);
  });

  it('the note is behind the open dialog, or on another invoice: then it is said even when it is an alert', () => {
    const behind = setup();
    behind.page.dialog = true;
    behind.on.onFailed(failedEvent('error'));
    expect(behind.did[0]).toBe('say note: error');
    const away = setup();
    away.page.cards.clear();
    away.on.onFailed(failedEvent('forbidden'));
    expect(away.did).toEqual(['say note: forbidden']);
  });
});

describe('"בטלו"', () => {
  it('taken back here: said, read, and the focus is on the claim again', async () => {
    const s = setup();
    s.on.onUndone(undoneEvent());
    expect(s.did).toEqual(['say ההחלטה בוטלה.', 'read']);
    s.flow.offers(GAP);
    await s.land();
    expect(s.since(2)).toEqual(['draw', 'focus primary of the gap']);
  });

  it('taken back from another invoice: said; the card that holds the focus comes into sight by keyboard, and stays by pointer', () => {
    const byKey = setup();
    byKey.page.cards.clear();
    byKey.on.onUndone(undoneEvent());
    expect(byKey.did).toEqual(['say ההחלטה בוטלה.', 'draw', 'focus top of null']);
    const byPointer = setup();
    byPointer.page.cards.clear();
    byPointer.page.byPointer = true;
    byPointer.on.onUndone(undoneEvent());
    expect(byPointer.did).toEqual(['say ההחלטה בוטלה.', 'draw']);
    byPointer.page.lost = true;
    byPointer.on.onUndone(undoneEvent());
    expect(byPointer.did.at(-1)).toBe('focus top of null, no scroll');
  });

  it('the browser goes Back to a copy of the page from before: a gap this tab decided or took back since is read again', async () => {
    const elsewhere = setup();
    elsewhere.page.cards.clear();
    elsewhere.on.onUndone(undoneEvent(OTHER_GAP));
    elsewhere.on.onDecided(decidedEvent());
    // Back: that invoice's own screen draws the first as decided and the second as open.
    for (const draw of [(f: ReturnType<typeof setup>['flow']) => f.decidedShown(OTHER_GAP), (f: ReturnType<typeof setup>['flow']) => f.offers(GAP)]) {
      const back = setup();
      draw(back.flow);
      await back.flush();
      expect(back.did.filter((d) => d === 'read')).toHaveLength(1);
    }
    // As they are, or never touched here: nothing to ask again.
    const asIs = setup();
    asIs.flow.offers(OTHER_GAP);
    asIs.flow.decidedShown(GAP);
    asIs.flow.offers('a gap of another day');
    await asIs.flush();
    expect(asIs.did).not.toContain('read');
  });

  it('two decided here, the second taken back: the button to the next gap returns to the card of the first', async () => {
    const s = setup();
    s.page.cards.add(OTHER_GAP);
    s.on.onSent(sentEvent());
    s.on.onDecided(decidedEvent());
    s.on.onSent(sentEvent({ gapId: OTHER_GAP }));
    s.on.onDecided(decidedEvent({ gapId: OTHER_GAP }));
    expect(s.flow.after).toBe(OTHER_GAP);
    s.on.onUndone(undoneEvent(OTHER_GAP));
    expect(s.flow.after).toBe(GAP);
    expect(s.flow.rows).toBeNull(); // read anew: the one taken back is open again
    await s.flush();
    s.queue.at(-1)!.resolve([row({ id: OTHER_GAP })]);
    await s.flush();
    expect(s.flow.rows).toHaveLength(1);
    s.on.onUndone(undoneEvent());
    expect(s.flow.after).toBeNull();
  });

  it('two on their way, answered in the other order: the one sent last still counts as the last', () => {
    const s = setup();
    s.page.cards.add(OTHER_GAP);
    s.on.onSent(sentEvent());
    s.on.onSent(sentEvent({ gapId: OTHER_GAP }));
    s.on.onDecided(decidedEvent({ gapId: OTHER_GAP }));
    s.on.onDecided(decidedEvent());
    expect(s.flow.after).toBe(OTHER_GAP);
    s.on.onUndone(undoneEvent(OTHER_GAP));
    expect(s.flow.after).toBe(GAP);
  });

  it('refused, or its answer lost: said once however often its message is drawn, the screen is read, the card in sight', async () => {
    const s = setup();
    s.flow.undoFailed(7_000, 'כבר אי אפשר לבטל.', GAP);
    expect(s.did).toEqual(['say כבר אי אפשר לבטל.', 'read']);
    await s.land();
    expect(s.since(2)).toEqual(['draw', 'focus top of the gap']);
    // The next invoice draws the same message; so does the whole-screen dialog.
    const next = setup();
    next.flow.undoFailed(7_000, 'כבר אי אפשר לבטל.', GAP);
    expect(next.did).toEqual([]);
    next.flow.undoFailed(9_000, 'כבר אי אפשר לבטל.', GAP);
    expect(next.did).toEqual(['say כבר אי אפשר לבטל.', 'read']);
  });

  it('nothing holds the focus while it is on its way: the card does, and the page stays where it is', () => {
    const s = setup();
    s.page.lost = true;
    s.flow.parkUndo(GAP);
    expect(s.did).toEqual(['focus card of the gap, no scroll']);
    const held = setup();
    held.flow.parkUndo(GAP);
    expect(held.did).toEqual([]);
  });

  it('the message ends under the focus: it goes back to where the decision left it; otherwise nothing moves', async () => {
    const s = setup();
    s.on.onDecided(decidedEvent());
    await s.flush();
    s.queue[0]!.resolve([]);
    await s.land();
    const n = s.did.length;
    s.on.onUndoExpired({ hadFocus: false } as Args<'onUndoExpired'>[0]);
    expect(s.since(n)).toEqual(['the undo button ends']);
    // Told while the button is still drawn, before anything takes its place.
    s.on.onUndoExpired({ hadFocus: true } as Args<'onUndoExpired'>[0]);
    expect(s.since(n + 1)).toEqual(['the undo button ends, focused', 'draw', 'focus next of the gap']);
  });
});

describe('the reasons and the pass-on sheet', () => {
  const ask = (why: string) => ({ gapId: GAP, origin: 'bar', why }) as Args<'onAsk'>[1];

  it('opened: the first reason takes the focus; from the dialog, on the page', () => {
    const s = setup();
    s.on.onAsk(true, ask('opened'));
    expect(s.did).toEqual(['draw', 'focus question of the gap']);
    const d = setup();
    d.page.dialog = true;
    d.on.onAsk(true, ask('opened'));
    d.top();
    expect(d.did).toEqual(['close dialog', 'to top', 'focus question of the gap']);
  });

  it('closed by the person: back to the button that opened it', () => {
    const s = setup();
    s.on.onAsk(false, ask('back'));
    s.on.onSheet(false, ask('back'));
    expect(s.did).toEqual(['draw', 'focus pay of the gap', 'draw', 'focus escalate of the gap']);
  });

  it('closed by a decision: that has its own place for the focus', async () => {
    const s = setup();
    s.on.onAsk(false, ask('decided'));
    s.on.onSheet(false, ask('replaced'));
    await s.flush();
    expect(s.did).toEqual([]);
  });

  it('what happens while the pass-on sheet is open is said when it closes: the page behind it is silent', async () => {
    const s = setup();
    s.on.onSheet(true, ask('opened'));
    s.on.onUndone(undoneEvent(OTHER_GAP));
    s.on.onFailed(failedEvent('error'));
    expect(s.did.filter((d) => d.startsWith('say'))).toEqual([]);
    s.on.onSheet(false, ask('back'));
    // The last of them, an alert too: its note was behind the sheet.
    expect(s.did.filter((d) => d.startsWith('say'))).toEqual(['say note: error']);
    // Said once, and from then on at once.
    s.on.onSheet(true, ask('opened'));
    s.on.onSheet(false, ask('back'));
    s.on.onDecided(decidedEvent());
    expect(s.did.filter((d) => d.startsWith('say'))).toEqual(['say note: error', 'say אושר · ₪104.80']);
  });

  it('closed because the gap changed: only a focus that was in it is caught, by the card, and nothing scrolls', async () => {
    const s = setup();
    s.on.onAsk(false, ask('data'));
    await s.flush();
    expect(s.did).toEqual([]);
    s.page.lost = true;
    s.on.onAsk(false, ask('data'));
    await s.flush();
    expect(s.did).toEqual(['focus card of the gap, no scroll']);
  });
});

describe('the next gap', () => {
  it('with no decision here yet, the first decided card drawn asks once; the others do not', async () => {
    const s = setup();
    s.flow.decidedShown(GAP);
    s.flow.decidedShown(OTHER_GAP);
    s.flow.decidedShown(GAP);
    await s.flush();
    expect(s.did).toEqual(['ask for the queue']);
    expect(s.flow.after).toBe(GAP);
  });

  it('the last read asked for is the one that counts', async () => {
    const s = setup();
    s.on.onDecided(decidedEvent());
    await s.flush();
    s.on.onDecided(decidedEvent());
    await s.flush();
    s.queue[1]!.resolve([row({ id: OTHER_GAP })]);
    await s.flush();
    s.queue[0]!.resolve([]);
    await s.flush();
    expect(s.flow.rows).toHaveLength(1);
  });

  it('on this invoice: to its card, never to its button', async () => {
    const s = setup();
    s.page.free = false; // on the button just pressed: it goes on from there
    await s.flow.toGap(GAP);
    expect(s.did).toEqual(['draw', 'focus top of the gap']);
    const missing = setup();
    missing.page.cards.clear();
    const going = missing.flow.toGap(GAP);
    await missing.land();
    await going;
    expect(missing.did).toEqual(['read', 'draw', 'focus top of the gap']);
  });

  it('it has to be read first, and the person went on meanwhile: it does not take them back', async () => {
    for (const goOn of [
      (s: ReturnType<typeof setup>) => s.on.onAsk(true, { gapId: OTHER_GAP, origin: 'bar', why: 'opened' } as Args<'onAsk'>[1]),
      (s: ReturnType<typeof setup>) => void (s.page.free = false),
    ]) {
      const s = setup();
      s.page.cards.clear();
      const going = s.flow.toGap(GAP);
      goOn(s);
      await s.land();
      await going;
      expect(s.did).not.toContain('focus top of the gap');
    }
  });

  it('the stepping waits from when a decision was sent, on whichever screen', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(5_000);
    expect(ofTheTab.msSinceSent()).toBe(Infinity);
    setup().on.onSent(sentEvent());
    clock.mockReturnValue(8_000);
    setup(); // the next invoice's
    expect(ofTheTab.msSinceSent()).toBe(3_000);
    clock.mockRestore();
  });
});

describe('Tab and "בטלו"', () => {
  class El {
    isConnected = true;
    focus = vi.fn(() => {
      doc.activeElement = this;
    });
  }
  const doc: { activeElement: unknown } = { activeElement: null };
  const tab = (over: object = {}) => ({
    key: 'Tab',
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    defaultPrevented: false,
    preventDefault: vi.fn(),
    ...over,
  });

  function withElements() {
    vi.stubGlobal('HTMLElement', El);
    vi.stubGlobal('document', doc);
    const rest = new El();
    const undo = new El();
    const flow = new ofTheTab.Flow({
      screen: {} as Screen,
      place: { restOf: (id: string | null) => (id === GAP ? rest : null) } as unknown as Place,
      presses: { undisturbed: true, byPointer: false, ended: () => undefined },
      readQueue: () => Promise.resolve([]),
    });
    const press = (over: object = {}, about: string | null = GAP) => {
      const e = tab(over);
      flow.onTab(e, undo as unknown as HTMLElement, about);
      return e;
    };
    return { flow, rest, undo, press };
  }

  it('from where the decision left the focus the next stop is "בטלו", and Tab goes on from the same place', () => {
    const { rest, undo, press } = withElements();
    doc.activeElement = rest;
    expect(press().preventDefault).toHaveBeenCalled();
    expect(doc.activeElement).toBe(undo);
    // Forward: the focus is put back first, and the browser's own Tab moves on from there.
    const onward = press();
    expect(doc.activeElement).toBe(rest);
    expect(onward.preventDefault).not.toHaveBeenCalled();
  });

  it('Shift+Tab from there is a step back to the same place', () => {
    const { rest, press } = withElements();
    doc.activeElement = rest;
    press();
    const back = press({ shiftKey: true });
    expect(back.preventDefault).toHaveBeenCalled();
    expect(doc.activeElement).toBe(rest);
  });

  it('"בטלו" reached by its own way is a stop like any other', () => {
    const { undo, press } = withElements();
    doc.activeElement = undo;
    expect(press().preventDefault).not.toHaveBeenCalled();
    expect(doc.activeElement).toBe(undo);
  });

  it('a place that left the page, another control, another gap\'s message, another key: nothing happens', () => {
    const { flow, rest, undo, press } = withElements();
    doc.activeElement = rest;
    press();
    rest.isConnected = false;
    press();
    expect(doc.activeElement).toBe(undo);
    rest.isConnected = true;
    const other = new El();
    doc.activeElement = other;
    expect(press().preventDefault).not.toHaveBeenCalled();
    doc.activeElement = rest;
    expect(press({}, OTHER_GAP).preventDefault).not.toHaveBeenCalled();
    for (const over of [{ key: 'Enter' }, { shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }, { defaultPrevented: true }]) {
      expect(press(over).preventDefault, JSON.stringify(over)).not.toHaveBeenCalled();
      expect(doc.activeElement).toBe(rest);
    }
    // Left by another way (a press, a click elsewhere): the way back is forgotten.
    press();
    flow.leftUndo();
    expect(press().preventDefault).not.toHaveBeenCalled();
    expect(doc.activeElement).toBe(undo);
  });
});
