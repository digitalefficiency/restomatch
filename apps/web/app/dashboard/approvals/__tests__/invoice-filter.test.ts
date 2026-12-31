import { describe, expect, it } from 'vitest';
import { FILTER_KEYS } from '../filter-href';
import { handoffDue } from '../invoice-filter';

/** INV-04 slice 2 review: the chip hands focus over after its own clear only (SPEC §5.5; focus never on body, never
 *  pulled away from a control the person moved to). */
describe('handoffDue: the focus handoff answers its own clear', () => {
  const at = 1_000_000;

  it('the chip\'s clear rendered: `invoice` has left the address (`sel`, the view keys and `d` stay)', () => {
    expect(handoffDue({ drop: ['invoice'], at }, '?sel=g-2&type=PRICE_HIGHER&d=compact', at + 800)).toBe(true);
    expect(handoffDue({ drop: ['invoice'], at }, '', at + 800)).toBe(true);
  });

  it('a navigation that superseded the clear and kept `invoice` (a toolbar filter) hands nothing over', () => {
    expect(handoffDue({ drop: ['invoice'], at }, '?invoice=a1b2&type=PRICE_HIGHER', at + 800)).toBe(false);
  });

  it('the empty state\'s clear of every filter: due only once none is left', () => {
    expect(handoffDue({ drop: FILTER_KEYS, at }, '?sel=g-2&d=compact', at + 800)).toBe(true);
    expect(handoffDue({ drop: FILTER_KEYS, at }, '?sev=block', at + 800)).toBe(false);
  });

  it('nothing asked, or asked more than 10 s ago (a lost request), hands nothing over', () => {
    expect(handoffDue(null, '', at)).toBe(false);
    expect(handoffDue({ drop: ['invoice'], at }, '', at + 10_001)).toBe(false);
    expect(handoffDue({ drop: ['invoice'], at }, '', at + 10_000)).toBe(true);
  });
});
