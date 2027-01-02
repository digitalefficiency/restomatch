import Link from 'next/link';
import type { LeakMonthClose } from '@restomatch/charts';
import { cn } from '@/lib/components';
import { moneyText } from '@/lib/components/money/format';
import type { Locale } from '@/lib/i18n/config';
import { formatDate } from '@/lib/i18n/format';
import { getT } from '@/lib/i18n/server';
import { reports as reportsNs } from '@/lib/i18n/messages/reports';
import { displayName } from '../../approvals/vocab';

type Closed = Extract<LeakMonthClose, { state: 'closed' }>;
type Correction = Closed['corrections'][number];

/** Rows shown before "the rest". */
const SHOWN = 20;

/** "+₪50" / "-₪50": the formatter's own text of the negative amount, so both signs sit alike in Hebrew. */
export function signedMoney(agorot: number, locale: Locale): string {
  const text = moneyText(-Math.abs(agorot) / 100, 'line', locale, 2);
  return agorot > 0 ? text.replace('-', '+') : text;
}

/** What happened, in words. A date can move an invoice out of the month or into it. */
export function correctionKey(c: Pick<Correction, 'code' | 'deltaAgorot'>) {
  return c.code === 'date_moved' && c.deltaAgorot > 0 ? ('corrections.date_moved_in' as const) : (`corrections.${c.code}` as const);
}

/**
 * What changed in a closed month since its closing, beside the number and never in it: one dated row
 * per change, and their sum. Never red: a correction is a fact, not an alarm. `print` = the printed page's copy.
 */
export async function Corrections({ close, locale, print = false }: { close: Closed; locale: Locale; print?: boolean }) {
  const t = await getT(reportsNs);
  const rows = [...close.corrections].reverse();
  const id = (name: string) => (print ? undefined : name);
  const sum = 'shrink-0 text-end font-medium tabular-nums text-fg md:order-5';
  const Row = ({ c }: { c: Correction }) => (
    <li
      data-testid={id('report-correction')}
      data-code={c.code}
      data-agorot={c.deltaAgorot}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 border-b border-line-rule py-2 text-body-sm last:border-0 md:grid-cols-[6rem_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.6fr)_7rem]"
    >
      <span className="min-w-0 truncate text-fg md:order-2">{displayName(locale, c.supplierName, c.supplierNameEn) || t('by.noSupplier')}</span>
      <bdi className={sum}>{signedMoney(c.deltaAgorot, locale)}</bdi>
      <span className="col-span-2 flex flex-wrap items-baseline gap-x-3 text-fg-secondary md:contents">
        <span className="tabular-nums md:order-1">{formatDate(c.at, locale)}</span>
        <span className="min-w-0 md:order-3">
          {c.invoiceId && !print ? (
            <Link
              href={`/dashboard/invoices/${c.invoiceId}`}
              className="touch-target inline-flex max-w-full items-center truncate text-fg-link underline-offset-2 hover:underline"
            >
              <bdi>{c.invoiceNumber ?? t('corrections.noNumber')}</bdi>
            </Link>
          ) : (
            <bdi>{c.invoiceNumber ?? t('corrections.noNumber')}</bdi>
          )}
        </span>
        <span className="min-w-0 md:order-4">{t(correctionKey(c))}</span>
      </span>
    </li>
  );
  return (
    <section
      aria-label={t('corrections.title')}
      data-testid={id('report-corrections')}
      data-count={rows.length}
      className={cn('rounded-card border border-line-rule bg-surface px-4 py-3 sm:px-6', !print && 'shadow-e1')}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        {print ? <p className="text-title-sm text-fg">{t('corrections.title')}</p> : <h2 className="text-title-sm text-fg">{t('corrections.title')}</h2>}
        <p className="text-caption text-fg-tertiary">{t('corrections.hint')}</p>
      </div>
      {rows.length === 0 ? (
        <p className="mt-1 text-body-sm text-fg-secondary">{t('corrections.none')}</p>
      ) : (
        <>
          <ul className="mt-1">
            {rows.slice(0, print ? undefined : SHOWN).map((c) => (
              <Row key={c.id} c={c} />
            ))}
          </ul>
          {!print && rows.length > SHOWN ? (
            <details>
              <summary className="touch-target inline-flex cursor-pointer items-center text-body-sm font-medium text-fg-link">
                {t('corrections.rest', { count: rows.length - SHOWN })}
              </summary>
              <ul>
                {rows.slice(SHOWN).map((c) => (
                  <Row key={c.id} c={c} />
                ))}
              </ul>
            </details>
          ) : null}
          <p className="flex items-baseline justify-between gap-4 border-t border-line pt-2 text-body-sm font-medium text-fg">
            <span>{t('corrections.total')}</span>
            <bdi className="tabular-nums" data-testid={id('report-corrections-total')} data-agorot={close.correctionsAgorot}>
              {signedMoney(close.correctionsAgorot, locale)}
            </bdi>
          </p>
        </>
      )}
    </section>
  );
}
