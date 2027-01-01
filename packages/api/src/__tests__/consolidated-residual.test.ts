import { describe, expect, it } from 'vitest';
import { DEFAULT_TOLERANCES, type InvoiceLineInput, type MatchInput } from '@restomatch/matching';
import { buildConsolidatedProposal, type DeliveryNoteData, type DeliveryNoteLineData } from '../match/consolidated';
import { RESIDUAL_CAUSES, explainResidual, isDiscountLine, type OutsideReason, type Residual } from '../match/consolidatedPropose';

/**
 * AU-09 acceptance 2 · what the gap is made of, in agorot. Every case goes through the real
 * proposal, so the identity is against `totals.differenceIls`.
 */
type Goods = { product: string | null; qty: number; price: number | null; unit?: string };
type Billed = Goods & { total?: number; text?: string; note?: string; price: number };
let seq = 0;
const noteOf = (grId: string, goods: Goods[], number: string | null = null): DeliveryNoteData => ({
  grId,
  poId: `po-${grId}`,
  number,
  poRef: null,
  receivedAt: new Date(Date.UTC(2026, 11, 3 + (seq % 20), 6)),
  lines: goods.map((g): DeliveryNoteLineData => {
    seq += 1;
    return { grLineId: `g${seq}`, poLineId: `p${seq}`, productId: g.product, supplierSku: null, name: g.product, nameEn: null, unit: g.unit ?? 'יח׳', qtyOrdered: g.qty, qtyReceived: g.qty, poPrice: g.price };
  }),
});
function explain(billed: Billed[], notes: DeliveryNoteData[], over: { subtotal?: number; outside?: Map<string, OutsideReason>; missing?: string[] } = {}) {
  const lineNotes = new Map<string, string>();
  const texts = new Map<string, string | null>();
  const lines = billed.map((b): InvoiceLineInput => {
    seq += 1;
    const id = `il${seq}`;
    if (b.note) lineNotes.set(id, b.note);
    texts.set(id, b.text ?? null);
    return { id, productId: b.product, qtyBilled: b.qty, unit: b.unit ?? 'יח׳', unitPriceBilled: b.price, lineTotal: b.total ?? Math.round(b.qty * b.price * 100) / 100 };
  });
  const subtotal = over.subtotal ?? Math.round(lines.reduce((s, l) => s + l.lineTotal * 100, 0)) / 100;
  const base: MatchInput = {
    invoice: { invoiceNumber: 'X', invoiceDate: new Date(Date.UTC(2026, 11, 31)), supplierId: 's', totalExclVat: subtotal, vatAmount: 0, totalInclVat: subtotal },
    poLines: [], grLines: [], invoiceLines: lines, vatRate: 0, tolerances: DEFAULT_TOLERANCES,
  };
  const missing = new Set(over.missing ?? []);
  const proposal = buildConsolidatedProposal({
    invoiceId: 'i', supplierId: 's', periodStart: new Date(0), periodEnd: new Date(), base, notes, invoiceLineNotes: lineNotes, missingNoteNumbers: missing,
  });
  const r = explainResidual(proposal, { lines, notes, lineNotes, lineTexts: texts, outside: over.outside ?? new Map(), notInSystem: missing.size });
  return { proposal, r };
}
/** The parts that are not zero, and the identity, always. */
const parts = ({ proposal, r }: ReturnType<typeof explain>) => {
  const sum = RESIDUAL_CAUSES.reduce((s, c) => s + r.parts[c].agorot, 0);
  expect(sum).toBe(r.gapAgorot);
  expect(r.gapAgorot).toBe(Math.round(proposal.totals.differenceIls * 100));
  return Object.fromEntries(RESIDUAL_CAUSES.filter((c) => r.parts[c].agorot !== 0).map((c) => [c, r.parts[c].agorot]));
};
const milk = (qty: number, price: number | null = 6.4): Goods => ({ product: 'milk', qty, price, unit: 'ליטר' });

describe('explainResidual', () => {
  it('no gap, no part', () => {
    expect(parts(explain([{ product: 'milk', qty: 24, price: 6.4, unit: 'ליטר' }], [noteOf('a', [milk(24)])]))).toEqual({});
  });
  it('price only: 24 litres at 7.90 in place of 6.40 → 36.00', () => {
    const e = explain([{ product: 'milk', qty: 24, price: 7.9, unit: 'ליטר', note: '1' }, { product: 'milk', qty: 30, price: 6.4, unit: 'ליטר', note: '2' }], [noteOf('a', [milk(24)], '1'), noteOf('b', [milk(30)], '2')]);
    expect(parts(e)).toEqual({ price: 3600 });
    expect(e.r.parts.price.lines).toMatchObject([{ productId: 'milk', noteNumber: '1', agorot: 3600, qtyBilled: 24, qtyReceived: 24, billedPrice: 7.9, orderPrice: 6.4 }]);
  });
  it('quantity only, at the order price', () => {
    expect(parts(explain([{ product: 'milk', qty: 30, price: 6.4, unit: 'ליטר' }], [noteOf('a', [milk(24)])]))).toEqual({ quantity: 3840 });
  });
  it('a product received and not billed is a negative quantity part', () => {
    expect(parts(explain([{ product: 'milk', qty: 24, price: 6.4, unit: 'ליטר' }], [noteOf('a', [milk(24), { product: 'eggs', qty: 2, price: 34 }])]))).toEqual({ quantity: -6800 });
  });
  it('counted as zero but billed: quantity at the order price', () => {
    expect(parts(explain([{ product: 'milk', qty: 10, price: 6.4, unit: 'ליטר' }], [noteOf('a', [milk(0)])]))).toEqual({ quantity: 6400 });
  });
  it('a discount line, and a product whose text says "אחרי הנחה" is still goods', () => {
    expect(parts(explain([{ product: 'milk', qty: 24, price: 6.4, unit: 'ליטר' }, { product: null, qty: 1, price: -3.6, text: 'הנחה' }], [noteOf('a', [milk(24)])]))).toEqual({ discount: -360 });
    expect(parts(explain([{ product: 'milk', qty: 24, price: 6, unit: 'ליטר', text: 'חלב אחרי הנחה' }], [noteOf('a', [milk(24)])]))).toEqual({ price: -960 });
  });
  it('mixed: price, quantity and discount together', () => {
    expect(
      parts(explain([{ product: 'milk', qty: 26, price: 7, unit: 'ליטר' }, { product: null, qty: 1, price: -5, text: 'הנחה' }], [noteOf('a', [milk(24)])])),
    ).toEqual({ price: 1560, quantity: 1280, discount: -500 });
  });
  it('a line of a note from another month, and a line of a note billed on another invoice', () => {
    const outside = new Map<string, OutsideReason>([['8', 'otherMonth'], ['9', 'billedTwice']]);
    const line = (note: string, qty: number): Billed => ({ product: 'milk', qty, price: 6.4, unit: 'ליטר', note });
    const e = explain([line('1', 24), line('8', 10), line('9', 5)], [noteOf('a', [milk(24)], '1')], { outside });
    expect(parts(e)).toEqual({ otherMonth: 6400, billedTwice: 3200 });
    expect(e.r.parts.otherMonth.lines).toMatchObject([{ noteNumber: '8', agorot: 6400 }]);
  });
  it('a listed note that is not in the system is counted, and its ₪ stays unexplained', () => {
    const e = explain([{ product: 'milk', qty: 24, price: 6.4, unit: 'ליטר', note: '1' }, { product: 'milk', qty: 10, price: 6.4, unit: 'ליטר', note: '7' }], [noteOf('a', [milk(24)], '1')], { missing: ['7'] });
    expect(parts(e)).toEqual({ unexplained: 6400 });
    expect(e.r.notInSystem).toBe(1);
  });
  it('a product on no note, a note line with no order price, a unit that does not convert and a printed total that is off: not explained, never hidden', () => {
    expect(parts(explain([{ product: 'cake', qty: 2, price: 40 }], [noteOf('a', [{ product: 'cake', qty: 2, price: null }])]))).toEqual({ unexplained: 8000 });
    expect(parts(explain([{ product: 'milk', qty: 24, price: 6.4, unit: 'ליטר' }, { product: 'cake', qty: 1, price: 40 }], [noteOf('a', [milk(24)])]))).toEqual({ unexplained: 4000 });
    expect(parts(explain([{ product: 'milk', qty: 2, price: 80, unit: 'ארגז' }], [noteOf('a', [milk(24)])]))).toEqual({ unexplained: 640 });
    expect(parts(explain([{ product: 'milk', qty: 24, price: 6.4, unit: 'ליטר' }], [noteOf('a', [milk(24)])], { subtotal: 150 }))).toEqual({ unexplained: -360 });
  });
  it('a line that names its note is compared with that note: two gaps that cancel out are still two gaps', () => {
    const line = (note: string, qty: number): Billed => ({ product: 'milk', qty, price: 6.4, unit: 'ליטר', note });
    const e = explain([line('1', 10), line('2', 5)], [noteOf('a', [milk(8)], '1'), noteOf('b', [milk(7)], '2')]);
    expect(e.r.gapAgorot).toBe(0);
    expect(e.r.parts.quantity.lines.map((l) => [l.noteNumber, l.agorot])).toEqual(expect.arrayContaining([['1', 1280], ['2', -1280]]));
  });
  it('a discount takes money off: a positive amount is goods, and so is a return', () => {
    expect(isDiscountLine({ id: 'x', productId: null, qtyBilled: 10, unit: 'kg', unitPriceBilled: 24, lineTotal: 240 }, 'מלפפון אחרי הנחה')).toBe(false);
    for (const productId of [null, 'cucumber']) {
      for (const text of ['מלפפון', 'מלפפון אחרי הנחה']) expect(isDiscountLine({ id: 'x', productId, qtyBilled: -2, unit: 'kg', unitPriceBilled: 5, lineTotal: -10 }, text)).toBe(false);
    }
    expect(isDiscountLine({ id: 'x', productId: null, qtyBilled: 1, unit: 'kg', unitPriceBilled: -5, lineTotal: -5 }, null)).toBe(true);
    expect(isDiscountLine({ id: 'x', productId: null, qtyBilled: -1, unit: 'kg', unitPriceBilled: 5, lineTotal: -5 }, 'הנחת כמות')).toBe(true);
    expect(parts(explain([{ product: 'milk', qty: 24, price: 6.4, unit: 'ליטר' }, { product: null, qty: 10, price: 24, text: 'מלפפון אחרי הנחה' }], [noteOf('a', [milk(24)])]))).toEqual({ unexplained: 24000 });
  });
  it('one product billed in two units, one of which does not convert: its whole difference is not explained', () => {
    const half: Billed = { product: 'milk', qty: 12, price: 6.4, unit: 'ליטר' };
    const same = explain([half, { product: 'milk', qty: 1, price: 76.8, unit: 'ארגז' }], [noteOf('a', [milk(24)])]);
    expect(parts(same)).toEqual({});
    expect(RESIDUAL_CAUSES.flatMap((c) => same.r.parts[c].lines)).toEqual([]);
    expect(parts(explain([half, { product: 'milk', qty: 1, price: 80, unit: 'ארגז' }], [noteOf('a', [milk(24)])]))).toEqual({ unexplained: 320 });
  });
  it('kilograms against grams', () => {
    expect(parts(explain([{ product: 'salt', qty: 2000, price: 0.005, unit: 'גרם' }], [noteOf('a', [{ product: 'salt', qty: 2, price: 4, unit: 'ק״ג' }])]))).toEqual({ price: 200 });
  });
  it('200 random invoices: the parts add up to the gap, and the lines of each part to the part', () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const names = ['a', 'b', 'c', 'd', 'e'];
    for (let k = 0; k < 200; k++) {
      const notes = Array.from({ length: rnd(6) }, (_, i) =>
        noteOf(`n${i}`, names.slice(0, 1 + rnd(5)).map((p) => ({ product: p, qty: rnd(4000) / 1000, price: rnd(12) ? rnd(99999) / 10000 : null, unit: rnd(4) ? 'ק״ג' : 'גרם' })), rnd(2) ? String(i) : null),
      );
      const billed: Billed[] = Array.from({ length: 1 + rnd(7) }, () => ({
        product: rnd(6) ? names[rnd(5)]! : null, qty: rnd(9000) / 1000, price: (rnd(99999) - 5000) / 10000, unit: ['ק״ג', 'גרם', 'יח׳'][rnd(3)]!,
        ...(rnd(5) ? {} : { text: 'הנחה' }), ...(rnd(2) ? { note: String(rnd(9)) } : {}),
      }));
      const e = explain(billed, notes, { outside: new Map([['7', 'otherMonth'], ['8', 'billedTwice']]), missing: rnd(2) ? ['6'] : [], ...(rnd(4) ? {} : { subtotal: rnd(9999) / 100 }) });
      parts(e);
      for (const c of RESIDUAL_CAUSES) {
        if (c !== 'unexplained') expect(lineSum(e.r, c)).toBe(e.r.parts[c].agorot);
        else expect(lineSum(e.r, c) + e.r.parts.unexplained.restAgorot).toBe(e.r.parts.unexplained.agorot);
      }
    }
  });
});
const lineSum = (r: Residual, c: (typeof RESIDUAL_CAUSES)[number]) => r.parts[c].lines.reduce((s, l) => s + l.agorot, 0);
