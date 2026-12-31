// INV-01 · the members of `screen` that gap-actions.tsx receives (WORKPLAN S7; acceptance 14).
import { describe, expect, it, vi } from 'vitest';
import { createScreen, type Focusable, type ScreenEffects } from '../screen-controller';
import { dockShown } from '../screen-model';

function harness<T>(read: (signal: AbortSignal) => Promise<T>) {
  const drawn: T[] = [];
  const announced: string[] = [];
  const card: Focusable & { focused: number } = { focused: 0, focus: () => void (card.focused += 1) };
  const state = { dialogOpen: true, scrolledTop: 0, stepHeld: false, dockHidden: false, failed: false };
  const focused: Focusable[] = [];
  const fx: ScreenEffects<T> = {
    closeDialog: () => void (state.dialogOpen = false),
    scrollDataTop: () => void (state.scrolledTop += 1),
    currentCard: () => card,
    focus: (target) => {
      focused.push(target);
      target.focus({ preventScroll: true });
    },
    read,
    draw: (v) => void drawn.push(v),
    setFailed: (on) => void (state.failed = on),
    setStepHeld: (on) => void (state.stepHeld = on),
    setDockHidden: (on) => void (state.dockHidden = on),
    announce: (t) => void announced.push(t),
  };
  return { screen: createScreen(fx), drawn, announced, card, state, focused };
}

/** A read that resolves when the test says so, and records whether it was aborted. */
function deferredReads() {
  const calls: Array<{ resolve: (v: string) => void; reject: (e: unknown) => void; signal: AbortSignal }> = [];
  const read = (signal: AbortSignal) => new Promise<string>((resolve, reject) => calls.push({ resolve, reject, signal }));
  return { calls, read };
}

describe('closeDialog', () => {
  it('closes the whole-screen dialog', () => {
    const h = harness(async () => 'x');
    h.screen.closeDialog();
    expect(h.state.dialogOpen).toBe(false);
  });
});

describe('toTop', () => {
  it('takes the data pane to its top and focuses the element it is given', () => {
    const h = harness(async () => 'x');
    const target = { focus: vi.fn() };
    h.screen.toTop(target);
    expect(h.state.scrolledTop).toBe(1);
    expect(target.focus).toHaveBeenCalledTimes(1);
    expect(h.card.focused).toBe(0);
  });

  it("focuses the current gap's card when it is given nothing", () => {
    const h = harness(async () => 'x');
    h.screen.toTop();
    expect(h.card.focused).toBe(1);
  });

  it('hands the focus to the screen, which holds it until a closing dialog has closed (closeDialog, then toTop)', () => {
    const h = harness(async () => 'x');
    const target = { focus: vi.fn() };
    h.screen.closeDialog();
    h.screen.toTop(target);
    // the cockpit's effect decides when: the controller never focuses behind the screen's back
    expect(h.focused).toEqual([target]);
    expect(h.state.dialogOpen).toBe(false);
  });
});

describe('refresh: a request of its own each time, the last answer shown', () => {
  it('two calls in a row end on the second answer, even when the first answers last', async () => {
    const d = deferredReads();
    const h = harness(d.read);
    const first = h.screen.refresh();
    const second = h.screen.refresh();
    expect(d.calls).toHaveLength(2);
    // the second call cancelled the first request instead of joining it
    expect(d.calls[0]!.signal.aborted).toBe(true);
    expect(d.calls[1]!.signal.aborted).toBe(false);
    d.calls[1]!.resolve('second');
    await second;
    d.calls[0]!.resolve('first');
    await first;
    await new Promise((r) => setTimeout(r, 0));
    expect(h.drawn).toEqual(['second']);
  });

  it('settles a replaced call once the newest one is drawn', async () => {
    const d = deferredReads();
    const h = harness(d.read);
    let firstSettled = false;
    const first = h.screen.refresh().then(() => void (firstSettled = true));
    h.screen.refresh();
    await new Promise((r) => setTimeout(r, 0));
    expect(firstSettled).toBe(false);
    d.calls[1]!.resolve('second');
    await first;
    expect(firstSettled).toBe(true);
    expect(h.drawn).toEqual(['second']);
  });

  it("resolves on the newest read's failure, draws nothing, and says it could not load", async () => {
    const d = deferredReads();
    const h = harness(d.read);
    const p = h.screen.refresh();
    d.calls[0]!.reject(new Error('offline'));
    await expect(p).resolves.toBeUndefined();
    expect(h.drawn).toEqual([]);
    expect(h.state.failed).toBe(true);
    // the next good read draws and takes the line away
    const q = h.screen.refresh();
    d.calls[1]!.resolve('again');
    await q;
    expect(h.drawn).toEqual(['again']);
    expect(h.state.failed).toBe(false);
  });

  it("an older read's failure after a newer call says nothing", async () => {
    const d = deferredReads();
    const h = harness(d.read);
    void h.screen.refresh();
    const second = h.screen.refresh();
    d.calls[0]!.reject(new Error('aborted'));
    d.calls[1]!.resolve('second');
    await second;
    expect(h.state.failed).toBe(false);
    expect(h.drawn).toEqual(['second']);
  });

  it('a newer server read cancels the read in flight, which then never draws, and settles the waiting call', async () => {
    const d = deferredReads();
    const h = harness(d.read);
    let settled = false;
    const p = h.screen.refresh().then(() => void (settled = true));
    h.screen.supersede();
    expect(d.calls[0]!.signal.aborted).toBe(true);
    await p;
    expect(settled).toBe(true);
    d.calls[0]!.resolve('stale');
    await new Promise((r) => setTimeout(r, 0));
    expect(h.drawn).toEqual([]);
  });

  it('takes the "couldn\'t load" line away with the draw, so a retry button in it is gone once the draw lands', async () => {
    const reads = deferredReads();
    const seen: Array<{ drawn: string; failed: boolean }> = [];
    let failed = false;
    const fx: ScreenEffects<string> = {
      closeDialog: () => {},
      scrollDataTop: () => {},
      currentCard: () => null,
      focus: () => {},
      read: reads.read,
      draw: (v) => void seen.push({ drawn: v, failed }),
      setFailed: (on) => void (failed = on),
      setStepHeld: () => {},
      setDockHidden: () => {},
      announce: () => {},
    };
    const screen = createScreen(fx);
    const first = screen.refresh();
    reads.calls[0]!.reject(new Error('offline'));
    await first;
    expect(failed).toBe(true);
    const again = screen.refresh();
    reads.calls[1]!.resolve('again');
    await again;
    // The line was already down when the screen drew: React commits both in one render, so the retry
    // that awaited this call finds its button gone (and focuses the card) instead of saying "couldn't load".
    expect(seen).toEqual([{ drawn: 'again', failed: false }]);
    expect(failed).toBe(false);
  });

  it('a newer server read takes away the "couldn\'t load" line an earlier refresh raised', async () => {
    const d = deferredReads();
    const h = harness(d.read);
    const p = h.screen.refresh();
    d.calls[0]!.reject(new Error('offline'));
    await p;
    expect(h.state.failed).toBe(true);
    h.screen.supersede(); // router.refresh() drew a complete server read
    expect(h.state.failed).toBe(false);
  });

  it('a call made while an older one is drawing waits for its own draw', async () => {
    let finishDraw: () => void = () => {};
    const drawn: string[] = [];
    const reads = deferredReads();
    const fx: ScreenEffects<string> = {
      closeDialog: () => {},
      scrollDataTop: () => {},
      currentCard: () => null,
      focus: () => {},
      read: reads.read,
      draw: (v) =>
        new Promise<void>((r) => {
          drawn.push(v);
          finishDraw = r;
        }),
      setFailed: () => {},
      setStepHeld: () => {},
      setDockHidden: () => {},
      announce: () => {},
    };
    const screen = createScreen(fx);
    void screen.refresh();
    reads.calls[0]!.resolve('first');
    await new Promise((r) => setTimeout(r, 0));
    expect(drawn).toEqual(['first']);
    let secondSettled = false;
    const second = screen.refresh().then(() => void (secondSettled = true));
    finishDraw(); // the first draw commits
    await new Promise((r) => setTimeout(r, 0));
    expect(secondSettled).toBe(false);
    reads.calls[1]!.resolve('second');
    await new Promise((r) => setTimeout(r, 0));
    finishDraw();
    await second;
    expect(drawn).toEqual(['first', 'second']);
  });

  it('settles after the drawing is done', async () => {
    const order: string[] = [];
    const fx: ScreenEffects<string> = {
      closeDialog: () => {},
      scrollDataTop: () => {},
      currentCard: () => null,
      focus: () => {},
      read: async () => 'v',
      draw: () => new Promise<void>((r) => setTimeout(() => (order.push('drawn'), r()), 5)),
      setFailed: () => {},
      setStepHeld: () => {},
      setDockHidden: () => {},
      announce: () => {},
    };
    await createScreen(fx).refresh().then(() => order.push('settled'));
    expect(order).toEqual(['drawn', 'settled']);
  });
});

describe('holdStep, hideDock, say', () => {
  it('holds and releases the stepping', () => {
    const h = harness(async () => 'x');
    expect(h.screen.stepHeld()).toBe(false);
    h.screen.holdStep(true);
    expect(h.screen.stepHeld()).toBe(true);
    expect(h.state.stepHeld).toBe(true);
    h.screen.holdStep(false);
    expect(h.screen.stepHeld()).toBe(false);
    expect(h.state.stepHeld).toBe(false);
  });

  it('removes the dock and puts it back', () => {
    const h = harness(async () => 'x');
    h.screen.hideDock(true);
    expect(h.state.dockHidden).toBe(true);
    h.screen.hideDock(false);
    expect(h.state.dockHidden).toBe(false);
  });

  it('speaks through the one announcer', () => {
    const h = harness(async () => 'x');
    h.screen.say('ההחלטה בוטלה.');
    expect(h.announced).toEqual(['ההחלטה בוטלה.']);
  });
});

describe('hideDock: the dock and its caption go, and come back (acceptance 14)', () => {
  it('through the screen, by the gate the cockpit draws the dock with', () => {
    let hidden = false;
    const screen = createScreen<null>({
      closeDialog: () => {},
      scrollDataTop: () => {},
      currentCard: () => null,
      focus: () => {},
      read: async () => null,
      draw: () => {},
      setFailed: () => {},
      setStepHeld: () => {},
      setDockHidden: (on) => void (hidden = on),
      announce: () => {},
    });
    const shown = () => dockShown({ wide: false, editing: false, canAct: true, hidden });
    expect(shown()).toBe(true);
    screen.hideDock(true);
    expect(shown()).toBe(false);
    screen.hideDock(false);
    expect(shown()).toBe(true);
  });

  it('never at a desk, in the reading correction, or for a role that may not act', () => {
    const phone = { wide: false, editing: false, canAct: true, hidden: false };
    expect(dockShown({ ...phone, wide: true })).toBe(false);
    expect(dockShown({ ...phone, editing: true })).toBe(false);
    expect(dockShown({ ...phone, canAct: false })).toBe(false);
  });
});
