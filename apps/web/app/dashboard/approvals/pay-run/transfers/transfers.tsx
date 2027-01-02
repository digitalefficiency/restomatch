'use client';

import { useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { bankName } from '@restomatch/api/bank';
import { Download } from 'lucide-react';
import { Button, EmptyState, Money, PrintButton, cn } from '@/lib/components';
import { NUM_ALIGN } from '@/lib/components/money/format';
import { downloadCsv, type CsvColumn } from '@/lib/components/views';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { bankTransfers as ns } from '@/lib/i18n/messages/bankTransfers';
import { formatIls } from '@/lib/money';
import { displayName } from '../../vocab';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { ComesOff, PaidNotes } from '../comes-off';
import { useMarkPaid } from '../mark-paid';
import { BankFile, PreparedFiles } from './bank-file';
import { transfersHref } from './ids';

export type TransfersData = Extract<inferRouterOutputs<AppRouter>['bankTransfers']['list'], { enabled: true }>;
type Row = TransfersData['rows'][number];

/** The list a person types from at the bank: complete by itself, on screen, on paper and as a CSV. */
export function Transfers({ data, ids, leaveOut, isOwner }: { data: TransfersData; ids: string[]; leaveOut: string[]; isOwner: boolean }) {
  const tp = useT(payRunNs);
  const router = useRouter();
  const [reading, startReading] = useTransition();
  // In the address, so a reload, a print and "back" keep the same sums.
  const toggle = (key: string) =>
    startReading(() => router.replace(transfersHref(ids, leaveOut.includes(key) ? leaveOut.filter((k) => k !== key) : [...leaveOut, key]), { scroll: false }));
  const { openMark, dialogs } = useMarkPaid(() => router.refresh());
  const stays = (reason: string) => data.leftOut.filter((i) => i.reason === reason).length;
  const t = useT(ns);
  const locale = useLocale();
  const nameOf = (r: { supplierName: string | null; supplierNameEn: string | null }) => displayName(locale, r.supplierName ?? '', r.supplierNameEn) || t('list.noSupplier');
  const bankOf = (code: string) => {
    const name = bankName(code, locale);
    return name ? `${name} (${code})` : code;
  };
  const num = (s: string) => (
    <bdi dir="ltr" className="num">
      {s}
    </bdi>
  );
  const numbers = (r: Row) => (
    <ul className="flex flex-wrap gap-x-3 gap-y-0.5">
      {r.invoices.map((i) => (
        <li key={i.invoiceId}>
          <Link href={`/dashboard/invoices/${i.invoiceId}`} className="underline-offset-2 hover:underline">
            {num(i.number ?? '—')}
          </Link>
        </li>
      ))}
    </ul>
  );
  const off = (r: Row) => r.deductions.reduce((s, d) => s + d.amountAgorot, 0);
  const offLine = (r: Row) => (
    <>
      {off(r) > 0 ? <span className="block text-row-sub text-fg-secondary">{t('list.off', { amount: formatIls(off(r) / 100, { locale, maximumFractionDigits: 2 }) })}</span> : null}
      {r.creditInOtherFile ? <span className="block text-row-sub text-fg-secondary">{t('list.inOtherFile')}</span> : null}
    </>
  );
  const missing = (r: Row) => (
    <span className="text-fg-secondary" data-testid="transfer-no-details">
      {t('list.noDetails')}
      {isOwner ? (
        <Link href={`/dashboard/suppliers/${r.supplierId}?tab=details#bank`} className="touch-target ms-2 inline-flex min-h-6 items-center font-medium text-fg underline underline-offset-2 print:hidden">
          {t('list.addDetails')}
        </Link>
      ) : (
        <span className="print:hidden"> · {t('list.ownerAdds')}</span>
      )}
    </span>
  );

  const csv = () => {
    const columns: CsvColumn[] = [
      { key: 'supplier', label: t('list.supplier') },
      { key: 'invoices', label: t('list.invoices') },
      { key: 'bankCode', label: t('list.csvBankCode') },
      { key: 'bank', label: t('list.bank') },
      { key: 'branch', label: t('list.branch') },
      { key: 'ends', label: t('list.csvEnds') },
      { key: 'holder', label: t('details.holder') },
      { key: 'amount', label: t('list.amount') },
    ];
    downloadCsv(
      t('list.csvFile', { date: data.today }, { raw: ['date'] }),
      columns,
      data.rows.map((r) => ({
        supplier: nameOf(r),
        invoices: r.invoices.map((i) => i.number ?? '—').join(', '),
        bankCode: r.bank?.bankCode,
        bank: r.bank ? bankName(r.bank.bankCode, locale) : t('list.noDetails'),
        branch: r.bank?.branchCode,
        ends: r.bank?.last4,
        holder: r.bank?.holderName,
        amount: (r.payAgorot / 100).toFixed(2),
      })),
    );
  };
  const th = 'px-3 py-2 text-start font-medium';
  const total = t('list.total', { count: data.rows.length });

  return (
    <div className="space-y-8" data-testid="transfers">
      <PaidNotes />
      {ids.length > 0 ? (
        <section aria-label={t('list.title')}>
          {data.rows.length === 0 ? (
            <EmptyState title={t('list.nothing')} />
          ) : (
            <>
              <div className="mb-3 flex flex-wrap gap-2">
                <PrintButton label={t('list.print')} scope="transfers" />
                <Button type="button" variant="secondary" size="sm" onClick={csv} data-testid="transfers-csv">
                  <Download className="h-4 w-4" aria-hidden="true" />
                  {t('list.csv')}
                </Button>
                {/* After a transfer by hand: the pay run's own dialog, with these invoices and the same rows taken out. */}
                {data.markPaidEnabled ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={reading}
                    onClick={() => openMark(data.mark, { owner: stays('ownerOnly'), noAmount: stays('noAmount') }, leaveOut)}
                    data-testid="transfers-mark"
                  >
                    {t('list.mark')}
                  </Button>
                ) : null}
              </div>
              <div data-print-root="transfers">
                <div className="mb-3 hidden print:block">
                  <p className="text-title-sm">{t('list.title')}</p>
                  <p className="text-sub">{t('list.prepared', { date: formatDate(data.today, locale) })}</p>
                </div>
                <div className="hidden overflow-hidden rounded-card border border-line-rule bg-surface shadow-e1 md:block print:block">
                  <table className="w-full text-cell" data-testid="transfers-table">
                    <thead className="border-b border-line text-caption text-fg-tertiary">
                      <tr>
                        <th scope="col" className={th}>{t('list.supplier')}</th>
                        <th scope="col" className={th}>{t('list.invoices')}</th>
                        <th scope="col" className={th}>{t('list.bank')}</th>
                        <th scope="col" className={th}>{t('list.branch')}</th>
                        <th scope="col" className={th}>{t('list.account')}</th>
                        <th scope="col" className={cn('px-3 py-2 font-medium', NUM_ALIGN)}>{t('list.amount')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-rule">
                      {data.rows.map((r) => (
                        <tr key={r.supplierId} data-row="" data-testid="transfer-row" className="align-baseline">
                          <td className="px-3 py-2 font-medium text-fg">
                            <bdi>{nameOf(r)}</bdi>
                          </td>
                          <td className="px-3 py-2 text-fg-secondary">{numbers(r)}</td>
                          {r.bank ? (
                            <>
                              <td className="px-3 py-2 text-fg">{bankOf(r.bank.bankCode)}</td>
                              <td className="px-3 py-2 text-fg">{num(r.bank.branchCode)}</td>
                              <td className="whitespace-nowrap px-3 py-2 text-fg">{t('list.ends', { last4: r.bank.last4 })}</td>
                            </>
                          ) : (
                            <td colSpan={3} className="px-3 py-2">
                              {missing(r)}
                            </td>
                          )}
                          <td className={cn('whitespace-nowrap px-3 py-2 text-fg', NUM_ALIGN)}>
                            <Money agorot={r.payAgorot} context="line" locale={locale} />
                            {offLine(r)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-4 border-double border-fg font-semibold text-fg" data-testid="transfers-total">
                        <td colSpan={5} className="px-3 pb-2 pt-2.5 text-start">
                          {total}
                        </td>
                        <td className={cn('whitespace-nowrap px-3 pb-2 pt-2.5', NUM_ALIGN)}>
                          <Money agorot={data.totalAgorot} context="line" locale={locale} />
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <div className="rounded-card border border-line-rule bg-surface px-4 shadow-e1 md:hidden print:hidden">
                  <ul className="divide-y divide-line-rule">
                    {data.rows.map((r) => (
                      <li key={r.supplierId} data-row="" data-testid="transfer-card" className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 py-3">
                        <bdi className="text-row-title font-medium text-fg">{nameOf(r)}</bdi>
                        <span className="whitespace-nowrap text-end text-fg">
                          <Money agorot={r.payAgorot} context="line" locale={locale} />
                          <span className="ms-1 text-caption text-fg-secondary">{t('list.incl')}</span>
                          {offLine(r)}
                        </span>
                        <span className="col-span-2 text-row-sub text-fg">
                          {r.bank ? (
                            <>
                              {bankOf(r.bank.bankCode)} · {t('list.branch')} {num(r.bank.branchCode)} · {t('list.ends', { last4: r.bank.last4 })}
                            </>
                          ) : (
                            missing(r)
                          )}
                        </span>
                        <div className="col-span-2 text-row-sub text-fg-secondary">{numbers(r)}</div>
                      </li>
                    ))}
                  </ul>
                  <p className="flex items-baseline justify-between gap-3 border-t-4 border-double border-fg py-2.5 font-semibold text-fg">
                    <span>{total}</span>
                    <span className="whitespace-nowrap">
                      <Money agorot={data.totalAgorot} context="line" locale={locale} />
                      <span className="ms-1 text-caption font-normal text-fg-secondary">{t('list.incl')}</span>
                    </span>
                  </p>
                </div>
              </div>
            </>
          )}
          {data.plan.length > 0 ? (
            <section aria-labelledby="transfers-off" data-testid="transfers-off" className="mt-6 max-w-2xl print:hidden">
              <h2 id="transfers-off" className="mb-2 text-title-sm text-fg">
                {tp('batch.off.title')}
              </h2>
              <ComesOff plan={data.plan} failed={false} busy={reading} onToggle={toggle} onRetry={() => router.refresh()} />
            </section>
          ) : null}
          {data.leftOut.length > 0 ? (
            <section aria-labelledby="transfers-left" data-testid="transfers-left" className="mt-6">
              <h2 id="transfers-left" className="mb-2 text-title-sm text-fg">
                {t('list.left')}
              </h2>
              <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface px-4">
                {data.leftOut.map((i) => (
                  <li key={i.invoiceId} data-row="" data-reason={i.reason} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-row-sub text-fg-secondary">
                    <bdi className="font-medium text-fg">{nameOf(i)}</bdi>
                    <Link href={`/dashboard/invoices/${i.invoiceId}`} className="underline-offset-2 hover:underline">
                      {num(i.number ?? '—')}
                    </Link>
                    <span>
                      {i.reason === 'changeWaits' && isOwner && i.supplierId ? (
                        <Link href={`/dashboard/suppliers/${i.supplierId}?tab=details#bank`} className="font-medium text-fg underline underline-offset-2">
                          {t('list.reason.changeWaits')}
                        </Link>
                      ) : (
                        t(`list.reason.${i.reason}`)
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </section>
      ) : null}
      {data.file && data.rows.length > 0 ? <BankFile data={data} leaveOut={leaveOut} reading={reading} file={data.file} isOwner={isOwner} nameOf={nameOf} /> : null}
      {data.files.length > 0 ? <PreparedFiles files={data.files} today={data.today} markPaidEnabled={data.markPaidEnabled} /> : null}
      {dialogs}
    </div>
  );
}
