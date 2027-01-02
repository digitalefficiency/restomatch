import Link from 'next/link';
import { cn } from '../cn';
import { NUM_ALIGN, isCellState } from './align';
import { CellStateView } from './cells';
import { RowCard, type CardFact, type RowCardProps } from './RowCard';
import type { CellState, ColumnDef } from './types';

/** A column of a table to read: DataTable's column, with the cell written by the page. */
export interface PlainColumn<Row> extends Pick<ColumnDef<Row>, 'id' | 'header' | 'kind' | 'identity' | 'width' | 'mobile' | 'mobileHeader' | 'mobileCell' | 'fold'> {
  cell: (row: Row) => React.ReactNode | CellState;
  /** The cell is a field of colour (a heat map), not a figure: centred, and it fills the cell. */
  tint?: boolean;
  /** A column of buttons: only a screen reader hears its header. */
  quiet?: boolean;
}

/** `data-…` marks: test ids, and what a script reads. */
type Marks = { [mark: `data-${string}`]: string | number | undefined };

export interface PlainTableProps<Row> {
  /** What the table shows, for a screen reader. */
  caption: string;
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  columns: readonly PlainColumn<Row>[];
  /** Where a row leads. Its name is the link: 44 px under a finger, and on a phone the whole card. */
  href?: (row: Row) => string | undefined;
  /** `false`: the page stays where it is, the row opens beside the table. */
  scroll?: boolean;
  /** Small, under the row's name. */
  note?: (row: Row) => React.ReactNode;
  /** A line of its own under the row, as wide as the table: a price that rose, the notes of a month. */
  under?: (row: Row) => React.ReactNode;
  /** In the place of every figure of the row: why it has none. */
  instead?: (row: Row) => React.ReactNode;
  /** The first row: the whole. Its figures by column; a column that has none stays empty. */
  total?: { label: string; cells: Record<string, React.ReactNode>; testId?: string };
  selected?: (row: Row) => boolean;
  /** What a phone's card of this row has beside, or instead of, what its columns say. */
  card?: (row: Row) => Partial<RowCardProps>;
  /** How many figures stand in a line of a card. */
  perLine?: 2 | 3;
  /** `top` when the cells of one row differ in height. */
  align?: 'middle' | 'top';
  /** The name of a row is the header of that row (default); `false` leaves it a plain cell. */
  nameIsHeader?: boolean;
  testId?: string;
  rowMarks?: (row: Row) => Marks;
  /** The box of the table. */
  className?: string;
}

/**
 * Under this width of the table's own box, and not of the screen, the columns that may fold stand under the row's name.
 * In `em`, so it grows with the text.
 */
const WIDE_ONLY = 'hidden [@container(min-width:66em)]:table-cell';
const NARROW_ONLY = '[@container(min-width:66em)]:hidden';
const CELL = 'px-[var(--cell-px,16px)]';

const isNumber = (c: { kind?: string }) => c.kind === 'money' || c.kind === 'number';
const none = (v: React.ReactNode) => v == null || v === false || v === '' || v === 'na';
const view = (v: React.ReactNode) => (isCellState(v) ? <CellStateView state={v} /> : v);

/**
 * A table to read: rows that are not sorted, paged or chosen (that is `DataTable`). It takes the same columns, looks the
 * same, and turns into the same cards on a phone. It has no hooks, so a page drawn on the server can use it, and the
 * screen's width is answered by CSS: nothing jumps once the page wakes up. On paper it is always the table.
 */
export function PlainTable<Row>({
  caption,
  rows,
  rowKey,
  columns,
  href,
  scroll,
  note,
  under,
  instead,
  total,
  selected,
  card,
  perLine,
  align = 'middle',
  nameIsHeader = true,
  testId,
  rowMarks,
  className,
}: PlainTableProps<Row>) {
  const name = columns.find((c) => c.identity) ?? columns[0]!;
  const folds = columns.filter((c) => c.fold);
  const Name = nameIsHeader ? 'th' : 'td';
  const pad = align === 'top' ? 'py-2.5 align-top' : 'py-1.5 align-middle';
  const place = (c: PlainColumn<Row>) =>
    cn(c.tint ? 'px-0.5 py-1 text-center' : cn(CELL, pad, isNumber(c) && cn(NUM_ALIGN, 'whitespace-nowrap')), c.width, c.fold && WIDE_ONLY);

  const nameCell = (row: Row, edge: string) => {
    const to = href?.(row);
    const small = note?.(row);
    const facts = folds.map((c) => ({ c, value: (c.mobileCell ?? c.cell)(row) })).filter((f) => !none(f.value));
    return (
      <Name
        key={name.id}
        scope={nameIsHeader ? 'row' : undefined}
        className={cn(CELL, pad, edge, 'sticky start-0 z-10 min-w-[9rem] bg-inherit text-start font-medium text-ink', name.width)}
      >
        {to !== undefined ? (
          <Link href={to} scroll={scroll} data-row-link="" className="break-words hover:text-primary">
            {view(name.cell(row))}
          </Link>
        ) : (
          <span className="break-words">{view(name.cell(row))}</span>
        )}
        {none(small) ? null : <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs font-normal text-muted">{small}</div>}
        {facts.length > 0 && none(instead?.(row)) ? (
          <div className={cn('mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs font-normal tabular-nums text-muted', NARROW_ONLY)}>
            {facts.map(({ c, value }) => (
              <span key={c.id} data-fact={c.id}>
                {c.mobileHeader ?? c.header}: <span className="text-ink">{view(value)}</span>
              </span>
            ))}
          </div>
        ) : null}
      </Name>
    );
  };

  const row = (r: Row, i: number) => {
    const more = under?.(r);
    const message = instead?.(r);
    // The line between two rows; a row with something under it leaves the line to that.
    const line = i === rows.length - 1 ? '' : 'border-b border-line-rule';
    const edge = none(more) ? line : '';
    return [
      <tr
        key={rowKey(r)}
        {...rowMarks?.(r)}
        data-row-id={rowKey(r)}
        className={cn('h-[var(--row-h,48px)]', selected?.(r) ? 'bg-surface-selected' : 'bg-surface hover:bg-surface-sunken')}
      >
        {none(message)
          ? columns.map((c) =>
              c === name ? (
                nameCell(r, edge)
              ) : (
                <td key={c.id} className={cn(place(c), edge)}>
                  {view(c.cell(r))}
                </td>
              ),
            )
          : [
              nameCell(r, edge),
              <td key="instead" colSpan={columns.length - 1} className={cn(CELL, pad, edge)}>
                {message}
              </td>,
            ]}
      </tr>,
      none(more) ? null : (
        <tr key={`${rowKey(r)}-under`}>
          <td colSpan={columns.length} className={cn(CELL, 'pb-3', line)}>
            {more}
          </td>
        </tr>
      ),
    ];
  };

  const figuresOf = (value: (c: PlainColumn<Row>) => React.ReactNode, wanted: readonly PlainColumn<Row>[]): CardFact[] =>
    wanted.flatMap((c) => {
      const v = value(c);
      return none(v) ? [] : [{ id: c.id, name: c.mobileHeader ?? c.header, value: view(v) }];
    });
  const facts = columns.filter((c) => c !== name && c.mobile !== 'hidden' && !c.quiet);
  const first = facts.find((c) => c.mobile === 'primary');
  // The figures of the row, then its fields of colour: what the row is about comes first.
  const numbers = [...facts.filter((c) => c !== first && isNumber(c) && !c.tint), ...facts.filter((c) => c !== first && c.tint)];
  const words = facts.filter((c) => c !== first && !isNumber(c) && !c.tint);

  const cardOf = (r: Row) => {
    const value = (c: PlainColumn<Row>) => (c.mobileCell ?? c.cell)(r);
    const more = under?.(r);
    const message = instead?.(r);
    const small = note?.(r);
    const beside = first ? value(first) : null;
    const own = card?.(r);
    const told = none(message);
    return (
      <RowCard
        key={rowKey(r)}
        data-row-id={rowKey(r)}
        title={view(value(name))}
        href={href?.(r)}
        scroll={scroll}
        end={told && !none(beside) ? view(beside) : undefined}
        note={none(small) ? undefined : small}
        figures={told ? figuresOf(value, numbers) : []}
        perLine={perLine}
        lines={told ? figuresOf(value, words) : []}
        {...own}
        className={cn(selected?.(r) && 'bg-surface-selected', own?.className)}
      >
        {told ? null : <div className="mt-3">{message}</div>}
        {none(more) ? null : <div className="mt-3">{more}</div>}
        {own?.children}
      </RowCard>
    );
  };

  return (
    <>
      <div
        // The rows stand in a box that can scroll: the focus outline is drawn inside it (DS3-00).
        data-focus="inset"
        className={cn(
          'relative hidden overflow-x-auto rounded-card border border-line-rule bg-surface text-sm shadow-e1 [container-type:inline-size] md:block print:block',
          className,
        )}
      >
        <table className="w-full border-separate border-spacing-0" data-testid={testId}>
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="h-[var(--row-h,48px)] bg-surface">
              {columns.map((c) => (
                <th
                  key={c.id}
                  scope="col"
                  data-col={c.id}
                  className={cn(
                    'border-b border-line text-caption font-medium text-fg-tertiary',
                    c.tint ? 'px-0.5 text-center' : cn(CELL, isNumber(c) ? 'text-right' : 'text-start'),
                    c === name && 'sticky start-0 z-20 bg-inherit',
                    c.width,
                    c.fold && WIDE_ONLY,
                  )}
                >
                  {c.quiet ? <span className="sr-only">{c.header}</span> : c.header}
                </th>
              ))}
            </tr>
            {total ? (
              <tr className="h-[var(--row-h,48px)] bg-surface-2 font-semibold text-ink" data-testid={total.testId}>
                {columns.map((c) =>
                  c === name ? (
                    <th key={c.id} scope="row" className={cn(CELL, 'sticky start-0 z-10 border-b border-line bg-inherit py-1.5 text-start')}>
                      {total.label}
                    </th>
                  ) : (
                    <td key={c.id} className={cn(place(c), 'border-b border-line')} data-testid={total.testId && !none(total.cells[c.id]) ? `${total.testId}-${c.id}` : undefined}>
                      {total.cells[c.id]}
                    </td>
                  ),
                )}
              </tr>
            ) : null}
          </thead>
          <tbody>{rows.flatMap(row)}</tbody>
        </table>
      </div>
      <ul aria-label={caption} data-mobile-cards="" className="space-y-2 md:hidden print:hidden">
        {total ? <RowCard title={total.label} figures={figuresOf((c) => total.cells[c.id], facts)} perLine={perLine} className="bg-surface-2" /> : null}
        {rows.map(cardOf)}
      </ul>
    </>
  );
}
