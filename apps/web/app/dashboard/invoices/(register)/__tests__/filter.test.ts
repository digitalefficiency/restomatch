import { describe, expect, it } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import {
  countLine,
  filterRows,
  isFiltering,
  matchesQuery,
  NO_SUPPLIER,
  supplierOptions,
  type CountLineInput,
} from '../filter';
import { makeRow } from './make-row';

/** INV-02 · the free search, the supplier filter and the line that counts what is shown (SPEC §3.5). */

describe('the search', () => {
  const row = { supplierName: 'ספק לחמים בע״מ', invoiceNumber: 'AB-2045' };

  it.each<[string, string]>([
    ['the start of the supplier’s name', 'ספק'],
    ['the middle of a word of it', 'חמי'],
    ['a word whose final letter is a regular one inside the name', 'לחם'],
    ['an abbreviation typed with no gershayim', 'בעמ'],
    ['an abbreviation typed with a straight quote', 'בע"מ'],
    ['part of the invoice number', '204'],
    ['the whole number, with its dash', 'AB-2045'],
    ['the number in small letters and with no dash', 'ab2045'],
    ['the number with a space for its dash', 'ab 2045'],
    ['words with spaces around them', '  לחמים  '],
  ])('finds %s', (_what, query) => {
    expect(matchesQuery(row, query)).toBe(true);
  });

  it.each<[string, string]>([
    ['another supplier', 'ספק ב'],
    ['another number', 'AB-2046'],
    ['the digits in another order', '5402'],
  ])('does not find %s', (_what, query) => {
    expect(matchesQuery(row, query)).toBe(false);
  });

  it('finds a number that has no dash when a dash was typed', () => {
    expect(matchesQuery({ supplierName: 'ספק א', invoiceNumber: 'AB2045' }, 'AB-2045')).toBe(true);
  });

  it.each(['ציפס', 'צ׳יפס', "צ'יפס"])('finds a name with a geresh typed as %s', (query) => {
    expect(matchesQuery({ supplierName: 'ספק צ׳יפס', invoiceNumber: 'T-1001' }, query)).toBe(true);
  });

  it('never finds an invoice whose supplier and number were not read', () => {
    expect(matchesQuery({ supplierName: null, invoiceNumber: null }, 'ספק')).toBe(false);
  });

  it.each<[string, string]>([
    ['nothing', ''],
    ['spaces', '   '],
    ['a non-breaking space', '\u00A0'],
    ['a quote with no letter yet', '"'],
  ])('%s is no query: every invoice stays, an unread one too', (_what, query) => {
    expect(matchesQuery(row, query)).toBe(true);
    expect(matchesQuery({ supplierName: null, invoiceNumber: null }, query)).toBe(true);
    expect(isFiltering({ query, supplier: null })).toBe(false);
  });

  it('typed words filter the list', () => {
    expect(isFiltering({ query: 'ספק', supplier: null })).toBe(true);
  });
});

describe('the supplier filter', () => {
  it('lists the suppliers in Hebrew order, with the unknown supplier last', () => {
    const rows = [
      makeRow({ supplierId: null, supplierName: null }),
      makeRow({ supplierId: 'supplier-latin', supplierName: 'Alpha' }),
      makeRow({ supplierId: 'supplier-c', supplierName: 'ספק ג' }),
      makeRow({ supplierId: 'supplier-a', supplierName: 'ספק א' }),
      makeRow({ supplierId: 'supplier-b', supplierName: 'ספק ב' }),
    ];
    expect(supplierOptions(rows, 'he')).toEqual([
      { id: 'supplier-a', name: 'ספק א' },
      { id: 'supplier-b', name: 'ספק ב' },
      { id: 'supplier-c', name: 'ספק ג' },
      { id: 'supplier-latin', name: 'Alpha' },
      { id: NO_SUPPLIER, name: null },
    ]);
  });

  it('puts names that differ by a number in the order of the number', () => {
    const rows = [10, 2, 1].map((n) => makeRow({ supplierId: `supplier-${n}`, supplierName: `ספק ${n}` }));
    expect(supplierOptions(rows, 'he').map((o) => o.name)).toEqual(['ספק 1', 'ספק 2', 'ספק 10']);
  });

  it('names each supplier once, however many invoices it has', () => {
    const rows = [
      makeRow({ supplierId: 'supplier-a', supplierName: 'ספק א' }),
      makeRow({ supplierId: null, supplierName: null }),
      makeRow({ supplierId: 'supplier-a', supplierName: 'ספק א' }),
      makeRow({ supplierId: null, supplierName: null }),
    ];
    expect(supplierOptions(rows, 'he').map((o) => o.name)).toEqual(['ספק א', null]);
  });

  it('has no option in an empty month', () => {
    expect(supplierOptions([], 'he')).toEqual([]);
  });

  it('a supplier with a name and no id is an option of its own, and it finds that supplier’s invoices', () => {
    const named = makeRow({ supplierId: null, supplierName: 'ספק ד' });
    const otherName = makeRow({ supplierId: null, supplierName: 'ספק ה' });
    const unknown = makeRow({ supplierId: null, supplierName: null });
    const rows = [unknown, otherName, named];

    const options = supplierOptions(rows, 'he');
    expect(options.map((o) => o.name)).toEqual(['ספק ד', 'ספק ה', null]);
    expect(filterRows(rows, { query: '', supplier: options[0]?.id ?? null })).toEqual([named]);
  });

  it('the unknown supplier finds only the invoices whose supplier was not identified', () => {
    const unknown = makeRow({ supplierId: null, supplierName: null });
    const rows = [makeRow(), unknown, makeRow({ supplierId: null, supplierName: 'ספק ד' })];
    expect(filterRows(rows, { query: '', supplier: NO_SUPPLIER })).toEqual([unknown]);
  });

  it('a picked supplier filters the list with no words typed', () => {
    expect(isFiltering({ query: '', supplier: 'supplier-a' })).toBe(true);
  });
});

describe('the search and the supplier together', () => {
  const a1 = makeRow({ id: 'a1', invoiceNumber: 'T-1001', supplierId: 'supplier-a', supplierName: 'ספק א' });
  const a2 = makeRow({ id: 'a2', invoiceNumber: 'T-2002', supplierId: 'supplier-a', supplierName: 'ספק א' });
  const b1 = makeRow({ id: 'b1', invoiceNumber: 'T-1003', supplierId: 'supplier-b', supplierName: 'ספק ב' });
  const rows = [b1, a2, a1];
  const idsOf = (query: string, supplier: string | null) => filterRows(rows, { query, supplier }).map((r) => r.id);

  it('keep only the invoices that match both', () => {
    expect(idsOf('100', 'supplier-a')).toEqual(['a1']);
  });

  it('each one works alone, and the rows keep their order', () => {
    expect(idsOf('100', null)).toEqual(['b1', 'a1']);
    expect(idsOf('', 'supplier-a')).toEqual(['a2', 'a1']);
  });

  it('find nothing when no invoice matches both', () => {
    expect(idsOf('1003', 'supplier-a')).toEqual([]);
  });

  it('keep the whole list when neither is set', () => {
    expect(idsOf(' ', null)).toEqual(['b1', 'a2', 'a1']);
  });
});

describe('the count line', () => {
  /** "Showing N of M" is said in several cases, so its words stand once here. */
  const SHOWN: Record<Locale, (count: number, total: number) => string> = {
    he: (count, total) => `מוצגות ${count} מתוך ${total}`,
    en: (count, total) => `Showing ${count} of ${total}`,
  };

  it.each<[string, CountLineInput, string, string]>([
    [
      'the whole month: all its invoices',
      { shown: 37, total: 37, whole: true },
      'כל 37 החשבוניות של החודש',
      'All 37 invoices of the month',
    ],
    [
      'the whole month with one invoice: the singular',
      { shown: 1, total: 1, whole: true },
      'חשבונית אחת החודש',
      '1 invoice in the month',
    ],
    [
      'the whole month with two invoices',
      { shown: 2, total: 2, whole: true },
      'שתי החשבוניות של החודש',
      'Both invoices of the month',
    ],
    [
      'a place or a filter: how many of the month’s',
      { shown: 5, total: 37, whole: false },
      SHOWN.he(5, 37),
      SHOWN.en(5, 37),
    ],
    [
      'a place or a filter that leaves one: the singular',
      { shown: 1, total: 37, whole: false },
      'מוצגת חשבונית אחת מתוך 37',
      'Showing 1 invoice of 37',
    ],
    [
      'a filter that leaves every invoice of the month still counts them as a part',
      { shown: 37, total: 37, whole: false },
      SHOWN.he(37, 37),
      SHOWN.en(37, 37),
    ],
    [
      'a phone, the whole month: the first eight of all',
      { shown: 37, total: 37, whole: true, phoneRows: 8 },
      SHOWN.he(8, 37),
      SHOWN.en(8, 37),
    ],
    [
      'a phone with a filter: the first eight of those that match',
      { shown: 12, total: 37, whole: false, phoneRows: 8 },
      'מוצגות 8 מתוך 12 שמתאימות',
      'Showing 8 of 12 that match',
    ],
    [
      'a phone that already shows all that match: the same line as at a desk',
      { shown: 12, total: 37, whole: false, phoneRows: null },
      SHOWN.he(12, 37),
      SHOWN.en(12, 37),
    ],
  ])('%s', (_rule, input, he, en) => {
    expect(countLine(input, 'he')).toBe(he);
    expect(countLine(input, 'en')).toBe(en);
  });

  it.each(['he', 'en'] as const)('a month with no invoice counts nothing: %s', (locale) => {
    expect(countLine({ shown: 0, total: 0, whole: true }, locale)).toBeNull();
    expect(countLine({ shown: 0, total: 0, whole: false, phoneRows: 8 }, locale)).toBeNull();
  });

  it('a filter that finds none of the month says so in numbers', () => {
    expect(countLine({ shown: 0, total: 37, whole: false }, 'he')).toBe(SHOWN.he(0, 37));
  });

  it('exactly eight rows on a phone are all of them, nine are not', () => {
    expect(countLine({ shown: 8, total: 37, whole: false, phoneRows: 8 }, 'he')).toBe(SHOWN.he(8, 37));
    expect(countLine({ shown: 9, total: 37, whole: false, phoneRows: 8 }, 'he')).toContain('8 מתוך 9 ');
  });

  it('a phone with eight invoices in the whole month says they are all of them', () => {
    expect(countLine({ shown: 8, total: 8, whole: true, phoneRows: 8 }, 'he')).toContain('כל 8 ');
  });
});
