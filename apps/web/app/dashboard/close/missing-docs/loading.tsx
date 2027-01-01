import { Skeleton } from '@/lib/components';
import { missingDocs } from '@/lib/i18n/messages/missingDocs';
import { getT } from '@/lib/i18n/server';

export default async function Loading() {
  const t = await getT(missingDocs);
  return (
    <div role="status" aria-label={t('loading')}>
      <Skeleton className="mb-3 h-5 w-48" />
      <div className="flex h-9 items-center gap-6">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-6 w-44" />
      </div>
      <div className="mt-4 divide-y divide-line-rule overflow-hidden rounded-card border border-line-rule bg-surface">
        <div className="h-24 px-4 py-3">
          <Skeleton className="h-full w-full" />
        </div>
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex h-12 items-center justify-between px-4">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-8 w-28 rounded-control" />
          </div>
        ))}
      </div>
    </div>
  );
}
