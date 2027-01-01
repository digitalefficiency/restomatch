import { flushSync } from 'react-dom';
import { focusTargetIn } from '@/app/dashboard/approvals/gap-decision';
import { presses } from './presses';

/**
 * INV-05 · where things stand on the invoice screen: the controls of a gap wherever they are drawn (its card, the
 * phone's dock, the foot of the whole-screen dialog), and how the focus gets to one (SPEC §2.6: never left on the
 * page's body, always on something in sight). The one file of decide/ that asks the page; the order of things is
 * flow.ts, which a unit test runs with a stand-in for this one.
 */

/** What a focus can go to: the card of a gap, where a decision on it was just made (`card`) or for somebody who comes to
 *  it (`top`), or one of its controls. */
export type Spot = 'card' | 'top' | Control;
type Control = 'question' | 'pay' | 'primary' | 'escalate' | 'next';

const one = (selector: string, root: ParentNode = document) => root.querySelector<HTMLElement>(selector);
const byId = (name: string, id: string) => `[${name}="${CSS.escape(id)}"]`;

const CONTROL: Record<Control, (root: ParentNode) => HTMLElement | null> = {
  // The words already typed first: "שלמו כפי שחויב" pressed again goes back to them.
  question: (r) => focusTargetIn(r, 'otherField') ?? focusTargetIn(r, 'firstReason'),
  // The other one of the pair; "סמנו כנבדק" stands alone.
  pay: (r) => focusTargetIn(r, 'pay') ?? focusTargetIn(r, 'primary'),
  primary: (r) => focusTargetIn(r, 'primary'),
  escalate: (r) => one('[data-testid="decide-escalate"]', r),
  next: (r) => one('[data-testid="next-gap"]', r),
};

/** The whole-screen dialog while it is open: the page behind it takes no focus. */
const openDialog = () => one('dialog[data-testid="doc-dialog"][open]');

const cardOf = (id: string) => one(byId('data-gap-card', id));

/** The gap's control that is drawn now. On a phone the pair is in the dock and hidden in the current card, or the other
 *  way round: the one with a box is meant. */
function controlOf(spot: Control, id: string): HTMLElement | null {
  const roots = (openDialog() ?? document).querySelectorAll(`[data-testid="gap-actions"]${byId('data-gap', id)}`);
  for (const root of roots) {
    const el = CONTROL[spot](root);
    if (el && el.getClientRects().length > 0) return el;
  }
  return null;
}

/** Where the focus rests when its control is not there: the gap's card, else the current one, else the title; inside
 *  the whole-screen dialog, its close button. */
function homeOf(id: string | null): HTMLElement | null {
  const dialog = openDialog();
  if (dialog) return one('[data-testid="doc-dialog-close"]', dialog);
  return (id === null ? null : cardOf(id)) ?? one('[data-gap-card][data-current]') ?? one('[data-testid="cockpit-title"]');
}

/** On the body, or on a button that was just disabled (the browser takes the focus from it a moment later). */
function focusIsLost(): boolean {
  const a = document.activeElement;
  return a === null || a === document.body || a.matches(':disabled');
}

/** Whether the point `y` of an element can be seen: inside the window and under nothing (the top bar, the dock). */
function seen(el: Element, y: number): boolean {
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, y);
  return hit !== null && el.contains(hit);
}

/** What of an element must be seen for it to count as in sight: all of a control or of the reasons; of a card its core
 *  (its buttons or its result, else its head), or its head and its core. */
type Part = 'whole' | 'core' | 'card';
const partOf = (el: Element): Part => (el.matches('[data-gap-card]') ? 'core' : 'whole');

const CORE = ':is([data-testid="decide-pair"], [data-testid="gap-result"], [data-testid="gap-decided"])';

/** The heights to look at, from the element's top: close enough for the message not to lie between two of them. */
function pointsOf(el: Element, part: Part): number[] {
  const { top, height } = el.getBoundingClientRect();
  const along = (from: number, to: number) => [...Array.from({ length: Math.ceil((to - from) / 24) }, (_, i) => from + 2 + i * 24), to - 2].filter((y) => y < to);
  if (part === 'whole') return along(0, height);
  const drawn = (what: string) => [...el.querySelectorAll(what)].find((e) => e.getClientRects().length > 0)?.getBoundingClientRect();
  // On a phone the pair is in the dock: whoever comes to the card then comes to its figures.
  const core = drawn(CORE) ?? (part === 'card' ? drawn('[data-gap-evidence]') : undefined);
  const ofCore = core ? along(core.top - top, core.bottom - top) : [];
  return part === 'card' || ofCore.length === 0 ? [22, ...ofCore] : ofCore;
}
const inSight = (el: Element, part: Part) => pointsOf(el, part).every((y) => seen(el, el.getBoundingClientRect().top + y));

const paddingTop = (el: Element) => parseFloat(getComputedStyle(el).scrollPaddingTop) || 0;

/** The data pane an element stands in, when it scrolls by itself (at a desk, beside a document). */
function paneOf(el: Element): Element | null {
  const pane = el.closest('[data-testid="invoice-data-pane"]');
  return pane && getComputedStyle(pane).overflowY === 'auto' ? pane : null;
}

/** How many times the page went somewhere for the person: what `hold` keeps in place gives way to that. */
let trips = 0;

/** Brings an element into sight when it is not. At once: the page scrolls smoothly by its CSS, and a focus is never on
 *  something still on its way. */
function bring(el: HTMLElement, by: Part): void {
  if (inSight(el, by)) return;
  const r = el.getBoundingClientRect();
  trips += 1;
  presses.moved();
  // The pane scrolls and the page stays where it is. What still covers the pane's top, the pinned amount, goes by
  // itself once the card is back under it.
  const pane = paneOf(el);
  if (pane) {
    const room = by === 'whole' ? Math.max(0, (pane.clientHeight - r.height) / 2) : paddingTop(pane);
    pane.scrollBy({ top: r.top - pane.getBoundingClientRect().top - room, behavior: 'instant' });
    const { top } = el.getBoundingClientRect();
    if (pointsOf(el, by).every((y) => top + y > paddingTop(document.documentElement) && top + y < window.innerHeight)) return;
  }
  el.scrollIntoView({ block: by === 'whole' ? 'center' : 'start', inline: 'nearest', behavior: 'instant' });
}

/** Up from under the message or the dock, when they cover some of a control. */
function uncover(el: Element): void {
  // Twice: on a phone the message stands on the dock, and what comes out from under the one may be under the other.
  for (let i = 0; i < 2; i += 1) {
    const r = el.getBoundingClientRect();
    // At every height: a pane shows a strip below the message, so the foot of a covered button may be free.
    const over = pointsOf(el, 'whole')
      .map((y) => document.elementFromPoint(r.left + r.width / 2, r.top + y)?.closest('[data-slot="message"], [data-testid="gap-dock"]'))
      .find((e) => e && !e.contains(el));
    if (!over) return;
    (paneOf(el) ?? window).scrollBy({ top: r.bottom - over.getBoundingClientRect().top + 12, behavior: 'instant' });
  }
}

/** What the focus was put on last: while it is still there, it is nobody's to lose. */
let put: HTMLElement | null = null;

/** What the person is at: the control they took the focus to, or the card they pressed in. Once they rolled on from it,
 *  the gap they came to: the one under the mouse, else the nearest to the middle of what they see. */
function attended(): HTMLElement | null {
  const at = document.activeElement;
  const own = at instanceof HTMLElement && at !== document.body && inSight(at, partOf(at)) ? at : null;
  const pane = one('[data-testid="invoice-data-pane"]')?.getBoundingClientRect();
  if (!pane || (own !== null && (own !== put || presses.undisturbed))) return own;
  const top = Math.max(0, pane.top);
  const bottom = Math.min(window.innerHeight, pane.bottom);
  let nearest: { card: HTMLElement; far: number } | null = null;
  for (const card of document.querySelectorAll<HTMLElement>('[data-gap-card]')) {
    const r = card.getBoundingClientRect();
    const from = Math.max(r.top, top);
    const to = Math.min(r.bottom, bottom);
    if (to - from < 44 || card.contains(put)) continue;
    const far = card.matches(':hover') ? -1 : Math.abs(from + to - top - bottom);
    if (nearest === null || far < nearest.far) nearest = { card, far };
  }
  return nearest?.card ?? own;
}

export const place = {
  dialogOpen: () => openDialog() !== null,

  hasCard: (id: string) => cardOf(id) !== null,

  /** Whether the gap's card has a result. */
  isDecided: (id: string) => one(`${byId('data-gap-card', id)} [data-testid="gap-decided"]`) !== null,

  /** The id of the screen's current gap (INV-01 marks its card), or null. */
  currentGap: () => one('[data-gap-card][data-current]')?.dataset.gapCard ?? null,

  /** Draws what a press or an answer changed, so what it brought can take the focus. */
  draw: () => flushSync(() => {}),

  focusIsLost,

  /** Whether the focus is nobody's: lost, or resting where it was put here (not where the person, or the dialog they
   *  opened, took it). */
  focusIsFree: () => focusIsLost() || document.activeElement === put,

  /** The focus goes on from where it is now: from the button just pressed. */
  freeFocus(): void {
    if (document.activeElement instanceof HTMLElement) put = document.activeElement;
  },

  /** "בטלו", while the message is drawn. */
  undoButton: () => focusTargetIn(document, 'undo'),

  /** Where a decision on `id` leaves the focus: the button to the next gap, else the card. Null behind the dialog. */
  restOf: (id: string | null) => (id === null || openDialog() ? null : (controlOf('next', id) ?? cardOf(id))),

  /** Puts the focus on a spot of the gap `id`, or where it rests when that is not drawn, and in sight. */
  land(spot: Spot, id: string | null, { scroll = true }: { scroll?: boolean } = {}): void {
    const control = spot === 'card' || spot === 'top' || id === null ? null : controlOf(spot, id);
    const el = control ?? homeOf(id);
    if (!el) return;
    put = el;
    presses.focused(el);
    // A smooth scroll asked for a moment ago (the dialog's "to the top") may still run: it ends here, so what is
    // measured below is where things are.
    if (scroll) window.scrollTo({ top: window.scrollY, behavior: 'instant' });
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    if (el instanceof HTMLTextAreaElement) el.setSelectionRange(el.value.length, el.value.length);
    if (!scroll) return;
    const question = control?.closest<HTMLElement>('[data-testid="waive-reasons"]');
    if (question) bring(question, 'whole');
    bring(el, control ? 'whole' : spot === 'top' ? 'card' : 'core');
    if (control) uncover(control); // in a window with no room for the middle
  },

  /** "אחר" opened its field and made the question taller: it stays in sight, with the button that sends it. */
  showQuestion(id: string): void {
    const question = one(`${byId('data-gap-card', id)} [data-testid="waive-reasons"]`);
    if (!question || openDialog()) return;
    trips += 1; // the browser has already gone to the field, but no further
    bring(question, 'whole');
  },

  /** A new message stands at the foot of the data, which in a short window is below it: the window goes down to it, and
   *  the data in its pane as little as it can. */
  showMessage(el: HTMLElement): void {
    const below = el.getBoundingClientRect().bottom - window.innerHeight;
    if (below <= 0 || openDialog()) return;
    const keep = place.hold();
    window.scrollBy({ top: below + 8, behavior: 'instant' });
    keep();
  },

  /** The gap became the screen's current one, and its pair moved from the card to the dock: a focus on one of the two
   *  goes to the same button there. */
  follow(id: string): void {
    const at = document.activeElement;
    const pair = `[data-testid="gap-actions"]${byId('data-gap', id)} [data-testid="decide-pair"]`;
    if (!(at instanceof HTMLElement) || !at.closest(pair) || at.getClientRects().length > 0) return;
    const same = [...document.querySelectorAll<HTMLElement>(`${pair} [data-testid="${at.dataset.testid}"]`)].find((el) => el.getClientRects().length > 0);
    same?.focus({ preventScroll: true });
  },

  /**
   * What the person is at stays where it is when the page changes above it, or their next press would land on something
   * else. Call it right before a change and its result right after: nobody scrolls in between. Browsers do this in part,
   * never at the top of a page, and one of them not at all. A change that takes the page somewhere itself ("אחר" opens
   * its field) is left alone. And when it takes the control under the focus away, the focus goes to that gap's card,
   * unless whoever made the change has a place for it.
   */
  hold(): () => void {
    if (openDialog()) return () => {};
    const at = attended();
    const before = trips;
    const marks = [at, at?.closest('[data-gap-card]')].flatMap((el) => (el ? [{ el, top: el.getBoundingClientRect().top }] : []));
    const focus = document.activeElement;
    const gap = focus?.closest<HTMLElement>('[data-gap-card]')?.dataset.gapCard ?? focus?.closest<HTMLElement>('[data-gap]')?.dataset.gap;
    return () => {
      // The control itself may be gone by now (its pair moved to the dock): then its card.
      const mark = marks.find(({ el }) => el.getClientRects().length > 0);
      const off = () => (mark ? mark.el.getBoundingClientRect().top - mark.top : 0);
      if (mark && trips === before && Math.abs(off()) >= 1) {
        (paneOf(mark.el) ?? window).scrollBy({ top: off(), behavior: 'instant' });
        if (Math.abs(off()) >= 1) presses.moved(); // the page does not go that far
      }
      if (gap === undefined || focus?.isConnected) return;
      queueMicrotask(() => {
        if (focusIsLost()) place.land('card', gap, { scroll: presses.undisturbed && !presses.byPointer });
      });
    };
  },

  /** The person went on by Tab, and the stop they reached lies under the message or the dock: up from under it. */
  uncoverFocus(): void {
    const el = document.activeElement;
    if (el && el !== document.body && !openDialog()) uncover(el);
  },

  /** A refusal's words stand in the gap's card, wherever the press was: brings them into sight. */
  showNote(id: string): void {
    if (openDialog()) return;
    const note = one(`${byId('data-gap-card', id)} [data-testid="gap-actions"] :is([role="alert"], [role="status"], [role="note"], [data-testid="gap-elsewhere"])`);
    if (note) bring(note, 'whole');
  },
};

export type Place = typeof place;
