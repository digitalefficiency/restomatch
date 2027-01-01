import { describe, expect, it } from 'vitest';
import { behindRows, type SourceInvoice, type SourceLine } from '../behind';
import { stripMonths, stripRange } from '../months';

const line = (id: string, type: string, deltaAmount: number, extra: Partial<SourceLine> = {}): SourceLine => ({
  discrepancyId: id,
  type,
  deltaAmount,
  countsAsLeak: true,
  productId: null,
  invoiceLineId: null,
  ...extra,
});
const invoices: SourceInvoice[] = [
  { invoiceId: 'i1', supplierId: 'a', lines: [line('1', 'PRICE_HIGHER', 10.1), line('2', 'QTY', -5.05, { productId: 'p' }), line('3', 'PRICE_HIGHER', 99, { countsAsLeak: false })] },
  { invoiceId: 'i2', supplierId: 'a', lines: [line('4', 'PRICE_HIGHER', 20.2)] },
  { invoiceId: 'i3', supplierId: 'b', lines: [line('5', 'QTY', 1), line('6', 'DATE', 0)] },
];
const sum = (b: { invoices: { agorot: number }[] }) => b.invoices.reduce((s, i) => s + i.agorot, 0);

describe('behindRows (DS3-08: the invoices behind a row of the leak table)', () => {
  it('the lines of a row add up to its amount, largest invoice first; what the leak does not count stays out', () => {
    const got = behindRows([{ key: 'a', leakIls: 35.35 }, { key: 'b', leakIls: 1 }], invoices, 'supplier');
    expect(got.get('a')!.invoices.map((i) => [i.invoice.invoiceId, i.agorot, i.lines.length])).toEqual([['i2', 2020, 1], ['i1', 1515, 2]]);
    expect(sum(got.get('a')!)).toBe(3535);
    expect(got.get('a')!.complete).toBe(true);
    expect(got.get('b')!.invoices[0]!.lines).toHaveLength(1);
  });
  it('by cause and by product, an invoice stands behind every row it has a line in', () => {
    const byType = behindRows([{ key: 'PRICE_HIGHER', leakIls: 30.3 }, { key: 'QTY', leakIls: 6.05 }], invoices, 'type');
    expect(byType.get('QTY')!.invoices.map((i) => i.invoice.invoiceId)).toEqual(['i1', 'i3']);
    const byProduct = behindRows([{ key: 'p', leakIls: 5.05 }, { key: '', leakIls: 31.3 }], invoices, 'product');
    expect([...byProduct.values()].map((b) => b.complete)).toEqual([true, true]);
  });
  it('the remainder row takes what no other row names', () => {
    const got = behindRows([{ key: 'a', leakIls: 35.35 }, { key: '__other', leakIls: 1 }], invoices, 'supplier');
    expect(got.get('__other')!.invoices.map((i) => i.invoice.invoiceId)).toEqual(['i3']);
  });
  it('when not every invoice was read, the row says it is not complete', () => {
    expect(behindRows([{ key: 'a', leakIls: 500 }], invoices, 'supplier').get('a')!.complete).toBe(false);
    expect(behindRows([{ key: 'z', leakIls: 0 }], invoices, 'supplier').get('z')).toEqual({ invoices: [], complete: true });
  });
});

describe('the six months of the band', () => {
  const dec = { startIso: '2026-11-30T22:00:00.000Z', endIso: '2026-12-31T22:00:00.000Z' };
  it('end with the last month of the period, and never pass the present one', () => {
    expect(stripRange(dec.endIso, '2027-01-01T09:00:00Z')).toEqual({ from: '2026-07-01', to: '2026-12-31', last: '2026-12' });
    expect(stripRange('2027-12-31T22:00:00.000Z', '2027-02-03T09:00:00Z').last).toBe('2027-02');
    expect(stripRange('2027-02-28T22:00:00.000Z', '2027-06-03T09:00:00Z').to).toBe('2027-02-28');
  });
  it('a month with nothing checked has no amount; fewer than two months are no strip', () => {
    const points = [
      { bucketStart: '2026-10-31T22:00:00.000Z', leakIls: 694.25, spendIls: 100 },
      { bucketStart: '2026-11-30T22:00:00.000Z', leakIls: 1390.09, spendIls: 100 },
      { bucketStart: '2026-09-30T21:00:00.000Z', leakIls: 0, spendIls: 0 },
    ];
    const got = stripMonths(points, '2026-12', dec);
    expect(got.map((m) => [m.key, m.leakIls, m.current])).toEqual([
      ['2026-07', null, false],
      ['2026-08', null, false],
      ['2026-09', null, false],
      ['2026-10', null, false],
      ['2026-11', 694.25, false],
      ['2026-12', 1390.09, true],
    ]);
    expect(stripMonths(points.slice(1), '2026-12', dec)).toEqual([]);
  });
});
