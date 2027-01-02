'use client';

import { useRef, type ReactNode } from 'react';
import { useT } from '@/lib/i18n/client';
import { components } from '@/lib/i18n/messages/components';
import { Button } from './Button';
import { ErrorNotice } from './EntitlementUpsell';
import { cn } from './cn';
import { friendlyError } from './errors';

/**
 * A part of a page whose answer can be late or fail, without moving what stands under it.
 *
 * `children` is the content, and nothing for as long as the answer is not here (an answer with
 * nothing to show is `<></>`):
 *
 *     <LatePart
 *       wait={<Skeleton delayed className="h-24" />}
 *       error={q.isError ? <LateError error={q.error} retry={q.refetch} /> : null}
 *     >
 *       {q.data ? <Rows data={q.data} /> : null}
 *     </LatePart>
 *
 * - The first answer comes with the page (`lib/trpc/pageSeed`). Where it did not, `wait` stands
 *   in the shape of the content.
 * - When something else is asked for (another range, another month), the last content keeps its
 *   room, unseen and unread, under `wait`: never the old sums under the new dates.
 * - `error` (what happened and one way to ask again) stands in that same room, and only where there
 *   is nothing to show: content that is here stays when a later refresh fails.
 */
export function LatePart({
  children,
  wait,
  error,
  label,
  className,
}: {
  children: ReactNode;
  wait: ReactNode;
  error?: ReactNode;
  /** What a screen reader hears while waiting; "טוען" when not given. */
  label?: string;
  className?: string;
}) {
  const t = useT(components);
  const last = useRef<ReactNode>(null);
  if (children) last.current = children;
  const waiting = !children && !error;
  const failed = !children && !!error;
  const covered = failed || (waiting && !!last.current);
  const status = { role: 'status', 'aria-label': label ?? t('spinner.loading') };
  return (
    <div className={cn('relative grid grid-cols-1', className)} aria-busy={waiting || undefined}>
      <div
        className={cn('col-start-1 row-start-1 min-w-0', covered && 'invisible')}
        aria-hidden={covered || undefined}
        {...(waiting && !covered ? status : {})}
      >
        {last.current ?? wait}
      </div>
      {waiting && covered ? (
        <div className="absolute inset-0 overflow-hidden" {...status}>
          {wait}
        </div>
      ) : null}
      {failed ? <div className="col-start-1 row-start-1 grid min-w-0">{error}</div> : null}
    </div>
  );
}

/**
 * An answer that did not come, in the place of the content: what happened, and one way to ask again.
 * `inline` inside a card, so there is no frame in a frame.
 */
export function LateError({ error, retry, message, inline }: { error: unknown; retry: () => unknown; message?: string; inline?: boolean }) {
  const t = useT(components);
  return (
    <ErrorNotice
      inline={inline}
      message={message ?? friendlyError(error, t)}
      action={
        <Button size="sm" variant="secondary" className="touch-target" onClick={() => void retry()}>
          {t('ds.emptyState.retry')}
        </Button>
      }
    />
  );
}
