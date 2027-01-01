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
  presses: Pick<Presses, 'undisturbed' | 'byPointer' | 'sent' | 'ended'>;
  /** The open queue of every role (`NEXT_GAP_READ`). */
  readQueue(): Promise<readonly QueueRow[]>;
  /** The gaps this tab holds for settled. */
  settled(): Iterable<string>;
}

/** An undo of the decision about one gap: which (`sentAt`, the clock's time of the decision), until when the server
 *  takes it, and what the desk says when it did not go through and when it did. */
export interface Undo {
  sentAt: number;
  about: string;
  until: number;
  failed: string;
  undone: string;
}

type TabPress = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'defaultPrevented' | 'preventDefault'>;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The button a decision came from. A refusal gives the focus back to it: on the claim, whatever was refused, the next
 *  Enter would make the opposite decision about the same money. */
const CAME_FROM = { approve: 'primary', reject: 'pay', escalate: 'escalate' } as const satisfies Record<string, Spot>;

/** What this tab last made of a gap. The browser may go Back to a copy of its page from before that. */
const made = new Map<string, 'open' | 'decided'>();
/** The undos whose failure was told (by `sentAt`): their message is drawn anew on every screen, and in the dialog. */
const toldFailed = new Set<number>();
/** When this tab last sent a decision, on whichever screen. */
let sentAt = -Infinity;
export const msSinceSent = (): number => performance.now() - sentAt;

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
  /** What this tab held for settled as that read was asked for: about those gaps the rows know better by now. */
  settled: ReadonlySet<string> = new Set();
  /** The decided gap whose card holds the one button to the next gap. */
  after: string | null = null;
  /** The queue is being read after a decision here: the button's place is kept, so what is below the card moves once. */
  looking = false;
  /** This person's press did not count, and the card does not say so by itself: someone else decided first, "בטלו" was
   *  refused after its message had gone, or the gap that was not decided came back under another id. The desk's sentence
   *  stays on the card for this visit (on a card of INV-01's, a gap passed on, it is only heard). */
  note: { id: string; text: string } | null = null;

  /** The last gap decided on this screen: where the focus goes when the message about it ends under it. */
  private about: string | null = null;
  /** The gap the person is at: the last one they pressed anything of. The answer of another one, still on its way, draws
   *  its card and takes neither the page nor the focus. */
  private attends: string | null = null;
  /** The gaps whose decision was called "not saved" because its answer was lost. It may have been saved. */
  private readonly unsure = new Set<string>();
  /** The undos on their way: of which decision (`sentAt`), by gap. */
  private readonly undoing = new Map<string, number>();
  /** The control that sent the focus to "בטלו" (Tab returns to it), or null. */
  private undoFrom: HTMLElement | null = null;
  private turn = 0;
  private reads = 0;
  private changes = 0;
  private shown = false;
  /** The pass-on sheet is open, and what could not be said meanwhile: the page behind it is silent. */
  private sheet = false;
  private unsaid: string | null = null;
  /** The decided gaps of this screen: those of before this visit, then those decided in it, the last one sent at the
   *  end. Its last one's card has the button. */
  private readonly decided: string[] = [];
  private readonly listeners = new Set<() => void>();
  /** The gaps whose card still draws a row to decide, and that row: a decided one leaves with the screen's next read. */
  private readonly open = new Map<string, QueueRow | null>();

  constructor(private readonly deps: FlowDeps) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  version = (): number => this.changes;

  private set(patch: Partial<Pick<Flow, 'rows' | 'settled' | 'after' | 'looking' | 'note'>>): void {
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
    this.compare(id, 'open');
    this.open.set(id, null);
    return () => {
      this.open.delete(id);
    };
  }

  /** The row that card is drawn from: another one with every read that came through. */
  drawnFrom(row: QueueRow): void {
    this.open.set(row.id, row);
  }

  /** A decided gap's card was drawn, with `words` for its result. With no decision on this screen yet, the first one,
   *  the newest, gets the button. */
  decidedShown(id: string, words: string | null): void {
    this.compare(id, 'decided');
    if (this.unsure.delete(id)) {
      if (words !== null) this.say(words);
      if (!this.wentOn(id)) {
        this.decidedLast(id);
        return void this.readNext();
      }
    }
    if (!this.decided.includes(id)) this.decided.unshift(id);
    if (this.after !== null) return;
    this.after = id;
    void this.readNext();
  }

  /** A card drawn otherwise than this tab left the gap: an old copy of the page. The screen reads what is true. */
  private compare(id: string, drawn: 'open' | 'decided'): void {
    if ((made.get(id) ?? drawn) !== drawn) queueMicrotask(() => void this.deps.screen.refresh());
  }

  /** The next gap is on this invoice: to its card, never to its button (a press goes on to no decision by itself). */
  async toGap(id: string): Promise<void> {
    const { place, screen } = this.deps;
    const turn = this.attend(id);
    place.freeFocus();
    if (!place.hasCard(id)) await screen.refresh();
    this.arrive(turn, 'top', id);
    // Decided by someone else meanwhile: from its card the button leads on to another gap.
    if (place.hasCard(id) && !this.open.has(id)) void this.readNext();
  }

  private say(text: string): void {
    if (this.sheet) this.unsaid = text;
    else this.deps.screen.say(text);
  }

  /** The gap was decided last on this screen: its card gets the button to the next one. */
  private decidedLast(id: string, patch: Partial<Pick<Flow, 'note'>> = {}): void {
    this.drop(id);
    this.decided.push(id);
    this.set({ after: id, rows: null, looking: true, ...patch });
  }

  /** The gap is not decided (any more): when its card had the button, the one decided before it gets it. It may be the
   *  next gap itself now, so the queue is asked again. */
  private openAgain(id: string): void {
    this.drop(id);
    if (this.after === id) this.set({ after: this.decided.at(-1) ?? null, rows: null });
    if (this.after !== null) void this.readNext();
  }

  private drop(id: string): void {
    const at = this.decided.indexOf(id);
    if (at >= 0) this.decided.splice(at, 1);
  }

  /** The person pressed something of this gap. */
  attend(id: string): number {
    this.attends = id;
    return this.happened();
  }

  private wentOn = (id: string): boolean => this.attends !== null && this.attends !== id;

  /** The person acted, or the server answered: what still waits for an earlier one no longer moves the focus. */
  private happened(): number {
    this.undoFrom = null;
    this.turn += 1;
    return this.turn;
  }

  /** The handlers every view of the export gets: an event reaches one of them, whichever is mounted. */
  readonly callbacks: GapCallbacks = {
    onSent: ({ gapId }) => {
      sentAt = performance.now();
      this.deps.presses.sent();
      this.unsure.delete(gapId);
      this.undoing.delete(gapId);
      this.attend(gapId);
      this.set({ note: null });
      this.leave(() => this.deps.place.land('card', gapId));
    },

    onDecided: ({ gapId, procedure, message }) => {
      const { place } = this.deps;
      made.set(gapId, 'decided');
      this.say(message);
      if (!place.hasCard(gapId)) return; // the person went on to another invoice; the message came with them
      if (this.wentOn(gapId)) {
        if (procedure !== 'escalate') this.decided.unshift(gapId);
        return void this.readScreen(gapId, false);
      }
      this.about = gapId;
      // A gap passed on stays open, with another role: its card has no button to the next one.
      if (procedure === 'escalate') return void this.settle(gapId, 'card', false);
      this.decidedLast(gapId);
      void this.settle(gapId, 'next', false);
    },

    onFailed: ({ gapId, procedure, outcome, message, result }) => {
      const { place, presses, screen } = this.deps;
      const { kind } = outcome;
      const here = place.hasCard(gapId);
      // The note of these two is an alert: said by itself, unless it is on no page or behind a dialog. The document's own
      // foot has the current gap's.
      const unheard = !here || this.sheet || (place.dialogOpen() && place.currentGap() !== gapId);
      if ((kind !== 'error' && kind !== 'forbidden') || unheard) this.say(message);
      const elsewhere = kind === 'elsewhere';
      if (elsewhere) made.set(gapId, 'decided');
      if (!here) return;
      if (elsewhere) this.decidedLast(gapId, { note: { id: gapId, text: message } });
      if (kind === 'error') this.unsure.add(gapId);
      // Nothing to read again after these two: the page's question is what the note says, and a role is no figure.
      const read = kind !== 'blocked' && kind !== 'forbidden';
      const drawn = () => {
        if (elsewhere) this.passedOnElsewhere(gapId);
      };
      const words = () => {
        this.passedOnAfterAll(gapId, procedure, result);
        return kind === 'error' ? this.keepWords(gapId, message) : gapId;
      };
      // The page and the focus go to the refusal only with a person who did nothing since their press. Somebody who went
      // on (they roll to another gap, open its reasons, type there) keeps their place, or their next press would land on
      // this gap's claim: the words are on the card, and were spoken.
      if (this.wentOn(gapId) || !place.focusIsFree()) {
        if (elsewhere) void this.readNext();
        if (read)
          void screen.refresh().then(() => {
            drawn();
            words();
          });
        return;
      }
      const button = CAME_FROM[procedure];
      const turn = this.attend(gapId);
      place.draw();
      if (!read) this.arrive(turn, button, gapId);
      if (presses.undisturbed) place.showNote(gapId);
      if (!read) return;
      void (elsewhere ? this.settle(gapId, 'next', false, drawn) : this.settle(gapId, button)).then((there) => {
        const id = words();
        if (there) place.showNote(id);
      });
    },

    onUndone: ({ ids, message }) => {
      const id = ids[0];
      this.say(message);
      if (id === undefined) return;
      made.set(id, 'open');
      this.undoing.delete(id);
      this.openAgain(id);
      const here = this.deps.place.hasCard(id);
      // Somebody who went on stays where they are: back here, their next press would land on this gap's claim.
      if (this.wentOn(id)) return void (here && this.readScreen(id, true));
      if (here) void this.settle(id, 'primary', true);
      else this.back(this.happened(), null);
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
        this.attend(gapId);
        this.leave(() => this.deps.place.land('question', gapId));
      } else this.closed(gapId, why, 'pay');
    },

    onSheet: (open, { gapId, why }) => {
      this.sheet = open;
      if (open) return void this.attend(gapId);
      if (this.unsaid !== null) this.deps.screen.say(this.unsaid);
      this.unsaid = null;
      this.closed(gapId, why, 'escalate');
    },
  };

  /** A pass-on whose answer was lost, and the read has the gap with the other role: the card says so, and here it is
   *  spoken (a decision that went through all the same is in `decidedShown`). */
  private passedOnAfterAll(id: string, procedure: string, words: string): void {
    if (procedure !== 'escalate' || !this.unsure.has(id) || !this.shown || !this.deps.place.hasCard(id) || this.open.has(id)) return;
    this.unsure.delete(id);
    this.say(words);
  }

  /** "Someone else decided first", and the read has it open: they passed it on, or took it back since. */
  private passedOnElsewhere(id: string): void {
    if (!this.shown || this.deps.place.isDecided(id)) return;
    made.delete(id);
    this.set({ note: null });
    this.openAgain(id);
  }

  /** "Not saved", and the read has the gap no more: the invoice was matched anew meanwhile, its gaps have other ids, and
   *  the words left with the card. The card that stands there now gets them. Returns the gap whose card has them. */
  private keepWords(id: string, text: string): string {
    const { place } = this.deps;
    if (!this.shown || place.hasCard(id)) return id;
    const now = place.currentGap();
    if (now !== null) this.set({ note: { id: now, text } });
    this.say(text);
    place.draw();
    return now ?? id;
  }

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

  /** Reads the screen again after the server answered. `offered`: whether the gap's card should then draw it as one to
   *  decide; when it is drawn otherwise, an older render of the page came in between and replaced the read
   *  (`Screen.refresh`), so it is asked for once more. */
  private async readScreen(id: string, offered?: boolean): Promise<void> {
    const { place, screen } = this.deps;
    await screen.refresh();
    if (offered !== undefined && this.shown && place.hasCard(id) && this.open.has(id) !== offered) await screen.refresh();
  }

  /** Reads the screen again and gives the focus its place. `then` runs once the read is drawn. */
  private async settle(id: string, to: Spot, offered?: boolean, then?: () => void): Promise<boolean> {
    const turn = this.happened();
    const drawn = this.readScreen(id, offered);
    const next = to === 'next' ? this.readNext() : null;
    await drawn;
    then?.();
    if (!next) return this.arrive(turn, to, id);
    // The card was drawn anew: it holds the focus while the queue is still read.
    const onCard = this.arrive(turn, 'card', id);
    await Promise.race([next, pause(NEXT_GAP_WAIT_MS)]);
    return this.arrive(turn, to, id) || onCard;
  }

  /** The focus goes on to `to` when nothing happened since `turn` and it is nobody's; the page goes with it only for a
   *  person who did nothing since their press. Whether the page did. */
  private arrive(turn: number, to: Spot, id: string | null, scroll = this.deps.presses.undisturbed): boolean {
    const { place } = this.deps;
    if (!this.shown || turn !== this.turn) return false;
    place.draw();
    if (!(scroll ? place.focusIsFree() : place.focusIsLost())) return false;
    place.land(to, id, { scroll });
    return scroll;
  }

  /** The page goes with the focus only for whoever sees the focus; under a pointer it stays where it is. */
  private get seesFocus(): boolean {
    const { presses } = this.deps;
    return presses.undisturbed && !presses.byPointer;
  }

  /** "בטלו" changed nothing on this screen: the card that holds the focus comes into sight. */
  private back(turn: number, id: string | null): void {
    this.arrive(turn, 'top', id, this.seesFocus);
  }

  /** Reads the queue for the next gap. A moment after the screen's own read: calls made together travel as one
   *  request, and the card would wait for the whole queue. The last read asked for is the one that counts. */
  private async readNext(): Promise<void> {
    const read = ++this.reads;
    await pause(0);
    const settled = new Set(this.deps.settled());
    let rows: readonly QueueRow[] | null;
    try {
      rows = await this.deps.readQueue();
    } catch {
      rows = null; // no button: the list and the desk still say what waits
    }
    if (read === this.reads) this.set({ rows, settled, looking: false });
  }

  /** "בטלו" is taken: nothing holds the focus until the answer, and the card does. Its message may end before that, and
   *  from then on the export tells a success only: once the server takes it no longer, the screen reads what is true.
   *  Told again each time the message is drawn anew (the document opens or closes): that is no press. */
  undoSent(undo: Undo): void {
    const { place } = this.deps;
    const { about } = undo;
    if (this.undoing.get(about) === undo.sentAt) return;
    this.undoing.set(about, undo.sentAt);
    this.attend(about);
    if (place.focusIsLost()) place.land('card', about, { scroll: this.seesFocus });
    setTimeout(
      () => {
        if (this.undoing.get(about) === undo.sentAt && this.shown && place.hasCard(about)) this.undoFailed(undo, true);
      },
      undo.until + 1_000 - Date.now(),
    );
  }

  /** "בטלו" was refused, or its answer was lost: the message says so in its place, unless it is gone by now (`late`), and
   *  the screen reads what is true. */
  undoFailed({ sentAt, about, failed, undone }: Undo, late = false): void {
    if (toldFailed.has(sentAt)) return;
    toldFailed.add(sentAt);
    if (!late) this.say(failed);
    const turn = late || this.wentOn(about) ? null : this.happened();
    const before = this.open.get(about);
    void this.deps.screen.refresh().then(() => {
      const now = this.open.get(about);
      // By a row this read brought: when it failed too, the card stands as it did.
      if (now !== undefined && now !== before) {
        // It went through all the same.
        made.set(about, 'open');
        this.openAgain(about);
        this.say(undone);
      } else if (late) {
        this.say(failed);
        this.set({ note: { id: about, text: failed } });
      }
      if (turn !== null) this.back(turn, about);
    });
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
