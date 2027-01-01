import { describe, expect, it } from 'vitest';
import type { AgorotByBasis, DecisionRecord } from '@/lib/invoices/types';
import { stripIsolates } from '@/lib/i18n/translate';
import { formatIls } from '@/lib/money';
import {
  gapLines,
  gapParts,
  hasOpenGapWithoutAmount,
  isGapOpen,
  knownTotal,
  listTotals,
  onlyToLink,
  stillOpenText,
  wholeBases,
} from '../gaps';
import type { RegisterRow } from '../model';
import { agorot, makeDecision, makeOpenRow, makeRow } from './make-row';

/**
 * INV-02 · the gap a row prints, by VAT basis, and the totals under the rows (SPEC §2.4, §3.6).
 * Integer agorot, typed by hand: `excl` is before VAT, `incl` includes it (a possible duplicate),
 * `vat` is the VAT itself (a VAT mismatch). The server's `gapAgorot` adds all three.
 */

/** A possible duplicate of ₪1,180.00: its gap is its own total. */
const COPY = { state: 'held_duplicate', tab: 'held', gapAgorot: 118_000 } as const satisfies Partial<RegisterRow>;

/** An invoice with nothing open: the whole gap, and the last decision on it. */
const decidedRow = (gapAgorot: number, decision: Partial<DecisionRecord>) =>
  makeRow({ state: 'claim_open', gapAgorot, lastDecision: makeDecision(decision) });

/** An invoice with a gap still open (`open`) after an earlier decision: the whole gap, and that decision. */
const partlyDecidedRow = (open: Partial<AgorotByBasis>, gapAgorot: number, decision: Partial<DecisionRecord>) =>
  makeOpenRow({ openAgorot: agorot(open) }, { gapAgorot, lastDecision: makeDecision(decision) });

describe('which rows print a gap', () => {
  it.each<[string, RegisterRow]>([
    ['an invoice included in another', makeRow({ state: 'included', tab: 'included', place: null, gapAgorot: 3_000 })],
    ['an invoice being read', makeRow({ state: 'in_ocr', tab: 'awaiting', place: 'wait', gapAgorot: 3_000 })],
    ['an invoice that waits for the count', makeRow({ state: 'awaiting_count', tab: 'held', place: 'wait', gapAgorot: 3_000 })],
    ['an invoice that waits to be linked', makeRow({ state: 'awaiting_link', tab: 'awaiting', place: 'wait', gapAgorot: 3_000 })],
    ['an invoice with a gap of 0', makeRow({ gapAgorot: 0 })],
    ['an open gap with no ₪', makeOpenRow({ openAgorot: agorot() }, { state: 'clean', tab: 'matched' })],
    ['a credit note, whose gap arrives negative', makeRow({ totalInclVatAgorot: -35_400, gapAgorot: -35_400 })],
  ])('%s prints none', (_name, row) => {
    expect(gapParts(row)).toBeNull();
  });

  it.each<[string, RegisterRow]>([
    ['an open gap', makeOpenRow({ openAgorot: agorot({ excl: 4_000 }) })],
    ['a gap that was decided', decidedRow(4_000, { amountAgorot: 4_000 })],
    ['two decided gaps, of which the row keeps only the last', decidedRow(4_000, { amountAgorot: 2_500 })],
    ['a gap of the past on a paid invoice', makeRow({ state: 'paid', tab: 'paid', place: 'paid', gapAgorot: 4_000 })],
  ])('%s prints, before VAT', (_name, row) => {
    expect(gapParts(row)).toEqual({ excl: 4_000, incl: 0, vat: 0 });
  });
});

describe('each VAT basis is kept apart', () => {
  it('an open VAT mismatch is the VAT itself, not a gap before VAT', () => {
    expect(gapParts(makeOpenRow({ openAgorot: agorot({ vat: 1_700 }) }))).toEqual({ excl: 0, incl: 0, vat: 1_700 });
  });

  it('open gaps on two bases are not added up', () => {
    expect(gapParts(makeOpenRow({ openAgorot: agorot({ excl: 3_000, vat: 1_700 }) }))).toEqual({ excl: 3_000, incl: 0, vat: 1_700 });
  });

  it('a VAT mismatch that was decided is still the VAT itself', () => {
    expect(gapParts(decidedRow(1_700, { amountAgorot: 1_700, basis: 'vat' }))).toEqual({ excl: 0, incl: 0, vat: 1_700 });
  });

  it.each<[string, RegisterRow]>([
    ['nobody decided it yet', makeOpenRow({ role: 'bookkeeper', mine: false, openAgorot: agorot({ incl: 118_000 }) }, COPY)],
    ['nothing of it can be claimed yet', makeOpenRow({ openAgorot: agorot() }, COPY)],
    ['it has a price gap too', makeOpenRow({ openCount: 2, openAgorot: agorot({ excl: 5_000, incl: 113_000 }) }, COPY)],
    [
      'it was confirmed as a copy',
      makeRow({ ...COPY, place: 'dup', lastDecision: makeDecision({ result: 'duplicate_held', amountAgorot: 118_000, basis: 'incl' }) }),
    ],
  ])('a held copy prints its own total, incl. VAT: %s', (_when, row) => {
    expect(gapParts(row)).toEqual({ excl: 0, incl: 118_000, vat: 0 });
  });

  it('a copy that was paid all the same keeps its ₪ incl. VAT', () => {
    const lastDecision = makeDecision({ result: 'duplicate_held', amountAgorot: 118_000, basis: 'incl' });
    const row = makeRow({ state: 'paid', tab: 'paid', place: 'paid', gapAgorot: 118_000, lastDecision });
    expect(gapParts(row)).toEqual({ excl: 0, incl: 118_000, vat: 0 });
  });
});

describe('an open gap and a decision on the same invoice', () => {
  it('a VAT mismatch decided earlier is taken out of the gap before VAT', () => {
    const row = partlyDecidedRow({ excl: 2_000 }, 3_700, { result: 'as_billed', amountAgorot: 1_700, basis: 'vat' });
    expect(gapParts(row)).toEqual({ excl: 2_000, incl: 0, vat: 1_700 });
  });

  it('a gap decided before VAT stays apart from an open VAT mismatch', () => {
    expect(gapParts(partlyDecidedRow({ vat: 1_700 }, 4_700, { amountAgorot: 3_000 }))).toEqual({ excl: 3_000, incl: 0, vat: 1_700 });
  });

  it('an open gap and a decided one, both before VAT, are one amount', () => {
    expect(gapParts(partlyDecidedRow({ excl: 2_000 }, 5_000, { amountAgorot: 3_000 }))).toEqual({ excl: 5_000, incl: 0, vat: 0 });
  });

  it('an open part including VAT is taken off the gap, and the decided rest is before VAT', () => {
    expect(gapParts(partlyDecidedRow({ incl: 118_000 }, 120_000, { amountAgorot: 2_000 }))).toEqual({ excl: 2_000, incl: 118_000, vat: 0 });
  });

  it('an open VAT mismatch and a decided one are one amount of VAT', () => {
    const row = partlyDecidedRow({ vat: 1_000 }, 2_700, { amountAgorot: 1_700, basis: 'vat' });
    expect(gapParts(row)).toEqual({ excl: 0, incl: 0, vat: 2_700 });
  });

  it('a decision bigger than what is left of the gap takes only what is left', () => {
    const row = partlyDecidedRow({ excl: 2_000 }, 3_000, { amountAgorot: 1_700, basis: 'vat' });
    expect(gapParts(row)).toEqual({ excl: 2_000, incl: 0, vat: 1_000 });
  });

  it('what the last decision does not explain is before VAT', () => {
    expect(gapParts(decidedRow(6_000, { amountAgorot: 1_700, basis: 'vat' }))).toEqual({ excl: 4_300, incl: 0, vat: 1_700 });
  });

  it('a duplicate that was waived is no part of the gap: what is left stays before VAT', () => {
    // The server's gap leaves a waived duplicate out, so ₪40.00 is the price gap that was decided before it.
    const row = decidedRow(4_000, { result: 'not_duplicate', role: 'bookkeeper', amountAgorot: 118_000, basis: 'incl' });
    expect(gapParts(row)).toEqual({ excl: 4_000, incl: 0, vat: 0 });
  });

  it('reading the gap of a row changes nothing in the row', () => {
    const row = partlyDecidedRow({ excl: 2_000 }, 3_700, { amountAgorot: 1_700, basis: 'vat' });
    gapParts(row);
    expect(row.holding?.openAgorot).toEqual({ excl: 2_000, incl: 0, vat: 0 });
  });
});

describe('the total of an invoice', () => {
  it('0 means it was not read yet: unknown', () => {
    expect(knownTotal(makeRow({ totalInclVatAgorot: 0 }))).toBeNull();
  });

  it("a credit note's negative total is a real amount", () => {
    expect(knownTotal(makeRow({ totalInclVatAgorot: -35_400 }))).toBe(-35_400);
  });
});

const NO_GAP: AgorotByBasis = agorot();

describe('the totals under the rows', () => {

  it('are the sums of what the rows print, each VAT basis by itself', () => {
    const rows = [
      makeOpenRow({ openAgorot: agorot({ excl: 10_000 }) }, { totalInclVatAgorot: 118_000 }),
      makeOpenRow({ openAgorot: agorot({ excl: 2_500, vat: 1_700 }) }, { totalInclVatAgorot: 23_600 }),
      { ...decidedRow(4_000, { amountAgorot: 4_000 }), totalInclVatAgorot: 59_000 },
      makeRow({ ...COPY, place: 'dup', totalInclVatAgorot: 35_400, gapAgorot: 35_400 }),
      makeRow({ totalInclVatAgorot: 11_800 }),
    ];
    expect(listTotals(rows)).toEqual({
      count: 5,
      totalAgorot: 247_800,
      gap: { excl: 16_500, incl: 35_400, vat: 1_700 },
      open: { excl: 12_500, incl: 0, vat: 1_700 },
      decided: true,
    });
  });

  it('a paper ruled a copy is listed, but its ₪ is in no sum (AU-10)', () => {
    const copy = makeRow({ state: 'held_duplicate', tab: 'review', place: 'dup', confirmedCopy: true });
    expect(listTotals([makeRow(), copy])).toMatchObject({ count: 2, totalAgorot: 118_000 });
    expect(listTotals([copy]).totalAgorot).toBeNull();
  });

  it("a supplier's credit note is listed, but it is in no sum; a recorded one is no invoice to count", () => {
    const waiting = makeRow({ state: 'awaiting_link', tab: 'awaiting', place: 'wait', notPurchase: true, creditNote: 'waiting' });
    const recorded = makeRow({ state: 'included', tab: 'included', place: null, notPurchase: true, creditNote: 'recorded' });
    expect(listTotals([makeRow(), waiting])).toMatchObject({ count: 2, totalAgorot: 118_000 });
    expect(listTotals([makeRow(), recorded])).toMatchObject({ count: 1, totalAgorot: 118_000 });
  });

  it('an invoice that was not read yet is counted, and its total is left out', () => {
    const beingRead = makeRow({ state: 'in_ocr', tab: 'awaiting', place: 'wait', totalInclVatAgorot: 0 });
    const rows = [makeRow({ totalInclVatAgorot: 118_000 }), beingRead];
    expect(listTotals(rows)).toEqual({ count: 2, totalAgorot: 118_000, gap: NO_GAP, open: NO_GAP, decided: false });
  });

  it.each<[string, RegisterRow[], number]>([
    ['no invoice was read yet', [makeRow({ totalInclVatAgorot: 0 }), makeRow({ totalInclVatAgorot: 0 })], 2],
    ['there is no invoice', [], 0],
  ])('the sum is unknown, never ₪0, when %s', (_when, rows, count) => {
    expect(listTotals(rows)).toEqual({ count, totalAgorot: null, gap: NO_GAP, open: NO_GAP, decided: false });
  });

  it('a credit note is taken off the sum', () => {
    expect(listTotals([makeRow({ totalInclVatAgorot: 118_000 }), makeRow({ totalInclVatAgorot: -35_400 })]).totalAgorot).toBe(82_600);
  });

  it('known totals that cancel out are a real 0, not unknown', () => {
    expect(listTotals([makeRow({ totalInclVatAgorot: 35_400 }), makeRow({ totalInclVatAgorot: -35_400 })]).totalAgorot).toBe(0);
  });

  it('an invoice that waits adds its total, and neither a gap nor an open part', () => {
    const waiting = makeOpenRow({ openAgorot: agorot({ excl: 3_000 }) }, { state: 'awaiting_link', tab: 'awaiting', place: 'wait' });
    expect(listTotals([waiting])).toEqual({ count: 1, totalAgorot: 118_000, gap: NO_GAP, open: NO_GAP, decided: false });
  });

  it('the open part keeps each VAT basis apart too', () => {
    const rows = [
      makeOpenRow({ openAgorot: agorot({ excl: 3_000, vat: 1_700 }) }),
      makeOpenRow({ role: 'bookkeeper', mine: false, openAgorot: agorot({ incl: 118_000 }) }, COPY),
    ];
    expect(listTotals(rows)).toMatchObject({ open: { excl: 3_000, incl: 118_000, vat: 1_700 }, decided: false });
  });

  it('of a gap that was decided in part, only what is open counts as open', () => {
    const row = partlyDecidedRow({ excl: 2_000 }, 5_000, { amountAgorot: 3_000 });
    expect(listTotals([row])).toMatchObject({ gap: { excl: 5_000 }, open: { excl: 2_000 }, decided: true });
  });

  it('the price gap of a held copy is inside its total incl. VAT, so it is no open part before VAT', () => {
    const copy = makeOpenRow({ openCount: 2, openAgorot: agorot({ excl: 5_000, incl: 113_000 }) }, COPY);
    const rows = [makeOpenRow({ openAgorot: agorot({ excl: 10_000 }) }), copy];
    const both = { excl: 10_000, incl: 118_000, vat: 0 };
    expect(listTotals(rows)).toMatchObject({ gap: both, open: both, decided: false });
  });

  it('so is the VAT mismatch of a held copy', () => {
    const copy = makeOpenRow({ openCount: 2, openAgorot: agorot({ incl: 116_300, vat: 1_700 }) }, COPY);
    expect(listTotals([copy])).toMatchObject({ gap: { incl: 118_000 }, open: { excl: 0, incl: 118_000, vat: 0 } });
  });

  it('a held copy that cannot be claimed on yet is less open than its gap, but nobody decided it', () => {
    expect(listTotals([makeOpenRow({ openAgorot: agorot() }, COPY)])).toMatchObject({ open: NO_GAP, decided: false });
  });

  it('a decision that is no part of the gap leaves the whole gap open', () => {
    const lastDecision = makeDecision({ result: 'not_duplicate', amountAgorot: 118_000, basis: 'incl' });
    const row = makeOpenRow({ openAgorot: agorot({ excl: 4_000 }) }, { lastDecision });
    expect(listTotals([row])).toMatchObject({ gap: { excl: 4_000 }, open: { excl: 4_000 }, decided: false });
  });
});

const ils = (shekels: number, locale: 'he' | 'en' = 'he') => formatIls(shekels, { maximumFractionDigits: 2, locale });

describe('what is still open, under the sum of the gaps', () => {
  const priced = (excl: number) => makeOpenRow({ openAgorot: agorot({ excl }) });
  const credited = decidedRow(7_200, { amountAgorot: 7_200 });
  const duplicate = makeOpenRow({ role: 'bookkeeper', mine: false, openAgorot: agorot({ incl: 118_000 }) }, COPY);
  const said = (rows: RegisterRow[], underHead = true) => {
    const text = stillOpenText(listTotals(rows), 'he', underHead);
    return text == null ? null : stripIsolates(text);
  };

  it.each<[string, RegisterRow[]]>([
    ['nothing was decided', [priced(3_870), makeRow()]],
    ['everything was decided', [credited, makeRow()]],
    ['no row prints a gap', [makeRow()]],
    ['a held copy cannot be claimed on yet, and nobody decided it', [priced(3_870), makeOpenRow({ openAgorot: agorot() }, COPY)]],
  ])('is not said when %s', (_when, rows) => {
    expect(said(rows)).toBeNull();
  });

  it.each<[string, RegisterRow[], string]>([
    ['another invoice was decided', [priced(3_870), credited], `פתוח ${ils(38.7)}`],
    ['part of the same invoice was decided', [partlyDecidedRow({ excl: 2_000 }, 5_000, { amountAgorot: 3_000 })], `פתוח ${ils(20)}`],
    [
      'it is on two VAT bases: each with its own',
      [priced(3_870), credited, duplicate],
      `פתוח ${ils(38.7)} לפני מע״מ · ${ils(1180)} כולל מע״מ`,
    ],
    ['it is only on another basis than the head says', [credited, duplicate], `פתוח ${ils(1180)} כולל מע״מ`],
    [
      'the price gap of a held copy was credited, and the copy is open',
      [partlyDecidedRow({ incl: 113_000 }, 118_000, { amountAgorot: 5_000 })].map((row) => ({ ...row, ...COPY })),
      `פתוח ${ils(1130)} כולל מע״מ`,
    ],
  ])('is said once part of them is decided: %s', (_when, rows, text) => {
    expect(said(rows)).toBe(text);
  });

  it('names its VAT basis where no head does, on a phone', () => {
    expect(said([priced(3_870), credited], false)).toBe(`פתוח ${ils(38.7)} לפני מע״מ`);
  });

  it('is said in English too', () => {
    expect(stripIsolates(stillOpenText(listTotals([priced(3_870), credited]), 'en', true) ?? '')).toBe(`Open: ${ils(38.7, 'en')}`);
  });

  it('on two bases says "open" before both of them, so that it is not said of the last one alone', () => {
    const totals = listTotals([priced(3_870), credited, makeOpenRow({ openAgorot: agorot({ incl: 118_000 }) }, COPY)]);
    expect(stripIsolates(stillOpenText(totals, 'he', true) ?? '')).toBe(`פתוח ${ils(38.7)} לפני מע״מ · ${ils(1180)} כולל מע״מ`);
    expect(stripIsolates(stillOpenText(totals, 'en', true) ?? '')).toBe(`Open: ${ils(38.7, 'en')} before VAT · ${ils(1180, 'en')} incl. VAT`);
  });
});

describe('a gap in print', () => {
  it('is one line for each VAT basis, the one before VAT first', () => {
    expect(gapLines({ excl: 3_000, incl: 118_000, vat: 1_700 }, 'he')).toEqual([
      { basis: 'excl', agorot: 3_000, label: 'פער לפני מע״מ', beside: null },
      { basis: 'incl', agorot: 118_000, label: 'פער כולל מע״מ', beside: 'כולל מע״מ' },
      { basis: 'vat', agorot: 1_700, label: 'פער, מע״מ בלבד', beside: 'מע״מ בלבד' },
    ]);
  });

  it('says in English too what each amount is', () => {
    expect(gapLines({ excl: 3_000, incl: 118_000, vat: 1_700 }, 'en').map((line) => [line.label, line.beside])).toEqual([
      ['Gap before VAT', null],
      ['Gap incl. VAT', 'incl. VAT'],
      ['Gap, VAT only', 'VAT only'],
    ]);
  });

  it('has no line for a basis with no ₪', () => {
    expect(gapLines(agorot({ vat: 1_700 }), 'he').map((line) => line.basis)).toEqual(['vat']);
  });
});

describe('a text as it is drawn', () => {
  it.each([
    ['he', 'פער של 30.00 לפני מע״מ · 1,180.00 כולל מע״מ · 17.00 מע״מ', 'פער של 30.00 לפני_מע״מ · 1,180.00 כולל_מע״מ · 17.00 מע״מ'],
    ['en', 'Gaps of 30.00 before VAT · 1,180.00 incl. VAT · 17.00 VAT', 'Gaps of 30.00 before_VAT · 1,180.00 incl._VAT · 17.00 VAT'],
    ['he', 'אין פערים פתוחים', 'אין פערים פתוחים'],
  ] as const)('%s: a VAT basis is one piece, and the line may break anywhere else: %s', (locale, text, drawn) => {
    expect(wholeBases(text, locale).replaceAll('\u00a0', '_')).toBe(drawn);
  });
});

describe('whether the gap a row prints is still open', () => {
  it.each<[string, RegisterRow, boolean]>([
    ['an open gap', makeOpenRow(), true],
    ['an open gap of the VAT alone', makeOpenRow({ openAgorot: agorot({ vat: 1_700 }) }), true],
    ['one that is open beside one that was decided', partlyDecidedRow({ excl: 3_000 }, 7_000, { amountAgorot: 4_000 }), true],
    ['a possible duplicate', makeOpenRow({ openAgorot: agorot({ incl: 118_000 }) }, COPY), true],
    // With no order the server counts no open ₪ for it, and its total is still to be decided.
    ['a possible duplicate that has no order', makeOpenRow({ openAgorot: agorot() }, COPY), true],
    ['a decided gap', decidedRow(4_000, { amountAgorot: 4_000 }), false],
    // What is open there is the unit of a line: the ₪ belong to the gap that was decided.
    ['a decided gap beside an open one with no ₪', partlyDecidedRow({}, 4_000, { amountAgorot: 4_000 }), false],
    ['no gap', makeRow(), false],
  ])('%s: %s', (_what, row, isOpen) => {
    expect(isGapOpen(row)).toBe(isOpen);
  });
});

describe('an invoice whose open gaps carry no ₪', () => {
  it.each<[string, RegisterRow, boolean]>([
    ['none of its open gaps does', makeOpenRow({ openAgorot: agorot() }), true],
    ['they do, before VAT', makeOpenRow({ openAgorot: agorot({ excl: 1 }) }), false],
    ['they do, including VAT', makeOpenRow({ openAgorot: agorot({ incl: 1 }) }), false],
    ['they do, the VAT alone', makeOpenRow({ openAgorot: agorot({ vat: 1 }) }), false],
    ['nothing is open', makeRow(), false],
  ])('%s: %s', (_what, row, without) => {
    expect(hasOpenGapWithoutAmount(row)).toBe(without);
  });
});

describe('a gap "להחלטה" does not lead to', () => {
  const WAITS = { state: 'awaiting_link', tab: 'awaiting', place: 'wait' } as const satisfies Partial<RegisterRow>;
  const duplicateRule = { ruleId: 'duplicate-invoice', kind: 'duplicate', blockPricePercent: null, bandAgorot: null } as const;

  it.each<[string, RegisterRow, boolean]>([
    ['an invoice that waits to be linked: linked, or paid as billed', makeOpenRow({ openAgorot: agorot() }, WAITS), false],
    ['an invoice that waits for its count', makeOpenRow({ openAgorot: agorot() }, { ...WAITS, state: 'awaiting_count' }), true],
    ['a held copy whose own gap is that it has no order', makeOpenRow({ openAgorot: agorot() }, COPY), true],
    ['the same copy for the bookkeeper: is it a duplicate?', makeOpenRow({ openAgorot: agorot(), reason: duplicateRule }, COPY), false],
    ['a held copy with a gap of ₪', makeOpenRow({ openAgorot: agorot({ vat: 1_700 }) }, COPY), false],
    ['a gap with no ₪ on another invoice', makeOpenRow({ openAgorot: agorot() }), false],
    ['a gap of ₪', makeOpenRow(), false],
    ['a held copy with nothing open', makeRow(COPY), false],
  ])('%s: %s', (_what, row, linked) => {
    expect(onlyToLink(row)).toBe(linked);
  });
});
