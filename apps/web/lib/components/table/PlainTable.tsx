import Link from 'next/link';
import { cn, cnMerge } from '../cn';
import { NUM_ALIGN, isCellState } from './align';
import { CellStateView } from './cells';
import { BesideName, CardList, RowCard, type CardFact, type RowCardProps } from './RowCard';
import type { CellState, ColumnDef } from './types';

/** A column of a table to read: DataTable's column, with the cell written by the page. */
export interface PlainColumn<Row> extends Pick<ColumnDef<Row>, 'id' | 'header' | 'kind' | 'identity' | 'width' | 'mobile' | 'mobileHeader' | 'mobileCell' | 'fold'> {
  cell: (row: Row) => React.ReactNode | CellState;
  /** The cell is a field of colour (a heat map), not a figure: centred, and it fills the cell. */
  tint?: boolean;
  /** The column is what the page is set to (a month of the chosen period): its header says so. */
  chosen?: boolean;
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
  /** The row asks for a look before going on: amber, in the table and on the card. One of its cells says why. */
  flagged?: (row: Row) => boolean;
  /** What a phone's card of this row has beside, or instead of, what its columns say. */
  card?: (row: Row) => Partial<RowCardProps>;
  /** How many figures stand in a line of a card. */
  perLine?: 2 | 3;
  /** `top` when the cells of one row differ in height. */
  align?: 'middle' | 'top';
  /** Many columns: the cells stand closer while the box is narrow. */
  tight?: boolean;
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
/** A sheet of paper is narrower than any screen that shows a table. */
const TIGHT = '[@container(max-width:65.99em)]:[--cell-px:8px] [@container(max-width:65.99em)]:[--edge-px:12px] print:![--cell-px:6px]';
const CELL = 'px-[var(--cell-px,16px)]';
/** The first and the last cell keep their distance from the frame, also where the others stand closer. */
const EDGE_START = 'ps-[var(--edge-px,var(--cell-px,16px))]';
const EDGE_END = 'pe-[var(--edge-px,var(--cell-px,16px))]';

/** A breath of amber on the surface. Opaque: the name's cell stands over its neighbours when a table scrolls. */
const FLAGGED = 'bg-[color:color-mix(in_srgb,rgb(var(--c-warn))_5%,rgb(var(--c-surface)))]';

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
  flagged,
  card,
  perLine,
  align = 'middle',
  tight = false,
  nameIsHeader = true,
  testId,
  rowMarks,
  className,
}: PlainTableProps<Row>) {
  const name = columns.find((c) => c.identity) ?? columns[0]!;
  const folds = columns.filter((c) => c.fold);
  const Name = nameIsHeader ? 'th' : 'td';
  const pad = align === 'top' ? 'py-2.5 align-top' : 'py-1.5 align-middle';
  const last = columns.filter((c) => !c.fold).at(-1);
  /** The room beside what stands in the column. A field of colour (`tint`) fills its cell. */
  const sides = (c: PlainColumn<Row>) => cn(c.tint ? 'px-0.5 text-center' : CELL, c === columns[0] && EDGE_START, c === last && EDGE_END);
  const place = (c: PlainColumn<Row>) =>
    cn(sides(c), c.tint ? 'py-1' : cn(pad, isNumber(c) && cn(NUM_ALIGN, 'whitespace-nowrap')), c.width, c.fold && WIDE_ONLY);

  /** The columns that have no room, under the name. A state is known by its look: only a screen reader hears its name. */
  const folded = (value: (c: PlainColumn<Row>) => React.ReactNode) => {
    const facts = folds.map((c) => ({ c, v: value(c) })).filter((f) => !none(f.v));
    return facts.length === 0 ? null : (
      <div className={cn('mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs font-normal tabular-nums text-muted', NARROW_ONLY)}>
        {facts.map(({ c, v }) => (
          <span key={c.id} data-fact={c.id}>
            <span className={cn(c.kind === 'status' && 'sr-only')}>{c.mobileHeader ?? c.header}: </span>
            <span className="text-ink">{view(v)}</span>
          </span>
        ))}
      </div>
    );
  };

  const nameCell = (row: Row, edge: string) => {
    const to = href?.(row);
    const small = note?.(row);
    const facts = none(instead?.(row)) ? folded((c) => (c.mobileCell ?? c.cell)(row)) : null;
    return (
      <Name
        key={name.id}
        scope={nameIsHeader ? 'row' : undefined}
        className={cnMerge(sides(name), pad, edge, 'sticky start-0 z-10 min-w-[8rem] bg-inherit text-start font-medium text-ink [overflow-wrap:anywhere]', name.width)}
      >
        {to !== undefined ? (
          <Link href={to} scroll={scroll} data-row-link={none(small) && facts === null ? '' : 'inline'} className={cn('hover:text-primary', align === 'top' && 'items-start')}>
            {view(name.cell(row))}
          </Link>
        ) : (
          view(name.cell(row))
        )}
        {none(small) ? null : <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs font-normal text-muted">{small}</div>}
        {facts}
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
        className={cn(
          'h-[var(--row-h,48px)]',
          selected?.(r) ? 'bg-surface-selected' : flagged?.(r) ? FLAGGED : cn('bg-surface', href?.(r) !== undefined && 'hover:bg-surface-sunken'),
        )}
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
              <td key="instead" colSpan={columns.length - 1} className={cn(CELL, EDGE_END, pad, edge)}>
                {message}
              </td>,
            ]}
      </tr>,
      none(more) ? null : (
        <tr key={`${rowKey(r)}-under`}>
          <td colSpan={columns.length} className={cn(EDGE_START, EDGE_END, 'pb-3', line)}>
            {/* It takes the width of the table and never sets it. */}
            <div className="[contain:inline-size]">{more}</div>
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
  const numbers = facts.filter((c) => c !== first && isNumber(c) && !c.tint);
  const words = facts.filter((c) => c !== first && !isNumber(c) && !c.tint);
  const tints = facts.filter((c) => c.tint);

  const cardOf = (r: Row) => {
    const value = (c: PlainColumn<Row>) => (c.mobileCell ?? c.cell)(r);
    const more = under?.(r);
    const message = instead?.(r);
    const told = none(message);
    const small = note?.(r);
    const beside = first && told ? value(first) : null;
    const own = card?.(r);
    return (
      <RowCard
        key={rowKey(r)}
        data-row-id={rowKey(r)}
        title={view(value(name))}
        href={href?.(r)}
        scroll={scroll}
        end={
          first && !none(beside) ? (
            <BesideName name={first.mobileHeader ?? first.header} seen={first.mobileHeader !== undefined} figure={isNumber(first)}>
              {view(beside)}
            </BesideName>
          ) : undefined
        }
        note={none(small) ? undefined : small}
        figures={told ? figuresOf(value, numbers) : []}
        perLine={perLine}
        align={align === 'top' ? 'top' : 'end'}
        lines={told ? figuresOf(value, words) : []}
        {...own}
        className={cn(selected?.(r) ? 'bg-surface-selected' : flagged?.(r) && FLAGGED, own?.className)}
      >
        {told ? null : <div className="mt-3">{message}</div>}
        {told && tints.length > 0 ? (
          // The fields of a row stay side by side, and under those of the card above: still a map.
          <dl className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(2.75rem,1fr))] gap-1 text-center text-xs">
            {tints.map((c) => (
              <div key={c.id} data-fact={c.id} className="min-w-0">
                <dt className={cn('mb-0.5 truncate', c.chosen ? 'text-primary' : 'text-muted')}>{c.mobileHeader ?? c.header}</dt>
                <dd>{view(value(c))}</dd>
              </div>
            ))}
          </dl>
        ) : null}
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
          'relative hidden overflow-x-auto rounded-card border border-line-rule bg-surface text-sm text-ink shadow-e1 [container-type:inline-size] md:block print:block print:overflow-visible',
          className,
        )}
      >
        <table className={cn('w-full border-separate border-spacing-0', tight && TIGHT)} data-testid={testId}>
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="h-[var(--row-h,48px)] bg-surface">
              {columns.map((c) => (
                <th
                  key={c.id}
                  scope="col"
                  data-col={c.id}
                  className={cn(
                    'border-b border-line text-caption font-medium',
                    c.chosen ? 'text-primary' : 'text-fg-tertiary',
                    sides(c),
                    c.tint ? '' : isNumber(c) ? 'text-right' : 'text-start',
                    // Not above the names below it: the 44 px of the first one reach into this line.
                    c === name && 'sticky start-0 z-10 bg-inherit',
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
                    <th key={c.id} scope="row" className={cn(sides(c), 'sticky start-0 z-10 border-b border-line bg-inherit py-1.5 text-start')}>
                      {total.label}
                      {folded((c) => total.cells[c.id])}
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
      <CardList caption={caption} className="print:hidden">
        {total ? <RowCard title={total.label} figures={figuresOf((c) => total.cells[c.id], facts)} perLine={perLine} className="bg-surface-2 [&_dd]:font-semibold" /> : null}
        {rows.map(cardOf)}
      </CardList>
    </>
  );
}
