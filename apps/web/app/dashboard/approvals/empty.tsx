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
 * "הכול מטופל" + one description: the filter's note when a filter is set (the landing passes `desk.landingDone`),
 * else "פערים חדשים יופיעו כאן". INV-04 slice 2: the desk lists every open gap, the other roles' too, so an empty desk
 * has nothing waiting for anyone and the old "waiting for others" line is gone. Not `data-record`: it is the page's own
 * words.
 */
export function DeskEmpty({
  filtered,
  filteredNote,
}: {
  filtered: boolean;
  filteredNote?: string;
  /** desk | single: the same calm state in both (the landing's words arrive as `filteredNote`). */
  mode: DeskMode;
}) {
  const t = useT(approvals);
  const description = filtered ? (filteredNote ?? t('empty.description')) : t('empty.clearDescription');
  return (
    <div tabIndex={-1} data-desk-empty="" data-testid="approvals-empty" className="py-16">
      <EmptyState
        kind="inbox-zero"
        variant="inline"
        align="center"
        title={
          <span role="heading" aria-level={2}>
            {t('empty.title')}
          </span>
        }
        description={description}
      />
    </div>
  );
}
