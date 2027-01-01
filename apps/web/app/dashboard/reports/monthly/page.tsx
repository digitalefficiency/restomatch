import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  ArrowLeft,
  Download,
  Mail,
  MessageCircle,
  Send,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { createServerCaller } from '@/lib/trpc/server';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { reports as reportsNs } from '@/lib/i18n/messages/reports';
import { approvals as approvalsNs } from '@/lib/i18n/messages/approvals';
import { Badge, Card, cn } from '@/lib/components';
import { StatusDot } from '@/lib/components/feedback';
import { Money } from '@/lib/components/money';
import { heroWithMoney } from '@/lib/heroMoney';
import { overview as overviewNs } from '@/lib/i18n/messages/overview';
import { loadHeroPair } from '../../home/data';
import { THIS_MONTH, sameDaysChange } from '../../home/same-days';
import { discrepancyLabel, displayName } from '../../approvals/vocab';
import { PrintButton } from '../../leaks/claims/print-button';
import { HomeSection, Suspense, forcedFailures } from '../../home/section';
import { MonthPicker } from './month-picker';
import { pathParts } from './path';
import { PrintCover, PrintProof } from './print-sheet';
import { PathSkeleton, ReportSkeleton } from './skeleton';
import {
  REPORT_TABS,
  coverText,
  deltaOf,
  isOpenMonth,
  monthInAddress,
  monthKey,
  monthOptions,
  monthsBetween,
  nextSteps,
  openingMonth,
  parseTab,
  pctState,
  previousMonth,
  reportHref,
  statusOf,
  toAgorot,
  totalsOf,
  type NextStep,
} from './logic';
import { rich } from './rich';
import { WhatsAppPreview } from './whatsapp-preview';
import '../report.css';

const textLink =
  'inline-flex min-h-6 items-center text-body-sm font-medium text-primary underline decoration-1 underline-offset-2 hover:text-primary-bold-hover max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11';

/**
 * "דוח החודש" (W3-08, owner decision I4): ONE copy of the month, in 3 tabs —
 * המספר וההוכחה · לפי ספק וסוג · כך זה נשלח — replacing the proof sheet, the
 * leak report, the monthly cards and the e-mail digest as separate pages.
 *
 * The number is the report's own (`monthlyReport.preview`: the frozen snapshot
 * once the month closed, else live), shown once. The by-supplier/type rows are
 * the live breakdown (`monthlyReport.breakdown`) and must add up to it; when a closed
 * month's live rows no longer do, a neutral note says so (the number never
 * restates). Owner, manager and bookkeeper (I3: she reads, read-only), flag `monthlyReport`. Read-only: nothing is sent.
 *
 * DS3-08: one head row, one band with the number, then the money's path in parts that add up to it. The flag is read before
 * anything is streamed (a real 404); the report streams behind its skeleton on the first load only. The printed page is
 * `print-sheet.tsx`.
 */
type SearchParams = Promise<{
  tab?: string | string[];
  month?: string | string[];
  m?: string | string[];
}>;

export default async function MonthReportPage({ searchParams }: { searchParams: SearchParams }) {
  const caller = await createServerCaller();
  const flags = await caller.recovery.flags();
  if (!flags.monthlyReport) notFound();
  return (
    <Suspense fallback={<ReportSkeleton />}>
      <MonthReport searchParams={searchParams} />
    </Suspense>
  );
}

async function MonthReport({ searchParams }: { searchParams: SearchParams }) {
  const caller = await createServerCaller();
  const flags = await caller.recovery.flags();
  const sp = await searchParams;
  const now = new Date();
  const tab = parseTab(sp.tab);
  const fail = forcedFailures(sp);
  // Asked only when the address names no month: how many invoices of this month were checked.
  const checked = monthInAddress(sp, now)
    ? null
    : await caller.owner.leakHero().then(
        (h) => h.matchedInvoiceCount,
        () => null,
      );
  const month = openingMonth(sp, checked, now);
  const thisMonth = monthKey(0, now);
  const offset = monthsBetween(thisMonth, month);

  const [t, ta, locale, preview] = await Promise.all([
    getT(reportsNs),
    getT(approvalsNs),
    getLocale(),
    caller.monthlyReport.preview({ month, locale: 'he' }),
  ]);
  // The e-mail / WhatsApp text in the viewer's language (the snapshot data is the same).
  const sentLocale = tab === 'sent' ? locale : 'he';
  const sentPreview =
    sentLocale !== 'he'
      ? await caller.monthlyReport.preview({ month, locale: sentLocale })
      : preview;
  const { data, frozen } = preview;

  const status = statusOf({ frozen, generatedAt: data.generatedAt }, now);
  const monthName = formatDate(`${month}-15T12:00:00Z`, locale, { month: 'long', year: 'numeric' });
  const day = (iso: string) => formatDate(iso, locale);
  const num = (n: number) => formatNumber(n, locale);
  // One decimal always ("2.0%", never "2%" beside "2.1%").
  const pct = (r: number | null) =>
    r == null
      ? '—'
      : formatNumber(r, locale, {
          style: 'percent',
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        });
  const [kicker, coverMonth, coverRestaurant] = coverText([
    t('coverKicker'),
    monthName,
    data.restaurantName,
  ]);

  return (
    <div
      className="mx-auto max-w-5xl space-y-4 print:max-w-none"
      data-testid="month-report"
      data-tab={tab}
    >
      {/* Print header (D11): the display face, never ₪. */}
      <p
        data-report-print-header
        className="report-display hidden border-b border-line pb-2 text-lg text-ink"
      >
        {coverText([t('printHeader', { month: coverMonth!, restaurant: coverRestaurant! })])[0]}
      </p>

      <PrintCover
        kicker={kicker!}
        coverMonth={coverMonth!}
        coverRestaurant={coverRestaurant!}
        status={status}
        month={month}
        now={now}
        locale={locale}
      />

      <div
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 print:hidden"
        data-testid="report-cover"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1
            tabIndex={-1}
            className="text-title-lg text-fg focus:outline-none"
            data-testid="report-cover-title"
          >
            {coverMonth}
          </h1>
          <Badge tone="neutral">
            <span data-testid="report-status" data-state={status.state}>
              {status.state === 'closed'
                ? t('status.closed', { date: day(status.closedOn) })
                : t('status.open', { date: day(status.asOf) })}
            </span>
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <MonthPicker
            label={t('month')}
            value={month}
            options={monthOptions(now).map((m) => ({
              value: m,
              label: formatDate(`${m}-15T12:00:00Z`, locale, { month: 'long', year: 'numeric' }),
              href: reportHref(tab, m),
            }))}
          />
          <PrintButton label={t('print')} />
        </div>
      </div>

      <nav
        aria-label={t('tabsLabel')}
        className="flex gap-1 overflow-x-auto border-b border-line-rule px-1"
        data-testid="report-tabs"
      >
        {REPORT_TABS.map((k) => (
          <Link
            key={k}
            href={reportHref(k, month)}
            aria-current={tab === k ? 'page' : undefined}
            data-testid={`report-tab-${k}`}
            className={cn(
              'inline-flex min-h-9 shrink-0 items-center border-b-2 px-3 text-body-sm font-medium transition-colors duration-micro ease-standard max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11',
              tab === k
                ? 'border-primary text-fg'
                : 'border-transparent text-fg-secondary hover:text-fg',
            )}
          >
            {t(`tabs.${k}`)}
          </Link>
        ))}
      </nav>

      {tab === 'proof' ? <ProofTab /> : tab === 'by' ? <ByTab /> : <SentTab />}
    </div>
  );

  /* ───────────────────────── המספר וההוכחה ───────────────────────── */
  async function ProofTab() {
    const prevOffset = offset - 1;
    const needSuppliers = data.nextActions.some((a) => a.code === 'talkToSupplier');
    // An open month: its days so far against the same days last month, the home's figure and sentence.
    const open = isOpenMonth(month, now);
    // The number does not wait for the path: the path streams in its own section and fails on its own.
    const live = caller.monthlyReport.breakdown({ month });
    const named = needSuppliers
      ? live.then(
          (l) => l.bySupplier,
          () => undefined,
        )
      : Promise.resolve(undefined);
    live.catch(() => undefined);
    const [pair, tHome, prevHero, suppliers] = await Promise.all([
      open ? loadHeroPair(THIS_MONTH, 'prev', true).catch(() => null) : Promise.resolve(null),
      getT(overviewNs),
      !open && prevOffset >= -24
        ? caller.owner.leakHero({ monthOffset: prevOffset }).catch(() => null)
        : Promise.resolve(null),
      named,
    ]);
    const delta = deltaOf(
      data.leakAgorot,
      prevHero && prevHero.leakIls !== null ? toAgorot(prevHero.leakIls) : null,
    );
    const current = pair ? heroWithMoney(pair.current) : null;
    const sameDays = current
      ? sameDaysChange(current, pair?.previous ? heroWithMoney(pair.previous) : null, tHome, locale)
      : null;
    const prevName = formatDate(`${previousMonth(month)}-15T12:00:00Z`, locale, { month: 'long' });
    const steps = nextSteps(data.nextActions, { month, thisMonth, suppliers });
    const undecided = data.nextActions.find((a) => a.code === 'decideOpen');
    const share = pctState(data);

    const undecidedAgorot = undecided ? Number(undecided.params.agorot ?? 0) : 0;
    const arrow = (direction: string) =>
      direction === 'up' ? (
        <TrendingUp className="h-4 w-4 shrink-0 stroke-danger-dot" aria-hidden="true" />
      ) : direction === 'down' ? (
        <TrendingDown className="h-4 w-4 shrink-0" aria-hidden="true" />
      ) : null;

    return (
      <div data-testid="report-proof">
        <PrintProof
          {...{
            data,
            month,
            offset,
            locale,
            sameDays,
            delta,
            prevName,
            share,
            undecidedAgorot,
            steps,
            pct,
            t,
            tHome,
          }}
        />

        <div className="space-y-4 print:hidden">
          {/* The number, once, and the facts beside it. */}
          <section
            aria-labelledby="report-number-title"
            className="grid gap-x-10 gap-y-3 rounded-card border border-line-rule bg-surface px-4 py-4 shadow-e1 sm:px-6 md:grid-cols-[auto_minmax(0,1fr)]"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                {data.leakAgorot > 0 ? <StatusDot tone="leak" /> : null}
                <h2 id="report-number-title" className="text-title-sm text-fg">
                  {t('proof.numberTitle', {
                    month: formatDate(`${month}-15T12:00:00Z`, locale, { month: 'long' }),
                  })}
                </h2>
              </div>
              <p className="mt-1 text-fg" data-testid="report-number" data-agorot={data.leakAgorot}>
                <Money
                  agorot={data.leakAgorot}
                  context="hero"
                  decimals={2}
                  state={data.leakAgorot > 0 ? 'leak' : 'zero'}
                  locale={locale}
                />
              </p>
              <p className="text-body-sm text-fg-secondary" data-testid="report-pct">
                {share === 'none'
                  ? t('proof.pctNone')
                  : rich(
                      share === 'pct'
                        ? t('proof.pct', { pct: pct(data.leakPct), spend: '{spend}' })
                        : tHome('hero.spendBase', { spend: '{spend}' }),
                      {
                        spend: <Money agorot={data.spendAgorot} context="inline" locale={locale} />,
                      },
                    )}
              </p>
            </div>
            <div className="flex min-w-0 flex-col justify-end gap-1 text-body-sm text-fg-secondary md:border-s md:border-line-rule md:ps-10">
              {sameDays ? (
                'none' in sameDays ? (
                  <p data-testid="report-delta" data-direction="none">
                    {sameDays.none}
                  </p>
                ) : (
                  <p
                    className="flex items-center gap-1.5 font-medium text-fg"
                    data-testid="report-delta"
                    data-direction={sameDays.direction}
                  >
                    {arrow(sameDays.direction)}
                    <span>
                      {sameDays.word} {sameDays.text}
                    </span>
                  </p>
                )
              ) : delta ? (
                <p
                  className={cn(
                    'flex items-center gap-1.5 font-medium',
                    delta.bad ? 'text-fg' : 'text-fg-secondary',
                  )}
                  data-testid="report-delta"
                  data-direction={delta.direction}
                >
                  {/* The words and the amount stay in ink; only the arrow of a rise is red. */}
                  {arrow(delta.direction)}
                  <span>
                    {delta.direction === 'same'
                      ? t('delta.same', { month: prevName })
                      : rich(
                          t(delta.direction === 'up' ? 'delta.up' : 'delta.down', {
                            amount: '{amount}',
                            month: prevName,
                          }),
                          {
                            amount: (
                              <Money
                                agorot={Math.abs(delta.agorot)}
                                context="inline"
                                decimals={2}
                                locale={locale}
                              />
                            ),
                          },
                        )}
                  </span>
                </p>
              ) : null}
              <p>
                {t('proof.number', { withLeak: data.invoicesWithLeak, total: data.invoiceCount })}
              </p>
              {share === 'thin' ? (
                <p data-testid="report-thin">
                  {tHome('hero.thinBase', { count: data.checkedInvoiceCount ?? 0 })}
                </p>
              ) : null}
              <p data-testid="report-pending">
                {data.pendingLinkCount > 0
                  ? t('proof.pending', { count: data.pendingLinkCount })
                  : t('proof.pendingNone')}
              </p>
            </div>
          </section>

          <HomeSection name="report-path" fallback={<PathSkeleton />} forceFail={fail.has('path')}>
            <MoneyPath live={live} />
          </HomeSection>

          <section
            aria-labelledby="report-next"
            data-testid="report-next"
            className="rounded-card border border-line-rule bg-surface px-4 py-3 shadow-e1 sm:px-6"
          >
            <h2 id="report-next" className="text-title-sm text-fg">
              {t('proof.nextTitle')}
            </h2>
            <ul className="mt-1">
              {steps.map((s, i) => (
                <StepRow key={`${s.code}-${i}`} step={s} />
              ))}
            </ul>
          </section>

          {/* Audit screen: the rules are the content, so they stay open (IA-SPEC:162). */}
          <section aria-labelledby="report-rules" className="px-4 pb-2 sm:px-6">
            <h2 id="report-rules" className="text-body-sm font-medium text-fg">
              {t('proof.rulesTitle')}
            </h2>
            <p className="mt-1 max-w-[75ch] text-body-sm text-fg-secondary">{t('proof.rules')}</p>
            <Link
              href={`/dashboard/leaks/breakdown${offset ? `?m=${offset}` : ''}`}
              className={textLink}
            >
              {t('proof.explainLink')}
            </Link>
          </section>
        </div>
      </div>
    );
  }

  /** Where the month's leak stands today: parts that add up to it, each one leading to its list. */
  async function MoneyPath({ live }: { live: ReturnType<typeof caller.monthlyReport.breakdown> }) {
    const { path } = await live;
    const tracked = data.recoveryTracked !== false;
    const parts = pathParts(path, { tracked: flags.recovery });
    const gap = path.heroAgorot - data.leakAgorot;
    const back = parts.find((p) => p.key === 'returned')?.agorot ?? 0;
    const bar = {
      undecided: 'bg-viz-prev',
      decided: 'bg-fg-tertiary',
      sent: 'bg-fg',
      returned: 'bg-gold',
      waived: 'bg-line-strong',
      other: 'bg-line-strong',
    } as const;
    return (
      <section
        aria-labelledby="report-money"
        className="rounded-card border border-line-rule bg-surface px-4 pb-3 pt-4 shadow-e1 sm:px-6"
        data-testid="report-path"
        data-agorot={path.heroAgorot}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h2 id="report-money" className="text-title-sm text-fg">
            {t('proof.moneyTitle')}
          </h2>
          {frozen && path.heroAgorot > 0 ? (
            <p className="text-caption text-fg-tertiary">
              {t('path.asOf', { date: day(now.toISOString()) })}
            </p>
          ) : null}
        </div>
        {path.heroAgorot === 0 ? (
          <p className="mt-1 pb-1 text-body-sm text-fg-secondary">{t('by.none')}</p>
        ) : (
          <>
            <div className="mt-3 flex h-2 gap-0.5" aria-hidden="true">
              {parts.map((p) =>
                p.agorot > 0 ? (
                  <span
                    key={p.key}
                    className={cn('min-w-1 rounded-xs', bar[p.key])}
                    style={{ flexGrow: p.agorot, flexBasis: 0 }}
                  />
                ) : null,
              )}
            </div>
            <ol
              className="mt-1 grid sm:auto-cols-fr sm:grid-flow-col sm:gap-x-4"
              data-testid="report-money-states"
            >
              {parts.map((p) => {
                const body = (
                  <>
                    <span className="flex items-center gap-2 text-body-sm text-fg-secondary">
                      <span
                        className={cn('h-2 w-2 shrink-0 rounded-xs', bar[p.key])}
                        aria-hidden="true"
                      />
                      {t(`path.${p.key}`)}
                    </span>
                    {/* Green only for money that came back: a 0 is not. */}
                    <span
                      className={cn(
                        'text-metric-md tabular-nums',
                        p.agorot === 0
                          ? 'text-fg-tertiary'
                          : p.key === 'returned'
                            ? 'text-gold'
                            : 'text-fg',
                      )}
                    >
                      <Money agorot={p.agorot} context="inline" decimals={2} locale={locale} />
                    </span>
                  </>
                );
                const box =
                  '-mx-2 flex min-h-11 items-center justify-between gap-2 rounded-control px-2 py-1.5 sm:flex-col sm:items-start sm:justify-start sm:gap-0.5';
                return (
                  <li
                    key={p.key}
                    data-testid="report-path-part"
                    data-part={p.key}
                    data-agorot={p.agorot}
                    className="border-b border-line-rule last:border-0 sm:border-0"
                  >
                    {p.href ? (
                      <Link
                        href={p.href}
                        className={cn(
                          box,
                          'transition-colors duration-micro ease-standard hover:bg-surface-sunken',
                        )}
                      >
                        {body}
                      </Link>
                    ) : (
                      <div className={box}>{body}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          </>
        )}
        {gap !== 0 ? (
          <p className="mt-1 text-caption text-fg-secondary" data-testid="report-path-restated">
            {rich(t('by.restatedNote', { amount: '{amount}', gap: '{gap}' }), {
              amount: (
                <Money agorot={data.leakAgorot} context="inline" decimals={2} locale={locale} />
              ),
              gap: <Money agorot={Math.abs(gap)} context="inline" decimals={2} locale={locale} />,
            })}
          </p>
        ) : null}
        {tracked && data.returnedAgorot !== back && data.returnedAgorot > 0 ? (
          <p
            className="mt-1 text-caption text-fg-secondary"
            data-testid="report-returned-all"
            data-agorot={data.returnedAgorot}
          >
            {rich(t('path.returnedAll', { amount: '{amount}' }), {
              amount: (
                <Money agorot={data.returnedAgorot} context="inline" decimals={2} locale={locale} />
              ),
            })}
          </p>
        ) : null}
      </section>
    );
  }

  function StepRow({ step }: { step: NextStep }) {
    if (step.tier === 'T3') {
      return (
        <li
          className="py-2 text-body-sm text-fg-secondary"
          data-testid="report-step"
          data-tier="T3"
          data-code={step.code}
        >
          {t('next.allClear')}
        </li>
      );
    }
    const label =
      step.code === 'talkToSupplier'
        ? t('next.talkToSupplier', {
            supplier: locale === 'en' ? step.supplier!.en : step.supplier!.he,
            pct: pct(step.pct ?? 0),
          })
        : t(`next.${step.code}`, { count: step.count ?? 0 });
    return (
      <li
        className="flex flex-wrap items-center gap-x-4 border-b border-line-rule py-1 text-body-sm last:border-0"
        data-testid="report-step"
        data-tier="T2"
        data-code={step.code}
      >
        <span className="min-w-0 flex-1 text-fg">{label}</span>
        {step.agorot != null ? (
          <span className="font-medium text-fg">
            <Money agorot={step.agorot} context="line" locale={locale} />
          </span>
        ) : null}
        {step.href ? (
          <Link href={step.href} className={cn(textLink, 'sm:w-32')}>
            {t(`next.${step.code as Exclude<NextStep['code'], 'allClear'>}Cta`)}
          </Link>
        ) : null}
      </li>
    );
  }

  /* ───────────────────────── לפי ספק וסוג ───────────────────────── */
  async function ByTab() {
    const report = await caller.monthlyReport.breakdown({ month });
    const bySupplier = report.bySupplier;
    const supplierTotal = totalsOf(
      bySupplier.map((r) => r.leakIls),
      data.leakAgorot,
    );
    const typeTotal = totalsOf(
      report.byType.map((r) => r.amountIls),
      data.leakAgorot,
    );
    const liveGap = toAgorot(report.hero.leakIls) - data.leakAgorot;
    const breakdown = `/dashboard/leaks/breakdown${offset ? `?m=${offset}` : ''}`;
    const th = 'py-2 pe-3 font-semibold';

    return (
      <div className="space-y-6" data-testid="report-by">
        {frozen && liveGap !== 0 ? (
          <Card padding="md" className="bg-surface-2" data-testid="report-restated-note">
            <p className="text-sm text-muted">
              {rich(t('by.restatedNote', { amount: '{amount}', gap: '{gap}' }), {
                amount: (
                  <Money agorot={data.leakAgorot} context="inline" decimals={2} locale={locale} />
                ),
                gap: (
                  <Money agorot={Math.abs(liveGap)} context="inline" decimals={2} locale={locale} />
                ),
              })}
            </p>
          </Card>
        ) : null}

        {bySupplier.length === 0 && report.byType.length === 0 ? (
          <Card padding="lg">
            <p className="text-sm text-muted">{t('by.none')}</p>
          </Card>
        ) : null}

        {bySupplier.length > 0 ? (
          <section aria-labelledby="report-by-supplier">
            <h2 id="report-by-supplier" className="mb-2 text-base font-semibold text-ink">
              {t('by.supplierTitle')}
            </h2>
            <div
              className="overflow-x-auto rounded-card border border-line bg-surface"
              tabIndex={0}
              role="region"
              aria-labelledby="report-by-supplier"
            >
              <table className="w-full min-w-[520px] text-sm">
                <thead className="border-b border-line text-xs text-subtle">
                  <tr>
                    <th scope="col" className={cn(th, 'ps-4 text-start')}>
                      {t('by.colSupplier')}
                    </th>
                    <th scope="col" className={cn(th, 'text-end')}>
                      {t('by.colLeak')}
                    </th>
                    <th scope="col" className={cn(th, 'text-end')}>
                      {t('by.colPct')}
                    </th>
                    <th scope="col" className={cn(th, 'text-end')}>
                      {t('by.colSpend')}
                    </th>
                    <th scope="col" className={cn(th, 'pe-4 text-end')}>
                      {t('by.colInvoices')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {bySupplier.map((r) => {
                    const name =
                      displayName(locale, r.supplierName, r.supplierNameEn) || t('by.noSupplier');
                    return (
                      <tr
                        key={r.supplierId ?? 'none'}
                        className="border-b border-line/60"
                        data-testid="report-supplier-row"
                      >
                        <td className="py-2 pe-3 ps-4 text-ink">
                          {r.supplierId ? (
                            <Link
                              href={`/dashboard/suppliers/${r.supplierId}`}
                              className="font-medium hover:text-primary hover:underline"
                            >
                              {name}
                            </Link>
                          ) : (
                            name
                          )}
                        </td>
                        <td
                          className={cn(
                            'py-2 pe-3 text-end font-semibold',
                            r.leakIls > 0 ? 'text-ink' : 'text-subtle',
                          )}
                        >
                          <Money value={r.leakIls} context="line" locale={locale} />
                        </td>
                        <td className="py-2 pe-3 text-end text-muted">{pct(r.leakPct)}</td>
                        <td className="py-2 pe-3 text-end text-muted">
                          <Money value={r.spendIls} context="inline" locale={locale} />
                        </td>
                        <td className="py-2 pe-4 text-end text-muted">{num(r.invoiceCount)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" className="py-2 pe-3 ps-4 text-start font-semibold text-ink">
                      {t('by.total')}
                    </th>
                    <td
                      className="py-2 pe-3 text-end font-semibold text-ink"
                      data-testid="report-supplier-total"
                      data-agorot={supplierTotal.sumAgorot}
                    >
                      <Money agorot={supplierTotal.sumAgorot} context="line" locale={locale} />
                    </td>
                    <td colSpan={3} />
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        ) : null}

        {report.byType.length > 0 ? (
          <section aria-labelledby="report-by-type">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="report-by-type" className="text-base font-semibold text-ink">
                {t('by.typeTitle')}
              </h2>
              <Link
                href={breakdown}
                data-print-hide
                className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary hover:underline"
              >
                {t('by.toBreakdown')}
                <ArrowLeft className="h-4 w-4 ltr:-scale-x-100" aria-hidden="true" />
              </Link>
            </div>
            <div
              className="overflow-x-auto rounded-card border border-line bg-surface"
              tabIndex={0}
              role="region"
              aria-labelledby="report-by-type"
            >
              <table className="w-full min-w-[420px] text-sm">
                <thead className="border-b border-line text-xs text-subtle">
                  <tr>
                    <th scope="col" className={cn(th, 'ps-4 text-start')}>
                      {t('by.colType')}
                    </th>
                    <th scope="col" className={cn(th, 'text-end')}>
                      {t('by.colCount')}
                    </th>
                    <th scope="col" className={cn(th, 'pe-4 text-end')}>
                      {t('by.colAmount')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.byType.map((r) => (
                    <tr
                      key={r.type}
                      className="border-b border-line/60"
                      data-testid="report-type-row"
                    >
                      <td className="py-2 pe-3 ps-4 text-ink">
                        <Link href={breakdown} className="hover:text-primary hover:underline">
                          {discrepancyLabel(ta, r.type)}
                        </Link>
                      </td>
                      <td className="py-2 pe-3 text-end text-muted">{num(r.count)}</td>
                      <td className="py-2 pe-4 text-end text-ink">
                        <Money value={r.amountIls} context="line" locale={locale} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" className="py-2 pe-3 ps-4 text-start font-semibold text-ink">
                      {t('by.total')}
                    </th>
                    <td />
                    <td
                      className="py-2 pe-4 text-end font-semibold text-ink"
                      data-testid="report-type-total"
                      data-agorot={typeTotal.sumAgorot}
                    >
                      <Money agorot={typeTotal.sumAgorot} context="line" locale={locale} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {!frozen && typeTotal.gapAgorot > 0 ? (
              <p className="mt-2 text-xs text-muted" data-testid="report-cap-note">
                {rich(t('by.capNote', { amount: '{amount}' }), {
                  amount: (
                    <Money
                      agorot={typeTotal.gapAgorot}
                      context="inline"
                      decimals={2}
                      locale={locale}
                    />
                  ),
                })}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    );
  }

  /* ───────────────────────── כך זה נשלח ───────────────────────── */
  async function SentTab() {
    const digest = flags.monthlyDigestPreview
      ? await caller.monthlyReport.digest({ month, locale }).catch(() => null)
      : null;
    const { email, whatsapp } = sentPreview;
    const pdfLink =
      'inline-flex min-h-11 items-center gap-1.5 rounded-control border border-line bg-surface-2 px-3 py-2 text-sm font-semibold text-ink hover:border-primary/40';

    return (
      <div className="space-y-6" data-testid="report-sent">
        <Card padding="lg">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
              <Mail className="h-4 w-4 text-muted" aria-hidden="true" />
              {t('sent.emailTitle')}
            </h2>
            <span className="inline-flex items-center gap-2" data-print-hide>
              <button
                type="button"
                disabled
                aria-disabled="true"
                className="inline-flex min-h-11 cursor-not-allowed items-center gap-1.5 rounded-control border border-line bg-surface px-3 text-sm font-semibold text-muted"
                data-testid="report-copy-me"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                {t('sent.copyMe')}
              </button>
              <Badge tone="neutral">{t('sent.soon')}</Badge>
            </span>
          </div>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted">{t('sent.subject')}</dt>
            <dd className="text-ink" dir="auto" data-testid="report-email-subject">
              {email.subject}
            </dd>
            {digest ? (
              <>
                <dt className="text-muted">{t('sent.to')}</dt>
                <dd className="text-ink" dir="ltr">
                  {digest.to.length ? (
                    digest.to.join(', ')
                  ) : (
                    <span dir="auto">{t('sent.noRecipient')}</span>
                  )}
                </dd>
                <dt className="sr-only">{t('sent.sendOn', { date: '' })}</dt>
                <dd className="col-span-2 text-muted">
                  {frozen
                    ? t('sent.sentOn', { date: day(data.generatedAt) })
                    : t('sent.sendOn', { date: day(`${digest.sendOn}T09:00:00Z`) })}
                </dd>
              </>
            ) : null}
          </dl>
          <iframe
            title={t('sent.emailFrame')}
            srcDoc={email.html}
            sandbox=""
            data-testid="report-email-frame"
            className="mt-4 h-[640px] w-full rounded-card border border-line bg-surface"
          />
        </Card>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 [&>*]:min-w-0">
          <Card padding="lg">
            <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
              <MessageCircle className="h-4 w-4 text-muted" aria-hidden="true" />
              {t('sent.whatsappTitle')}
            </h2>
            <WhatsAppPreview text={whatsapp} locale={sentLocale} />
            <p className="mt-2 text-xs text-muted">{t('sent.whatsappNote')}</p>
          </Card>
          <Card padding="lg">
            <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
              <Download className="h-4 w-4 text-muted" aria-hidden="true" />
              {t('sent.pdfTitle')}
            </h2>
            <div className="mt-3 flex flex-wrap gap-2" data-print-hide>
              <a
                href={`/dashboard/reports/monthly/pdf?month=${month}&locale=he`}
                className={pdfLink}
                data-testid="report-pdf-he"
              >
                {t('sent.downloadHe')}
              </a>
              <a
                href={`/dashboard/reports/monthly/pdf?month=${month}&locale=en`}
                className={pdfLink}
              >
                {t('sent.downloadEn')}
              </a>
            </div>
          </Card>
        </div>
        <p className="text-center text-xs text-subtle">{t('sent.note')}</p>
      </div>
    );
  }
}
