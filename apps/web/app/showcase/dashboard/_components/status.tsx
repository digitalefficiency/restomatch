'use client';

import { StatusDot } from '@/lib/components/feedback/StatusChip';
import type { PillTone } from '@/lib/components/tone';
import { useT } from '@/lib/i18n/client';
import { showcase } from '@/lib/i18n/messages/showcase';
import type { InvoiceAuditStatus, LineComparisonStatus } from '../invoices/_mock';

/**
 * The demo's statuses as the product draws them (DS3 SPEC §2): a dot and a word in ink. Red only
 * for what blocks a payment, amber for what waits for handling, grey for everything else.
 */
const INVOICE_DOT: Record<InvoiceAuditStatus, PillTone> = {
  clean: 'neutral',
  minor: 'neutral',
  major: 'warn',
  blocked: 'leak',
};

export function Status({ dot, children }: { dot: PillTone; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-body-sm text-fg">
      <StatusDot tone={dot} />
      {children}
    </span>
  );
}

export function InvoiceStatus({ status }: { status: InvoiceAuditStatus }) {
  const t = useT(showcase);
  return <Status dot={INVOICE_DOT[status]}>{t(`invoiceStatus.${status}`)}</Status>;
}

const LINE_LABEL = {
  matched: 'lineStatus.matched',
  qty_short: 'lineStatus.qtyShort',
  qty_over: 'lineStatus.qtyOver',
  price_higher: 'lineStatus.priceHigher',
  price_lower: 'lineStatus.priceLower',
  unordered: 'lineStatus.unordered',
  missing_from_invoice: 'lineStatus.missing',
} as const satisfies Record<LineComparisonStatus, string>;

export function LineStatus({ status }: { status: LineComparisonStatus }) {
  const t = useT(showcase);
  return <Status dot={status === 'matched' ? 'neutral' : 'warn'}>{t(LINE_LABEL[status])}</Status>;
}

/** "פער אחד" / "4 פערים". */
export function useGapCount(): (count: number) => string {
  const t = useT(showcase);
  return (count) => (count === 1 ? t('common.varianceOne') : t('common.varianceMany', { count }));
}

/** MetricTile aligns its figure to the right in both languages; in English the demo keeps it under its label. */
export const TILE = 'ltr:[&_[data-num]]:text-left';
