'use client';

import { Button, LatePart, Money, Skeleton } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDate } from '@/lib/i18n/format';
import { originalProps } from '@/lib/i18n/original';
import { accounting } from '@/lib/i18n/messages/accounting';
import { trpc } from '@/lib/trpc/client';
import type { FileKind } from './address';

const TH = 'border-b border-line-rule px-2 py-2 text-caption font-medium text-fg-tertiary first:ps-0 last:pe-0';
const TD = 'px-2 py-2 align-top first:ps-0 last:pe-0';

/**
 * The file's first rows before the download (DS3-09): the rows `exports.contents` reads with the
 * file's own query and order. Only the CSV carries an invoice with no number or total, and only
 * the CSV has a status column, so the other files show neither.
 */
export function FirstRows({ from, to, kind, enabled }: { from: string; to: string; kind: FileKind; enabled: boolean }) {
  const t = useT(accounting);
  const locale = useLocale();
  const day = (iso: string | null) => (iso ? formatDate(`${iso}T12:00:00Z`, locale) : '—');
  const q = trpc.exports.contents.useQuery({ from, to }, { staleTime: 30_000, retry: false, enabled });
  const csv = kind === 'csv';
  const rows = (q.data?.firstRows ?? []).filter((r) => csv || (r.invoiceNumber && r.inclVatAgorot != null));
  const money = (v: number | null) => (v == null ? <span className="text-fg-tertiary">—</span> : <Money agorot={v} context="line" />);

  return (
    <section aria-labelledby="export-rows-title" data-testid="export-rows" className="px-5 py-4">
      <h2 id="export-rows-title" className="text-title-sm text-fg">
        {t('rows.title')}
      </h2>
      <LatePart
        label={t('rows.loading')}
        wait={
          <div className="mt-2 space-y-3 pt-9">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} delayed className="h-10 w-full" />
            ))}
          </div>
        }
        error={
          enabled && q.isError ? (
            <p role="alert" className="mt-2 flex flex-wrap items-center gap-2 self-start text-body-sm text-fg-secondary">
              {t('rows.failed')}
              <Button variant="secondary" size="sm" onClick={() => void q.refetch()}>
                {t('error.retry')}
              </Button>
            </p>
          ) : null
        }
      >
        {enabled && !q.data ? null : rows.length === 0 || !enabled ? (
          <p className="mt-2 text-body-sm text-fg-secondary">{t('rows.none')}</p>
        ) : (
          <>
            <table className="mt-1 hidden w-full border-separate border-spacing-0 text-sub md:table" aria-labelledby="export-rows-title">
              <thead>
                <tr>
                  <th scope="col" className={`${TH} text-start`}>{t('rows.number')}</th>
                  <th scope="col" className={`${TH} text-start`}>{t('rows.date')}</th>
                  <th scope="col" className={`${TH} text-start`}>{t('rows.supplier')}</th>
                  <th scope="col" className={`${TH} text-right`}>{t('rows.excl')}</th>
                  <th scope="col" className={`${TH} text-right`}>{t('rows.vat')}</th>
                  <th scope="col" className={`${TH} text-right`}>{t('rows.incl')}</th>
                  {csv ? <th scope="col" className={`${TH} text-start`}>{t('rows.status')}</th> : null}
                </tr>
              </thead>
              <tbody className="[&>tr:not(:last-child)>td]:border-b [&>tr>td]:border-line-rule">
                {rows.map((r) => (
                  <tr key={r.id} data-testid="export-row">
                    <td className={`${TD} whitespace-nowrap text-start tabular-nums text-fg`}>
                      <bdi dir="ltr">{r.invoiceNumber ?? '—'}</bdi>
                    </td>
                    <td className={`${TD} whitespace-nowrap tabular-nums text-fg-secondary`}>{day(r.date)}</td>
                    <td className={`${TD} text-fg`}>
                      {r.supplierName ? <span {...originalProps(r.supplierName)}>{r.supplierName}</span> : '—'}
                      {r.supplierBusinessId ? <span className="block text-caption tabular-nums text-fg-tertiary">{r.supplierBusinessId}</span> : null}
                    </td>
                    <td className={`${TD} whitespace-nowrap text-right tabular-nums text-fg-secondary`}>{money(r.exclVatAgorot)}</td>
                    <td className={`${TD} whitespace-nowrap text-right tabular-nums text-fg-secondary`}>{money(r.vatAgorot)}</td>
                    <td className={`${TD} whitespace-nowrap text-right font-medium tabular-nums text-fg`}>{money(r.inclVatAgorot)}</td>
                    {csv ? (
                      <td className={`${TD} text-fg-secondary`}>
                        {t(`rowStatus.${r.status}`)}
                        {r.openGapAgorot ? <span className="block text-caption text-fg-tertiary">{money(r.openGapAgorot)}</span> : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="mt-1 divide-y divide-line-rule md:hidden">
              {rows.map((r) => (
                <li key={r.id} data-record="" className="flex items-baseline justify-between gap-3 py-2 text-body-sm">
                  <span className="min-w-0 text-fg">
                    {r.supplierName ? <span {...originalProps(r.supplierName)}>{r.supplierName}</span> : '—'}
                    <span className="block text-caption tabular-nums text-fg-tertiary">
                      <bdi dir="ltr">{r.invoiceNumber ?? '—'}</bdi> · {day(r.date)}
                      {csv ? ` · ${t(`rowStatus.${r.status}`)}` : null}
                    </span>
                  </span>
                  <span className="shrink-0 text-right tabular-nums">{money(r.inclVatAgorot)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </LatePart>
    </section>
  );
}
