'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Bookmark,
  CalendarRange,
  ChevronDown,
  Download,
  Filter,
  GitCompareArrows,
  RotateCcw,
  Rows3,
  SlidersHorizontal,
  X,
  Rows4,
  Trash2,
} from 'lucide-react';
import { useLocale, useT } from '@/lib/i18n/client';
import { views } from '@/lib/i18n/messages/views';
import { approvals } from '@/lib/i18n/messages/approvals';
import type { MessageKey } from '@/lib/i18n/translate';
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import { cn, cnMerge } from '../cn';
import { DateField } from '../form/DateField';
import { Select, rowControl } from '../Input';
import { useRise } from '../overlay/rise';
import { downloadCsv, type CsvColumn, type CsvRow } from './csv';
import { deleteSavedView, listSavedViews, saveView, type SavedView } from './savedViews';
import {
  COMPARES,
  DEFAULT_VIEW,
  DENSITIES,
  DISCREPANCY_TYPES,
  PERIODS,
  SEVERITIES,
  STATUSES,
  hasFilters,
  resetView,
  serializeView,
  type ViewFilters,
  type ViewState,
} from './state';
import { useViewNav } from './useViewNav';

export type FilterName = 'supplier' | 'category' | 'type' | 'severity' | 'status';

export interface ViewToolbarProps {
  /** Saved-views + CSV namespace, e.g. 'overview', 'leaks', 'approvals'. */
  page: string;
  /** The server-parsed view (the URL is the source of truth). */
  view: ViewState;
  period?: boolean;
  compare?: boolean;
  /**
   * The density switch ("רגיל / צפוף"): an explicit choice for this view, in the address (`d`). Its
   * default is the device's display preference when the page parses with
   * `parseView(searchParams, await viewDefaults(role))` (`views/defaults.ts`); the address omits `d`
   * while the choice equals that default.
   */
  density?: boolean;
  saved?: boolean;
  filters?: FilterName[];
  /** Severities offered (approvals also has `info`). */
  severities?: readonly string[];
  /** Filter options (owner.viewOptions). */
  options?: { suppliers: { id: string; name: string; nameEn: string | null }[]; categories: string[] };
  /** The current view's rows for CSV export (omit to hide the button). */
  exportData?: { columns: CsvColumn[]; rows: CsvRow[] };
  /** The approvals desk only, whose row is decided apart: it stands in a frame, with the small buttons. */
  framed?: boolean;
}

// The toolbar's buttons are SPEC §5's small secondary button (32 px, 13 px text, white on the line-strong edge, --sunken
// on hover); its filters are the kit's filter chip (a pill). Variants are merged (cnMerge), so a later class wins.
export const chip =
  'inline-flex min-h-8 items-center gap-1.5 rounded-control border border-line-strong bg-surface px-3 text-sub font-medium text-fg transition-colors duration-micro ease-standard hover:bg-surface-sunken [@media(pointer:coarse)]:min-h-11';
/** A button of the row over a page's figures, as high as the fields beside it (`rowControl`). */
export const rowButton = cnMerge(chip, 'min-h-9 text-body-sm');
/** The dates of the row: as wide as one date, and in a phone's sheet as the sheet. What is wrong with one is a line under both. */
const rowDate = 'max-lg:flex-1 lg:w-36 lg:[&>p]:w-max';
const rowDates = 'inline-flex flex-wrap items-start gap-1.5 lg:[&>div:has(>p)~div>p]:hidden';
export const selectCls =
  'rounded-xl border border-line-strong bg-surface py-1.5 pe-8 ps-3 text-sm text-ink';
const popover =
  'absolute top-full z-40 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-card bg-surface p-3 shadow-e2 ring-1 ring-line-rule start-0';

/**
 * The reusable dashboard view bar, in the order of every row over a list: what the page shows (period, compare,
 * filters), then the export and the saved views. One height, no frame. Every change navigates
 * (router.replace) to the serialized URL, so the server re-renders the view and
 * the link is shareable. Each page opts into the controls it supports.
 */
export function ViewToolbar(props: ViewToolbarProps) {
  const { page } = props;
  const t = useT(views);
  // Fixed per page, not useId() (see app/dashboard/search.tsx): one toolbar per page.
  const id = `view-toolbar-${page}`;
  const { view, isPending, announcement, pathname, go, set, setFilter } = useViewNav(props.view);
  const [sheetOpen, setSheetOpen] = useState(false);

  const [from, setFrom] = useState(view.from ?? '');
  const [to, setTo] = useState(view.to ?? '');
  const [customOpen, setCustomOpen] = useState(view.period === 'custom');
  useEffect(() => {
    setFrom(view.from ?? '');
    setTo(view.to ?? '');
    setCustomOpen(view.period === 'custom');
  }, [view.from, view.to, view.period]);

  const enabled = props.filters ?? [];
  const button = props.framed ? chip : rowButton;

  function onPeriod(value: string) {
    if (value === 'custom') {
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    set({ period: value as ViewState['period'], from: undefined, to: undefined });
  }

  function applyCustom(e: React.FormEvent) {
    e.preventDefault();
    if (!from || !to) return;
    const [a, b] = from <= to ? [from, to] : [to, from];
    set({ period: 'custom', from: a, to: b });
  }

  const activeCount =
    (view.period !== DEFAULT_VIEW.period ? 1 : 0) +
    (view.compare !== DEFAULT_VIEW.compare ? 1 : 0) +
    (Object.values(view.filters) as string[][]).filter((v) => v.length > 0).length;

  const controls = (sfx: string) => (
    <>
      {props.period ? (
        <label className="inline-flex items-center gap-1.5">
          <CalendarRange className="h-4 w-4 text-subtle" aria-hidden="true" />
          <span className="sr-only">{t('toolbar.period')}</span>
          <Select
            fullWidth={false}
            className={rowControl}
            value={customOpen ? 'custom' : view.period}
            onChange={(e) => onPeriod(e.target.value)}
          >
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                {t(`periods.${p}`)}
              </option>
            ))}
          </Select>
        </label>
      ) : null}

      {props.period && customOpen ? (
        <form onSubmit={applyCustom} className={rowDates}>
          <label className="sr-only" htmlFor={`${id}${sfx}-from`}>
            {t('toolbar.from')}
          </label>
          <DateField
            id={`${id}${sfx}-from`}
            value={from}
            onValueChange={(d) => setFrom(d ?? '')}
            className={rowDate}
            inputClassName={rowControl}
            required
          />
          <span className="leading-9 text-subtle [@media(pointer:coarse)]:leading-[2.75rem]" aria-hidden="true">
            –
          </span>
          <label className="sr-only" htmlFor={`${id}${sfx}-to`}>
            {t('toolbar.to')}
          </label>
          <DateField
            id={`${id}${sfx}-to`}
            value={to}
            onValueChange={(d) => setTo(d ?? '')}
            className={rowDate}
            inputClassName={rowControl}
            required
          />
          <button type="submit" className={button}>
            {t('toolbar.apply')}
          </button>
        </form>
      ) : null}

      {props.compare ? (
        <label className="inline-flex items-center gap-1.5">
          <GitCompareArrows className="h-4 w-4 text-subtle" aria-hidden="true" />
          <span className="sr-only">{t('toolbar.compare')}</span>
          <Select
            fullWidth={false}
            className={rowControl}
            value={view.compare}
            onChange={(e) => set({ compare: e.target.value as ViewState['compare'] })}
          >
            {COMPARES.map((c) => (
              <option key={c} value={c}>
                {t(`compares.${c}`)}
              </option>
            ))}
          </Select>
        </label>
      ) : null}

      <ViewFilterList view={view} setFilter={setFilter} enabled={enabled} options={props.options} severities={props.severities} button={button} />
      {hasFilters(view) ? (
        <button
          type="button"
          className={cnMerge(button, 'border-transparent bg-transparent')}
          onClick={() => go({ ...view, filters: DEFAULT_VIEW.filters })}
        >
          <Filter className="h-4 w-4" aria-hidden="true" />
          {t('toolbar.clearFilters')}
        </button>
      ) : null}

      <div className="ms-auto flex flex-wrap items-center gap-2">
        {props.density ? (
          <Segmented
            label={t('toolbar.density')}
            value={view.density}
            onChange={(v) => set({ density: v as ViewState['density'] })}
            options={DENSITIES.map((d) => ({
              value: d,
              label: t(`densities.${d}`),
              icon: d === 'comfortable' ? Rows3 : Rows4,
            }))}
          />
        ) : null}
        {props.exportData ? (
          <button
            type="button"
            className={button}
            onClick={() =>
              downloadCsv(
                `restomatch-${page}-${new Date().toISOString().slice(0, 10)}`,
                props.exportData!.columns,
                props.exportData!.rows,
              )
            }
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            {t('toolbar.export')}
          </button>
        ) : null}
        {props.saved ? (
          <details className="group relative">
            <summary className={cnMerge(button, 'cursor-pointer list-none [&::-webkit-details-marker]:hidden')}>
              <Bookmark className="h-4 w-4" aria-hidden="true" />
              {t('toolbar.saved')}
              <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className={cn(popover, 'end-0 start-auto')}>
              <SavedViewsPanel page={page} view={view} pathname={pathname} inputId={`${id}${sfx}-save`} />
            </div>
          </details>
        ) : null}
        <button
          type="button"
          className={cnMerge(button, 'border-transparent bg-transparent', props.framed ? 'px-2' : 'px-2.5')}
          onClick={() => go(resetView(view))}
          aria-label={t('toolbar.reset')}
          title={t('toolbar.reset')}
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </>
  );

  return (
    <div className="mb-6 print:hidden" data-pending={isPending || undefined}>
      {/* Below lg: ONE "תצוגה · N" button; every control lives in a bottom sheet, so the
          T1 figure stays in the first viewport on a phone (leaks-10, command-06). */}
      <div className="flex flex-wrap items-center gap-2 lg:hidden">
        <button
          type="button"
          className={cnMerge(chip, 'min-h-11')}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          onClick={() => setSheetOpen(true)}
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          {activeCount > 0 ? t('toolbar.viewCount', { count: activeCount }) : t('toolbar.view')}
        </button>
        {hasFilters(view) ? (
          <button
            type="button"
            className={cnMerge(chip, 'min-h-11 border-transparent bg-transparent')}
            onClick={() => go({ ...view, filters: DEFAULT_VIEW.filters })}
          >
            <Filter className="h-4 w-4" aria-hidden="true" />
            {t('toolbar.clearFilters')}
          </button>
        ) : null}
      </div>
      <div
        role="toolbar"
        aria-label={t('toolbar.label')}
        className={cn('hidden flex-wrap gap-2 lg:flex', props.framed ? 'items-center rounded-2xl border border-line bg-surface/70 p-2.5' : 'items-start')}
      >
        {controls('')}
      </div>
      {isPending ? <div className="mt-1 h-0.5 w-full animate-pulse rounded-full bg-primary/50" aria-hidden="true" /> : null}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      <ViewSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={t('toolbar.label')} closeLabel={t('toolbar.close')}>
        <div role="toolbar" aria-label={t('toolbar.label')} className="flex flex-col items-stretch gap-3 [&_select]:w-full">
          {controls('-sheet')}
        </div>
      </ViewSheet>
    </div>
  );
}

/** The view's filters, one control each; `inline` opens the choices in the flow (inside a panel) and not over it. */
export function ViewFilterList({
  view,
  setFilter,
  enabled,
  options,
  severities,
  inline = false,
  button = chip,
}: {
  view: ViewState;
  setFilter: <K extends keyof ViewFilters>(key: K, values: ViewFilters[K]) => void;
  enabled: FilterName[];
  options?: ViewToolbarProps['options'];
  severities?: readonly string[];
  inline?: boolean;
  /** The buttons of the row the filters stand in. */
  button?: string;
}) {
  const t = useT(views);
  const ta = useT(approvals);
  const locale = useLocale();
  const typeLabel = (v: string) => ta(`types.${v}.label` as MessageKey<typeof approvalsHe>);
  const sevLabel = (v: string) => ta(`severity.${v}` as MessageKey<typeof approvalsHe>);
  const statusLabel = (v: string) => ta(`resolution.${v}` as MessageKey<typeof approvalsHe>);
  return (
    <>
      {enabled.includes('supplier') && options?.suppliers.length ? (
        <MultiFilter
          label={t('filterNames.supplier')}
          selected={view.filters.supplierIds}
          options={options.suppliers.map((s) => ({ value: s.id, label: locale === 'en' && s.nameEn?.trim() ? s.nameEn : s.name }))}
          onChange={(v) => setFilter('supplierIds', v)}
          record
          allLabel={t('toolbar.all')}
          inline={inline}
          button={button}
          countLabel={(n) => t('toolbar.selected', { count: n })}
        />
      ) : null}
      {enabled.includes('category') && options?.categories.length ? (
        <MultiFilter
          label={t('filterNames.category')}
          selected={view.filters.categories}
          options={options.categories.map((c) => ({ value: c, label: c }))}
          onChange={(v) => setFilter('categories', v)}
          record
          allLabel={t('toolbar.all')}
          inline={inline}
          button={button}
          countLabel={(n) => t('toolbar.selected', { count: n })}
        />
      ) : null}
      {enabled.includes('type') ? (
        <MultiFilter
          label={t('filterNames.type')}
          selected={view.filters.types}
          options={DISCREPANCY_TYPES.map((v) => ({ value: v, label: typeLabel(v) }))}
          onChange={(v) => setFilter('types', v as ViewFilters['types'])}
          allLabel={t('toolbar.all')}
          inline={inline}
          button={button}
          countLabel={(n) => t('toolbar.selected', { count: n })}
        />
      ) : null}
      {enabled.includes('severity') ? (
        <MultiFilter
          label={t('filterNames.severity')}
          selected={view.filters.severities}
          options={(severities ?? SEVERITIES).map((v) => ({ value: v, label: sevLabel(v) }))}
          onChange={(v) => setFilter('severities', v as ViewFilters['severities'])}
          allLabel={t('toolbar.all')}
          inline={inline}
          button={button}
          countLabel={(n) => t('toolbar.selected', { count: n })}
        />
      ) : null}
      {enabled.includes('status') ? (
        <MultiFilter
          label={t('filterNames.status')}
          selected={view.filters.statuses}
          options={STATUSES.map((v) => ({ value: v, label: statusLabel(v) }))}
          onChange={(v) => setFilter('statuses', v as ViewFilters['statuses'])}
          allLabel={t('toolbar.all')}
          inline={inline}
          button={button}
          countLabel={(n) => t('toolbar.selected', { count: n })}
        />
      ) : null}
    </>
  );
}

/** The saved views of a page (this browser only) and the form that saves the current one. */
export function SavedViewsPanel({ page, view, pathname, inputId }: { page: string; view: ViewState; pathname: string; inputId: string }) {
  const t = useT(views);
  const [saved, setSaved] = useState<SavedView[]>([]);
  const [saveName, setSaveName] = useState('');
  useEffect(() => {
    setSaved(listSavedViews(page));
  }, [page]);
  return (
    <>
      {saved.length === 0 ? (
        <p className="px-1 py-2 text-xs text-muted">{t('toolbar.noSaved')}</p>
      ) : (
        <ul className="mb-2 max-h-56 space-y-1 overflow-y-auto">
          {saved.map((s) => (
            <li key={s.name} className="flex items-center justify-between gap-2">
              <Link
                href={s.query ? `${pathname}?${s.query}` : pathname}
                className="min-w-0 truncate rounded-lg px-2 py-1 text-sm text-ink hover:bg-surface-hover"
              >
                {s.name}
              </Link>
              <button
                type="button"
                aria-label={`${t('toolbar.delete')}: ${s.name}`}
                className="rounded-lg p-1 text-subtle hover:text-danger"
                onClick={() => setSaved(deleteSavedView(page, s.name))}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex items-center gap-2 border-t border-line pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          const q = serializeView(view, new URLSearchParams(window.location.search));
          q.delete('tv');
          setSaved(saveView(page, saveName, q.toString()));
          setSaveName('');
        }}
      >
        <label className="sr-only" htmlFor={inputId}>
          {t('toolbar.saveName')}
        </label>
        <input
          id={inputId}
          value={saveName}
          onChange={(e) => setSaveName(e.target.value)}
          placeholder={t('toolbar.saveCurrent')}
          maxLength={60}
          className={cn(selectCls, 'min-w-0 flex-1 pe-3')}
        />
        <button type="submit" disabled={!saveName.trim()} className={cnMerge(chip, 'disabled:opacity-45')}>
          {t('toolbar.save')}
        </button>
      </form>
      <p className="mt-1.5 px-1 text-xs text-subtle">{t('toolbar.savedHint')}</p>
    </>
  );
}

/** The phone sheet: a modal <dialog> (focus stays inside, Esc closes), anchored to the bottom. */
export function ViewSheet({
  open,
  onClose,
  title,
  closeLabel,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  closeLabel: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const rise = useRise(ref, open);
  useEffect(() => {
    const d = ref.current;
    if (!d || typeof d.showModal !== 'function') return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  // The sheet is phone-only (lg:hidden). Widening past lg while it is open would
  // leave a hidden MODAL dialog — the whole page inert — so it closes itself.
  useEffect(() => {
    if (!open || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => {
      if (mq.matches) onClose();
    };
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [open, onClose]);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      {...rise.props}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="rm-rise fixed inset-x-0 bottom-0 top-auto m-0 max-h-[85vh] w-full max-w-none overflow-y-auto rounded-t-overlay bg-surface p-0 text-ink shadow-e3 backdrop:bg-black/40 lg:hidden"
    >
      {rise.keep(open ? (
        <div className="p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-line-strong" aria-hidden="true" />
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-ink">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-11 items-center gap-1 rounded-xl px-3 text-sm font-semibold text-muted hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden="true" />
              {closeLabel}
            </button>
          </div>
          {children}
        </div>
      ) : null)}
    </dialog>
  );
}

function MultiFilter({
  label,
  selected,
  options,
  onChange,
  record = false,
  inline = false,
  button,
  allLabel,
  countLabel,
}: {
  label: string;
  selected: string[];
  options: { value: string; label: string }[];
  onChange: (values: string[]) => void;
  /** The options are the tenant's own rows (suppliers, categories): data, not copy (W2-16 [data-record]). */
  record?: boolean;
  /** The choices open in the flow, under the control (inside a panel or a sheet). */
  inline?: boolean;
  button: string;
  allLabel: string;
  countLabel: (n: number) => string;
}) {
  const active = selected.length > 0;
  const summary =
    selected.length === 1
      ? (options.find((o) => o.value === selected[0])?.label ?? countLabel(1))
      : active
        ? countLabel(selected.length)
        : allLabel;
  return (
    <details
      className="group relative"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        const d = e.currentTarget;
        if (!d.open) return;
        e.preventDefault();
        e.stopPropagation();
        d.open = false;
        d.querySelector('summary')?.focus();
      }}
    >
      <summary
        className={cnMerge(
          button,
          'cursor-pointer list-none rounded-pill [&::-webkit-details-marker]:hidden',
          // as the kit's FilterChip: an applied filter reads in medium weight, never in the action colour
          active ? 'font-medium' : 'font-normal',
          inline && 'w-full rounded-control',
        )}
      >
        <span className="text-xs text-subtle">{label}:</span>
        <span className={cn('truncate', inline ? 'min-w-0 flex-1' : 'max-w-[10rem]')}>{summary}</span>
        <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <fieldset className={inline ? 'mt-1' : popover}>
        <legend className="sr-only">{label}</legend>
        <ul className="max-h-64 space-y-0.5 overflow-y-auto" data-record={record ? '' : undefined}>
          {options.map((o) => {
            const on = selected.includes(o.value);
            return (
              <li key={o.value}>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onChange(on ? selected.filter((v) => v !== o.value) : [...selected, o.value])}
                    className="h-4 w-4 accent-primary"
                  />
                  <span className="min-w-0 truncate">{o.label}</span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>
    </details>
  );
}

export function Segmented({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string; icon: React.ComponentType<{ className?: string }> }[];
  onChange: (value: string) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-control bg-surface-sunken p-0.5"
      onKeyDown={(e) => {
        const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
        if (!keys.includes(e.key)) return;
        e.preventDefault();
        const i = Math.max(0, options.findIndex((o) => o.value === value));
        const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
        const forward = e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
        const next =
          e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : (i + (forward ? 1 : -1) + options.length) % options.length;
        onChange(options[next]!.value);
        (e.currentTarget.querySelectorAll('[role="radio"]')[next] as HTMLElement | undefined)?.focus();
      }}
    >
      {options.map((o) => {
        const on = o.value === value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            title={o.label}
            onClick={() => onChange(o.value)}
            className={cn(
              // The kit's SegmentedControl: 28 px buttons in a 2 px track (44 px on a phone); the pressed one white with an ink ring.
              'inline-flex min-h-7 items-center gap-1 rounded-md px-2 text-sub font-medium transition-colors duration-micro ease-standard [@media(pointer:coarse)]:min-h-11',
              on ? 'bg-surface text-fg shadow-e1 ring-1 ring-inset ring-fg forced-colors:outline forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[color:Highlight]' : 'text-fg-secondary hover:text-fg',
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}
