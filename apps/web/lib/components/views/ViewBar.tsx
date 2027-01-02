'use client';

import { createContext, useContext, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { BarChart3, CalendarDays, Check, ChevronDown, Download, Filter, LineChart, ListFilter, Maximize2, MoreHorizontal, RotateCcw, Table2 } from 'lucide-react';
import { useT } from '@/lib/i18n/client';
import { views } from '@/lib/i18n/messages/views';
import { cn, cnMerge } from '../cn';
import { useMediaQuery } from '../desk/useMediaQuery';
import { DateField } from '../form/DateField';
import { rowControl } from '../Input';
import { downloadCsv } from './csv';
import { CHARTS, DEFAULT_VIEW, GROUPS, PERIODS, hasFilters, resetView, COMPARES, type ViewState } from './state';
import { useViewNav, type ViewNav } from './useViewNav';
import { SavedViewsPanel, Segmented, ViewFilterList, ViewSheet, chip, rowButton, selectCls, type FilterName, type ViewToolbarProps } from './ViewToolbar';

const ViewNavContext = createContext<ViewNav | null>(null);
// Two @types/react copies in the workspace make a raw Context.Provider fail the JSX element check (STATE.md).
const NavProvider = ViewNavContext.Provider as unknown as ComponentType<{ value: ViewNav; children?: ReactNode }>;

/** One view state for controls that sit apart (the bar, the "leak by" choice): two quick choices never undo each other. */
export function ViewNavProvider({ view, children }: { view: ViewState; children: ReactNode }) {
  return <NavProvider value={useViewNav(view)}>{children}</NavProvider>;
}

function useNav(): ViewNav {
  const nav = useContext(ViewNavContext);
  if (!nav) throw new Error('ViewNavProvider is missing');
  return nav;
}

export interface ViewBarProps {
  /** Saved-views + CSV namespace. */
  page: string;
  /** The dates the server resolved for the view: "דצמבר 2026" on the period button. */
  range: string;
  filters: FilterName[];
  options?: ViewToolbarProps['options'];
  exportData?: ViewToolbarProps['exportData'];
}

/**
 * The view controls in one row of three (UNSLOP-04, item 11): the period, "סינון" (every filter, what
 * to compare with, and the reset) and "⋯" (export, saved views, full screen). On a phone the filters
 * open in the bottom sheet, with the chart choice that a wide screen shows on the chart's own card.
 */
export function ViewBar({ page, range, filters, options, exportData }: ViewBarProps) {
  const t = useT(views);
  const { view, isPending, announcement, pathname, go, set, setFilter } = useNav();
  const wide = useMediaQuery('(min-width: 1024px)', true);
  const [filterOpen, setFilterOpen] = useState(false);
  const id = `view-bar-${page}`;

  const active =
    (view.compare !== DEFAULT_VIEW.compare ? 1 : 0) + (Object.values(view.filters) as string[][]).filter((v) => v.length > 0).length;
  const filterLabel = active > 0 ? t('toolbar.filterCount', { count: active }) : t('toolbar.filters');

  function enterTv(close: () => void) {
    close();
    set({ tv: true });
    try {
      void document.documentElement.requestFullscreen?.()?.catch(() => {});
    } catch {
      /* fullscreen not allowed — the overlay still fills the window */
    }
  }

  const filterControls = (
    <div className="space-y-2">
      <label className="flex items-center justify-between gap-3 text-body-sm text-fg">
        {t('toolbar.compare')}
        <select className={cnMerge(selectCls, 'min-w-0 flex-1')} value={view.compare} onChange={(e) => set({ compare: e.target.value as ViewState['compare'] })}>
          {COMPARES.map((c) => (
            <option key={c} value={c}>
              {t(`compares.${c}`)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center justify-between gap-3 text-body-sm text-fg sm:hidden">
        {t('toolbar.chart')}
        <ViewChartPicker />
      </div>
      <ViewFilterList view={view} setFilter={setFilter} enabled={filters} options={options} inline />
      <div className="flex flex-wrap gap-2 border-t border-line-rule pt-2">
        {hasFilters(view) ? (
          <button type="button" className={cnMerge(chip, 'border-transparent bg-transparent')} onClick={() => go({ ...view, filters: DEFAULT_VIEW.filters })}>
            <Filter className="h-4 w-4" aria-hidden="true" />
            {t('toolbar.clearFilters')}
          </button>
        ) : null}
        <button type="button" className={cnMerge(chip, 'border-transparent bg-transparent')} onClick={() => go(resetView(view))}>
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          {t('toolbar.reset')}
        </button>
      </div>
    </div>
  );

  return (
    <div className="mb-4 print:hidden" data-pending={isPending || undefined}>
      <div role="group" aria-label={t('toolbar.label')} className="flex items-center gap-2" data-testid="view-bar">
        <BarPopover
          label={<PeriodText range={range} />}
          name={t('toolbar.period')}
          // Two whole dates need the room of the icon on a phone.
          icon={<CalendarDays className={cn('h-4 w-4 shrink-0', view.period === 'custom' && 'max-sm:hidden')} aria-hidden="true" />}
          chevron
          testId="view-period"
        >
          {(close) => <PeriodPanel id={id} close={close} />}
        </BarPopover>
        <BarPopover
          label={filterLabel}
          name={filterLabel}
          icon={<ListFilter className="h-4 w-4 shrink-0" aria-hidden="true" />}
          testId="view-filter"
          open={filterOpen}
          onOpenChange={setFilterOpen}
          sheet={!wide}
          className="w-80"
        >
          {() => filterControls}
        </BarPopover>
        <div className="ms-auto">
          <BarPopover name={t('toolbar.more')} icon={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />} testId="view-more" end>
            {(close) => (
              <div className="space-y-1">
                {exportData ? (
                  <button
                    type="button"
                    className={menuRow}
                    onClick={() => {
                      downloadCsv(`restomatch-${page}-${new Date().toISOString().slice(0, 10)}`, exportData.columns, exportData.rows);
                      close();
                    }}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    {t('toolbar.export')}
                  </button>
                ) : null}
                <button type="button" className={cn(menuRow, 'max-lg:hidden')} onClick={() => enterTv(close)}>
                  <Maximize2 className="h-4 w-4" aria-hidden="true" />
                  {t('toolbar.tv')}
                </button>
                <div className="border-t border-line-rule px-2 pt-2">
                  <p className="mb-1 text-caption font-medium text-fg-secondary">{t('toolbar.saved')}</p>
                  <SavedViewsPanel page={page} view={view} pathname={pathname} inputId={`${id}-save`} />
                </div>
              </div>
            )}
          </BarPopover>
        </div>
      </div>
      {isPending ? <div className="mt-1 h-0.5 w-full animate-pulse rounded-full bg-primary/50" aria-hidden="true" /> : null}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      <ViewSheet open={filterOpen && !wide} onClose={() => setFilterOpen(false)} title={t('toolbar.filters')} closeLabel={t('toolbar.close')}>
        {filterControls}
      </ViewSheet>
    </div>
  );
}

const menuRow =
  'flex min-h-9 w-full items-center gap-2 rounded-control px-2 text-start text-body-sm text-fg hover:bg-surface-hover [@media(pointer:coarse)]:min-h-11';

/** The server's dates; while another period loads, the name of the one just chosen. */
function PeriodText({ range }: { range: string }) {
  const t = useT(views);
  const { view, isPending } = useNav();
  return (
    <>
      <span className="sr-only">{t('toolbar.period')}: </span>
      {isPending && view.period !== 'custom' ? t(`periods.${view.period}`) : range}
    </>
  );
}

function PeriodPanel({ id, close }: { id: string; close: () => void }) {
  const t = useT(views);
  const { view, set } = useNav();
  const [from, setFrom] = useState(view.from ?? '');
  const [to, setTo] = useState(view.to ?? '');
  return (
    <>
      <ul>
        {PERIODS.filter((p) => p !== 'custom').map((p) => {
          const on = view.period === p;
          return (
            <li key={p}>
              <button
                type="button"
                aria-pressed={on}
                className={cn(menuRow, 'justify-between', on && 'font-medium')}
                onClick={() => {
                  close();
                  if (!on) set({ period: p, from: undefined, to: undefined });
                }}
              >
                {t(`periods.${p}`)}
                {on ? <Check className="h-4 w-4" aria-hidden="true" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <form
        className="mt-2 space-y-2 border-t border-line-rule px-2 pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!from || !to) return;
          const [a, b] = from <= to ? [from, to] : [to, from];
          close();
          set({ period: 'custom', from: a, to: b });
        }}
      >
        <p className="text-caption font-medium text-fg-secondary">{t('periods.custom')}</p>
        {(
          [
            ['from', from, setFrom],
            ['to', to, setTo],
          ] as const
        ).map(([key, value, onValue]) => (
          <div key={key} className="flex items-baseline justify-between gap-2 text-body-sm text-fg">
            <label htmlFor={`${id}-${key}`}>{t(`toolbar.${key}`)}</label>
            <DateField id={`${id}-${key}`} required value={value} onValueChange={(d) => onValue(d ?? '')} className="w-40" inputClassName={rowControl} />
          </div>
        ))}
        <button type="submit" className={chip}>
          {t('toolbar.apply')}
        </button>
      </form>
    </>
  );
}

/** A bar button and the panel under it: Esc or a press outside closes it, and focus returns to the button. */
function BarPopover({
  label,
  name,
  icon,
  chevron = false,
  end = false,
  sheet = false,
  open: controlled,
  onOpenChange,
  className,
  testId,
  children,
}: {
  /** Visible words; none → an icon button named by `name`. */
  label?: ReactNode;
  name: string;
  icon: ReactNode;
  chevron?: boolean;
  /** The panel hangs from the button's end edge. */
  end?: boolean;
  /** The button opens a sheet drawn by the caller: no panel here. */
  sheet?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  testId: string;
  children: (close: () => void) => ReactNode;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const shown = open && !sheet;

  useEffect(() => {
    if (!shown) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [shown, setOpen]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div
      ref={root}
      // The period may shorten on a narrow phone; the other names never do.
      className={cn('relative', chevron ? 'min-w-0' : 'shrink-0')}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !shown) return;
        e.stopPropagation();
        close();
      }}
    >
      <button
        ref={trigger}
        type="button"
        data-testid={testId}
        aria-haspopup={sheet ? 'dialog' : undefined}
        aria-expanded={open}
        aria-controls={shown ? panelId : undefined}
        aria-label={label ? undefined : name}
        title={label ? undefined : name}
        onClick={() => setOpen(!open)}
        className={cnMerge(rowButton, 'max-w-full', !label && 'px-2.5')}
      >
        {icon}
        {label ? <span className="min-w-0 truncate">{label}</span> : null}
        {chevron ? <ChevronDown className={cn('h-4 w-4 shrink-0 transition-transform duration-short ease-standard', open && 'rotate-180')} aria-hidden="true" /> : null}
      </button>
      {shown ? (
        <div
          id={panelId}
          role="group"
          aria-label={name}
          data-focus="inset"
          className={cn(
            'absolute top-full z-40 mt-1 max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-card bg-surface p-2 shadow-e2 ring-1 ring-line-rule',
            end ? 'end-0' : 'start-0',
            className,
          )}
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}

/** "דליפה לפי [ספק]": the heading of the list and the choice in it. */
export function ViewGroupPicker({ label }: { label: string }) {
  const t = useT(views);
  const { view, set } = useNav();
  return (
    <div className="flex items-center gap-2">
      <h3 className="text-title-sm text-fg">{label}</h3>
      <select
        aria-label={label}
        data-testid="view-group"
        className={cnMerge(selectCls, 'rounded-control')}
        value={view.group}
        onChange={(e) => set({ group: e.target.value as ViewState['group'] })}
      >
        {GROUPS.map((g) => (
          <option key={g} value={g}>
            {t(`groups.${g}`)}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Bars, line or table: the same rows in another shape. */
export function ViewChartPicker() {
  const t = useT(views);
  const { view, set } = useNav();
  return (
    <Segmented
      label={t('toolbar.chart')}
      value={view.chart}
      onChange={(v) => set({ chart: v as ViewState['chart'] })}
      options={CHARTS.map((c) => ({ value: c, label: t(`charts.${c}`), icon: c === 'bar' ? BarChart3 : c === 'line' ? LineChart : Table2 }))}
    />
  );
}
