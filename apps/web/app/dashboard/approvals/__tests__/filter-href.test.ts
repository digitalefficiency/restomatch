import { describe, expect, it } from 'vitest';
import { FILTER_KEYS, clearedHref, filteredTitleKey } from '../filter-href';

/** INV-04 slice 2 (SPEC §5.5): the invoice filter clears in one press; the empty state's way out clears every filter.
 *  Both read the address as the browser has it at the press: the desk moves `sel` with history.replaceState. */
describe('the desk\'s clear addresses', () => {
  const search = '?invoice=a1b2&sel=g-2&type=PRICE_HIGHER%2CQTY_OVER&sev=block&d=compact';

  it('the chip drops `invoice` alone: the `sel` the desk wrote, the view filters and the density stay, in their order', () => {
    expect(clearedHref(search, ['invoice'], '/dashboard/approvals')).toBe(
      '/dashboard/approvals?sel=g-2&type=PRICE_HIGHER%2CQTY_OVER&sev=block&d=compact',
    );
  });

  it('the empty state drops every filter (the invoice and the view filters), never `sel` or `d`', () => {
    expect(clearedHref(search, FILTER_KEYS, '/dashboard/approvals')).toBe('/dashboard/approvals?sel=g-2&d=compact');
    expect(FILTER_KEYS).toEqual(['invoice', 'sup', 'cat', 'type', 'sev', 'st']);
  });

  it('nothing left: the bare path; an empty search; repeated values stay', () => {
    expect(clearedHref('?invoice=a1b2', ['invoice'], '/dashboard/approvals')).toBe('/dashboard/approvals');
    expect(clearedHref('', ['invoice'], '/dashboard/approvals')).toBe('/dashboard/approvals');
    expect(clearedHref('x=1&x=2&invoice=z', ['invoice'], '/p')).toBe('/p?x=1&x=2');
  });
});

describe('filteredTitleKey: the filtered empty state never says "הכול מטופל"', () => {
  it('the invoice alone: its own words; any view filter (with or without the invoice): the filter\'s', () => {
    expect(filteredTitleKey(true, false)).toBe('desk.landingDone');
    expect(filteredTitleKey(true, true)).toBe('desk.emptyFiltered');
    expect(filteredTitleKey(false, true)).toBe('desk.emptyFiltered');
  });
});
