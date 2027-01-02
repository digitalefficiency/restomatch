'use client';

import { AlertTriangle, Clock } from 'lucide-react';
import { useLocale } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { formatNumber } from '@/lib/i18n/format';
import { formatIls } from '@/lib/money';
import { cn } from '../cn';
import { splitMoney } from '../money/format';
import { NUM_ALIGN, isCellState, moneyHeader } from './align';
import { deskCopy } from './copy';
import type { CellState, ColumnDef } from './types';

/**
 * Number and money cells. Their side is `NUM_ALIGN` (align.ts). ₪ sits in the
 * column header ("סכום (₪)"), each column has one fixed precision, and the
 * exact ₪ (via `formatIls`) is in the `title` (B3d). The cell keeps the
 * page's direction, so a Hebrew screen reader reads it naturally.
 */

export { NUM_ALIGN, isCellState, moneyHeader };

/** Fixed-decimal figure for a ₪ column whose ₪ is in the header. */
export function formatMoneyFigure(agorot: number, decimals: number, locale: Locale): string {
  return formatNumber(agorot / 100, locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function CellStateView({ state, onRetry }: { state: CellState; onRetry?: () => void }) {
  const copy = deskCopy(useLocale());
  if (state === 'na') return <span className="sr-only">{copy.na}</span>;
  if (state === 'pending')
    return (
      <span className="inline-flex items-center gap-1 text-muted">
        <Clock aria-hidden className="h-3.5 w-3.5" />
        {copy.pending}
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 text-warn">
      <AlertTriangle aria-hidden className="h-3.5 w-3.5" />
      {onRetry ? (
        <button type="button" onClick={onRetry} className="underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info">
          {copy.unavailable} · {copy.retry}
        </button>
      ) : (
        copy.unavailable
      )}
    </span>
  );
}

export interface NumCellProps {
  /** Integer agorot for money; a plain number otherwise. `null` → the `state` (default `na`). */
  value: number | null | undefined;
  kind?: 'money' | 'number';
  decimals?: number;
  state?: CellState;
  className?: string;
  onRetry?: () => void;
}

/** Inner content of a numeric cell (use inside any `<td>`/`<span>` that carries NUM_ALIGN). */
export function NumValue({ value, kind = 'money', decimals, state, onRetry }: Omit<NumCellProps, 'className'>) {
  const locale = useLocale();
  if (value == null) return <CellStateView state={state ?? 'na'} onRetry={onRetry} />;
  if (kind === 'money') {
    const d = decimals ?? 2;
    // DS3 (SPEC §3, kit "טבלה"): the agorot are quiet. Same text, cut — never rebuilt.
    const parts = splitMoney(formatMoneyFigure(value, d, locale), d);
    return (
      <span title={formatIls(value / 100, { maximumFractionDigits: 2, locale })}>
        {parts.map((p, i) =>
          p.kind === 'dec' ? (
            <span key={i} data-money="dec" className="text-fg-tertiary">
              {p.text}
            </span>
          ) : (
            p.text
          ),
        )}
      </span>
    );
  }
  const d = decimals ?? 0;
  return <span>{formatNumber(value, locale, { minimumFractionDigits: d, maximumFractionDigits: d })}</span>;
}

export function NumCell({ className, ...props }: NumCellProps) {
  return (
    <td className={cn(NUM_ALIGN, 'whitespace-nowrap px-[var(--cell-px,16px)]', className)}>
      <NumValue {...props} />
    </td>
  );
}

/**
 * A column's value where it stands beside its name (a phone's card, the line under a row's name): the ₪ is with the digits,
 * because there is no header to carry it. `null` when the row has nothing to say there.
 */
export function namedValue<Row>(c: ColumnDef<Row>, row: Row, locale: Locale): React.ReactNode {
  const written = (c.mobileCell ?? c.cell)?.(row);
  const v = written === undefined ? c.value?.(row) : written;
  if (v == null || v === false || v === '' || v === 'na') return null;
  if (isCellState(v)) return <CellStateView state={v} />;
  if (written !== undefined || typeof v !== 'number') return v;
  if (c.kind === 'money') return <bdi>{formatIls(v / 100, { maximumFractionDigits: c.decimals ?? 2, locale })}</bdi>;
  return <NumValue value={v} kind="number" decimals={c.decimals} />;
}
