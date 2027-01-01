/** What the cards need of `approvals.queueSummary`. */
export interface QueueLike {
  count: number;
  blockers: number;
  toDecide: { amountIls: number };
}

export interface ActNowCard {
  key: 'awaiting' | 'claim';
  /** null = the read failed and the card says so; undefined = nothing to ask back, so no sum. */
  agorot: number | null | undefined;
  /** How many rows wait; null on a card without a count. */
  count: number | null;
  blocking: boolean;
}

/** Something waits for this person's decision, so the page's one filled button is [להחלטה]. */
export const waitsForDecision = (queue: QueueLike | null): boolean => (queue?.count ?? 0) > 0;

/**
 * "What to do now" with a supplier, the bigger ₪ first.
 *
 * What waits for a decision is every row the approvals page lists for this person, as on the home
 * screen: an invoice that came without an order holds the payment too, and has no ₪ to ask back, so
 * its card shows the count without a sum. A read that failed keeps its card and says so there: with
 * no card the page would tell a person that nothing waits.
 *
 * `letter` = the ₪ of the credit request to send; null = not read; undefined = not on this plan.
 */
export function actNowCards(queue: QueueLike | null, letter: number | null | undefined): ActNowCard[] {
  const cards: ActNowCard[] = [];
  if (!queue) {
    cards.push({ key: 'awaiting', agorot: null, count: null, blocking: false });
  } else if (waitsForDecision(queue)) {
    const agorot = Math.round(queue.toDecide.amountIls * 100);
    cards.push({ key: 'awaiting', agorot: agorot > 0 ? agorot : undefined, count: queue.count, blocking: queue.blockers > 0 });
  }
  // The credit-request letter's ₪ (the claims page's own model), never the open leak, which would
  // count the lines still awaiting a decision twice.
  if (letter === null || (letter !== undefined && letter > 0)) {
    cards.push({ key: 'claim', agorot: letter, count: null, blocking: false });
  }
  return cards.sort((a, b) => (b.agorot ?? 0) - (a.agorot ?? 0));
}
