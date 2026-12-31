'use client';

import type { RegisterRow, RowContext } from './model';

export interface SummaryProps {
  row: RegisterRow;
  ctx: RowContext;
  /** The invoice's page, with the way back to this list. */
  invoiceHref: string;
  /** The row has stood open for a moment: its details may be read (a held arrow only passes it). */
  read: boolean;
  /** The pane's title: where Enter puts the focus. The sheet focuses its own. */
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
}

/** At a desk: the summary beside the table. */
export function SummaryPane({ row }: SummaryProps) {
  return <section>{row.id}</section>;
}

/** On a phone: the same summary in a sheet; `summary` null keeps it closed. */
export function SummarySheet({ summary }: { summary: SummaryProps | null; onClose: () => void }) {
  return summary ? <section>{summary.row.id}</section> : null;
}
