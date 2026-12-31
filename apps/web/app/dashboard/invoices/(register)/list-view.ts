import { pageWindow, type PageWindow } from '@/lib/components/table/paging';
import { inView, orderRows, type ViewParam } from '@/lib/invoices/places';
import type { GapRole } from '@/lib/invoices/types';
import { filterRows, isFiltering, type ListFilter } from './filter';
import type { RegisterRow } from './model';

/**
 * INV-02 · which rows are on screen: the month, the place or the old view of the address, the
 * search and the supplier, the page and the open summary. The order is `orderRows` and the
 * membership `inView`, both of `lib/invoices/places.ts`. Pure.
 */

/** Rows on one page of the table. */
export const PAGE_SIZE = 50;
/** Rows a phone draws before "הציגו את כל N". */
export const PHONE_ROWS = 8;
/** `?page=` of the row at this place of the list, counted from 0. */
export const pageOf = (index: number): number => Math.floor(index / PAGE_SIZE) + 1;

/** The month's rows in the viewer's order; an `included` page is counted at its carrier and has no row. */
export function monthRows(rows: readonly RegisterRow[], viewer: GapRole): RegisterRow[] {
  return orderRows(
    rows.filter((r) => inView(r, null)),
    viewer,
  );
}

export interface ListViewInput {
  /** `monthRows()`. */
  month: readonly RegisterRow[];
  view: ViewParam | null;
  filter: ListFilter;
  /** `?sel=`: the invoice whose summary is open. */
  sel: string | null;
  /** `?page=`. */
  page: number;
}

export interface ListView {
  /** The rows of the view after the search and the supplier, on every page. */
  shown: RegisterRow[];
  /** Nothing narrows the month. */
  whole: boolean;
  /** The open summary's row; null when the address names none of the rows shown. */
  open: RegisterRow | null;
  /** The page on screen: the one that holds the open row, else the address's, within range. */
  window: PageWindow;
}

export function listView({ month, view, filter, sel, page }: ListViewInput): ListView {
  const shown = filterRows(
    month.filter((r) => inView(r, view)),
    filter,
  );
  const openIndex = sel == null ? -1 : shown.findIndex((r) => r.id === sel);
  return {
    shown,
    whole: view == null && !isFiltering(filter),
    open: shown[openIndex] ?? null,
    window: pageWindow(shown.length, openIndex < 0 ? page : pageOf(openIndex), PAGE_SIZE),
  };
}
