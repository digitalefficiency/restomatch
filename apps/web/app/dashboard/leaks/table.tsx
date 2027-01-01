'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { IconButton } from '@/lib/components';
import { cn } from '@/lib/components/cn';
import { useMediaQuery } from '@/lib/components/desk/useMediaQuery';
import { Icon } from '@/lib/components/icon';
import { Delta } from '@/lib/components/money/Delta';
import { Sheet } from '@/lib/components/overlay/Sheet';
import { useLocale, useT } from '@/lib/i18n/client';
import { leaks } from '@/lib/i18n/messages/leaks';
import { formatIls } from '@/lib/money';
import { useRowStep } from './row-step';

export interface LeakTableRow {
  /** The row's name in the address. */
  key: string;
  label: string;
  /** Shekels. */
  value: number;
  /** The same row in the comparison period; null = nothing to compare with. */
  previous: number | null;
  /** Invoices behind the amount; null when not all of them were read. */
  invoices: number | null;
  /** What a press opens; null for a row with nothing behind it now (its leak fell to zero). */
  behind: LeakBehind | null;
}

export interface LeakBehind {
  partial: boolean;
  /** The same rows on the breakdown screen, where a filter can name them. */
  allHref: string | null;
  invoices: Array<{
    id: string;
    href: string;
    name: string;
    /** Supplier and date. */
    about: string;
    agorot: number;
    lines: Array<{ id: string; href: string; item: string | null; cause: string; agorot: number }>;
  }>;
}

export interface LeakTableProps {
  rows: LeakTableRow[];
  caption: string;
  headers: { key: string; leak: string; change: string };
  totalLabel: string;
  emptyText: string;
  compared: boolean;
  /** Too little before to judge a change: it stays grey. */
  thinBase: boolean;
  dense: boolean;
  /** Stands over the table: the choice of grouping. */
  head: React.ReactNode;
  foot?: React.ReactNode;
}

const PANEL_ID = 'leak-behind';
const isZero = (v: number) => Math.abs(v) < 0.005;

/**
 * "דליפה לפי": one compact table, and beside it the invoices behind the pressed row (a sheet on a phone). Each row's
 * name is its button: Enter or a press opens it, ↑ ↓ Home End move, and with the panel open they move it too. Esc and
 * Back close, and the focus returns to the row.
 */
export function LeakTable({
  rows,
  caption,
  headers,
  totalLabel,
  emptyText,
  compared,
  thinBase,
  dense,
  head,
  foot,
}: LeakTableProps) {
  const t = useT(leaks);
  const locale = useLocale();
  const exact = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
  const wide = useMediaQuery('(min-width: 1024px)', true);
  const { open: asked, show, close } = useRowStep();
  const openRow = rows.find((r) => r.key === asked && r.behind) ?? null;
  const open = openRow?.key ?? null;

  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const heading = useRef<HTMLHeadingElement>(null);
  /** The panel was asked for here, so the focus goes to it; one that came with the address leaves the focus alone. */
  const enter = useRef(false);
  const before = useRef(open);
  useEffect(() => {
    const was = before.current;
    before.current = open;
    if (open !== null && enter.current) heading.current?.focus({ preventScroll: true });
    enter.current = false;
    if (open === null && was !== null) buttons.current.get(was)?.focus({ preventScroll: true });
  }, [open]);

  const live = rows.filter((r) => r.behind);
  const max = Math.max(...rows.map((r) => r.value), 0.01);
  const total = rows.reduce((s, r) => s + Math.round(r.value * 100), 0) / 100;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'Escape' && open !== null && wide) {
      e.preventDefault();
      return close();
    }
    const inHeading = e.target === heading.current;
    const from = inHeading ? open : ((e.target as HTMLElement).dataset?.rowKey ?? null);
    const at = live.findIndex((r) => r.key === from);
    if (at < 0) return;
    const to =
      e.key === 'ArrowDown'
        ? at + 1
        : e.key === 'ArrowUp'
          ? at - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? live.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const next = live[Math.min(live.length - 1, Math.max(0, to))]!;
    if (open !== null) {
      enter.current = inHeading;
      show(next.key);
    }
    const button = buttons.current.get(next.key);
    if (inHeading) button?.scrollIntoView({ block: 'nearest' });
    else button?.focus();
  };

  const cell = cn('border-b border-line-rule px-2 align-middle', dense ? 'py-1' : 'py-1.5 max-sm:py-1');
  const th = 'border-b border-line px-2 pb-2 text-caption font-medium text-fg-tertiary';
  /** Columns of their own when the table has the room; else under the name and the amount. */
  const wideOnly = 'hidden [@container(min-width:34rem)]:table-cell';
  const narrowOnly = '[@container(min-width:34rem)]:hidden';

  return (
    <div className="mt-4 flex items-start gap-4 max-sm:mt-3" onKeyDown={onKeyDown}>
      <div
        className="min-w-0 flex-1 rounded-card border border-line-rule bg-surface px-2 pb-3 pt-3 shadow-e1 [container-type:inline-size] sm:px-4"
        data-testid="leak-table"
      >
        <div className="mb-2 px-2">{head}</div>
        {rows.length === 0 ? (
          <p className="px-2 py-6 text-body-sm text-fg-secondary">{emptyText}</p>
        ) : (
          <table className="w-full border-separate border-spacing-0 text-body-sm">
            <caption className="sr-only">{caption}</caption>
            {/* On a phone the list starts sooner: its two columns speak for themselves, and the names stay for a screen reader. */}
            <thead className="max-sm:sr-only">
              <tr>
                <th scope="col" className={cn(th, 'text-start')}>
                  {headers.key}
                </th>
                <th scope="col" className={cn(th, 'text-right')}>
                  {headers.leak}
                </th>
                {compared ? (
                  <th scope="col" className={cn(th, wideOnly, 'ps-6 text-start')}>
                    {headers.change}
                  </th>
                ) : null}
                <th scope="col" className={cn(th, wideOnly, 'text-right')}>
                  {t('hub.table.invoices')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const on = r.key === open;
                const change = compared ? <RowChange row={r} thinBase={thinBase} /> : null;
                return (
                  <tr
                    key={r.key}
                    data-testid="leak-row"
                    className={cn(
                      'relative transition-colors duration-micro ease-standard',
                      r.behind && 'cursor-pointer',
                      on ? 'bg-surface-selected' : r.behind && 'hover:bg-surface-sunken',
                    )}
                  >
                    <td className={cn(cell, 'w-full max-w-0')}>
                      {r.behind ? (
                        <button
                          ref={(el) => {
                            if (el) buttons.current.set(r.key, el);
                            else buttons.current.delete(r.key);
                          }}
                          type="button"
                          data-row-key={r.key}
                          aria-expanded={on}
                          aria-controls={on && wide ? PANEL_ID : undefined}
                          onClick={() => {
                            if (on) return close();
                            enter.current = true;
                            show(r.key);
                          }}
                          // The whole row is the target: the button's own box is stretched over it.
                          className="block max-w-full truncate rounded-xs text-start text-fg after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-control focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus"
                          title={r.label}
                        >
                          {r.label}
                        </button>
                      ) : (
                        <span className="block truncate text-fg-secondary" title={r.label}>
                          {r.label}
                        </span>
                      )}
                      {/* Under a finger the button is 44 px high: the bar stands in the room below its words. */}
                      <span
                        className={cn('mt-1 block h-1.5', r.behind && '[@media(pointer:coarse)]:-mt-2.5')}
                        aria-hidden="true"
                      >
                        <span
                          className={cn(
                            'block h-full rounded-xs',
                            isZero(r.value) ? 'w-1 bg-line-strong' : 'bg-fg',
                          )}
                          style={
                            isZero(r.value)
                              ? undefined
                              : { width: `${Math.max(1, (r.value / max) * 100)}%` }
                          }
                        />
                      </span>
                      {r.invoices ? (
                        <span
                          className={cn('mt-1 block text-caption text-fg-tertiary', narrowOnly)}
                        >
                          {t('hub.table.invoiceCount', { count: r.invoices })}
                        </span>
                      ) : null}
                    </td>
                    <td className={cn(cell, 'whitespace-nowrap text-right')}>
                      <span
                        className={cn(
                          'num font-medium',
                          isZero(r.value) ? 'text-fg-tertiary' : 'text-fg',
                        )}
                        data-testid="chart-row"
                        data-amount={r.value}
                      >
                        {exact(r.value)}
                      </span>
                      {change ? (
                        <span className={cn('mt-0.5 flex justify-end text-caption', narrowOnly)}>
                          {change}
                        </span>
                      ) : null}
                    </td>
                    {compared ? (
                      <td className={cn(cell, wideOnly, 'whitespace-nowrap ps-6')}>{change}</td>
                    ) : null}
                    <td
                      className={cn(cell, wideOnly, 'num text-right text-fg-secondary')}
                      data-testid="leak-row-invoices"
                    >
                      {r.invoices ?? '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="px-2 pt-3 text-start font-semibold text-fg">
                  {totalLabel}
                </th>
                <td
                  className="num whitespace-nowrap px-2 pt-3 text-right font-semibold text-fg"
                  data-testid="chart-total"
                  data-amount={total}
                >
                  {exact(total)}
                </td>
                {compared ? <td className={wideOnly} /> : null}
                <td className={wideOnly} />
              </tr>
            </tfoot>
          </table>
        )}
        {foot ? <div className="px-2">{foot}</div> : null}
      </div>

      {openRow && wide ? (
        <section
          id={PANEL_ID}
          aria-label={t('hub.panel.title')}
          data-testid="leak-panel"
          className="sticky top-[calc(var(--rm-header-h,0px)+1rem)] flex max-h-[calc(100dvh-var(--rm-header-h,0px)-2rem)] w-96 shrink-0 flex-col rounded-card border border-line-rule bg-surface shadow-e1 print:hidden"
        >
          <div className="flex items-start gap-2 px-5 pt-3">
            <h3
              ref={heading}
              tabIndex={-1}
              className="min-w-0 flex-1 pt-1.5 text-title-sm text-fg focus:outline-none"
            >
              {openRow.label}
            </h3>
            <IconButton
              label={t('hub.panel.close')}
              icon={<Icon as={X} size="bar" />}
              className="-me-2"
              onClick={close}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5" key={openRow.key}>
            <BehindBody row={openRow} />
          </div>
        </section>
      ) : null}
      <Sheet
        id="leak-sheet"
        open={openRow !== null && !wide}
        onClose={close}
        detent="auto"
        title={openRow?.label ?? ''}
      >
        {openRow && !wide ? (
          <div
            data-testid="leak-panel"
            key={openRow.key}
            className="pb-[env(safe-area-inset-bottom)]"
          >
            <BehindBody row={openRow} />
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}

/** The change in shekels: a rise in ink with a red arrow, a fall (not money that came back) and a thin base in grey. */
function RowChange({ row, thinBase }: { row: LeakTableRow; thinBase: boolean }) {
  if (row.previous === null) return <span className="text-fg-tertiary">—</span>;
  return (
    <Delta
      current={row.value}
      previous={row.previous}
      goodWhen={thinBase || row.value < row.previous ? 'neutral' : 'down'}
      className="flex-nowrap text-[length:inherit]"
    />
  );
}

function BehindBody({ row }: { row: LeakTableRow }) {
  const t = useT(leaks);
  const locale = useLocale();
  const exact = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  const { invoices, partial, allHref } = row.behind!;
  const press = 'hover:bg-surface-sunken transition-colors duration-micro ease-standard';
  return (
    <>
      <p className="flex items-baseline justify-between gap-3">
        <span
          className="text-metric-md tabular-nums text-fg"
          data-testid="leak-panel-amount"
          data-amount={row.value}
        >
          <bdi>{exact(Math.round(row.value * 100))}</bdi>
        </span>
        {partial ? null : (
          <span className="text-body-sm text-fg-secondary">
            {t('hub.table.invoiceCount', { count: invoices.length })}
          </span>
        )}
      </p>
      {partial ? (
        <p className="mt-1 text-body-sm text-fg-secondary">{t('hub.panel.partial')}</p>
      ) : null}
      <ul className="mt-3 border-t border-line-rule">
        {invoices.map((inv) => (
          <li
            key={inv.id}
            className="border-b border-line-rule py-2"
            data-testid="leak-panel-invoice"
          >
            <Link
              href={inv.href}
              className={cn(
                '-mx-2 flex min-h-8 items-start justify-between gap-3 rounded-control px-2 py-1 [@media(pointer:coarse)]:min-h-11',
                press,
              )}
            >
              <span className="min-w-0">
                <span className="block text-body-sm font-medium text-fg">{inv.name}</span>
                <span className="block text-caption text-fg-tertiary">{inv.about}</span>
              </span>
              <span className="num shrink-0 text-body-sm font-medium text-fg">
                {exact(inv.agorot)}
              </span>
            </Link>
            <ul>
              {inv.lines.map((l) => (
                <li key={l.id}>
                  <Link
                    href={l.href}
                    data-testid="leak-panel-line"
                    data-agorot={l.agorot}
                    className={cn(
                      '-mx-2 flex min-h-7 items-center justify-between gap-3 rounded-control px-2 py-0.5 text-caption text-fg-secondary [@media(pointer:coarse)]:min-h-11',
                      press,
                    )}
                  >
                    <span className="min-w-0">{[l.item, l.cause].filter(Boolean).join(' · ')}</span>
                    {inv.lines.length > 1 ? (
                      <span className="num shrink-0">{exact(l.agorot)}</span>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {allHref ? (
        <p className="pt-3">
          <Link
            href={allHref}
            className="inline-flex min-h-6 items-center text-body-sm font-medium text-primary underline decoration-1 underline-offset-2 hover:text-primary-bold-hover [@media(pointer:coarse)]:min-h-11"
          >
            {t('hub.panel.all')}
          </Link>
        </p>
      ) : null}
    </>
  );
}
