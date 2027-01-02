import { describe, expect, it } from 'vitest';
import { DEFAULT_TOLERANCES, runMatch, type MatchInput } from '@restomatch/matching';
import { planBackorder as plan, type BackorderLineInput } from '../orders/backorder';
import { cameShort, qtyToleranceOf } from '../receiving/asOrdered';

/**
 * W3-09 / AU-11 b · the billed-not-received guard: never re-order units the
 * supplier billed (they belong to a credit request), always re-order units it
 * did not bill.
 */
const line = (id: string, ordered: number, received: number, billed: number | null): BackorderLineInput => ({
  poLineId: id,
  productId: `p-${id}`,
  description: `מוצר ${id}`,
  unit: 'ק״ג',
  qtyOrdered: ordered,
  qtyReceived: received,
  qtyBilled: billed,
});

const planBackorder = (lines: BackorderLineInput[], settings: unknown = null) => plan(lines, qtyToleranceOf(settings));

describe('planBackorder', () => {
  it('no invoice yet: ordered − received, flagged for a human check', () => {
    const p = planBackorder([line('a', 10, 8, null), line('b', 5, 0, null), line('c', 3, 3, null)]);
    expect(p.lines.map((l) => [l.poLineId, l.qty])).toEqual([
      ['a', 2],
      ['b', 5],
    ]);
    expect(p.invoiceNotMatched).toBe(true);
    expect(p.notes).toEqual([]);
  });

  it('missing units billed in full (engine QTY_OVER, QTY_SHORT ₪0) → excluded and noted', () => {
    const p = planBackorder([line('a', 10, 8, 10)]);
    expect(p.lines).toEqual([]);
    expect(p.notes).toEqual([{ poLineId: 'a', description: 'מוצר a', kind: 'billed_in_full' }]);
    expect(p.invoiceNotMatched).toBe(false);
  });

  it('billed for half the missing units → re-order ordered − billed, noted', () => {
    const p = planBackorder([line('a', 10, 6, 8)]);
    expect(p.lines.map((l) => l.qty)).toEqual([2]);
    expect(p.notes[0]!.kind).toBe('billed_in_part');
  });

  it('QTY_SHORT ₪ > 0 (supplier billed only what arrived) → included in full', () => {
    const p = planBackorder([line('a', 10, 7, 7)]);
    expect(p.lines.map((l) => l.qty)).toEqual([3]);
    expect(p.notes).toEqual([]);
  });

  it('nothing short → empty plan', () => {
    expect(planBackorder([line('a', 4, 4, 4), line('b', 2, 3, 3)])).toEqual({ lines: [], notes: [], invoiceNotMatched: false });
  });

  it('fractional kilos round to 3 dp', () => {
    expect(planBackorder([line('a', 2.5, 2.1, null)]).lines[0]!.qty).toBe(0.4);
  });

  it('a few grams under a weighed order are not ordered again, and the rest of the delivery still is', () => {
    const p = planBackorder([line('a', 10, 9.86, null), line('b', 5, 0, null)]);
    expect(p.lines.map((l) => [l.poLineId, l.qty])).toEqual([['b', 5]]);
    expect(planBackorder([line('a', 10, 9.86, null)])).toEqual({ lines: [], notes: [], invoiceNotMatched: false });
  });

  it('billed to the last grams → billed in full; billed a few grams over what came → not "billed in part"', () => {
    expect(planBackorder([line('a', 10, 8, 9.9)])).toMatchObject({ lines: [], notes: [{ kind: 'billed_in_full' }] });
    const p = planBackorder([line('a', 10, 8, 8.05)]);
    expect(p.lines.map((l) => l.qty)).toEqual([1.95]);
    expect(p.notes).toEqual([]);
  });

  it("the restaurant's own tolerance decides: at 1%, 9.86 of 10 is short", () => {
    const strict = { tolerances: { qtyPercent: 0.01 } };
    expect(planBackorder([line('a', 10, 9.86, null)], strict).lines.map((l) => l.qty)).toEqual([0.14]);
    expect(planBackorder([line('a', 10, 9.95, null)], strict).lines).toEqual([]);
  });
});

/** The same answer as the matching engine: what it calls a clean quantity did not come short. */
describe('cameShort = the engine on a quantity', () => {
  const engineSaysShort = (ordered: number, received: number, tolerances: MatchInput['tolerances']) =>
    runMatch({
      poLines: [{ id: 'po1', productId: 'p', qtyOrdered: ordered, unit: 'kg', unitPriceExpected: 10 }],
      grLines: [{ id: 'gr1', poLineId: 'po1', productId: 'p', qtyReceived: received }],
      invoiceLines: [{ id: 'i1', productId: 'p', qtyBilled: received, unit: 'kg', unitPriceBilled: 10, lineTotal: received * 10 }],
      invoice: { totalExclVat: received * 10, vatAmount: received * 1.8, totalInclVat: received * 11.8 },
      vatRate: 0.18,
      tolerances,
    } as MatchInput).discrepancies.some((d) => d.type === 'QTY_SHORT');

  it.each([
    [10, 9.86], [10, 9.71], [10, 9.7], [10, 9.69], [10, 9], [10, 8], [1, 0.98], [1, 0.9], [0.5, 0.49], [0.5, 0.48], [28.5, 28], [100, 97], [100, 96.9], [100, 98], [12, 11], [60, 58], [60, 59], [3, 3], [3, 4],
  ])('ordered %d, came %d', (ordered, received) => {
    for (const own of [null, { tolerances: { qtyPercent: 0.1 } }, { tolerances: { qtyPercent: 0.05, qtyAbsolute: 0.2 } }, { tolerances: { qtyPercent: 0 } }]) {
      const tolerances = { ...DEFAULT_TOLERANCES, ...own?.tolerances };
      expect(cameShort(ordered, received, qtyToleranceOf(own)), JSON.stringify(own)).toBe(engineSaysShort(ordered, received, tolerances));
    }
  });

  it('nothing ordered is never short', () => {
    expect(cameShort(0, 0, qtyToleranceOf(null))).toBe(false);
    expect(cameShort(0, 5, qtyToleranceOf({}))).toBe(false);
  });
});
