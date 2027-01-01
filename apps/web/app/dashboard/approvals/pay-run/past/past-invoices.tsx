'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { Button, EmptyState, Input, Money, Skeleton, useToast } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { formatDate } from '@/lib/i18n/format';
import { countInvoicesText } from '@/lib/invoices/words';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { displayName } from '../../vocab';
import type { PayRunRow } from '../model';

/** Why a held one is not marked, in the pay run's own short words. */
const HELD = {
  decision: 'holdReason.decisionNoRole',
  duplicate: 'holdShort.duplicate',
  pending_link: 'holdShort.pendingLink',
  awaiting_count: 'holdShort.awaitingCount',
  awaiting_question: 'holdShort.awaitingQuestion',
  awaiting_review: 'holdShort.awaitingReview',
  note_billed_twice: 'holdShort.noteBilledTwice',
  missing_allocation: 'holdShort.missingAllocation',
  page_question: 'holdShort.pageQuestion',
  included_in: 'holdReason.includedIn',
} as const satisfies Record<PayRunRow['holds'][number]['kind'], string>;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Choose a day, read how many and how much per supplier, untick what is not paid yet, mark. */
export function PastInvoices({ initialUntil, today }: { initialUntil: string; today: string }) {
  const t = useT(payRunNs);
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const [until, setUntil] = useState(initialUntil);
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  // One press, one key: a press sent again after a lost answer is the same press.
  const press = useRef<{ of: string; key: string } | null>(null);
  const valid = DAY.test(until) && until <= today && until >= '2000-01-01';
  const q = trpc.payRun.pastPreview.useQuery({ until }, { enabled: valid, refetchOnWindowFocus: false });
  const markPast = trpc.payRun.markPast.useMutation();
  const undoPast = trpc.payRun.undoPast.useMutation();
  const d = valid ? q.data : undefined;
  const all = d?.suppliers.flatMap((s) => s.invoices) ?? [];
  const chosen = all.filter((i) => !out.has(i.invoiceId));
  const sum = chosen.reduce((s, i) => s + (i.agorot ?? 0), 0);

  const set = (ids: string[], on: boolean) =>
    setOut((prev) => {
      const next = new Set(prev);
      for (const id of ids) if (on) next.delete(id);
      else next.add(id);
      return next;
    });
  const number = (i: { invoiceId: string; number: string | null }) => (
    <Link href={`/dashboard/invoices/${i.invoiceId}`} className="underline-offset-2 hover:underline">
      <bdi dir="ltr" className="num">
        {i.number ?? '—'}
      </bdi>
    </Link>
  );
  const amount = (agorot: number | null) => (agorot == null ? <span className="text-fg-tertiary">{t('payable.unknown')}</span> : <Money agorot={agorot} context="line" locale={locale} />);
  const date = (day: string) => (
    <bdi dir="ltr" className="num">
      {formatDate(day, locale)}
    </bdi>
  );

  const undo = async (markId: string) => {
    try {
      await undoPast.mutateAsync({ markId, clientMutationId: crypto.randomUUID() });
      toast.success(t('past.undone'));
      router.refresh();
    } catch (e) {
      toast.error(localizeServerError(e as never, locale));
    }
  };
  const mark = async () => {
    const invoiceIds = chosen.map((i) => i.invoiceId);
    const of = `${until}:${invoiceIds.join()}`;
    if (press.current?.of !== of) press.current = { of, key: crypto.randomUUID() };
    try {
      const done = await markPast.mutateAsync({ until, invoiceIds, clientMutationId: press.current.key });
      toast.success(t('past.done', { count: done.count }), { action: { label: t('batch.undo'), onClick: () => void undo(done.markId) } });
      router.push('/dashboard/approvals/pay-run');
      router.refresh();
    } catch (e) {
      toast.error(localizeServerError(e as never, locale));
      void q.refetch();
    }
  };

  return (
    <div className="space-y-5" data-testid="past-invoices">
      <div className="space-y-1 text-body-sm text-fg-secondary">
        <p>{t('past.intro')}</p>
        <p>{t('past.unknownDay')}</p>
      </div>
      <label className="grid max-w-xs gap-1.5 text-body-sm font-medium text-fg">
        {t('past.until')}
        <Input type="date" required min="2000-01-01" max={today} value={until} onChange={(e) => setUntil(e.target.value)} data-testid="past-until" />
      </label>
      {!valid ? null : q.isError ? (
        <div className="flex items-center gap-3 text-body-sm">
          <p>{t('past.failed')}</p>
          <Button variant="secondary" size="sm" onClick={() => void q.refetch()}>
            {t('past.retry')}
          </Button>
        </div>
      ) : !d ? (
        <Skeleton className="h-40 w-full" />
      ) : all.length === 0 ? (
        <EmptyState title={t('past.none')} />
      ) : (
        <section aria-labelledby="past-suppliers" className="rounded-card border border-line-rule bg-surface px-4 shadow-e1">
          <h2 id="past-suppliers" className="sr-only">
            {t('past.suppliers')}
          </h2>
          <ul className="divide-y divide-line-rule">
            {d.suppliers.map((s) => {
              const ids = s.invoices.map((i) => i.invoiceId);
              const on = s.invoices.filter((i) => !out.has(i.invoiceId));
              const name = displayName(locale, s.name, s.nameEn) || t('past.noSupplier');
              return (
                <li key={s.key} data-record="" data-testid="past-supplier" className="py-2.5">
                  <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3">
                    <label className="touch-target inline-flex min-h-6 min-w-6 items-center justify-center">
                      <input
                        type="checkbox"
                        className="h-5 w-5 accent-primary"
                        aria-label={t('past.include', { name })}
                        checked={on.length > 0}
                        ref={(el) => {
                          if (el) el.indeterminate = on.length > 0 && on.length < ids.length;
                        }}
                        onChange={() => set(ids, on.length < ids.length)}
                      />
                    </label>
                    <bdi className="truncate text-row-title font-medium text-fg">{name}</bdi>
                    <span className="whitespace-nowrap text-fg">{amount(on.length > 0 && on.every((i) => i.agorot == null) ? null : on.reduce((x, i) => x + (i.agorot ?? 0), 0))}</span>
                  </div>
                  <details className="ps-9">
                    <summary className="cursor-pointer text-row-sub text-fg-secondary">{countInvoicesText(on.length, locale)}</summary>
                    <ul className="divide-y divide-line-rule">
                      {s.invoices.map((i) => (
                        <li key={i.invoiceId} className="flex items-center gap-3 py-1.5 text-row-sub text-fg-secondary">
                          <label className="touch-target inline-flex min-h-6 min-w-6 items-center justify-center">
                            <input
                              type="checkbox"
                              className="h-5 w-5 accent-primary"
                              aria-label={t('batch.select', { invoice: i.number ?? '—' })}
                              checked={!out.has(i.invoiceId)}
                              onChange={(e) => set([i.invoiceId], e.target.checked)}
                            />
                          </label>
                          <span>{number(i)}</span>
                          <span>{date(i.date)}</span>
                          <span className="ms-auto whitespace-nowrap text-fg">{amount(i.agorot)}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              );
            })}
          </ul>
          <p className="flex items-baseline justify-between gap-3 border-t-4 border-double border-fg py-2.5 font-semibold text-fg" data-testid="past-total">
            <span>{t('past.total', { invoices: countInvoicesText(chosen.length, locale) })}</span>
            <span className="whitespace-nowrap">
              <Money agorot={sum} context="line" locale={locale} />
              <span className="ms-1 text-caption font-normal text-fg-secondary">{t('basis.incl')}</span>
            </span>
          </p>
        </section>
      )}
      {d?.tooMany ? <p className="text-body-sm text-fg">{t('past.tooMany')}</p> : null}
      {d && all.length > 0 ? (
        <Button variant="secondary" size="lg" loading={markPast.isPending} disabled={chosen.length === 0 || chosen.length > 1000} onClick={() => void mark()} data-testid="past-confirm">
          {t('past.confirm')}
        </Button>
      ) : null}
      {d && d.held.length > 0 ? (
        <section aria-labelledby="past-held" data-testid="past-held">
          <h2 id="past-held" className="mb-2 text-title-sm text-fg">
            {t('past.held')}
          </h2>
          <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface px-4">
            {d.held.map((i) => (
              <li key={i.invoiceId} data-record="" className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-row-sub text-fg-secondary">
                <bdi className="font-medium text-fg">{displayName(locale, i.supplierName, i.supplierNameEn) || t('past.noSupplier')}</bdi>
                <span>{number(i)}</span>
                <span>{date(i.date)}</span>
                <span>{t(HELD[i.reason])}</span>
                <span className="ms-auto whitespace-nowrap">{amount(i.agorot)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
