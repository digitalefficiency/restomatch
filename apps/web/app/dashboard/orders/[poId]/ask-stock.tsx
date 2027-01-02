'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, UntilGone } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { orders as ordersNs } from '@/lib/i18n/messages/orders';
import { trpc } from '@/lib/trpc/client';
import { RequestSheet } from '../../close/missing-docs/request-sheet';
import { dateTimeDot } from '../date-text';

/** "שאלו את הספק": the ready question, for the person's own WhatsApp, mail or clipboard. */
export function AskStock({
  poId,
  supplier,
  draft,
  askedAt,
}: {
  poId: string;
  supplier: string;
  draft: { text: string; waHref: string | null; mailtoHref: string | null };
  askedAt: Date | null;
}) {
  const t = useT(ordersNs);
  const locale = useLocale();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const mark = trpc.orders.markStockAsked.useMutation({ onSuccess: () => router.refresh() });
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        {t('w2.stock.ask')}
      </Button>
      {askedAt ? (
        <p role="status" className="text-sm text-muted" data-testid="stock-asked">
          {t('w2.stock.asked', { date: dateTimeDot(askedAt, locale) })}
        </p>
      ) : null}
      <UntilGone>
        {open ? (
          <RequestSheet name={supplier} title={t('w2.stock.sheet', { supplier })} draft={draft} onTaken={() => mark.mutate({ poId })} onClose={() => setOpen(false)} />
        ) : null}
      </UntilGone>
    </div>
  );
}
