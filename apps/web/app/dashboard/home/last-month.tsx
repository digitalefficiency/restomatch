import Link from 'next/link';
import type { UserRole } from '@restomatch/db';
import { heroWithMoney } from '@/lib/heroMoney';
import { canSeeRoute } from '@/lib/roles';
import { formatDate } from '@/lib/i18n/format';
import type { Locale } from '@/lib/i18n/config';
import type { Translator } from '@/lib/i18n/translate';
import type { he as overviewHe } from '@/lib/i18n/messages/overview/he';
import { cn } from '@/lib/components/cn';
import { Money } from '@/lib/components/money';
import { agorotOf, heroMonthKey, leakHeroState } from '@/lib/components/hero';
import { HERO_LINK } from '@/lib/components/hero/classes';
import { previousMonth } from '../reports/monthly/logic';
import { rich } from '../reports/monthly/rich';
import { loadLastMonth, loadRecoveryFlags } from './data';

/**
 * Without the report the sum is the link. A finger gets 44 px around it, so that the sentence keeps its lines; the
 * underline is the figure's own, because the one of a link does not reach into Money's box.
 */
const SUM_LINK = 'relative [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-3.5 [@media(pointer:coarse)]:before:content-[""]';
const SUM_UNDERLINE = 'underline decoration-1 underline-offset-2';

const failed = (error: unknown) => {
  console.warn('[home] last month line', error);
  return null;
};

/**
 * The first days of a month: nothing was checked yet and the leak card shows "—", so one quiet line says what last month
 * came to and leads to its report. The home card and the leak screen show this same line, and read it only then.
 *
 *  - The sum is last month's own leak, the number its report shows, never the "same days last month" of the comparison.
 *  - "Can still change until the 10th" only while the month is open (LeakMonthClose): not once that day has come, and not
 *    for a month that never closes.
 *  - Nothing was checked last month either, or it could not be read: no line, and the card stands as it did.
 */
export async function LastMonthLine({
  current,
  role,
  t,
  locale,
  className,
}: {
  /** This month, as the card has it. */
  current: { monthStart: string; monthEnd: string };
  role: UserRole;
  t: Translator<typeof overviewHe>;
  locale: Locale;
  className?: string;
}) {
  const thisMonth = heroMonthKey(current.monthStart, current.monthEnd);
  if (!thisMonth) return null;
  const month = previousMonth(thisMonth);
  const [read, flags] = await Promise.all([loadLastMonth(month).catch(failed), loadRecoveryFlags().catch(failed)]);
  const last = read && heroWithMoney(read.hero);
  // A month that turned between the two reads is not the one before this.
  if (!last || Date.parse(last.monthEnd) !== Date.parse(current.monthStart)) return null;
  const state = leakHeroState(last);
  if (state !== 'leak' && state !== 'clean') return null;

  const name = formatDate(last.monthStart, locale, { month: 'long' });
  const report = flags?.monthlyReport && canSeeRoute(role, '/dashboard/reports') ? `/dashboard/reports/monthly?month=${month}` : null;
  const sum = (
    <Money
      value={last.leakIls}
      context="inline"
      // Under half a shekel the whole number would be "0 ₪".
      decimals={last.leakIls < 0.5 ? 2 : undefined}
      locale={locale}
      className={report ? undefined : SUM_UNDERLINE}
    />
  );

  return (
    <div className={cn('print:hidden', className)} data-testid="last-month">
      <p className="tabular-nums text-fg-secondary" data-testid="last-month-words">
        {state === 'clean'
          ? t('hero.lastMonth.clean', { month: name, clean: t('hero.clean', { count: last.matchedInvoiceCount }) })
          : rich(t('hero.lastMonth.leak', { month: name, amount: '{amount}' }), {
              amount: (
                <b className="font-semibold text-fg" data-testid="last-month-sum" data-money-agorot={agorotOf(last.leakIls)}>
                  {report ? (
                    sum
                  ) : (
                    <Link href="/dashboard/leaks?p=last_month" className={SUM_LINK}>
                      {sum}
                    </Link>
                  )}
                </b>
              ),
            })}
        {read.close?.state === 'open' ? ` ${t('hero.lastMonth.canChange', { day: Number(read.close.closesOn.slice(-2)) })}` : null}
      </p>
      {report ? (
        <Link
          href={report}
          className={cn(HERO_LINK, 'touch-target mt-1 [@media(pointer:coarse)]:mt-0 [@media(pointer:coarse)]:min-h-11')}
          data-testid="last-month-report"
        >
          {t('hero.lastMonth.report', { month: name })}
        </Link>
      ) : null}
    </div>
  );
}
