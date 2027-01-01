import { Skeleton } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { accounting } from '@/lib/i18n/messages/accounting';

/** The seven lines at their real height, so nothing moves when the figures arrive. */
export default async function Loading() {
  const t = await getT(accounting);
  return (
    <div role="status" aria-label={t('close.loading')} data-testid="close-loading">
      <div className="flex h-9 items-center gap-6">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-6 w-44" />
        <Skeleton className="ms-auto h-4 w-32 max-lg:hidden" />
      </div>
      <div className="mt-4 divide-y divide-line-rule overflow-hidden rounded-card border border-line-rule bg-surface">
        {Array.from({ length: 7 }).map((_, i) => (
          <div key={i} className="flex h-14 items-center gap-3 px-4 max-lg:h-24">
            <Skeleton className="h-7 w-7 rounded-full" />
            <Skeleton className="h-4 w-44" />
            <Skeleton className="ms-auto h-4 w-20" />
            <Skeleton className="h-8 w-32 rounded-control max-lg:hidden" />
          </div>
        ))}
      </div>
    </div>
  );
}
