import { buildExportCsv, deskCopy, exportTable, type ColumnDef } from '@/lib/components/table';
import { components } from '@/lib/i18n/messages/components';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { placeName, roleOfPlace, viewPlaces, type ViewParam } from '@/lib/invoices/places';
import { withWhom } from '@/lib/invoices/words';
import { ilDayAndMonth } from './month';
import { registerColumns, type ColumnId } from './columns';
import { gapParts, listTotals } from './gaps';
import type { RegisterRow, RowContext } from './model';

/**
 * INV-02 · the CSV of what the list shows: every row of the view after its filters (all pages),
 * the visible columns with their full heads, and a totals row with the sums of the table's foot
 * (what is still open of them only the screen says). A file goes on to others: a role is named in it,
 * also the viewer's own. Built on the shared export (`exportTable`, `buildExportCsv`). Pure: the
 * screen downloads it.
 */

export interface ListExportInput {
  /** The rows shown, on every page, in the list's order. */
  rows: readonly RegisterRow[];
  columns: readonly ColumnId[];
  ctx: RowContext;
  /** The month's name. */
  period: string;
  /** The place on screen, or null for the whole month. */
  view: ViewParam | null;
  /** The supplier and the search text in force. */
  filters: readonly string[];
  generatedAt: Date;
}

/**
 * Text as a spreadsheet should hold it: without the invisible direction marks of a rendered sentence
 * or of a pasted name. They go before the shared escaper reads a cell's first character, so that no
 * mark hides a formula from it.
 */
const plain = (text: string): string => text.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');

type Cells = ReturnType<typeof exportTable>['rows'][number];
const plainCells = (row: Cells): Cells =>
  Object.fromEntries(Object.entries(row).map(([id, value]) => [id, typeof value === 'string' ? plain(value) : value]));

/** Which invoices the file holds: "אצל הבעלים", also for the owner, "כל החודש". */
function scopeText(view: ViewParam | null, { viewer, locale }: RowContext): string {
  const t = createTranslator(locale, invoices);
  if (view === 'noAllocation') return t('register.tabs.noAllocation');
  const names = viewPlaces(view)?.map((id) => {
    const role = roleOfPlace(id);
    return role ? withWhom({ role, mine: false }, locale) : placeName(id, viewer, locale);
  });
  return names ? names.join(', ') : t('list.places.all');
}

export function listCsv({ rows, columns, ctx, period, view, filters, generatedAt }: ListExportInput): { filename: string; text: string } {
  const { locale } = ctx;
  const t = createTranslator(locale, invoices);
  const copy = deskCopy(locale);
  const totals = listTotals(rows);
  const defs: ColumnDef<RegisterRow>[] = registerColumns(ctx).filter((c) => (columns as readonly string[]).includes(c.id));

  // The gap column is before VAT. A gap on another basis (a possible duplicate, a VAT mismatch) gets
  // its own column, only when one of these rows has such a gap: as far as `gapParts` tells the bases
  // apart, no amount is dropped or mixed.
  const other = (basis: 'incl' | 'vat', header: string): ColumnDef<RegisterRow> => ({
    id: `gap-${basis}`,
    header,
    kind: 'money',
    exportValue: (r) => {
      const part = gapParts(r)?.[basis];
      return part ? Math.round(part) / 100 : '';
    },
  });
  if (columns.includes('gap')) {
    if (totals.gap.incl !== 0) defs.push(other('incl', t('list.csv.gapIncl')));
    if (totals.gap.vat !== 0) defs.push(other('vat', t('list.csv.gapVat')));
  }

  const out = exportTable(
    defs,
    rows,
    {
      label: t('list.foot.total', { count: totals.count }),
      columnId: 'total',
      ...(totals.totalAgorot != null ? { sumAgorot: totals.totalAgorot } : {}),
    },
    // An invoice whose total was not read: a word, never an empty cell and never 0.
    createTranslator(locale, components)('ds.money.unavailableShort'),
  );
  const totalsRow = { ...out.totals };
  if (columns.includes('gap')) {
    if (totals.gap.excl !== 0) totalsRow.gap = Math.round(totals.gap.excl) / 100;
    if (totals.gap.incl !== 0) totalsRow['gap-incl'] = Math.round(totals.gap.incl) / 100;
    if (totals.gap.vat !== 0) totalsRow['gap-vat'] = Math.round(totals.gap.vat) / 100;
  }

  const { ym, day } = ilDayAndMonth(generatedAt);
  const stamp = [String(day).padStart(2, '0'), String((ym % 12) + 1).padStart(2, '0'), Math.floor(ym / 12)].join('-');
  const text = buildExportCsv(
    {
      title: t('register.caption'),
      period: plain(period),
      scope: plain(scopeText(view, ctx)),
      filters: filters.length > 0 ? plain(filters.join(' · ')) : copy.exportMeta.none,
      generatedAt,
    },
    copy.exportMeta,
    out.columns,
    out.rows.map(plainCells),
    plainCells(totalsRow),
  );
  return { filename: `invoice-register-${stamp}.csv`, text };
}
