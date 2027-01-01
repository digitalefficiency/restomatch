import { Skeleton } from '@/lib/components/Skeleton';
import { cn } from '@/lib/components/cn';
import { overview } from '@/lib/i18n/messages/overview';
import { getT } from '@/lib/i18n/server';

/** `motion-essential`: reduced motion drops the fade, never the wait (the reason is in `approvals/skeleton.tsx`). */
const Bar = ({ className }: { className: string }) => (
  <Skeleton delayed className={cn('motion-essential motion-reduce:duration-0', className)} />
);

const CARDS = [0, 1, 2, 3, 4, 5] as const;
const ROWS = [0, 1, 2, 3, 4, 5, 6, 7] as const;

/**
 * The list's shape while the month is read (the page's Suspense fallback, on the first load only): the same boxes at
 * the same heights as the list that takes their place, so nothing moves. At a desk the cards and the table's head are
 * lower in a wide list, as there. It has no `<h1>`: the shell gives the focus to the first one it sees
 * (`useRouteFocus`), and this one would lose it when the list arrives.
 */
export async function RegisterSkeleton() {
  const t = await getT(overview);
  return (
    <div role="status" aria-label={t('loading')} data-testid="register-loading" className="[container-type:inline-size]">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <Bar className="h-8 w-28" />
        <Bar className="h-8 w-[156px] max-lg:h-11" />
        <Bar className="ms-auto h-9 max-w-64 grow basis-40 max-lg:h-11 max-lg:max-w-none max-lg:basis-full" />
      </div>
      {/* The sentence: one line at a desk, most often two on a phone. */}
      <div className="mt-2.5 flex items-center gap-4 max-lg:flex-col max-lg:items-stretch max-lg:gap-3">
        <div className="min-w-0 flex-1">
          <Bar className="h-7 max-w-[34rem] max-lg:h-14" />
        </div>
        <Bar className="h-9 w-20 shrink-0 max-lg:h-11 max-lg:w-full" />
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5 max-lg:grid max-lg:grid-cols-2 max-lg:gap-2">
        {CARDS.map((i) => (
          <Bar
            key={i}
            className="h-[111px] max-w-[232px] flex-auto rounded-card max-lg:h-[95px] max-lg:max-w-none lg:[@container(min-width:68.75rem)]:h-[95px]"
          />
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Bar className="h-5 w-40" />
        <Bar className="ms-auto h-8 w-[150px] rounded-pill max-lg:h-11" />
      </div>
      {/* The table: each box is a row without 8 px of its padding, so 53 px from one to the next, and 168 on a phone. */}
      <Bar className="mt-4 h-[45px] max-lg:hidden lg:[@container(min-width:65.625rem)]:h-[29px]" />
      <div className="mt-2 flex flex-col gap-2">
        {ROWS.map((i) => (
          <Bar key={i} className="h-[45px] max-lg:h-40" />
        ))}
      </div>
    </div>
  );
}
