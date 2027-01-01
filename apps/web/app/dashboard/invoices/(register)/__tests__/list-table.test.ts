import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { classesOf, colouredMoney, ils, inside, lostSpaces, made, markupOf, nothing, one, only, parse, tagged, textIn, tidy, withAttr, type El } from './markup';
import { pageWindow } from '@/lib/components/table/paging';
import type { Locale } from '@/lib/i18n/config';
import type { GapReason } from '@/lib/invoices/types';
import { columnsShown, type ColumnId } from '../columns';
import { listTotals } from '../gaps';
import { ListTable, Pager, ShowAll, type ListTableProps } from '../list-table';
import { PAGE_SIZE, PHONE_ROWS } from '../list-view';
import type { RegisterRow } from '../model';
import { NEVER_PRINTED } from './make-gap';
import { agorot, context, daysAgo, makeDecision, makeOpenRow, makeRow } from './make-row';

/**
 * INV-02 · the invoices table as it is drawn (SPEC §2.3, §2.4, §3.6): what a person reads at a desk and on a phone, what a screen
 * reader is told, and the hooks by which other code finds the rows. The clock is NOW, 31.12.2026.
 */

/* ── What a form shows ────────────────────────────────────────────────────────────────────────── */

/** A phone, or a desk where the table is so many pixels wide: the classes ask for the table's own width, in rem. */
type Form = 'phone' | number;
const DESK = 1200;
const REM = 16;

const DISPLAY = /^(lg:|max-lg:)?(?:\[@container\(min-width:([\d.]+)rem\)\]:)?(hidden|block|inline|inline-flex|flex|grid|table-cell)$/;

/** The display its classes give an element: a class of the form wins over the base, one for the table's width over both. */
function displayOf(el: El, form: Form): string {
  let [rank, display] = [0, ''];
  for (const name of classesOf(el)) {
    const [, side, width, value] = DISPLAY.exec(name) ?? [];
    const applies = (!side || (side === 'lg:') === (form !== 'phone')) && (!width || Number(form) >= Number(width) * REM);
    const at = 1 + Number(!!side) + Number(!!width);
    if (value && applies && at >= rank) [rank, display] = [at, value];
  }
  return display;
}

/** The text of an element in a form, each block on a line of its own. `aloud`: with the words for a screen reader alone. */
function textOf(el: El, form: Form, aloud: boolean, signs = true): string {
  const classes = classesOf(el);
  const display = 'hidden' in el.attrs ? 'hidden' : displayOf(el, form);
  if (display === 'hidden' || (!aloud && classes.includes('sr-only')) || (!signs && el.attrs['data-money'] === 'cur')) return '';
  // The bookkeeper's dense cells drop the ₪ of their figures at a desk.
  const keepsSigns = signs && (form === 'phone' || !classes.includes('lg:[&_[data-money=cur]]:hidden'));
  const text = el.children.map((child) => (typeof child === 'string' ? child : textOf(child, form, aloud, keepsSigns))).join('');
  return display === 'block' || /^(caption|t[rhd]|p|button)$/.test(el.tag) ? `\n${text}\n` : text;
}

/** What a person reads, on one line or block by block; and what a screen reader finds there. */
const seen = (el: El, form: Form = DESK) => tidy(textOf(el, form, false));
const lines = (el: El, form: Form = DESK) => textOf(el, form, false).split('\n').map(tidy).filter(Boolean);
const heard = (el: El, form: Form = DESK) => tidy(textOf(el, form, true));
/** What an element says when a name points at it: also one that is not drawn. */
const named = (el: El) => seen({ ...el, attrs: Object.fromEntries(Object.entries(el.attrs).filter(([name]) => name !== 'hidden')) });
const times = (text: string, part: string) => text.split(part).length - 1;

/* ── Drawing ──────────────────────────────────────────────────────────────────────────────────── */

/** What the screen hands over: every column, no summary open, the first row in the tab order, the totals of these rows. */
function tableProps(over: Partial<ListTableProps>): ListTableProps {
  const rows = over.rows ?? [makeRow()];
  return {
    rows,
    firstIndex: 0,
    totals: listTotals(rows),
    ctx: context(),
    columns: columnsShown(null),
    density: 'default',
    figuresOnly: false,
    openId: null,
    tabStop: rows[0]?.id ?? null,
    phoneAll: false,
    busy: false,
    empty: null,
    onClearFilter: nothing,
    onWholeMonth: nothing,
    onRowClick: nothing,
    onRowFocus: nothing,
    onKeyDown: nothing,
    ...over,
  };
}

function tableMarkup(over: Partial<ListTableProps>): string {
  const props = tableProps(over);
  return markupOf(createElement(ListTable, props), props.ctx.locale);
}
const draw = (over: Partial<ListTableProps> = {}) => parse(tableMarkup(over));

const rowsIn = (table: El) => withAttr(table, 'data-row-id');
const cellOf = (row: RegisterRow, id: ColumnId, over: Partial<ListTableProps> = {}) =>
  only(only(draw({ rows: [row], ...over }), 'data-row-id', row.id), 'data-col', id);

/* ── Rows ─────────────────────────────────────────────────────────────────────────────────────── */

const BILLED_OVER_RECEIVED: GapReason = {
  ruleId: 'severity-block',
  kind: 'billed_over_received',
  blockPricePercent: null,
  bandAgorot: null,
};
const TO_LINK = { state: 'awaiting_link', tab: 'awaiting', place: 'wait' } as const satisfies Partial<RegisterRow>;
/** A possible duplicate: its gap is its own total, incl. VAT. */
const COPY = { state: 'held_duplicate', tab: 'held', gapAgorot: 118_000 } as const satisfies Partial<RegisterRow>;
const NOT_READ = {
  supplierName: null,
  invoiceNumber: null,
  invoiceDate: null,
  totalInclVatAgorot: 0,
} as const satisfies Partial<RegisterRow>;
/** Twenty days after NOW. */
const PAY_BY = { payBy: { date: '2027-01-20', source: 'agreed', late: false } } as const satisfies Partial<RegisterRow>;
const LATE = { payBy: { date: '2026-12-22', source: 'agreed', late: true } } as const satisfies Partial<RegisterRow>;

const open = (gap: Parameters<typeof agorot>[0], over: Partial<RegisterRow> = {}) => makeOpenRow({ openAgorot: agorot(gap) }, over);
const credited = (amountAgorot: number, over: Partial<RegisterRow> = {}) =>
  makeRow({ state: 'claim_open', gapAgorot: amountAgorot, lastDecision: makeDecision({ amountAgorot }), ...over });
const copy = (over: Partial<RegisterRow> = {}) =>
  makeOpenRow({ role: 'bookkeeper', mine: false, openAgorot: agorot({ incl: 118_000 }) }, { ...COPY, ...over });

/** A row of every kind the list can hold; its id says which. `EVERY_CTX` goes with it. */
const EVERY_KIND: readonly RegisterRow[] = [
  makeOpenRow({ reason: BILLED_OVER_RECEIVED }, { id: 'mine', ...PAY_BY }),
  makeOpenRow({ role: 'manager', mine: false, openAgorot: agorot({ vat: 1_700 }) }, { id: 'vat' }),
  open({ excl: 3_000, vat: 1_700 }, { id: 'two-bases' }),
  open({}, { id: 'open-without-amount', state: 'clean', tab: 'matched' }),
  copy({ id: 'copy' }),
  credited(4_000, { id: 'credited' }),
  makeRow({ id: 'decided-before', gapAgorot: 4_000, lastDecision: makeDecision({ amountAgorot: 4_000, at: daysAgo(3), role: null }) }),
  makeRow({ id: 'to-link', ...TO_LINK }),
  makeRow({ id: 'consolidated', ...TO_LINK, consolidated: true }),
  makeRow({ id: 'unread', ...TO_LINK, ...NOT_READ }),
  open({}, { id: 'held-to-link', ...TO_LINK, gapAgorot: 3_000 }),
  makeRow({ id: 'being-read', state: 'in_ocr', tab: 'awaiting', place: 'wait', ...NOT_READ }),
  makeRow({ id: 'clean', supplierName: 'Coca-Cola "IL" Ltd.' }),
  makeRow({ id: 'credit-note', totalInclVatAgorot: -35_400, gapAgorot: -35_400 }),
  makeRow({ id: 'paid', state: 'paid', tab: 'paid', place: 'paid', ...PAY_BY }),
];
const EVERY_CTX = context({ unread: { unread: 'ocr_failed' } });

function kind(id: string): RegisterRow {
  const row = EVERY_KIND.find((r) => r.id === id);
  if (!row) throw new Error(`no row of the kind ${id}`);
  return row;
}

/** Every choice of columns that the menu can make: 64. */
const HIDEABLE: readonly ColumnId[] = ['number', 'date', 'total', 'due', 'status', 'gap'];
const CHOICES = Array.from({ length: 2 ** HIDEABLE.length }, (_, bits) => columnsShown(HIDEABLE.filter((_id, i) => bits & (1 << i))));

describe('the rows', () => {
  const rows = ['c', 'a', 'b'].map((id) => makeRow({ id }));

  it('stand in the order they were given, each with its id and its place among all the rows', () => {
    const drawn = rowsIn(draw({ rows, firstIndex: 50 }));
    expect(drawn.map(({ tag, attrs }) => [tag, attrs['data-row-id'], attrs['data-index'], attrs['data-row']])).toEqual([
      ['tr', 'c', '50', ''],
      ['tr', 'a', '51', ''],
      ['tr', 'b', '52', ''],
    ]);
  });

  it('are all that the body holds: a phone counts its first eight by their place in it', () => {
    const [body] = tagged(draw({ rows }), 'tbody');
    expect(body?.children.map((child) => typeof child !== 'string' && child.attrs['data-row-id'])).toEqual(['c', 'a', 'b']);
  });

  it.each([
    ['wait for "show all"', false, 3],
    ['are drawn once all are asked for', true, 0],
  ])('on a phone alone, the ninth and on %s', (_what, phoneAll, waiting) => {
    const waits = (row: El) =>
      classesOf(row).includes(`[@media_screen_and_(max-width:1023.98px)]:[&:nth-child(n+${PHONE_ROWS + 1})]:hidden`);
    expect(rowsIn(draw({ rows, phoneAll })).filter(waits)).toHaveLength(waiting);
  });

  it.each(['c', 'a', 'b'])('one thing in the whole table is in the tab order, the row it was given: %s', (tabStop) => {
    const table = draw({ rows, tabStop });
    const reached = inside(table).filter(
      (el) => ('tabindex' in el.attrs || el.tag === 'button' || el.tag === 'a') && el.attrs.tabindex !== '-1',
    );
    expect(reached.map((el) => [el.attrs['data-row-id'], el.attrs.tabindex])).toEqual([[tabStop, '0']]);
  });

  it.each<[string, string | null, string[]]>([
    ['the one whose summary is open', 'a', ['a']],
    ['none while no summary is open', null, []],
  ])('the current one is %s; no row claims to be selected or expanded', (_which, openId, current) => {
    const table = draw({ rows, openId, tabStop: 'b' });
    expect(withAttr(table, 'aria-current').map((el) => `${el.attrs['data-row-id']} ${el.attrs['aria-current']}`)).toEqual(
      current.map((id) => `${id} true`),
    );
    const tinted = rowsIn(table).filter((row) => classesOf(row).includes('bg-surface-selected'));
    expect(tinted.map((row) => row.attrs['data-row-id'])).toEqual(current);
    expect(['aria-selected', 'aria-expanded', 'aria-controls'].flatMap((name) => withAttr(table, name))).toEqual([]);
  });

  it.each([
    [true, ['true']],
    [false, []],
  ])('say that another month is on its way: %s', (busy, said) => {
    expect(withAttr(draw({ rows, busy }), 'aria-busy').map((el) => el.attrs['aria-busy'])).toEqual(said);
  });
});

describe('the name of a row, for a screen reader', () => {
  const idsNaming = (row: El) => (row.attrs['aria-labelledby'] ?? '').split(' ');

  it.each<[string, RegisterRow, string[]]>([
    [
      'the supplier, the number, the state and the gap with its VAT basis, which a desk has only in the head',
      open({ excl: 3_870 }, { invoiceNumber: 'T-7' }),
      ['ספק א', 'T-7', 'פער פתוח', `${ils(38.7)} לפני מע״מ`],
    ],
    [
      'a gap on two bases, each with its own',
      open({ excl: 3_000, vat: 1_700 }, { invoiceNumber: 'T-7' }),
      ['ספק א', 'T-7', 'פער פתוח', `${ils(30)} לפני מע״מ · ${ils(17)} מע״מ`],
    ],
    ['no gap when there is none', makeRow({ invoiceNumber: 'T-7' }), ['ספק א', 'T-7', 'תקינה']],
    ['no number when it is missing', copy({ invoiceNumber: null }), ['ספק א', 'כפולה אפשרית', `${ils(1180)} כולל מע״מ`]],
    ['no gap of an invoice that waits', makeRow({ ...TO_LINK, gapAgorot: 3_000, invoiceNumber: 'T-7' }), ['ספק א', 'T-7', 'ממתינה לשיוך']],
    ['that the supplier is not known', makeRow({ ...TO_LINK, ...NOT_READ }), ['ספק לא זוהה', 'ממתינה לשיוך']],
  ])('says, in this order, %s', (_what, row, words) => {
    // The bookkeeper's dense rows drop the ₪ of a figure; its name keeps it.
    for (const figuresOnly of [false, true]) {
      const table = draw({ rows: [row], figuresOnly });
      expect(
        rowsIn(table)
          .flatMap(idsNaming)
          .map((id) => named(only(table, 'id', id))),
      ).toEqual(words);
    }
  });

  it('is made of what the row draws, and no id stands twice, whatever the columns', () => {
    const wrong = CHOICES.flatMap((columns) => {
      const table = draw({ rows: EVERY_KIND, columns, ctx: EVERY_CTX });
      const ids = withAttr(table, 'id').map((el) => el.attrs.id);
      const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
      const misnamed = rowsIn(table).flatMap((row) => {
        const drawn = tagged(row, 'td').filter((cell) => cell.attrs.id && seen(cell) !== '');
        const gap = withAttr(row, 'hidden').map((el) => el.attrs.id);
        const expected = [`${row.attrs['data-row-id']}-s`, ...drawn.map((cell) => cell.attrs.id), ...gap];
        return idsNaming(row).join(' ') === expected.join(' ') && expected.every((id) => ids.includes(id)) ? [] : [expected.join(' ')];
      });
      return [...twice, ...misnamed].map((what) => `${columns.join(' ')}: ${what}`);
    });
    expect(wrong).toEqual([]);
  });
});

describe('the parts of the table', () => {
  it('has a cell for each column in the head, in every row and in the foot, whatever the columns', () => {
    const rows = ['mine', 'copy', 'unread'].map(kind);
    for (const columns of CHOICES) {
      const cells = (tr: El, name: string) =>
        inside(tr)
          .filter((el) => el.tag === 'th' || el.tag === 'td')
          .map((el) => el.attrs[name]);
      const [head, ...others] = tagged(draw({ rows, columns, ctx: EVERY_CTX }), 'tr');
      const foot = others.pop();
      expect(others).toHaveLength(rows.length);
      for (const tr of [head, ...others]) expect(tr && cells(tr, 'data-col'), columns.join(' ')).toEqual(columns);
      // The figures of the foot stand under their own heads.
      const sums = columns.map((id) => (id === 'total' || id === 'gap' ? id : undefined));
      expect(foot && cells(foot, 'data-totals-cell'), `the foot of ${columns.join(' ')}`).toEqual(sums);
    }
  });

  it('says the role of every part: on a phone it is no longer drawn as a table', () => {
    const roles = { table: 'table', thead: 'rowgroup', tbody: 'rowgroup', tfoot: 'rowgroup', tr: 'row', th: 'columnheader', td: 'cell' };
    const table = draw({ rows: EVERY_KIND, ctx: EVERY_CTX });
    for (const [tag, role] of Object.entries(roles)) {
      expect([tag, ...new Set(tagged(table, tag).map((el) => el.attrs.role))]).toEqual([tag, role]);
    }
    expect(new Set(tagged(table, 'th').map((el) => el.attrs.scope))).toEqual(new Set(['col']));
  });

  it.each<[Locale, string]>([
    ['he', 'חשבוניות החודש. Enter על שורה פותח את התקציר שלה.'],
    ['en', 'Invoices of the month. Enter on a row opens its summary.'],
  ])('tells a screen reader, and nobody else, what it is and what Enter does: %s', (locale, words) => {
    const [caption] = tagged(draw({ ctx: context({ locale }) }), 'caption');
    expect(caption && [heard(caption), seen(caption)]).toEqual([words, '']);
  });

  it('draws the focus inside a row, where the next row cannot cover it', () => {
    expect(only(draw(), 'data-focus', 'inset').tag).toBe('tbody');
  });

  it('has over each column its own head; beside an open summary, which gives the rest, the heads of fewer columns', () => {
    const heads = (openId: string | null, width: Form) => tagged(draw({ rows: [makeRow({ id: 'a' })], openId }), 'th').map((th) => seen(th, width));
    const [total, gap] = ['סכום כולל מע״מ', 'פער לפני מע״מ'];
    const all = ['ספק', 'מספר', 'תאריך', total, 'לתשלום עד', 'מצב', 'אצל מי ולמה', gap];
    expect(heads(null, 950)).toEqual(all);
    expect(heads('a', 949)).toEqual(['ספק', 'מספר', '', total, '', 'מצב', 'אצל מי', gap]);
    expect(heads('a', 950), 'with room for all of them').toEqual(all);
  });

  it('gives the VAT basis of a money head a line of its own, until the table has room for one line', () => {
    const heads = tagged(draw({ columns: columnsShown(['total', 'gap']) }), 'th');
    const money = (width: Form) => heads.map((th) => lines(th, width)).filter((_words, i) => i % 2 === 1);
    expect(money(1049)).toEqual([
      ['סכום', 'כולל מע״מ'],
      ['פער', 'לפני מע״מ'],
    ]);
    expect(money(1050)).toEqual([['סכום כולל מע״מ'], ['פער לפני מע״מ']]);
  });

  it('on paper its head and its foot stand still: they would cover rows on a sheet as wide as a desk', () => {
    const table = draw({ rows: EVERY_KIND, ctx: EVERY_CTX });
    const sticky = withAttr(table, 'class').filter((el) => classesOf(el).some((name) => /(^|:)sticky$/.test(name)));
    expect(sticky).toHaveLength(2 * columnsShown(null).length);
    expect(sticky.filter((el) => !classesOf(el).includes('print:static'))).toEqual([]);
  });

  it('changes the room of its cells at once, with motion reduced too: the row that was pressed is put back in the same frame', () => {
    const cells = ['th', 'td'].flatMap((tag) => tagged(draw({ rows: EVERY_KIND, ctx: EVERY_CTX }), tag));
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.filter((el) => !classesOf(el).includes('transition-none'))).toEqual([]);
  });

  it.each<[string, ColumnId[], string | null, (Form | null)]>([
    // From which width: the cells beside the label are empty, and it may run over them as far as the total.
    ['the number and the date beside it', ['number', 'date'], null, 0],
    ['the number alone, drawn from 950 px', ['number'], null, 950],
    ['no column between the supplier and the total', [], null, null],
    ['beside a summary, the number and the date', ['number', 'date'], 'a', 700],
    ['beside a summary, the date alone, drawn from 950 px', ['date'], 'a', 950],
    ['beside a summary, no column between them', [], 'a', null],
  ])('keeps the label of its foot on one line only over empty cells: %s', (_case, columns, openId, from) => {
    const foot = one(tagged(draw({ rows: [makeRow({ id: 'a' })], openId, columns: columnsShown([...columns, 'total', 'gap']) }), 'tfoot'));
    const label = one(withAttr(foot, 'class').filter((el) => classesOf(el).includes('lg:min-w-full')));
    const steps = classesOf(label).flatMap((name) => {
      const [whole, width] = /^lg:(?:\[@container\(min-width:([\d.]+)rem\)\]:)?whitespace-nowrap$/.exec(name) ?? [];
      return whole ? [Number(width ?? 0) * REM] : [];
    });
    expect(steps.length > 0 ? Math.min(...steps) : null).toBe(from);
  });

  it('its rows have their ring around them on a phone, where the text starts at the edge, and in high contrast the open row its outline in the same place', () => {
    const rows = tagged(one(tagged(draw({ rows: [makeRow({ id: 'a' }), makeRow({ id: 'b' })], openId: 'a' }), 'tbody')), 'tr');
    expect(rows.map((tr) => classesOf(tr).includes('max-lg:[--focus-offset:2px]'))).toEqual([true, true]);
    expect(rows.map((tr) => classesOf(tr).includes('forced-colors:[outline-offset:var(--focus-offset)]'))).toEqual([true, false]);
  });

  it('is measured by its own width, not by the window', () => {
    const [frame] = inside(draw());
    expect(frame && classesOf(frame)).toContain('[container-type:inline-size]');
  });

  it.each<[string, string | null, Form, ColumnId[]]>([
    ['a desk with room for all', null, 950, []],
    ['a narrower desk: the number is under the supplier', null, 949, ['number']],
    ['a wide desk, also beside an open summary', 'mine', 950, []],
    ['beside an open summary, which says the dates', 'mine', 949, ['date', 'due']],
    ['the same, down to the least room for the number', 'mine', 700, ['date', 'due']],
    ['a narrower desk beside an open summary', 'mine', 699, ['number', 'date', 'due']],
  ])('draws the same columns in the head, in every row and in the foot: %s', (_where, openId, width, hidden) => {
    const shown = columnsShown(null).map((id) => !hidden.includes(id));
    const all = tagged(draw({ rows: EVERY_KIND, ctx: EVERY_CTX, openId }), 'tr');
    expect(all).toHaveLength(EVERY_KIND.length + 2);
    for (const tr of all) {
      const drawn = tr.children.map((cell) => typeof cell !== 'string' && displayOf(cell, width) !== 'hidden');
      expect(drawn, tr.attrs['data-row-id'] ?? 'head or foot').toEqual(shown);
    }
  });

  it('makes six lines of a row on a phone', () => {
    const line = (cell: El) => Number(/max-lg:row-start-(\d)/.exec(cell.attrs.class ?? '')?.[1]);
    const cells = tagged(draw(), 'tbody').flatMap((body) => tagged(body, 'td'));
    expect(Object.fromEntries(cells.map((cell) => [cell.attrs['data-col'], line(cell)]))).toEqual({
      supplier: 1,
      status: 1,
      number: 2,
      date: 2,
      total: 3,
      due: 4,
      who: 5,
      gap: 6,
    });
  });

  it.each([null, 'mine'])('on a phone has no head, and every row keeps all its facts (summary open: %s)', (openId) => {
    const table = draw({ rows: EVERY_KIND, ctx: EVERY_CTX, openId });
    expect(tagged(table, 'thead').map((head) => displayOf(head, 'phone'))).toEqual(['hidden']);
    expect(
      rowsIn(table)
        .flatMap((row) => tagged(row, 'td'))
        .filter((cell) => displayOf(cell, 'phone') === 'hidden'),
    ).toEqual([]);
  });
});

describe('the supplier of a row', () => {
  it.each<[Locale, string]>([
    ['he', 'ספק לא זוהה'],
    ['en', 'Supplier not recognised'],
  ])('says so when it is not known: %s', (locale, words) => {
    expect(seen(cellOf(makeRow({ supplierName: null, invoiceNumber: null }), 'supplier', { ctx: context({ locale }) }))).toBe(words);
  });

  it.each([
    ['ספק א', 'he'],
    ['Coca-Cola "IL" Ltd.', undefined],
  ])('is told apart by its language on the English screen: %s', (supplierName, lang) => {
    const [name] = tagged(cellOf(makeRow({ supplierName }), 'supplier', { ctx: context({ locale: 'en' }) }), 'button');
    expect(name && seen(name)).toBe(supplierName);
    expect(name && tagged(name, 'bdi').map((el) => el.attrs.lang)).toEqual([lang]);
  });

  it('is a plain button: a screen reader has a thing to press in the row', () => {
    const buttons = tagged(cellOf(makeRow({ id: 'a' }), 'supplier'), 'button');
    expect(buttons.map(({ attrs }) => [attrs.id, attrs.type])).toEqual([['a-s', 'button']]);
  });
});

describe('the number of an invoice', () => {
  it.each([null, 'a', 'b'])('stands once in its row, on a phone and at every width of a desk (summary open: %s)', (openId) => {
    const rows = [makeRow({ id: 'a', invoiceNumber: 'T-7' }), makeRow({ id: 'b' })];
    const row = only(draw({ rows, openId }), 'data-row-id', 'a');
    const forms: Form[] = ['phone', 400, 699, 700, 949, 950, 1300];
    expect(forms.map((form) => [form, times(seen(row, form), 'T-7')])).toEqual(forms.map((form) => [form, 1]));
  });

  it.each<[Locale, string]>([
    ['he', 'ללא מספר'],
    ['en', 'No number'],
  ])('leaves nothing at a desk when it is missing, and a word on a phone: %s', (locale, word) => {
    const over = { ctx: context({ locale }) };
    const row = makeRow({ invoiceNumber: null });
    expect(seen(cellOf(row, 'number', over))).toBe('');
    expect(lines(cellOf(row, 'supplier', over), 600)).toEqual(['ספק א']);
    expect(seen(cellOf(row, 'number', over), 'phone')).toBe(word);
  });

  it('is not under the supplier either once its column was hidden', () => {
    const cell = cellOf(makeRow({ invoiceNumber: 'T-7' }), 'supplier', { columns: columnsShown(['date']) });
    expect(seen(cell, 600)).toBe('ספק א');
  });

  it('reads left to right wherever it stands', () => {
    const row = only(draw({ rows: [makeRow({ id: 'a', invoiceNumber: 'T-7' })] }), 'data-row-id', 'a');
    expect(
      tagged(row, 'bdi')
        .filter((el) => seen(el) === 'T-7')
        .map((el) => el.attrs.dir),
    ).toEqual(['ltr', 'ltr']);
  });
});

describe('the days of an invoice', () => {
  it("prints its date by the restaurant's calendar, and nothing for a date that is not known", () => {
    const row = makeRow({ invoiceDate: new Date('2026-12-25T22:30:00Z') });
    expect(seen(cellOf(row, 'date'))).toBe('26.12.2026');
    expect(seen(cellOf(row, 'date', { ctx: context({ timeZone: 'UTC' }) }))).toBe('25.12.2026');
    expect(cellOf(makeRow({ invoiceDate: null }), 'date').children).toEqual([]);
  });

  it('says by when to pay and how long is left; on a phone, which has no heads, also what the day is', () => {
    const cell = cellOf(makeRow(PAY_BY), 'due');
    expect(lines(cell, 1049)).toEqual(['20.01.2027', 'נותרו 20 ימים']);
    expect(lines(cell, 1050)).toEqual(['20.01.2027 נותרו 20 ימים']);
    expect(lines(cell, 'phone')).toEqual(['לתשלום עד 20.01.2027 נותרו 20 ימים']);
  });

  it('says that a day has passed in the same quiet text as the days that are left: no colour is an alarm here', () => {
    const late = cellOf(makeRow(LATE), 'due');
    expect([seen(late, 1050), seen(late, 'phone')]).toEqual(['22.12.2026 באיחור', 'לתשלום עד 22.12.2026 באיחור']);
    const looks = (cell: El) => inside(cell).map(classesOf);
    expect(looks(late)).toEqual(looks(cellOf(makeRow(PAY_BY), 'due')));
  });

  it('leaves the day alone when nothing is left to say of it, as on a paid invoice', () => {
    const cell = cellOf(makeRow({ state: 'paid', tab: 'paid', place: 'paid', ...PAY_BY }), 'due');
    expect([seen(cell, 1000), seen(cell, 'phone')]).toEqual(['20.01.2027', 'לתשלום עד 20.01.2027']);
  });

  it('is an empty cell with no day to pay by', () => {
    expect(cellOf(makeRow({ payBy: null }), 'due').children).toEqual([]);
  });
});

describe('the total of an invoice', () => {
  it.each<[string, number, Locale, string, string]>([
    ['an invoice', 118_050, 'he', ils(1180.5), `${ils(1180.5)} כולל מע״מ`],
    ['a credit note, below zero', -35_400, 'he', ils(-354), `${ils(-354)} כולל מע״מ`],
    ['an invoice, in English', 118_050, 'en', ils(1180.5, 'en'), `${ils(1180.5, 'en')} incl. VAT`],
  ])('is printed to the agora, and on a phone with its VAT basis: %s', (_what, totalInclVatAgorot, locale, desk, phone) => {
    const cell = cellOf(makeRow({ totalInclVatAgorot }), 'total', { ctx: context({ locale }) });
    expect([seen(cell), seen(cell, 'phone')]).toEqual([desk, phone]);
  });

  it.each<[Locale, string]>([
    ['he', 'לא זמין'],
    ['en', 'Unavailable'],
  ])('that was not read has no figure, and a screen reader is told: %s', (locale, words) => {
    const cell = cellOf(makeRow({ totalInclVatAgorot: 0 }), 'total', { ctx: context({ locale }) });
    expect([seen(cell), seen(cell, 'phone'), heard(cell)]).toEqual(['', '', words]);
  });
});

describe('money', () => {
  it('stands at the right edge of its column, in Hebrew too: the heads, the rows and the foot', () => {
    const table = draw({ rows: [open({ excl: 3_870 })] });
    const cells = [...['total', 'gap'].flatMap((id) => withAttr(table, 'data-col', id)), ...withAttr(table, 'data-totals-cell')];
    expect(cells).toHaveLength(6);
    for (const cell of cells) expect(classesOf(cell)).toContain('text-right');
  });

  it('is ink, or grey where nothing is open: never in the colour of a status', () => {
    const table = draw({ rows: EVERY_KIND, ctx: EVERY_CTX, totals: listTotals(EVERY_KIND) });
    expect(textIn(table)).toContain('₪');
    expect(colouredMoney(table)).toEqual([]);
  });
});

describe('the state of an invoice', () => {
  // `data-tone` is what the state asks for, `data-pill` the colour that is drawn; a quiet word has no pill.
  it.each<[string, RegisterRow, string, string, string[]]>([
    ['a gap that blocks payment', open({ excl: 3_870 }), 'פער פתוח', 'block', ['leak']],
    ['a gap that only warns', makeOpenRow({ severity: 'warn' }), 'פער פתוח', 'warn', ['warn']],
    ["the viewer's gap warns and another role's blocks", makeOpenRow({ severity: 'warn', worstSeverity: 'block' }), 'פער פתוח', 'block', ['leak']],
    ['a possible duplicate', copy(), 'כפולה אפשרית', 'block', ['leak']],
    ['an invoice that waits for its order', makeRow(TO_LINK), 'ממתינה לשיוך', 'wait', ['neutral']],
    ['an invoice that is being read', makeRow({ ...TO_LINK, state: 'in_ocr' }), 'בקריאה', 'wait', ['neutral']],
    ['an invoice that waits for the count', makeRow({ ...TO_LINK, state: 'awaiting_count' }), 'ממתינה לספירה', 'wait', ['neutral']],
    ['a credit request', credited(4_000), 'לבקשת זיכוי', 'credit', ['neutral']],
    ['a clean invoice', makeRow(), 'תקינה', 'quiet', []],
    ['an approved invoice', makeRow({ state: 'approved' }), 'אושרה לתשלום', 'quiet', []],
    ['a paid invoice', makeRow({ state: 'paid', place: 'paid' }), 'שולמה', 'quiet', []],
  ])('is a word, in the colour of what it asks for: %s', (_what, row, word, tone, pill) => {
    const cell = cellOf(row, 'status');
    expect([seen(cell), only(cell, 'data-testid', 'invoice-state').attrs['data-tone']]).toEqual([word, tone]);
    expect(withAttr(cell, 'data-pill').map((el) => el.attrs['data-pill'])).toEqual(pill);
  });

  it('has the sign of a credit note on a credit request, and on nothing else', () => {
    const credit = (row: RegisterRow) => withAttr(cellOf(row, 'status'), 'class').filter((el) => classesOf(el).includes('lucide-rm-credit')).length;
    expect([credited(4_000), open({ excl: 3_870 }), copy(), makeRow(TO_LINK), makeRow()].map(credit)).toEqual([1, 0, 0, 0, 0]);
  });
});

describe('the gap of a row', () => {
  it.each<[string, RegisterRow, string[], string[]]>([
    ['before VAT, as its head says', open({ excl: 3_870 }), [ils(38.7)], [`פער לפני מע״מ ${ils(38.7)}`]],
    ['incl. VAT: a possible duplicate', copy(), [ils(1180), 'כולל מע״מ'], [`פער כולל מע״מ ${ils(1180)}`]],
    ['the VAT itself', open({ vat: 1_700 }), [ils(17), 'מע״מ בלבד'], [`פער, מע״מ בלבד ${ils(17)}`]],
    [
      'on two bases, never added up',
      open({ excl: 3_000, vat: 1_700 }),
      [ils(30), ils(17), 'מע״מ בלבד'],
      [`פער לפני מע״מ ${ils(30)}`, `פער, מע״מ בלבד ${ils(17)}`],
    ],
    ['decided, and still printed', credited(4_000), [ils(40)], [`פער לפני מע״מ ${ils(40)}`]],
  ])('says its VAT basis: %s', (_what, row, desk, phone) => {
    const cell = cellOf(row, 'gap');
    expect([lines(cell), lines(cell, 'phone')]).toEqual([desk, phone]);
  });

  it.each<[string, RegisterRow, boolean]>([
    ['an open one stands out', open({ excl: 3_870 }), false],
    ['a decided one is calm', credited(4_000), true],
    ['a decided one stays calm beside an open one with no ₪', open({}, { gapAgorot: 4_000, lastDecision: makeDecision({ amountAgorot: 4_000 }) }), true],
  ])('%s, at a desk and on a phone', (_what, row, calm) => {
    const cell = cellOf(row, 'gap');
    const labels = withAttr(cell, 'class').filter((el) => classesOf(el).includes('lg:hidden'));
    expect(labels).toHaveLength(1);
    for (const el of [cell, ...labels]) expect(classesOf(el).includes('text-fg-tertiary')).toBe(calm);
    expect(classesOf(cell).includes('font-semibold')).toBe(!calm);
  });

  it('says its VAT basis in English too', () => {
    const cell = cellOf(copy(), 'gap', { ctx: context({ locale: 'en' }) });
    expect([lines(cell), lines(cell, 'phone')]).toEqual([[ils(1180, 'en'), 'incl. VAT'], [`Gap incl. VAT ${ils(1180, 'en')}`]]);
  });

  it.each<[string, RegisterRow]>([
    ['an invoice that waits to be linked', makeRow({ ...TO_LINK, gapAgorot: 3_000 })],
    ['an invoice being read', makeRow({ state: 'in_ocr', tab: 'awaiting', place: 'wait', gapAgorot: 3_000 })],
    ['a clean invoice', makeRow()],
    ['an open gap with no ₪', open({})],
  ])('is an empty cell, never ₪0: %s', (_what, row) => {
    expect(cellOf(row, 'gap').children).toEqual([]);
  });
});

describe('with whom a gap is, and why', () => {
  it.each<[string, string, string[]]>([
    ["the viewer's own gap: how long, and the reason as a sentence", 'mine', ['אצלכם · 10 ימים', 'חיוב על יותר ממה שהתקבל חוסם תשלום.']],
    ["another role's gap, whose rule has no approved words", 'vat', ['אצל הניהול · 10 ימים']],
    ['a gap on an invoice that waits for its order', 'held-to-link', ['אצלכם · 10 ימים', 'מחכה לשיוך להזמנה']],
    ['a decided gap: the result, the day and the role', 'credited', ['הפער: נוסף לבקשת הזיכוי', 'הוחלט היום · בעלים']],
    ['a decided gap with no role on record', 'decided-before', ['הפער: נוסף לבקשת הזיכוי', '28.12.2026']],
    ['an invoice that waits for its order', 'to-link', ['מחכה לשיוך להזמנה']],
    ['a consolidated invoice', 'consolidated', ['השיוך לתעודות המשלוח עוד לא פעיל']],
    ['an invoice that a person has to read first', 'unread', ['הקריאה נכשלה']],
  ])('is said in full; beside a summary, of whichever row, a desk with less room keeps the first line: %s', (_what, id, words) => {
    const cell = (openId: string | null) => cellOf(kind(id), 'who', { ctx: EVERY_CTX, rows: [kind(id), makeRow({ id: 'other' })], openId });
    expect(lines(cell(null))).toEqual(words);
    for (const openId of [id, 'other']) {
      const drawn = ([949, 950, 'phone'] as const).map((form) => lines(cell(openId), form));
      expect(drawn, `summary open: ${openId}`).toEqual([words.slice(0, 1), words, words]);
    }
  });

  it('is an empty cell for an invoice nobody has to act on', () => {
    expect(cellOf(makeRow(), 'who').children).toEqual([]);
  });

  it('gives the reason in English with a capital and a full stop', () => {
    const cell = cellOf(kind('mine'), 'who', { ctx: context({ locale: 'en' }) });
    expect(lines(cell)).toEqual(['With you · 10 days', 'A bill for more than was received blocks payment.']);
  });

  it.each<[string, string, ColumnId, string, string[]]>([
    ["with whom, when it is the viewer's own", 'mine', 'who', 'b', ['font-semibold']],
    ['with whom, when it is another role', 'vat', 'who', 'b', ['font-medium']],
    ['the gap while it is open', 'mine', 'gap', 'td', ['font-semibold']],
    ['the gap while it is open with another role', 'vat', 'gap', 'td', ['font-semibold']],
    ['the gap once it was decided', 'credited', 'gap', 'td', []],
    ['the supplier while a gap is open', 'mine', 'supplier', 'button', ['font-medium']],
    ['the supplier while a gap is open with another role', 'vat', 'supplier', 'button', ['font-medium']],
    ['the supplier of a calm invoice', 'credited', 'supplier', 'button', []],
  ])('stands out at a desk only where somebody has to act: %s', (_what, id, column, tag, weight) => {
    const cell = cellOf(kind(id), column, { ctx: EVERY_CTX });
    const part = [cell, ...inside(cell)].find((el) => el.tag === tag);
    expect(part && classesOf(part).filter((name) => name.startsWith('font-'))).toEqual(weight);
  });

  it.each<[string, string, string[]]>([
    ['bold and dark while it is open', 'mine', ['font-semibold', 'text-fg']],
    ['grey once it was decided', 'credited', ['text-fg-tertiary']],
  ])('and so does the ₪ of the gap on a phone: %s', (_what, id, look) => {
    const looks = classesOf(cellOf(kind(id), 'gap', { ctx: EVERY_CTX })).map((name) => name.replace('max-lg:', ''));
    expect(looks.filter((name) => name.startsWith('font-') || name.startsWith('text-fg'))).toEqual(look);
  });
});

describe('the foot', () => {
  const priced = open({ excl: 3_870 }, { totalInclVatAgorot: 118_000 });
  const decided = credited(7_200, { totalInclVatAgorot: 59_000 });
  const vat = open({ vat: 1_700 }, { totalInclVatAgorot: 23_600 });
  const held = copy({ totalInclVatAgorot: 118_000 });

  /** The foot over the first of the rows: the rest are on other pages. */
  const footOf = (rows: RegisterRow[], over: Partial<ListTableProps> = {}) =>
    only(draw({ rows: rows.slice(0, 1), totals: listTotals(rows), ...over }), 'data-totals', '');
  /** Its cells that say something, by column. */
  const said = (foot: El, form: Form = DESK, columns = columnsShown(null)) =>
    Object.fromEntries(
      foot.children.flatMap((cell, i) =>
        typeof cell === 'string' || seen(cell, form) === '' ? [] : [[columns[i] ?? '', lines(cell, form)]],
      ),
    );

  it('counts and sums every row shown, on the other pages too, each VAT basis by itself', () => {
    const foot = footOf([priced, decided, vat, held]);
    expect(said(foot)).toMatchObject({
      supplier: ['סך הכול, 4 חשבוניות'],
      total: [ils(3186)],
      gap: [ils(110.7), `${ils(1180)} כולל מע״מ`, `${ils(17)} מע״מ בלבד`],
    });
    expect(said(foot, 'phone')).toMatchObject({
      supplier: ['סך הכול, 4 חשבוניות'],
      total: [`${ils(3186)} כולל מע״מ`],
      gap: [`פער לפני מע״מ ${ils(110.7)}`, `פער כולל מע״מ ${ils(1180)}`, `פער, מע״מ בלבד ${ils(17)}`, expect.any(String)],
    });
  });

  it('says one invoice in the singular, and in English', () => {
    expect(said(footOf([priced])).supplier).toEqual(['סך הכול, חשבונית אחת']);
    expect(said(footOf([priced, decided], { ctx: context({ locale: 'en' }) }), 'phone')).toEqual({
      supplier: ['Total, 2 invoices'],
      total: [`${ils(1770, 'en')} incl. VAT`],
      gap: [`Gap before VAT ${ils(110.7, 'en')}`, `Open: ${ils(38.7, 'en')} before VAT`],
    });
  });

  it('keeps each VAT basis on one line: the amounts wrap in a narrow column, and "מע״מ" never stands on a line alone', () => {
    const drawn = textIn(footOf([priced, decided, vat, held]));
    expect(drawn.match(/(?:לפני|כולל)\sמע״מ|מע״מ\sבלבד/g)?.filter((basis) => !basis.includes('\u00a0'))).toEqual(
      // A phone's labels and its total, which have room.
      ['כולל מע״מ', 'לפני מע״מ', 'כולל מע״מ', 'מע״מ בלבד'],
    );
    // And a row: part of its gap was decided, so the decision says its own ₪.
    const partly = credited(7_200, { lastDecision: makeDecision({ amountAgorot: 4_000 }) });
    expect(textIn(cellOf(partly, 'who'))).toContain('לפני\u00a0מע״מ');
    // Or all the gaps of its invoice sent it to a role, and the reason says between which sums they are.
    const reason = { ruleId: 'cumulative-medium', kind: 'medium', blockPricePercent: null, bandAgorot: { min: 5_000, max: 30_000 } } as const;
    expect(textIn(cellOf(makeOpenRow({ reason }), 'who'))).toMatch(/50.*300.*לפני\u00a0מע״מ\.$/);
  });

  it('takes no width from the reasons beside it with a sum on another basis: its words may go on a second line', () => {
    const second = one(tagged(footOf([priced, vat]), 'span').filter((el) => classesOf(el).includes('whitespace-normal')));
    expect(classesOf(second)).toEqual(expect.arrayContaining(['lg:w-min', 'lg:min-w-full']));
    expect(classesOf(second).filter((name) => name.endsWith('whitespace-nowrap'))).toEqual([]);
  });

  it('has no figure when no total is known and no row has a gap', () => {
    const foot = footOf([makeRow({ ...TO_LINK, ...NOT_READ }), makeRow({ ...TO_LINK, ...NOT_READ })]);
    expect([said(foot), said(foot, 'phone')]).toEqual([{ supplier: ['סך הכול, 2 חשבוניות'] }, { supplier: ['סך הכול, 2 חשבוניות'] }]);
    expect(withAttr(foot, 'data-money-figure')).toEqual([]);
    // A screen reader is told, as in the row of such an invoice.
    expect(heard(only(foot, 'data-totals-cell', 'total'))).toBe('לא זמין');
  });

  it('prints a real ₪0: an invoice and its credit note cancel out', () => {
    const rows = [makeRow({ totalInclVatAgorot: 35_400 }), makeRow({ totalInclVatAgorot: -35_400 })];
    expect(said(footOf(rows)).total).toEqual([ils(0)]);
  });

  describe('says what is still open of the gaps', () => {
    /** Where each form says it: the column, and the line. */
    const openIn = (foot: El, form: Form, columns?: ColumnId[]) =>
      Object.entries(said(foot, form, columns)).flatMap(([id, words]) =>
        words.filter((line) => line.startsWith('פתוח')).map((line) => [id, line]),
      );

    it.each<[string, RegisterRow[], string[][], string[][]]>([
      ['nothing while nothing was decided', [priced, held], [], []],
      ['nothing once everything was decided', [decided], [], []],
      [
        'under the sum, whose head says the VAT basis',
        [priced, decided],
        [['gap', `פתוח ${ils(38.7)}`]],
        [['gap', `פתוח ${ils(38.7)} לפני מע״מ`]],
      ],
      [
        'under the sum too when what was decided is on another basis',
        [priced, credited(118_000, { lastDecision: makeDecision({ amountAgorot: 118_000, basis: 'incl' }) })],
        [['gap', `פתוח ${ils(38.7)}`]],
        [['gap', `פתוח ${ils(38.7)} לפני מע״מ`]],
      ],
      ['beside the sum when it is the VAT itself', [decided, vat], [['who', `פתוח ${ils(17)} מע״מ`]], [['gap', `פתוח ${ils(17)} מע״מ`]]],
      [
        'beside the sum when it includes VAT',
        [decided, held],
        [['who', `פתוח ${ils(1180)} כולל מע״מ`]],
        [['gap', `פתוח ${ils(1180)} כולל מע״מ`]],
      ],
      [
        'beside the sum when it is on two bases',
        [priced, decided, held],
        [['who', `פתוח ${ils(38.7)} לפני מע״מ · ${ils(1180)} כולל מע״מ`]],
        [['gap', `פתוח ${ils(38.7)} לפני מע״מ · ${ils(1180)} כולל מע״מ`]],
      ],
    ])('once at a desk and once on a phone: %s', (_where, rows, desk, phone) => {
      const foot = footOf(rows);
      expect([openIn(foot, DESK), openIn(foot, 'phone')]).toEqual([desk, phone]);
    });

    it('not when the column of the gaps is hidden', () => {
      const columns = columnsShown(['number', 'total']);
      const foot = footOf([priced, decided, held], { columns });
      expect([openIn(foot, DESK, columns), openIn(foot, 'phone', columns)]).toEqual([[], []]);
    });
  });

  it('on a phone draws only the cells that say something', () => {
    const foot = footOf([priced, decided, held]);
    const drawn = foot.children.map((cell) => typeof cell !== 'string' && displayOf(cell, 'phone') !== 'hidden');
    expect(columnsShown(null).filter((_id, i) => drawn[i])).toEqual(['supplier', 'total', 'gap']);
  });
});

describe('with no rows', () => {
  it.each<[string, ListTableProps['empty'], Locale, string, string[]]>([
    ['a filter that nothing matches', 'filter', 'he', 'אין חשבונית שמתאימה לסינון', ['נקו את הסינון']],
    ['a filter that nothing matches, in English', 'filter', 'en', 'No invoice matches the filter', ['Clear the filter']],
    ['a view with none', 'view', 'he', 'אין כאן חשבוניות', ['לכל חשבוניות החודש']],
    ['a view with none, in English', 'view', 'en', 'No invoices here', ['All invoices of the month']],
    ['a month with none: nowhere to go back to', null, 'he', 'אין כאן חשבוניות', []],
  ])('says why and gives the way back: %s', (_why, empty, locale, words, buttons) => {
    const screen = draw({ rows: [], empty, ctx: context({ locale }) });
    expect(tagged(screen, 'p').map((el) => seen(el))).toEqual([words]);
    expect(tagged(screen, 'button').map((el) => seen(el))).toEqual(buttons);
    expect(tagged(screen, 'table')).toEqual([]);
  });

  it('a present month with none offers the way in, and a filter or a view keeps its own way back', () => {
    const firstInvoice = { label: 'צלמו חשבונית', href: '/dashboard/inbox' };
    const links = (empty: ListTableProps['empty']) => tagged(draw({ rows: [], empty, firstInvoice }), 'a').map((el) => [seen(el), el.attrs.href]);
    expect(links(null)).toEqual([['צלמו חשבונית', '/dashboard/inbox']]);
    expect([links('filter'), links('view')]).toEqual([[], []]);
  });

  it('names the way back to the whole month, so that the focus can follow it', () => {
    expect(only(draw({ rows: [], empty: 'view' }), 'data-fk', 'whole-month').tag).toBe('button');
  });
});

describe("the bookkeeper's dense table", () => {
  const rows = [open({ excl: 3_870 }, { id: 'a', totalInclVatAgorot: 118_050 })];
  /** The two money columns: the head, the row and the foot. */
  const money = (table: El, form: Form) =>
    (['total', 'gap'] as const).map((id) =>
      [...withAttr(table, 'data-col').filter((el) => el.attrs['data-col'] === id), only(table, 'data-totals-cell', id)].map((el) =>
        seen(el, form),
      ),
    );
  const bare = (shekels: number, locale: Locale) => tidy(ils(shekels, locale).replace('₪', ''));

  it.each<[Locale, string, string]>([
    ['he', 'סכום, ₪ כולל מע״מ', 'פער, ₪ לפני מע״מ'],
    ['en', 'Total, ₪ incl. VAT', 'Gap, ₪ before VAT'],
  ])('has the ₪ in its heads and not beside each figure: %s', (locale, total, gap) => {
    const table = draw({ rows, figuresOnly: true, density: 'compact', ctx: context({ viewer: 'bookkeeper', locale }) });
    expect(money(table, DESK)).toEqual([
      [total, bare(1180.5, locale), bare(1180.5, locale)],
      [gap, bare(38.7, locale), bare(38.7, locale)],
    ]);
  });

  it('keeps every ₪ on a phone, which has no heads', () => {
    const table = draw({ rows, figuresOnly: true, density: 'compact' });
    expect(money(table, 'phone').map((column) => column.slice(1))).toEqual([
      [`${ils(1180.5)} כולל מע״מ`, `${ils(1180.5)} כולל מע״מ`],
      [`פער לפני מע״מ ${ils(38.7)}`, `פער לפני מע״מ ${ils(38.7)}`],
    ]);
  });

  it('keeps the ₪ of an amount on another VAT basis, which its head does not name', () => {
    const table = draw({ rows: [copy({ id: 'a' })], figuresOnly: true, density: 'compact' });
    const withBasis = `${ils(1180)}כולל מע״מ`;
    expect(money(table, DESK)[1]?.map((text) => text.replace(/\s?כולל/, 'כולל'))).toEqual(['פער, ₪ לפני מע״מ', withBasis, withBasis]);
  });

  it("is nobody else's: dense rows of an owner keep the ₪ beside each amount", () => {
    expect(money(draw({ rows, density: 'compact' }), DESK)).toEqual([
      ['סכום כולל מע״מ', ils(1180.5), ils(1180.5)],
      ['פער לפני מע״מ', ils(38.7), ils(38.7)],
    ]);
  });

  it.each<[ListTableProps['density'], boolean]>([
    ['compact', true],
    ['default', false],
    ['touch', false],
  ])('the table is marked as dense at the density %s: %s', (density, dense) => {
    expect(withAttr(draw({ density }), 'data-dense').map((el) => el.tag)).toEqual(dense ? ['table'] : []);
  });
});

describe('the button of a phone under the first eight rows', () => {
  const drawButton = (isOpen: boolean, locale: Locale) =>
    parse(markupOf(createElement(ShowAll, { buttonRef: { current: null }, total: 12, open: isOpen, onToggle: nothing }), locale));

  it.each<[Locale, boolean, string]>([
    ['he', false, 'הציגו את כל 12'],
    ['he', true, 'הציגו פחות'],
    ['en', false, 'Show all 12'],
    ['en', true, 'Show fewer'],
  ])('says what it does: %s, all of them drawn: %s', (locale, isOpen, words) => {
    const button = only(drawButton(isOpen, locale), 'data-testid', 'register-show-all');
    expect([button.tag, seen(button, 'phone'), seen(button)]).toEqual(['button', words, '']);
  });
});

describe('the pages of a desk', () => {
  const drawPager = (page: number, locale: Locale = 'he') =>
    parse(markupOf(createElement(Pager, { page: pageWindow(120, page, PAGE_SIZE), total: 120, onPage: nothing }), locale));

  it.each<[Locale, string, string, string[]]>([
    ['he', 'מוצגות 51–100 מתוך 120', 'דפדוף', ['הקודם', 'הבא']],
    ['en', 'Showing 51–100 of 120', 'Pagination', ['Previous', 'Next']],
  ])('say which rows of how many, and the page of the pages: %s', (locale, showing, name, steps) => {
    const pager = drawPager(2, locale);
    expect(seen(only(pager, 'data-table-showing', ''))).toBe(showing);
    const nav = only(pager, 'aria-label', name);
    expect([nav.tag, seen(nav), tagged(nav, 'button').map((el) => seen(el))]).toEqual(['nav', `${steps[0]} 2/3 ${steps[1]}`, steps]);
  });

  it.each([
    [1, 'true', undefined],
    [2, undefined, undefined],
    [3, undefined, 'true'],
  ])('on page %s of 3 a step that leads nowhere says so, and can still hold the focus', (page, prev, next) => {
    const steps = tagged(drawPager(page), 'button');
    expect(steps.map((el) => el.attrs['aria-disabled'])).toEqual([prev, next]);
    expect(steps.filter((el) => 'disabled' in el.attrs || el.attrs.tabindex)).toEqual([]);
  });

  it('are not drawn on a phone', () => {
    expect(seen(drawPager(2), 'phone')).toBe('');
  });
});

describe('what a press, the focus and a key tell the screen', () => {
  const rows = [makeRow({ id: 'a' }), makeRow({ id: 'b' })];

  it('a press names its own row, and hands over the press', () => {
    const onRowClick = vi.fn();
    const press = { detail: 1 };
    const row = made(createElement(ListTable, tableProps({ rows, onRowClick }))).find((el) => el.props['data-row-id'] === 'b');
    row?.props.onClick?.(press);
    expect(onRowClick.mock.calls).toEqual([[rows[1], press]]);
  });

  // The first press of a double click opens the summary, and that moves the rows under the pointer.
  it.each<[string, number, string | null, 'text' | 'name', boolean]>([
    ['one press', 1, null, 'text', true],
    ['one press on the name', 1, null, 'name', true],
    ['the second press, on the row whose summary the first one opened: a word can be marked', 2, 'b', 'text', true],
    ['the second press there on the name, which is a button: the row keeps the focus', 2, 'b', 'name', false],
    ['the second press, on another row', 2, 'a', 'text', false],
    ['the third one', 3, 'a', 'text', false],
  ])('%s (press %s, open %s, on the %s): the focus may move: %s', (_what, detail, openId, on, may) => {
    const preventDefault = vi.fn();
    const target = { closest: (selector: string) => (selector === 'button' && on === 'name' ? {} : null) };
    const row = made(createElement(ListTable, tableProps({ rows, openId }))).find((el) => el.props['data-row-id'] === 'b');
    row?.props.onMouseDown?.({ detail, preventDefault, target });
    expect(preventDefault.mock.calls).toHaveLength(may ? 0 : 1);
  });

  it('the focus names its own row', () => {
    const onRowFocus = vi.fn();
    const row = made(createElement(ListTable, tableProps({ rows, onRowFocus }))).find((el) => el.props['data-row-id'] === 'b');
    row?.props.onFocus?.();
    expect(onRowFocus.mock.calls).toEqual([['b']]);
  });

  it('the keys are heard on the body of the rows, and once', () => {
    const onKeyDown = vi.fn();
    const elements = made(createElement(ListTable, tableProps({ rows, onKeyDown })));
    expect(elements.filter((el) => el.props.onKeyDown).map((el) => [el.type, el.props.onKeyDown])).toEqual([['tbody', onKeyDown]]);
  });

  it.each(['filter', 'view'] as const)('with no rows, the button clears what stands in the way: %s', (empty) => {
    const pressed: string[] = [];
    const ways = { onClearFilter: () => pressed.push('filter'), onWholeMonth: () => pressed.push('view') };
    made(createElement(ListTable, tableProps({ rows: [], empty, ...ways })))
      .find((el) => el.type === 'button')
      ?.props.onClick?.();
    expect(pressed).toEqual([empty]);
  });

  it('"show all" tells of its press, and hands over its button: the focus comes back to it', () => {
    const buttonRef = { current: null };
    const onToggle = vi.fn();
    const button = made(createElement(ShowAll, { buttonRef, total: 12, open: false, onToggle })).find((el) => el.type === 'button');
    button?.props.onClick?.();
    expect(onToggle).toHaveBeenCalledOnce();
    expect(button?.props.ref).toBe(buttonRef);
  });

  it.each([
    [1, [2]],
    [2, [1, 3]],
    [3, [2]],
  ])('the steps from page %s of 3 lead to %s, and nowhere else', (page, to) => {
    const onPage = vi.fn();
    const pager = made(createElement(Pager, { page: pageWindow(120, page, PAGE_SIZE), total: 120, onPage }));
    pager.filter((el) => el.type === 'button').forEach((step) => step.props.onClick?.());
    expect(onPage.mock.calls).toEqual(to.map((n) => [n]));
  });
});

describe('nothing is ever printed that is not there', () => {
  const never = /undefined|\bnull\b|NaN|\[object|[—{}]/;

  it.each<[Locale, string, Partial<ListTableProps>]>(
    (['he', 'en'] as const).flatMap((locale) => [
      [locale, 'at rest', {}] as [Locale, string, Partial<ListTableProps>],
      [locale, 'beside an open summary', { openId: 'mine' }],
      [locale, "in the bookkeeper's dense table", { figuresOnly: true, density: 'compact' }],
      [locale, 'when no total and no gap is known', { totals: listTotals([makeRow(NOT_READ)]) }],
    ]),
  )('%s, %s', (locale, _when, over) => {
    const html = tableMarkup({ rows: EVERY_KIND, ...over, ctx: context({ locale, unread: EVERY_CTX.unread }) });
    expect(html).not.toMatch(never);
    const table = parse(html);
    for (const form of ['phone', DESK] as const) expect(heard(table, form)).not.toMatch(NEVER_PRINTED);
  });

  it.each(['he', 'en'] as const)('and no space is lost between two texts (%s)', (locale) => {
    const ctx = context({ locale, unread: EVERY_CTX.unread });
    const drawn = [{}, { openId: 'mine' }, { figuresOnly: true }].map((over) => tableProps({ rows: EVERY_KIND, ctx, ...over }));
    expect(drawn.flatMap((props) => lostSpaces(createElement(ListTable, props), locale))).toEqual([]);
    expect(lostSpaces(createElement(Pager, { page: pageWindow(120, 2, PAGE_SIZE), total: 120, onPage: nothing }), locale)).toEqual([]);
  });

  it('and on the English screen no Hebrew word but the name of a supplier', () => {
    const over = { rows: EVERY_KIND, ctx: context({ locale: 'en', unread: EVERY_CTX.unread }) };
    const words = inside(draw(over)).flatMap((el) =>
      el.attrs.lang === 'he' ? [] : el.children.filter((child) => typeof child === 'string'),
    );
    expect(words.filter((text) => /[\u0590-\u05ff]/.test(text))).toEqual([]);
  });

  it.each(['he', 'en'] as const)('%s, around the table and in place of it', (locale) => {
    const parts = [
      createElement(ShowAll, { buttonRef: { current: null }, total: 12, open: false, onToggle: nothing }),
      createElement(Pager, { page: pageWindow(120, 1, PAGE_SIZE), total: 120, onPage: nothing }),
      ...(['filter', 'view', null] as const).map((empty) =>
        createElement(ListTable, tableProps({ rows: [], empty, ctx: context({ locale }) })),
      ),
    ];
    for (const part of parts) expect(markupOf(part, locale)).not.toMatch(never);
  });
});
