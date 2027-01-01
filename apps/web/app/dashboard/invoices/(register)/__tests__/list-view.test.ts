import { describe, expect, it } from 'vitest';
import type { ViewParam } from '@/lib/invoices/places';
import type { GapRole } from '@/lib/invoices/types';
import { listView, monthRows, pageOf, PAGE_SIZE, PHONE_ROWS, type ListViewInput } from '../list-view';
import type { RegisterRow } from '../model';
import { daysAgo, makeOpenRow, makeRow } from './make-row';

/**
 * INV-02 · which rows are on screen (SPEC §3.4 to §3.6): the month in the viewer's order, the view
 * of the address, the search and the supplier, the page, the open summary.
 */

const SUPPLIER_B = { supplierId: 'supplier-b', supplierName: 'ספק ב' };
const NO_NUMBER = { hasAllocation: false, allocationNumber: null };
const WAITING = { tab: 'awaiting', place: 'wait', ...NO_NUMBER } as const;

/** A month sent in no viewer's order; each id says what the row is. */
const SENT: RegisterRow[] = [
  makeRow({ id: 'paid', state: 'paid', tab: 'paid', place: 'paid' }),
  makeRow({ id: 'ok-old', invoiceDate: daysAgo(9), ...SUPPLIER_B, ...NO_NUMBER }),
  makeRow({ id: 'included', invoiceNumber: 'T-9001', state: 'included', tab: 'included', place: null, ...NO_NUMBER }),
  makeRow({ id: 'ok-new', invoiceDate: daysAgo(2) }),
  makeRow({ id: 'alloc', place: 'alloc', allocationRequired: true, allocationMissing: true, ...NO_NUMBER }),
  makeRow({ id: 'dup', state: 'held_duplicate', tab: 'held', place: 'dup' }),
  makeRow({ id: 'wait-link', invoiceDate: daysAgo(6), state: 'awaiting_link', ...WAITING }),
  makeRow({ id: 'wait-reading', invoiceDate: daysAgo(1), state: 'in_ocr', ...WAITING }),
  makeOpenRow({ role: 'manager', mine: false, severity: 'warn', since: daysAgo(20) }, { id: 'manager-warn-20' }),
  makeOpenRow({ role: 'manager', mine: false, severity: 'block', since: daysAgo(3) }, { id: 'manager-block-3' }),
  makeOpenRow({ role: 'owner', severity: 'warn', since: daysAgo(15) }, { id: 'owner-warn-15' }),
  makeOpenRow({ role: 'owner', severity: 'block', since: daysAgo(4) }, { id: 'owner-block-4', ...SUPPLIER_B }),
  makeOpenRow({ role: 'owner', severity: 'block', since: daysAgo(10) }, { id: 'owner-block-10' }),
];

const NO_GAP = ['wait-reading', 'wait-link', 'dup', 'alloc', 'ok-new', 'ok-old', 'paid'];
const OWNERS_ORDER = ['owner-block-10', 'owner-block-4', 'owner-warn-15', 'manager-block-3', 'manager-warn-20', ...NO_GAP];

const idsOf = (rows: readonly RegisterRow[]) => rows.map((r) => r.id);

/** The owner's list of that month, with nothing narrowed unless said otherwise. */
const show = (over: Partial<ListViewInput> = {}) =>
  listView({ month: monthRows(SENT, 'owner'), view: null, filter: { query: '', supplier: null }, sel: null, page: 1, ...over });

/** `count` rows, 'row-1' first; every second one is of supplier B. */
const rowsOf = (count: number): RegisterRow[] =>
  Array.from({ length: count }, (_, i) => makeRow({ id: `row-${i + 1}`, ...(i % 2 === 1 ? SUPPLIER_B : {}) }));

describe('the month’s rows', () => {
  it.each<[GapRole, string[]]>([
    ['owner', OWNERS_ORDER],
    ['manager', ['manager-block-3', 'manager-warn-20', 'owner-block-10', 'owner-block-4', 'owner-warn-15', ...NO_GAP]],
    // With no gap of their own, the others' stand by what they block and then by their age, whoever has them.
    ['bookkeeper', ['owner-block-10', 'owner-block-4', 'manager-block-3', 'manager-warn-20', 'owner-warn-15', ...NO_GAP]],
  ])('stand in the %s’s order: own gaps, the others’, then the places with no gap to decide', (viewer, ids) => {
    expect(idsOf(monthRows(SENT, viewer))).toEqual(ids);
  });

  it('hold no invoice that is included in another one', () => {
    expect(idsOf(monthRows(SENT, 'owner'))).not.toContain('included');
  });
});

describe('the rows of a view', () => {
  it('with no view it is the whole month, in the order of the month', () => {
    expect(idsOf(show().shown)).toEqual(OWNERS_ORDER);
  });

  it.each<[ViewParam, string[]]>([
    ['r-owner', ['owner-block-10', 'owner-block-4', 'owner-warn-15']],
    ['r-manager', ['manager-block-3', 'manager-warn-20']],
    ['r-bookkeeper', []],
    ['wait', ['wait-reading', 'wait-link']],
    ['dup', ['dup']],
    ['alloc', ['alloc']],
    ['ok', ['ok-new', 'ok-old']],
    ['paid', ['paid']],
  ])('the place "%s" shows its own invoices', (view, ids) => {
    expect(idsOf(show({ view }).shown)).toEqual(ids);
  });

  it.each<[ViewParam, string[]]>([
    ['review', ['owner-block-10', 'owner-block-4', 'owner-warn-15', 'manager-block-3', 'manager-warn-20']],
    ['awaiting', ['wait-reading', 'wait-link']],
    ['matched', ['alloc', 'ok-new', 'ok-old']],
    ['held', ['dup']],
    // No place: every invoice with no number, required or not, that is not being read.
    ['noAllocation', ['wait-link', 'alloc', 'ok-old']],
    // Lists of their own, with other rows.
    ['lines', []],
    ['intake', []],
  ])('the old view "%s" shows the invoices it stood for', (view, ids) => {
    expect(idsOf(show({ view }).shown)).toEqual(ids);
  });

  it('a search and a supplier narrow the view, not the month', () => {
    expect(idsOf(show({ filter: { query: '', supplier: 'supplier-b' } }).shown)).toEqual(['owner-block-4', 'ok-old']);
    expect(idsOf(show({ view: 'ok', filter: { query: '', supplier: 'supplier-b' } }).shown)).toEqual(['ok-old']);
  });

  it('a search never finds an invoice that is included in another one', () => {
    expect(show({ filter: { query: 'T-9001', supplier: null } }).shown).toEqual([]);
  });
});

describe('is it the whole month?', () => {
  it.each<[string, Partial<ListViewInput>]>([
    ['with no view, no search and no supplier', {}],
    ['with only spaces in the search', { filter: { query: '  ', supplier: null } }],
  ])('yes %s', (_case, over) => {
    expect(show(over).whole).toBe(true);
  });

  it.each<[string, Partial<ListViewInput>]>([
    ['with a pressed place', { view: 'ok' }],
    ['with an old view', { view: 'review' }],
    ['with a search', { filter: { query: 'ספק', supplier: null } }],
    ['with a supplier', { filter: { query: '', supplier: 'supplier-a' } }],
  ])('no %s', (_case, over) => {
    expect(show(over).whole).toBe(false);
  });
});

describe('the page', () => {
  it('holds fifty rows, and a phone draws eight before it is asked for all', () => {
    expect(PAGE_SIZE).toBe(50);
    expect(PHONE_ROWS).toBe(8);
  });

  it('fifty rows are one page', () => {
    expect(show({ month: rowsOf(50) }).window).toMatchObject({ page: 1, pages: 1, from: 1, to: 50 });
  });

  it('the fifty-first row stands alone on a second page', () => {
    const month = rowsOf(51);
    expect(show({ month }).window).toMatchObject({ page: 1, pages: 2, from: 1, to: 50 });

    const { shown, window } = show({ month, page: 2 });
    expect(window).toMatchObject({ page: 2, pages: 2, from: 51, to: 51 });
    expect(idsOf(shown.slice(window.start, window.end))).toEqual(['row-51']);
  });

  it.each<[string, number, number]>([
    ['zero is the first', 0, 1],
    ['a negative one is the first', -3, 1],
    ['one that is no number is the first', Number.NaN, 1],
    ['one past the end is the last', 99, 3],
  ])('a page out of range is brought into it: %s', (_case, asked, page) => {
    expect(show({ month: rowsOf(120), page: asked }).window).toMatchObject({ page, pages: 3 });
  });

  // From a last page of ten rows ↑ goes to the fiftieth: a page is fifty rows also where fewer stand on it.
  it.each([[0, 1], [49, 1], [50, 2], [59, 2], [100, 3]])('the row at %i is on page %i', (index, page) => {
    expect(pageOf(index)).toBe(page);
  });

  it('the pages are those of the rows that match, not of the month', () => {
    const view = show({ month: rowsOf(120), filter: { query: '', supplier: 'supplier-b' }, page: 3 });
    expect(view.window).toMatchObject({ page: 2, pages: 2, from: 51, to: 60 });
  });
});

describe('the open summary', () => {
  it('none is open when the address names no invoice', () => {
    expect(show().open).toBeNull();
  });

  it('opens on the row the address names', () => {
    expect(show({ sel: 'dup' }).open?.id).toBe('dup');
    expect(show({ view: 'dup', sel: 'dup' }).open?.id).toBe('dup');
  });

  it.each<[string, string, number, number]>([
    ['the first row is on the first page', 'row-1', 3, 1],
    ['the fiftieth is on it too', 'row-50', 2, 1],
    ['the fifty-first is on the second', 'row-51', 1, 2],
  ])('its page wins over the page of the address: %s', (_case, sel, asked, page) => {
    const view = show({ month: rowsOf(120), sel, page: asked });
    expect(view.open?.id).toBe(sel);
    expect(view.window.page).toBe(page);
  });

  it('its page is counted among the rows that match, not in the month', () => {
    // 'row-102' is the 102nd of the month and the 51st of supplier B.
    const view = show({ month: rowsOf(120), filter: { query: '', supplier: 'supplier-b' }, sel: 'row-102' });
    expect(view.open?.id).toBe('row-102');
    expect(view.window).toMatchObject({ page: 2, pages: 2 });
  });

  it.each<[string, Partial<ListViewInput>]>([
    ['is not in the month', { sel: 'row-999' }],
    ['was filtered out', { sel: 'row-1', filter: { query: '', supplier: 'supplier-b' } }],
    ['stands in another place', { sel: 'row-1', view: 'paid' }],
  ])('an invoice that %s opens nothing', (_case, over) => {
    expect(show({ month: rowsOf(120), ...over }).open).toBeNull();
  });

  it('with nothing to open, the page of the address stays', () => {
    expect(show({ month: rowsOf(120), sel: 'row-999', page: 2 }).window.page).toBe(2);
    expect(
      show({ month: rowsOf(120), sel: 'row-1', filter: { query: '', supplier: 'supplier-b' }, page: 2 }).window.page,
    ).toBe(2);
  });

  it('never opens for an invoice that is included in another one', () => {
    expect(show({ sel: 'included' }).open).toBeNull();
  });
});

describe('an empty month', () => {
  it('has no row, no summary and one empty page', () => {
    expect(show({ month: monthRows([], 'owner'), sel: 'row-1', page: 4 })).toEqual({
      shown: [],
      whole: true,
      open: null,
      window: { page: 1, pages: 1, from: 0, to: 0, start: 0, end: 0 },
    });
  });
});
