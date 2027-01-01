import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { classesOf, lostSpaces, markupOf, nothing, onPaper, parse, piece, pieces, propsOf, tagged, textIn, withAttr, wordsIn } from './markup';
import type { Locale } from '@/lib/i18n/config';
import { columnsShown, registerColumns } from '../columns';
import { NO_SUPPLIER, type SupplierOption } from '../filter';
import { ListBar, type ListBarProps } from '../list-bar';
import type { MoreLists } from '../other-views';
import { context } from './make-row';

/**
 * INV-02 · the bar under the cards as it is drawn (SPEC §3.5, §3.8): what it counts, the two lists that are not a
 * place, the table's menus and the supplier filter, and which of them go in a month with no invoice or beside an
 * open summary.
 */

/* ── Drawing ──────────────────────────────────────────────────────────────────────────────────── */

const SUPPLIERS: SupplierOption[] = [
  { id: 'supplier-a', name: 'ספק א' },
  { id: 'supplier-b', name: 'Supplier B' },
  { id: NO_SUPPLIER, name: null },
];
const NO_INVOICE = { desk: null, phone: null };
const NO_LIST: MoreLists = { lines: 0, intake: null };

const barProps = (over: Partial<ListBarProps> = {}): ListBarProps => ({
  count: { desk: 'כל 37 החשבוניות של החודש', phone: 'מוצגות 8 מתוך 37' },
  view: null,
  onView: nothing,
  more: { lines: 3, intake: { count: 2 } },
  summaryOpen: false,
  columns: registerColumns(context()),
  columnsShown: columnsShown(null),
  onColumns: nothing,
  density: 'default',
  onDensity: nothing,
  onExport: nothing,
  suppliers: SUPPLIERS,
  supplier: null,
  onSupplier: nothing,
  ...over,
});

const bar = (over: Partial<ListBarProps> = {}, locale?: Locale) => markupOf(createElement(ListBar, barProps(over)), locale);

const COUNT = 'data-testid="register-count"';
const SUPPLIER = 'data-testid="register-supplier"';
const GROUP = 'role="group"';
const LINES = 'data-fk="extra-lines"';
const INTAKE = 'data-fk="extra-intake"';
const BACK = 'data-fk="clear-view"';
/** The three menus of the table, closed. */
const menus = (html: string) => pieces(html, 'aria-expanded="false"').map(wordsIn);
const hairlines = (html: string) => pieces(html, 'aria-hidden="true"').filter((el) => el.startsWith('<span') && el.includes('border-line-rule'));

/** The props of one control of the bar, by its hook. */
const propsIn = (over: Partial<ListBarProps>, name: string, value: string) => propsOf(createElement(ListBar, barProps(over)), name, value);

/* ── The bar ──────────────────────────────────────────────────────────────────────────────────── */

describe('the bar under the cards', () => {
  it('counts what is shown: one line for a desk, one for a phone', () => {
    const [desk = '', phone = '', ...more] = pieces(bar(), COUNT);
    expect([desk, phone].map(wordsIn)).toEqual(['כל 37 החשבוניות של החודש', 'מוצגות 8 מתוך 37']);
    expect(desk).toContain('max-lg:hidden');
    expect(phone).toContain('lg:hidden');
    expect(more).toEqual([]);
  });

  it('stands in the order in which it is read, the supplier filter last', () => {
    const html = bar({ view: 'noAllocation' });
    const parts = [COUNT, BACK, LINES, INTAKE, 'עמודות', 'צפיפות', 'ייצוא', SUPPLIER].map((part) => html.indexOf(part));
    expect(parts).not.toContain(-1);
    expect(parts).toEqual([...parts].sort((a, b) => a - b));
  });

  it('a month with no invoice has nothing to count, to arrange or to filter; the other lists stay', () => {
    const html = bar({ count: NO_INVOICE, suppliers: [] });
    expect(pieces(html, COUNT)).toEqual([]);
    expect(menus(html)).toEqual([]);
    expect(html).not.toContain('<select');
    expect(wordsIn(piece(html, GROUP))).toBe('להשלמת שורות 3 נכנסות 2');
    expect(hairlines(html)).toEqual([]);
  });

  it('with nothing to say it is not there', () => {
    expect(bar({ count: NO_INVOICE, more: NO_LIST, suppliers: [] })).toBe('');
  });

  it('beside an open summary the menus make room; the count, the lists and the supplier stay', () => {
    expect(menus(bar())).toEqual(['עמודות', 'צפיפות', 'ייצוא']);
    const html = bar({ summaryOpen: true });
    expect(menus(html)).toEqual([]);
    expect(pieces(html, COUNT)).toHaveLength(2);
    expect(pieces(html, LINES)).toHaveLength(1);
    expect(pieces(html, SUPPLIER)).toHaveLength(1);
  });

  it('a tablet, whose rows are those of a phone, keeps the file: it has no columns to choose and no density', () => {
    const drawn = parse(bar());
    /** The widths under which a menu is not drawn, from the elements around its button. */
    const hiddenBelow = (words: string) => {
      const around = withAttr(drawn, 'class').filter((el) => tagged(el, 'button').some((button) => textIn(button).trim() === words));
      return ['max-md:hidden', 'max-lg:hidden'].filter((name) => around.some((el) => classesOf(el).includes(name)));
    };
    expect(['עמודות', 'צפיפות', 'ייצוא'].map((words) => [words, hiddenBelow(words).at(-1)])).toEqual([
      ['עמודות', 'max-lg:hidden'],
      ['צפיפות', 'max-lg:hidden'],
      ['ייצוא', 'max-md:hidden'],
    ]);
    // Narrow with a mouse: the base layer makes a button 44 px high for a finger only.
    expect(withAttr(drawn, 'class').filter((el) => classesOf(el).includes('max-lg:[&>div>button]:min-h-11')).map((el) => textIn(el).trim())).toEqual(['ייצוא']);
  });

  it.each(['he', 'en'] as const)('loses no space between two texts (%s)', (locale) => {
    expect(lostSpaces(createElement(ListBar, barProps({ view: 'noAllocation' })), locale)).toEqual([]);
  });

  it('speaks English, and leaves a supplier’s name as it is', () => {
    const html = bar({ view: 'noAllocation', count: { desk: 'All 37 invoices of the month', phone: 'Showing 8 of 37' } }, 'en');
    expect(piece(html, GROUP)).toContain('aria-label="More lists"');
    expect(wordsIn(piece(html, GROUP))).toBe('Lines to complete 3 Incoming 2');
    expect(menus(html)).toEqual(['Columns', 'Density', 'Export']);
    expect(piece(html, SUPPLIER)).toContain('aria-label="Filter by supplier"');
    expect(wordsIn(html).match(/[א-ת].*[א-ת]/g)).toEqual(['ספק א']);
  });
});

/* ── An old address ───────────────────────────────────────────────────────────────────────────── */

describe('?view=noAllocation, which has no card', () => {
  it.each([
    ['', {}],
    [', also in a month with no invoice', { count: NO_INVOICE, more: NO_LIST, suppliers: [] }],
  ])('has its name and the way back%s', (_when, over) => {
    const html = bar({ view: 'noAllocation', ...over });
    expect(html).toContain('ללא מספר הקצאה');
    expect(wordsIn(piece(html, BACK))).toBe('לכל חשבוניות החודש');
  });

  it('goes back to the whole month', () => {
    const onView = vi.fn();
    propsIn({ view: 'noAllocation', onView }, 'data-fk', 'clear-view').onClick?.();
    expect(onView.mock.calls).toEqual([[null]]);
  });

  it.each([null, 'ok', 'review'] as const)('is not named under %s', (view) => {
    expect(pieces(bar({ view }), BACK)).toEqual([]);
    expect(bar({ view })).not.toContain('ללא מספר הקצאה');
  });
});

/* ── The lists that are not a place ───────────────────────────────────────────────────────────── */

describe('"להשלמת שורות" and "נכנסות"', () => {
  it.each<[string, MoreLists, string[]]>([
    ['each says how many it holds', { lines: 3, intake: { count: 2 } }, ['להשלמת שורות 3', 'נכנסות 2']],
    ['a number that could not be read is left out', { lines: null, intake: { count: null } }, ['להשלמת שורות', 'נכנסות']],
    // Its page says that documents came in and wait: the zero says that none did.
    ['nothing to complete: that list goes, and an empty inbox says 0', { lines: 0, intake: { count: 0 } }, ['נכנסות 0']],
    ['no channel brings documents in: the inbox is not offered', { lines: 3, intake: null }, ['להשלמת שורות 3']],
  ])('%s', (_what, more, buttons) => {
    const html = bar({ more });
    expect(pieces(piece(html, GROUP), 'type="button"').map(wordsIn)).toEqual(buttons);
    expect(hairlines(html)).toHaveLength(1);
  });

  it('neither to offer: no group, and no line before it', () => {
    const html = bar({ more: NO_LIST });
    expect(pieces(html, GROUP)).toEqual([]);
    expect(hairlines(html)).toEqual([]);
    expect(pieces(html, COUNT)).toHaveLength(2);
  });

  it('are buttons of this screen, none pressed here: no link leaves for the inbox', () => {
    const html = bar();
    expect(html).not.toContain('<a ');
    expect(pieces(piece(html, GROUP), 'aria-pressed="false"')).toHaveLength(2);
  });

  it.each(['lines', 'intake'] as const)('a press opens ?view=%s', (list) => {
    const onView = vi.fn();
    propsIn({ onView }, 'data-fk', `extra-${list}`).onClick?.();
    expect(onView.mock.calls).toEqual([[list]]);
  });
});

/* ── The supplier filter ──────────────────────────────────────────────────────────────────────── */

describe('the supplier filter', () => {
  const options = (html: string) =>
    [...piece(html, SUPPLIER).matchAll(/<option value="([^"]*)"([^<>]*)>([^<>]*)</g)].map(([, value, attrs = '', text]) => ({
      value,
      text,
      hebrew: attrs.includes('lang="he"'),
      chosen: attrs.includes('selected'),
    }));

  it('offers all of them, then each of the month, then the invoices whose supplier is not known', () => {
    expect(piece(bar(), SUPPLIER)).toContain('aria-label="סינון לפי ספק"');
    expect(options(bar()).map(({ value, text }) => [value, text])).toEqual([
      ['', 'כל הספקים'],
      ['supplier-a', 'ספק א'],
      ['supplier-b', 'Supplier B'],
      [NO_SUPPLIER, 'ספק לא זוהה'],
    ]);
  });

  it('a Hebrew name says its language, and stays at the start of the field in English', () => {
    const html = bar({}, 'en');
    expect(options(html).map(({ text, hebrew }) => [text, hebrew])).toEqual([
      ['All suppliers', false],
      ['ספק א', true],
      ['Supplier B', false],
      ['Supplier not recognised', false],
    ]);
    // A `dir` on the option would move the name to the other side of the closed field.
    expect(piece(html, SUPPLIER)).not.toContain('dir=');
  });

  it('shows the supplier in force', () => {
    expect(options(bar()).filter((o) => o.chosen).map((o) => o.value)).toEqual(['']);
    expect(options(bar({ supplier: SUPPLIERS[1] })).filter((o) => o.chosen).map((o) => o.value)).toEqual(['supplier-b']);
  });

  it('hands over the supplier that was picked, or none for all of them', () => {
    const onSupplier = vi.fn();
    const { onChange } = propsIn({ onSupplier }, 'data-testid', 'register-supplier');
    for (const value of ['supplier-b', NO_SUPPLIER, '']) onChange?.({ target: { value } });
    expect(onSupplier.mock.calls).toEqual([[SUPPLIERS[1]], [SUPPLIERS[2]], [null]]);
  });

  it('is printed only when it is on: it says which rows these are', () => {
    const printed = (supplier: SupplierOption | null) => tagged(onPaper(parse(bar({ supplier }))), 'select').length;
    expect([null, ...SUPPLIERS].map(printed)).toEqual([0, 1, 1, 1]);
  });

  it('has one arrow, its own', () => {
    const html = bar();
    expect(piece(html, SUPPLIER)).toContain('appearance-none');
    expect(pieces(html.slice(html.indexOf('</select>')), 'aria-hidden="true"')).toHaveLength(1);
  });
});
