import Link from 'next/link';
import { TRPCError } from '@trpc/server';
import { AlertTriangle, ClipboardCheck, Network, Scale, ShieldCheck, Triangle, Undo2 } from 'lucide-react';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatDate, formatNumber, formatPercent } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { originalProps } from '@/lib/i18n/original';
import type { Locale } from '@/lib/i18n/config';
import { chain } from '@/lib/i18n/messages/chain';
import { approvals } from '@/lib/i18n/messages/approvals';
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import { components } from '@/lib/i18n/messages/components';
import type { MessageKey } from '@/lib/i18n/translate';
import {
  Badge,
  Card,
  EmptyState,
  EntitlementUpsell,
  KpiCard,
  SectionHeader,
  StatusDot,
  cn,
  displayName,
  entitlementCauseOf,
} from '@/lib/components';
import { formatDay } from '@/lib/components/money/format';
import { ViewToolbar, parseView, rangeLabel } from '@/lib/components/views';
import { PlainTable, type PlainColumn } from '@/lib/components/table/PlainTable';
import { SwitchBranchButton } from './switch-button';
import { chainSparkline, wholeShekelRows } from './display';
import { SHOW_CAUGHT_BEFORE_PAYMENT } from '@/lib/caughtGate';

type Overview = Awaited<ReturnType<Awaited<ReturnType<typeof createServerCaller>>['chain']['overview']>>;
type Alerts = Awaited<ReturnType<Awaited<ReturnType<typeof createServerCaller>>['chain']['alerts']>>;
/** Same floor as the router's ALERT_MIN_LEAK_ILS (copy only). */
const ALERT_MIN_LEAK_ILS = 50;
/** A link of its own in the header's line, with the phone's 44 px touch height. */
const HEADER_LINK = 'inline-flex min-h-6 items-center font-semibold text-primary hover:text-ink [@media(pointer:coarse)]:min-h-11';
/** The title of a card: when it needs a sign, the sign is the dot before it (SPEC §2). */
const CARD_TITLE = 'flex items-center gap-2 text-xs font-semibold text-subtle ltr:uppercase ltr:tracking-wider';

/** 'YYYY-MM' of an instant in Israel time (heatmap columns are local months). */
function ymOf(value: string | Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).formatToParts(
    new Date(value),
  );
  return `${parts.find((p) => p.type === 'year')!.value}-${parts.find((p) => p.type === 'month')!.value}`;
}

function monthLabel(month: string, locale: Locale, style: 'long' | 'short' = 'long'): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return formatDate(new Date(Date.UTC(y, m - 1, 15, 12)), locale, {
    month: style,
    year: style === 'long' ? 'numeric' : '2-digit',
  });
}

/** Heatmap colour by leak share of spend — calm green when clean, gold under target, orange → red over it. */

function heatClass(pct: number | null, leak: number): string {
  // Bands around the 1.5% pilot target. Over target (≥1.5%) gets a stronger tint +
  // inset ring and ink text, so 1.7% never reads as calm; text stays ≥6.5:1.
  if (pct === null) return leak > 0 ? 'bg-warn/30 text-ink ring-1 ring-inset ring-warn/60' : 'bg-surface-2 text-subtle';
  if (pct <= 0) return 'bg-primary/10 text-primary';
  if (pct < 0.01) return 'bg-primary/20 text-primary';
  if (pct < 0.015) return 'bg-gold/20 text-gold';
  if (pct < 0.02) return 'bg-warn/30 text-ink ring-1 ring-inset ring-warn/60';
  if (pct < 0.03) return 'bg-danger/30 text-ink ring-1 ring-inset ring-danger/60';
  return 'bg-danger/50 text-ink font-semibold ring-1 ring-inset ring-danger';
}

export default async function ChainPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [caller, t, ta, tc, locale, sp] = await Promise.all([
    createServerCaller(),
    getT(chain),
    getT(approvals),
    getT(components),
    getLocale(),
    searchParams,
  ]);
  // The shared view controls (period / custom range / compare) — the URL is the source of truth.
  const view = parseView(sp);

  let data: Overview | null = null;
  let blocked: 'entitlement' | 'role' | null = null;
  // chainAlerts (flag): the weekly card; `enabled: false` when the flag is off.
  // It never blocks the page — an error just hides the card.
  const alertsP: Promise<Alerts | null> = caller.chain.alerts().catch(() => null);
  try {
    data = await caller.chain.overview({
      view: { period: view.period, ...(view.period === 'custom' ? { from: view.from, to: view.to } : {}) },
      compare: view.compare,
    });
  } catch (err) {
    if (entitlementCauseOf(err)) blocked = 'entitlement';
    else if (err instanceof TRPCError && err.code === 'FORBIDDEN') blocked = 'role';
    else throw err;
  }

  if (!data) {
    return (
      <div>
        <SectionHeader level={1} title={t('dashboard.title')} />
        {blocked === 'entitlement' ? (
          <EntitlementUpsell feature="chain" title={t('dashboard.upsell')} />
        ) : (
          <EmptyState
            icon={<Network className="h-6 w-6" />}
            title={t('dashboard.ownerOnly')}
            description={t('dashboard.ownerOnlyBody')}
          />
        )}
        {blocked === 'entitlement' ? (
          <p className="mx-auto mt-3 max-w-md text-center text-sm text-muted">{t('dashboard.upsellBody')}</p>
        ) : null}
      </div>
    );
  }

  const alerts = await alertsP;
  // Display only: whole-₪ rows (= each branch's own dashboard) and totals printed as their sum.
  const leakShown = wholeShekelRows(data.branches.map((b) => b.leakIls));
  const spendShown = wholeShekelRows(data.branches.map((b) => b.spendIls));
  // Same rule for the caught / claimed split: Σ of each branch's own (dashboard) rounding.
  const caughtShown = wholeShekelRows(data.branches.map((b) => b.caughtBeforePaymentIls));
  const claimedShown = wholeShekelRows(data.branches.map((b) => b.claimedIls));
  const ils = (v: number) => formatIls(v, { locale });
  const typeLabel = (v: string) => ta(`types.${v}.label` as MessageKey<typeof approvalsHe>);
  /** A calendar day the server already worked out in Israel time ('YYYY-MM-DD'), written in full: 30.12.2026. */
  const day = (ymd: string) => formatDay(`${ymd}T12:00:00Z`, locale);
  const pct = (v: number | null) => (v === null ? t('dashboard.ranking.noSpend') : formatPercent(v, locale, 1));
  const { totals } = data;
  const worst = data.branches.find((b) => b.restaurantId === data.worstBranchId) ?? null;
  const nameOf = new Map(data.branches.map((b) => [b.restaurantId, b.name]));
  // A missing month cell makes the sparkline unavailable (no sparkline), never ₪0 (G-16).
  const chainSpark = chainSparkline(data.months, data.heatmap) ?? undefined;
  const noData = totals.spendIls === 0 && totals.leakIls === 0;
  const compared = data.compare !== 'off';
  // No % against a comparison period with almost no data (totals.thinBase): calm, never a false alarm.
  const leakDeltaPct =
    totals.prevLeakIls !== null && totals.prevLeakIls > 0 && !totals.thinBase
      ? Math.round(((totals.leakIls - totals.prevLeakIls) / totals.prevLeakIls) * 100)
      : undefined;
  const periodLabel = data.periodStart && data.periodEnd ? rangeLabel(view.period, data.periodStart, data.periodEnd, locale) : '';
  // Heatmap columns inside the selected period are highlighted.
  const inPeriod = new Set<string>();
  if (data.periodStart && data.periodEnd) {
    const first = ymOf(data.periodStart);
    const last = ymOf(new Date(new Date(data.periodEnd).getTime() - 1));
    for (const m of data.months) if (m >= first && m <= last) inPeriod.add(m);
  }
  const ranking = data.branches.map((b, i) => ({ ...b, leakShown: leakShown.rows[i]!, spendShown: spendShown.rows[i]! }));
  const branchName = (b: Overview['branches'][number]) => (
    <>
      {b.restaurantId === data.worstBranchId ? (
        <>
          <StatusDot tone="leak" className="me-2 align-middle" />
          <span className="sr-only">{t('dashboard.worst.title')}: </span>
        </>
      ) : null}
      <span className="font-semibold" {...originalProps(b.name)}>{b.name}</span>
      {b.restaurantId === data.activeRestaurantId ? <Badge tone="accent" className="ms-2">{t('dashboard.ranking.active')}</Badge> : null}
    </>
  );
  const switchTo = (b: Overview['branches'][number]) =>
    b.restaurantId === data.activeRestaurantId ? null : (
      <SwitchBranchButton restaurantId={b.restaurantId} label={t('dashboard.ranking.switchTo')} variant="ghost" testId="chain-switch" />
    );

  return (
    <div>
      <SectionHeader
        level={1}
        title={t('dashboard.title')}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2">
            {/* On a phone the two links stand on a line of their own, so the first line ends without a "·". */}
            <span className="inline-flex w-full items-center gap-2 sm:w-auto">
              {t('dashboard.scopeNote', { count: data.branches.length })}
              <span aria-hidden="true" className="hidden sm:inline">
                ·
              </span>
            </span>
            <span className="inline-flex items-center gap-2">
              <Link href="/dashboard/branches" className={HEADER_LINK} data-testid="chain-manage-branches">
                {t('switcher.manageLink')}
              </Link>
              <span aria-hidden="true">·</span>
              <Link href="/dashboard/chain/matrix" className={HEADER_LINK} data-testid="chain-open-matrix">
                {t('matrix.open')}
              </Link>
            </span>
          </span>
        }
      />
      <ViewToolbar
        page="chain"
        view={view}
        period
        compare
        saved
        exportData={{
          columns: [
            { key: 'rank', label: t('dashboard.ranking.rank') },
            { key: 'branch', label: t('dashboard.ranking.branch') },
            { key: 'leak', label: t('dashboard.ranking.leak') },
            { key: 'leakPct', label: t('dashboard.ranking.leakPct') },
            { key: 'spend', label: t('dashboard.ranking.spend') },
            { key: 'open', label: t('dashboard.ranking.open') },
            ...(compared ? [{ key: 'delta', label: t('dashboard.ranking.trend') }] : []),
          ],
          rows: data.branches.map((b) => ({
            rank: b.rank,
            branch: b.name,
            leak: b.leakIls,
            leakPct: b.leakPct === null ? null : Math.round(b.leakPct * 10000) / 100,
            spend: b.spendIls,
            open: b.openDiscrepancies,
            delta: b.leakDeltaIls,
          })),
        }}
      />
      {data.truncated ? (
        <p className="mb-4 text-xs text-warn">{t('dashboard.truncated', { count: formatNumber(data.branches.length, locale) })}</p>
      ) : null}

      <p className="mb-3 font-mono text-xs uppercase tracking-wider text-subtle" data-testid="chain-month-label">
        {periodLabel}
      </p>

      {/* KPI row — the chain's ₪ story. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="chain-kpis">
        <KpiCard
          label={t('dashboard.kpis.leak')}
          value={<span data-testid="chain-leak">{ils(leakShown.total)}</span>}
          tone={totals.leakIls > 0 ? 'danger' : 'neutral'}
          emphasis={totals.leakIls > 0}
          icon={<AlertTriangle className="h-5 w-5" />}
          subtitle={t('dashboard.kpis.leakOf', { spend: ils(spendShown.total) })}
          delta={leakDeltaPct}
          deltaTone="bad"
          sparkline={chainSpark}
        />
        <KpiCard
          label={t('dashboard.kpis.leakPct')}
          value={<span data-testid="chain-leak-pct">{totals.leakPct === null ? '—' : formatPercent(totals.leakPct, locale, 1)}</span>}
          tone={totals.leakPct !== null && totals.leakPct >= 0.015 ? 'warning' : 'neutral'}
          icon={<Network className="h-5 w-5" />}
          subtitle={
            compared
              ? t('dashboard.kpis.vsPrev', {
                  value: totals.prevLeakPct === null ? '—' : formatPercent(totals.prevLeakPct, locale, 1),
                })
              : t('dashboard.kpis.leakOf', { spend: ils(spendShown.total) })
          }
        />
        {/* Owner G-14 Q2: no "caught before payment" until H-03 — the card shows "claimed" alone. */}
        <KpiCard
          label={t(SHOW_CAUGHT_BEFORE_PAYMENT ? 'dashboard.kpis.caught' : 'dashboard.kpis.claimed')}
          value={
            SHOW_CAUGHT_BEFORE_PAYMENT ? (
              <span data-testid="chain-caught">{ils(caughtShown.total)}</span>
            ) : (
              <span data-testid="chain-claimed">{ils(claimedShown.total)}</span>
            )
          }
          icon={<ShieldCheck className="h-5 w-5" />}
          subtitle={
            SHOW_CAUGHT_BEFORE_PAYMENT ? (
              <>
                {t('dashboard.kpis.caughtHint')}
                <span className="block">
                  {t('dashboard.kpis.claimed')}: <span className="font-mono tabular-nums" data-testid="chain-claimed">{ils(claimedShown.total)}</span>
                </span>
              </>
            ) : undefined
          }
        />
        <KpiCard
          label={t('dashboard.kpis.pending')}
          value={<span data-testid="chain-open">{formatNumber(totals.openDiscrepancies, locale)}</span>}
          tone={totals.openDiscrepancies > 0 ? 'warning' : 'neutral'}
          icon={<ClipboardCheck className="h-5 w-5" />}
          subtitle={t('dashboard.kpis.pendingHint', { count: formatNumber(totals.pendingApprovals, locale) })}
        />
      </div>

      {/* Worst branch callout. */}
      <Card elevated padding="md" className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0" data-testid="chain-worst">
          <p className={CARD_TITLE}>
            {worst ? <StatusDot tone="leak" /> : null}
            <span>{t('dashboard.worst.title')}</span>
          </p>
          {worst ? (
            <p className="mt-1 text-base text-ink">
              <span className="font-semibold" {...originalProps(worst.name)}>{worst.name}</span>
              <span className="text-muted">
                {' · '}
                {t('dashboard.worst.body', {
                  leak: ils(worst.leakIls),
                  pct: pct(worst.leakPct),
                  open: worst.openDiscrepancies,
                })}
              </span>
            </p>
          ) : (
            <p className="mt-1 text-base text-ink">{t('dashboard.worst.clean')}</p>
          )}
        </div>
        {worst && worst.restaurantId !== data.activeRestaurantId ? (
          <SwitchBranchButton restaurantId={worst.restaurantId} label={t('dashboard.worst.cta')} variant="danger" testId="chain-worst-switch" />
        ) : null}
      </Card>

      {/* chainAlerts (flag): the branch to look at this week + each branch's main leak driver. */}
      {alerts?.enabled ? (
        <Card elevated padding="md" className="mt-6" data-testid="chain-alerts">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className={CARD_TITLE}>
                {alerts.focus ? <StatusDot tone="leak" /> : null}
                <span>{t('dashboard.alerts.title')}</span>
              </p>
              <p className="mt-0.5 text-xs text-subtle" data-testid="chain-alerts-window">
                {alerts.from && alerts.to ? t('dashboard.alerts.window', { from: day(alerts.from), to: day(alerts.to) }) : null}
              </p>
              {alerts.focus ? (
                <div className="mt-1" data-testid="chain-alerts-focus">
                  <p className="text-base text-ink">
                    <span className="font-semibold" {...originalProps(alerts.focus.name)}>{alerts.focus.name}</span>
                    <span className="text-muted">
                      {' · '}
                      {alerts.focus.leakPct === null
                        ? t('dashboard.alerts.bodyNoSpend', { leak: ils(alerts.focus.leakIls) })
                        : t('dashboard.alerts.body', { leak: ils(alerts.focus.leakIls), pct: pct(alerts.focus.leakPct) })}
                    </span>
                  </p>
                  {alerts.focus.topDriver ? (
                    <p className="mt-0.5 text-sm text-ink" data-testid="chain-alerts-driver">
                      {t('dashboard.alerts.driver', {
                        type: typeLabel(alerts.focus.topDriver.type),
                        amount: ils(alerts.focus.topDriver.leakIls),
                      })}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="mt-1 text-base text-ink" data-testid="chain-alerts-calm">
                  {t('dashboard.alerts.calm', { min: ils(ALERT_MIN_LEAK_ILS) })}
                </p>
              )}
            </div>
            {alerts.focus && alerts.focus.restaurantId !== data.activeRestaurantId ? (
              <SwitchBranchButton restaurantId={alerts.focus.restaurantId} label={t('dashboard.alerts.cta')} variant="secondary" testId="chain-alerts-switch" />
            ) : null}
          </div>
          {alerts.branches.length > 1 ? (
            <div className="mt-4 border-t border-line pt-3">
              <p className="mb-2 text-xs font-semibold text-subtle">{t('dashboard.alerts.byBranch')}</p>
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {alerts.branches.map((b) => (
                  <li key={b.restaurantId} className="min-w-0 rounded-lg border border-line/60 bg-surface-2/40 px-3 py-2 text-sm" data-testid="chain-alerts-branch">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-semibold text-ink" {...originalProps(b.name)}>{b.name}</span>
                      <span className={cn('shrink-0 font-mono tabular-nums', b.leakIls > 0 ? 'text-ink' : 'text-subtle')}>{ils(b.leakIls)}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      {b.topDriver
                        ? `${typeLabel(b.topDriver.type)} · ${ils(b.topDriver.leakIls)}`
                        : t('dashboard.alerts.noLeak')}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>
      ) : null}

      {noData ? (
        <EmptyState className="mt-8" title={t('dashboard.empty.title')} />
      ) : null}

      {/* Ranking table. */}
      <section className="mt-10">
        <SectionHeader title={t('dashboard.ranking.title')} />
        <PlainTable
          testId="chain-ranking"
          caption={t('dashboard.ranking.title')}
          rows={ranking}
          rowKey={(b) => b.restaurantId}
          rowMarks={() => ({ 'data-testid': 'chain-branch-row' })}
          nameIsHeader={false}
          perLine={3}
          tight
          columns={[
            {
              id: 'rank',
              header: t('dashboard.ranking.rank'),
              kind: 'number',
              mobile: 'hidden',
              cell: (b) => <span className="text-subtle">{formatNumber(b.rank, locale)}</span>,
            },
            {
              id: 'branch',
              header: t('dashboard.ranking.branch'),
              identity: true,
              cell: branchName,
              // On a card the place in the ranking stands before the name.
              mobileCell: (b) => (
                <>
                  <span className="me-1 font-normal tabular-nums text-subtle">{formatNumber(b.rank, locale)}</span>{' '}
                  {branchName(b)}
                </>
              ),
            },
            {
              id: 'leak',
              header: t('dashboard.ranking.leak'),
              kind: 'money',
              cell: (b) => <span className={cn(b.restaurantId === data.worstBranchId && 'font-semibold')}>{ils(b.leakShown)}</span>,
            },
            { id: 'leakPct', header: t('dashboard.ranking.leakPct'), kind: 'number', cell: (b) => <span className="text-muted">{pct(b.leakPct)}</span> },
            { id: 'spend', header: t('dashboard.ranking.spend'), kind: 'money', cell: (b) => <span className="text-muted">{ils(b.spendShown)}</span> },
            {
              id: 'open',
              header: t('dashboard.ranking.open'),
              kind: 'number',
              cell: (b) => <span className="text-muted">{formatNumber(b.openDiscrepancies, locale)}</span>,
            },
            ...(compared
              ? [
                  {
                    id: 'trend',
                    header: t('dashboard.ranking.trend'),
                    kind: 'number' as const,
                    cell: (b: (typeof ranking)[number]) =>
                      b.leakDeltaIls === null ? (
                        <span className="text-xs text-subtle">—</span>
                      ) : b.leakDeltaIls === 0 ? (
                        <span className="text-xs text-subtle">{t('dashboard.ranking.flat')}</span>
                      ) : b.thinBase ? (
                        <span className="text-xs text-muted" data-delta="thin">
                          {b.leakDeltaIls > 0 ? '+' : '−'}
                          {ils(Math.abs(b.leakDeltaIls))}
                          <span className="block text-xs text-subtle">{t('dashboard.ranking.thinBase')}</span>
                        </span>
                      ) : (
                        // As the shared change (SPEC, kit "שינוי"): a rise in ink with the mark in the leak colour, a fall in green.
                        <span className={cn('inline-flex items-center gap-1 text-xs', b.leakDeltaIls > 0 ? 'text-ink' : 'text-gold')}>
                          {/* G11: the ▲/▼ mark is drawn (no UI face has U+25B2/25BC), never mirrored. */}
                          <Triangle className={cn('h-2 w-2 shrink-0', b.leakDeltaIls > 0 ? 'fill-danger-dot' : 'rotate-180 fill-current')} strokeWidth={0} aria-hidden="true" />
                          <span className="sr-only">{tc(b.leakDeltaIls > 0 ? 'ds.delta.upBy' : 'ds.delta.downBy')} </span>
                          {ils(Math.abs(b.leakDeltaIls))}
                        </span>
                      ),
                  },
                ]
              : []),
            { id: 'action', header: t('dashboard.ranking.action'), quiet: true, width: 'whitespace-nowrap', cell: switchTo },
          ]}
          card={(b) => (b.restaurantId === data.activeRestaurantId ? {} : { actions: <div className="-mb-2 -ms-3 mt-1">{switchTo(b)}</div> })}
        />
      </section>

      {/* Branch × month heatmap. */}
      <section className="mt-10">
        <SectionHeader title={t('dashboard.heatmap.title')} subtitle={t('dashboard.heatmap.subtitle')} />
        <PlainTable
          testId="chain-heatmap"
          caption={t('dashboard.heatmap.title')}
          rows={data.heatmap}
          rowKey={(row) => row.restaurantId}
          className="[--row-h:44px]"
          columns={[
            {
              id: 'branch',
              header: t('dashboard.ranking.branch'),
              identity: true,
              cell: (row) => <span {...originalProps(nameOf.get(row.restaurantId) ?? '')}>{nameOf.get(row.restaurantId) ?? ''}</span>,
            },
            ...data.months.map((m): PlainColumn<Overview['heatmap'][number]> => ({
              id: m,
              header: monthLabel(m, locale, 'short'),
              tint: true,
              width: 'w-[11%]',
              chosen: inPeriod.has(m),
              cell: (row) => {
                const c = row.cells.find((x) => x.month === m);
                return c ? (
                  <span
                    title={t('dashboard.heatmap.cell', {
                      branch: nameOf.get(row.restaurantId) ?? '',
                      month: monthLabel(c.month, locale),
                      leak: ils(c.leakIls),
                      pct: pct(c.leakPct),
                    })}
                    className={cn('block rounded-lg px-1 py-2 text-xs tabular-nums', heatClass(c.leakPct, c.leakIls), inPeriod.has(c.month) && 'ring-1 ring-primary/40')}
                  >
                    {c.spendIls === 0 && c.leakIls === 0 ? t('dashboard.heatmap.empty') : pct(c.leakPct)}
                  </span>
                ) : null;
              },
            })),
          ]}
        />
        <div className="mt-3 flex items-center justify-end gap-2 text-[11px] text-subtle" aria-hidden="true">
          <span>{t('dashboard.heatmap.legendLow')}</span>
          {['bg-primary/20', 'bg-gold/20', 'bg-warn/30 ring-1 ring-inset ring-warn/60', 'bg-danger/30 ring-1 ring-inset ring-danger/60', 'bg-danger/50 ring-1 ring-inset ring-danger'].map((c) => (
            <span key={c} className={cn('h-3 w-6 rounded', c)} />
          ))}
          <span>{t('dashboard.heatmap.legendHigh')}</span>
        </div>
      </section>

      {/* Price disparity across branches (feature flag: priceDisparity). */}
      {data.priceDisparities ? (
        <section className="mt-10" data-testid="chain-disparity">
          <SectionHeader title={t('dashboard.disparity.title')} subtitle={t('dashboard.disparity.subtitle')} />
          {data.priceDisparities.length === 0 ? (
            <EmptyState icon={<Scale className="h-6 w-6" />} title={t('dashboard.disparity.empty')} />
          ) : (
            <Card padding="none" className="divide-y divide-line/60">
              {data.priceDisparities.map((d) => {
                const sup = displayName(d.supplierName, d.supplierNameEn, locale);
                const prod = displayName(d.productName, d.productNameEn, locale);
                const per = (v: number) =>
                  t('dashboard.disparity.perUnit', { price: formatIls(v, { locale, maximumFractionDigits: 2 }), unit: d.unit });
                return (
                  <details key={d.key} className="group" data-testid="chain-disparity-row">
                    <summary className="grid cursor-pointer list-none grid-cols-1 gap-3 px-5 py-4 hover:bg-surface-2/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_auto_auto] md:items-center">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink">
                          <span {...originalProps(prod.primary)}>{prod.primary}</span>
                          <Badge tone={d.method === 'sku' ? 'accent' : 'info'} className="ms-2 align-middle">
                            {t(`dashboard.disparity.method.${d.method}`)}
                          </Badge>
                        </p>
                        <p className="text-xs text-subtle">
                          <span {...originalProps(sup.primary)}>{sup.primary}</span>
                          {prod.secondary ? (
                            <>
                              {' · '}
                              <span {...originalProps(prod.secondary)}>{prod.secondary}</span>
                            </>
                          ) : null}
                        </p>
                      </div>
                      <div className="text-sm">
                        <p className="text-xs uppercase tracking-wider text-subtle">{t('dashboard.disparity.cheapest')}</p>
                        <p className="truncate text-ink" {...originalProps(d.cheapest.name)}>{d.cheapest.name}</p>
                        <p className="font-mono text-xs tabular-nums text-ink">{per(d.cheapest.avgPrice)}</p>
                      </div>
                      <div className="text-sm">
                        <p className="text-xs uppercase tracking-wider text-subtle">{t('dashboard.disparity.priciest')}</p>
                        <p className="truncate text-ink" {...originalProps(d.priciest.name)}>{d.priciest.name}</p>
                        <p className="font-mono text-xs tabular-nums text-ink">{per(d.priciest.avgPrice)}</p>
                      </div>
                      <div className="text-sm md:text-end">
                        <p className="text-xs uppercase tracking-wider text-subtle">{t('dashboard.disparity.delta')}</p>
                        <p className="font-mono font-semibold tabular-nums text-ink">+{formatPercent(d.deltaPct, locale, 1)}</p>
                      </div>
                      <div className="text-sm md:text-end">
                        <p className="text-xs uppercase tracking-wider text-subtle">{t('dashboard.disparity.impact')}</p>
                        <p className="font-mono text-base font-semibold tabular-nums text-ink" data-testid="chain-disparity-impact">{ils(d.impactIls)}</p>
                      </div>
                    </summary>
                    <div className="bg-surface-2/40 px-5 pb-4 pt-1">
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-subtle">{t('dashboard.disparity.drill')}</p>
                      <PlainTable
                        testId="chain-disparity-lines"
                        caption={t('dashboard.disparity.drill')}
                        rows={d.lines}
                        rowKey={(l) => l.invoiceLineId}
                        className="[--cell-px:12px] [--row-h:32px]"
                        columns={[
                          {
                            id: 'branch',
                            header: t('dashboard.disparity.drillBranch'),
                            identity: true,
                            cell: (l) => <span {...originalProps(nameOf.get(l.restaurantId) ?? '')}>{nameOf.get(l.restaurantId) ?? ''}</span>,
                          },
                          { id: 'invoice', header: t('dashboard.disparity.drillInvoice'), cell: (l) => <span className="tabular-nums text-muted">{l.invoiceNumber}</span> },
                          { id: 'date', header: t('dashboard.disparity.drillDate'), cell: (l) => <span className="tabular-nums text-muted">{formatDay(l.invoiceDate, locale)}</span> },
                          { id: 'qty', header: t('dashboard.disparity.drillQty'), kind: 'number', cell: (l) => <span className="text-muted">{formatNumber(l.qty, locale)}</span> },
                          {
                            id: 'price',
                            header: t('dashboard.disparity.drillPrice'),
                            kind: 'money',
                            mobile: 'primary',
                            cell: (l) => formatIls(l.unitPrice, { locale, maximumFractionDigits: 2 }),
                          },
                        ]}
                      />
                    </div>
                  </details>
                );
              })}
            </Card>
          )}
          <p className="mt-2 text-xs text-subtle">{t('dashboard.disparity.note')}</p>
        </section>
      ) : null}

      {/* Top suppliers across branches. */}
      <section className="mt-10">
        <SectionHeader title={t('dashboard.suppliers.title')} />
        {data.topSuppliers.length === 0 ? (
          <EmptyState icon={<Undo2 className="h-6 w-6" />} title={t('dashboard.suppliers.empty')} />
        ) : (
          <PlainTable
            testId="chain-suppliers"
            caption={t('dashboard.suppliers.title')}
            rows={data.topSuppliers}
            rowKey={(s) => s.key}
            columns={[
              {
                id: 'supplier',
                header: t('dashboard.suppliers.supplier'),
                identity: true,
                cell: (s) => {
                  const dn = displayName(s.name ?? '—', s.nameEn, locale);
                  return <span {...originalProps(dn.primary)}>{dn.primary}</span>;
                },
              },
              {
                id: 'branches',
                header: t('dashboard.suppliers.branches'),
                cell: (s) => (
                  <span className="inline-flex flex-wrap gap-1 align-middle">
                    {s.branchIds.map((id) => {
                      const n = nameOf.get(id) ?? '';
                      return (
                        <Badge key={id} tone="neutral">
                          <span {...originalProps(n)}>{n}</span>
                        </Badge>
                      );
                    })}
                  </span>
                ),
              },
              { id: 'leak', header: t('dashboard.suppliers.leak'), kind: 'money', cell: (s) => <span className="font-semibold">{ils(s.leakIls)}</span> },
              { id: 'leakPct', header: t('dashboard.suppliers.leakPct'), kind: 'number', cell: (s) => <span className="text-muted">{pct(s.leakPct)}</span> },
              { id: 'spend', header: t('dashboard.suppliers.spend'), kind: 'money', cell: (s) => <span className="text-muted">{ils(s.spendIls)}</span> },
            ]}
            note={(s) => {
              const { secondary } = displayName(s.name ?? '—', s.nameEn, locale);
              return secondary ? <span {...originalProps(secondary)}>{secondary}</span> : null;
            }}
          />
        )}
      </section>
    </div>
  );
}
