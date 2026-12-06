import Link from 'next/link';
import { cn } from '@/lib/components';
import { originalProps } from '@/lib/i18n/original';
import type { PayRunRow } from './model';
import type { DueText } from './text';

/** The invoice number, LTR-isolated, linking to the invoice screen (kept: "the link from a row to the invoice screen"). */
export function InvoiceNumber({ row, className }: { row: PayRunRow; className?: string }) {
  return (
    <Link href={`/dashboard/invoices/${row.invoiceId}`} className={cn('text-fg-secondary underline-offset-2 hover:text-fg hover:underline', className)}>
      <bdi dir="ltr" className="num">
        {row.invoiceNumber ?? '—'}
      </bdi>
    </Link>
  );
}

/** The supplier's name in the viewer's language, isolated (a Latin name keeps its own direction), marked as Hebrew when it is. */
export function SupplierName({ name, className }: { name: string; className?: string }) {
  return (
    <bdi className={cn('min-w-0 truncate', className)} {...originalProps(name)}>
      {name}
    </bdi>
  );
}

/**
 * The due date as plain text with its quiet remainder (SPEC §2.3: never a coloured chip), its
 * notices as quiet words, and today's link "אין תנאי תשלום · הגדירו" when there is no due date.
 */
export function DueCell({
  due,
  row,
  unknownLabel,
}: {
  due: DueText;
  row: PayRunRow;
  unknownLabel: string;
}) {
  return (
    <span className="block min-w-0">
      {due.date ? (
        <span>
          <bdi dir="ltr" className="num whitespace-nowrap">
            {due.date}
          </bdi>
          {due.rest ? <span className="text-caption text-fg-tertiary"> · {due.rest}</span> : null}
        </span>
      ) : row.supplierKey ? (
        // An inline link (not a flex item): it keeps the text's own line box.
        <Link href={`/dashboard/suppliers/${row.supplierKey}`} className="text-fg-secondary underline hover:text-fg">
          {unknownLabel}
        </Link>
      ) : (
        <span className="text-fg-secondary">{unknownLabel}</span>
      )}
      {due.notices.map((n) => (
        <span key={n} className="block text-caption text-fg-tertiary" data-testid="payrun-due-notice">
          {n}
        </span>
      ))}
    </span>
  );
}
