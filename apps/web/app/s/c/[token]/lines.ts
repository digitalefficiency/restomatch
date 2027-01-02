import type { claimPortal } from '@restomatch/api';
import { displayName } from '@/lib/components/displayName';
import type { Locale } from '@/lib/i18n/config';
import { formatDate } from '@/lib/i18n/format';
import { basisText } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';
import { letterLineText } from '@/app/dashboard/leaks/claims/letter-line';
import { lineMathText } from '@/app/dashboard/leaks/claims/why';
import type { ClaimFormLine } from './answer-form';
import { claimCopy, fill } from './copy';

/** The letter's lines as the supplier reads them, every value already worded. */
export function formLines(lines: ReadonlyArray<claimPortal.ClaimLetterLine>, locale: Locale): ClaimFormLine[] {
  const c = claimCopy(locale);
  const invoiceOf = (number: string | null, day: string | null) => {
    const date = day ? formatDate(day, locale) : null;
    if (number) return date ? fill(c.invoice, { number, date }) : fill(c.invoiceNoDate, { number });
    return date ? fill(c.invoiceNoNumber, { date }) : c.invoiceUnknown;
  };
  /** The letter's own row, from the facts it kept. A line credited in part since then no longer comes to that sum, so it says no "=". */
  const mathOf = ({ facts, amountAgorot }: claimPortal.ClaimLetterLine) => {
    if (!facts) return null;
    const said = { ...facts, amount: amountAgorot / 100 };
    return letterLineText(said, locale) ?? lineMathText(said, locale);
  };
  return lines.map((l) => ({
    claimId: l.claimId,
    invoice: invoiceOf(l.invoiceNumber, l.invoiceDate),
    item: displayName(l.item ?? '', l.itemEn, locale).primary,
    reason: c.reasons[l.reason],
    math: mathOf(l),
    amount: formatIls(l.amountAgorot / 100, { locale, maximumFractionDigits: 2 }),
    basis: basisText(l.basis, locale),
  }));
}
