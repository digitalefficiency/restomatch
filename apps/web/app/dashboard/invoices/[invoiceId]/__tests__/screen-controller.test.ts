// INV-01 · the members of `screen` that gap-actions.tsx receives (WORKPLAN S7; acceptance 14).
import { describe, expect, it, vi } from 'vitest';
import { createScreen, type Focusable, type ScreenEffects } from '../screen-controller';

function harness<T>(read: (signal: AbortSignal) => Promise<T>) {
  const drawn: T[] = [];
  const announced: string[] = [];
  const card: Focusable & { focused: number } = { focused: 0, focus: () => void (card.focused += 1) };
  const state = { dialogOpen: true, scrolledTop: 0, stepHeld: false, dockHidden: false };
  const fx: ScreenEffects<T> = {
    closeDialog: () => void (state.dialogOpen = false),
    scrollDataTop: () => void (state.scrolledTop += 1),
    currentCard: () => card,
    read,
    draw: (v) => void drawn.push(v),
    setStepHeld: (on) => void (state.stepHeld = on),
    setDockHidden: (on) => void (state.dockHidden = on),
    announce: (t) => void announced.push(t),
  };
  return { screen: createScreen(fx), drawn, announced, card, state };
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

  it("rejects with the newest read's failure, and draws nothing", async () => {
    const d = deferredReads();
    const h = harness(d.read);
    const p = h.screen.refresh();
    d.calls[0]!.reject(new Error('offline'));
    await expect(p).rejects.toThrow('offline');
    expect(h.drawn).toEqual([]);
  });

  it('settles after the drawing is done', async () => {
    const order: string[] = [];
    const fx: ScreenEffects<string> = {
      closeDialog: () => {},
      scrollDataTop: () => {},
      currentCard: () => null,
      read: async () => 'v',
      draw: () => new Promise<void>((r) => setTimeout(() => (order.push('drawn'), r()), 5)),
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
