/**
 * INV-05 · a second press never lands on a button the person did not go to.
 *
 * A press here changes what stands under the finger and where the focus is: the pair gives way to the reasons, a
 * refusal brings the claim back with another sum, the dock comes back with the next gap and lifts the message above it,
 * the whole-screen dialog closes over the phone's bottom bar, the pinned amount's button gives the focus to the claim,
 * "לפער הבא" opens another invoice whose claim stands in the same place, and the message with "בטלו" ends over whatever
 * it covered. An impatient second tap, or a second Enter, would pay with a reason nobody read, approve a sum nobody saw,
 * or decide the next gap too (SPEC §2.7). The desk's own guards stop the second click of a double click, a gap in flight
 * and any second decision within 350 ms; this one stops what comes after them, for these controls only.
 */

/** Two taps of one finger land this close to each other (a button here is 44 px high or more). */
export const SAME_PLACE_PX = 48;
/** Until this long after a press, one on something new in its place is still its echo. */
export const AFTER_PRESS_MS = 1_000;
/** Nobody reads a new button faster than this. */
export const AFTER_DRAWN_MS = 350;
/** What has stood in its place this long takes a press, however the ones before it came: nobody waits for ever. */
export const AFTER_STOOD_MS = 2_000;
/** A wheel that turns after resting this long began to roll anew. */
export const WHEEL_REST_MS = 200;

/** A press that was taken: when, and where the pointer was (0, 0 for the keyboard). */
export interface PressAt {
  at: number;
  x: number;
  y: number;
}

/** `reader`: a click with no key and no pointer, as a screen reader makes it. */
export type PressBy = 'pointer' | 'key' | 'reader';

/**
 * Whether a press counts. It does not when it comes too soon after the last one to be meant, and
 *   - by pointer, it comes from the same place and controls were drawn since (`drawnAt`; null when none were that could
 *     have changed what is pressed);
 *   - by keyboard, the focus is on another control than the one pressed (`again` false: no other key was pressed since,
 *     so it was moved there for the person), or on the same one with something drawn since;
 *   - by a screen reader, whose own moves are not seen here, the focus was put on that control by us (`put`), or it is
 *     the same one with something drawn since.
 * A press anywhere else always counts: "בטלו", another gap's button.
 */
export function takesPress(
  now: number,
  drawnAt: number | null,
  last: PressAt | null,
  press: { by: PressBy; x: number; y: number; again: boolean; put: boolean },
): boolean {
  if (!last) return true;
  const drawn = drawnAt !== null;
  const echo =
    press.by === 'pointer'
      ? drawn && near(press, last)
      : press.again
        ? drawn
        : press.by === 'key' || press.put;
  if (!echo || (drawn && now >= drawnAt + AFTER_STOOD_MS)) return true;
  return now >= Math.max(last.at + AFTER_PRESS_MS, (drawnAt ?? last.at) + AFTER_DRAWN_MS);
}

const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) <= SAME_PLACE_PX;

/** Keys that press a button; any other key says the person moved on by themselves, and their next press is meant. */
const PRESS_KEYS: ReadonlySet<string> = new Set(['Enter', ' ']);

const OURS = '[data-testid="gap-actions"]';
const PRESSABLE = 'button, a[href], [role="button"]';
const OUR_SHEET = `${OURS} dialog`;
/** The buttons that decide a gap at once, or open its reasons. */
const DECIDES = '[data-testid^="decide-"]';
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

function closest(target: EventTarget | null, selector: string): Element | null {
  const el = target as { closest?: (s: string) => Element | null } | null;
  return typeof el?.closest === 'function' ? el.closest(selector) : null;
}

/** What a click presses: a control, or the pass-on sheet's backdrop (the sheet itself, to a click), which closes it. */
function pressed(target: EventTarget | null): Element | null {
  const sheet = closest(target, OUR_SHEET);
  return closest(target, PRESSABLE) ?? (sheet === target ? sheet : null);
}

/** One mount of a gap's controls: its place, and the gap it speaks for now. */
const mountKey = (slot: string | null, gapId: string | null | undefined) => `${slot ?? ''} ${gapId ?? ''}`;
const mountOf = (root: Element) => mountKey(root.getAttribute('data-slot'), root.getAttribute('data-gap'));

/**
 * The presses of the tab. One for the tab and not one per screen: "לפער הבא" opens another invoice, and the second
 * click of an impatient double click lands there.
 */
export class Presses {
  /** The last press; `keys`: whether an Enter or a Space after it may be its echo. */
  private last: (PressAt & { control: Element | null; keys: boolean }) | null = null;
  /** When each mount last drew controls since that press. One that drew none is not in it, and no older time is: a
   *  browser may round its clock to 100 ms, so two times cannot say which came first. */
  private readonly drawn = new Map<string, number>();
  /** The control the focus was put on since that press, by us and not by the person. */
  private put: Element | null = null;
  /** When each mount last drew something new, when the dock last did, came or went (the message stands on it), when the
   *  page was last scrolled for the person, and when their last decision went out. */
  private readonly changedAt = new Map<string, number>();
  private dockAt = -Infinity;
  private movedAt = -Infinity;
  private sentAt = -Infinity;
  /** When the wheel last turned. */
  private rolledAt = -Infinity;
  /** The click that comes next is a key's. */
  private keyed = false;
  private pointer = true;
  private still = true;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** A mount drew new controls, or now speaks for another gap. For a moment it takes no pointer, wherever the press
   *  before was: a finger was going for what stood there. */
  drew(slot: string, gapId?: string): void {
    const now = this.now();
    this.drawn.set(mountKey(slot, gapId), now);
    this.changedAt.set(mountKey(slot, gapId), now);
    if (slot === 'dock') this.dockAt = now;
  }

  /** The page was scrolled for the person: another control may have come under a resting pointer. */
  moved(): void {
    this.movedAt = this.now();
  }

  /** A decision went out. */
  sent(): void {
    this.sentAt = this.now();
  }

  /** The focus was put on `el` for the person. */
  focused(el: Element): void {
    this.put = el;
  }

  /** The message ended by itself, its `undo` button not yet gone from the page: a press that was on its way to it is
   *  none on what it covered, nor on what takes the focus from it. */
  ended(undo: Element | null, hadFocus: boolean): void {
    if (!undo) return;
    const { left, top, width, height } = undo.getBoundingClientRect();
    const at = this.now();
    this.drawn.clear();
    this.drawn.set(mountKey('message', null), at);
    this.last = { at, x: left + width / 2, y: top + height / 2, control: undo, keys: hadFocus };
  }

  /** The person did nothing since their last press here: no key, no tap, no scroll. A focus may still bring the page
   *  with it; after that it never does. */
  get undisturbed(): boolean {
    return this.still;
  }

  /** The last press was a pointer's: the focus shows nowhere. */
  get byPointer(): boolean {
    return this.pointer;
  }

  /** When what this press presses last changed, since the press before it. A pointer rests where it is, so anything
   *  drawn may have brought another control under it. The focus stands on a control: only its own mount can have made
   *  that one another, not the answer about another gap that comes just then. */
  private drawnUnder(root: Element | null, by: PressBy): number | null {
    if (by === 'pointer') return this.drawn.size === 0 ? null : Math.max(...this.drawn.values());
    return (root && this.drawn.get(mountOf(root))) ?? null;
  }

  /** What stands there is too new for a press to be meant for it. By keyboard only "בטלו", which may become another
   *  decision's under the focus: whoever opened the reasons by a key knows where the next one goes. */
  private tooNew(root: Element, control: Element, by: PressBy, now: number): boolean {
    const slot = root.getAttribute('data-slot') ?? '';
    if (by !== 'pointer' && slot !== 'message') return false;
    // The page went back to the gap just decided (the dock was pressed from further down): a finger that was going for
    // the next one comes down on what stands there now. Nobody reads another gap and its sum that fast.
    if (by === 'pointer' && this.movedAt >= this.sentAt && now < this.sentAt + AFTER_PRESS_MS && slot === 'card' && closest(control, DECIDES)) return true;
    const changed = this.changedAt.get(mountOf(root)) ?? -Infinity;
    // What moved under a pointer: the page, or the message as the dock came or went. The focus goes along.
    const moved = by !== 'pointer' ? -Infinity : slot === 'message' ? Math.max(this.movedAt, this.dockAt) : this.movedAt;
    return now < Math.max(changed, moved) + AFTER_DRAWN_MS;
  }

  /** When a click was made, not when the page heard of it: a phone busy drawing an answer hears late, and by then what
   *  the finger never meant has stood under it for a while. */
  private madeAt(e: Event): number {
    const now = this.now();
    const late = now - e.timeStamp;
    return late > 0 && late < AFTER_PRESS_MS ? e.timeStamp : now;
  }

  /** A press that did not count: somebody presses until something happens, so the next one is measured from it. */
  private refuse(e: Event, from: { at: number } | PressAt): void {
    e.preventDefault();
    if (!this.last) return;
    Object.assign(this.last, from);
    // The first press's echo is no new act: the focus may still go where the first one sends it.
    this.still = true;
  }

  /** Listens on the window, before the page: a press that does not count reaches nothing, not even the bottom bar the
   *  closed dialog uncovered. Returns the way to stop. */
  bind(target: Pick<Window, 'addEventListener' | 'removeEventListener'>): () => void {
    const touched = () => {
      this.still = false;
    };
    // Panned by a finger (the browser then takes the touch over), or rolled: what is under the pointer now was brought
    // there by the person, so the next press is meant, as after a moving key.
    const panned = () => {
      touched();
      this.last = null;
    };
    // A wheel that was spinning as they pressed goes on by itself, and nobody aimed at what it brings.
    const rolled = () => {
      const now = this.now();
      if (now >= this.rolledAt + WHEEL_REST_MS) panned();
      else touched();
      this.rolledAt = now;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const now = this.now();
      const pressKey = PRESS_KEYS.has(e.key);
      const onControl = closest(e.target, PRESSABLE) !== null;
      this.keyed = pressKey && onControl;
      if (!pressKey) this.last = null;
      // A held key, or the second press of an impatient one, before anything else was done.
      if (this.last?.keys && (e.repeat || now < this.last.at + AFTER_PRESS_MS)) {
        // A held Enter presses again and again whatever gets the focus: only its first press counts. On the card that
        // got the focus, a Space would scroll it out of sight.
        if (onControl ? e.repeat && e.key === 'Enter' : !closest(e.target, TYPING)) return this.refuse(e, { at: now });
      }
      // Enter alone moves nothing: when it presses a control, the click below says so.
      if (e.key !== 'Enter') touched();
    };
    const onClick = (e: MouseEvent) => {
      const by: PressBy = e.detail > 0 ? 'pointer' : this.keyed ? 'key' : 'reader';
      this.keyed = false;
      const here: PressAt = { at: this.madeAt(e), x: e.clientX, y: e.clientY };
      const control = pressed(e.target);
      if (!control) {
        // Nothing to press there now (one dock is gone, the next not yet drawn): the same impatient finger all the same.
        if (by === 'pointer' && this.last && near(here, this.last) && here.at < this.last.at + AFTER_PRESS_MS) Object.assign(this.last, here);
        return;
      }
      const root = closest(control, OURS);
      const last = by !== 'pointer' && this.last?.keys === false ? null : this.last;
      const press = { ...here, by, again: last?.control === control, put: this.put === control };
      if ((root && this.tooNew(root, control, by, here.at)) || !takesPress(here.at, this.drawnUnder(root, by), last, press)) {
        e.stopPropagation();
        return this.refuse(e, here);
      }
      this.put = null;
      this.pointer = by === 'pointer';
      if (root) {
        this.last = { ...here, control, keys: true };
        this.drawn.clear();
        this.still = true;
      } else {
        this.last = null;
        touched();
      }
    };
    const quiet = { capture: true, passive: true } as const;
    target.addEventListener('click', onClick, true);
    target.addEventListener('keydown', onKeyDown, true);
    for (const type of ['pointerdown', 'touchmove'] as const) target.addEventListener(type, touched, quiet);
    target.addEventListener('wheel', rolled, quiet);
    target.addEventListener('pointercancel', panned, quiet);
    return () => {
      target.removeEventListener('click', onClick, true);
      target.removeEventListener('keydown', onKeyDown, true);
      for (const type of ['pointerdown', 'touchmove'] as const) target.removeEventListener(type, touched, quiet);
      target.removeEventListener('wheel', rolled, quiet);
      target.removeEventListener('pointercancel', panned, quiet);
    };
  }
}

/** The tab's one. */
export const presses = new Presses();
