import { Skeleton } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { nav } from '@/lib/i18n/messages/nav';

/**
 * The invoice screen's skeleton in its own shape (SPEC §4.1, §4.2): the top row, the title with its
 * facts, then at a desk the data at the start edge and the document at the end edge (58 %, a 20 px
 * divider between them); one column under a 1024 px window.
 */
export default async function Loading() {
  const t = await getT(nav);
  return (
    <div role="status" aria-label={t('loading')}>
      <div className="mb-4 space-y-2">
        <Skeleton className="h-5 w-36" />
        <div className="flex flex-wrap items-end gap-x-7 gap-y-2.5">
          <Skeleton className="h-8 w-72 max-w-full me-auto" />
          <Skeleton className="h-11 w-80 max-w-full" />
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(28rem,1fr)_1.25rem_minmax(0,58%)]">
        <div className="space-y-3">
          <Skeleton className="h-[9.75rem] w-full lg:hidden" />
          <Skeleton className="h-56 w-full" />
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
        <span aria-hidden="true" className="hidden lg:block" />
        <Skeleton className="hidden h-[min(860px,max(480px,calc(100dvh_-_15rem)))] lg:block" />
      </div>
    </div>
  );
}
