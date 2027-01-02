'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { Button } from '@/lib/components';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { amountText } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { displayName } from '../approvals/vocab';

type Doc = inferRouterOutputs<AppRouter>['recovery']['creditDocuments'][number];

/**
 * The credit notes that arrived as documents. Each is a proposal: the paper's own sum and the open
 * requests it fits, and two presses beside each other. Nothing is recorded without one of them.
 */
export function CreditDocuments({ documents }: { documents: Doc[] }) {
  const t = useT(recovery);
  const locale = useLocale();
  const router = useRouter();
  const [done, setDone] = useState<{ text: string; undo?: string } | null>(null);
  const undo = trpc.recovery.undoCreditDocument.useMutation();
  const takeBack = async (invoiceId: string) => {
    try {
      await undo.mutateAsync({ invoiceId });
      setDone({ text: t('credits.documentUndone') });
    } catch (e) {
      setDone({ text: localizeServerError(e as never, locale) });
    }
    router.refresh();
  };
  if (documents.length === 0 && !done) return null;
  return (
    <section id="credit-documents" aria-labelledby="credit-documents-title" className="mt-3 scroll-mt-24 rounded-card border border-line-rule bg-surface px-4 py-3" data-testid="credit-documents">
      <h2 id="credit-documents-title" className="text-title-sm text-fg">
        {t('creditDocument.title')}
      </h2>
      <div role="status" className="flex flex-wrap items-center gap-x-3 text-body-sm text-fg-secondary">
        {done ? <span>{done.text}</span> : null}
        {done?.undo ? (
          <Button size="sm" variant="ghost" className="max-md:min-h-11" disabled={undo.isPending} onClick={() => void takeBack(done.undo!)} data-testid="credit-document-undo">
            {t('credits.undo')}
          </Button>
        ) : null}
      </div>
      <ul className="divide-y divide-line-rule" data-record="">
        {documents.map((d) => (
          // A new sum or a new proposal is a new question: the ticks start from it again.
          <DocumentRow key={`${d.invoiceId}:${d.exclVatAgorot}:${d.proposal.map((p) => p.claimId).join()}`} doc={d} onDone={setDone} />
        ))}
      </ul>
    </section>
  );
}

function DocumentRow({ doc, onDone }: { doc: Doc; onDone: (done: { text: string; undo?: string }) => void }) {
  const t = useT(recovery);
  const locale = useLocale();
  const router = useRouter();
  const [picked, setPicked] = useState(() => new Set(doc.proposal.map((p) => p.claimId)));
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  const [another, setAnother] = useState(false);
  const asks = doc.state === 'maybe' && !another;
  const record = trpc.recovery.recordCreditDocument.useMutation();
  const invoice = trpc.recovery.creditDocumentIsInvoice.useMutation();
  const confirm = trpc.recovery.confirmCreditDocumentRecorded.useMutation();
  const busy = record.isPending || invoice.isPending || confirm.isPending || settled;
  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  // The printed day at noon UTC, so no time zone moves it.
  const date = formatDate(new Date(`${doc.issuedOn}T12:00:00Z`), locale);
  const proposed = doc.proposal.length === picked.size && doc.proposal.every((p) => picked.has(p.claimId));

  const run = async (action: () => Promise<unknown>, text: string, undo?: string) => {
    setError(null);
    try {
      await action();
      setSettled(true);
      onDone({ text, undo });
      router.refresh();
    } catch (e) {
      const code = (e as { data?: { code?: string } }).data?.code;
      setError(t(code === 'CONFLICT' || code === 'NOT_FOUND' ? 'creditDocument.changed' : 'creditDocument.failed'));
    }
  };

  return (
    <li className="space-y-2 py-3 text-body-sm" data-document={doc.invoiceId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="min-w-0">
          <span className="text-row-title text-fg">{displayName(locale, doc.supplierName, doc.supplierNameEn) || '—'}</span>
          <bdi dir="ltr" className="ms-2 whitespace-nowrap text-sub text-fg-secondary">
            {doc.number ?? '—'}
          </bdi>
          <span className="ms-2 whitespace-nowrap text-sub text-fg-secondary">{doc.dated ? date : t('creditDocument.arrived', { date })}</span>
        </p>
        <p className="tabular-nums text-fg" data-testid="credit-document-printed">
          {doc.printedAgorot != null && doc.vat ? amountText(doc.printedAgorot, doc.vat, locale) : '—'}
        </p>
      </div>

      {!asks && doc.openClaims.length > 0 && doc.exclVatAgorot != null ? (
        <fieldset>
          <legend className="text-sub font-medium text-fg-secondary">{t('creditDocument.fits')}</legend>
          <ul className="max-h-56 divide-y divide-line-rule overflow-y-auto">
            {doc.openClaims.map((c) => (
              <li key={c.claimId}>
                <label className="flex min-h-11 items-center gap-2 text-fg">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-primary"
                    checked={picked.has(c.claimId)}
                    disabled={busy}
                    onChange={() =>
                      setPicked((prev) => {
                        const next = new Set(prev);
                        if (!next.delete(c.claimId)) next.add(c.claimId);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1 truncate">
                    <bdi>{c.invoiceNumber ?? '—'}</bdi>
                  </span>
                  <span className="tabular-nums">{amountText(c.outstandingAgorot, 'excl', locale)}</span>
                </label>
              </li>
            ))}
          </ul>
          {proposed ? <p className="text-sub text-fg-secondary">{t(`allocation.basis.${doc.basis}`)}</p> : null}
        </fieldset>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {doc.state === 'copy' ? (
          <p className="text-fg-secondary">{t('creditDocument.copy')}</p>
        ) : doc.state === 'typed' || asks ? (
          <>
            <p className="text-fg-secondary">{t(asks ? 'creditDocument.maybe' : 'creditDocument.typed')}</p>
            <Button
              variant="secondary"
              className="max-md:min-h-11"
              disabled={busy}
              onClick={() => run(() => confirm.mutateAsync({ invoiceId: doc.invoiceId }), t('creditDocument.recorded'), doc.invoiceId)}
              data-testid="credit-document-confirm"
            >
              {t('creditDocument.confirm')}
            </Button>
            {asks ? (
              <Button variant="ghost" className="max-md:min-h-11" disabled={busy} onClick={() => setAnother(true)} data-testid="credit-document-another">
                {t('creditDocument.another')}
              </Button>
            ) : null}
          </>
        ) : doc.supplierId == null || doc.exclVatAgorot == null ? (
          <p className="text-fg-secondary">{t(doc.supplierId == null ? 'creditDocument.noSupplier' : 'creditDocument.noAmount')}</p>
        ) : (
          <span className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              className="max-md:min-h-11"
              disabled={busy}
              onClick={() =>
                run(
                  () => record.mutateAsync({ invoiceId: doc.invoiceId, claimIds: [...picked], expectedExclVatAgorot: doc.exclVatAgorot!, ...(another ? { another } : {}) }),
                  t('creditDocument.recorded'),
                  doc.invoiceId,
                )
              }
              data-testid="credit-document-approve"
            >
              {t('creditDocument.approve', { amount: ils(doc.exclVatAgorot) })}
            </Button>
            <span className="text-caption text-fg-tertiary">{t('creditForm.vat.excl')}</span>
          </span>
        )}
        <Button
          variant="ghost"
          className="max-md:min-h-11"
          disabled={busy}
          onClick={() => run(() => invoice.mutateAsync({ invoiceId: doc.invoiceId }), t('creditDocument.returned'))}
          data-testid="credit-document-invoice"
        >
          {t('creditDocument.isInvoice')}
        </Button>
        <Link href={`/dashboard/invoices/${doc.invoiceId}`} className="touch-target inline-flex items-center font-medium text-fg-link underline-offset-2 hover:underline">
          {t('creditDocument.open')}
        </Link>
      </div>
      {error ? (
        <p role="alert" className="text-fg">
          {error}
        </p>
      ) : null}
    </li>
  );
}
