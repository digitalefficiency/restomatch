import { normalizeHe } from '@/lib/components/palette/normalizeHe';
import { intlLocaleOf, type Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import type { RegisterRow } from './model';

/**
 * INV-02 · the free search, the supplier filter and the line that counts what is shown (SPEC §3.5).
 * The month arrives whole, so both filter in the browser. Pure.
 */

/** The filter's value for invoices whose supplier was not identified. */
export const NO_SUPPLIER = 'none';

export interface SupplierOption {
  id: string;
  /** Null for `NO_SUPPLIER`: the screen writes "ספק לא זוהה". */
  name: string | null;
}

export interface ListFilter {
  query: string;
  /** A `SupplierOption` id, or null for all of them. */
  supplier: string | null;
}

type SupplierFields = Pick<RegisterRow, 'supplierId' | 'supplierName'>;

/** The filter's value for a row: its supplier, its name when the server sent no id, else `NO_SUPPLIER`. */
export function supplierKey(row: SupplierFields): string {
  return row.supplierId ?? (row.supplierName ? `name:${row.supplierName}` : NO_SUPPLIER);
}

/** The suppliers of these rows by name, "ספק לא זוהה" last. */
export function supplierOptions(rows: readonly SupplierFields[], locale: Locale): SupplierOption[] {
  const byId = new Map<string, string | null>();
  for (const row of rows) {
    const id = supplierKey(row);
    if (!byId.has(id)) byId.set(id, id === NO_SUPPLIER ? null : (row.supplierName ?? null));
  }
  const collator = new Intl.Collator(intlLocaleOf(locale), { numeric: true });
  return [...byId]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => Number(a.id === NO_SUPPLIER) - Number(b.id === NO_SUPPLIER) || collator.compare(a.name ?? '', b.name ?? ''));
}

const folded = (text: string | null | undefined): string => normalizeHe(text ?? '');
/** Invoice numbers are typed with and without their dash: "SH-24121", "sh24121". */
const joined = (text: string): string => text.replace(/ /g, '');

/** Does the row's supplier or number hold what was typed? A query of spaces or quotes alone is none. */
export function matchesQuery(row: Pick<RegisterRow, 'supplierName' | 'invoiceNumber'>, query: string): boolean {
  const q = folded(query);
  if (q === '') return true;
  const number = folded(row.invoiceNumber);
  return folded(row.supplierName).includes(q) || number.includes(q) || (joined(q) !== '' && joined(number).includes(joined(q)));
}

export function isFiltering(filter: ListFilter): boolean {
  return filter.supplier != null || folded(filter.query) !== '';
}

/** The rows that match, in the order they came. */
export function filterRows(rows: readonly RegisterRow[], filter: ListFilter): RegisterRow[] {
  return rows.filter((r) => (filter.supplier == null || supplierKey(r) === filter.supplier) && matchesQuery(r, filter.query));
}

export interface CountLineInput {
  /** The rows of the view after the search and the supplier filter. */
  shown: number;
  /** The invoices of the month. */
  total: number;
  /** Nothing narrows the month: no place, no search, no supplier. */
  whole: boolean;
  /** How many of `shown` a phone draws before "הציגו את כל N"; null when it draws them all. */
  phoneRows?: number | null;
}

/**
 * "כל 37 החשבוניות של החודש" · "מוצגות 4 מתוך 37" · on a phone "מוצגות 8 מתוך 12 שמתאימות"; null in a
 * month with no invoice, where there is nothing to count.
 */
export function countLine({ shown, total, whole, phoneRows = null }: CountLineInput, locale: Locale): string | null {
  if (total === 0) return null;
  const t = createTranslator(locale, invoices);
  if (phoneRows != null && phoneRows < shown) {
    return t(whole ? 'list.count.some' : 'list.count.someMatching', { count: phoneRows, total: shown });
  }
  return whole ? t('list.count.all', { count: total }) : t('list.count.some', { count: shown, total });
}
