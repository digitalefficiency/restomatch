import type { QueueRow } from '@/lib/invoices/types';
import type { GapCallbacks } from '@/app/dashboard/approvals/gap-decision';
import type { Screen } from '../screen-controller';
import type { Place, Spot } from './place';
import type { Presses } from './presses';

/** The next gap's button takes the focus from the card when it comes this soon after the card was drawn again, and the
 *  person did nothing meanwhile; later it only shows, since by then somebody may be reading. */
export const NEXT_GAP_WAIT_MS = 4_000;

export interface FlowDeps {
  screen: Screen;
  place: Place;
  presses: Pick<Presses, 'undisturbed' | 'ended'>;
  /** The open queue of every role (`NEXT_GAP_READ`). */
  readQueue(): Promise<readonly QueueRow[]>;
}

type TabPress = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'defaultPrevented' | 'preventDefault'>;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Gaps this tab took back while their invoice was not on the screen: a copy of that page the browser kept may still
 *  show them decided. */
const takenBackAway = new Set<string>();

/**
 * INV-05 · what follows a decision on the invoice screen: one per screen, whichever of its places was pressed (the
 * card, the phone's dock, the whole-screen dialog, the message). The decision itself, its words, its refusals and its
 * undo are the desk's (the export of INV-04); here is what a screen with no queue does around them: it reads itself
 * again, finds the next gap, speaks, and gives the focus a place (SPEC §2.6, §2.7, §4.5).
 *
 * The export's callbacks run before React has drawn what they tell, so whatever looks for a control draws first
 * (`place.draw`). Everything asynchronous asks, before it moves the focus, whether it is still the last thing that
 * happened (`turn`) and whether the focus is still where the decision left it.
 */
export class Flow {
  /** The queue as last read for the next gap; null until read, and when the read failed (then there is no button). */
  rows: readonly QueueRow[] | null = null;
  /** The decided gap whose card holds the one button to the next gap. */
  after: string | null = null;
  /** Someone else decided first: the desk's sentence stays on the decided card for this visit, since the card itself
   *  does not say that this person's press did not count. */
  elsewhere: { id: string; text: string } | null = null;

  /** The last gap decided on this screen: where the focus goes when the message about it ends under it. */
  private about: string | null = null;
  /** The gap the screen attends to: the last one sent, or refused. Two may be on their way at once, and the answer of
   *  the other one then draws its card and takes neither the page nor the focus. */
  private attends: string | null = null;
  /** The control that sent the focus to "בטלו" (Tab returns to it), or null. */
  private undoFrom: HTMLElement | null = null;
  private turn = 0;
  private reads = 0;
  private changes = 0;
  private shown = false;
  private readonly listeners = new Set<() => void>();
  /** The gaps whose card still draws a row to decide: a decided one leaves with the screen's next read. */
  private readonly open = new Set<string>();

  constructor(private readonly deps: FlowDeps) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  version = (): number => this.changes;

  private set(patch: Partial<Pick<Flow, 'rows' | 'after' | 'elsewhere'>>): void {
    Object.assign(this, patch);
    this.changes += 1;
    for (const listener of [...this.listeners]) listener();
  }

  /** The screen is on the page (its message stands, which is always). Returns the way to say it left. */
  onScreen(): () => void {
    this.shown = true;
    return () => {
      this.shown = false;
    };
  }

  /** A card draws the gap as one to decide. Returns the way to say it no longer does. */
  offers(id: string): () => void {
    this.open.add(id);
    return () => {
      this.open.delete(id);
    };
  }

  /** A decided gap's card was drawn. With no decision on this screen yet, the first one, the newest, gets the button. */
  decidedShown(id: string): void {
    if (takenBackAway.delete(id)) queueMicrotask(() => void this.deps.screen.refresh());
    if (this.after !== null) return;
    this.after = id;
    void this.readNext();
  }

  /** The next gap is on this invoice: to its card, never to its button (a press goes on to no decision by itself). */
  async toGap(id: string): Promise<void> {
    const { place, screen } = this.deps;
    this.happened();
    if (!place.hasCard(id)) await screen.refresh();
    if (this.shown) place.land('card', id);
  }

  /** The person acted, or the server answered: what still waits for an earlier one no longer moves the focus. */
  private happened(): number {
    this.undoFrom = null;
    this.turn += 1;
    return this.turn;
  }

  /** The handlers every view of the export gets: an event reaches one of them, whichever is mounted. */
  readonly callbacks: GapCallbacks = {
    onSent: ({ gapId }) => {
      this.attends = gapId;
      this.happened();
      this.set({ elsewhere: null });
      this.leave(() => this.deps.place.land('card', gapId));
    },

    onDecided: ({ gapId, procedure, message }) => {
      const { place, screen } = this.deps;
      screen.say(message);
      if (!place.hasCard(gapId)) return; // the person went on to another invoice; the message came with them
      if (this.attends !== null && this.attends !== gapId) return void screen.refresh();
      this.about = gapId;
      // A gap passed on stays open, with another role: its card has no button to the next one.
      if (procedure === 'escalate') return void this.settle(gapId, 'card', false);
      this.set({ after: gapId, rows: null });
      void this.settle(gapId, 'next', false);
    },

    onFailed: ({ gapId, outcome, message }) => {
      const { place, screen } = this.deps;
      const here = place.hasCard(gapId);
      // The note of these two is an alert: said by itself, unless it is on no page or behind the dialog.
      const saysItself = outcome.kind === 'error' || outcome.kind === 'forbidden';
      if (!saysItself || !here || place.dialogOpen()) screen.say(message);
      if (!here) return;
      this.attends = gapId;
      if (outcome.kind === 'elsewhere') {
        this.set({ after: gapId, rows: null, elsewhere: { id: gapId, text: message } });
        void this.settle(gapId, 'next', false).then(() => this.showNote(gapId));
      } else if (outcome.kind === 'blocked' || outcome.kind === 'forbidden') {
        // Nothing to read again: the page's question is what the note says, and a role is not a figure.
        this.happened();
        place.draw();
        if (place.focusIsFree()) place.land('primary', gapId);
      } else {
        void this.settle(gapId, 'primary').then(() => this.showNote(gapId));
      }
      place.draw();
      place.showNote(gapId);
    },

    onUndone: ({ ids, message }) => {
      const { place, screen } = this.deps;
      const id = ids[0];
      screen.say(message);
      if (id === undefined) return;
      if (place.hasCard(id)) return void this.settle(id, 'primary', true);
      takenBackAway.add(id);
      if (this.after !== null) void this.readNext();
    },

    onUndoExpired: ({ hadFocus }) => {
      const { place, presses } = this.deps;
      presses.ended(place.undoButton(), hadFocus); // still drawn: a late press is on its way there
      if (!hadFocus) return;
      place.draw();
      place.land('next', this.about);
    },

    onAsk: (open, { gapId, why }) => {
      if (open) {
        this.happened();
        this.leave(() => this.deps.place.land('question', gapId));
      } else this.closed(gapId, why, 'pay');
    },

    onSheet: (open, { gapId, why }) => {
      if (open) this.happened();
      else this.closed(gapId, why, 'escalate');
    },
  };

  /** The question or the pass-on sheet closed: back to the button that opened it, when the person closed it. When the
   *  screen did (the gap came with other facts, or left), to the card, once what held the focus is gone. */
  private closed(id: string, why: string, button: Spot): void {
    const { place } = this.deps;
    if (why === 'back') {
      place.draw();
      place.land(button, id);
    } else if (why !== 'decided' && why !== 'replaced') {
      setTimeout(() => this.shown && place.focusIsLost() && place.land('card', id, { scroll: false }), 0);
    }
  }

  /** A press goes on to `land`: at once, or, from inside the whole-screen dialog, as the dialog closes, with the data
   *  at its top (SPEC §4.4). Behind the open dialog nothing takes the focus. */
  private leave(land: () => void): void {
    const { place, screen } = this.deps;
    if (place.dialogOpen()) {
      screen.closeDialog();
      screen.toTop({ focus: land });
    } else {
      place.draw();
      land();
    }
  }

  /**
   * Reads the screen again after the server answered, and gives the focus its place. `offered`: whether the gap's card
   * should then draw it as one to decide; when it is drawn otherwise, an older render of the page came in between and
   * replaced the read (`Screen.refresh`), so it is asked for once more.
   */
  private async settle(id: string, to: Spot, offered?: boolean): Promise<void> {
    const { place, screen } = this.deps;
    const turn = this.happened();
    const drawn = screen.refresh();
    const next = to === 'next' ? this.readNext() : null;
    await drawn;
    if (offered !== undefined && this.shown && place.hasCard(id) && this.open.has(id) !== offered) await screen.refresh();
    if (next) {
      // The card was drawn anew: it holds the focus while the queue is still read.
      this.arrive(turn, 'card', id);
      await Promise.race([next, pause(NEXT_GAP_WAIT_MS)]);
    }
    this.arrive(turn, to, id);
  }

  /** The focus goes on to `to` when nothing happened since `turn` and it is nobody's; the page goes with it only for a
   *  person who did nothing since their press. */
  private arrive(turn: number, to: Spot, id: string): void {
    const { place, presses } = this.deps;
    if (!this.shown || turn !== this.turn) return;
    place.draw();
    const scroll = presses.undisturbed;
    if (scroll ? place.focusIsFree() : place.focusIsLost()) place.land(to, id, { scroll });
  }

  private showNote(id: string): void {
    if (this.shown) this.deps.place.showNote(id);
  }

  /** Reads the queue for the next gap. A moment after the screen's own read: calls made together travel as one
   *  request, and the card would wait for the whole queue. The last read asked for is the one that counts. */
  private async readNext(): Promise<void> {
    const read = ++this.reads;
    await pause(0);
    let rows: readonly QueueRow[] | null;
    try {
      rows = await this.deps.readQueue();
    } catch {
      rows = null; // no button: the list and the desk still say what waits
    }
    if (read === this.reads) this.set({ rows });
  }

  /** "בטלו" is taken: nothing holds the focus until the answer, and the card does. */
  parkUndo(id: string | null): void {
    if (this.deps.place.focusIsLost()) this.deps.place.land('card', id, { scroll: false });
  }

  /**
   * Tab and the message (SPEC §4.5): from where a decision left the focus (the button to the next gap, else the card of
   * the gap the message is `about`) the next stop is "בטלו", and Tab from there goes on from the same place, since the
   * message stands at the far end of the page. Reached by its own way, "בטלו" is a stop like any other.
   */
  onTab(e: TabPress, undo: HTMLElement | null, about: string | null): void {
    if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !undo) return;
    const active = document.activeElement;
    const from = this.undoFrom;
    if (active === undo) {
      this.undoFrom = null;
      if (!from?.isConnected) return;
      // Forward, the browser's own Tab goes on from there; back, that place is the stop.
      if (e.shiftKey) e.preventDefault();
      from.focus({ preventScroll: !e.shiftKey });
    } else if (!e.shiftKey && active instanceof HTMLElement && active === this.deps.place.restOf(about)) {
      e.preventDefault();
      this.undoFrom = active;
      undo.focus({ preventScroll: true });
    }
  }

  /** The focus left "בטלו" by another way. */
  leftUndo(): void {
    this.undoFrom = null;
  }
}
