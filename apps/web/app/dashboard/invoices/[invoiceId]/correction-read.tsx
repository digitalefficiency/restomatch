'use client';

import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { Card, Money } from '@/lib/components';
import { QuotaReason } from '@/lib/components/QuotaReason';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDate } from '@/lib/i18n/format';
import { invoices } from '@/lib/i18n/messages/invoices';

type Invoice = inferRouterOutputs<AppRouter>['receiving']['getInvoice'];

/** Where the one sentence about who completes stands, and which: beside what is missing, and said once. */
export function whoCompletes(invoice: Invoice, waits: boolean): { place: 'notice' | 'lines' | 'details'; text: 'waits' | 'completes' | 'corrects' } | null {
  // Being read: nobody types yet. A delivery note whose number is on its receipt: there is nothing to complete.
  if (invoice.status === 'ocr_pending' || invoice.deliveryNote?.number) return null;
  const noLines = invoice.lines.length === 0 && !invoice.consolidated;
  const missing = noLines || [invoice.invoiceNumber, invoice.invoiceDate, invoice.totalExclVat, invoice.vatAmount, invoice.totalInclVat].some((v) => v == null || v === '');
  return {
    place: invoice.ocrFailed && invoice.lines.length === 0 ? 'notice' : noLines ? 'lines' : 'details',
    text: waits ? 'waits' : missing ? 'completes' : 'corrects',
  };
}

/** The editor's messages for a role that cannot correct: what is true of this invoice, never what to type. */
export function ReadOnlyNotices({ invoice, waits }: { invoice: Invoice; waits: boolean }) {
  const t = useT(invoices);
  const who = whoCompletes(invoice, waits);
  const box = 'rounded-md bg-surface-2 px-3 py-2 text-sm text-ink';
  const bold = (text: string) => <strong className="font-semibold">{text}</strong>;
  return (
    <>
      {invoice.duplicateOf ? (
        <div role="status" data-testid="invoice-duplicate-notice" className={box}>
          {bold(t('correction.readOnly.duplicateOf', { number: invoice.duplicateOf.invoiceNumber }))} <span>{t('correction.readOnly.wrongNumber')}</span>
        </div>
      ) : null}
      {invoice.ocrFailed ? (
        <div role="status" data-testid="invoice-ocr-failed" className={box}>
          {invoice.ocrFailureReason === 'quota_exceeded' ? <QuotaReason>{bold(t('correction.readOnly.quota'))}</QuotaReason> : bold(t('correction.readOnly.unread'))}{' '}
          {who?.place === 'notice' ? (
            <span>{t(`correction.readOnly.${who.text}`)}</span>
          ) : invoice.lines.length > 0 ? (
            <span>{t('correction.readOnly.typed')}</span>
          ) : null}
        </div>
      ) : invoice.status === 'ocr_pending' ? (
        <div role="status" data-testid="invoice-ocr-pending" className={box}>
          {t('correction.ocrPending')}
        </div>
      ) : null}
    </>
  );
}

/** The five details in plain rows, in place of fields that this role could not use. */
export function ReadOnlyDetails({ invoice, waits }: { invoice: Invoice; waits: boolean }) {
  const t = useT(invoices);
  const locale = useLocale();
  const who = whoCompletes(invoice, waits);
  const sum = (v: string | null) => (v == null || v === '' ? null : <Money agorot={Math.round(Number(v) * 100)} context="line" />);
  const rows = [
    { key: 'number', label: t('correction.number'), value: invoice.invoiceNumber ? <bdi className="num">{invoice.invoiceNumber}</bdi> : null },
    { key: 'date', label: t('correction.date'), value: invoice.invoiceDate ? <bdi className="num">{formatDate(invoice.invoiceDate, locale)}</bdi> : null },
    { key: 'excl', label: t('correction.readOnly.excl'), value: sum(invoice.totalExclVat) },
    { key: 'vat', label: t('correction.readOnly.vat'), value: sum(invoice.vatAmount) },
    { key: 'incl', label: t('correction.readOnly.incl'), value: sum(invoice.totalInclVat) },
  ];
  return (
    <>
      <dl data-testid="invoice-details-read" className="divide-y divide-line-rule border-t border-line-rule">
        {rows.map((r) => (
          <div key={r.key} data-detail={r.key} className="flex items-baseline justify-between gap-4 py-2.5 text-body-sm">
            <dt className="shrink-0 text-muted">{r.label}</dt>
            <dd className={r.value ? 'min-w-0 text-end font-medium text-ink [overflow-wrap:anywhere]' : 'min-w-0 text-end text-muted'}>
              {r.value ?? t(invoice.status === 'ocr_pending' ? 'correction.readOnly.notRead' : 'correction.readOnly.notTyped')}
            </dd>
          </div>
        ))}
      </dl>
      {who?.place === 'details' ? (
        <p data-testid="invoice-who-completes" className="border-t border-line-rule pt-2.5 text-body-sm text-muted">
          {t(`correction.readOnly.${who.text}`)}
        </p>
      ) : null}
    </>
  );
}
