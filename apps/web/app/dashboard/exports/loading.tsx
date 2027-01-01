import { Skeleton } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { nav } from '@/lib/i18n/messages/nav';

/** The panel in its own shape: the work on one side, the first rows on the other. */
export default async function Loading() {
  const t = await getT(nav);
  return (
    <div role="status" aria-label={t('loading')} data-testid="exports-loading">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="mt-2 h-4 w-80 max-w-full" />
      <div className="mt-4 grid grid-cols-1 overflow-hidden rounded-card border border-line-rule bg-surface xl:grid-cols-[26rem_minmax(0,1fr)]">
        <div className="xl:border-e xl:border-line-rule">
          <div className="border-b border-line-rule px-5 py-4">
            <Skeleton className="h-32 w-full" />
          </div>
          <div className="px-5 py-4">
            <Skeleton className="h-72 w-full" />
          </div>
        </div>
        <div className="space-y-3 px-5 py-4">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-11 w-40 rounded-control" />
          <Skeleton className="h-6 w-40" />
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      </div>
    </div>
  );
}
