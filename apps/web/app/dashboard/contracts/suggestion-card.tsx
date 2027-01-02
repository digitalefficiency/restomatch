'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { trpc } from '@/lib/trpc/client';
import { Badge, Button, Card, ConfirmDialog, DateField, Field, Input, Money, displayName, friendlyError, useToast } from '@/lib/components';
import { translateUnit } from '@restomatch/translate/units';
import { formatIls } from '@/lib/money';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { contracts as contractsNs } from '@/lib/i18n/messages/contracts';
import { components } from '@/lib/i18n/messages/components';
import { parseContractPrice } from './logic';

export type Suggestions = inferRouterOutputs<AppRouter>['suggestions']['list'];
type Item = Suggestions['items'][number];

/** AU-15 · prices that were accepted again and again, proposed as contract prices. Empty = nothing on the page. */
export function SuggestionList({ initial }: { initial: Suggestions | null }) {
  const t = useT(contractsNs);
  const q = trpc.suggestions.list.useQuery(undefined, { initialData: initial ?? undefined });
  if (!q.data?.items.length) return null;
  return (
    <ul aria-label={t('queue.suggest.listLabel')} className="space-y-3">
      {q.data.items.map((item) => (
        <li key={item.key}>
          <SuggestionCard item={item} today={q.data.today} canAccept={q.data.canAccept} canDismiss={q.data.canDismiss} />
        </li>
      ))}
    </ul>
  );
}

function SuggestionCard({ item, today, canAccept, canDismiss }: { item: Item; today: string; canAccept: boolean; canDismiss: boolean }) {
  const t = useT(contractsNs);
  const tc = useT(components);
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const utils = trpc.useUtils();
  const accept = trpc.suggestions.acceptContractPrice.useMutation();
  const dismiss = trpc.suggestions.dismiss.useMutation();
  const undo = trpc.suggestions.undo.useMutation();
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState('');
  const [from, setFrom] = useState<string | null>(null);

  const product = displayName(item.productName, item.productNameEn, locale).primary;
  const supplier = displayName(item.supplierName, item.supplierNameEn, locale).primary;
  const unit = (locale === 'he' ? null : translateUnit(item.unit)) ?? item.unit;
  const day = (d: Date) => formatDate(d, locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
  const typed = parseContractPrice(price);
  const busy = accept.isPending || dismiss.isPending;

  function refresh() {
    void utils.suggestions.list.invalidate();
    void utils.contracts.queue.invalidate();
    void utils.contracts.list.invalidate();
    router.refresh();
  }
  const failed = (err: unknown) => {
    toast.error(friendlyError(err, tc, { CONFLICT: t('queue.suggest.stale') }));
    refresh();
  };
  const undoable = (message: string) =>
    toast.success(message, {
      action: {
        label: t('queue.suggest.undo'),
        onClick: async () => {
          try {
            await undo.mutateAsync({ key: item.key, clientMutationId: crypto.randomUUID() });
            toast.info(t('queue.suggest.undone'));
            refresh();
          } catch (err) {
            failed(err);
          }
        },
      },
    });

  async function onAccept() {
    if (typed === null || !from) return;
    try {
      await accept.mutateAsync({ key: item.key, contractPrice: typed, validFrom: from, clientMutationId: crypto.randomUUID() });
      setOpen(false);
      refresh();
      undoable(t('queue.suggest.accepted'));
    } catch (err) {
      setOpen(false);
      failed(err);
    }
  }
  async function onDismiss() {
    try {
      await dismiss.mutateAsync({ key: item.key, clientMutationId: crypto.randomUUID() });
      refresh();
      undoable(t('queue.suggest.dismissed'));
    } catch (err) {
      failed(err);
    }
  }

  return (
    <Card padding="md" data-testid="suggestion-card">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="neutral">{t('queue.suggest.kicker')}</Badge>
            <span className="text-muted">{supplier}</span>
          </p>
          <h3 className="mt-2 text-base font-semibold text-ink">{t('queue.suggest.title', { product })}</h3>
          <p className="mt-1 text-sm text-muted">{t('queue.suggest.why', { count: item.evidence.length, date: day(item.since) })}</p>
        </div>
        <div className="sm:text-end">
          <p className="text-xl font-semibold" data-testid="suggestion-price">
            <Money value={item.price} context="unit" />
          </p>
          <p className="text-xs text-subtle">{t('queue.suggest.basis', { unit })}</p>
        </div>
      </div>

      <details className="mt-2 text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-primary">{t('queue.suggest.invoices')}</summary>
        <ul className="divide-y divide-line border-t border-line">
          {item.evidence.map((e) => (
            <li key={e.discrepancyId} className="flex min-h-11 items-center justify-between gap-3">
              <Link href={`/dashboard/invoices/${e.invoiceId}`} className="inline-flex min-h-11 items-center text-primary underline-offset-2 hover:underline">
                {t('queue.over.invoice', { number: e.invoiceNumber ?? t('queue.over.noNumber'), date: day(e.invoiceAt) })}
              </Link>
              <Money value={e.price} context="unit" />
            </li>
          ))}
        </ul>
      </details>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {canAccept ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setPrice(String(item.price));
              setFrom(today);
              setOpen(true);
            }}
            data-testid="suggestion-accept"
          >
            {t('queue.suggest.accept')}
          </Button>
        ) : (
          <span className="text-sm text-muted">{t('queue.suggest.waiting')}</span>
        )}
        {canDismiss ? (
          <Button variant="ghost" disabled={busy} onClick={() => void onDismiss()} data-testid="suggestion-dismiss">
            {t('queue.suggest.dismiss')}
          </Button>
        ) : null}
      </div>

      <ConfirmDialog
        open={open}
        danger={false}
        loading={accept.isPending}
        confirmDisabled={typed === null || !from || from < today}
        title={t('queue.suggest.title', { product })}
        body={
          <div className="space-y-3">
            <Field label={t('queue.suggest.price', { unit })} htmlFor="sg-price">
              {/* Four decimals, as in the contract form: a price per gram is less than an agora. */}
              <Input id="sg-price" type="text" inputMode="decimal" autoComplete="off" className="text-right" value={price} onChange={(e) => setPrice(e.target.value)} aria-invalid={typed === null || undefined} />
            </Field>
            <Field label={t('form.validFrom')} htmlFor="sg-from">
              <DateField id="sg-from" required value={from} min={today} onValueChange={setFrom} />
            </Field>
            <p>{t('queue.suggest.effect')}</p>
          </div>
        }
        confirmLabel={typed === null ? t('queue.suggest.accept') : t('queue.suggest.confirm', { price: formatIls(typed, { locale, maximumFractionDigits: 4 }) })}
        cancelLabel={t('list.cancel')}
        onConfirm={() => void onAccept()}
        onClose={() => setOpen(false)}
      />
    </Card>
  );
}
