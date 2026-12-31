'use client';

import { useGSAP } from '@gsap/react';
import { gsap } from 'gsap';
import { ChevronDown } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/components/cn';
import { MetricTile } from '@/lib/components/money/MetricTile';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { showcase } from '@/lib/i18n/messages/showcase';
import { formatIls } from '@/lib/money';
import { ShowcaseEndCard } from '../../_components/ShowcaseEndCard';
import { ilsExact } from '../../_lib/money';
import { mockText } from '../../_lib/mockText';
import { whenMotionOk } from '../../_lib/motion';
import { localTime } from '../../_lib/time';
import { InvoiceStatus, useGapCount, TILE } from '../_components/status';
import { InvoiceDetail } from './_detail';
import { invoiceAudits, statsForToday, type InvoiceAuditRecord } from './_mock';

const FILTERS = {
  all: () => true,
  issues: (r: InvoiceAuditRecord) => r.discrepanciesCount > 0,
  clean: (r: InvoiceAuditRecord) => r.discrepanciesCount === 0,
  blocked: (r: InvoiceAuditRecord) => r.status === 'blocked',
} as const;
type Filter = keyof typeof FILTERS;

export default function InvoiceAuditPage() {
  const t = useT(showcase);
  const locale = useLocale();
  const [filter, setFilter] = useState<Filter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const stats = useMemo(() => statsForToday(invoiceAudits()), []);
  const filtered = useMemo(() => invoiceAudits().filter(FILTERS[filter]), [filter]);
  const selected = invoiceAudits().find((r) => r.id === selectedId) ?? null;

  useGSAP(
    () =>
      whenMotionOk(() => {
        gsap.from('.audit-row', { opacity: 0, stagger: 0.04, duration: 0.25, ease: 'power2.out' });
      }),
    { scope: containerRef, dependencies: [filter] },
  );

  return (
    <main ref={containerRef} className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="text-title-lg text-fg">{t('invoices.title')}</h1>
      <p className="mt-1 max-w-3xl text-body text-fg-secondary">{t('invoices.lead')}</p>

      <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
        <MetricTile
          className={TILE}
          label={t('invoices.kpi.scanned')}
          value={formatNumber(stats.totalScanned, locale)}
        />
        <MetricTile
          className={TILE}
          label={t('invoices.kpi.withIssues')}
          value={formatNumber(stats.withDiscrepancies, locale)}
          context={t('invoices.kpi.withIssuesSub', {
            pct: Math.round((stats.withDiscrepancies / Math.max(stats.totalScanned, 1)) * 100),
          })}
        />
        <MetricTile
          className={TILE}
          label={t('invoices.kpi.saved')}
          value={formatIls(stats.savingsCaptured, { locale })}
          context={t('invoices.kpi.savedSub')}
        />
        <MetricTile
          className={TILE}
          label={t('invoices.kpi.action')}
          value={formatNumber(stats.openIssues, locale)}
          context={t('invoices.kpi.actionSub')}
        />
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-2">
        {(Object.keys(FILTERS) as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            aria-pressed={filter === f}
            className={cn(
              'inline-flex min-h-8 items-center gap-1.5 rounded-control border px-3 text-body-sm font-medium transition-colors duration-micro ease-standard [@media(pointer:coarse)]:min-h-11',
              filter === f
                ? 'border-fg bg-surface text-fg'
                : 'border-line-rule bg-surface text-fg-secondary hover:border-line-strong hover:text-fg',
            )}
          >
            {t(`invoices.filter.${f}`)}
            <span className="num font-normal text-fg-secondary">
              {formatNumber(invoiceAudits().filter(FILTERS[f]).length, locale)}
            </span>
          </button>
        ))}
      </div>

      <div className="mt-3 divide-y divide-line-rule overflow-hidden rounded-card border border-line-rule bg-surface shadow-e1">
        {filtered.map((record) => (
          <InvoiceRow
            key={record.id}
            record={record}
            isExpanded={selectedId === record.id}
            onToggle={() => setSelectedId(selectedId === record.id ? null : record.id)}
          />
        ))}
        {filtered.length === 0 ? (
          <p className="p-8 text-center text-body text-fg-secondary">
            {t('invoices.filter.empty')}
          </p>
        ) : null}
      </div>

      {selected ? <InvoiceDetail record={selected} onClose={() => setSelectedId(null)} /> : null}
      <ShowcaseEndCard kind="invoices" amountIls={stats.savingsCaptured} />
    </main>
  );
}

function InvoiceRow({
  record,
  isExpanded,
  onToggle,
}: {
  record: InvoiceAuditRecord;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const t = useT(showcase);
  const locale = useLocale();
  const gaps = useGapCount();
  const supplierName = mockText(record.supplierName, locale);
  return (
    // One real <button> stretched over the row toggles it; the supplier link sits
    // above it as a sibling, so nothing interactive is nested (mkt-25, a11y-20).
    <div className="audit-row relative px-4 py-4 text-start transition-colors duration-micro ease-standard hover:bg-surface-hover sm:px-5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isExpanded}
        aria-label={t('invoices.row.toggle', { number: record.invoiceNumber, name: supplierName })}
        data-focus="inset"
        className="absolute inset-0 cursor-pointer"
      />
      <div className="pointer-events-none relative flex items-start gap-3 sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <Link
              href={`/showcase/dashboard/suppliers/${record.supplierId}`}
              title={t('invoices.row.supplierLink', { name: supplierName })}
              className="pointer-events-auto text-body font-medium text-fg underline decoration-line-strong underline-offset-4 hover:text-primary"
            >
              {supplierName}
            </Link>
            <bdi className="num text-body-sm text-fg-secondary">{record.invoiceNumber}</bdi>
            <InvoiceStatus status={record.status} />
          </div>
          <p className="mt-1 text-body-sm text-fg-secondary">
            <span className="num">{localTime(record.scannedAt)}</span>
            {' · '}
            {mockText(record.scannedBy, locale)}
            {' · '}
            <span className="whitespace-nowrap">
              {t('invoices.row.items', { count: record.lines.length })}
            </span>
            {' · '}
            <span className="whitespace-nowrap">
              {record.discrepanciesCount > 0
                ? gaps(record.discrepanciesCount)
                : t('invoices.row.clean')}
            </span>
          </p>
        </div>
        <div className="shrink-0 text-end">
          <p className="text-body text-fg">
            <span className="text-body-sm text-fg-secondary">{t('invoices.row.billed')}</span>{' '}
            <bdi className="num font-medium">{ilsExact(record.totalInvoiceIls, locale)}</bdi>
          </p>
          {record.totalApprovedIls !== record.totalInvoiceIls ? (
            <p className="mt-0.5 text-body-sm text-fg-secondary">
              {t('invoices.row.approved')}{' '}
              <bdi className="num">{ilsExact(record.totalApprovedIls, locale)}</bdi>
            </p>
          ) : null}
          {record.savingsCapturedIls > 0 ? (
            <p className="num mt-0.5 text-body-sm text-fg-secondary">
              {t('invoices.row.saved', { amount: ilsExact(record.savingsCapturedIls, locale) })}
            </p>
          ) : null}
        </div>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'mt-0.5 h-5 w-5 shrink-0 text-fg-tertiary transition-transform',
            isExpanded && 'rotate-180',
          )}
        />
      </div>
    </div>
  );
}
