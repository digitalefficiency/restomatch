/**
 * DataTable contracts (docs/ux/IMPLEMENTATION-PLAN.md §1.2, lens-exec-desktop §3.5).
 * Money crosses into the table as integer agorot; display goes through
 * `formatIls()` / `formatNumber()` only at the cell.
 */

export type Density = 'compact' | 'default' | 'touch';
export const DENSITIES: readonly Density[] = ['compact', 'default', 'touch'];

/** A cell that has no value to show — never a "—" filler, never ₪0 (A4). */
export type CellState = 'na' | 'pending' | 'unavailable';

export type ColumnKind = 'text' | 'money' | 'number' | 'date' | 'status';

export interface ColumnDef<Row> {
  id: string;
  header: string;
  kind?: ColumnKind;
  /** Sort value. Money columns return agorot; text returns a string; dates return epoch ms. */
  value?: (row: Row) => string | number | null | undefined;
  /** Custom cell; defaults to the formatted `value`. Return a CellState to render that state. */
  cell?: (row: Row) => React.ReactNode | CellState;
  /** Fixed decimals for money / number columns (one precision per column, B3e). */
  decimals?: number;
  sortable?: boolean;
  /** The identity column: sticky at inline-start, wraps before it truncates. */
  identity?: boolean;
  /** Can the user hide it from ColumnsMenu? Identity columns never hide. */
  hideable?: boolean;
  /** Hidden until the user turns it on. */
  defaultHidden?: boolean;
  /** Tailwind width class, e.g. `w-32`. */
  width?: string;
  /** Plain text for the CSV export; defaults to `value`. */
  exportValue?: (row: Row) => string | number | null | undefined;
  /**
   * The value on a phone's card. `primary`: at the end of the first line, where it is seen first; when no column asks for
   * that place, the first money column without a `mobile` of its own has it. `hidden`: the card already says it elsewhere.
   * Every other value stands beside its name.
   */
  mobile?: 'primary' | 'secondary' | 'hidden';
  /**
   * The name of the value where no header row explains it; defaults to `header`. At the end of a card's first line a value
   * stands without a name (only a screen reader hears it), unless it has one here.
   */
  mobileHeader?: string;
  /** The value where it stands beside its name; defaults to `cell`. */
  mobileCell?: (row: Row) => React.ReactNode | CellState;
  /** While the table is wider than its box, the value stands under the row's name instead of in a column of its own. */
  fold?: boolean;
}

export interface SortSpec {
  id: string;
  desc: boolean;
}

/** `true` → selectable; `{ disabled }` → visible checkbox, disabled with a visible reason. */
export type Selectability = true | { disabled: string };

export interface BatchAction<Row> {
  id: string;
  label: (count: number, sumAgorot: number) => string;
  primary?: boolean;
  /**
   * A ₪-moving action (approve, pay). It acts only on in-cap rows with a known
   * amount (R-12) and is disabled, with the reason shown, while the selection
   * holds a row above the cap or with an unknown amount. Block rows are never
   * selectable at all. This guard is UI-only: today's per-item procedures do
   * not enforce the cap, so a capped action also stays disabled until the host
   * passes `serverEnforced` (W1-07 / W2-04 add the server cap).
   */
  capped?: boolean;
  /** The host's declaration that the server rejects over-cap and block items for this action. */
  serverEnforced?: boolean;
  /**
   * Runs once per row, one row at a time — the existing per-item procedure, never
   * a bulk engine. For a capped action that procedure MUST re-check, per id, that
   * the item is not `block` and is within the cap: this table's guard is UI-only.
   * A rejected row stays selected (with a count shown); a row that succeeded
   * leaves the selection and is never re-submitted.
   */
  run?: (row: Row) => void | Promise<void>;
  /** A whole-selection action that is not a mutation (export, print); on a rejection every row stays selected. */
  runAll?: (rows: Row[]) => void | Promise<void>;
}

export interface TableView {
  id: string;
  label: string;
  count?: number;
  sumAgorot?: number;
}

/** Server-computed totals: the table never sums only the loaded page (B3). */
export interface TableTotals {
  count: number;
  sumAgorot?: number;
}
