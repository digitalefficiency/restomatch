import 'server-only';
import type { Locale } from '@/lib/i18n/config';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { createTranslator } from '@/lib/i18n/translate';
import { approvals } from '@/lib/i18n/messages/approvals';
import { leaks } from '@/lib/i18n/messages/leaks';
import { formatIls } from '@/lib/money';
import { discrepancyLabel, displayName } from '../../approvals/vocab';
import { ANSWER_DAYS } from '../../recovery/logic';
import type { LetterheadBlock } from './letterhead';
import { letterLineText } from './letter-line';
import { addDays, letterMonths, type LetterLine, type SupplierLetter } from './letters';
import { lineMathText } from './why';

const REASON_TYPES = [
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
] as const;

const PRICE_REASON = {
  order: 'claims.reason.PRICE_HIGHER',
  agreed: 'claims.reason.PRICE_AGREED',
  usual: 'claims.reason.PRICE_USUAL',
  ours: 'claims.reason.PRICE_OURS',
} as const;

export interface LetterLineView {
  key: string;
  invoiceNumber: string;
  invoiceDate: string | null;
  item: string;
  reason: string;
  math: string | null;
  amount: number;
  amountText: string;
  basis: LetterLine['basis'];
}

export interface LetterSectionView {
  kind: 'beforePayment' | 'forCredit';
  lines: LetterLineView[];
  subtotalText: string;
}

/**
 * One supplier's letter with every value already worded: plain data, so the letters page and the
 * document beside the credits table draw the SAME letter (DS3-09), and the letter model with its
 * server-only VAT rules stays on the server.
 */
export interface LetterView {
  key: string;
  supplierId: string | null;
  supplier: string;
  restaurant: string;
  signer: string;
  sender: LetterheadBlock;
  today: string;
  replyBy: string;
  subject: string;
  sections: LetterSectionView[];
  lineCount: number;
  total: number;
  totalText: string;
  mixedBasis: boolean;
  claimIds: string[];
  /** The press's own id, link and address (server-built), or null for a letter with no supplier. */
  handoff: { letterId: string; token: string | null; fingerprint: string; whatsapp: string | null; email: string | null } | null;
  /**
   * The plain text handed to WhatsApp / mail: exactly the letter's lines and total, and the link to the
   * supplier's reply page when that page is on. The printed letter never carries the link.
   */
  message: string;
}

export function letterView(
  letter: SupplierLetter,
  from: { restaurant: string; signer: string; sender: LetterheadBlock; nowIso: string },
  locale: Locale,
): LetterView {
  const t = createTranslator(locale, leaks);
  const ta = createTranslator(locale, approvals);
  const ils = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
  const { restaurant, signer, sender, nowIso } = from;
  const today = formatDate(nowIso, locale);
  const replyBy = formatDate(addDays(nowIso, ANSWER_DAYS), locale);
  const supplier = displayName(locale, letter.supplierName, letter.supplierNameEn) || '—';
  const itemOf = (l: LetterLine) =>
    displayName(locale, l.productName, l.productNameEn) || displayName(locale, l.lineDescription, l.lineDescriptionEn) || '—';
  const reasonOf = ({ type, severity, priceBasis }: LetterLine) => {
    if (type === 'PRICE_HIGHER') return t(PRICE_REASON[priceBasis ?? 'ours']);
    // Billed for what came, and more came than was ordered: the invoice itself is right about the quantity.
    if (type === 'QTY_OVER' && (severity === 'warn' || severity === 'info')) return t('claims.reason.QTY_OVER_ORDER');
    return (REASON_TYPES as readonly string[]).includes(type) ? t(`claims.reason.${type as (typeof REASON_TYPES)[number]}`) : discrepancyLabel(ta, type);
  };
  const dayOf = (l: LetterLine) => (l.invoiceDate ? formatDate(l.invoiceDate, locale) : null);
  /** The message prints no date of its own, so an invoice with no number is named there by its day. */
  const namedInMessage = (l: LetterLine) =>
    l.invoiceNumber ?? (dayOf(l) ? t('claims.invoiceByDate', { date: dayOf(l)! }) : t('claims.noInvoiceNumber'));
  const all = [...letter.beforePayment, ...letter.forCredit];
  const lineOf = (l: LetterLine): LetterLineView => ({
    key: l.key,
    invoiceNumber: l.invoiceNumber ?? t('claims.noInvoiceNumber'),
    invoiceDate: dayOf(l),
    item: itemOf(l),
    reason: reasonOf(l),
    // W2-10: the supplier's words (the invoice is the subject, the order named); the leak card keeps lineMathText.
    math: letterLineText(l, locale) ?? lineMathText(l, locale),
    amount: l.amount,
    amountText: ils(l.amount),
    basis: l.basis,
  });
  const sections: LetterSectionView[] = [];
  if (letter.beforePayment.length > 0)
    sections.push({ kind: 'beforePayment', lines: letter.beforePayment.map(lineOf), subtotalText: ils(letter.beforePaymentTotal) });
  if (letter.forCredit.length > 0)
    sections.push({ kind: 'forCredit', lines: letter.forCredit.map(lineOf), subtotalText: ils(letter.forCreditTotal) });
  // The subject (the page, the print and the e-mail): the months of the letter's own lines, never the screen's.
  const months = letterMonths(letter, locale);
  const totalText = ils(letter.total);
  return {
    key: letter.key,
    supplierId: letter.supplierId,
    supplier,
    restaurant,
    signer,
    sender,
    today,
    replyBy,
    subject: months ? t('claims.subject', { months }) : t('claims.subjectNoMonth'),
    sections,
    lineCount: all.length,
    total: letter.total,
    totalText,
    mixedBasis: new Set(all.map((l) => l.basis)).size > 1,
    claimIds: letter.claimIds,
    handoff: letter.handoff
      ? {
          letterId: letter.handoff.letterId,
          token: letter.handoff.token,
          fingerprint: letter.handoff.fingerprint,
          whatsapp: letter.handoff.whatsapp,
          email: letter.handoff.email,
        }
      : null,
    message: [
      t('claims.text.greeting', { supplier }),
      t('claims.text.intro', { restaurant, amount: totalText, count: formatNumber(all.length, locale) }),
      ...all.map((x) =>
        t('claims.text.line', { invoice: namedInMessage(x), item: itemOf(x), reason: reasonOf(x), amount: ils(x.amount) }),
      ),
      t('claims.text.total', { amount: totalText }),
      t('claims.text.replyBy', { date: replyBy }),
      ...(letter.handoff?.replyUrl ? // The address stands alone on its line: the translator's direction marks would become part of the link.
          [t('claims.text.link'), letter.handoff.replyUrl] : []),
      t('claims.text.sign', { signer: signer || restaurant, restaurant }),
    ].join('\n'),
  };
}
