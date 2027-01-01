import { Skeleton } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { recovery } from '@/lib/i18n/messages/recovery';

/** The credits desk before its figures: the head, the four stages, the toolbar and nine supplier rows, each at its real height. */
export default async function Loading() {
  const t = await getT(recovery);
  return (
    <div role="status" aria-label={t('tracker.loading')} data-testid="recovery-loading">
      <div className="flex h-[4.75rem] items-start justify-between">
        <div className="space-y-2">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-6 w-72" />
        </div>
        <Skeleton className="h-9 w-36 rounded-control" />
      </div>
      <div className="mt-4 flex gap-1.5 max-lg:grid max-lg:grid-cols-2 max-lg:gap-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-20 w-full max-w-[232px] rounded-card max-lg:max-w-none" />
        ))}
      </div>
      <div className="mt-3 flex h-11 items-center justify-between">
        <Skeleton className="h-8 w-80 max-w-full" />
      </div>
      <div className="mt-1 overflow-hidden rounded-card border border-line-rule bg-surface">
        <div className="h-9 border-b border-line-rule" />
        {Array.from({ length: 9 }).map((_, i) => (
          <div key={i} className="flex h-11 items-center gap-6 border-b border-line-rule px-4 last:border-b-0">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="ms-auto h-4 w-20" />
            <Skeleton className="h-4 w-16 max-md:hidden" />
            <Skeleton className="h-8 w-28 max-md:hidden" />
          </div>
        ))}
      </div>
    </div>
  );
}
