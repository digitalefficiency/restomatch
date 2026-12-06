'use client';

/**
 * The evidence panel when no gap is open (DS3-04 spec §4.7, §5.11): calm, never a false alarm. DS3-01's
 * `EmptyState` (inbox zero: the calm green chip) inside a focus target for the desk's focus chain
 * (`[data-desk-empty]`; DeskView focuses it, this view never moves focus itself).
 *
 * The title keeps today's level-2 heading (list.tsx:1422, P11e) as `<span role="heading" aria-level={2}>`:
 * `EmptyState` renders its title inside a `<p>`, where an `<h2>` would be invalid nesting (D33).
 */
import { useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { EmptyState } from '@/lib/components/EmptyState';
import type { DeskMode } from './desk-types';

/**
 * Unfiltered: "הכול מטופל" + "פערים חדשים יופיעו כאן". INV-04 slice 2: the desk lists every open gap, the other roles'
 * too, so an unfiltered empty desk has nothing waiting for anyone; the old "waiting for others" lines are gone.
 *
 * Filtered (a view filter, or `?invoice=`; SPEC §5.5): never "הכול מטופל", while gaps may be open outside the filter.
 * The title is the filter's own (`filteredTitle`: "כל הפערים בחשבונית טופלו" for one invoice, "אין פער פתוח בסינון
 * הזה" for the view filters), the description is the filter's note ("מוצג לפי הסינון"), and `clearAction` is the way
 * out ("ניקוי הסינון"): with it the state is "hidden by a filter" (`no-results`, grey); without one (the one-invoice
 * landing, whose header links back to the queue) it stays the calm inbox zero.
 *
 * Not `data-record`: it is the page's own words.
 */
export function DeskEmpty({
  filtered,
  filteredTitle,
  filteredNote,
  clearAction,
}: {
  filtered: boolean;
  /** The filtered state's title (default `desk.emptyFiltered`). */
  filteredTitle?: string;
  filteredNote?: string;
  /** The filtered state's way out: a "ניקוי הסינון" control (page.tsx); null while it waits (an undo is live). */
  clearAction?: React.ReactNode;
  /** desk | single: the same calm state in both. */
  mode: DeskMode;
}) {
  const t = useT(approvals);
  const title = filtered ? (filteredTitle ?? t('desk.emptyFiltered')) : t('empty.title');
  const heading = (
    <span role="heading" aria-level={2}>
      {title}
    </span>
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
      ) : (
        <EmptyState
          kind="inbox-zero"
          variant="inline"
          align="center"
          title={heading}
          description={filtered ? filteredNote : t('empty.clearDescription')}
        />
      )}
    </div>
  );
}
