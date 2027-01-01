'use client';

import Link from 'next/link';
import { cn } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { PERIODS, type Period, type Stage } from './logic';

/** The desk's address for a period and a stage ("מה קרה" included), leaving out what is the default. */
export function periodHref(period: Period, tab: Stage | 'history' | 'track' | null | string): string {
  const q = new URLSearchParams();
  if (tab && tab !== 'track') q.set('tab', tab);
  if (period !== 'all') q.set('p', period);
  const qs = q.toString();
  return `/dashboard/recovery${qs ? `?${qs}` : ''}`;
}

export function PeriodNav({ period, tab }: { period: Period; tab: string | null }) {
  const t = useT(recovery);
  return (
    <nav aria-label={t('period.label')} className="flex flex-wrap items-center gap-0.5 text-sub" data-testid="recovery-period">
      {PERIODS.map((p) => (
        <Link
          key={p}
          href={periodHref(p, tab)}
          scroll={false}
          aria-current={period === p ? 'true' : undefined}
          className={cn(
            'inline-flex min-h-11 min-w-11 items-center justify-center rounded-control px-2.5 md:min-h-8 md:min-w-0',
            period === p ? 'bg-surface-sunken font-medium text-fg' : 'text-fg-secondary hover:text-fg',
          )}
        >
          {t(`period.${p}`)}
        </Link>
      ))}
    </nav>
  );
}
