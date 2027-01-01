'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { MissingNotes as MissingNotesData } from '@restomatch/api';
import { Button, friendlyError, useToast } from '@/lib/components';
import { trpcErrorCode } from '@/lib/components/errors';
import { useT } from '@/lib/i18n/client';
import { components } from '@/lib/i18n/messages/components';
import { consolidated } from '@/lib/i18n/messages/consolidated';
import { deliveryNote } from '@/lib/i18n/messages/deliveryNote';
import { trpc } from '@/lib/trpc/client';
import { newClientMutationId } from '@/lib/vat/caseView';

type Receipt = MissingNotesData['receipts'][number];

/** YYYY-MM-DD (already on the restaurant's calendar) → dd.MM.yyyy. */
const dayText = (day: string) => day.split('-').reverse().join('.');

/**
 * The notes a month invoice lists that no receipt carries. Beside each, the supplier's closed receipts
 * that have no number: the one receipt of the printed day first. A person presses; nothing links itself.
 */
export function MissingNotes({ invoiceId, data, inGap }: { invoiceId: string; data: MissingNotesData; /** The screen shows a gap: what these notes bill is part of it. */ inGap: boolean }) {
  const t = useT(deliveryNote);
  const tc = useT(components);
  const ts = useT(consolidated);
  const toast = useToast();
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState<string | null>(null);
  const failed = (e: unknown) => {
    toast.error(friendlyError(e, tc, { CONFLICT: ts('set.conflict') }));
    if (trpcErrorCode(e) === 'CONFLICT') router.refresh();
  };
  const undo = trpc.consolidated.unlinkNote.useMutation({
    onSuccess: () => {
      toast.info(t('missing.undone'));
      router.refresh();
    },
    onError: failed,
  });
  const link = trpc.consolidated.linkNote.useMutation({
    onSuccess: (r, { receiptId }) => {
      toast.success(t('missing.linked', { number: r.number }), { action: { label: t('missing.undo'), onClick: () => undo.mutate({ invoiceId, receiptId, number: r.number }) } });
      setOpen(null);
      router.refresh();
    },
    onError: failed,
  });

  const row = (number: string, r: Receipt) => {
    const textId = `${id}-${number}-${r.receiptId}`;
    return (
      <div key={r.receiptId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2" data-testid="missing-note-receipt">
        <p id={textId} className="min-w-0 text-body-sm text-ink">
          <span className="font-medium tabular-nums">{t('missing.receipt', { date: dayText(r.day) })}</span>
          <span className="block text-muted">
            <bdi>{r.walkIn ? t('missing.noOrder') : r.orderRef ? t('missing.order', { ref: r.orderRef }) : null}</bdi>
            {r.walkIn || r.orderRef ? ' · ' : null}
            {t('missing.items', { count: r.items })}
          </span>
        </p>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="max-lg:min-h-11"
          aria-describedby={textId}
          disabled={link.isPending || undo.isPending}
          data-testid="missing-note-link"
          onClick={() => link.mutate({ invoiceId, receiptId: r.receiptId, number, clientMutationId: newClientMutationId() })}
        >
          {t('missing.link')}
        </Button>
      </div>
    );
  };

  return (
    <section aria-labelledby={`${id}-title`} className="mb-6 print:hidden" data-testid="missing-notes">
      <h3 id={`${id}-title`} className="text-title-sm text-ink">
        {t('missing.title')}
      </h3>
      <p className="mb-2 text-body-sm text-muted">{t(data.receipts.length === 0 ? 'missing.none' : inGap ? 'missing.inGap' : 'missing.body')}</p>
      <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface">
        {data.notes.map((n) => {
          const offer = data.receipts.find((r) => r.receiptId === n.offer);
          const others = data.receipts.filter((r) => r !== offer);
          const shown = open === n.number;
          return (
            <li key={n.number} className="px-4 py-3" data-testid="missing-note">
              <p className="text-body-sm text-ink">
                <bdi className="font-semibold tabular-nums">{t('receipt.short', { number: n.number })}</bdi>
                {n.date ? <span className="text-muted tabular-nums"> · {t('missing.printed', { date: dayText(n.date) })}</span> : null}
              </p>
              {offer ? (
                <div data-testid="missing-note-offer">
                  <p className="mt-1 text-body-sm text-muted">{t('missing.offer')}</p>
                  {row(n.number, offer)}
                </div>
              ) : null}
              {others.length > 0 ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="max-lg:min-h-11"
                    aria-expanded={shown}
                    aria-controls={`${id}-${n.number}`}
                    data-testid="missing-note-choose"
                    onClick={() => setOpen(shown ? null : n.number)}
                  >
                    {t(offer ? 'missing.chooseOther' : 'missing.choose')}
                  </Button>
                  <div id={`${id}-${n.number}`} hidden={!shown} className="divide-y divide-line-rule">
                    {shown ? others.map((r) => row(n.number, r)) : null}
                  </div>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
