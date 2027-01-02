/**
 * UI-13 · the numbers that count open gaps: the menu's pill, "לטיפולי", the bell and the row of the branch one works in.
 * They go down with a decision and come back with its undo.
 *
 * Who decides says only that a request is on its way (`track`); who shows the numbers says how they are read again
 * (`readWith`, NavBadgesProvider). No number is guessed here:
 *
 *  - They are read again when the server has answered, whatever it answered: a refusal may mean that somebody else
 *    decided meanwhile.
 *  - What was asked before that answer is cancelled first, so an old count never lands after a new one. A number never
 *    goes down, up and down again.
 *  - The reads wait a moment: calls of one moment travel in one request, and its answer waits for the slowest. So they
 *    stay out of the screen's own read of its queue, and decisions in quick succession are read once.
 */
export const READ_AFTER_MS = 40;
/** After this long the numbers are no longer waited for: a screen that holds a place for them lets go of it. */
export const GIVE_UP_MS = 5_000;

export interface CountsReader {
  /** Drop what is being read now: it was asked before the decision. */
  cancel(): Promise<unknown>;
  /** Read the numbers again; settles when they are in, or cannot be read. */
  read(): Promise<unknown>;
}

export interface DecisionCounts {
  /** A decision's or an undo's request, as it is sent. Gives the same promise back. */
  track<T>(request: Promise<T>): Promise<T>;
  /** Who reads the numbers again; returns the way out. */
  readWith(reader: CountsReader): () => void;
  subscribe(listener: () => void): () => void;
  /** A decision is on its way, or the numbers after it are not in yet. */
  pending(): boolean;
  /** Grows with every read after a decision made in this tab: what lands then is one's own doing (the bell). */
  own(): number;
  /** How many requests this tab has sent, and how many of them the server has answered (`useRedrawAfterDecision`). */
  sent(): number;
  answered(): number;
}

export function createDecisionCounts(): DecisionCounts {
  const listeners = new Set<() => void>();
  let reader: CountsReader | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sent = 0;
  let answered = 0;
  let reading = false;
  let told = false;
  let turn = 0;
  let own = 0;

  const pending = () => sent > answered || reading;
  const tell = () => {
    if (told === pending()) return;
    told = pending();
    for (const listener of [...listeners]) listener();
  };

  async function readAgain(from: CountsReader, mine: number) {
    await from.cancel().catch(() => undefined);
    if (mine !== turn) return;
    own += 1;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      from.read().catch(() => undefined),
      new Promise((resolve) => {
        giveUp = setTimeout(resolve, GIVE_UP_MS);
      }),
    ]);
    clearTimeout(giveUp);
    if (mine !== turn) return;
    reading = false;
    tell();
  }

  function settled() {
    answered += 1;
    const from = reader;
    if (from) {
      turn += 1;
      const mine = turn;
      reading = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void readAgain(from, mine), READ_AFTER_MS);
    }
    tell();
  }

  return {
    track(request) {
      sent += 1;
      tell();
      request.then(settled, settled);
      return request;
    },
    readWith(next) {
      reader = next;
      return () => {
        if (reader === next) reader = null;
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pending,
    own: () => own,
    sent: () => sent,
    answered: () => answered,
  };
}

/** This tab's. */
export const decisionCounts = createDecisionCounts();
