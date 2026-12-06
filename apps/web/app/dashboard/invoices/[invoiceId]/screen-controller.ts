/**
 * INV-01 · the screen's own services for `gap-actions.tsx` (WORKPLAN S7): the members of the
 * `screen` prop, as one object that does not depend on the DOM, so a unit test proves each member.
 *
 * - `closeDialog()` closes the whole-screen dialog.
 * - `toTop(focus?)` takes the data pane to its top and puts the focus on the element it is given, or
 *   on the current gap's card.
 * - `refresh()` reads the cards, the history, the state word and the payment block again and settles
 *   when they are drawn. Every call starts a request of its own: it cancels the one in flight and
 *   never joins it, and only the last call's answer is shown (the two rules of
 *   `apps/web/app/dashboard/approvals/summaryRefresh.ts`, the lesson of pull request 360). A call that
 *   a newer one replaced settles with the newer one.
 * - `holdStep(on)` holds the stepping between invoices: while on, `[`, `]` and the previous and next
 *   buttons do nothing.
 * - `hideDock(on)` removes the phone's dock with its caption, and puts it back.
 * - `say(text)` speaks a line through the screen's one announcer.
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
  /** Read the screen's data again; `signal` aborts it when a newer refresh starts. */
  read(signal: AbortSignal): Promise<T>;
  /** Draw what was read; settles once it is drawn. */
  draw(value: T): Promise<void> | void;
  setStepHeld(on: boolean): void;
  setDockHidden(on: boolean): void;
  announce(text: string): void;
}

export interface ScreenController extends Screen {
  /** Whether the stepping is held now (the `[`/`]` handler and the buttons read it at press time). */
  stepHeld(): boolean;
}

export function createScreen<T>(fx: ScreenEffects<T>): ScreenController {
  let held = false;
  let latest = 0;
  let inFlight: AbortController | null = null;
  // Calls a newer refresh replaced: they settle with the newest one.
  let waiting: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];

  const settle = (err: unknown | null) => {
    const all = waiting;
    waiting = [];
    for (const w of all) {
      if (err == null) w.resolve();
      else w.reject(err);
    }
  };

  return {
    closeDialog: () => fx.closeDialog(),
    toTop(focus) {
      fx.scrollDataTop();
      const target = focus ?? fx.currentCard();
      target?.focus({ preventScroll: true });
    },
    refresh() {
      const seq = ++latest;
      inFlight?.abort();
      const ac = new AbortController();
      inFlight = ac;
      const done = new Promise<void>((resolve, reject) => waiting.push({ resolve, reject }));
      void (async () => {
        try {
          const value = await fx.read(ac.signal);
          if (seq !== latest) return; // a newer refresh replaced this one: it draws, and settles us
          await fx.draw(value);
          if (seq === latest) {
            inFlight = null;
            settle(null);
          }
        } catch (err) {
          if (seq !== latest) return; // cancelled by a newer refresh
          inFlight = null;
          settle(err);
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
  };
}
