'use client';

/**
 * The evidence panel when no gap is open (DS3-04 spec §4.7, §5.11): calm, never a false alarm. DS3-01's
 * `EmptyState` (inbox zero: the calm green chip) inside a focus target for the desk's focus chain
 * (`[data-desk-empty]`; DeskView focuses it, this view never moves focus itself).
 *
 * The title keeps today's level-2 heading (list.tsx:1422, P11e) as `<span role="heading" aria-level={2}>`:
 * `EmptyState` renders its title inside a `<p>`, where an `<h2>` would be invalid nesting (D33).
 */
import { CheckCircle2 } from 'lucide-react';
import { useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { EmptyState } from '@/lib/components/EmptyState';
import type { DeskMode, DrawNextStep } from './desk-types';

/**
 * INV-04 slice 10 (SPEC §5.5; KNOWN-ISSUES "הכול מטופל"): nothing is open for anyone, in calm grey: a grey mark, never
 * the green of DS3's inbox zero. EmptyState's inline layout with a grey chip, local to the desk until a grey "all
 * handled" is promoted to the shared state (the pull request's "Promote to shared").
 */
function AllHandled({ title, description }: { title: React.ReactNode; description?: string }) {
  return (
    <div data-empty-kind="inbox-zero" className="flex flex-col items-center gap-0 text-center">
      <div
        data-testid="approvals-empty-mark"
        className="mb-2 flex size-9 items-center justify-center rounded-full border border-line bg-surface-sunken text-fg-secondary"
      >
        <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
      </div>
      <p className="text-body-sm font-semibold text-fg">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-body-sm text-fg-secondary">{description}</p> : null}
    </div>
  );
}

/**
 * Unfiltered: "הכול מטופל" + "פערים חדשים יופיעו כאן", with a grey mark, only when the server counts no open gap for
 * anyone (`openTotal`, INV-04 slice 10); "הוחלט היום" may still list today's decisions beside it. INV-04 slice 2: the
 * desk lists every open gap, the other roles' too, so an unfiltered empty desk has nothing waiting for anyone; when the
 * server still counts open gaps that no loaded row shows, the state says "אין פער שמחכה לכם." and never "הכול מטופל".
 *
 * UI-13: in place of "פערים חדשים יופיעו כאן", what to do next where there is something (`nextStep`).
 *
 * Filtered (a view filter, or `?invoice=`; SPEC §5.5): never "הכול מטופל", while gaps may be open outside the filter.
 * The title is the filter's own (`filteredTitle`: "כל הפערים בחשבונית טופלו" for one invoice, "אין פער פתוח בסינון
 * הזה" for the view filters), the description is the filter's note ("מוצג לפי הסינון"), and `clearAction` is the way
 * out ("ניקוי הסינון"): with it the state is "hidden by a filter" (`no-results`, grey); without one (the one-invoice
 * landing, whose header links back to the queue) it is the same grey mark as "הכול מטופל", never DS3's green (SPEC §2:
 * green is only for money that came back, and none of these screens draws it).
 *
 * Not `data-record`: it is the page's own words.
 */
export function DeskEmpty({
  filtered,
  filteredTitle,
  filteredNote,
  clearAction,
  openTotal = 0,
  decidedLink = null,
  nextStep = null,
}: {
  filtered: boolean;
  /** Where the rows are not on screen: the way to "הוחלט היום" (`DecidedLink`), or null when nothing was decided today. */
  decidedLink?: React.ReactNode;
  /** UI-13: the next step; null where none is offered (the one-invoice landing). */
  nextStep?: DrawNextStep | null;
  /** INV-04 slice 10: the server's open count over every routing (`serverOpenTotal`); "הכול מטופל" only at 0. */
  openTotal?: number;
  /** The filtered state's title (default `desk.emptyFiltered`). */
  filteredTitle?: string;
  filteredNote?: string;
  /** The filtered state's way out: a "ניקוי הסינון" control (page.tsx); null while it waits (an undo is live). */
  clearAction?: React.ReactNode;
  /** desk | single: the same calm state in both. */
  mode: DeskMode;
}) {
  const t = useT(approvals);
  const allHandled = !filtered && openTotal <= 0;
  const title = filtered ? (filteredTitle ?? t('desk.emptyFiltered')) : allHandled ? t('empty.title') : t('desk.head.noneMine');
  const heading = (
    <span role="heading" aria-level={2}>
      {title}
    </span>
  );
  const calm = (step: React.ReactNode) => (
    <>
      <AllHandled title={heading} description={allHandled && !step ? t('empty.clearDescription') : undefined} />
      {step}
    </>
  );
  return (
    <div
      tabIndex={-1}
      data-desk-empty=""
      data-testid="approvals-empty"
      data-filtered={filtered ? 'true' : undefined}
      className="py-16"
    >
      {filtered && clearAction !== undefined ? (
        <EmptyState
          kind="no-results"
          variant="inline"
          align="center"
          title={heading}
          description={filteredNote}
          action={clearAction}
        />
      ) : filtered ? (
        <AllHandled title={heading} description={filteredNote} />
      ) : allHandled && nextStep ? (
        nextStep(calm)
      ) : (
        calm(null)
      )}
      {decidedLink ? <div className="mt-3 flex justify-center">{decidedLink}</div> : null}
    </div>
  );
}
