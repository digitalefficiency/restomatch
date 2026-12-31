import type { Locale } from '@/lib/i18n/config';
import { formatDate } from '@/lib/i18n/format';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import type { StatusTone } from '@/lib/components/feedback';
import type { ColumnDef } from '@/lib/components/table';
import { ddmmyyyy as dayText, stateKey } from '@/lib/invoices/state';
import { gapParts, knownTotal } from './gaps';
import type { RegisterRow, RowContext } from './model';
import { whoText } from './row-words';

export type InvoiceStateKey =
  | 'included'
  | 'in_ocr'
  | 'awaiting_count'
  | 'awaiting_link'
  | 'clean'
  | 'flagged_open'
  | 'claim_open'
  | 'held_duplicate'
  | 'approved'
  | 'paid';

/**
 * Emphasis tiers (AGENTS.md) as the invoice screen draws them. Kept for `[invoiceId]/cockpit.tsx`
 * (seam S5, with `ddmmyyyy` and `InvoiceStateKey`) until INV-01, which reads `lib/invoices/state.ts`,
 * is merged. The list draws a state only through `stateLook()`.
 */
export const STATE_TONE: Record<InvoiceStateKey, { tone: StatusTone; emphasis: 'bold' | 'subtle' }> = {
  flagged_open: { tone: 'warn', emphasis: 'bold' },
  held_duplicate: { tone: 'danger', emphasis: 'bold' },
  claim_open: { tone: 'gold', emphasis: 'subtle' },
  clean: { tone: 'success', emphasis: 'subtle' },
  approved: { tone: 'success', emphasis: 'subtle' },
  // G-09: one page of an invoice counted at its carrier — calm, never an alarm (T4)
  included: { tone: 'neutral', emphasis: 'subtle' },
  paid: { tone: 'success', emphasis: 'subtle' },
  awaiting_link: { tone: 'neutral', emphasis: 'subtle' },
  awaiting_count: { tone: 'neutral', emphasis: 'subtle' },
  in_ocr: { tone: 'neutral', emphasis: 'subtle' },
};

/** dd.MM.yyyy in both locales (owner spec). */
export function ddmmyyyy(value: string | Date, locale: Locale): string {
  return formatDate(value, locale, { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '.');
}

/** The columns of the table, in its order (SPEC §3.6). */
export const COLUMN_IDS = ['supplier', 'number', 'date', 'total', 'due', 'status', 'who', 'gap'] as const;
export type ColumnId = (typeof COLUMN_IDS)[number];

/** Never hidden: the row's name, and with whom its gap is. */
const ALWAYS: readonly ColumnId[] = ['supplier', 'who'];

/** The columns to draw for `?cols=` (null: all of them), always in the table's order. */
export function columnsShown(cols: readonly string[] | null): ColumnId[] {
  return cols == null ? [...COLUMN_IDS] : COLUMN_IDS.filter((id) => ALWAYS.includes(id) || cols.includes(id));
}

/** The words over the columns: the bookkeeper's dense table says the ₪ in them, and beside an open summary one is short. */
export function columnHeads(
  { figuresOnly, summaryOpen }: { figuresOnly: boolean; summaryOpen: boolean },
  locale: Locale,
): Record<ColumnId, string> {
  const t = createTranslator(locale, invoices);
  return {
    supplier: t('register.col.supplier'),
    number: t('register.col.number'),
    date: t('register.col.date'),
    total: t(figuresOnly ? 'list.table.totalFigures' : 'register.col.total'),
    due: t('register.col.due'),
    status: t('register.col.status'),
    who: t(summaryOpen ? 'list.table.whoShort' : 'list.table.who'),
    gap: t(figuresOnly ? 'list.table.gapFigures' : 'register.col.gap'),
  };
}

const shekels = (agorot: number): number => Math.round(agorot) / 100;

/**
 * The columns as the menu and the export read them (the table draws its own cells). Money is
 * integer agorot with two decimals; a row with no gap has an empty cell in the export, never 0.
 */
export function registerColumns(ctx: RowContext): ColumnDef<RegisterRow>[] {
  const { locale, timeZone } = ctx;
  const t = createTranslator(locale, invoices);
  const heads = columnHeads({ figuresOnly: false, summaryOpen: false }, locale);
  const defs: Record<ColumnId, Omit<ColumnDef<RegisterRow>, 'id' | 'header'>> = {
    supplier: { identity: true, value: (r) => r.supplierName ?? t('needsLines.noSupplier') },
    number: { value: (r) => r.invoiceNumber ?? '' },
    date: {
      kind: 'date',
      value: (r) => (r.invoiceDate ? new Date(r.invoiceDate).getTime() : null),
      exportValue: (r) => dayText(r.invoiceDate, locale, timeZone),
    },
    // No export value of its own: the shared export writes a word for a total that is not known.
    total: { kind: 'money', decimals: 2, value: knownTotal },
    due: {
      kind: 'date',
      value: (r) => (r.payBy ? Date.parse(r.payBy.date) : null),
      exportValue: (r) => (r.payBy ? r.payBy.date.split('-').reverse().join('.') : ''),
    },
    status: { kind: 'status', value: (r) => t(stateKey(r.state)) },
    who: { hideable: false, value: (r) => whoText(r, ctx) },
    gap: {
      kind: 'money',
      decimals: 2,
      // Before VAT, as the head says; a part on another basis has its own words in the cell.
      value: (r) => gapParts(r)?.excl || null,
      exportValue: (r) => {
        const gap = gapParts(r)?.excl;
        return gap ? shekels(gap) : '';
      },
    },
  };
  return COLUMN_IDS.map((id) => ({ id, header: heads[id], ...defs[id] }));
}
