// UNSLOP-06 · item 14: what waits for a decision decides the page's card, its red pill and its one filled button.
import { describe, expect, it } from 'vitest';
import { actNowCards, waitsForDecision, type QueueLike } from '../[id]/act-now';

const queue = (count: number, blockers: number, amountIls: number): QueueLike => ({ count, blockers, toDecide: { amountIls } });
const calm = queue(0, 0, 0);

describe('actNowCards', () => {
  it('rows with ₪ to ask back: the sum, the count, and the pill when one of them holds the payment', () => {
    expect(actNowCards(queue(3, 1, 231.32), 0)).toEqual([{ key: 'awaiting', agorot: 23132, count: 3, blocking: true }]);
    expect(actNowCards(queue(2, 0, 73.14), 0)).toEqual([{ key: 'awaiting', agorot: 7314, count: 2, blocking: false }]);
  });

  it('an invoice without an order holds the payment and has nothing to ask back: a card with no sum, never ₪0', () => {
    const q = queue(1, 1, 0);
    expect(actNowCards(q, 0)).toEqual([{ key: 'awaiting', agorot: undefined, count: 1, blocking: true }]);
    expect(waitsForDecision(q)).toBe(true);
  });

  it('nothing waits: no card, so the page says so', () => {
    expect(actNowCards(calm, 0)).toEqual([]);
    expect(actNowCards(calm, undefined)).toEqual([]);
    expect(waitsForDecision(calm)).toBe(false);
  });

  it('a read that failed keeps its card, and says so there', () => {
    expect(actNowCards(null, 0)).toEqual([{ key: 'awaiting', agorot: null, count: null, blocking: false }]);
    expect(actNowCards(calm, null)).toEqual([{ key: 'claim', agorot: null, count: null, blocking: false }]);
    // What is not known can't take the filled button from [הזמנה חדשה].
    expect(waitsForDecision(null)).toBe(false);
  });

  it('the bigger ₪ stands first', () => {
    expect(actNowCards(queue(1, 0, 40), 9000).map((c) => c.key)).toEqual(['claim', 'awaiting']);
    expect(actNowCards(queue(1, 0, 231.32), 9000).map((c) => c.key)).toEqual(['awaiting', 'claim']);
  });
});
