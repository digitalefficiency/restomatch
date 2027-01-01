'use client';

import { useRouter } from 'next/navigation';
import { Button, friendlyError, useToast } from '@/lib/components';
import { trpcErrorCode } from '@/lib/components/errors';
import { useT } from '@/lib/i18n/client';
import { components } from '@/lib/i18n/messages/components';
import { consolidated } from '@/lib/i18n/messages/consolidated';
import { trpc } from '@/lib/trpc/client';
import { newClientMutationId } from '@/lib/vat/caseView';

function useUndo() {
  const t = useT(consolidated);
  const tc = useT(components);
  const toast = useToast();
  const router = useRouter();
  const failed = (e: unknown) => {
    toast.error(friendlyError(e, tc, { CONFLICT: t('set.conflict') }));
    if (trpcErrorCode(e) === 'CONFLICT') router.refresh();
  };
  const undo = trpc.consolidated.undoSet.useMutation({
    onSuccess: () => {
      toast.info(t('set.undone'));
      router.refresh();
    },
    onError: failed,
  });
  return { t, toast, router, failed, undo };
}

/**
 * AU-09: "סמנו כנבדק" / "בחרו את האפשרות הזאת". One press records that a person checked these notes (an
 * audit row, nothing else); the message offers to take it back for its ten seconds. Not on a phone.
 */
export function ConsolidatedSetCheck({
  invoiceId,
  grIds,
  seen,
  label,
  describedBy,
}: {
  invoiceId: string;
  grIds: string[];
  /** What the screen showed: a check of anything else is refused. */
  seen: string;
  label: string;
  describedBy?: string;
}) {
  const { t, toast, router, failed, undo } = useUndo();
  const check = trpc.consolidated.chooseSet.useMutation({
    onSuccess: (r) => {
      // A check that already stood is not this press's to take back.
      toast.success(t('set.saved'), r.recorded ? { action: { label: t('set.undo'), onClick: () => undo.mutate({ invoiceId, choiceId: r.choiceId }) } } : {});
      router.refresh();
    },
    onError: failed,
  });
  return (
    <div className="mt-4 max-md:hidden">
      <Button
        type="button"
        variant="secondary"
        size="lg"
        loading={check.isPending}
        aria-describedby={describedBy}
        data-testid="set-check"
        onClick={() => check.mutate({ invoiceId, grIds, seen, clientMutationId: newClientMutationId() })}
      >
        {label}
      </Button>
    </div>
  );
}

/** "בטלו את הסימון": takes a check back long after its ten seconds, by anyone who may check. Not on a phone. */
export function ConsolidatedSetUndo({ invoiceId, choiceId }: { invoiceId: string; choiceId: string }) {
  const { t, undo } = useUndo();
  return (
    <div className="mt-2 max-md:hidden">
      <Button type="button" variant="ghost" size="lg" loading={undo.isPending} data-testid="set-undo" onClick={() => undo.mutate({ invoiceId, choiceId })}>
        {t('set.undoCheck')}
      </Button>
    </div>
  );
}
