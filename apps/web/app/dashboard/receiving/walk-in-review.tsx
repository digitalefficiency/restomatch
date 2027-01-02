'use client';

import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { Button, LinkButton, Money, useToast } from '@/lib/components';
import { formatClock, formatDay, moneyText } from '@/lib/components/money/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { walkIn as walkInNs } from '@/lib/i18n/messages/walkIn';
import { labelForRole } from '@/lib/roles';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';

export type WalkInReviewData = inferRouterOutputs<AppRouter>['walkIn']['review'];

/**
 * "הסחורה הזו הוזמנה?" (owner decision 21): what was counted, by which role and when, and the
 * expected price of each line with its source. The answer is the owner's or management's; at the owner's limit,
 * the owner's alone. An unknown price says so: never ₪0, and never the invoice's price.
 */
export function WalkInReview({ review, invoiceId, place }: { review: WalkInReviewData; invoiceId?: string; place: 'receipt' | 'invoice' }) {
  const t = useT(walkInNs);
  const locale = useLocale();
  const router = useRouter();
  const toast = useToast();
  const utils = trpc.useUtils();
  const titleId = useId();
  const [pending, setPending] = useState<'confirm' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = useRef(new Map<string, string>());

  const supplier = (locale === 'en' && review.supplierNameEn) || review.supplierName;
  const when = (iso: string | null) => (iso ? `${formatDay(iso, locale)} ${formatClock(iso, locale)}` : '');
  const qty = (v: number) => formatNumber(v, locale, { maximumFractionDigits: 3 });
  const open = review.state === 'waiting' || review.state === 'owner';
  const note =
    review.state === 'counting'
      ? t('review.counting')
      : review.state === 'owner'
        ? t('review.ownerLeft')
        : open && review.ownerOnly && !review.canConfirm
          ? t('review.ownerOnly', { amount: moneyText(review.ownerLimit, 'inline', locale) })
          : review.state === 'rejected'
            ? t('review.rejectedNext')
            : null;

  async function undo() {
    try {
      await utils.client.walkIn.undo.mutate({ receiptId: review.receiptId });
      toast.info(t('review.undone'));
      router.refresh();
    } catch (err) {
      toast.error(localizeServerError(err, locale));
    }
  }

  async function answer(kind: 'confirm' | 'reject') {
    if (pending) return;
    setPending(kind);
    setError(null);
    const key = `${kind}:${review.version}`;
    const clientMutationId = ids.current.get(key) ?? crypto.randomUUID();
    ids.current.set(key, clientMutationId);
    try {
      await utils.client.walkIn[kind].mutate({ receiptId: review.receiptId, version: review.version, ...(invoiceId ? { invoiceId } : {}), clientMutationId });
      toast.success(t(kind === 'confirm' ? 'review.confirmed' : 'review.rejected'), { action: { label: t('review.undo'), onClick: () => void undo() } });
    } catch (err) {
      setError(localizeServerError(err, locale));
    } finally {
      ids.current.delete(key); // a second answer after an undo is a new one
      setPending(null);
      router.refresh(); // a refused answer too: the screen was stale
    }
  }

  return (
    <section aria-labelledby={titleId} className="rounded-card border border-line-rule bg-surface p-4 sm:p-5" data-testid="walk-in-review" data-state={review.state}>
      <h2 id={titleId} className="text-title-sm font-medium text-ink">
        {t('review.from', { supplier })}
      </h2>
      <p className="mt-1 text-body-sm text-muted" data-testid="walk-in-counted-by">
        {t('review.counted', { role: review.countedByRole ? labelForRole(review.countedByRole, locale) : t('review.unknown'), date: when(review.countedAt) })}
      </p>

      <ul className="mt-3 border-t border-line" data-testid="walk-in-lines">
        {review.lines.map((l) => (
          <li key={l.poLineId} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-b border-line py-2.5 text-body" data-testid="walk-in-line">
            <div className="min-w-0">
              <bdi className="font-medium text-ink [overflow-wrap:anywhere]">{(locale === 'en' && l.nameEn) || l.name}</bdi>
              <p className="text-body-sm tabular-nums text-muted">
                {t('review.qty')}: {qty(l.qty)} <bdi>{l.unit}</bdi>
                {l.rejected > 0 ? ` · ${t('review.damaged', { qty: qty(l.rejected) })}` : null}
              </p>
            </div>
            <div className="text-end">
              <span className="block text-body-sm text-muted">{t('review.price')}</span>
              <span className="tabular-nums text-ink" data-testid="walk-in-price">
                {l.expectedPrice === null ? t('review.unknown') : <Money value={Number(l.expectedPrice)} context="unit" locale={locale} />}
              </span>
              {l.expectedPrice !== null && l.priceSource ? <span className="block text-body-sm text-muted">{t(`review.source.${l.priceSource}`)}</span> : null}
            </div>
          </li>
        ))}
      </ul>
      {review.lines.some((l) => l.expectedPrice !== null) ? <p className="mt-2 text-body-sm text-muted">{t('review.basis')}</p> : null}

      {place === 'receipt' ? (
        review.invoice ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-body text-ink" data-testid="walk-in-invoice">
            <LinkButton variant="tertiary" size="sm" className="min-h-11" href={`/dashboard/invoices/${review.invoice.id}`}>
              {review.invoice.number ? t('review.invoice', { number: review.invoice.number }) : t('review.invoiceNoNumber')}
            </LinkButton>
            {review.invoice.totalInclVat !== null ? (
              <span className="tabular-nums">
                <Money value={Number(review.invoice.totalInclVat)} context="line" locale={locale} /> <span className="text-body-sm text-muted">{t('review.inclVat')}</span>
              </span>
            ) : null}
          </div>
        ) : open ? (
          <p className="mt-3 text-body-sm text-muted">{t('review.noInvoice')}</p>
        ) : null
      ) : null}

      {review.state === 'confirmed' || review.state === 'rejected' ? (
        <p className="mt-4 text-body font-medium text-ink" data-testid="walk-in-answer">
          {t(`review.${review.state}`)}
          <span className="block text-body-sm font-normal text-muted">
            {t('review.answered', { role: review.answeredByRole ? labelForRole(review.answeredByRole, locale) : t('review.unknown'), date: when(review.answeredAt) })}
          </span>
        </p>
      ) : null}
      {note ? (
        <p className="mt-3 rounded-control bg-surface-2 px-3 py-2.5 text-body text-ink" data-testid="walk-in-note">
          {note}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-body text-danger" data-testid="walk-in-review-error">
          {error}
        </p>
      ) : null}

      {open && (review.canConfirm || review.canReject) ? (
        <div className="mt-4">
          <p className="text-body font-medium text-ink">{t('review.question')}</p>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            {review.canConfirm ? (
              <Button size="lg" className="min-h-12 w-full sm:w-auto" loading={pending === 'confirm'} disabled={pending !== null} onClick={() => void answer('confirm')} data-testid="walk-in-confirm">
                {t('review.yes')}
              </Button>
            ) : null}
            {review.canReject ? (
              <Button size="lg" variant="secondary" className="min-h-12 w-full sm:w-auto" loading={pending === 'reject'} disabled={pending !== null} onClick={() => void answer('reject')} data-testid="walk-in-reject">
                {t('review.no')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
