'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, LinkButton, useToast } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { UndoDialog } from './mark-paid';

/**
 * The first day, the owner's alone: a quiet line that offers to mark the old invoices together until it
 * was used or dismissed, and, once used, what was done with the one undo for all of it.
 */
export function PastPayments({ offer, standing }: { offer: boolean; standing: { markId: string; count: number; on: string } | null }) {
  const t = useT(payRunNs);
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const dismiss = trpc.payRun.dismissPast.useMutation();
  const undo = trpc.payRun.undoPast.useMutation();
  const run = async (work: Promise<unknown>, done?: string) => {
    try {
      await work;
      setAsking(false);
      if (done) toast.success(done);
      router.refresh();
    } catch (e) {
      toast.error(localizeServerError(e as never, locale));
    }
  };
  if (!offer && !standing) return null;
  return (
    <div className="mb-4 space-y-1 text-sub text-fg-secondary" data-testid="payrun-past">
      {standing ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t('past.standing', { count: standing.count, date: standing.on })}</span>
          <Button variant="tertiary" size="sm" onClick={() => setAsking(true)} data-testid="payrun-past-undo">
            {t('past.undo')}
          </Button>
        </p>
      ) : null}
      {offer ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t('past.offer')}</span>
          <LinkButton href="/dashboard/approvals/pay-run/past" variant="tertiary" size="sm" data-testid="payrun-past-open">
            {t('past.open')}
          </LinkButton>
          <Button variant="ghost" size="sm" loading={dismiss.isPending} onClick={() => void run(dismiss.mutateAsync())} data-testid="payrun-past-dismiss">
            {t('past.dismiss')}
          </Button>
        </p>
      ) : null}
      {asking && standing ? (
        <UndoDialog
          title={t('past.undoTitle')}
          busy={undo.isPending}
          onCancel={() => setAsking(false)}
          onConfirm={(reason) => void run(undo.mutateAsync({ markId: standing.markId, reason, clientMutationId: crypto.randomUUID() }), t('past.undone'))}
        />
      ) : null}
    </div>
  );
}
