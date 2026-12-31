/**
 * INV-05 · a second press never lands on a button drawn since the first one.
 *
 * A press here changes what stands under the finger and where the focus is: the pair gives way to the reasons, a
 * refusal brings the claim back with another sum, the dock comes back with the next gap, the whole-screen dialog closes
 * over the phone's bottom bar, "לפער הבא" opens another invoice whose claim stands in the same place. An impatient
 * second tap, or a second Enter, would pay with a reason nobody read, approve a sum nobody saw, or decide the next gap
 * too (SPEC §2.7). The desk's own guards stop the second click of a double click, a gap in flight and any second
 * decision within 350 ms; this one stops what comes after them, for these controls only.
 */

/** Two taps of one finger land this close to each other (a button here is 44 px high or more). */
export const SAME_PLACE_PX = 48;
/** Until this long after the first press, a press on something new in its place is still the first one's echo. */
export const AFTER_PRESS_MS = 1_000;
/** Nobody reads a new button faster than this. */
export const AFTER_DRAWN_MS = 350;

/** A press that was taken: when, and where the pointer was (0, 0 for the keyboard). */
export interface PressAt {
  at: number;
  x: number;
  y: number;
}

/**
 * Whether a press counts. It does not when controls were drawn since the last press (`drawnAt`; null when none were),
 * it comes by keyboard (the focus was moved there for the person) or from the same place, and it comes too soon to be
 * meant. A press anywhere else always counts: "בטלו", another gap's button.
 */
export function takesPress(
  now: number,
  drawnAt: number | null,
  last: PressAt | null,
  press: { keyboard: boolean; x: number; y: number },
): boolean {
  if (!last || drawnAt === null) return true;
  if (!press.keyboard && Math.hypot(press.x - last.x, press.y - last.y) > SAME_PLACE_PX) return true;
  return now >= Math.max(last.at + AFTER_PRESS_MS, drawnAt + AFTER_DRAWN_MS);
}

/** Keys that press a button; any other key says the person moved on by themselves, and their next press is meant. */
const PRESS_KEYS: ReadonlySet<string> = new Set(['Enter', ' ']);

const OURS = '[data-testid="gap-actions"]';
const PRESSABLE = 'button, a[href], [role="button"]';

function closest(target: EventTarget | null, selector: string): Element | null {
  const el = target as { closest?: (s: string) => Element | null } | null;
  return typeof el?.closest === 'function' ? el.closest(selector) : null;
}

/**
 * The presses of the tab. One for the tab and not one per screen: "לפער הבא" opens another invoice, and the second
 * click of an impatient double click lands there.
 */
export class Presses {
  private last: PressAt | null = null;
  /** When controls were last drawn since that press. Null, and no older time, when none were: a browser may round its
   *  clock to 100 ms, so two times cannot say which came first. */
  private drawnAt: number | null = null;
  private dockAt = -Infinity;
  private still = true;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Controls of a decision were drawn or changed. A dock also pushes the message above it up, under a finger that was
   *  going for "בטלו": it takes no pointer for a moment, wherever the press before was. */
  drew(where?: 'dock'): void {
    this.drawnAt = this.now();
    if (where === 'dock') this.dockAt = this.drawnAt;
  }

  /** The person did nothing since their last press here: no key, no tap, no scroll. A focus may still bring the page
   *  with it; after that it never does. */
  get undisturbed(): boolean {
    return this.still;
  }

  /** Listens on the window, before the page: a press that does not count reaches nothing, not even the bottom bar the
   *  closed dialog uncovered. Returns the way to stop. */
  bind(target: Pick<Window, 'addEventListener' | 'removeEventListener'>): () => void {
    const touched = () => {
      this.still = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // Enter alone moves nothing: when it presses a control, the click below says so.
      if (e.key !== 'Enter') touched();
      if (!PRESS_KEYS.has(e.key)) this.last = null;
      // A held Enter presses again and again whatever gets the focus: only its first press counts.
      else if (e.repeat && e.key === 'Enter' && this.last && closest(e.target, PRESSABLE)) e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      const control = closest(e.target, PRESSABLE);
      if (!control) return;
      const now = this.now();
      const press = { keyboard: e.detail === 0, x: e.clientX, y: e.clientY };
      const underFinger = !press.keyboard && now < this.dockAt + AFTER_DRAWN_MS && closest(control, `${OURS}[data-slot="dock"]`);
      if (underFinger || !takesPress(now, this.drawnAt, this.last, press)) {
        e.preventDefault();
        e.stopPropagation();
        // The first press's echo is no new act: the focus may still go where the first one sends it.
        this.still = true;
        return;
      }
      if (closest(control, OURS)) {
        this.last = { at: now, x: press.x, y: press.y };
        this.drawnAt = null;
        this.still = true;
      } else {
        this.last = null;
        touched();
      }
    };
    const quiet = { capture: true, passive: true } as const;
    target.addEventListener('click', onClick, true);
    target.addEventListener('keydown', onKeyDown, true);
    for (const type of ['pointerdown', 'wheel', 'touchmove'] as const) target.addEventListener(type, touched, quiet);
    return () => {
      target.removeEventListener('click', onClick, true);
      target.removeEventListener('keydown', onKeyDown, true);
      for (const type of ['pointerdown', 'wheel', 'touchmove'] as const) target.removeEventListener(type, touched, quiet);
    };
  }
}

/** The tab's one. */
export const presses = new Presses();
