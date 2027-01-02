import { describe, expect, it } from 'vitest';
import { columnHeads, columnsShown, ddmmyyyy, registerColumns, STATE_TONE, type ColumnId } from '../columns';
import { listTotals } from '../gaps';
import { monthRows } from '../list-view';
import type { RegisterRow, RowContext } from '../model';
import { agorot, context, makeDecision, makeOpenRow, makeRow } from './make-row';

const column = (id: ColumnId, over?: Partial<RowContext>) => registerColumns(context(over)).find((c) => c.id === id);

/** What the export takes for a row: `exportValue`, else `value`. */
function written(id: ColumnId, row: RegisterRow, over?: Partial<RowContext>) {
  const c = column(id, over);
  return (c?.exportValue ?? c?.value)?.(row);
}

describe('the columns of the invoices list (SPEC 3.6)', () => {
  it('stand in the order of the contract, each under its head', () => {
    expect(registerColumns(context()).map((c) => [c.id, c.header])).toEqual([
      ['supplier', 'ספק'],
      ['number', 'מספר'],
      ['date', 'תאריך'],
      ['total', 'סכום כולל מע״מ'],
      ['due', 'לתשלום עד'],
      ['status', 'מצב'],
      ['who', 'אצל מי ולמה'],
      ['gap', 'פער לפני מע״מ'],
    ]);
  });

  it('are money for the total and the gap', () => {
    const money = registerColumns(context()).filter((c) => c.kind === 'money');
    expect(money.map((c) => c.id)).toEqual(['total', 'gap']);
  });

  it('are identified by the supplier', () => {
    const identity = registerColumns(context()).filter((c) => c.identity);
    expect(identity.map((c) => c.id)).toEqual(['supplier']);
  });

  it.each([
    ['total', 'he', 'כולל מע״מ'],
    ['total', 'en', 'incl. VAT'],
    ['gap', 'he', 'לפני מע״מ'],
    ['gap', 'en', 'before VAT'],
  ] as const)('name the VAT basis of the money in the head: %s, %s', (id, locale, basis) => {
    expect(column(id, { locale })?.header).toContain(basis);
  });

  it('can be hidden in the menu, all but the supplier and with whom the gap is', () => {
    // The menu offers a column that is not the identity and does not say `hideable: false`.
    const offered = registerColumns(context()).filter((c) => !c.identity && c.hideable !== false);
    expect(offered.map((c) => c.id)).toEqual(['number', 'date', 'total', 'due', 'status', 'gap']);
  });
});

describe('the heads on the screen', () => {
  it('are those of the file, at rest', () => {
    const heads = columnHeads({ figuresOnly: false }, 'he');
    expect(registerColumns(context()).map((c) => [c.id, c.header])).toEqual(Object.entries(heads));
  });

  it.each([
    ['he', 'סכום, ₪ כולל מע״מ', 'פער, ₪ לפני מע״מ'],
    ['en', 'Total, ₪ incl. VAT', 'Gap, ₪ before VAT'],
  ] as const)('say the ₪ once, where the cells print the figure alone: %s', (locale, total, gap) => {
    expect(columnHeads({ figuresOnly: true }, locale)).toMatchObject({ total, gap });
  });
});

describe('the columns that ?cols= shows', () => {
  it.each<[string, string[] | null, ColumnId[]]>([
    ['every column when the address names none', null, ['supplier', 'number', 'date', 'total', 'due', 'status', 'who', 'gap']],
    ['only the two that never hide for an empty list', [], ['supplier', 'who']],
    ['nothing for an id it does not know, the old allocation column too', ['allocation', 'x', 'total'], ['supplier', 'total', 'who']],
    ['the order of the table, not of the address', ['gap', 'total', 'number'], ['supplier', 'number', 'total', 'who', 'gap']],
  ])('%s', (_rule, cols, shown) => {
    expect(columnsShown(cols)).toEqual(shown);
  });
});

describe('the gap column', () => {
  it.each(['in_ocr', 'awaiting_count', 'awaiting_link'] as const)('is unknown, never ₪0, before a match ran: %s', (state) => {
    expect(written('gap', makeRow({ state, tab: 'awaiting', place: 'wait', gapAgorot: 4_250 }))).toBe('');
  });

  it('is empty, never ₪0, for an invoice with no gap', () => {
    expect(written('gap', makeRow({ gapAgorot: 0 }))).toBe('');
  });

  it('holds an open gap, in shekels', () => {
    expect(written('gap', makeOpenRow({ openAgorot: agorot({ excl: 4_250 }) }))).toBe(42.5);
  });

  it('still holds a gap that was decided', () => {
    const lastDecision = makeDecision({ amountAgorot: 4_250 });
    expect(written('gap', makeRow({ state: 'claim_open', gapAgorot: 4_250, lastDecision }))).toBe(42.5);
  });

  it.each<[string, RegisterRow, number | '']>([
    ['a possible duplicate, whose gap includes VAT', makeRow({ state: 'held_duplicate', tab: 'held', place: 'dup', gapAgorot: 118_000 }), ''],
    ['a VAT mismatch, which is the VAT itself', makeOpenRow({ openAgorot: agorot({ vat: 1_700 }) }), ''],
    ['the VAT part of a gap', makeOpenRow({ openAgorot: agorot({ excl: 4_250, vat: 1_700 }) }), 42.5],
  ])('never passes another basis off as "before VAT": %s', (_part, row, cell) => {
    expect(written('gap', row)).toBe(cell);
  });
});

describe('the total column', () => {
  it('is unknown, never ₪0, while the total was not read', () => {
    expect(written('total', makeRow({ totalInclVatAgorot: 0 }))).toBeNull();
  });

  it('holds the negative amount of a credit note', () => {
    expect(written('total', makeRow({ totalInclVatAgorot: -23_650 }))).toBe(-23_650);
  });
});

describe('the date columns', () => {
  it.each([
    ['he', 'Asia/Jerusalem', '02.12.2026'],
    ['en', 'Asia/Jerusalem', '02.12.2026'],
    ['he', 'UTC', '01.12.2026'],
  ] as const)('give the invoice date as dd.MM.yyyy on the calendar of the restaurant: %s, %s', (locale, timeZone, day) => {
    const row = makeRow({ invoiceDate: new Date('2026-12-01T22:30:00Z') });
    expect(written('date', row, { locale, timeZone })).toBe(day);
  });

  it('leave the date empty for an invoice whose date was not read', () => {
    expect(written('date', makeRow({ invoiceDate: null }))).toBe('');
  });

  it('take the pay-by date from payBy, not from the date a person typed (dueDate)', () => {
    const row = makeRow({ dueDate: new Date('2026-11-30T10:00:00Z'), payBy: { date: '2026-12-15', source: 'agreed', late: false } });
    expect(written('due', row)).toBe('15.12.2026');
  });

  it('leave the pay-by cell empty when payBy is not known, whatever dueDate says', () => {
    expect(written('due', makeRow({ dueDate: new Date('2026-11-30T10:00:00Z'), payBy: null }))).toBe('');
  });

  it('and for a copy that is held, as on the screen: nobody is to pay it', () => {
    const held = makeRow({ state: 'held_duplicate', tab: 'held', place: 'dup', payBy: { date: '2026-12-15', source: 'agreed', late: false } });
    expect(written('due', held)).toBe('');
  });
});

describe('the columns of words', () => {
  it.each([
    ['he', 'כפולה אפשרית'],
    ['en', 'Possible duplicate'],
  ] as const)('write the state as its word in the language of the screen: %s', (locale, word) => {
    expect(written('status', makeRow({ state: 'held_duplicate', tab: 'held', place: 'dup' }), { locale })).toBe(word);
  });

  it('say with whom an open gap is and for how long, and nothing on a clean invoice', () => {
    expect(written('who', makeOpenRow())).toBe('אצל הבעלים · 10 ימים');
    expect(written('who', makeRow())).toBe('');
  });

  it('say that a supplier was not recognised, and leave a missing number empty', () => {
    const row = makeRow({ supplierId: null, supplierName: null, invoiceNumber: null });
    expect(written('supplier', row)).toBe('ספק לא זוהה');
    expect(written('number', row)).toBe('');
  });
});

describe('what the invoice screen still imports from here (seam S5)', () => {
  it.each(['he', 'en'] as const)('dates read dd.MM.yyyy: %s', (locale) => {
    expect(ddmmyyyy('2026-10-05T10:00:00Z', locale)).toBe('05.10.2026');
    expect(ddmmyyyy('2026-03-09T10:00:00Z', locale)).toBe('09.03.2026');
  });

  it.each(['awaiting_link', 'awaiting_count', 'in_ocr', 'included'] as const)('T4: %s is a quiet neutral, never an alarm', (state) => {
    expect(STATE_TONE[state]).toEqual({ tone: 'neutral', emphasis: 'subtle' });
  });

  it('T2: a possible duplicate is bold danger', () => {
    expect(STATE_TONE.held_duplicate).toEqual({ tone: 'danger', emphasis: 'bold' });
  });

  it.each([
    ['flagged_open', 'warn', 'bold'],
    ['claim_open', 'gold', 'subtle'],
    ['clean', 'success', 'subtle'],
    ['approved', 'success', 'subtle'],
    ['paid', 'neutral', 'subtle'],
  ] as const)('%s keeps the tone that screen draws today: %s, %s', (state, tone, emphasis) => {
    expect(STATE_TONE[state]).toEqual({ tone, emphasis });
  });
});

describe('G-09: a page included in another invoice (SPEC 8, point 23)', () => {
  it('has no row and is never summed: its money is its carrier’s', () => {
    const carrier = makeRow({ totalInclVatAgorot: 117_000 });
    const page = makeRow({ state: 'included', tab: 'included', place: null, totalInclVatAgorot: 47_200, gapAgorot: 500 });
    const rows = monthRows([page, carrier], 'owner');
    expect(rows.map((r) => r.id)).toEqual([carrier.id]);
    expect(listTotals(rows)).toMatchObject({ count: 1, totalAgorot: 117_000, gap: { excl: 0, incl: 0, vat: 0 } });
  });
});
