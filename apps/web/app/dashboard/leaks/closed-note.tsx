import Link from 'next/link';
import { heroMonthKey } from '@/lib/components/hero';
import { formatDate } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { leaks as leaksNs } from '@/lib/i18n/messages/leaks';
import { createServerCaller } from '@/lib/trpc/server';

/**
 * Under the number of a closed month whose rows are read live: the number stays as it was at the
 * closing, the rows are as of today, and what lies between them is listed in the month's report.
 * Renders nothing for any other period.
 */
export async function ClosedMonthNote({ hero }: { hero: { closedAt?: string; monthStart: string; monthEnd: string } }) {
  if (!hero.closedAt) return null;
  const [t, locale] = await Promise.all([getT(leaksNs), getLocale()]);
  const flags = await (await createServerCaller()).recovery.flags().catch(() => null);
  const month = flags?.monthlyReport ? heroMonthKey(hero.monthStart, hero.monthEnd) : null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-body-sm text-fg-secondary" data-testid="closed-month-note">
      <span>{t('closedMonth.note', { date: formatDate(hero.closedAt, locale) })}</span>
      {month ? (
        <Link href={`/dashboard/reports/monthly?month=${month}`} className="touch-target inline-flex items-center text-fg-link underline-offset-2 hover:underline print:hidden">
          {t('closedMonth.link')}
        </Link>
      ) : null}
    </p>
  );
}
