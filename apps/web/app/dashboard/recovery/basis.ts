import type { Locale } from '@/lib/i18n/config';
import { overview } from '@/lib/i18n/messages/overview';
import { createTranslator } from '@/lib/i18n/translate';
import { basisText } from '@/lib/invoices/words';
import type { SumBasis } from './logic';

/** The VAT words under an amount of credit requests; a sum of several bases says so, as the home page does. */
export function basisCaption(basis: SumBasis, locale: Locale): string {
  return basis === 'mixed' ? createTranslator(locale, overview)('needs.basisMixed') : basisText(basis, locale);
}
