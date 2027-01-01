'use client';

import { Check } from 'lucide-react';
import { StatusChip, StatusDot } from '@/lib/components/feedback';
import { Money } from '@/lib/components/money';
import type { Locale } from '@/lib/i18n/config';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import type { InvoiceDetail } from '@/lib/invoices/types';
import { basisText } from '@/lib/invoices/words';
import { PaymentMark } from './payment-mark';
import { paymentWords, type HeaderFacts } from './screen-model';

/**
 * INV-01 · the payment block, "התשלום" (SPEC §4.6), from `invoices.detail.payment`, `.allocation` and
 * `.payBy` (INV-00, the pay run's own terms): held or payable with the reason, the due date, before VAT,
 * VAT and including VAT, the check of the lines with no percentage, the allocation line, today's
 * held-reasons and VAT notes (their test ids kept), marking this invoice as paid or when it was
 * (`payment-mark.tsx`) and, last, the one named wrapper that holds the
 * allocation field's single mount (`allocation-field.tsx`, pull request 341; this package adds none).
 *
 * Drawn wherever today's notes were drawn: in the reading correction too, and for an invoice with no
 * lines or no match (then only what is known: no ₪0, no line about a check that never ran).
 */
export function PaymentBlock({
  detail: d,
  payBy,
  fieldMounted,
  releases = false,
  notes,
  field,
  showMoney,
  locale,
}: {
  detail: Pick<
    InvoiceDetail,
    'id' | 'invoiceNumber' | 'payment' | 'paymentRecord' | 'allocation' | 'reconciliation' | 'queueOpenCount' | 'consolidated' | 'totalExclVatAgorot' | 'vatAgorot' | 'totalInclVatAgorot'
  > & Partial<Pick<InvoiceDetail, 'confirmedCopy' | 'notPurchase' | 'creditNote'>>;
  payBy: HeaderFacts['payBy'];
  /** The allocation field is mounted in `field` (the feature `vatAtRisk`, a finance role): it says the number and its state. */
  fieldMounted: boolean;
  /** Consolidated invoices are released for payment here (the feature `consolidatedMatch`). */
  releases?: boolean;
  /** Today's held-reasons note and VAT note, built on the server (their test ids kept). */
  notes: React.ReactNode;
  /** The named wrapper with the allocation field's one mount. */
  field: React.ReactNode;
  showMoney: boolean;
  locale: Locale;
}) {
  const t = useT(invoices);
  const words = paymentWords(d, { fieldMounted, locale, releases });
  const sums: Array<{ key: string; label: string; value: React.ReactNode; total?: boolean }> = [];
  if (payBy) {
    // The date alone: its remainder ("נותרו N ימים") is the header's, said once.
    sums.push({
      key: 'pay-by',
      label: t('screen.header.facts.payBy'),
      value: (
        <bdi dir="ltr" className="num">
          {payBy.date}
        </bdi>
      ),
    });
  }
  if (showMoney) {
    if (d.totalExclVatAgorot != null) sums.push({ key: 'excl', label: basisText('excl', locale), value: <Money agorot={d.totalExclVatAgorot} context="line" /> });
    if (d.vatAgorot != null) sums.push({ key: 'vat', label: basisText('vat', locale), value: <Money agorot={d.vatAgorot} context="line" /> });
    if (d.totalInclVatAgorot != null)
      sums.push({ key: 'incl', label: basisText('incl', locale), value: <Money agorot={d.totalInclVatAgorot} context="line" />, total: true });
  }

  // AU-10: a copy is never paid: its page has nothing to say about a payment.
  if (d.confirmedCopy || d.creditNote) return null;
  // Nor is a delivery note, a quote or a receipt: only why it is held is said.
  if (d.notPurchase) return <>{notes}</>;

  return (
    <section aria-labelledby="invoice-payment-title" data-testid="invoice-payment" className="space-y-2.5 rounded-card border border-line-rule bg-surface px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <h2 id="invoice-payment-title" className="text-title-sm text-ink">
          {t('screen.payment.title')}
        </h2>
        {words.status ? (
          words.status.pill ? (
            <span data-testid="invoice-payment-status" data-status={words.status.key} className="inline-flex">
              <StatusChip tone="neutral" emphasis="subtle" label={words.status.text} />
            </span>
          ) : (
            <span data-testid="invoice-payment-status" data-status={words.status.key} className="text-body-sm text-muted">
              {words.status.text}
            </span>
          )
        ) : null}
      </div>
      {d.paymentRecord && showMoney ? <PaymentMark detail={d} /> : null}
      {words.line ? (
        <p data-testid="invoice-payment-line" className="text-sub text-muted">
          {words.line}
        </p>
      ) : null}
      {sums.length > 0 ? (
        <dl data-testid="invoice-payment-sums" className="flex flex-wrap gap-x-7 gap-y-1.5 border-t border-line-rule pt-2.5">
          {sums.map((s) => (
            <div key={s.key} className="grid">
              <dt className="text-caption text-muted">{s.label}</dt>
              <dd className={s.total ? 'whitespace-nowrap text-body font-semibold text-ink' : 'whitespace-nowrap text-body font-medium text-ink'}>{s.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {words.checks.length > 0 ? (
        <ul data-testid="invoice-payment-checks" className="grid gap-0.5 text-sub text-muted">
          {words.checks.map((c) => (
            <li key={c.key} data-check={c.key} data-ok={c.ok ? 'true' : 'false'} className="flex items-start gap-1.5">
              {c.ok ? (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden="true" />
              ) : (
                // A failed check or a missing number waits for an action: an amber dot (SPEC §2.3), the words in ink.
                <span className="flex h-5 w-3.5 shrink-0 items-center justify-center">
                  <StatusDot tone="warn" />
                </span>
              )}
              <span className={c.ok ? undefined : 'text-ink'}>{c.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {notes}
      {field}
    </section>
  );
}
