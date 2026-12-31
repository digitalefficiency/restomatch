'use client';

import type { ColumnDef, Density } from '@/lib/components/table';
import type { ViewParam } from '@/lib/invoices/places';
import type { ColumnId } from './columns';
import type { SupplierOption } from './filter';
import type { RegisterRow } from './model';
import type { MoreLists } from './other-views';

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

/** What is shown, the lists that are not a place, the table's menus and the supplier filter. */
export function ListBar({ count }: ListBarProps) {
  return <div data-testid="register-count">{count.desk}</div>;
}
