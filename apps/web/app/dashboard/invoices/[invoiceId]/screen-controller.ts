/**
 * INV-01 · the screen's own services for `gap-actions.tsx` (WORKPLAN S7): the members of the
 * `screen` prop, as one object that does not depend on the DOM, so a unit test proves each member.
 *
 * - `closeDialog()` closes the whole-screen dialog.
 * - `toTop(focus?)` takes the data pane to its top and puts the focus on the element it is given, or
 *   on the current gap's card. Called while the dialog is still open (`closeDialog()` just before it,
 *   whose close lands a moment later), the focus goes to that element once the dialog has closed,
 *   instead of back to the control that opened the dialog.
 * - `refresh()` reads the cards, the history, the state word and the payment block again and settles
 *   when they are drawn (after React has committed them, so a focus move that follows lands on the new
 *   DOM). Every call starts a request of its own: it cancels the one in flight and never joins it, and
 *   only the last call's answer is shown (the two rules of
 *   `apps/web/app/dashboard/approvals/summaryRefresh.ts`, the lesson of pull request 360). A call that
 *   a newer one replaced settles with the newer one. It never rejects: when the read fails, what is
 *   drawn stays, the screen says "חלק מהנתונים לא נטען." with a retry, and the promise resolves — the
 *   caller needs no try/catch (G-16: a failed read is never "nothing here").
 *   It lives beside the server's own render: the reading correction's `router.refresh()` draws a newer
 *   server read, which replaces anything `refresh()` drew and any read still in flight.
 * - `holdStep(on)` holds the stepping between invoices: while on, `[`, `]` and the previous and next
 *   buttons do nothing.
 * - `hideDock(on)` removes the phone's dock with its caption, and puts it back.
 * - `say(text)` speaks a line through the screen's one announcer (inside the whole-screen dialog while
 *   it is open, where the rest of the page is inert).
 */
export interface Screen {
  closeDialog(): void;
  toTop(focus?: Focusable | null): void;
  refresh(): Promise<void>;
  holdStep(on: boolean): void;
  hideDock(on: boolean): void;
  say(text: string): void;
}

export interface Focusable {
  focus(options?: FocusOptions): void;
}

/** What the screen does for the controller; the cockpit gives the real ones, a test gives fakes. */
export interface ScreenEffects<T> {
  closeDialog(): void;
  /** Scroll the data pane (at a desk) or the page (on a phone) to the top of the data. */
  scrollDataTop(): void;
  /** The current gap's card, to focus when `toTop` is given nothing. */
  currentCard(): Focusable | null;
  /**
   * Put the focus on `target`: now, or, while the whole-screen dialog is still open and `target` is
   * outside it (the page behind is inert), as soon as the dialog has closed.
   */
  focus(target: Focusable): void;
  /** Read the screen's data again; `signal` aborts it when a newer refresh starts. */
  read(signal: AbortSignal): Promise<T>;
  /** Draw what was read; settles once it is drawn. */
  draw(value: T): Promise<void> | void;
  /** Raise (true) or lower (false) the "couldn't load" line with its retry. */
  setFailed(on: boolean): void;
  setStepHeld(on: boolean): void;
  setDockHidden(on: boolean): void;
  announce(text: string): void;
}

export interface ScreenController extends Screen {
  /** Whether the stepping is held now (the `[`/`]` handler and the buttons read it at press time). */
  stepHeld(): boolean;
  /**
   * A newer server read was drawn (new props after `router.refresh()` or a navigation): the read in
   * flight is cancelled and will not draw, and the calls waiting on it settle, since the newer data is
   * what the screen now shows.
   */
  supersede(): void;
}

export function createScreen<T>(fx: ScreenEffects<T>): ScreenController {
  let held = false;
  let latest = 0;
  let inFlight: AbortController | null = null;
  // Calls not yet settled: they settle together, with the newest call (or a newer server read).
  let waiting: Array<() => void> = [];

  const settleAll = () => {
    const all = waiting;
    waiting = [];
    for (const resolve of all) resolve();
  };

  return {
    closeDialog: () => fx.closeDialog(),
    toTop(focus) {
      fx.scrollDataTop();
      const target = focus ?? fx.currentCard();
      if (target) fx.focus(target);
    },
    refresh() {
      const seq = ++latest;
      inFlight?.abort();
      const ac = new AbortController();
      inFlight = ac;
      const done = new Promise<void>((resolve) => waiting.push(resolve));
      void (async () => {
        let value: T;
        try {
          value = await fx.read(ac.signal);
        } catch {
          if (seq !== latest) return; // cancelled by a newer refresh or a newer server read
          inFlight = null;
          fx.setFailed(true); // what is drawn stays; the screen says it could not load
          settleAll();
          return;
        }
        if (seq !== latest) return; // a newer refresh replaced this one: it draws, and settles us
        inFlight = null;
        // The read came back: the "couldn't load" line goes in the same render as what it draws, so once the
        // draw has landed the line (and a "נסו שוב" in it) is gone, and the caller sees it gone.
        fx.setFailed(false);
        try {
          await fx.draw(value);
        } finally {
          // A refresh that started while this one drew settles everyone when it draws.
          if (seq === latest) settleAll();
        }
      })();
      return done;
    },
    holdStep(on) {
      held = on;
      fx.setStepHeld(on);
    },
    hideDock(on) {
      fx.setDockHidden(on);
    },
    say(text) {
      fx.announce(text);
    },
    stepHeld: () => held,
    supersede() {
      latest += 1;
      inFlight?.abort();
      inFlight = null;
      // The newer server read is what is drawn now: a "couldn't load" line an earlier refresh raised
      // no longer holds (the server's own failures have their own line).
      fx.setFailed(false);
      settleAll();
    },
  };
}
