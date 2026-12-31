import { payByRemainderText } from '@/lib/invoices/words';
import type { RegisterRow, RowContext } from './model';

/**
 * INV-02 · "לתשלום עד" (SPEC §2.3): the pay-by day, and quietly how long is left. The day is the
 * pay run's (`payBy`), a calendar day and not a moment. Pure.
 */
export interface Due {
  /** dd.MM.yyyy */
  date: string;
  /** "נותרו 20 ימים" / "היום האחרון"; null when nothing is left to say. */
  left: string | null;
}

/** Null when no pay-by day is known, and for a copy that is held: nobody is to pay it by any day. */
export function dueOf(
  row: Pick<RegisterRow, 'payBy' | 'state' | 'place' | 'totalInclVatAgorot'>,
  { now, locale, timeZone }: Pick<RowContext, 'now' | 'locale' | 'timeZone'>,
): Due | null {
  if (!row.payBy || row.place === 'dup') return null;
  // A paid invoice and a credit note wait for no payment: their day has no countdown. A day that has
  // passed has no approved words, so it stands alone too.
  const toPay = row.state !== 'paid' && row.totalInclVatAgorot >= 0;
  return {
    date: row.payBy.date.split('-').reverse().join('.'),
    left: toPay ? payByRemainderText(row.payBy, now, locale, timeZone) : null,
  };
}
