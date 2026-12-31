'use client';

import { ChevronDown } from 'lucide-react';
import { Button, Icon, Select } from '@/lib/components';
import { ColumnsMenu, DensityMenu, ExportMenu, type ColumnDef, type Density } from '@/lib/components/table';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { originalProps } from '@/lib/i18n/original';
import type { ViewParam } from '@/lib/invoices/places';
import type { ColumnId } from './columns';
import type { SupplierOption } from './filter';
import type { RegisterRow } from './model';
import { MoreListsGroup, offersMoreLists, type MoreLists } from './other-views';

export interface ListBarProps {
  /**
   * The line that counts what is shown, at a desk and on a phone (first eight rows). Null in a month
   * with no invoice: then the bar holds no menu and no supplier filter either.
   */
  count: { desk: string | null; phone: string | null };
  view: ViewParam | null;
  onView: (view: ViewParam | null) => void;
  more: MoreLists;
  /** A summary stands beside the table and takes its room: the three menus are not drawn. */
  summaryOpen: boolean;
  columns: ColumnDef<RegisterRow>[];
  columnsShown: readonly ColumnId[];
  onColumns: (ids: string[]) => void;
  density: Density;
  onDensity: (density: Density) => void;
  onExport: () => void;
  suppliers: readonly SupplierOption[];
  supplier: SupplierOption | null;
  onSupplier: (supplier: SupplierOption | null) => void;
}

/** The shared menus as plain words: no edge and no ground at rest. Their hover ground, words and roles stay theirs. */
const QUIET_MENUS =
  'flex items-center gap-0.5 [&>div>button]:border-transparent [&>div>button]:bg-transparent [&>div>button]:px-2 [&>div>button]:text-sub [&>div>button]:text-fg-secondary';

/** What is shown, the lists that are not a place, the table's menus and the supplier filter. */
export function ListBar({
  count,
  view,
  onView,
  more,
  summaryOpen,
  columns,
  columnsShown,
  onColumns,
  density,
  onDensity,
  onExport,
  suppliers,
  supplier,
  onSupplier,
}: ListBarProps) {
  const t = useT(invoices);
  const hasInvoices = count.desk != null;
  const unplaced = view === 'noAllocation';
  const lists = offersMoreLists({ more, view });
  if (!hasInvoices && !unplaced && !lists) return null;

  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 max-lg:gap-y-0">
      {/* Paper has the rows of a desk, also in the phone's form. */}
      {count.desk != null ? (
        <span data-testid="register-count" className="num text-sub text-fg-secondary max-lg:hidden print:inline">
          {count.desk}
        </span>
      ) : null}
      {count.phone != null ? (
        <span data-testid="register-count" className="num min-w-0 flex-1 text-sub text-fg-secondary lg:hidden print:hidden">
          {count.phone}
        </span>
      ) : null}

      {/* An old address with no card of its own: its name, and the way back. */}
      {unplaced ? (
        <div className="flex flex-wrap items-center gap-x-1 max-lg:order-last max-lg:basis-full">
          <span className="text-sub font-medium text-fg">{t('register.tabs.noAllocation')}</span>
          <Button variant="tertiary" size="sm" data-fk="clear-view" className="max-lg:min-h-11 print:hidden" onClick={() => onView(null)}>
            {t('list.actions.wholeMonth')}
          </Button>
        </div>
      ) : null}

      {lists && (hasInvoices || unplaced) ? (
        <span aria-hidden="true" className="me-1 h-4 border-s border-line-rule max-lg:hidden print:hidden" />
      ) : null}
      <MoreListsGroup more={more} view={view} onView={onView} />

      {hasInvoices ? (
        <div className="ms-auto flex items-center gap-3">
          {summaryOpen ? null : (
            // A tablet has the rows of a phone, with no columns to choose and no density: the file is left.
            <div className="flex items-center gap-0.5 max-md:hidden print:hidden">
              <div className={`${QUIET_MENUS} max-lg:hidden`}>
                <ColumnsMenu columns={columns} visible={[...columnsShown]} onChange={onColumns} />
                <DensityMenu value={density} onChange={onDensity} />
              </div>
              <div className={`${QUIET_MENUS} max-lg:[&>div>button]:min-h-11`}>
                <ExportMenu onCsv={onExport} />
              </div>
            </div>
          )}
          <div className={supplier ? 'relative w-[150px]' : 'relative w-[150px] print:hidden'}>
            <Select
              aria-label={t('list.supplier.labelAria')}
              data-testid="register-supplier"
              value={supplier?.id ?? ''}
              onChange={(e) => onSupplier(suppliers.find((s) => s.id === e.target.value) ?? null)}
              className="h-8 appearance-none truncate rounded-pill py-0 pe-8 ps-3 text-sub max-lg:h-11 max-lg:text-body"
            >
              <option value="">{t('list.supplier.all')}</option>
              {/* `lang` alone: a `dir` on the option moves a Hebrew name to the far side of the closed field in English. */}
              {suppliers.map((s) => (
                <option key={s.id} value={s.id} lang={originalProps(s.name).lang}>
                  {s.name ?? t('needsLines.noSupplier')}
                </option>
              ))}
            </Select>
            <Icon as={ChevronDown} className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-fg-secondary" />
          </div>
        </div>
      ) : null}
    </div>
  );
}
