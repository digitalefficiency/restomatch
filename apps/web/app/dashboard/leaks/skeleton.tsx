import { Skeleton } from '@/lib/components/Skeleton';
import { cn } from '@/lib/components/cn';
import { getT } from '@/lib/i18n/server';
import { leaks as leaksNs } from '@/lib/i18n/messages/leaks';

/** `motion-essential`: reduced motion drops the fade, never the wait (the reason is in `approvals/skeleton.tsx`). */
const Bar = ({ className }: { className: string }) => <Skeleton delayed className={cn('motion-essential motion-reduce:duration-0', className)} />;

/**
 * The shape of the leak screen while it is read, on the first load only: the same boxes at the same heights. It has no
 * `<h1>`, as the invoices list's: the shell gives the focus to the first one it sees.
 */
export async function LeaksSkeleton() {
  const t = await getT(leaksNs);
  return (
    <div role="status" aria-label={t('hub.loadingLabel')} data-testid="leaks-loading">
      <div className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-2">
        <Bar className="h-8 w-20" />
        <Bar className="h-9 w-72 max-sm:basis-full max-sm:h-11" />
      </div>
      <Bar className="mb-4 h-11" />
      <Bar className="h-[142px] rounded-card max-sm:h-[298px]" />
      <Bar className="mt-4 h-[560px] max-sm:mt-3 rounded-card" />
    </div>
  );
}
