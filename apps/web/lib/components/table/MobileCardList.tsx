'use client';

import { useLocale } from '@/lib/i18n/client';
import { cn } from '../cn';
import { Skeleton } from '../Skeleton';
import { namedValue } from './cells';
import { deskCopy } from './copy';
import type { RowAction } from './DataTable';
import { BesideName, RowCard } from './RowCard';
import type { ColumnDef } from './types';

const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info';

/** A phone has no menu of columns, so its card keeps every one, except those that are off until somebody asks for them. */
export function cardColumns<Row>(columns: readonly ColumnDef<Row>[], asked: readonly string[] = []): ColumnDef<Row>[] {
  return columns.filter((c) => c.identity || !c.defaultHidden || asked.includes(c.id));
}

/**
 * A DataTable's phone form (below 768 px), from the same column defs: a `RowCard` for each row. The name opens the row;
 * beside it stands the `primary` value (₪ with its glyph, since there is no header to carry it); the other values follow
 * with their names, and then the row's actions. No horizontal scroll at 390.
 */
export function MobileCardList<Row>({
  rows,
  columns,
  rowKey,
  status,
  onRetry,
  filtered,
  onClearFilters,
  emptyAction,
  rowActions,
  onOpen,
  caption,
}: {
  rows: readonly Row[];
  columns: ColumnDef<Row>[];
  rowKey: (row: Row) => string;
  status: 'ready' | 'loading' | 'error';
  onRetry?: () => void;
  filtered?: boolean;
  onClearFilters?: () => void;
  emptyAction?: React.ReactNode;
  rowActions?: (row: Row) => RowAction[];
  onOpen?: (row: Row) => void;
  caption: string;
}) {
  const locale = useLocale();
  const copy = deskCopy(locale);
  const identity = columns.find((c) => c.identity) ?? columns[0];
  const facts = columns.filter((c) => c !== identity && c.mobile !== 'hidden');
  const first = facts.find((c) => c.mobile === 'primary') ?? facts.find((c) => c.kind === 'money' && c.mobile === undefined);
  const rest = facts.filter((c) => c !== first);
  const isNumber = (c: ColumnDef<Row>) => c.kind === 'money' || c.kind === 'number';

  if (status === 'loading')
    return (
      <ul aria-hidden className="space-y-2">
        {Array.from({ length: 6 }, (_, i) => (
          <li key={i} className="rounded-card border border-line-rule bg-surface p-4 shadow-e1">
            <Skeleton className="h-4 w-2/3 rounded" />
            <Skeleton className="mt-2 h-3 w-1/2 rounded" />
          </li>
        ))}
      </ul>
    );
  if (status === 'error')
    return (
      <div className="rounded-card border border-line-rule bg-surface p-6 text-center">
        <p role="alert" className="font-semibold text-ink">
          {copy.loadError}
        </p>
        {onRetry ? (
          <button type="button" onClick={onRetry} className={cn('mt-3 h-12 rounded-lg bg-primary px-5 font-semibold text-on-primary', FOCUS)}>
            {copy.retry}
          </button>
        ) : null}
      </div>
    );
  if (rows.length === 0)
    return (
      <div className="rounded-card border border-dashed border-line bg-surface p-6 text-center">
        <p className="font-semibold text-ink">{filtered ? copy.noResults : copy.empty}</p>
        <div className="mt-3">
          {filtered && onClearFilters ? (
            <button type="button" onClick={onClearFilters} className={cn('h-12 rounded-lg border border-line-strong px-5 font-semibold text-ink', FOCUS)}>
              {copy.clearFilters}
            </button>
          ) : (
            emptyAction
          )}
        </div>
      </div>
    );

  const named = (wanted: ColumnDef<Row>[], row: Row) =>
    wanted.flatMap((c) => {
      const value = namedValue(c, row, locale);
      return value === null ? [] : [{ id: c.id, name: c.mobileHeader ?? c.header, value }];
    });

  /** The only action of a row is quiet, as at a desk, and stands in the card's last line. Two or more are buttons of their own. */
  const act = (a: RowAction, only: boolean) => (
    <button
      key={a.id}
      type="button"
      onClick={a.onRun}
      className={cn(
        only ? 'h-11 rounded-lg px-2.5 font-medium' : 'h-12 min-w-[calc(50%-0.25rem)] flex-1 rounded-lg border px-3 text-base font-medium',
        FOCUS,
        a.tone === 'danger' ? 'text-danger' : 'text-primary',
        !only && (a.tone === 'danger' ? 'border-danger/40' : 'border-primary/40'),
      )}
    >
      {a.label}
    </button>
  );

  return (
    <ul aria-label={caption} className="space-y-2" data-mobile-cards="">
      {rows.map((row) => {
        const actions = rowActions?.(row) ?? [];
        const beside = first ? namedValue(first, row, locale) : null;
        return (
          <RowCard
            key={rowKey(row)}
            data-row-id={rowKey(row)}
            title={(identity && namedValue(identity, row, locale)) ?? rowKey(row)}
            onOpen={onOpen ? () => onOpen(row) : undefined}
            end={
              first && beside !== null ? (
                <BesideName name={first.mobileHeader ?? first.header} seen={first.mobileHeader !== undefined} figure={isNumber(first)}>
                  {beside}
                </BesideName>
              ) : null
            }
            figures={named(rest.filter(isNumber), row)}
            lines={named(
              rest.filter((c) => !isNumber(c)),
              row,
            )}
            lineEnd={actions.length === 1 ? act(actions[0]!, true) : undefined}
            actions={actions.length > 1 ? <div className="relative mt-3 flex flex-wrap gap-2">{actions.map((a) => act(a, false))}</div> : undefined}
          />
        );
      })}
    </ul>
  );
}
