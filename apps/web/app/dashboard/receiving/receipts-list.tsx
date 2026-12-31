import Link from 'next/link';
import { PackageCheck } from 'lucide-react';
import type { Locale } from '@/lib/i18n/config';
import type { MessageKey, MessageVars, TranslateOptions, Translator } from '@/lib/i18n/translate';
import type { he as overviewHe } from '@/lib/i18n/messages/overview/he';
import { deliveriesHref } from '@/lib/nav/deliveries';
import type { BoardItem } from '../home/board';
import { TruckRow } from '../home/receiving-board';

type T = Translator<typeof overviewHe>;

/**
 * "קבלות", the receiver's second tab (UNSLOP-08): only what was already received today, the
 * latest first. Every row opens the closed receipt, read-only. What still has to be received
 * waits on "היום". No ₪.
 */
export function ReceiptsList({ received, t, locale }: { received: readonly BoardItem[]; t: T; locale: Locale }) {
  if (received.length === 0) {
    return (
      <div data-testid="receipts-empty" className="rounded-2xl border border-line bg-surface px-5 py-6 text-center">
        <PackageCheck className="mx-auto h-8 w-8 text-subtle" aria-hidden="true" />
        <p className="mt-2 text-base font-semibold text-ink">{t('board.receipts.empty')}</p>
        <Link
          href={deliveriesHref('receiver')}
          className="mt-1 inline-flex min-h-12 items-center justify-center rounded-lg px-2 text-base font-semibold text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        >
          {t('board.receipts.toDeliveries')}
        </Link>
      </div>
    );
  }
  return (
    <ul data-testid="receipts-list" data-record="" className="grid grid-cols-1 gap-2 lg:grid-cols-2">
      {received.map((item) => (
        <li key={item.poId}>
          <TruckRow item={item} t={t} locale={locale} />
        </li>
      ))}
    </ul>
  );
}

/** The board's words for a receipt opened from "קבלות": its back link names the tab it returns to. */
export function receiptWords(t: T): T {
  const words = (key: MessageKey<typeof overviewHe>, vars?: MessageVars, opts?: TranslateOptions) =>
    t(key === 'board.receipt.back' ? 'board.receipts.back' : key, vars, opts);
  return Object.assign(words, { locale: t.locale, appLocale: t.appLocale });
}
