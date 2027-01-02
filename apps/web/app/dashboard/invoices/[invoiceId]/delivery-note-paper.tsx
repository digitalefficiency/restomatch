'use client';

import { useRouter } from 'next/navigation';
import { Button, friendlyError, useToast } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { components } from '@/lib/i18n/messages/components';
import { deliveryNote } from '@/lib/i18n/messages/deliveryNote';
import { trpc } from '@/lib/trpc/client';

/** The page of a delivery note: what it is, its number once it is on the receipt, and the way back for a regular invoice. */
export function DeliveryNotePaper({ invoiceId, number, canRule }: { invoiceId: string; number: string | null; canRule: boolean }) {
  const t = useT(deliveryNote);
  const tc = useT(components);
  const toast = useToast();
  const router = useRouter();
  const rule = trpc.deliveryNote.isInvoice.useMutation({
    onSuccess: () => toast.success(t('paper.done')),
    onError: (e) => toast.error(friendlyError(e, tc)),
    onSettled: () => router.refresh(),
  });
  return (
    <div role="note" data-testid="invoice-delivery-note" className="flex flex-wrap items-center gap-3 rounded-card border border-line-rule bg-surface px-4 py-3">
      <div className="min-w-0 flex-1 text-body-sm text-ink">
        {number ? <bdi className="block font-semibold tabular-nums">{t('receipt.short', { number })}</bdi> : null}
        <p>{t('paper.body')}</p>
      </div>
      {canRule ? (
        <Button type="button" size="sm" variant="secondary" className="max-lg:min-h-11" loading={rule.isPending} data-testid="delivery-note-is-invoice" onClick={() => rule.mutate({ invoiceId })}>
          {t('paper.isInvoice')}
        </Button>
      ) : null}
    </div>
  );
}
