'use client';

import type { Density } from '@/lib/components/table';
import type { PageWindow } from '@/lib/components/table/paging';
import type { ColumnId } from './columns';
import type { ListTotals } from './gaps';
import type { RegisterRow, RowContext } from './model';

export interface ListTableProps {
  /** The rows to draw: one page at a desk; on a phone the first eight, or all of them. */
  rows: readonly RegisterRow[];
  /** The index of `rows[0]` among all the rows shown. */
  firstIndex: number;
  /** Of every row shown, on all the pages. */
  totals: ListTotals;
  ctx: RowContext;
  columns: readonly ColumnId[];
  density: Density;
  /** The bookkeeper's dense table: the ₪ stands once, in the heads of the money columns. */
  figuresOnly: boolean;
  /** The row whose summary is open. */
  openId: string | null;
  /** The one row in the tab order. */
  tabStop: string | null;
  /** On a phone: draw the ninth row and on. */
  phoneAll: boolean;
  /** Another month is on its way. */
  busy: boolean;
  /** Why there may be no rows: a filter, a view with none, or (null) a month with none. */
  empty: 'filter' | 'view' | null;
  onClearFilter: () => void;
  onWholeMonth: () => void;
  onRowClick: (row: RegisterRow, e: React.MouseEvent<HTMLElement>) => void;
  onRowFocus: (id: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
}

/** The month's invoices: a table at a desk, six-line rows on a phone, from the same cells. */
export function ListTable({ rows }: ListTableProps) {
  return <table>{rows.length}</table>;
}

export interface ShowAllProps {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  total: number;
  open: boolean;
  onToggle: () => void;
}

/** Phone only: "הציגו את כל N" and "הציגו פחות". */
export function ShowAll({ buttonRef, onToggle }: ShowAllProps) {
  return <button type="button" ref={buttonRef} onClick={onToggle} />;
}

export interface PagerProps {
  page: PageWindow;
  total: number;
  onPage: (page: number) => void;
}

/** Desk only: the pages of a month with more than fifty rows. */
export function Pager({ page }: PagerProps) {
  return <nav>{page.page}</nav>;
}
