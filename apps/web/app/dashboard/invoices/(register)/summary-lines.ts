import { calcOf, priceBasisOf, qtyOverKindOf, sameUnit, toNumber4, units4, type GapInput } from '@/app/dashboard/approvals/desk-facts';
import { qtyText, unitText } from '@/app/dashboard/approvals/desk-text';
import type { Locale } from '@/lib/i18n/config';
import { formatPercent } from '@/lib/i18n/format';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import type { AgorotByBasis, VatBasis } from '@/lib/invoices/types';
import { amountText, basisText, gapsOfText } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';

/**
 * INV-02 · the two calculation lines of a gap in a row's summary (SPEC §3.7): "חויבו 9.5 ק״ג,
 * התקבלו 6.5 ק״ג" and "3 ק״ג × ₪12.90 = ₪38.70 לפני מע״מ". The facts are one row of the approvals
 * queue and the arithmetic is the desk's own (`desk-facts.ts` `calcOf`, exact decimals): nothing is
 * divided or guessed here. Facts and words are apart, so the rules can be read without the words. Pure.
 */

/** What the lines read of a queue row (`approvals.myQueue`). */
export type SummaryGap = GapInput & { claimBasis: VatBasis };

export type FirstLine =
  /** Billed over received: ten-thousandths, each of its own unit (null = not known). */
  | { kind: 'billedReceived'; billed4: bigint; billedUnit: string | null; received4: bigint; receivedUnit: string | null }
  /** A price above the agreed one; `rise` is a fraction (0.1 = 10%). */
  | { kind: 'price'; actual4: bigint; expected4: bigint; per: string | null; rise: number };

export type SecondLine =
  /** Quantity × price, printed only when it gives exactly the ₪ the row names. */
  | { kind: 'times'; qty4: bigint; unit: string | null; price4: bigint; agorot: number }
  | { kind: 'amount'; agorot: number; basis: VatBasis };

export interface GapLines {
  first: FirstLine | null;
  second: SecondLine | null;
}

/** One unit, however it is spelled: "ק״ג", "קילו", "kg". */
const isOneUnit = (a: string | null, b: string | null): boolean =>
  sameUnit(a, b) || (a != null && b != null && unitText('en', a).toLowerCase() === unitText('en', b).toLowerCase());

/**
 * The line that says what differs. Only for a bill above what was received and for a price above
 * the order's or the contract's: no words were approved for the other kinds, and a price measured
 * against past prices (p90) has no "instead of".
 */
function firstLineOf(gap: SummaryGap, notCounted: boolean | null): FirstLine | null {
  const actual = units4(gap.actualValue);
  const expected = units4(gap.expectedValue);
  if (actual == null || expected == null || expected < 0n || actual <= expected) return null;
  const received = qtyOverKindOf(gap) === '5b';
  // The engine compares in the order's unit and converts the bill to it (grams to kilograms). What it cannot convert, a
  // crate and a piece, it compares as it stands: the figure of the bill is then in the bill's own unit.
  const asBilled = units4(received ? gap.qtyBilled : gap.unitPriceBilled) === actual && !isOneUnit(gap.billedUnit, gap.orderedUnit);
  if (received) {
    // A line nobody counted has "received 0" too: 0 is said only when the line is known to be counted.
    if (notCounted || (notCounted == null && expected === 0n)) return null;
    const billedUnit = asBilled ? gap.billedUnit : gap.orderedUnit;
    return { kind: 'billedReceived', billed4: actual, billedUnit, received4: expected, receivedUnit: gap.orderedUnit };
  }
  if (gap.type === 'PRICE_HIGHER' && priceBasisOf(gap) !== 'p90' && expected > 0n) {
    // The price of a crate is not "instead of" the price of a kilogram.
    if (asBilled && gap.billedUnit != null && gap.orderedUnit != null) return null;
    const rise = Number(actual - expected) / Number(expected);
    return { kind: 'price', actual4: actual, expected4: expected, per: gap.orderedUnit, rise };
  }
  return null;
}

/**
 * Both lines. `notCounted` is the gap's line in `invoices.detail`; null while it is not known (not
 * read yet, a failed read, or a gap of the whole invoice).
 */
export function gapLinesOf(gap: SummaryGap, notCounted: boolean | null = null): GapLines {
  const first = firstLineOf(gap, notCounted);
  const claim = Number.isFinite(gap.claimAgorot) ? Math.trunc(gap.claimAgorot) : 0;
  // A row that already holds a claim names no ₪ (SPEC §2.7); with nothing to claim there is none.
  if (gap.claimed || claim <= 0) return { first, second: null };
  const amount: SecondLine = { kind: 'amount', agorot: claim, basis: gap.claimBasis };
  const calc = calcOf(gap);
  // A claim capped by the invoice's total, or a converted unit: the amount alone.
  if (calc.kind !== 'times' || calc.left.kind !== 'qty' || calc.right.kind === 'money') return { first, second: amount };
  if (Number(calc.resultAgorot) !== claim) return { first, second: amount };
  // "7.5 ק״ג × ₪7.00" without the line above it would read as the item's price.
  if (!first && (gap.type === 'PRICE_HIGHER' || gap.type === 'QTY_OVER')) return { first, second: amount };
  return { first, second: { kind: 'times', qty4: calc.left.v4, unit: calc.left.unit, price4: calc.right.v4, agorot: claim } };
}

const NO_AGOROT: Readonly<AgorotByBasis> = Object.freeze({ excl: 0, incl: 0, vat: 0 });

/** A unit price keeps the decimals it was printed with, up to four. */
const unitPrice = (v4: bigint, locale: Locale): string => formatIls(toNumber4(v4), { maximumFractionDigits: 4, locale });

function firstText(line: FirstLine, basisSaidBelow: boolean, locale: Locale): string {
  const t = createTranslator(locale, invoices);
  if (line.kind === 'billedReceived') {
    return t('list.summary.billedReceived', {
      billed: qtyText(locale, line.billed4, line.billedUnit),
      received: qtyText(locale, line.received4, line.receivedUnit),
    });
  }
  const facts = { actual: unitPrice(line.actual4, locale), expected: unitPrice(line.expected4, locale), unit: unitText(locale, line.per) };
  // Every ₪ has its VAT basis: the second line says it for both; alone, this line says its own.
  // A rise that would read "0% more" is left to the two prices.
  if (!basisSaidBelow || line.rise < 0.0005) {
    const basis = basisText('excl', locale);
    return line.per ? t('list.summary.priceBasis', { ...facts, basis }) : t('list.summary.priceBasisNoUnit', { ...facts, basis });
  }
  // As the invoice's own screen prints it for the same gap: "10%", "8.2%".
  const pct = formatPercent(line.rise, locale, 1);
  return line.per ? t('list.summary.price', { ...facts, pct }) : t('list.summary.priceNoUnit', { ...facts, pct });
}

/** The two lines in words; null for a line that is not printed. */
export function gapLinesText({ first, second }: GapLines, locale: Locale): { first: string | null; second: string | null } {
  const t = createTranslator(locale, invoices);
  return {
    first: first && firstText(first, second != null, locale),
    second:
      second == null
        ? null
        : second.kind === 'times'
          ? t('list.summary.times', {
              qty: qtyText(locale, second.qty4, second.unit),
              price: unitPrice(second.price4, locale),
              amount: amountText(second.agorot, 'excl', locale),
            })
          : gapsOfText(1, { ...NO_AGOROT, [second.basis]: second.agorot }, locale),
  };
}
