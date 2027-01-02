import type { WhoDecidesRole, WhoDecidesRow } from '../../dashboard/approvals/who-decides';
import type { MessageKey } from '@/lib/i18n/translate';
import type { he } from '@/lib/i18n/messages/showcase/he';
import { dayMemo, invoiceAudits } from '../dashboard/invoices/_mock';

/** What closed the gap: a person's decision (the product's results), or the system. */
export type DemoResult = 'credit' | 'as_billed' | 'duplicate_held' | 'blocked' | 'auto';

export interface DemoDecision {
  /** ISO, relative to today. */
  at: string;
  /** The row of the table above the list that this gap falls in. */
  rule: WhoDecidesRow['id'];
  /** The role that decided, never a person's name (owner, 28.11.2026); null: the system. */
  by: WhoDecidesRole;
  what: MessageKey<typeof he> & `approvals.what.${string}`;
  note?: MessageKey<typeof he> & `approvals.note.${string}`;
  result: DemoResult;
  /** ₪ before VAT. */
  amountIls: number;
}

/**
 * "החלטות אחרונות", newest first. Each role is the one the table names for such a gap (locked to the engine by
 * `__tests__/approvals.test.ts`). The two gaps of invoices the demo shows take their ₪ from those invoices; the
 * others are of earlier invoices that no other page shows.
 */
export const recentDecisions = dayMemo((now): DemoDecision[] => {
  const at = (daysAgo: number, hour: number, minute: number): string => {
    const d = new Date(now);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  };
  const invoice = (n: string) => invoiceAudits().find((r) => r.invoiceNumber === n)!;
  const list: DemoDecision[] = [
    {
      // Still open on the invoices page ("לא לשלם עד החלטה"): the system blocked it, bookkeeping decides.
      at: at(0, 9, 35),
      rule: 'duplicate-invoice',
      by: null,
      what: 'approvals.what.duplicate',
      note: 'approvals.note.duplicate',
      result: 'blocked',
      amountIls: invoice('INV-4882').totalInvoiceIls,
    },
    { at: at(13, 14, 22), rule: 'duplicate-invoice', by: 'bookkeeper', what: 'approvals.what.duplicate', result: 'duplicate_held', amountIls: 1840 },
    {
      at: at(2, 11, 42),
      rule: 'large-invoice-without-po',
      by: 'owner',
      what: 'approvals.what.noOrder',
      note: 'approvals.note.emergency',
      result: 'as_billed',
      amountIls: 6420,
    },
    { at: at(1, 8, 15), rule: 'unordered-item-significant', by: 'owner', what: 'approvals.what.unordered', result: 'credit', amountIls: 240 },
    {
      at: at(4, 16, 8),
      rule: 'unordered-item-significant',
      by: 'owner',
      what: 'approvals.what.unordered',
      note: 'approvals.note.holiday',
      result: 'as_billed',
      amountIls: 180,
    },
    {
      // INV-7821's cherry tomatoes (+21%): a price rise that blocks payment.
      at: at(0, 9, 14),
      rule: 'severity-block',
      by: 'owner',
      what: 'approvals.what.priceRise',
      note: 'approvals.note.clarification',
      result: 'credit',
      amountIls: invoice('INV-7821').lines.find((l) => l.status === 'price_higher')!.variance,
    },
    { at: at(0, 7, 48), rule: 'fallback', by: 'manager', what: 'approvals.what.priceRise', result: 'as_billed', amountIls: 45 },
    { at: at(0, 9, 28), rule: 'minor-info', by: null, what: 'approvals.what.small', result: 'auto', amountIls: 8 },
  ];
  return list.sort((a, b) => b.at.localeCompare(a.at));
});
