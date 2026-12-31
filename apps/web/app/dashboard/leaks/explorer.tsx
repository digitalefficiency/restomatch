import Link from 'next/link';
import { Minus, TrendingDown, TrendingUp } from 'lucide-react';
import { vatBasisOf } from '@restomatch/api';
import { LEAK_EXCLUDED_TYPES } from '@restomatch/charts';
import { heroWithMoney } from '@/lib/heroMoney';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatDate, formatNumber, formatPercent } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { views as viewsNs } from '@/lib/i18n/messages/views';
import { leaks as leaksNs } from '@/lib/i18n/messages/leaks';
import { approvals as approvalsNs } from '@/lib/i18n/messages/approvals';
import { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import { overview as overviewNs } from '@/lib/i18n/messages/overview';
import { cn } from '@/lib/components';
import { DrillLink } from '@/lib/components/drill';
import { StatusDot } from '@/lib/components/feedback';
import { HeroFold, THIN_BASE_INVOICES, agorotOf, heroDelta, heroMonthKey, showsPct } from '@/lib/components/hero';
import { HERO_LINK } from '@/lib/components/hero/classes';
import {
  BreakdownChart,
  DeltaBadge,
  TvMode,
  ViewBar,
  ViewChartPicker,
  ViewGroupPicker,
  ViewNavProvider,
  hasFilters,
  isThinBase,
  rangeLabel,
  serializeView,
  toViewInput,
  type ViewState,
} from '@/lib/components/views';
import { discrepancyLabel, displayName } from '../approvals/vocab';
import { CalcRows, type CalcBasis } from '../home/calc-rows';
import { LeakStateNote, leakStateOf } from './leak-state';
import { leakRows } from './rows';
import { noDataCtaFor } from './states';

/** The VAT basis of every kind of gap, as the server measures them (the home's calculation says it the same way). */
const BASIS_BY_TYPE: Record<string, CalcBasis> = Object.fromEntries(Object.keys(approvalsHe.types).map((type) => [type, vatBasisOf(type)]));

/**
 * The leak screen's number and its list, for any period (UNSLOP-04, item 11): one row of controls, one
 * card in the owner home's words (the leak, its share, the change, "איך הגענו לסכום?"), and the leak by
 * supplier / category / product / kind of gap with each change in shekels. Finance roles only
 * (owner.leakGrouped is financeProcedure); the page that mounts it is finance-gated.
 * The number is whole shekels with the exact figure in its title; the rows under it are at 2 dp with a
 * totals row, so what is added up on screen is what the number says.
 */
export async function LeakExplorer({ view }: { view: ViewState }) {
  const caller = await createServerCaller();
  const [t, tl, ta, th, locale] = await Promise.all([getT(viewsNs), getT(leaksNs), getT(approvalsNs), getT(overviewNs), getLocale()]);
  const input = toViewInput(view);
  const [summary, grouped, options] = await Promise.all([
    caller.owner.leakSummary({ view: input, compare: view.compare }),
    caller.owner.leakGrouped({ view: input, groupBy: view.group, compare: view.compare }),
    caller.owner.viewOptions(),
  ]);
  const breakdownQuery = serializeView(view).toString();
  const breakdownHref = `/dashboard/leaks/breakdown${breakdownQuery ? `?${breakdownQuery}` : ''}`;
  // H-11: a stripped (no-₪) summary never reaches this finance view; if it did, render nothing.
  const cur = heroWithMoney(summary.current);
  if (!cur) return null;
  const prevMoney = summary.previous ? heroWithMoney(summary.previous) : null;
  // As on the home: a period in which nothing was checked is no base, even when it has invoices.
  const prev = prevMoney && prevMoney.matchedInvoiceCount > 0 ? prevMoney : null;
  // A comparison period with almost no data gets a calm ₪ difference, not a % alarm.
  const thinBase = prev ? isThinBase(cur.spendIls, prev.spendIls) : false;
  const whole = (v: number) => formatIls(v, { locale });
  const exact = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
  const state = leakStateOf(cur);
  const labelOf = (key: string, label: string | null, labelEn: string | null) => {
    if (!key) return t('explorer.other');
    if (view.group === 'type') return discrepancyLabel(ta, key);
    if (view.group === 'category') return label ?? key;
    return displayName(locale, label, labelEn) || t('explorer.other');
  };
  // An empty comparison period (no checked invoices) has no base: "—", never a rise from ₪0.
  const { rows, hasOther } = leakRows(grouped, prev !== null);
  const chartRows = rows.map((r) => {
    // The remainder of a long list: its own word (not "ללא שיוך"), and no count (the server counts its groups, not its gaps).
    const rest = hasOther && r === rows[rows.length - 1];
    return {
      key: r.key || '∅',
      label: rest ? t('explorer.rest') : labelOf(r.key, r.label, r.labelEn),
      value: r.leakIls,
      count: rest ? undefined : r.count,
      previous: r.previousIls,
    };
  });
  const linesTotal =
    (grouped.rows.reduce((s, r) => s + Math.round(r.leakIls * 100), 0) + Math.round(grouped.otherIls * 100)) / 100;
  const groupName = t(`groups.${view.group}`);
  const range = rangeLabel(view.period, cur.monthStart, cur.monthEnd, locale);
  const leakLabel = view.period === 'this_month' ? t('kpis.leakMonth') : t('kpis.leak');
  const top = chartRows
    .filter((r) => r.value > 0)
    .slice(0, 3)
    .map((r) => `${r.label} ${exact(r.value)}`)
    .join(', ');

  // Against what, in words: the same days of last month, a whole month by name, or the dates themselves.
  const monthName = (iso: string, year = false) => formatDate(iso, locale, { month: 'long', ...(year ? { year: 'numeric' as const } : {}) });
  const against = !prev
    ? null
    : view.period === 'this_month'
      ? th('hero.delta.vsSameDays', { month: monthName(prev.monthStart, view.compare === 'yoy') })
      : view.period === 'last_month'
        ? t('delta.vsMonth', { month: monthName(prev.monthStart, view.compare === 'yoy') })
        : t('delta.vsRange', { range: rangeLabel('custom', prev.monthStart, prev.monthEnd, locale) });
  const delta = view.compare === 'off' ? null : heroDelta(cur, prev);
  // What is read decides: a change shown as 0 ₪ is no rise.
  const change = delta && Math.round(Math.abs(delta.amountIls)) === 0 ? { ...delta, direction: 'same' as const } : delta;
  const changePct = change?.pct != null && !thinBase ? ` (${formatNumber(Math.abs(change.pct), locale, { style: 'percent', maximumFractionDigits: 0 })})` : '';
  const pct = showsPct(cur) && cur.leakPct != null ? formatPercent(cur.leakPct, locale, 1) : null;
  const filtered = hasFilters(view);
  // The rows of the calculation come from the month's report: only for one whole, unfiltered month.
  const calcMonth = !filtered && (view.period === 'this_month' || view.period === 'last_month') ? heroMonthKey(cur.monthStart, cur.monthEnd) : null;

  return (
    <section className="mb-12" aria-labelledby="leak-explorer">
      <ViewNavProvider view={view}>
        <ViewBar
          page="leaks"
          range={range}
          filters={['supplier', 'category', 'type', 'severity', 'status']}
          options={options}
          exportData={{
            columns: [
              { key: 'item', label: groupName },
              { key: 'leak', label: t('explorer.colLeak') },
              { key: 'count', label: t('explorer.colCount') },
              ...(grouped.previous ? [{ key: 'previous', label: t('explorer.colPrev') }] : []),
            ],
            rows: chartRows.map((r) => ({ item: r.label, leak: r.value, count: r.count ?? null, previous: r.previous })),
          }}
        />

        <TvMode active={view.tv}>
          <div
            data-view-region
            data-view-summary={t('explorer.summary', {
              range,
              leak: exact(cur.leakIls),
              invoices: cur.matchedInvoiceCount,
            })}
            className="aria-busy:opacity-60 motion-safe:transition-opacity"
          >
            {state === 'noData' ? (
              <>
                <h2 id="leak-explorer" className="sr-only">{`${leakLabel}, ${range}`}</h2>
                <LeakStateNote
                  state="noData"
                  labels={{ title: tl('states.noData'), hint: tl('states.noDataHint') }}
                  cta={noDataCtaFor(((await auth())?.user as { role?: string } | undefined)?.role, tl('states.noDataCta'))}
                />
              </>
            ) : (
              <div className="rounded-card border border-line-rule bg-surface px-4 pt-4 shadow-e1 sm:px-6 sm:pt-5" data-testid="leak-card" data-state={state}>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                  {state === 'leak' ? <StatusDot tone="leak" /> : null}
                  <h2 id="leak-explorer" className="text-body font-medium text-fg">
                    {leakLabel}
                  </h2>
                  <span className="text-body-sm text-fg-tertiary">
                    {view.period === 'this_month' ? th('hero.period', { month: monthName(cur.monthStart) }) : range}
                    {filtered ? ` · ${t('filteredNote')}` : null}
                  </span>
                </div>

                {/* T1 — the leak: whole shekels, the exact figure in the title (and read out); a door to the rows that sum to it. */}
                <p className="mt-1 text-metric-hero text-fg" title={exact(cur.leakIls)} data-testid="explorer-leak" data-amount={cur.leakIls}>
                  <bdi>
                    {state === 'clean' ? (
                      whole(cur.leakIls)
                    ) : (
                      <DrillLink href={breakdownHref} totalAgorot={agorotOf(cur.leakIls)} label={leakLabel} rows={cur.invoicesWithLeak}>
                        {whole(cur.leakIls)}
                      </DrillLink>
                    )}
                  </bdi>
                  <span className="sr-only"> ({exact(cur.leakIls)})</span>
                </p>

                {cur.spendIls > 0 ? (
                  <p className="mt-1 text-body tabular-nums text-fg-secondary" data-testid="explorer-pct">
                    {pct ? (
                      <>
                        <b className="font-semibold text-fg">{pct}</b> {th('hero.pctOfChecked')}
                      </>
                    ) : null}
                    {th(pct ? 'hero.pctBase' : 'hero.spendBase', { spend: whole(cur.spendIls) })}
                  </p>
                ) : null}
                {!pct && cur.matchedInvoiceCount < THIN_BASE_INVOICES ? (
                  <p className="mt-0.5 text-caption text-fg-tertiary">{th('hero.thinBase', { count: cur.matchedInvoiceCount })}</p>
                ) : null}

                {view.compare === 'off' ? null : change && against ? (
                  <p
                    className={cn(
                      'mt-1.5 flex items-start gap-x-1.5 text-body-sm tabular-nums',
                      change.direction === 'same' || thinBase ? 'text-fg-secondary' : change.direction === 'down' ? 'font-medium text-gold' : 'font-medium text-fg',
                    )}
                    data-testid="explorer-delta"
                    data-direction={change.direction}
                  >
                    <ChangeIcon direction={change.direction} bad={change.direction === 'up' && !thinBase} />
                    <span className="min-w-0">
                      {change.direction === 'same'
                        ? th('hero.delta.same')
                        : `${th(change.direction === 'up' ? 'hero.delta.upBy' : 'hero.delta.downBy', { amount: whole(change.amountIls) })}${changePct}`}{' '}
                      {against}
                    </span>
                  </p>
                ) : (
                  <p className="mt-1.5 text-caption text-fg-tertiary" data-testid="explorer-delta" data-direction="none">
                    {th('hero.delta.none')}
                  </p>
                )}

                <HeroFold
                  className="mt-4"
                  line={
                    <span className="tabular-nums" data-testid="explorer-checked">
                      {state === 'clean'
                        ? th('hero.clean', { count: cur.matchedInvoiceCount })
                        : th('hero.checkedLine', { total: cur.matchedInvoiceCount, withLeak: cur.invoicesWithLeak })}
                    </span>
                  }
                  label={th('needs.why')}
                  panelLabel={th('hero.calcAria')}
                  testId="explorer-why"
                  toggleTestId="explorer-why-toggle"
                  regionClassName="-mx-4 sm:-mx-6"
                  panelClassName="border-t border-line-rule bg-surface-sunken px-4 pb-4 pt-3.5 sm:px-6 sm:pb-5 sm:pt-4"
                >
                  {calcMonth && state === 'leak' ? (
                    <CalcRows
                      month={calcMonth}
                      heroMonthStart={cur.monthStart}
                      heroAgorot={agorotOf(cur.leakIls)}
                      basisByType={BASIS_BY_TYPE}
                      basisWords={{ excl: tl('claims.basis.excl'), incl: tl('claims.basis.incl'), vat: tl('claims.basis.vat'), mixed: tl('claims.mixedBasis') }}
                      locale={locale}
                    />
                  ) : null}
                  {prev && against && view.compare !== 'off' ? (
                    <div className="mt-3 text-body-sm first:mt-0" data-testid="explorer-changes">
                      <h3 className="font-medium text-fg-secondary">{t('explorer.changes', { against })}</h3>
                      <dl className="mt-1 max-w-md">
                        <ChangeRow label={t('kpis.pct')} value={cur.leakPct != null ? formatPercent(cur.leakPct, locale, 1) : '—'}>
                          <DeltaBadge current={cur.leakPct ?? 0} previous={prev.leakPct ?? 0} compare={view.compare} thinBase={thinBase} kind="ratio" bare />
                        </ChangeRow>
                        <ChangeRow label={t('kpis.spend')} value={whole(cur.spendIls)}>
                          <DeltaBadge current={cur.spendIls} previous={prev.spendIls} compare={view.compare} thinBase={thinBase} neutral bare />
                        </ChangeRow>
                        <ChangeRow label={t('kpis.invoices')} value={formatNumber(cur.invoicesWithLeak, locale)}>
                          <DeltaBadge current={cur.invoicesWithLeak} previous={prev.invoicesWithLeak} compare={view.compare} thinBase={thinBase} kind="count" bare />
                        </ChangeRow>
                      </dl>
                    </div>
                  ) : null}
                  <div className="mt-3 text-body-sm text-fg-secondary first:mt-0">
                    <p>{th('hero.calcCounted')}</p>
                    <p className="mt-1">{th('hero.calcNotCounted')}</p>
                    <ul className="list-disc ps-5 marker:text-fg-tertiary">
                      {[...LEAK_EXCLUDED_TYPES.map((type) => discrepancyLabel(ta, type)), th('hero.calcNotDuplicate')].map((label) => (
                        <li key={label}>{label}</li>
                      ))}
                    </ul>
                  </div>
                  <p className="mt-3">
                    <Link href={breakdownHref} className={HERO_LINK}>
                      {th('hero.calcLink')}
                    </Link>
                  </p>
                </HeroFold>
              </div>
            )}

            {state === 'noData' ? null : (
              <div className="mt-4 rounded-card border border-line-rule bg-surface p-4 shadow-e1 sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <ViewGroupPicker label={t('explorer.by')} />
                  {/* On a phone the choice of chart is in "סינון". */}
                  <div className="max-sm:hidden">
                    <ViewChartPicker />
                  </div>
                </div>
                <BreakdownChart
                  rows={chartRows}
                  chart={view.chart}
                  density={view.density}
                  compare={view.compare}
                  thinBase={thinBase}
                  caption={t('explorer.chartCaption', { group: groupName })}
                  summary={t('explorer.chartSummary', { group: groupName, total: exact(linesTotal), top: top || '—' })}
                  keyHeader={groupName}
                  valueHeader={t('explorer.colLeak')}
                  countHeader={t('explorer.colCount')}
                  emptyText={t('explorer.empty')}
                  digits={2}
                  totalLabel={t('explorer.total')}
                />
                {linesTotal - cur.leakIls > 0.005 ? (
                  <p className="mt-3 text-caption text-fg-tertiary" data-testid="explorer-cap-note">
                    {t('explorer.linesNote')}
                  </p>
                ) : null}
              </div>
            )}
          </div>
        </TvMode>
      </ViewNavProvider>
    </section>
  );
}

function ChangeIcon({ direction, bad }: { direction: 'up' | 'down' | 'same'; bad: boolean }) {
  const Arrow = direction === 'up' ? TrendingUp : direction === 'down' ? TrendingDown : Minus;
  return <Arrow className={cn('mt-0.5 h-4 w-4 shrink-0', bad && 'stroke-danger-dot')} aria-hidden="true" />;
}

/** One figure of the calculation and its change: what the other three cards used to say. */
function ChangeRow({ label, value, children }: { label: string; value: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 py-1">
      <dt className="min-w-0 flex-1 text-fg">{label}</dt>
      <dd className="num font-medium text-fg">{value}</dd>
      <dd className="w-32 shrink-0">{children}</dd>
    </div>
  );
}
