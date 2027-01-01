import type { AppLocale } from '@/lib/i18n/config';
import { createTranslator } from '@/lib/i18n/translate';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { recovery } from '@/lib/i18n/messages/recovery';
import { formatIls } from '@/lib/money';
import { lineMath, mathGivesSum, unitsOver, type LetterLine } from './letters';

const PRICE_LINE = { order: 'letter.priceOrder', agreed: 'letter.priceAgreed', usual: 'letter.priceUsual', ours: 'letter.priceOurs' } as const;

/**
 * One letter line's basis in the supplier's words (W2-10 acceptance 4, owner
 * 7.11: the invoice is the subject, never "חויבנו"): "בחשבונית 10 × ₪149.00 ·
 * בהזמנה ₪139.00 (הזמנה PO-17, 12.10.2026) = ₪100.00". A price line says what the
 * price was really compared with (`priceBasis`): a price the supplier saw in the order, another
 * agreed price, their usual one, or the one in our books; not known → null, and the caller's
 * neutral line. The order is named by the number the supplier knows it by, or not at all.
 * Display only — the ₪ asked is the claim's, never recomputed here; "=" only when the line's
 * numbers give it.
 * TODO(W2-09b): build from `whySegments` once flags/why.ts lands.
 */
export function letterLineText(
  l: Pick<LetterLine, 'type' | 'expected' | 'actual' | 'deltaAmount' | 'amount' | 'priceBasis' | 'poRef' | 'orderDate'> & { severity?: string | null },
  locale: AppLocale,
): string | null {
  const m = lineMath(l);
  if (!m || (m.kind === 'price' && !l.priceBasis)) return null;
  const t = createTranslator(locale, recovery);
  const base = t.locale;
  const ils = (v: number) => formatIls(v, { locale: base, maximumFractionDigits: 2 });
  const num = (v: number) => formatNumber(v, base, { maximumFractionDigits: 3 });
  const day = l.orderDate ? formatDate(l.orderDate, base) : null;
  const ref = !l.poRef ? '' : day ? t('letter.ref', { po: l.poRef, date: day }) : t('letter.refNumber', { po: l.poRef });
  const body = (() => {
    switch (m.kind) {
      case 'price':
        return t(PRICE_LINE[l.priceBasis!], { qty: num(m.qty), charged: ils(m.charged), expected: ils(m.expected) });
      case 'qty':
        return t('letter.qty', { billed: num(m.billed), received: num(m.received), diff: num(unitsOver(m)), price: ils(m.unitPrice) });
      case 'qtyReceived':
        return t('letter.qtyReceived', { ordered: num(m.ordered), received: num(m.received), diff: num(unitsOver(m)), price: ils(m.unitPrice) });
      case 'vat':
        return t('letter.vat', { charged: ils(m.charged), expected: ils(m.expected) });
      case 'total':
        return t('letter.total', { charged: ils(m.charged), expected: ils(m.expected) });
      case 'unordered':
        return t('letter.unordered', { qty: num(m.qty) });
    }
  })();
  return t(mathGivesSum(m, l.amount) ? 'letter.line' : 'letter.lineNoSum', { body, ref, amount: ils(l.amount) });
}
