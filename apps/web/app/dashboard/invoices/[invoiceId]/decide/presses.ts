/**
 * INV-05 · a second press never lands on a button the person did not go to.
 *
 * A press here changes what stands under the finger and where the focus is: the pair gives way to the reasons, a
 * refusal brings the claim back with another sum, the dock comes back with the next gap, the whole-screen dialog closes
 * over the phone's bottom bar, the pinned amount's button gives the focus to the claim, "לפער הבא" opens another invoice
 * whose claim stands in the same place, and the message with "בטלו" ends over whatever it covered. An impatient second
 * tap, or a second Enter, would pay with a reason nobody read, approve a sum nobody saw, or decide the next gap too
 * (SPEC §2.7). The desk's own guards stop the second click of a double click, a gap in flight and any second decision
 * within 350 ms; this one stops what comes after them, for these controls only.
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
 * Whether a press counts. It does not when it comes too soon after the last one to be meant, and either
 *   - it comes by keyboard, and the focus is on another control than the one pressed (`again` false: no other key was
 *     pressed since, so it was moved there for the person), or on the same one with something new drawn; or
 *   - it comes from the same place, and controls were drawn since (`drawnAt`; null when none were).
 * A press anywhere else always counts: "בטלו", another gap's button.
 */
export function takesPress(
  now: number,
  drawnAt: number | null,
  last: PressAt | null,
  press: { keyboard: boolean; x: number; y: number; again: boolean },
): boolean {
  if (!last) return true;
  const echo = press.keyboard
    ? !press.again || drawnAt !== null
    : drawnAt !== null && Math.hypot(press.x - last.x, press.y - last.y) <= SAME_PLACE_PX;
  return !echo || now >= Math.max(last.at + AFTER_PRESS_MS, (drawnAt ?? last.at) + AFTER_DRAWN_MS);
}

/** Keys that press a button; any other key says the person moved on by themselves, and their next press is meant. */
const PRESS_KEYS: ReadonlySet<string> = new Set(['Enter', ' ']);

const OURS = '[data-testid="gap-actions"]';
const PRESSABLE = 'button, a[href], [role="button"]';
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

function closest(target: EventTarget | null, selector: string): Element | null {
  const el = target as { closest?: (s: string) => Element | null } | null;
  return typeof el?.closest === 'function' ? el.closest(selector) : null;
}

/**
 * The presses of the tab. One for the tab and not one per screen: "לפער הבא" opens another invoice, and the second
 * click of an impatient double click lands there.
 */
export class Presses {
  /** The last press; `keys`: whether an Enter or a Space after it may be its echo. */
  private last: (PressAt & { control: Element | null; keys: boolean }) | null = null;
  /** When controls were last drawn since that press. Null, and no older time, when none were: a browser may round its
   *  clock to 100 ms, so two times cannot say which came first. */
  private drawnAt: number | null = null;
  /** When the places that go from one gap to another without moving last did: the dock, the dialog's foot. */
  private readonly changedAt = new Map<string, number>();
  private still = true;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Controls of a decision were drawn or changed. A dock, or the foot of the dialog, that now speaks for another gap
   *  takes no pointer for a moment, wherever the press before was: a finger was going for the one before it, and a dock
   *  that comes back also pushes the message above it up, under a finger that was going for "בטלו". */
  drew(where?: string): void {
    this.drawnAt = this.now();
    if (where === 'dock' || where === 'dialog') this.changedAt.set(where, this.drawnAt);
  }

  /** The message ended by itself, its `undo` button not yet gone from the page: a press that was on its way to it is
   *  none on what it covered, nor on what takes the focus from it. */
  ended(undo: Element | null, hadFocus: boolean): void {
    if (!undo) return;
    const { left, top, width, height } = undo.getBoundingClientRect();
    this.drawnAt = this.now();
    this.last = { at: this.drawnAt, x: left + width / 2, y: top + height / 2, control: undo, keys: hadFocus };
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
      const pressKey = PRESS_KEYS.has(e.key);
      if (!pressKey) this.last = null;
      const onControl = closest(e.target, PRESSABLE) !== null;
      // A held key, or the second press of an impatient one, before anything else was done.
      if (this.last?.keys && (e.repeat || this.now() < this.last.at + AFTER_PRESS_MS)) {
        // A held Enter presses again and again whatever gets the focus: only its first press counts.
        if (onControl ? e.repeat && e.key === 'Enter' : !closest(e.target, TYPING)) {
          // On the card that got the focus, a Space would scroll it out of sight.
          e.preventDefault();
          return;
        }
      }
      // Enter alone moves nothing: when it presses a control, the click below says so.
      if (e.key !== 'Enter') touched();
    };
    const onClick = (e: MouseEvent) => {
      const control = closest(e.target, PRESSABLE);
      if (!control) return;
      const now = this.now();
      const keyboard = e.detail === 0;
      const last = keyboard && this.last?.keys === false ? null : this.last;
      const press = { keyboard, x: e.clientX, y: e.clientY, again: last?.control === control };
      const slot = closest(control, OURS)?.getAttribute('data-slot') ?? '';
      const underFinger = !keyboard && now < (this.changedAt.get(slot) ?? -Infinity) + AFTER_DRAWN_MS;
      if (underFinger || !takesPress(now, this.drawnAt, last, press)) {
        e.preventDefault();
        e.stopPropagation();
        // The first press's echo is no new act: the focus may still go where the first one sends it.
        this.still = true;
        return;
      }
      if (closest(control, OURS)) {
        this.last = { at: now, x: press.x, y: press.y, control, keys: true };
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
