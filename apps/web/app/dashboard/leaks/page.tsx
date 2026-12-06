import Link from 'next/link';
import { originalProps } from '@/lib/i18n/original';
import { auth } from '@/auth';
import { TRPCError } from '@trpc/server';
import { FileCheck2, Lock, TrendingUp } from 'lucide-react';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatNumber, formatPercent } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { leaks as leaksNs } from '@/lib/i18n/messages/leaks';
import {
  Badge,
  Card,
  EmptyState,
  EntitlementUpsell,
  LeakHeatmap,
  SectionHeader,
  Sparkline,
  entitlementCauseOf,
} from '@/lib/components';
import { canSeeRoute } from '@/lib/roles';
import { parseView } from '@/lib/components/views';
import { displayName } from '../approvals/vocab';
import { LeakExplorer } from './explorer';
import { OverContractCard } from '../contracts/over-contract';
import { HubTabs } from './hub-tabs';

export default async function LeaksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const view = parseView(await searchParams);
  const caller = await createServerCaller();
  const [t, locale] = await Promise.all([getT(leaksNs), getLocale()]);
  let leaks: Awaited<ReturnType<typeof caller.owner.leaks>> = [];
  let blocked: 'entitlement' | 'role' | null = null;
  const role = (
    (await auth())?.user as { role?: string } | undefined
  )?.role;
  try {
    // Owner-only procedure: answer the role case without a guaranteed-FORBIDDEN call.
    if (role !== 'owner') blocked = 'role';
    else leaks = await caller.owner.leaks({ limit: 50 });
  } catch (err) {
    // Distinguish a missing plan feature (→ upsell) from a role restriction
    // (→ explain the role requirement). Both arrive as FORBIDDEN.
    if (entitlementCauseOf(err)) {
      blocked = 'entitlement';
    } else if (err instanceof TRPCError && err.code === 'FORBIDDEN') {
      blocked = 'role';
    } else {
      throw err;
    }
  }

  // The report is for finance roles (the bookkeeper reads everything): never offer a link
  // the role cannot open (leaks-22).
  const canReport = role === 'owner' || role === 'manager' || role === 'bookkeeper';
  const proofOn = (await caller.recovery.flags().catch(() => null))?.leakProof ?? false;
  const tabs = <HubTabs active="overview" proof={proofOn} report={canReport} />;
  const linkCls =
    'touch-target inline-flex max-w-full items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-semibold text-primary ring-1 ring-line transition-colors hover:bg-surface-2 hover:text-ink';
  // The hub tabs carry breakdown / proof / prices / report; claims (W2-10) stays a link.
  const leakLinks = (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <Link href="/dashboard/leaks/claims" className={linkCls}>
        <FileCheck2 className="h-4 w-4" aria-hidden="true" />
        {t('claims.open')}
      </Link>
    </div>
  );
  // The explorer is for every finance role (owner/manager/bookkeeper); the
  // detective below stays owner-only.
  const explorer = role && canSeeRoute(role as Parameters<typeof canSeeRoute>[0], '/dashboard/leaks') ? (
    <LeakExplorer view={view} />
  ) : null;

  if (blocked === 'entitlement') {
    return (
      <div>
        <SectionHeader level={1} title={t('hub.title')} subtitle={t('hub.subtitle')} />
        <div className="flex flex-col">
          {/* Phone: the T1 leak first (W1-08); the tabs and links follow it. */}
          <div className="order-last sm:order-first">{tabs}{leakLinks}</div>
          {explorer}
        </div>
        <OverContractCard variant="compact" />
        <div id="prices" className="scroll-mt-24">
          <SectionHeader title={t('detective.title')} />
        </div>
        <EntitlementUpsell feature="advanced_analytics" title={t('detective.upsell')} />
      </div>
    );
  }

  if (blocked === 'role') {
    return (
      <div>
        <SectionHeader level={1} title={t('hub.title')} subtitle={t('hub.subtitle')} />
        <div className="flex flex-col">
          {/* Phone: the T1 leak first (W1-08); the tabs and links follow it. */}
          <div className="order-last sm:order-first">{tabs}{leakLinks}</div>
          {explorer}
        </div>
        <OverContractCard variant="compact" />
        {/* T4: a calm note, never an alarm, for a section this role does not see. */}
        <Card id="prices" padding="md" className="flex scroll-mt-24 items-center gap-3 bg-surface-2 text-muted" data-testid="creep-role-note">
          <Lock className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{t('detective.roleOnly')}</span>
        </Card>
      </div>
    );
  }

  const rows = leaks.map((l) => ({
    ...l,
    productName: displayName(locale, l.productName, l.productNameEn),
    supplierName: displayName(locale, l.supplierName, l.supplierNameEn),
    // Tiles, totals and the table show money actually paid above the median in
    // the last 30 days (not the latest-price projection).
    monthExcessIls: l.paidExcessIls,
  }));
  const totalExcess = rows.reduce((sum, r) => sum + r.monthExcessIls, 0);
  const worst = rows.reduce((m, r) => Math.max(m, r.deltaPct), 0);
  const money = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });

  return (
    <div>
      <SectionHeader level={1} title={t('hub.title')} subtitle={t('hub.subtitle')} />
      <div className="flex flex-col">
        {/* Phone: the T1 leak first (W1-08); the tabs and links follow it. */}
        <div className="order-last sm:order-first">{tabs}{leakLinks}</div>
        {explorer}
      </div>
      {/* Wave-1: lines billed above contract (renders nothing when off / none). */}
      <OverContractCard variant="compact" />

      {/* Prices that rose: a 30-day trend in its own calm section — never the leak's word, red or droplet. */}
      {/* `#prices`: the price-creep section's own address ("מחירים שעלו"), e.g. from the home's price card. */}
      <div id="prices" className="scroll-mt-24">
        <SectionHeader title={t('detective.title')} subtitle={t('detective.subtitle')} />
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={<TrendingUp className="h-6 w-6" />}
          title={t('detective.emptyTitle')}
          description={t('detective.emptyDescription')}
        />
      ) : (
        <div className="space-y-8">
          {/* At-a-glance totals of the price trend — calm warn tone, not the leak's danger. */}
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <CreepTile label={t('detective.totalLabel')} value={formatIls(totalExcess, { locale })} title={money(totalExcess)} hint={t('detective.totalHint')} />
            <CreepTile label={t('detective.hotspots')} value={formatNumber(rows.length, locale)} hint={t('detective.hotspotsHint')} />
            <CreepTile
              label={t('detective.worst')}
              value={<bdi>+{formatPercent(worst, locale, 1)}</bdi>}
              hint={t('detective.worstHint')}
            />
          </dl>

          {/* The signature glowing heatmap. */}
          <LeakHeatmap
            // Each tile is a door to its row below (a11y-19, the drill contract).
            items={rows.map((r, i) => ({ ...r, href: `#creep-${i}` }))}
            locale={locale}
            labels={{ mild: t('heatmap.mild'), severe: t('heatmap.severe'), more: t('heatmap.more') }}
          />

          {/* Full table — on phones each row is a card with ₪ at the line end (leaks-09: no hidden ₪, no sideways scroll). */}
          {/* Focusable + labelled so keyboard users can scroll it (axe scrollable-region-focusable). */}
          <Card
            elevated
            padding="none"
            flow
            tabIndex={0}
            role="region"
            aria-label={t('detective.caption')}
            className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <table className="w-full text-sm sm:min-w-[640px]">
              <caption className="sr-only">{t('detective.caption')}</caption>
              <thead className="border-b border-line bg-surface-2 text-xs text-subtle max-sm:sr-only">
                <tr>
                  <th scope="col" className="p-3 text-start font-semibold">{t('detective.colProduct')}</th>
                  <th scope="col" className="p-3 text-start font-semibold">{t('detective.colSupplier')}</th>
                  <th scope="col" className="p-3 text-right font-semibold">{t('detective.colMedian')}</th>
                  <th scope="col" className="p-3 text-right font-semibold">{t('detective.colLast')}</th>
                  <th scope="col" className="p-3 text-start font-semibold">{t('detective.colChange')}</th>
                  <th scope="col" className="p-3 text-start font-semibold">{t('detective.colTrend')}</th>
                  <th scope="col" className="p-3 text-right font-semibold">{t('detective.colExcess')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr
                    key={`${row.productId}-${row.supplierId}`}
                    id={`creep-${i}`}
                    data-amount={row.monthExcessIls}
                    className="scroll-mt-24 border-t border-line transition-colors hover:bg-surface-2/60 target:bg-warn/12 max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:gap-x-3 max-sm:px-3 max-sm:py-2 [&>td]:max-sm:p-0"
                  >
                    <td className="p-3">
                      <div className="font-medium text-ink">{row.productName}</div>
                      {/* Categories are Hebrew-only data: not shown under English names (leaks-34). */}
                      {locale === 'he' && row.category ? (
                        <div className="text-xs text-subtle" {...originalProps(row.category)}>
                          {row.category}
                        </div>
                      ) : null}
                    </td>
                    <td className="p-3 text-muted">{row.supplierName}</td>
                    <td className="p-3 text-right tabular-nums text-muted">{money(row.baselineP50)}</td>
                    <td className="p-3 text-right tabular-nums text-ink">{money(row.lastObservedPrice)}</td>
                    <td className="p-3">
                      <Badge tone="warning">
                        <bdi>+{formatPercent(row.deltaPct, locale, 1)}</bdi>
                      </Badge>
                    </td>
                    <td className="p-3">
                      <Sparkline data={row.series} />
                    </td>
                    <td className="p-3 text-right font-semibold tabular-nums text-ink">{money(row.monthExcessIls)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}
    </div>
  );
}

function CreepTile({ label, value, hint, title }: { label: string; value: React.ReactNode; hint?: string; title?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <dt className="flex items-center gap-2 text-sm font-semibold text-subtle">
        <TrendingUp className="h-4 w-4 text-warn" aria-hidden="true" />
        {label}
      </dt>
      <dd className="mt-1.5 text-2xl font-semibold tabular-nums text-ink" title={title}>
        {value}
      </dd>
      {hint ? <dd className="mt-1 text-xs text-muted">{hint}</dd> : null}
    </div>
  );
}
