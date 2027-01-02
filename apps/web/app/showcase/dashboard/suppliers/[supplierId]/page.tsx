'use client';

import { useGSAP } from '@gsap/react';
import { gsap } from 'gsap';
import { whenMotionOk } from '../../../_lib/motion';
import {
  ArrowDown,
  ArrowUp,
  FileText,
  MessageCircle,
  Minus,
  Phone,
  ShieldAlert,
} from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { use, useRef, useState } from 'react';
import { Button } from '@/lib/components/Button';
import { cn } from '@/lib/components/cn';
import { MetricTile } from '@/lib/components/money/MetricTile';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatRelative } from '@/lib/i18n/format';
import { showcase } from '@/lib/i18n/messages/showcase';
import { formatIls } from '@/lib/money';
import { ilsExact } from '../../../_lib/money';
import { demoDateTime } from '../../../_lib/time';
import { mockText } from '../../../_lib/mockText';
import { InvoiceStatus, Status, useGapCount, TILE } from '../../_components/status';
import { InvoiceScanViewer } from '../../_components/InvoiceScanViewer';
import { fromAuditRecord, fromSupplierInvoiceListItem } from '../../_components/scanDataAdapters';
import { invoiceAudits } from '../../invoices/_mock';
import {
  getSupplierProfile,
  type ActivityEvent,
  type PriceTrendProduct,
  type SupplierInvoiceListItem,
  type SupplierProfile,
} from './_mock';

interface PageProps {
  params: Promise<{ supplierId: string }>;
}

export default function SupplierDetailPage({ params }: PageProps) {
  const { supplierId } = use(params);
  const t = useT(showcase);
  const locale = useLocale();
  const profile = getSupplierProfile(supplierId);
  const containerRef = useRef<HTMLDivElement>(null);
  const [scanInvoiceId, setScanInvoiceId] = useState<string | null>(null);

  useGSAP(
    () =>
      whenMotionOk(() => {
        gsap.from('.detail-block', {
          opacity: 0,
          stagger: 0.04,
          duration: 0.25,
          ease: 'power2.out',
        });
      }),
    { scope: containerRef },
  );

  if (!profile) {
    notFound();
  }

  const { metadata, kpi, topProducts, recentInvoices, activity } = profile;
  const spendDelta = kpi.monthSpendIls - kpi.prevMonthSpendIls;
  const spendDeltaPct = (spendDelta / kpi.prevMonthSpendIls) * 100;
  const name = mockText(metadata.name, locale);

  return (
    <main ref={containerRef} className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6 sm:py-10">
      <section className="detail-block">
        <Link
          href="/showcase/dashboard/invoices"
          className="touch-target text-body-sm font-medium text-primary underline-offset-2 hover:underline"
        >
          {t('supplier.breadcrumb')}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-title-lg text-fg">{name}</h1>
          <SupplierStatus kpi={kpi} />
        </div>
        <p className="mt-1 text-body text-fg-secondary">
          {mockText(metadata.category, locale)}
          {' · '}
          {t('supplier.companyNo', { id: metadata.businessId })}
          {' · '}
          {t('supplier.activeSince', { date: metadata.activeSince.split('-').reverse().join(locale === 'he' ? '.' : '/') })}
        </p>

        <div
          role="group"
          aria-label={t('supplier.actions.title')}
          className="mt-5 flex flex-wrap gap-2"
        >
          <Button
            type="button"
            title={t('detail.demoAction')}
            icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
          >
            {t('supplier.actions.whatsapp')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            title={t('detail.demoAction')}
            icon={<Phone className="h-4 w-4" aria-hidden="true" />}
          >
            {t('supplier.actions.call')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            title={t('detail.demoAction')}
            icon={<FileText className="h-4 w-4" aria-hidden="true" />}
          >
            {t('supplier.actions.priceList')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            title={t('detail.demoAction')}
            icon={<ShieldAlert className="h-4 w-4" aria-hidden="true" />}
          >
            {t('supplier.actions.dispute')}
          </Button>
        </div>

        <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-3 rounded-card border border-line-rule bg-surface p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-4">
          <Contact label={t('supplier.contact.phone')} value={metadata.contactPhone} ltr />
          <Contact label={t('supplier.contact.email')} value={metadata.contactEmail} ltr />
          <Contact
            label={t('supplier.contact.delivery')}
            value={mockText(metadata.deliverySchedule, locale)}
          />
          <Contact
            label={t('supplier.contact.terms')}
            value={mockText(metadata.paymentTerms, locale)}
          />
        </dl>
      </section>

      <section className="detail-block grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
        <MetricTile
          className={TILE}
          label={t('supplier.kpi.clean')}
          value={`${kpi.cleanDeliveryPct}%`}
          context={t('supplier.kpi.cleanSub', { pct: kpi.cleanDeliveryRestaurantAvg })}
        />
        <MetricTile
          className={TILE}
          label={t('supplier.kpi.variance')}
          value={
            <bdi dir="ltr">{`${kpi.avgPriceVariancePct >= 0 ? '+' : ''}${kpi.avgPriceVariancePct}%`}</bdi>
          }
          context={t('supplier.kpi.varianceSub')}
        />
        <MetricTile
          className={TILE}
          label={t('supplier.kpi.spend')}
          value={formatIls(kpi.monthSpendIls, { locale })}
          context={t('supplier.kpi.spendSub', {
            // Isolated, so the sign stays before the number in Hebrew.
            delta: `\u2066${spendDelta >= 0 ? '+' : ''}${Math.round(spendDeltaPct)}%\u2069`,
          })}
        />
        <MetricTile
          className={TILE}
          label={t('supplier.kpi.disputes')}
          value={kpi.openDisputes.toString()}
          context={t('supplier.kpi.disputesSub', {
            flagged: kpi.flaggedInvoicesThisMonth,
            total: kpi.totalInvoicesThisMonth,
          })}
        />
      </section>

      <section className="detail-block">
        <SectionHeader
          title={t('supplier.prices.title')}
          subtitle={t('supplier.prices.subtitle')}
        />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 md:gap-4 lg:grid-cols-3">
          {topProducts.map((p) => (
            <PriceTrendCard key={p.productId} product={p} />
          ))}
        </div>
      </section>

      <section className="detail-block grid grid-cols-1 gap-8 lg:grid-cols-3 lg:gap-6">
        <div className="lg:col-span-2">
          <SectionHeader
            title={t('supplier.recent.title')}
            subtitle={t('supplier.recent.subtitle', { count: recentInvoices.length })}
          />
          <div className="divide-y divide-line-rule overflow-hidden rounded-card border border-line-rule bg-surface shadow-e1">
            {recentInvoices.map((inv) => (
              <InvoiceListRow
                key={inv.id}
                invoice={inv}
                onOpenScan={() => setScanInvoiceId(inv.id)}
              />
            ))}
          </div>
          <Link
            href="/showcase/dashboard/invoices"
            className="touch-target mt-3 inline-block text-body-sm font-medium text-primary underline-offset-2 hover:underline"
          >
            {t('supplier.recent.openInAudit')}
          </Link>
        </div>

        <div>
          <SectionHeader
            title={t('supplier.activity.title')}
            subtitle={t('supplier.activity.subtitle')}
          />
          <ol className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface shadow-e1">
            {activity.map((e) => (
              <ActivityEventRow key={e.id} event={e} />
            ))}
          </ol>
        </div>
      </section>

      {scanInvoiceId
        ? (() => {
            const inv = recentInvoices.find((i) => i.id === scanInvoiceId);
            if (!inv) return null;
            // Audited invoices render their real lines (same ₪ as the invoices page).
            const audited = invoiceAudits().find((a) => a.invoiceNumber === inv.invoiceNumber);
            return (
              <InvoiceScanViewer
                data={
                  audited
                    ? fromAuditRecord(audited)
                    : fromSupplierInvoiceListItem(inv, profile as SupplierProfile)
                }
                onClose={() => setScanInvoiceId(null)}
              />
            );
          })()
        : null}
    </main>
  );
}

function Contact({ label, value, ltr }: { label: string; value: string; ltr?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-body-sm text-fg-secondary">{label}</dt>
      <dd className="mt-0.5 break-words text-body text-fg">
        <bdi dir={ltr ? 'ltr' : undefined}>{value}</bdi>
      </dd>
    </div>
  );
}

function SupplierStatus({ kpi }: { kpi: { cleanDeliveryPct: number; openDisputes: number } }) {
  const t = useT(showcase);
  if (kpi.cleanDeliveryPct >= 90 && kpi.openDisputes === 0)
    return <Status dot="neutral">{t('supplier.status.stable')}</Status>;
  if (kpi.openDisputes > 0 || kpi.cleanDeliveryPct < 80)
    return <Status dot="warn">{t('supplier.status.watch')}</Status>;
  return <Status dot="neutral">{t('supplier.status.ok')}</Status>;
}

function PriceTrendCard({ product }: { product: PriceTrendProduct }) {
  const t = useT(showcase);
  const locale = useLocale();
  const up = product.trendPct > 0.5;
  const down = product.trendPct < -0.5;
  const Arrow = up ? ArrowUp : down ? ArrowDown : Minus;

  return (
    <div className="rounded-card border border-line-rule bg-surface p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-body font-medium text-fg">{mockText(product.name, locale)}</h3>
          <p className="text-body-sm text-fg-secondary">
            {t('supplier.prices.perUnit', { unit: mockText(product.unit, locale) })}
          </p>
        </div>
        {/* The change in ink; only the arrow of a price that went up is red (the product's rule for a leak that grew). */}
        <span className="inline-flex items-center gap-1 text-body-sm font-medium text-fg">
          <Arrow
            className={cn('h-4 w-4', up ? 'stroke-danger-dot' : 'text-fg-tertiary')}
            aria-hidden="true"
          />
          <bdi dir="ltr" className="num">
            {product.trendPct > 0 ? '+' : ''}
            {product.trendPct.toFixed(1)}%
          </bdi>
        </span>
      </div>

      <Sparkline data={product.series} />

      <dl className="mt-3 flex items-baseline justify-between border-t border-line-rule pt-3">
        <div>
          <dt className="text-body-sm text-fg-secondary">{t('supplier.prices.latest')}</dt>
          <dd className="num text-body font-medium text-fg">
            <bdi>{ilsExact(product.currentPrice, locale)}</bdi>
          </dd>
        </div>
        <div className="text-end">
          <dt className="text-body-sm text-fg-secondary">{t('supplier.prices.avg60')}</dt>
          <dd className="num text-body text-fg-secondary">
            <bdi>{ilsExact(product.avgPrice60d, locale)}</bdi>
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** The 12-week line: decorative, the change and both prices are written beside it. */
function Sparkline({ data }: { data: number[] }) {
  const w = 240;
  const h = 48;
  const min = Math.min(...data);
  const range = Math.max(...data) - min || 1;
  const points = data.map(
    (v, i) => [(i / (data.length - 1)) * w, h - ((v - min) / range) * (h - 8) - 4] as const,
  );
  const last = points[points.length - 1];
  return (
    <svg
      viewBox={`-4 0 ${w + 8} ${h}`}
      className="mt-3 h-12 w-full text-fg-tertiary"
      aria-hidden="true"
    >
      <polyline
        points={points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      {last ? <circle cx={last[0]} cy={last[1]} r="3" fill="currentColor" /> : null}
    </svg>
  );
}

function InvoiceListRow({
  invoice,
  onOpenScan,
}: {
  invoice: SupplierInvoiceListItem;
  onOpenScan: () => void;
}) {
  const t = useT(showcase);
  const locale = useLocale();
  const gaps = useGapCount();
  return (
    <button
      type="button"
      onClick={onOpenScan}
      data-focus="inset"
      className="flex w-full items-start gap-4 px-4 py-3.5 text-start transition-colors duration-micro ease-standard hover:bg-surface-hover sm:px-5"
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <bdi className="num text-body font-medium text-fg">{invoice.invoiceNumber}</bdi>
          <InvoiceStatus status={invoice.status} />
        </span>
        <span className="mt-0.5 block text-body-sm text-fg-secondary">
          <span className="num whitespace-nowrap">{demoDateTime(invoice.scannedAt, locale)}</span>
          {invoice.discrepanciesCount > 0 ? (
            <>
              {' · '}
              <span className="whitespace-nowrap">{gaps(invoice.discrepanciesCount)}</span>
            </>
          ) : null}
        </span>
      </span>
      <span className="shrink-0 text-end">
        <bdi className="num block text-body font-medium text-fg">
          {ilsExact(invoice.totalIls, locale)}
        </bdi>
        {invoice.savingsCapturedIls > 0 ? (
          <span className="num mt-0.5 block text-body-sm text-fg-secondary">
            {t('supplier.activity.saved', { amount: ilsExact(invoice.savingsCapturedIls, locale) })}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function ActivityEventRow({ event }: { event: ActivityEvent }) {
  const t = useT(showcase);
  const locale = useLocale();
  const money =
    event.amount === undefined
      ? null
      : event.type === 'invoice_closed'
        ? t('supplier.activity.saved', { amount: ilsExact(event.amount, locale) })
        : event.type === 'invoice_blocked'
          ? t('supplier.activity.blocked', { amount: ilsExact(event.amount, locale) })
          : null;
  return (
    <li className="px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-body-sm font-medium text-fg">{mockText(event.title, locale)}</p>
        <span
          className="shrink-0 text-body-sm tabular-nums text-fg-secondary"
          suppressHydrationWarning
        >
          {formatRelative(event.at, locale)}
        </span>
      </div>
      {event.detail ? (
        <p className="mt-0.5 text-body-sm text-fg-secondary">{mockText(event.detail, locale)}</p>
      ) : null}
      {money ? <p className="num mt-0.5 text-body-sm text-fg">{money}</p> : null}
    </li>
  );
}

function SectionHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-3">
      <h2 className="text-title-sm text-fg">{title}</h2>
      {subtitle ? <p className="mt-0.5 text-body-sm text-fg-secondary">{subtitle}</p> : null}
    </div>
  );
}
