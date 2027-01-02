import Link from 'next/link';
import type { UserRole } from '@restomatch/db';
import { heroWithMoney } from '@/lib/heroMoney';
import { tooEarlyForPct } from '@/lib/components/hero';
import { notFound, permanentRedirect } from 'next/navigation';
import { ArrowRight, ExternalLink, FileBarChart, FileCheck2, FileText, Hourglass, Info } from 'lucide-react';
import { WhyLine, whySegments } from '@/lib/components/flags';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { leaks as leaksNs } from '@/lib/i18n/messages/leaks';
import { approvals as approvalsNs } from '@/lib/i18n/messages/approvals';
import { overview as overviewNs } from '@/lib/i18n/messages/overview';
import { Badge, Card, SectionHeader, type BadgeTone } from '@/lib/components';
import { StatusDot } from '@/lib/components/feedback';
import { sumAgora } from '../claims/letters';
import { headlinePct } from '../headline-pct';
import { LeakStateNote, leakStateOf } from '../leak-state';
import { noDataCtaFor, zeroNoteOf } from '../states';
import { legacyPeriodRedirect, monthParams } from '../period-url';
import { leakWhyLabels } from '../why-labels';
import { LineHistory } from './LineHistory';
import { ClosedMonthNote } from '../closed-note';
import { HubHead } from '../hub-head';
import { HubTabs } from '../hub-tabs';
import {
  discrepancyLabel,
  displayName,
  resolutionLabel,
  severityLabel,
} from '../../approvals/vocab';
import { viewDefaults } from '@/lib/components/views/defaults';
import { views as viewsNs } from '@/lib/i18n/messages/views';
import {
  DeltaBadge,
  compareSpanLabel,
  ViewBar,
  ViewNavProvider,
  isDefaultData,
  localDay,
  parseView,
  rangeLabel,
  toViewInput,
} from '@/lib/components/views';

/** No filled button here: each invoice leads on by itself, and none of them is the screen's one action. */
const BUTTON =
  'inline-flex min-h-8 items-center gap-1.5 rounded-control border border-line-strong bg-surface px-3 text-body-sm font-medium text-fg transition-colors duration-micro ease-standard hover:bg-surface-hover max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11';

/**
 * Drill-down behind the hero leak number: every invoice that contributed to the
 * month's leak (largest first) with the discrepancy lines that caused it, then
 * the invoices calmly waiting for a PO link. Any view param (period / compare /
 * filters, see lib/components/views) switches to that view; the plain URL stays
 * the classic month drill-down. The old `?m=-1` answers a 308 to `?p=…` (W2-09c).
 * Invoices split by decision 19: unpaid → offset before payment (decide them in
 * approvals), paid → a credit request; a line is never in both. Every line shows
 * its verified basis (why-line) and, on demand, its decision history.
 */
export default async function LeakBreakdownPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const legacy = legacyPeriodRedirect('/dashboard/leaks/breakdown', sp, new Date());
  if (legacy) permanentRedirect(legacy);
  const role = ((await auth())?.user as { role?: UserRole } | undefined)?.role;
  const view = parseView(sp, await viewDefaults(role));
  const viewMode = !isDefaultData(view);
  // The plain URL is this month; any other period arrives as a view (`p=…`).
  const monthOffset = 0;

  const caller = await createServerCaller();
  const [t, ta, tv, th, locale] = await Promise.all([getT(leaksNs), getT(approvalsNs), getT(viewsNs), getT(overviewNs), getLocale()]);
  const viewInput = toViewInput(view);
  const [summary, rows, options] = await Promise.all([
    viewMode
      ? caller.owner.leakSummary({ view: viewInput, compare: view.compare })
      : monthOffset === 0 && view.compare !== 'off'
        ? // This month, compared like-for-like (the same day-span of the comparison period).
          Promise.all([
            caller.owner.leakHero({ monthOffset }),
            caller.owner.leakSummary({ view: { period: 'this_month' }, compare: view.compare }),
          ]).then(([current, aligned]) => ({ current, previous: aligned.previous }))
        : caller.owner.leakHero({ monthOffset }).then((current) => ({ current, previous: null })),
    viewMode
      ? caller.owner.leakBreakdown({ view: viewInput, limit: 200 })
      : caller.owner.leakBreakdown({ monthOffset, limit: 100 }),
    caller.owner.viewOptions(),
  ]);
  const proofOn = (await caller.recovery.flags().catch(() => null))?.leakProof ?? false;
  // H-11: leakBreakdown above is finance-only, so the hero always carries its ₪ here.
  const hero = heroWithMoney(summary.current);
  if (!hero) notFound();
  const compact = view.density === 'compact';

  const ils = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
  const month = rangeLabel(viewMode ? view.period : 'this_month', hero.monthStart, hero.monthEnd, locale);
  // Claims are month-based (W2-10's ?m=): offer them for the month periods only.
  const claimsOffset = !viewMode ? monthOffset : view.period === 'this_month' ? 0 : view.period === 'last_month' ? -1 : null;
  // Every invoice that carries leak (a pending one too — its finding is in the hero); pending
  // invoices without leak wait calmly below.
  const leaking = rows.filter((r) => r.leakIls > 0);
  const pending = rows.filter((r) => r.pendingLink && r.leakIls <= 0);
  const state = leakStateOf(hero);
  const rowsTotal = sumAgora(leaking.map((r) => r.leakIls));
  // The list is capped (limit); anything it does not show is named, so Σ rows + rest = the hero.
  // A closed month's rows are as of today: the difference is its corrections (ClosedMonthNote), not hidden rows.
  const notShownIls = hero.closedAt ? 0 : Math.round((hero.leakIls - rowsTotal) * 100) / 100;
  const previous = summary.previous && summary.previous.invoiceCount > 0 ? heroWithMoney(summary.previous) : null;
  const vs = previous
    ? tv('delta.vsSpan', compareSpanLabel(hero, previous, locale, new Date().toISOString()))
    : undefined;

  const why = leakWhyLabels(locale);
  const unpaid = leaking.filter((r) => r.status !== 'paid');
  const paid = leaking.filter((r) => r.status === 'paid');
  const reportHref = (() => {
    const [y, mm] = monthKey(hero.monthEnd).split('-').map(Number);
    const qs = new URLSearchParams(monthParams(y!, mm!, new Date())).toString();
    return `/dashboard/leaks/report${qs ? `?${qs}` : ''}`;
  })();

  const pctLine = headlinePct(hero, locale, th, (pct) => t('breakdown.ofSpend', { pct }));

  const navLink =
    'inline-flex min-h-8 items-center gap-1 px-2 text-body-sm font-medium text-primary underline decoration-1 underline-offset-2 hover:text-primary-bold-hover max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11';

  return (
    <div>
      <ViewNavProvider view={view}>
        <HubHead title={t('breakdown.title')} className="[&_dialog_[class*='sm:hidden']]:hidden">
          <ViewBar
        page="breakdown"
        range={month}
        filters={['supplier', 'category', 'type', 'severity', 'status']}
        options={options}
        exportData={{
          columns: [
            { key: 'supplier', label: tv('csv.supplier') },
            { key: 'invoice', label: tv('csv.invoice') },
            { key: 'date', label: tv('csv.date') },
            { key: 'total', label: tv('csv.total') },
            { key: 'leak', label: tv('csv.leak') },
            { key: 'status', label: tv('csv.status') },
          ],
          rows: rows.map((r) => ({
            supplier: displayName(locale, r.supplierName, r.supplierNameEn),
            invoice: r.invoiceNumber ?? '',
            date: r.invoiceDate ? localDay(r.invoiceDate) : '',
            total: r.totalInclVat,
            // A gap of an invoice that still waits for its order is in the total too, so the column adds up to it.
            leak: r.pendingLink && r.leakIls <= 0 ? null : r.leakIls,
            status: r.pendingLink ? t('breakdown.pendingTitle') : r.status === 'paid' ? t('breakdown.paid') : t('breakdown.unpaid'),
          })),
        }}
      />
        </HubHead>
      </ViewNavProvider>
      <HubTabs active="breakdown" proof={proofOn} />


      {/* Month switcher + total — the same number as the hero, to the agora (its rows sum to it). */}
      <section
        className="mb-4 flex flex-col gap-4 rounded-card border border-line-rule bg-surface px-4 py-4 shadow-e1 sm:flex-row sm:items-end sm:justify-between sm:px-6"
        data-view-region
      >
        <div>
          {/* T1: the one number. The red dot beside its name when money leaked, as on the owner home. */}
          <p className="flex items-center gap-2.5 text-title-sm text-fg">
            {state === 'leak' ? <StatusDot tone="leak" /> : null}
            {viewMode && view.period !== 'this_month' ? t('breakdown.totalPeriod') : t('breakdown.total')} · {month}
          </p>
          {state === 'noData' ? (
            <p className="text-metric-lg tabular-nums text-fg-tertiary" aria-label={t('states.noData')}>
              —
            </p>
          ) : (
            <p
              className="text-metric-lg tabular-nums text-fg"
              data-testid="breakdown-total"
              data-amount={hero.leakIls}
              title={ils(hero.leakIls)}
            >
              <bdi>{ils(hero.leakIls)}</bdi>
            </p>
          )}
          {pctLine ? <p className="text-body-sm text-fg-secondary" data-testid="breakdown-pct">{pctLine}</p> : null}
          <ClosedMonthNote hero={hero} />
          {previous && hero.matchedInvoiceCount > 0 ? (
            <DeltaBadge
              className="mt-1"
              current={hero.leakIls}
              previous={previous.leakIls}
              compare={view.compare}
              thinBase={tooEarlyForPct(hero, previous)}
              vs={vs}
              showAmount
            />
          ) : null}
        </div>
        <nav className="flex flex-wrap items-center gap-2" aria-label={month}>
          <Link
            href={reportHref}
            className={BUTTON}
          >
            <FileBarChart className="h-4 w-4" aria-hidden="true" />
            {t('report.open')}
          </Link>
          {leaking.length > 0 && claimsOffset != null ? (
            <Link
              href={`/dashboard/leaks/claims${claimsOffset ? `?m=${claimsOffset}` : ''}`}
              className={BUTTON}
            >
              <FileCheck2 className="h-4 w-4" aria-hidden="true" />
              {t('claims.open')}
            </Link>
          ) : null}
          {!viewMode ? (
            <Link href="/dashboard/leaks/breakdown?p=last_month" className={navLink}>
              <ArrowRight className="h-4 w-4 ltr:-scale-x-100" aria-hidden="true" />
              {t('breakdown.prevMonth')}
            </Link>
          ) : view.period === 'last_month' ? (
            <Link href="/dashboard/leaks/breakdown" className={navLink}>
              {t('breakdown.thisMonth')}
            </Link>
          ) : null}
        </nav>
      </section>

      {state === 'noData' ? (
        <LeakStateNote state="noData" labels={{ title: t('states.noData'), hint: t('states.noDataHint') }}
          cta={noDataCtaFor(((await auth())?.user as { role?: string } | undefined)?.role, t('states.noDataCta'))}
        />
      ) : leaking.length === 0 ? (
        <LeakStateNote
          state="clean"
          labels={{ title: t('states.clean', { count: formatNumber(hero.matchedInvoiceCount, locale) }), hint: t('states.cleanHint') }}
        />
      ) : (
        <div className="space-y-4" data-view-region>
          {([['unpaid', unpaid], ['paid', paid]] as const).map(([group, list]) =>
            list.length === 0 ? null : (
          <section key={group} className="space-y-2" aria-labelledby={`group-${group}`} data-testid={`breakdown-group-${group}`}
            data-amount={sumAgora(list.map((r) => r.leakIls))}>
          <h2 id={`group-${group}`} className="text-title-sm text-fg">
            {group === 'unpaid'
              ? t('breakdown.groupUnpaid', { amount: ils(sumAgora(list.map((r) => r.leakIls))) })
              : t('breakdown.groupPaid', { amount: ils(sumAgora(list.map((r) => r.leakIls))) })}
          </h2>
          {list.map((inv) => {
            const supplier = displayName(locale, inv.supplierName, inv.supplierNameEn);
            const rawSum = inv.lines.filter((l) => l.countsAsLeak).reduce((s, l) => s + Math.abs(l.deltaAmount), 0);
            const capped = rawSum - inv.leakIls > 0.005;
            // Undecided gaps (decision 18: they read "החליטו", never a claim).
            const undecided = inv.lines.filter(
              (l) => l.countsAsLeak && Math.abs(l.deltaAmount) >= 0.005 && (l.resolutionStatus === 'open' || l.resolutionStatus === 'escalated'),
            );
            const undecidedIls = sumAgora(undecided.map((l) => Math.abs(l.deltaAmount)));
            return (
              <Card key={inv.invoiceId} as="article" padding="none" className="overflow-hidden border-line-rule shadow-e1">
                <header className="flex flex-col gap-2 border-b border-line-rule px-4 py-2.5 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="text-body-sm font-semibold text-fg">
                      {supplier || '—'}
                      <span className="ms-2 text-body-sm font-normal text-fg-secondary">
                        {t('breakdown.invoice', { number: inv.invoiceNumber ?? t('breakdown.noNumber') })}
                      </span>
                    </h3>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1 text-caption text-fg-tertiary">
                      {inv.invoiceDate ? formatDate(inv.invoiceDate, locale) : null}
                      {' · '}
                      {t('breakdown.invoiceTotal', { amount: ils(inv.totalInclVat) })}
                      {' · '}
                      <Badge tone={inv.status === 'paid' ? 'neutral' : 'warning'}>
                        {inv.status === 'paid' ? t('breakdown.paid') : t('breakdown.unpaid')}
                      </Badge>
                    </p>
                  </div>
                  <div className="shrink-0 sm:text-end">
                    <p className="text-caption text-fg-tertiary">{t('breakdown.leak')}</p>
                    <p className="text-metric-md tabular-nums text-fg" data-testid="breakdown-row" data-amount={inv.leakIls}>
                      {ils(inv.leakIls)}
                    </p>
                    {capped ? <p className="text-xs text-muted">{t('breakdown.capped')}</p> : null}
                  </div>
                </header>

                <ul className="divide-y divide-line-rule">
                  {inv.lines.map((l) => {
                    const item =
                      displayName(locale, l.productName, l.productNameEn) ||
                      displayName(locale, l.lineDescription, l.lineDescriptionEn);
                    const noMoney = Math.abs(l.deltaAmount) < 0.005;
                    return (
                      <li
                        key={l.discrepancyId}
                        className={`flex flex-col gap-1 px-4 ${compact ? 'py-1' : 'py-2'} sm:flex-row sm:items-center sm:justify-between ${l.countsAsLeak && !noMoney ? '' : 'text-muted'}`}
                        data-testid={noMoney ? 'line-no-money' : 'line'}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            {noMoney ? (
                              <Info className="h-4 w-4 shrink-0 text-info" aria-hidden="true" />
                            ) : (
                              <Badge tone={severityTone(l.severity)}>{severityLabel(ta, l.severity)}</Badge>
                            )}
                            <span className={noMoney ? 'font-medium' : 'font-semibold text-ink'}>{discrepancyLabel(ta, l.type)}</span>
                            {item ? <span className="text-sm text-muted">· {item}</span> : null}
                          </div>
                          <p className="mt-0.5 text-xs text-subtle">
                            {noMoney
                              ? zeroNoteOf(l, inv.lines) === 'billedShort'
                                ? t('breakdown.noMoneyShort')
                                : t('breakdown.noMoney')
                              : !l.countsAsLeak && l.resolutionStatus === 'accepted'
                                ? // G-15: an accepted row the leak does not count was never claimed from
                                  // the supplier — the routing engine acknowledges it (T4 "לידיעה").
                                  t('breakdown.acknowledged')
                                : resolutionLabel(ta, l.resolutionStatus)}
                          </p>
                          {/* W2-09c: the line's verified basis, one line (clamped in compact density). */}
                          {!noMoney && 'evidence' in l && l.evidence ? (
                            <WhyLine groups={whySegments(l.evidence.facts, why)} clamp={compact} className="mt-0.5 text-xs" />
                          ) : null}
                          {!noMoney ? <LineHistory discrepancyId={l.discrepancyId} /> : null}
                        </div>
                        {noMoney ? null : (
                          <div className="shrink-0 text-start sm:text-end">
                            <span
                              className={`font-semibold tabular-nums ${l.countsAsLeak ? 'text-ink' : 'text-muted line-through decoration-1'}`}
                            >
                              {ils(Math.abs(l.deltaAmount))}
                            </span>
                            {!l.countsAsLeak ? <span className="ms-2 text-xs text-subtle">{t('breakdown.notCounted')}</span> : null}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>

                <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-line-rule px-4 py-1.5">
                  {/* The CTA follows the invoice state (decision 19): one channel per state. */}
                  {inv.status !== 'paid' && undecided.length > 0 ? (
                    <Link
                      href={`/dashboard/approvals?inv=${inv.invoiceId}`}
                      className={BUTTON}
                      data-testid="breakdown-cta-decide"
                    >
                      {t('breakdown.decideN', { count: undecided.length, amount: ils(undecidedIls) })}
                    </Link>
                  ) : null}
                  {inv.status === 'paid' && inv.supplierId ? (
                    <Link
                      href={`/dashboard/leaks/claims?sup=${inv.supplierId}`}
                      className={BUTTON}
                      data-testid="breakdown-cta-claim"
                    >
                      {t('breakdown.toClaim')}
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  ) : null}
                  <Link
                    href={`/dashboard/invoices/${inv.invoiceId}`}
                    className="inline-flex items-center gap-1 min-h-6 text-body-sm font-medium text-primary underline decoration-1 underline-offset-2 max-lg:min-h-11 max-lg:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('breakdown.open')}
                  </Link>
                </footer>
              </Card>
            );
          })}
          </section>
            ),
          )}
          <p
            className="flex flex-wrap items-baseline justify-between gap-2 rounded-card border border-line-rule bg-surface px-4 py-3 text-body-sm shadow-e1"
            data-testid="breakdown-rows-total"
            data-amount={rowsTotal}
          >
            <span className="font-semibold text-ink">{t('breakdown.rowsTotal', { count: formatNumber(leaking.length, locale) })}</span>
            <span className="text-metric-md tabular-nums text-fg">{ils(rowsTotal)}</span>
            {notShownIls > 0.005 ? (
              <span className="w-full text-xs text-muted">
                {t('breakdown.notShown', {
                  count: formatNumber(Math.max(1, hero.invoicesWithLeak - leaking.length), locale),
                  amount: ils(notShownIls),
                })}
              </span>
            ) : null}
          </p>
        </div>
      )}

      {pending.length > 0 ? (
        <section className="mt-8">
          <SectionHeader title={t('breakdown.pendingTitle')} subtitle={t('breakdown.pendingHint')} />
          <Card padding="none" className="divide-y divide-line">
            {pending.map((inv) => (
              <Link
                key={inv.invoiceId}
                href={`/dashboard/invoices/${inv.invoiceId}`}
                className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-surface-2/60"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Hourglass className="h-4 w-4 shrink-0 text-info" aria-hidden="true" />
                  <span className="truncate text-sm text-ink">
                    {displayName(locale, inv.supplierName, inv.supplierNameEn) || '—'} ·{' '}
                    {t('breakdown.invoice', { number: inv.invoiceNumber ?? t('breakdown.noNumber') })}
                  </span>
                </span>
                <span className="shrink-0 text-sm tabular-nums text-muted">{ils(inv.totalInclVat)}</span>
              </Link>
            ))}
          </Card>
        </section>
      ) : null}
    </div>
  );
}

function severityTone(severity: string): BadgeTone {
  return severity === 'block' ? 'danger' : severity === 'warn' ? 'warning' : 'info';
}

/**
 * 'YYYY-MM' of the local month that ENDS at `monthEndIso` (exclusive bound):
 * one hour earlier is still inside the month in Israel time.
 */
function monthKey(monthEndIso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(new Date(monthEndIso).getTime() - 3600_000));
  return `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}`;
}
