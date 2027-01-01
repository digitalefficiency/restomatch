import { describe, expect, it } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import type { ViewParam } from '@/lib/invoices/places';
import type { AgorotByBasis } from '@/lib/invoices/types';
import { COLUMN_IDS } from '../columns';
import { listCsv, type ListExportInput } from '../export';
import type { RegisterRow } from '../model';
import { agorot, context, makeDecision, makeOpenRow, makeRow, NOW } from './make-row';

/** The cells of a CSV text: fields in quotes, doubled quotes inside them, CRLF between the rows. */
function parseCsv(text: string): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    const next = text.charAt(i + 1);
    if (quoted && char === '"' && next === '"') {
      cell += '"';
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && char === ',') {
      line.push(cell);
      cell = '';
    } else if (!quoted && char === '\r' && next === '\n') {
      lines.push([...line, cell]);
      line = [];
      cell = '';
      i += 1;
    } else {
      cell += char;
    }
  }
  return [...lines, [...line, cell]];
}

/** The file of these rows, read back: what it says about itself, an empty line, the heads, the rows, the totals. */
function exported(rows: readonly RegisterRow[], over: Partial<ListExportInput> = {}) {
  const input = { rows, columns: COLUMN_IDS, ctx: context(), period: 'דצמבר 2026', view: null, filters: [], generatedAt: NOW };
  const { filename, text } = listCsv({ ...input, ...over });
  const lines = parseCsv(text);
  const blank = lines.findIndex((cells) => cells.length === 1 && cells[0] === '');
  const [heads = [], ...below] = lines.slice(blank + 1);
  const body = below.slice(0, -1);
  const totals = below.at(-1) ?? [];
  return {
    filename,
    text,
    about: lines.slice(0, blank),
    heads,
    body,
    totals,
    column: (head: string) => body.map((cells) => cells[heads.indexOf(head)]),
    total: (head: string) => totals[heads.indexOf(head)],
  };
}

const SUPPLIER = 'ספק';
const NUMBER = 'מספר';
const TOTAL = 'סכום כולל מע״מ (₪)';
const WHO = 'אצל מי ולמה';
const GAP = 'פער לפני מע״מ (₪)';
const GAP_INCL = 'פער כולל מע״מ (₪)';
const GAP_VAT = 'פער, מע״מ בלבד (₪)';
/** An amount that was not read yet: an empty cell would read as "no amount", and 0 as an amount. */
const UNKNOWN = 'לא זמין';

/** A possible duplicate: its gap is its own total, incl. VAT. */
const duplicate = (total: number) =>
  makeRow({ state: 'held_duplicate', tab: 'held', place: 'dup', totalInclVatAgorot: total, gapAgorot: total });

/** An open gap of these parts, by VAT basis. */
const open = (parts: Partial<AgorotByBasis>, total = 118_000) =>
  makeOpenRow({ openAgorot: agorot(parts) }, { totalInclVatAgorot: total });

describe('the rows and the columns of the file', () => {
  it('holds every row of the view, not one page of 50, in the order of the list', () => {
    // 37 has no factor in common with 120, so this is every number once, in no order.
    const numbers = Array.from({ length: 120 }, (_, i) => `T-${2001 + ((i * 37) % 120)}`);
    const file = exported(numbers.map((invoiceNumber) => makeRow({ invoiceNumber })));
    expect(file.column(NUMBER)).toEqual(numbers);
  });

  it('writes a row as the list reads: dd.MM.yyyy, plain shekels, the words of the cells', () => {
    const row = makeOpenRow(
      { openAgorot: agorot({ excl: 4_250 }) },
      {
        supplierName: 'ספק ב',
        invoiceNumber: 'T-3001',
        invoiceDate: new Date('2026-12-26T07:30:00Z'),
        totalInclVatAgorot: 123_456,
        payBy: { date: '2027-01-15', source: 'agreed', late: false },
      },
    );
    const file = exported([row]);
    expect(file.heads).toEqual([SUPPLIER, NUMBER, 'תאריך', TOTAL, 'לתשלום עד', 'מצב', WHO, GAP]);
    expect(file.body).toEqual([['ספק ב', 'T-3001', '26.12.2026', '1234.56', '15.01.2027', 'פער פתוח', 'אצל הבעלים · 10 ימים', '42.5']]);
  });

  it('holds only the columns that are visible, in the rows and in the totals', () => {
    const file = exported([open({ excl: 4_250 })], { columns: ['supplier', 'number', 'who'] });
    expect(file.heads).toEqual([SUPPLIER, NUMBER, WHO]);
    expect(file.body.map((cells) => cells.length)).toEqual([3]);
    expect(file.totals).toEqual(['סך הכול, חשבונית אחת', '', '']);
  });

  it('is written in the language of the screen', () => {
    const file = exported([duplicate(118_000), open({ vat: 1_700 })], { ctx: context({ locale: 'en' }) });
    expect(file.about.map(([label]) => label)).toEqual(['Invoices of the month', 'Period', 'Scope', 'Filters', 'Generated']);
    expect(file.heads.slice(-3)).toEqual(['Gap before VAT (₪)', 'Gap incl. VAT (₪)', 'Gap, VAT only (₪)']);
    expect(file.totals[0]).toBe('Total, 2 invoices');
  });

  it('keeps a name with a comma, quotes or a line break in one cell', () => {
    const supplierName = 'ספק "א", סניף\nצפון';
    expect(exported([makeRow({ supplierName })]).column(SUPPLIER)).toEqual([supplierName]);
  });
});

describe('a gap on another VAT basis', () => {
  it('has no column of its own when every gap is before VAT', () => {
    const { heads } = exported([open({ excl: 4_250 }), makeRow()]);
    expect(heads).toContain(GAP);
    expect(heads).not.toContain(GAP_INCL);
    expect(heads).not.toContain(GAP_VAT);
  });

  it('of a possible duplicate stands under "incl. VAT", and only there', () => {
    const file = exported([duplicate(118_000), open({ excl: 4_250 })]);
    expect(file.column(GAP_INCL)).toEqual(['1180', '']);
    expect(file.column(GAP)).toEqual(['', '42.5']);
    expect(file.heads).not.toContain(GAP_VAT);
  });

  it('of a VAT mismatch stands under "VAT only", beside the part before VAT', () => {
    const file = exported([open({ excl: 4_250, vat: 1_700 }), makeRow()]);
    expect(file.column(GAP_VAT)).toEqual(['17', '']);
    expect(file.column(GAP)).toEqual(['42.5', '']);
    expect(file.heads).not.toContain(GAP_INCL);
  });

  it('is hidden together with the gap column', () => {
    const { heads } = exported([duplicate(118_000), open({ vat: 1_700 })], { columns: ['supplier', 'total', 'who'] });
    expect(heads).toEqual([SUPPLIER, TOTAL, WHO]);
  });
});

describe('the totals row', () => {
  /** Amounts that a sum of shekels, and not of agorot, gets wrong (100.1 + 200.2 is 300.29999999999995). */
  const mixed = () => [
    open({ excl: 1_010 }, 10_010),
    open({ excl: 2_020, vat: 510 }, 20_020),
    open({ vat: 1_020 }, 0),
    duplicate(5_110),
    duplicate(7_220),
    // Decided, so no longer open: the row still prints its gap.
    makeRow({ state: 'claim_open', totalInclVatAgorot: 5_000, gapAgorot: 4_040, lastDecision: makeDecision({ amountAgorot: 4_040 }) }),
    makeRow({ totalInclVatAgorot: -2_360 }),
  ];
  /** The unread invoice of `mixed()` says "not available" and adds nothing. */
  const agorotOf = (cell: string | undefined) => (cell === UNKNOWN ? 0 : Math.round(Number(cell) * 100));

  it.each([
    [TOTAL, 450],
    [GAP, 70.7],
    [GAP_INCL, 123.3],
    [GAP_VAT, 15.3],
  ])('equals the sum of the cells of the money column: %s', (head, sum) => {
    const file = exported(mixed());
    expect(Number(file.total(head))).toBe(sum);
    expect(file.column(head).reduce((n, cell) => n + agorotOf(cell), 0)).toBe(agorotOf(file.total(head)));
  });

  it('is a real 0, not an empty cell, when the known totals cancel out', () => {
    const file = exported([makeRow({ totalInclVatAgorot: 23_600 }), makeRow({ totalInclVatAgorot: -23_600 })]);
    expect(file.total(TOTAL)).toBe('0');
  });

  it('names how many invoices it sums, and holds nothing in the columns of words', () => {
    const { totals } = exported(mixed());
    expect(totals.slice(0, 3)).toEqual(['סך הכול, 7 חשבוניות', '', '']);
    expect(totals.slice(4, 7)).toEqual(['', '', '']);
  });
});

describe('an amount that is not known, and a gap that is not there', () => {
  it('says that an unknown total is not available, never 0, and leaves it out of the sum', () => {
    const file = exported([makeRow({ totalInclVatAgorot: 0 }), makeRow({ totalInclVatAgorot: 118_000 })]);
    expect(file.column(TOTAL)).toEqual([UNKNOWN, '1180']);
    expect(file.total(TOTAL)).toBe('1180');
  });

  it('leaves the sum empty, never 0, when no total is known', () => {
    expect(exported([makeRow({ totalInclVatAgorot: 0 })]).total(TOTAL)).toBe('');
  });

  it('leaves an absent gap empty, never 0, in the row and in the totals', () => {
    const waiting = makeRow({ state: 'in_ocr', tab: 'awaiting', place: 'wait', gapAgorot: 4_250 });
    const file = exported([makeRow(), waiting]);
    expect(file.column(GAP)).toEqual(['', '']);
    expect(file.total(GAP)).toBe('');
  });

  it('writes a credit note as a negative number that a sheet can sum, and takes it off the total', () => {
    const file = exported([makeRow({ totalInclVatAgorot: 118_000 }), makeRow({ totalInclVatAgorot: -23_650 })]);
    expect(file.column(TOTAL)).toEqual(['1180', '-236.5']);
    expect(file.total(TOTAL)).toBe('943.5');
  });
});

describe('invisible direction marks', () => {
  it('are taken out of the amounts in a Hebrew sentence', () => {
    const reason = { ruleId: 'cumulative-medium', kind: 'medium', blockPricePercent: null, bandAgorot: { min: 5_000, max: 30_000 } } as const;
    const file = exported([makeOpenRow({ severity: 'warn', reason })]);
    expect(file.column(WHO)[0]).toMatch(/50.*300/);
    expect(file.text).not.toMatch(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/);
  });

  it.each([
    ['the marks U+200E and U+200F', '\u200E\u200F'],
    ['the isolates U+2066 to U+2069', '\u2066\u2067\u2068\u2069'],
    ['the embeddings and overrides U+202A to U+202E', '\u202A\u202B\u202C\u202D\u202E'],
    ['the Arabic letter mark U+061C', '\u061C'],
  ])('are taken out of a name and a number: %s', (_name, marks) => {
    const file = exported([makeRow({ supplierName: `${marks}ספק א${marks}`, invoiceNumber: `${marks}T-3001${marks}` })]);
    expect(file.body[0]?.slice(0, 2)).toEqual(['ספק א', 'T-3001']);
  });
});

describe('what the file says about itself', () => {
  it('holds the month, the place, the filters in force and the time in Israel', () => {
    const generatedAt = new Date('2026-12-31T08:05:00Z');
    const { about } = exported([makeRow()], { period: 'נובמבר 2026', view: 'paid', filters: ['ספק א', 'T-10'], generatedAt });
    expect(about).toEqual([
      ['רשימת החשבוניות של החודש'],
      ['תקופה', 'נובמבר 2026'],
      ['היקף', 'שולמו'],
      ['סינון', 'ספק א · T-10'],
      ['הופק', '31.12.2026 10:05 (Asia/Jerusalem)'],
    ]);
  });

  // Whoever gets the file is not whoever made it: "אצלכם" would be wrong there.
  it.each<[ViewParam | null, string, string]>([
    [null, 'כל החודש', 'The whole month'],
    ['r-owner', 'אצל הבעלים', 'With the owner'],
    ['r-manager', 'אצל הניהול', 'With management'],
    ['ok', 'בלי פער פתוח', 'No open gap'],
    ['review', 'אצל הבעלים, אצל הניהול, אצל הנהלת החשבונות', 'With the owner, With management, With bookkeeping'],
    ['noAllocation', 'ללא מספר הקצאה', 'No allocation number'],
  ])('names its place for every reader, and the role of whoever made it too: %s', (view, he, en) => {
    const scope = (locale: Locale) =>
      exported([makeRow()], { view, ctx: context({ viewer: 'owner', locale }) }).about.find(([name]) => name === (locale === 'he' ? 'היקף' : 'Scope'))?.[1];
    expect([scope('he'), scope('en')]).toEqual([he, en]);
  });

  it('says that nothing is filtered', () => {
    expect(exported([makeRow()], { filters: [] }).about).toContainEqual(['סינון', 'ללא']);
  });

  it.each([
    ['in the middle of the day', '2026-12-31T10:00:00Z', 'invoice-register-31-12-2026.csv'],
    ['just after midnight in winter, the day before in UTC', '2026-11-30T22:30:00Z', 'invoice-register-01-12-2026.csv'],
    ['just after midnight in summer, the day before in UTC', '2026-07-14T21:30:00Z', 'invoice-register-15-07-2026.csv'],
    ['just after midnight on 1 January', '2026-12-31T22:30:00Z', 'invoice-register-01-01-2027.csv'],
  ])('is named by the day in Israel: %s', (_when, at, filename) => {
    expect(exported([makeRow()], { generatedAt: new Date(at) }).filename).toBe(filename);
  });
});

describe('a text that a sheet would run as a formula', () => {
  it.each(['=1+1', '+1+1', '-1+1', '@SUM(1)'])('is written as text: a supplier named %s', (supplierName) => {
    expect(exported([makeRow({ supplierName })]).column(SUPPLIER)).toEqual([`'${supplierName}`]);
  });

  it.each<[string, (text: string) => string | undefined]>([
    ['a supplier name', (supplierName) => exported([makeRow({ supplierName })]).column(SUPPLIER)[0]],
    ['an invoice number', (invoiceNumber) => exported([makeRow({ invoiceNumber })]).column(NUMBER)[0]],
    ['the search', (query) => exported([makeRow()], { filters: [query] }).about[3]?.[1]],
  ])('is written as text also behind an invisible mark: %s', (_where, cellOf) => {
    const cell = cellOf('\u200F=1+1');
    expect(cell).toContain('=1+1');
    expect(cell).not.toMatch(/^[=+\-@]/);
  });
});
