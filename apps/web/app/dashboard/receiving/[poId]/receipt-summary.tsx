'use client';

import Link from 'next/link';
import { ArrowLeft, Check } from 'lucide-react';
import type { ReconciliationResult } from '@/app/showcase/receiver/_mock';
import { lineKey, type LineMark } from '@/app/showcase/receiver/_state';
import { ActionBar, PRIMARY_56 } from '@/app/showcase/receiver/_steps/ActionBar';
import { ItemName, useUnitLabel } from '@/app/showcase/receiver/_steps/english';
import { useDir, useLocale, useT } from '@/lib/i18n/client';
import { formatClock, formatDay } from '@/lib/components/money/format';
import { formatNumber } from '@/lib/i18n/format';
import { receiving } from '@/lib/i18n/messages/receiving';
import { receivingDelivery } from '@/lib/i18n/messages/receiving/delivery';
import { RECEIVING_PATH } from '@/lib/nav/deliveries';

/**
 * A receipt that is already closed (completed / partial) opens read-only —
 * never a fresh scan step that would invite a second invoice upload (RCV-02,
 * RCV-13). What was counted, line by line; the dock slip renders below it.
 */
export function ReceiptSummary({
  status,
  receivedAt,
  result,
  marks,
  closedUncounted = 0,
  listHref = RECEIVING_PATH,
  children,
}: {
  status: 'completed' | 'partial';
  /** Lines closed without a count (manager view only; 0 hides the note). */
  closedUncounted?: number;
  receivedAt: string | null;
  result: ReconciliationResult;
  marks: Record<string, LineMark>;
  /** Where "back to the deliveries" leads (lib/nav/deliveries). */
  listHref?: string;
  /** Under what was counted (the delivery note's number). */
  children?: React.ReactNode;
}) {
  const t = useT(receiving);
  const td = useT(receivingDelivery);
  const locale = useLocale();
  const dir = useDir();
  const unit = useUnitLabel();
  const qty = (q: number, u: string | null) => `${formatNumber(q, locale, { maximumFractionDigits: 3 })}${u ? ` ${unit(u)}` : ''}`;
  const time = receivedAt ? `${formatDay(receivedAt, locale)} · ${formatClock(receivedAt, locale)}` : null;

  return (
    <div dir={dir} className="mx-auto max-w-2xl" data-testid="receipt-summary">
      <div className="mb-4 flex items-start gap-3">
        <Check className="mt-0.5 h-7 w-7 shrink-0 text-ok" strokeWidth={3} aria-hidden="true" />
        <div>
          <h1 tabIndex={-1} data-step-heading="" className="text-2xl font-semibold text-ink outline-none">
            {td('delivery.summary.title')}
          </h1>
          <p className="text-base text-muted">
            {time ? td('delivery.summary.subtitle', { time }) : td('delivery.summary.subtitleNoTime')}
          </p>
          <p className="mt-1 text-base font-semibold text-ink" data-testid="receipt-summary-status">
            {td(`delivery.summary.${status}`)}
          </p>
        </div>
      </div>

      {closedUncounted > 0 ? (
        // T4: a fact to know, never an alarm.
        <p
          role="note"
          data-testid="receipt-closed-uncounted"
          className="mb-4 rounded-2xl border border-line bg-surface-2 px-4 py-3 text-base text-ink"
        >
          {td('delivery.summary.closedUncounted', { count: formatNumber(closedUncounted, locale) })}
        </p>
      ) : null}

      <ul className="mb-4 divide-y divide-line rounded-2xl border border-line bg-surface">
        {result.lines
          .filter((l) => l.poLineId !== null)
          .map((l) => {
            // Only a counted line has a received qty (an unresolved mark merely pre-fills the editor).
            const m = marks[lineKey(l)]?.touched ? marks[lineKey(l)] : undefined;
            const missing = m?.rejectReason === 'missing';
            return (
              <li key={lineKey(l)} className="flex items-start justify-between gap-3 px-4 py-3" data-testid="receipt-summary-line">
                <div className="min-w-0">
                  <ItemName he={l.productName} en={l.productNameEn} className="text-[17px] font-semibold text-ink" />
                  <p className="text-base text-muted">
                    {l.poQty !== null ? td('delivery.count.ordered', { qty: qty(l.poQty, l.poUnit) }) : null}
                  </p>
                </div>
                <p className="shrink-0 text-end text-xl font-semibold tabular-nums text-ink">
                  {missing ? (
                    td('delivery.count.missingTag')
                  ) : m ? (
                    td('delivery.count.received', { qty: qty(m.qtyReceived, l.poUnit) })
                  ) : (
                    // G-04 Q3: closed without a count — no quantity check on this line. Neutral, no ₪.
                    <span className="text-base font-medium text-muted" data-testid="summary-not-counted">
                      {td('delivery.count.heldNotCounted')}
                    </span>
                  )}
                  {m?.condition === 'damaged' ? <span className="block text-sm text-warn">{td('delivery.count.damagedTag')}</span> : null}
                  {m?.method === 'bulk_as_ordered' ? (
                    <span className="block text-sm font-normal text-muted" data-testid="summary-bulk-tag">
                      {td('delivery.count.bulkTag')}
                    </span>
                  ) : null}
                </p>
              </li>
            );
          })}
      </ul>

      {children}

      <ActionBar testId="summary-actions">
        <Link href={listHref} className={PRIMARY_56}>
          {t('steps.confirmed.backToInbox')}
          <ArrowLeft className="h-5 w-5 ltr:-scale-x-100" aria-hidden="true" />
        </Link>
      </ActionBar>
    </div>
  );
}
