'use client';

import { Button, LatePart, Money, Skeleton, friendlyError } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { accounting } from '@/lib/i18n/messages/accounting';
import { components } from '@/lib/i18n/messages/components';
import { basisText } from '@/lib/invoices/words';
import { trpc } from '@/lib/trpc/client';
import { basisCaption } from '../recovery/basis';

/**
 * What the file of this range will hold, BEFORE the download (W2-14, admin-04): the count and the ₪
 * of `exports.summary`, then one line per status (`exports.contents`, the same query as the file).
 */
export function ExportSummary({ from, to }: { from: string; to: string }) {
  const t = useT(accounting);
  const tc = useT(components);
  const locale = useLocale();
  const q = trpc.exports.summary.useQuery({ from, to }, { staleTime: 30_000, retry: false });
  const contents = trpc.exports.contents.useQuery({ from, to }, { staleTime: 30_000, retry: false });
  const n = (v: number) => formatNumber(v, locale);

  return (
    <div role="group" aria-label={t('summary.label')} aria-live="polite" aria-busy={q.isLoading} data-testid="export-summary" className="text-body-sm text-fg">
      <LatePart
        label={t('summary.loading')}
        wait={
          <>
            <Skeleton delayed className="mb-1.5 h-6" />
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} delayed variant="text" className="my-2 w-full" />
            ))}
          </>
        }
        error={
          q.isError ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 self-start text-fg-secondary">
              {friendlyError(q.error, tc)}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void q.refetch();
                  void contents.refetch();
                }}
              >
                {t('error.retry')}
              </Button>
            </p>
          ) : null
        }
      >
        {q.data && !contents.isLoading ? (
          <>
            <dl className="divide-y divide-line-rule">
              <div className="flex items-baseline justify-between gap-3 pb-1.5">
                <dt className="text-row-title">
                  {t('summary.invoices', { count: q.data.invoiceCount })}
                  <span className="ms-1.5 text-caption font-normal text-fg-tertiary">{basisText('incl', locale)}</span>
                </dt>
                <dd className="text-right text-metric-sm">
                  <Money value={Number(q.data.totalInclVat)} context="line" />
                </dd>
              </div>
              {contents.data?.byStatus.map((s) => (
                <div key={s.status} data-status={s.status} data-record="" className="flex items-baseline justify-between gap-3 py-1.5">
                  <dt className="text-fg-secondary">
                    {t(`status.${s.status}`)} <span className="tabular-nums text-fg-tertiary">{n(s.count)}</span>
                  </dt>
                  <dd className="text-right">
                    <Money agorot={s.totalInclVatAgorot} context="line" />
                  </dd>
                </div>
              ))}
              {q.data.withOpenGapCount > 0 ? (
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
                  <dt>
                    {t('summary.inDispute')}{' '}
                    <span className="text-fg-secondary">{t('summary.withGap', { count: q.data.withOpenGapCount })}</span>
                  </dt>
                  <dd className="text-right">
                    <Money value={Number(q.data.amountInDispute)} context="line" />
                    <span className="block text-caption text-fg-tertiary">{basisCaption(q.data.amountInDisputeBasis, locale)}</span>
                  </dd>
                  <dd className="basis-full text-caption text-warn">{t('summary.disputedNote')}</dd>
                </div>
              ) : null}
            </dl>
            {q.data.undatedCount > 0 ? (
              <p className="border-t border-line-rule py-1.5 text-fg-secondary">{t('summary.undated', { count: n(q.data.undatedCount) })}</p>
            ) : null}
          </>
        ) : null}
      </LatePart>
    </div>
  );
}
