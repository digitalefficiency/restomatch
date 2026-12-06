import { describe, expect, it } from 'vitest';
import { FILTER_KEYS, hrefWithout } from '../filter-href';

/** INV-04 slice 2 (SPEC §5.5): the invoice filter clears in one press; the empty state's way out clears every filter. */
describe('the desk\'s clear addresses', () => {
  const sp = { invoice: 'a1b2', sel: 'g-1', type: 'PRICE_HIGHER,QTY_OVER', sev: 'block', d: 'compact' };

  it('the chip drops `invoice` alone: `sel`, the view filters and the density stay, in their order', () => {
    expect(hrefWithout(sp, ['invoice'])).toBe('/dashboard/approvals?sel=g-1&type=PRICE_HIGHER%2CQTY_OVER&sev=block&d=compact');
  });

  it('the empty state drops every filter (the invoice and the view filters), never `sel` or `d`', () => {
    expect(hrefWithout(sp, FILTER_KEYS)).toBe('/dashboard/approvals?sel=g-1&d=compact');
    expect(FILTER_KEYS).toEqual(['invoice', 'sup', 'cat', 'type', 'sev', 'st']);
  });

  it('nothing left: the bare path; repeated and missing values', () => {
    expect(hrefWithout({ invoice: 'a1b2' }, ['invoice'])).toBe('/dashboard/approvals');
    expect(hrefWithout({ x: ['1', '2'], y: undefined }, [])).toBe('/dashboard/approvals?x=1&x=2');
    expect(hrefWithout({ sel: 'g 1' }, [], '/dashboard/x')).toBe('/dashboard/x?sel=g+1');
  });
});
