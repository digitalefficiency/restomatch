import { Skeleton } from '@/lib/components/Skeleton';
import { cn } from '@/lib/components/cn';
import { getT } from '@/lib/i18n/server';
import { reports as reportsNs } from '@/lib/i18n/messages/reports';

/** `motion-essential`: reduced motion drops the fade, never the wait (the reason is in `approvals/skeleton.tsx`). */
const Bar = ({ className }: { className: string }) => <Skeleton delayed className={cn('motion-essential motion-reduce:duration-0', className)} />;

/** The shape of the report while it is read, on the first load only. No `<h1>`: the shell focuses the first one it sees. */
export async function ReportSkeleton() {
  const t = await getT(reportsNs);
  return (
    <div role="status" aria-label={t('loading')} data-testid="report-loading" className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Bar className="h-8 w-44" />
        <Bar className="h-9 w-56 max-lg:h-11" />
      </div>
      <Bar className="mt-2 h-11" />
      <Bar className="mt-4 h-[150px] rounded-card max-sm:h-[260px]" />
      <PathSkeleton />
      <Bar className="mt-4 h-56 rounded-card" />
    </div>
  );
}

export function PathSkeleton() {
  return <Bar className="mt-4 h-[152px] rounded-card max-sm:h-[300px]" />;
}
