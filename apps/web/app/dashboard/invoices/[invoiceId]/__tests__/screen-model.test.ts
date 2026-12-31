// INV-01 · the invoice screen's pure model (SPEC §4.4, §4.5, §8 point 11; WORKPLAN INV-01 acceptance 5, 6, 11, 12, 15).
import { describe, expect, it } from 'vitest';
import type { DecisionRecord, DetailFinding, DetailLine, InvoiceDetail } from '@/lib/invoices/types';
import {
  arithmeticOf,
  cardOrder,
  currentGapId,
  decidedGaps,
  evidenceOf,
  findingOf,
  gapKindOf,
  lineOfGap,
  lookForOf,
  steppingOn,
  templateParts,
} from '../screen-model';

const finding = (over: Partial<DetailFinding>): DetailFinding =>
  ({ id: 'g1', type: 'QTY_OVER', severity: 'block', resolutionStatus: 'open', expected: null, actual: null, deltaAgorot: 3870, basis: 'excl', decision: null, ...over }) as DetailFinding;

const line = (over: Partial<DetailLine>): DetailLine =>
  ({
    id: 'l1',
    name: 'עגבניות שרי',
    qtyOrdered: 9.5,
    qtyReceived: 6.5,
    qtyBilled: 9.5,
    unit: 'ק״ג',
    unitPriceBilled: 12.9,
    expectedPrice: 12.9,
    notCounted: false,
    findings: [],
    ...over,
  }) as DetailLine;

// SH-24121 of the demo: a bill for 3 kg more than was received, ₪38.70 before VAT.
const sh = line({ findings: [finding({ id: 'g1' })] });
const detail = (over: Partial<InvoiceDetail> = {}) =>
  ({ lines: [line({ id: 'l0', name: 'בצל יבש', findings: [] }), sh], headerFindings: [finding({ id: 'h1', type: 'TOTAL_MISMATCH' })], holding: null, lastDecision: null, ...over }) as InvoiceDetail;

describe('the screen\'s current gap (S7, SPEC §8 point 11)', () => {
  it('is the first gap the viewer may decide, else the leading gap, else the last decided gap', () => {
    expect(currentGapId({ holding: { decideGapId: 'g2', leadingGapId: 'g1' }, lastDecision: null } as unknown as InvoiceDetail)).toBe('g2');
    expect(currentGapId({ holding: { decideGapId: null, leadingGapId: 'g1' }, lastDecision: null } as unknown as InvoiceDetail)).toBe('g1');
    expect(currentGapId({ holding: null, lastDecision: { gapId: 'g9' } } as unknown as InvoiceDetail)).toBe('g9');
    expect(currentGapId({ holding: null, lastDecision: null } as unknown as InvoiceDetail)).toBeNull();
  });
});

describe('the line of a gap, and "חפשו במסמך" (decision 7, step one)', () => {
  it('finds the line a gap sits on, and no line for a gap on the invoice\'s head', () => {
    expect(lineOfGap(detail(), 'g1')?.id).toBe('l1');
    expect(lineOfGap(detail(), 'h1')).toBeNull();
    expect(findingOf(detail(), 'h1')?.type).toBe('TOTAL_MISMATCH');
  });

  it('names the item and the SKU, or the item alone for a line with no SKU', () => {
    expect(lookForOf(detail(), new Map([['l1', '10129']]), 'g1')).toEqual({ item: 'עגבניות שרי', sku: '10129' });
    expect(lookForOf(detail(), new Map([['l1', '  ']]), 'g1')).toEqual({ item: 'עגבניות שרי', sku: null });
    expect(lookForOf(detail(), new Map(), 'g1')).toEqual({ item: 'עגבניות שרי', sku: null });
  });

  it('has no line for a gap that sits on no line, nor without a current gap', () => {
    expect(lookForOf(detail(), new Map(), 'h1')).toBeNull();
    expect(lookForOf(detail(), new Map(), null)).toBeNull();
  });

  it('splits the sentence on its placeholders so the item can be bold and the SKU isolated', () => {
    expect(templateParts('חפשו במסמך: {item}, מק״ט {sku}.')).toEqual([
      { text: 'חפשו במסמך: ' },
      { slot: 'item' },
      { text: ', מק״ט ' },
      { slot: 'sku' },
      { text: '.' },
    ]);
  });
});

describe('the numbers that disagree (SPEC §4.5)', () => {
  it('draws a quantity gap as received and billed, and says how much more was billed', () => {
    const ev = evidenceOf(sh, finding({}));
    expect(ev).toEqual({
      kind: 'qty',
      compare: 'billed',
      ordered: 9.5,
      received: 6.5,
      billed: 9.5,
      unit: 'ק״ג',
      billedUnit: 'ק״ג',
      converted: false,
      diff: 3,
      notCounted: false,
    });
  });

  it("takes the engine's own pair when the finding carries it (rule 5b: expected = received, actual = billed)", () => {
    const ev = evidenceOf(sh, finding({ expected: 6.5, actual: 9.5 }));
    expect(ev).toMatchObject({ compare: 'billed', received: 6.5, billed: 9.5, diff: 3, unit: 'ק״ג' });
  });

  it('draws a gap of received against ordered as ordered and received (rule 5a, more than the order, a warning)', () => {
    // Ordered 10 ק״ג at ₪12.90, received 13, billed 10: ₪38.70 for the 3 received above the order.
    const over = line({ qtyOrdered: 10, qtyReceived: 13, qtyBilled: 10 });
    const f = finding({ type: 'QTY_OVER', severity: 'warn', expected: 10, actual: 13 });
    const ev = evidenceOf(over, f, 'ק״ג');
    expect(ev).toEqual({
      kind: 'qty',
      compare: 'received',
      ordered: 10,
      received: 13,
      billed: 10,
      unit: 'ק״ג',
      billedUnit: 'ק״ג',
      converted: false,
      diff: 3,
      notCounted: false,
    });
    // never "billed 3 kg less": the engine compared what was received with what was ordered
    expect(ev && ev.kind === 'qty' ? ev.compare : null).not.toBe('billed');
  });

  it("names the order's unit for ordered and received, the invoice's for the bill (rule 5a on a line billed in grams)", () => {
    // A PO for 10 ק״ג at ₪12.90, 7 received, a bill for 7,000 גרם: the engine converts the bill (no 5b, no
    // price gap) and writes a shortfall of 3 ק״ג, ₪38.70, in the order's unit.
    const grams = line({ qtyOrdered: 10, qtyReceived: 7, qtyBilled: 7000, unit: 'גרם', unitPriceBilled: 0.0129, expectedPrice: 12.9 });
    const f = finding({ type: 'QTY_SHORT', severity: 'warn', expected: 10, actual: 7, deltaAgorot: 3870 });
    const ev = evidenceOf(grams, f, 'ק״ג');
    expect(ev).toMatchObject({ compare: 'received', ordered: 10, received: 7, billed: 7000, unit: 'ק״ג', billedUnit: 'גרם', diff: -3 });
    expect(arithmeticOf(ev, grams, 3870)).toEqual({ qty: 3, unit: 'ק״ג', unitPrice: 12.9 });
  });

  it("names no unit for ordered and received when the order's unit is not known (a decided gap has no queue row)", () => {
    const grams = line({ qtyOrdered: 10, qtyReceived: 7, qtyBilled: 7000, unit: 'גרם', unitPriceBilled: 0.0129, expectedPrice: 12.9 });
    const f = finding({ type: 'QTY_SHORT', severity: 'warn', expected: 10, actual: 7, deltaAgorot: 3870 });
    const ev = evidenceOf(grams, f);
    expect(ev).toMatchObject({ compare: 'received', unit: null, billedUnit: 'גרם', diff: -3 });
    // the product still holds, in no unit rather than in grams
    expect(arithmeticOf(ev, grams, 3870)).toEqual({ qty: 3, unit: null, unitPrice: 12.9 });
  });

  it('draws a shortfall as ordered and received, the difference negative (rule 5a)', () => {
    const short = line({ qtyOrdered: 10, qtyReceived: 7, qtyBilled: 7 });
    const ev = evidenceOf(short, finding({ type: 'QTY_SHORT', severity: 'warn', expected: 10, actual: 7 }));
    expect(ev).toMatchObject({ compare: 'received', ordered: 10, received: 7, diff: -3 });
  });

  it('names no unit when the engine converted the billed unit into the order\'s (kg and g)', () => {
    // A PO for 10 ק״ג, 10 received, a bill for 12,000 גרם: the engine compares 12 with 10, in kg.
    const grams = line({ qtyOrdered: 10, qtyReceived: 10, qtyBilled: 12000, unit: 'גרם', unitPriceBilled: 0.0129 });
    const ev = evidenceOf(grams, finding({ expected: 10, actual: 12, deltaAgorot: 2580 }));
    expect(ev).toMatchObject({ compare: 'billed', received: 10, billed: 12, diff: 2, unit: null, billedUnit: null, converted: true });
  });

  it("names the order's unit for the converted pair once the queue row gives it: \"חויבו 2 ק״ג יותר\"", () => {
    const grams = line({ qtyOrdered: 10, qtyReceived: 10, qtyBilled: 12000, unit: 'גרם', unitPriceBilled: 0.0129 });
    const ev = evidenceOf(grams, finding({ expected: 10, actual: 12, deltaAgorot: 2580 }), 'ק״ג');
    expect(ev).toMatchObject({ compare: 'billed', received: 10, billed: 12, diff: 2, unit: 'ק״ג', billedUnit: 'ק״ג', converted: true });
  });

  it("keeps the invoice line's unit on billed against received when the gap has no order (nothing converted)", () => {
    expect(evidenceOf(sh, finding({}), null)).toMatchObject({ compare: 'billed', unit: 'ק״ג', billedUnit: 'ק״ג', converted: false });
  });

  it('a line nobody counted has no difference to say', () => {
    const ev = evidenceOf(line({ notCounted: true }), finding({}));
    expect(ev?.kind).toBe('qty');
    expect(ev && 'diff' in ev ? ev.diff : 'x').toBeNull();
  });

  it('draws a price gap as the expected and the invoiced unit price, and the rise', () => {
    // ST-24108: a keg expected at ₪522.60, invoiced at ₪575.00, two kegs: ₪104.80.
    const keg = line({ id: 'l2', name: 'בירה מהחבית', qtyBilled: 2, unit: 'חביות', unitPriceBilled: 575, expectedPrice: 522.6 });
    const ev = evidenceOf(keg, finding({ type: 'PRICE_HIGHER', expected: 522.6, actual: 575, deltaAgorot: 10480 }));
    expect(ev?.kind).toBe('price');
    expect(ev && ev.kind === 'price' ? Math.round(ev.rise! * 1000) / 10 : null).toBe(10);
  });

  it('has no pair for a gap of another kind', () => {
    expect(gapKindOf('TOTAL_MISMATCH')).toBe('other');
    expect(evidenceOf(null, finding({ type: 'DUPLICATE_INVOICE' }))).toBeNull();
  });
});

describe('the arithmetic beside the amount', () => {
  it('is printed when it gives the gap\'s own amount to the agora: 3 ק״ג × ₪12.90 = ₪38.70', () => {
    expect(arithmeticOf(evidenceOf(sh, finding({})), sh, 3870)).toEqual({ qty: 3, unit: 'ק״ג', unitPrice: 12.9 });
  });

  it('gives a price gap the rise per unit: 2 חביות × ₪52.40 = ₪104.80', () => {
    const keg = line({ qtyBilled: 2, unit: 'חביות', unitPriceBilled: 575, expectedPrice: 522.6 });
    const f = finding({ type: 'PRICE_HIGHER', expected: 522.6, actual: 575 });
    expect(arithmeticOf(evidenceOf(keg, f), keg, 10480)).toEqual({ qty: 2, unit: 'חביות', unitPrice: 52.4 });
  });

  it('prices a gap of received against ordered at the order\'s price: 3 ק״ג × ₪12.90 = ₪38.70', () => {
    const over = line({ qtyOrdered: 10, qtyReceived: 13, qtyBilled: 10, unitPriceBilled: 11, expectedPrice: 12.9 });
    const f = finding({ type: 'QTY_OVER', severity: 'warn', expected: 10, actual: 13 });
    expect(arithmeticOf(evidenceOf(over, f, 'ק״ג'), over, 3870)).toEqual({ qty: 3, unit: 'ק״ג', unitPrice: 12.9 });
  });

  it('is left out for a shortfall the engine reduced by units a sibling gap already counts', () => {
    // Ordered 10, received 6, billed 8: the block counts 2 billed-not-received; the shortfall keeps 2 of its 4.
    const short = line({ qtyOrdered: 10, qtyReceived: 6, qtyBilled: 8, expectedPrice: 12.9 });
    const f = finding({ type: 'QTY_SHORT', severity: 'warn', expected: 10, actual: 6 });
    expect(arithmeticOf(evidenceOf(short, f), short, 2580)).toBeNull();
  });

  it('is left out when the unit was converted (the billed price is per the invoice\'s unit)', () => {
    const grams = line({ qtyOrdered: 10, qtyReceived: 10, qtyBilled: 12000, unit: 'גרם', unitPriceBilled: 0.0129 });
    const f = finding({ expected: 10, actual: 12 });
    expect(arithmeticOf(evidenceOf(grams, f), grams, 2580)).toBeNull();
    // also once the order's unit names the pair: the billed price stays per gram
    expect(arithmeticOf(evidenceOf(grams, f, 'ק״ג'), grams, 2580)).toBeNull();
  });

  it('is left out when it does not give the server\'s figure, or there is no figure', () => {
    expect(arithmeticOf(evidenceOf(sh, finding({})), sh, 3800)).toBeNull();
    expect(arithmeticOf(evidenceOf(sh, finding({})), sh, null)).toBeNull();
    expect(arithmeticOf(null, sh, 3870)).toBeNull();
  });
});

describe('the cards (SPEC §4.5): the queue\'s open rows, decided ones after them', () => {
  it('stands open gaps first in the order given, then decided ones, newest decision first', () => {
    const order = cardOrder(['g2', 'g1'], [
      { id: 'd1', at: '2026-10-20T10:00:00Z' },
      { id: 'd2', at: '2026-10-21T10:00:00Z' },
    ], null);
    expect(order).toEqual([
      { id: 'g2', open: true },
      { id: 'g1', open: true },
      { id: 'd2', open: false },
      { id: 'd1', open: false },
    ]);
  });

  it('keeps a card decided in place in its slot until the next load; a new gap comes after', () => {
    const kept = ['g2', 'g1'];
    const order = cardOrder(['g1', 'g3'], [{ id: 'g2', at: '2026-10-25T12:00:00Z' }], kept);
    expect(order).toEqual([
      { id: 'g2', open: false },
      { id: 'g1', open: true },
      { id: 'g3', open: true },
    ]);
  });

  it('the ₪0 twin is never a card: only the queue\'s rows are open cards', () => {
    // the queue leaves the ₪0 twin out (approvals.myQueue notZeroShortTwin); a finding is a card only
    // when it is a queue row or a person decided it
    const withTwin = detail({ lines: [line({ findings: [finding({ id: 'g1' }), finding({ id: 'twin', type: 'QTY_SHORT', deltaAgorot: 0 })] })] });
    expect(cardOrder(['g1'], decidedGaps(withTwin), null).map((c) => c.id)).toEqual(['g1']);
  });

  it('lists every decided gap of the invoice with its decision', () => {
    const decision = { gapId: 'g1', result: 'credit', at: '2026-10-25T11:32:00Z' } as unknown as DecisionRecord;
    const decided = detail({ lines: [line({ findings: [finding({ id: 'g1', resolutionStatus: 'accepted', decision })] })] });
    expect(decidedGaps(decided)).toEqual([{ id: 'g1', at: '2026-10-25T11:32:00Z', decision }]);
  });
});

describe('the stepping between invoices (SPEC §4.3)', () => {
  it('exists only when the person came from the list', () => {
    expect(steppingOn('register', true)).toBe(true);
    for (const from of ['approvals', 'payRun', 'inbox', 'leaks', null, undefined, '']) expect(steppingOn(from, true)).toBe(false);
    expect(steppingOn('register', false)).toBe(false);
  });
});
