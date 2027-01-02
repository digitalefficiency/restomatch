'use client';

import type { inferRouterOutputs } from '@trpc/server';
import Link from 'next/link';
import type { AppRouter } from '@restomatch/api';
import { LatePart, Skeleton } from '@/lib/components';
import { Money } from '@/lib/components/money';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { accounting } from '@/lib/i18n/messages/accounting';
import { trpc } from '@/lib/trpc/client';
import { fixHref } from './fix-href';

type PreviewAnswer = inferRouterOutputs<AppRouter>['exports']['preview'];

/**
 * W3-05b · the rest of the pre-download preview, under W2-14's summary (which
 * already shows the count and ₪): the VAT of the file and every invoice of the
 * range left out, by reason, with a fix link. From `exports.preview` — the same
 * query as the file. Neutral (T4): leaving an invoice out is the guard working.
 * The group rows are data (which reasons appear depends on the invoices): `data-record`,
 * so W2-16's per-screen copy budget counts only the fixed copy (3 words).
 */
export function ExportPreview({ from, to }: { from: string; to: string }) {
  const q = trpc.exports.preview.useQuery({ from, to }, { staleTime: 30_000, retry: false });
  return (
    // A failed preview says nothing of its own (the summary above it does); its room stays.
    <LatePart wait={<Skeleton delayed variant="text" className="my-2 w-full" />} error={q.isError ? <></> : null}>
      {q.data ? <Preview p={q.data} /> : null}
    </LatePart>
  );
}

function Preview({ p }: { p: PreviewAnswer }) {
  const t = useT(accounting);
  const locale = useLocale();
  const n = (v: number) => formatNumber(v, locale);
  if (p.invoiceCount === 0 && p.excluded.length === 0 && p.recordedCredits === 0) return null;

  return (
    <section aria-label={t('preview.label')} data-testid="export-preview" className="text-body-sm text-fg">
      {p.invoiceCount > 0 ? (
        <p className="flex items-baseline justify-between gap-3 border-t border-line-rule py-1.5" data-testid="export-preview-vat">
          <span className="text-fg-secondary">{t('preview.vat')}</span>
          <Money agorot={p.vatAgorot} context="line" />
        </p>
      ) : null}
      {p.excluded.length > 0 ? (
        <>
          <p className="mt-2 text-sub font-medium text-fg">{t('preview.excludedLabel')}</p>
          <ul className="divide-y divide-line-rule">
            {p.excluded.map((g) => (
              <li key={g.reason} data-reason={g.reason} data-record className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-fg-secondary">
                <span className="min-w-0 flex-1">
                  {t(`preview.reasons.${g.reason}`)}
                  <span className="ms-2 text-sub tabular-nums text-fg-tertiary">{t(g.reason === 'creditNote' ? 'preview.documents' : 'preview.count', { count: g.count })}</span>
                </span>
                <Money agorot={g.totalInclVatAgorot} context="line" state="pending" />
                <Link href={fixHref(g.reason, g.invoiceIds, g.count, p.creditsDesk)} className="touch-target text-fg-link underline-offset-2 hover:underline" data-testid={`export-fix-${g.reason}`}>
                  {t('preview.fix')}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {p.recordedCredits > 0 ? (
        <p className="mt-2 text-sub text-fg-secondary" data-testid="export-preview-credits" data-record>
          {t('preview.recordedCredits', { count: p.recordedCredits })}
        </p>
      ) : null}
      {p.missingBusinessId.count > 0 && p.missingBusinessId.supplierIds[0] ? (
        <p className="mt-2 text-sub text-fg-secondary" data-testid="export-preview-bizid" data-record>
          {t('preview.missingBusinessId', { count: p.missingBusinessId.count })}{' '}
          <Link href={`/dashboard/suppliers/${p.missingBusinessId.supplierIds[0]}`} className="touch-target text-fg-link underline-offset-2 hover:underline">
            {t('preview.fix')}
          </Link>
        </p>
      ) : null}
      {p.shortTotal && p.shortTotal.count > 0 && p.shortTotal.invoiceIds[0] ? (
        <p className="mt-2 text-sub text-fg-secondary" data-testid="export-preview-short" data-record>
          {t('preview.shortTotal', { count: n(p.shortTotal.count) })}{' '}
          <Link href={`/dashboard/invoices/${p.shortTotal.invoiceIds[0]}`} className="touch-target text-fg-link underline-offset-2 hover:underline">
            {t('preview.fix')}
          </Link>
        </p>
      ) : null}
    </section>
  );
}
