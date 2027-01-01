'use client';

import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { cn } from '@/lib/components/cn';
import { rowSub } from './desk-text';
import { Template } from './rich-message';

/**
 * A row's second line, of an open gap and of a decided one. It is never cut: of "GD-24107" a cut line kept "07…", which
 * reads as another number. A line longer than its column wraps: after the basis it starts with, or between words, and
 * never inside a number that the column can hold.
 */
export function RowSub({ row, className }: { row: Parameters<typeof rowSub>[2]; className: string }) {
  const t = useT(approvals);
  const locale = useLocale();
  const { basis, supplier, number } = rowSub(t, locale, row);
  const name = number ? (
    <Template
      text={t('desk.row.sub')}
      values={{ supplier: <bdi>{supplier}</bdi>, number: <bdi className="inline-block max-w-full [overflow-wrap:anywhere]">{number}</bdi> }}
    />
  ) : (
    <bdi>{supplier}</bdi>
  );
  return (
    <span data-testid="row-sub" className={cn('block text-row-sub', className)}>
      {basis ? (
        <Template
          text={t(basis === 'vat' ? 'desk.row.subVat' : 'desk.row.subInclVat')}
          values={{ name: <span className="inline-block max-w-full">{name}</span> }}
        />
      ) : (
        name
      )}
    </span>
  );
}
