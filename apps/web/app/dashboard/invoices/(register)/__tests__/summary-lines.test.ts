import { describe, expect, it } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import { stripIsolates } from '@/lib/i18n/translate';
import type { QueueRow } from '@/lib/invoices/types';
import { formatIls } from '@/lib/money';
import { gapLinesOf, gapLinesText } from '../summary-lines';
import { makeArrivalGap, makeDuplicateGap, makeGap, makePriceGap, makeVatGap, NEVER_PRINTED, NO_LINE } from './make-gap';

/**
 * INV-02 · the two calculation lines of a gap in the summary of a row (SPEC §3.7): what differs, and
 * the ₪ that can be claimed. Without other words a case is `makeGap()`, billed 12 kg over 7 kg
 * received at ₪20.00, or `makePriceGap()`, ₪55.00 in place of ₪50.00 on 20 kg: ₪100.00 each.
 */

const LOCALES = ['he', 'en'] as const satisfies readonly Locale[];

/** ₪ as the screen prints it; a unit price keeps up to four decimals. */
const ils = (shekels: number, locale: Locale = 'he', digits = 2) => formatIls(shekels, { maximumFractionDigits: digits, locale });

type Lines = [first: string | null, second: string | null];

/** Both lines in words. Every case is read in both languages: neither may hold a ₪0 or an empty value. */
function linesOf(gap: QueueRow, { notCounted = null, locale = 'he' }: { notCounted?: boolean | null; locale?: Locale } = {}): Lines {
  const lines = gapLinesOf(gap, notCounted);
  const texts = (each: Locale): Lines => {
    const { first, second } = gapLinesText(lines, each);
    return [first && stripIsolates(first), second && stripIsolates(second)];
  };
  for (const text of LOCALES.flatMap(texts)) if (text != null) expect(text).not.toMatch(NEVER_PRINTED);
  return texts(locale);
}

const BILLED_12_RECEIVED_7 = 'חויבו 12 ק״ג, התקבלו 7 ק״ג';
const PRICE_55_FOR_50 = `${ils(55)} במקום ${ils(50)} לק״ג, 10% יותר`;
const gapOf = (shekels: number) => `פער של ${ils(shekels)} לפני מע״מ`;

describe('billed for more than was received', () => {
  it.each<[Locale, Lines]>([
    ['he', [BILLED_12_RECEIVED_7, `5 ק״ג × ${ils(20)} = ${ils(100)} לפני מע״מ`]],
    ['en', ['12 kg billed, 7 kg received', `5 kg × ${ils(20, 'en')} = ${ils(100, 'en')} before VAT`]],
  ])('says both quantities, then what was not received times its price (%s)', (locale, lines) => {
    expect(linesOf(makeGap(), { locale })).toEqual(lines);
  });

  it.each<[string, Partial<QueueRow>, Lines]>([
    [
      'the supplier writes the same unit with other quote marks: the unit of the order, and a calculation',
      { billedUnit: 'ק"ג' },
      [BILLED_12_RECEIVED_7, `5 ק״ג × ${ils(20)} = ${ils(100)} לפני מע״מ`],
    ],
    [
      'billed in grams and ordered in kilograms: the unit of the order, and the amount alone',
      { qtyBilled: '12000.000', billedUnit: 'גרם', unitPriceBilled: '0.0200' },
      [BILLED_12_RECEIVED_7, gapOf(100)],
    ],
    // The unit of the order is not known (the viewer may not see it): the bill's own unit is no word on what was received.
    ['no unit on the order, nothing converted: only the billed quantity has one', { orderedUnit: null }, ['חויבו 12 ק״ג, התקבלו 7', gapOf(100)]],
    [
      'no unit on the order and the bill was converted: numbers with no unit, never the wrong one',
      { orderedUnit: null, qtyBilled: '12000.000', billedUnit: 'גרם' },
      ['חויבו 12, התקבלו 7', gapOf(100)],
    ],
    ['no unit at all: numbers with no unit', { orderedUnit: null, billedUnit: null }, ['חויבו 12, התקבלו 7', gapOf(100)]],
    // Units the engine cannot convert: it compares the figures as they stand.
    [
      'billed by the piece and ordered by the crate: each quantity in its own unit',
      { billedUnit: "יח'", orderedUnit: 'ארגז', actualValue: '36.0000', qtyBilled: '36.000', expectedValue: '3.0000' },
      ["חויבו 36 יח', התקבלו 3 ארגז", gapOf(100)],
    ],
    [
      'the same unit in another spelling, or in the other language: the unit of the order for both',
      { billedUnit: 'kg', orderedUnit: 'קילו' },
      ['חויבו 12 קילו, התקבלו 7 קילו', gapOf(100)],
    ],
  ])('%s', (_name, over, lines) => {
    expect(linesOf(makeGap(over))).toEqual(lines);
  });

  describe('with "received 0" stored', () => {
    const none = { expectedValue: '0.0000', qtyReceived: '0.000', deltaAmount: '240.00', claimAgorot: 24_000 };

    it('says it when the line was counted', () => {
      const lines = ['חויבו 12 ק״ג, התקבלו 0 ק״ג', `12 ק״ג × ${ils(20)} = ${ils(240)} לפני מע״מ`];
      expect(linesOf(makeGap(none), { notCounted: false })).toEqual(lines);
    });

    it.each<[string, boolean | null]>([
      ['nobody counted the line', true],
      ['it is not known whether the line was counted', null],
    ])('says the amount alone when %s', (_when, notCounted) => {
      expect(linesOf(makeGap(none), { notCounted })).toEqual([null, gapOf(240)]);
    });
  });

  it('says no quantity of a line nobody counted, whatever was stored', () => {
    expect(linesOf(makeGap(), { notCounted: true })).toEqual([null, gapOf(100)]);
  });

  it.each<[string, string | null]>([
    ['is not stored', null],
    ['is all that was billed', '12.0000'],
    ['is more than what was billed', '14.0000'],
    ['is below 0', '-1.0000'],
  ])('says the amount alone when the received quantity %s', (_what, expectedValue) => {
    expect(linesOf(makeGap({ expectedValue }))).toEqual([null, gapOf(100)]);
  });
});

describe('a price above the agreed one', () => {
  it.each<[Locale, Lines]>([
    ['he', [PRICE_55_FOR_50, `20 ק״ג × ${ils(5)} = ${ils(100)} לפני מע״מ`]],
    ['en', [`${ils(55, 'en')} instead of ${ils(50, 'en')} per kg, 10% more`, `20 kg × ${ils(5, 'en')} = ${ils(100, 'en')} before VAT`]],
  ])('says both prices for the unit and the percent, then the quantity times the difference (%s)', (locale, lines) => {
    expect(linesOf(makePriceGap(), { locale })).toEqual(lines);
  });

  // "10% יותר", never "10.0%": the invoice's own screen and the approvals desk print it so for the same gap.
  it('counts the percent from the agreed price, to one decimal where it has one', () => {
    const gap = makePriceGap({ expectedValue: '49.0000', actualValue: '53.0000', deltaAmount: '80.00', claimAgorot: 8_000 });
    expect(linesOf(gap)[0]).toBe(`${ils(53)} במקום ${ils(49)} לק״ג, 8.2% יותר`);
  });

  // 0.02%: "0% more" would deny the gap it stands on.
  it('says no percent of a rise that rounds to 0%, only the two prices', () => {
    const gap = makePriceGap({ expectedValue: '5000.0000', actualValue: '5001.0000', deltaAmount: '20.00', claimAgorot: 2_000 });
    expect(linesOf(gap)).toEqual([`${ils(5001)} במקום ${ils(5000)} לק״ג, לפני מע״מ`, `20 ק״ג × ${ils(1)} = ${ils(20)} לפני מע״מ`]);
    const least = makePriceGap({ expectedValue: '5000.0000', actualValue: '5002.5000', deltaAmount: '50.00', claimAgorot: 5_000 });
    expect(linesOf(least)[0]).toBe(`${ils(5002.5)} במקום ${ils(5000)} לק״ג, 0.1% יותר`);
  });

  it("names the contract's price, not the order's, when the gap was measured against it", () => {
    expect(linesOf(makePriceGap({ unitPriceExpected: '52.0000' }))[0]).toBe(PRICE_55_FOR_50);
  });

  it('keeps a price of less than an agora as it was printed', () => {
    const cheap = {
      expectedValue: '0.0500',
      actualValue: '0.0565',
      qtyBilled: '2000.000',
      billedUnit: 'יח׳',
      orderedUnit: 'יח׳',
      deltaAmount: '13.00',
      claimAgorot: 1_300,
    };
    expect(linesOf(makePriceGap(cheap))).toEqual([
      `${ils(0.0565, 'he', 4)} במקום ${ils(0.05)} ליח׳, 13% יותר`,
      `2,000 יח׳ × ${ils(0.0065, 'he', 4)} = ${ils(13)} לפני מע״מ`,
    ]);
  });

  it.each<[string, Partial<QueueRow>, Lines]>([
    [
      'no unit on the order: the prices with no "per"',
      { orderedUnit: null },
      [`${ils(55)} במקום ${ils(50)}, 10% יותר`, `20 ק״ג × ${ils(5)} = ${ils(100)} לפני מע״מ`],
    ],
    // ₪120 for a crate of 5 kg is not "₪120 instead of ₪24 per kg, 400% more".
    [
      'billed by the crate and ordered by weight, which the engine cannot convert: the amount alone',
      { billedUnit: 'ארגז', orderedUnit: 'ק״ג', unitPriceBilled: '120.0000', actualValue: '120.0000', expectedValue: '24.0000' },
      [null, gapOf(100)],
    ],
    [
      'the same unit in another spelling: both prices per the unit of the order',
      { billedUnit: 'קילו' },
      [PRICE_55_FOR_50, gapOf(100)],
    ],
    ['no unit at all: no "per"', { orderedUnit: null, billedUnit: null }, [`${ils(55)} במקום ${ils(50)}, 10% יותר`, gapOf(100)]],
    [
      'billed in grams and ordered in kilograms: the price per kilogram, and the amount alone',
      { qtyBilled: '20000.000', billedUnit: 'גרם', unitPriceBilled: '0.0550' },
      [PRICE_55_FOR_50, gapOf(100)],
    ],
  ])('%s', (_name, over, lines) => {
    expect(linesOf(makePriceGap(over))).toEqual(lines);
  });

  it('keeps a unit that has no English word as it was written', () => {
    const gap = makePriceGap({ billedUnit: 'קומקום', orderedUnit: 'קומקום' });
    expect(linesOf(gap, { locale: 'en' })[0]).toBe(`${ils(55, 'en')} instead of ${ils(50, 'en')} per קומקום, 10% more`);
  });

  it.each([true, null])('does not depend on a count of the line (not counted: %s)', (notCounted) => {
    expect(linesOf(makePriceGap(), { notCounted })).toEqual([PRICE_55_FOR_50, `20 ק״ג × ${ils(5)} = ${ils(100)} לפני מע״מ`]);
  });

  it('says no "instead of" against past prices: nobody agreed on that price', () => {
    expect(linesOf(makePriceGap({ toleranceUsed: 'actual exceeds historical p90 of ₪50' }))).toEqual([null, gapOf(100)]);
  });

  it('says no "instead of" an agreed price of 0', () => {
    const gap = makePriceGap({ expectedValue: '0.0000', unitPriceExpected: '0.0000', deltaAmount: '1100.00', claimAgorot: 110_000 });
    expect(linesOf(gap)).toEqual([null, gapOf(1100)]);
  });

  it.each(['50.0000', '45.0000'])('says no "more" of a price of %s, which is not above ₪50.00', (actualValue) => {
    expect(linesOf(makePriceGap({ actualValue }))).toEqual([null, gapOf(100)]);
  });
});

describe('the other kinds of gap have no first line', () => {
  const short = {
    type: 'QTY_SHORT',
    severity: 'warn',
    toleranceUsed: '±3%, ±1 units',
    expectedValue: '12.0000',
    actualValue: '7.0000',
  } as const;
  const unordered = { type: 'UNORDERED_ITEM', toleranceUsed: 'invoice line must match a PO line', expectedValue: null } as const;

  it.each<[string, Partial<QueueRow>, string]>([
    [
      'more was received than was ordered',
      { severity: 'warn', toleranceUsed: '±3%, ±1 units', qtyOrdered: '7.000', qtyReceived: '12.000' },
      gapOf(100),
    ],
    ['less was received than was ordered', short, `5 ק״ג × ${ils(20)} = ${ils(100)} לפני מע״מ`],
    ['less was received than was ordered, part of it billed too', { ...short, deltaAmount: '40.00', claimAgorot: 4_000 }, gapOf(40)],
    [
      'an item that is not on the order',
      { ...unordered, deltaAmount: '240.00', claimAgorot: 24_000 },
      `12 ק״ג × ${ils(20)} = ${ils(240)} לפני מע״מ`,
    ],
    [
      'an item that is not on the order, billed with a discount',
      { ...unordered, lineTotal: '216.00', deltaAmount: '216.00', claimAgorot: 21_600 },
      gapOf(216),
    ],
    [
      'the total does not match the lines',
      { ...NO_LINE, type: 'TOTAL_MISMATCH', expectedValue: '950.0000', actualValue: '1000.0000', deltaAmount: '50.00', claimAgorot: 5_000 },
      gapOf(50),
    ],
  ])('%s', (_name, over, second) => {
    expect(linesOf(makeGap(over))).toEqual([null, second]);
  });

  it.each<[string, QueueRow, string, string]>([
    ['the VAT does not match: its ₪ are the VAT itself', makeVatGap(), `פער של ${ils(17)} מע״מ`, `A gap of ${ils(17, 'en')} VAT`],
    [
      'a possible duplicate: its ₪ include VAT',
      makeDuplicateGap(),
      `פער של ${ils(1180)} כולל מע״מ`,
      `A gap of ${ils(1180, 'en')} incl. VAT`,
    ],
  ])('%s, never "before VAT"', (_name, gap, he, en) => {
    expect(linesOf(gap)).toEqual([null, he]);
    expect(linesOf(gap, { locale: 'en' })).toEqual([null, en]);
  });

  it.each<[string, Partial<QueueRow>]>([
    ['an invoice with no order', makeArrivalGap()],
    [
      'an ordered line that was not billed',
      { type: 'MISSING_ON_INVOICE', expectedValue: '12.0000', actualValue: '0.0000', deltaAmount: '240.00', qtyBilled: null },
    ],
    [
      'units that cannot be compared',
      { type: 'UNIT_MISMATCH', expectedValue: null, actualValue: null, deltaAmount: '0.00', billedUnit: 'ארגז' },
    ],
    ['an unexpected date', { ...NO_LINE, type: 'DATE_ANOMALY', expectedValue: null, actualValue: null, deltaAmount: '0.00' }],
    [
      'a price below the agreed one',
      { ...makePriceGap(), type: 'PRICE_LOWER', expectedValue: '55.0000', actualValue: '50.0000', unitPriceBilled: '50.0000' },
    ],
  ])('%s: nothing can be claimed, so nothing is printed', (_name, over) => {
    expect(linesOf(makeGap({ toleranceUsed: null, ...over, claimable: false, claimAgorot: 0 }))).toEqual([null, null]);
  });
});

describe('a calculation is printed only when it gives exactly the ₪ that can be claimed', () => {
  it('rounds half an agora up, as the engine does', () => {
    // 3.5 × 4.33 = 15.155
    const gap = makeGap({
      actualValue: '10.5000',
      qtyBilled: '10.500',
      unitPriceBilled: '4.3300',
      deltaAmount: '15.16',
      claimAgorot: 1_516,
    });
    expect(linesOf(gap)[1]).toBe(`3.5 ק״ג × ${ils(4.33)} = ${ils(15.16)} לפני מע״מ`);
  });

  it.each<[string, QueueRow, Lines]>([
    ['the stored gap is another amount', makeGap({ deltaAmount: '95.00', claimAgorot: 9_500 }), [BILLED_12_RECEIVED_7, gapOf(95)]],
    ['only part of the gap can still be claimed', makeGap({ claimAgorot: 6_000 }), [BILLED_12_RECEIVED_7, gapOf(60)]],
    ['only part of a price gap can still be claimed', makePriceGap({ claimAgorot: 6_000 }), [PRICE_55_FOR_50, gapOf(60)]],
    ['the billed price is not known', makeGap({ unitPriceBilled: null }), [BILLED_12_RECEIVED_7, gapOf(100)]],
    ['the billed quantity is not known', makePriceGap({ qtyBilled: null }), [PRICE_55_FOR_50, gapOf(100)]],
  ])('%s: the amount alone, under the line that says what differs', (_name, gap, lines) => {
    expect(linesOf(gap)).toEqual(lines);
  });
});

describe('a gap that names no ₪', () => {
  const NO_CLAIM: [string, Partial<QueueRow>][] = [
    ['it already holds a claim', { claimed: true }],
    ['nothing of it can be claimed', { claimAgorot: 0 }],
  ];

  it.each(NO_CLAIM)('%s: the quantities stay, with no amount', (_when, over) => {
    expect(linesOf(makeGap(over))).toEqual([BILLED_12_RECEIVED_7, null]);
  });

  it.each(NO_CLAIM)('%s: the two prices stay and say their own VAT basis, in place of the percent', (_when, over) => {
    expect(linesOf(makePriceGap(over))).toEqual([`${ils(55)} במקום ${ils(50)} לק״ג, לפני מע״מ`, null]);
    expect(linesOf(makePriceGap(over), { locale: 'en' })).toEqual([
      `${ils(55, 'en')} instead of ${ils(50, 'en')} per kg, before VAT`,
      null,
    ]);
  });

  it('two prices with no unit say their VAT basis too', () => {
    const gap = makePriceGap({ claimAgorot: 0, orderedUnit: null, billedUnit: null });
    expect(linesOf(gap)).toEqual([`${ils(55)} במקום ${ils(50)}, לפני מע״מ`, null]);
  });
});

describe('a gap with nothing stored beside its kind', () => {
  const bare = (type: QueueRow['type'], over: Partial<QueueRow> = {}) =>
    makeGap({ ...NO_LINE, type, toleranceUsed: null, expectedValue: null, actualValue: null, deltaAmount: null, claimAgorot: 0, ...over });

  it.each<QueueRow['type']>([
    'PRICE_HIGHER',
    'PRICE_LOWER',
    'QTY_SHORT',
    'QTY_OVER',
    'UNORDERED_ITEM',
    'MISSING_ON_INVOICE',
    'UNIT_MISMATCH',
    'UNORDERED_ARRIVAL',
    'DUPLICATE_INVOICE',
    'DATE_ANOMALY',
    'VAT_MISMATCH',
    'TOTAL_MISMATCH',
  ])('%s: no line at all', (type) => {
    expect(linesOf(bare(type))).toEqual([null, null]);
  });

  it.each<QueueRow['type']>(['PRICE_HIGHER', 'QTY_SHORT', 'QTY_OVER', 'UNORDERED_ITEM', 'TOTAL_MISMATCH'])(
    '%s with ₪ that can be claimed: the amount alone',
    (type) => {
      expect(linesOf(bare(type, { claimAgorot: 4_000 }))).toEqual([null, gapOf(40)]);
    },
  );
});

describe('the facts behind the words', () => {
  it('are whole numbers: ten-thousandths of a unit and of a shekel, and agorot', () => {
    expect(gapLinesOf(makeGap())).toEqual({
      first: { kind: 'billedReceived', billed4: 120_000n, billedUnit: 'ק״ג', received4: 70_000n, receivedUnit: 'ק״ג' },
      second: { kind: 'times', qty4: 50_000n, unit: 'ק״ג', price4: 200_000n, agorot: 10_000 },
    });
    expect(gapLinesOf(makePriceGap({ claimAgorot: 6_000 }))).toEqual({
      first: { kind: 'price', actual4: 550_000n, expected4: 500_000n, per: 'ק״ג', rise: 0.1 },
      second: { kind: 'amount', agorot: 6_000, basis: 'excl' },
    });
  });
});

describe('the rule of what is never printed', () => {
  it.each([
    ils(0),
    ils(0, 'en'),
    ils(0, 'he', 0),
    ils(0, 'en', 0),
    `פער של ${ils(0)} לפני מע״מ`,
    'ל{unit}',
    'undefined ק״ג',
    'per null',
    '—',
    '',
  ])('catches "%s"', (text) => {
    expect(text).toMatch(NEVER_PRINTED);
  });

  it.each([ils(100), ils(100, 'en'), ils(0.05), ils(0.0065, 'en', 4), ils(1200.5), 'חויבו 12 ק״ג, התקבלו 0 ק״ג'])(
    'lets "%s" through',
    (text) => {
      expect(text).not.toMatch(NEVER_PRINTED);
    },
  );
});
