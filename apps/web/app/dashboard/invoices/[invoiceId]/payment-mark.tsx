'use client';

import { useRouter } from 'next/navigation';
import { Button } from '@/lib/components';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { payRun } from '@/lib/i18n/messages/payRun';
import type { InvoiceDetail } from '@/lib/invoices/types';
import { formatIls } from '@/lib/money';
import { PaidNotes } from '../../approvals/pay-run/comes-off';
import { useMarkPaid } from '../../approvals/pay-run/mark-paid';

/**
 * The payment of this one invoice: when it was paid, how and with what reference, and its undo; or,
 * while it is payable, the pay run's own "סמנו כשולמה" (the same dialog, the same rules). Who may not
 * mark it reads so here, before any press. Nothing at all while marking is off.
 */
export function PaymentMark({ detail: d }: { detail: Pick<InvoiceDetail, 'id' | 'invoiceNumber' | 'paymentRecord' | 'totalInclVatAgorot'> }) {
  const t = useT(payRun);
  const locale = useLocale();
  const router = useRouter();
  const { openMark, openUndo, dialogs } = useMarkPaid(() => router.refresh());
  const { paid, mark } = d.paymentRecord!;
  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  return (
    <div data-testid="invoice-payment-mark" className="space-y-2">
      {paid ? (
        <p data-testid="invoice-paid" className="text-body text-ink">
          {paid.on ? t('invoice.paidOn', { date: formatDate(paid.on, locale) }, { raw: ['date'] }) : t('invoice.unknownDay')}
          {paid.method ? ` · ${t(`batch.methods.${paid.method}`)}` : null}
          {paid.reference ? (
            <>
              {` · ${t('invoice.reference')} `}
              <bdi className="num">{paid.reference}</bdi>
            </>
          ) : null}
        </p>
      ) : null}
      {paid?.agorot != null ? (
        <p data-testid="invoice-paid-amount" data-agorot={paid.agorot} className="text-body-sm text-ink">
          {t('invoice.paid', { amount: ils(paid.agorot) })}
        </p>
      ) : null}
      {paid && paid.cameOff.length > 0 ? (
        <div data-testid="invoice-came-off">
          <p className="text-sub text-muted">{t('invoice.off')}</p>
          <ul className="text-body-sm text-ink">
            {paid.cameOff.map((o, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-x-3">
                <span>
                  {o.kind === 'credit' || !o.waitsForDocument ? t('batch.off.credit', { number: o.number ?? t('batch.off.noNumber') }) : t('batch.off.gap', { number: o.number ?? t('batch.off.noNumber') })}
                  {o.waitsForDocument ? <span className="text-muted">{` · ${t('invoice.waits')}`}</span> : null}
                </span>
                <bdi className="num">{ils(o.agorot)}</bdi>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {paid?.canUndo ? (
        <Button variant="tertiary" size="sm" onClick={() => openUndo([d.id])} data-testid="invoice-unmark">
          {t('invoice.undo')}
        </Button>
      ) : null}
      {mark?.canMark ? (
        <Button
          variant="secondary"
          size="sm"
          data-testid="invoice-mark"
          onClick={() =>
            openMark([{ invoiceId: d.id, invoiceNumber: d.invoiceNumber, invoiceStatus: mark.expectedStatus, agorot: d.totalInclVatAgorot ?? 0, creditOpen: mark.creditOpen }])
          }
        >
          {t('invoice.mark')}
        </Button>
      ) : mark ? (
        <p data-testid="invoice-mark-why" className="text-sub text-muted">
          {mark.noAmount ? t('invoice.noAmount') : t('invoice.ownerOnly')}
        </p>
      ) : null}
      <PaidNotes />
      {dialogs}
    </div>
  );
}
