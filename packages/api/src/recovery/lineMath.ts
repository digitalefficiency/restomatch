import type { LetterPriceBasis } from './priceBasis';

/**
 * How a claim line's ₪ was reached, from the engine's expected / actual (display only: the claimed amount
 * itself is never recomputed). One rule for the printed letter, the message, the page the supplier opens and
 * the leak card. Each shape states only what the engine's row actually holds:
 *  • PRICE_HIGHER   expected = the reference price (the order's, OR the supplier's
 *                   usual p90 — the line can't tell which), actual = billed price
 *                   → qty = |Δ| ÷ (billed − expected); worded neutrally ("expected price").
 *  • QTY_OVER block expected = received qty, actual = billed qty (billed > received)
 *  • QTY_OVER other expected = ordered qty, actual = received qty (more arrived than ordered)
 *  • VAT_MISMATCH   expected = VAT on the subtotal, actual = VAT on the invoice
 *  • TOTAL_MISMATCH expected = Σ lines, actual = the invoice subtotal
 *  • UNORDERED_ITEM actual = billed qty
 */
export type LineMath =
  | { kind: 'price'; qty: number; charged: number; expected: number }
  | { kind: 'qty'; billed: number; received: number; unitPrice: number }
  | { kind: 'qtyReceived'; ordered: number; received: number; unitPrice: number }
  | { kind: 'vat'; charged: number; expected: number }
  | { kind: 'total'; charged: number; expected: number }
  | { kind: 'unordered'; qty: number };

/** The engine's row, as far as the calculation reads it. */
export interface GapNumbers {
  type: string;
  severity?: string | null;
  expected: number | null;
  actual: number | null;
  deltaAmount: number | null;
}

const round = (v: number, dp: number) => Math.round(v * 10 ** dp) / 10 ** dp;

export function lineMath(l: GapNumbers): LineMath | null {
  const { expected: e, actual: a } = l;
  const delta = l.deltaAmount == null ? null : Math.abs(l.deltaAmount);
  switch (l.type) {
    case 'PRICE_HIGHER':
      if (e == null || a == null || delta == null || !(a > e)) return null;
      return { kind: 'price', qty: round(delta / (a - e), 3), charged: a, expected: e };
    case 'QTY_OVER':
      if (e == null || a == null || delta == null || !(a > e)) return null;
      // Only the block shape is billed-vs-received; unknown severity → no basis line.
      if (l.severity === 'block') return { kind: 'qty', billed: a, received: e, unitPrice: round(delta / (a - e), 2) };
      if (l.severity === 'warn' || l.severity === 'info')
        return { kind: 'qtyReceived', ordered: e, received: a, unitPrice: round(delta / (a - e), 2) };
      return null;
    case 'VAT_MISMATCH':
      return e == null || a == null ? null : { kind: 'vat', charged: a, expected: e };
    case 'TOTAL_MISMATCH':
      return e == null || a == null ? null : { kind: 'total', charged: a, expected: e };
    case 'UNORDERED_ITEM':
      return a == null ? null : { kind: 'unordered', qty: a };
    default:
      return null;
  }
}

/** The units a quantity line is about: billed − received, or received − ordered (as shown, 3 dp). */
export function unitsOver(m: Extract<LineMath, { unitPrice: number }>): number {
  return m.kind === 'qty' ? round(m.billed - m.received, 3) : round(m.received - m.ordered, 3);
}

/**
 * Do the numbers printed on the line give the claimed sum, to the agora? Only then may the line say "=".
 * A capped request or a rounded price does not; units with no price beside them give no sum at all.
 */
export function mathGivesSum(m: LineMath, amount: number): boolean {
  const agorot = (v: number) => Math.round(v * 100);
  const times = (qty: number, priceAgorot: number) => Math.round((Math.round(qty * 1000) * priceAgorot) / 1000);
  const asked = agorot(amount);
  switch (m.kind) {
    case 'price':
      return times(m.qty, agorot(m.charged) - agorot(m.expected)) === asked;
    case 'qty':
    case 'qtyReceived':
      return times(unitsOver(m), agorot(m.unitPrice)) === asked;
    case 'vat':
    case 'total':
      return Math.abs(agorot(m.charged) - agorot(m.expected)) === asked;
    case 'unordered':
      return false;
  }
}

/**
 * What a letter prints under a line about how its sum was reached: the numbers, what a price was compared
 * with, and the order by the number the supplier knows. Nothing else of a gap leaves with the letter, so the
 * page the supplier opens is given these and no more.
 */
export interface LetterLineFacts {
  math: LineMath;
  priceBasis: LetterPriceBasis | null;
  poRef: string | null;
  orderDate: string | null;
}

/** Null when the letter prints no calculation for the line. */
export function letterFacts(
  l: GapNumbers & { priceBasis?: LetterPriceBasis | null; poRef?: string | null; orderDate?: string | null },
): LetterLineFacts | null {
  const math = lineMath(l);
  if (!math) return null;
  const priceBasis = math.kind === 'price' ? (l.priceBasis ?? null) : null;
  // A price we cannot name the source of is told by its numbers alone, and a day without an order's number names nothing.
  const poRef = math.kind === 'price' && !priceBasis ? null : (l.poRef ?? null);
  return { math, priceBasis, poRef, orderDate: poRef ? (l.orderDate ?? null) : null };
}
