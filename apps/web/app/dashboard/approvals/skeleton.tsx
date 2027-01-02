import { Skeleton } from '@/lib/components/Skeleton';
import { cn } from '@/lib/components/cn';
import { getT } from '@/lib/i18n/server';
import { overview } from '@/lib/i18n/messages/overview';
import { BranchStripPlaceholder } from '../chain/branch-strip';
import { CHIP, NAME, PAGE_TOP, TITLE_ROW } from './phone-head';

/**
 * Every bar is DS3-01's delayed skeleton: nothing shows before the one-second wait (`--dur-skeleton-wait`), reduced
 * motion included — the global reduced-motion rule zeroes `transition-delay` for every element but
 * `.motion-essential` (globals.css), which would show a "delayed" skeleton at once — and it appears without a fade
 * (`duration-0` under reduced motion) (R12).
 */
const SK = 'motion-essential motion-reduce:duration-0';
const QUEUE_ROWS = [0, 1, 2, 3, 4, 5] as const;

/** The same below `xl`, in the rows of `EvidenceTop` and `EvidenceTitle`, so the gap comes where its place was held
 *  (UI-13): the pills, the place and the arrows, the name, the item, the table and the calculation. */
function NarrowEvidenceBars() {
  return (
    <>
      <Skeleton delayed className={cn(SK, 'h-[1.375rem] w-48')} />
      <div className="mt-4 flex h-11 items-center">
        <Skeleton delayed className={cn(SK, 'h-4 w-16')} />
      </div>
      <Skeleton delayed className={cn(SK, 'mt-2.5 h-7 w-64', NAME)} />
      <Skeleton delayed className={cn(SK, 'mt-0.5 h-5 w-72 max-w-full max-sm:h-10')} />
      <Skeleton delayed className={cn(SK, 'mt-4 h-[10.125rem] rounded-card max-sm:h-[11.125rem]')} />
      <Skeleton delayed className={cn(SK, 'mt-2.5 h-[5.25rem] rounded-card')} />
    </>
  );
}

/** The evidence of one gap: the pills, the title, the three-way table and the calculation line. */
function EvidenceBars() {
  return (
    <>
      <Skeleton delayed className={cn(SK, 'h-6 w-48')} />
      <Skeleton delayed className={cn(SK, 'mt-2.5 h-7 w-64')} />
      <Skeleton delayed className={cn(SK, 'mt-4 h-40 rounded-card')} />
      <Skeleton delayed className={cn(SK, 'mt-2.5 h-[3.75rem] rounded-card')} />
    </>
  );
}

/**
 * The approvals page's Suspense fallback (DS3-04 spec §4.7; page.tsx streams it on the first load only, there is no
 * approvals/loading.tsx). Server-safe and layout-true: the title and the head line, then at `xl` the desk's frame —
 * the queue column (six rows on the `--decision-row-h` dial) beside the evidence and its decision bar — and below
 * `xl` the evidence with the phone's bar. No `flow-stream`.
 */
export async function ApprovalsSkeleton() {
  const t = await getT(overview);
  return (
    <div role="status" aria-label={t('loading')} data-testid="approvals-loading" className={PAGE_TOP}>
      <div className={cn('mb-6 max-sm:flex max-sm:h-11', TITLE_ROW)}>
        <Skeleton delayed className={cn(SK, 'h-8 w-44')} />
      </div>
      <div className="max-lg:hidden">
        <BranchStripPlaceholder kind="approvals" />
      </div>
      <Skeleton delayed className={cn(SK, 'mb-3 h-12 w-28 rounded-full sm:hidden', CHIP)} />
      <Skeleton delayed className={cn(SK, 'mb-4 h-5 w-72 max-sm:mb-7 max-sm:h-10 max-sm:[@media(max-height:700px)]:mb-5')} />
      <div className="hidden xl:flex xl:h-[36rem] xl:overflow-hidden xl:rounded-card xl:border xl:border-line-rule">
        <div className="xl:flex xl:w-[22rem] xl:shrink-0 xl:flex-col xl:gap-1 xl:border-e xl:border-line-rule xl:px-2 xl:pt-3 2xl:w-[24.25rem]">
          {QUEUE_ROWS.map((i) => (
            <Skeleton key={i} delayed className={cn(SK, 'h-decision-row rounded-control')} />
          ))}
        </div>
        <div className="xl:flex xl:min-w-0 xl:flex-1 xl:flex-col">
          <div className="xl:flex-1 xl:px-7 xl:pt-5">
            <EvidenceBars />
          </div>
          <Skeleton delayed className={cn(SK, 'h-[4.5rem] rounded-none')} />
        </div>
      </div>
      <div className="xl:hidden">
        <NarrowEvidenceBars />
        <Skeleton delayed className={cn(SK, 'mt-4 h-40')} />
      </div>
    </div>
  );
}
