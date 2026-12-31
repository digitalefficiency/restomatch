'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { supplierConfirm } from '@/lib/i18n/messages/supplierConfirm';
import { trpc } from '@/lib/trpc/client';
import { dateTimeDot } from '../date-text';

/** "סימון כטופל": the change was settled with the supplier, so the order leaves "needs action". */
export function ChangesHandled({
  poId,
  handled,
  canChange,
}: {
  poId: string;
  handled: { at: Date; by: string | null } | null;
  canChange: boolean;
}) {
  const t = useT(supplierConfirm);
  const locale = useLocale();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [refreshing, startRefresh] = useTransition();
  const set = trpc.orders.setChangesHandled.useMutation({
    onSuccess: () => {
      void utils.orders.list.invalidate();
      void utils.orders.viewCounts.invalidate();
      startRefresh(() => router.refresh());
    },
  });
  const busy = set.isPending || refreshing;
  // The name is isolated (\u2068…\u2069): a Hebrew name in an English line must not turn the date around.
  const date = handled ? dateTimeDot(handled.at, locale) : '';

  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="changes-handled">
      {handled ? (
        <p role="status" className="inline-flex items-center gap-1.5 text-sm text-muted">
          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
          {handled.by ? t('card.handledBy', { name: `\u2068${handled.by}\u2069`, date }) : t('card.handledAt', { date })}
        </p>
      ) : null}
      {canChange ? (
        <Button
          type="button"
          size="sm"
          variant={handled ? 'ghost' : 'secondary'}
          // The quiet button's text starts on the card's edge when it wraps to its own line.
          className={handled ? 'max-md:-ms-3' : undefined}
          disabled={busy}
          aria-busy={busy}
          onClick={() => set.mutate({ poId, handled: !handled })}
        >
          {t(handled ? 'card.undoHandled' : 'card.markHandled')}
        </Button>
      ) : null}
      {set.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t('card.handledError')}
        </p>
      ) : null}
    </div>
  );
}
