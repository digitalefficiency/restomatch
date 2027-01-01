'use client';

import { useRouter } from 'next/navigation';
import { DataTable } from '@/lib/components/table';
import { useMediaQuery } from '@/lib/components/desk/useMediaQuery';
import { useLocale, useT } from '@/lib/i18n/client';
import { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import { formatIls } from '@/lib/money';
import { vendorColumns, type VendorRow } from './vendor-columns';

export type { VendorRow } from './vendor-columns';

export interface VendorTotals {
  monthSpendAgorot: number;
  leakAgorot: number;
  openAgorot: number;
}

/**
 * W2-11 · the owner's vendor table: ספק · רכש החודש · דליפה (90 יום, desc by
 * default) · פתוח לדרישה · משלוח הבא · תנאי תשלום. One server query
 * (`suppliers.table`); the totals row is the server Σ of the leak column, and
 * the summary line names all three totals. Over-contract ₪ joins with W2-12.
 */
export function VendorTable({ rows, totals }: { rows: VendorRow[]; totals: VendorTotals }) {
  const t = useT(suppliersNs);
  const locale = useLocale();
  const router = useRouter();
  // The width at which the shared table turns into cards.
  const phone = useMediaQuery('(max-width: 767px)');

  return (
    <div className="space-y-3" data-testid="vendor-table">
      <p className="text-sm text-muted tabular-nums" data-testid="vendor-table-summary">
        {t('table.summary', {
          spend: formatIls(totals.monthSpendAgorot / 100, { locale }),
          leak: formatIls(totals.leakAgorot / 100, { locale }),
          open: formatIls(totals.openAgorot / 100, { locale }),
        })}
      </p>
      <DataTable<VendorRow>
        id="suppliers-table"
        caption={t('table.caption')}
        rows={rows}
        columns={vendorColumns(t, locale, phone)}
        rowKey={(r) => r.supplierId}
        defaultSort={{ id: 'leak', desc: true }}
        totals={{ columnId: 'leak', count: rows.length, sumAgorot: totals.leakAgorot }}
        onOpen={(r) => router.push(`/dashboard/suppliers/${r.supplierId}`)}
      />
    </div>
  );
}
