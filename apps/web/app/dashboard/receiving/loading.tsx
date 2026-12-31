import { auth } from '@/auth';
import { getT } from '@/lib/i18n/server';
import { receiving } from '@/lib/i18n/messages/receiving';
import { Skeleton } from '@/lib/components';
import { BoardSkeleton } from '../home/skeletons';

/**
 * Layout-true: header, then the board's summary line, next-truck card and rows. A receiver's
 * page is "קבלות" (UNSLOP-08): a title, its line and the rows of what was already received.
 */
export default async function Loading() {
  const [t, session] = await Promise.all([getT(receiving), auth()]);
  if (session?.user?.role === 'receiver') {
    return (
      <div role="status" aria-label={t('loading')}>
        <div className="mb-6">
          <Skeleton className="h-8 w-24" />
          <Skeleton className="mt-1 h-5 w-44" />
        </div>
        <div className="grid grid-cols-1 gap-2 lg:grid-cols-2" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div role="status" aria-label={t('loading')}>
      <div className="mb-6 space-y-2">
        <Skeleton className="h-8 w-44" />
      </div>
      <BoardSkeleton />
    </div>
  );
}
