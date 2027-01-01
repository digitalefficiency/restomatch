'use client';

import { useGSAP } from '@gsap/react';
import { gsap } from 'gsap';
import { whenMotionOk } from '../../_lib/motion';
import { Check, ClipboardList, FileImage, MessageCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, IconButton } from '@/lib/components/Button';
import { cn } from '@/lib/components/cn';
import { useLocale, useT } from '@/lib/i18n/client';
import { showcase } from '@/lib/i18n/messages/showcase';
import { ilsExact } from '../../_lib/money';
import { localTime } from '../../_lib/time';
import { mockText } from '../../_lib/mockText';
import { InvoicePoCompareViewer } from '../_components/InvoicePoCompareViewer';
import { InvoiceStatus, LineStatus } from '../_components/status';
import { InvoiceScanViewer } from '../_components/InvoiceScanViewer';
import { fromAuditRecord, fromAuditRecordToCompare } from '../_components/scanDataAdapters';
import type {
  AuditTimelineEvent,
  InvoiceAuditRecord,
  LineComparison,
} from './_mock';

interface Props {
  record: InvoiceAuditRecord;
  onClose: () => void;
}

export function InvoiceDetail({ record, onClose }: Props) {
  const t = useT(showcase);
  const locale = useLocale();
  const overlayRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);

  useGSAP(
    () =>
      whenMotionOk(() => {
        gsap.fromTo(overlayRef.current, { opacity: 0 }, { opacity: 1, duration: 0.2 });
        gsap.fromTo(
          sheetRef.current,
          { x: -40, opacity: 0 },
          { x: 0, opacity: 1, duration: 0.4, ease: 'power3.out' },
        );
        gsap.from('.detail-line', {
          x: -16,
          opacity: 0,
          stagger: 0.04,
          duration: 0.35,
          ease: 'power2.out',
          delay: 0.2,
        });
      }),
    { dependencies: [record.id] },
  );

  // Body scroll lock while detail is open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // ESC to close
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const issueLines = record.lines.filter((l) => l.status !== 'matched');
  const matchedLines = record.lines.filter((l) => l.status === 'matched');

  return (
    <div ref={overlayRef} onClick={onClose} className="fixed inset-0 z-50 flex items-stretch bg-black/55">
      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        data-testid="demo-invoice-detail"
        className="ml-auto h-full w-full max-w-3xl overflow-y-auto border-l border-line-rule bg-bg shadow-card"
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line-rule bg-surface px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h2 className="text-title-md text-fg">{mockText(record.supplierName, locale)}</h2>
              <InvoiceStatus status={record.status} />
            </div>
            <p className="mt-1 text-body-sm text-fg-secondary">
              <bdi className="num">{record.invoiceNumber}</bdi>
              {' · '}
              {t('detail.scannedBy', { name: mockText(record.scannedBy, locale) })}
              {' · '}
              <span className="num">{localTime(record.scannedAt)}</span>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCompareOpen(true)}
              title={t('detail.compareButtonTitle')}
              className="max-sm:hidden"
            >
              {t('detail.compareButton')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setScanOpen(true)}
              title={t('detail.scanButtonTitle')}
              className="max-sm:hidden"
            >
              {t('detail.scanButton')}
            </Button>
            <IconButton label={t('common.close')} onClick={onClose} icon={<X className="h-4 w-4" aria-hidden="true" />} />
          </div>
        </div>

        <div className="space-y-8 px-4 pt-6 sm:px-6">
          <dl className="grid grid-cols-1 divide-line-rule rounded-card border border-line-rule bg-surface max-sm:divide-y sm:grid-cols-3 sm:divide-x sm:rtl:divide-x-reverse">
            <Figure label={t('detail.tiles.billed')} value={ilsExact(record.totalInvoiceIls, locale)} />
            <Figure label={t('detail.tiles.approved')} value={ilsExact(record.totalApprovedIls, locale)} />
            <Figure label={t('detail.tiles.saved')} value={ilsExact(record.savingsCapturedIls, locale)} />
          </dl>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <DocumentCard
              icon={<ClipboardList className="h-5 w-5" aria-hidden="true" />}
              title={t('detail.compareCard.title')}
              description={t('detail.compareCard.description')}
              onOpen={() => setCompareOpen(true)}
            />
            <DocumentCard
              icon={<FileImage className="h-5 w-5" aria-hidden="true" />}
              title={t('detail.scanCard.title')}
              description={t('detail.scanCard.description')}
              onOpen={() => setScanOpen(true)}
            />
          </div>

          {/* 3-way comparison: what needs a look first */}
          {issueLines.length > 0 ? (
            <Section
              title={issueLines.length === 1 ? t('detail.calloutOne') : t('detail.calloutMany', { count: issueLines.length })}
              hint={t('detail.calloutBody')}
            >
              <div className="space-y-3">
                {issueLines.map((line, i) => (
                  <ComparisonCard key={`issue-${i}`} line={line} />
                ))}
              </div>
            </Section>
          ) : (
            <p className="text-body font-medium text-fg">{t('detail.allClean')}</p>
          )}

          {matchedLines.length > 0 ? (
            <Section title={t('detail.sections.matched', { count: matchedLines.length })}>
              <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface">
                {matchedLines.map((line, i) => (
                  <MatchedRow key={`matched-${i}`} line={line} />
                ))}
              </ul>
            </Section>
          ) : null}

          <Section title={t('detail.sections.timeline')}>
            <Timeline events={record.timeline} />
          </Section>

          <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-line-rule bg-surface px-4 py-4 sm:-mx-6 sm:px-6">
            <Button type="button" variant="tertiary" title={t('detail.demoAction')} className="px-0">
              {t('detail.actions.flag')}
            </Button>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                title={t('detail.demoAction')}
                icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
              >
                {t('detail.actions.send')}
              </Button>
              <Button type="button" title={t('detail.demoAction')} icon={<Check className="h-4 w-4" aria-hidden="true" />}>
                {t('detail.actions.approve')}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {scanOpen ? (
        <InvoiceScanViewer
          data={fromAuditRecord(record)}
          onClose={() => setScanOpen(false)}
        />
      ) : null}

      {compareOpen
        ? (() => {
            const { data, lines } = fromAuditRecordToCompare(record);
            return (
              <InvoicePoCompareViewer
                data={data}
                lines={lines}
                invoiceScan={fromAuditRecord(record)}
                onClose={() => setCompareOpen(false)}
              />
            );
          })()
        : null}
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-4 py-3">
      <dt className="text-body-sm text-fg-secondary">{label}</dt>
      <dd className="num mt-0.5 text-title-md text-fg">
        <bdi>{value}</bdi>
      </dd>
    </div>
  );
}

function DocumentCard({
  icon,
  title,
  description,
  onOpen,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  onOpen: () => void;
}) {
  const t = useT(showcase);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full items-start gap-3 rounded-card border border-line-rule bg-surface px-4 py-4 text-start transition-colors duration-micro ease-standard hover:border-line-strong"
    >
      <span className="mt-0.5 shrink-0 text-fg-tertiary">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-body-sm text-fg-secondary">{description}</span>
      </span>
      <span className="shrink-0 text-body-sm font-medium text-primary underline-offset-2 group-hover:underline">
        {t('common.open')}
      </span>
    </button>
  );
}

function ComparisonCard({ line }: { line: LineComparison }) {
  const t = useT(showcase);
  const locale = useLocale();
  const unit = mockText(line.unit, locale);
  return (
    <div className="detail-line rounded-card border border-line-rule bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <p className="text-body font-medium text-fg">{mockText(line.productName, locale)}</p>
        <LineStatus status={line.status} />
      </div>
      {line.note ? <p className="mt-0.5 text-body-sm text-fg-secondary">{mockText(line.note, locale)}</p> : null}

      <dl className="mt-3 grid grid-cols-3 gap-3 border-t border-line-rule pt-3">
        <ComparisonColumn label={t('detail.columns.ordered')} qty={line.poQty} unit={unit} price={line.poUnitPrice} />
        <ComparisonColumn
          label={t('detail.columns.received')}
          qty={line.receivedQty}
          unit={unit}
          price={line.poUnitPrice}
          differs={line.receivedQty !== line.poQty}
        />
        <ComparisonColumn
          label={t('detail.columns.invoiced')}
          qty={line.invoiceQty}
          unit={unit}
          price={line.invoiceUnitPrice}
          differs={line.invoiceQty !== line.poQty}
          priceDiffers={line.poUnitPrice !== null && line.invoiceUnitPrice !== line.poUnitPrice}
        />
      </dl>

      {line.variance > 0 ? (
        <p className="mt-3 flex items-baseline justify-between border-t border-line-rule pt-3">
          <span className="text-body-sm text-fg-secondary">{t('detail.variance')}</span>
          <bdi className="num text-body font-medium text-fg">{ilsExact(line.variance, locale)}</bdi>
        </p>
      ) : null}
    </div>
  );
}

/** One side of the comparison. What differs from the order is bold; the word above says how. */
function ComparisonColumn({
  label,
  qty,
  unit,
  price,
  differs = false,
  priceDiffers = false,
}: {
  label: string;
  qty: number | null;
  unit: string;
  price: number | null;
  differs?: boolean;
  priceDiffers?: boolean;
}) {
  const locale = useLocale();
  return (
    <div className="min-w-0">
      <dt className="text-body-sm text-fg-secondary">{label}</dt>
      <dd className="mt-0.5">
        {qty !== null ? (
          <span className={cn('num block text-body text-fg', differs && 'font-semibold')}>
            {qty} {unit}
          </span>
        ) : (
          <span className="block text-body text-fg-tertiary">—</span>
        )}
        {price !== null && qty !== null ? (
          <span className={cn('num block text-body-sm text-fg-secondary', priceDiffers && 'font-semibold text-fg')}>
            <bdi>{ilsExact(price, locale)}</bdi> × {qty} = <bdi>{ilsExact(qty * price, locale)}</bdi>
          </span>
        ) : null}
      </dd>
    </div>
  );
}

function MatchedRow({ line }: { line: LineComparison }) {
  const locale = useLocale();
  return (
    <li className="flex items-baseline justify-between gap-3 px-4 py-2.5">
      <span className="min-w-0 text-body text-fg">{mockText(line.productName, locale)}</span>
      <span className="num shrink-0 text-body-sm text-fg-secondary">
        {line.invoiceQty} {mockText(line.unit, locale)}
        {line.invoiceUnitPrice !== null && line.invoiceQty !== null ? (
          <>
            {' · '}
            <bdi>{ilsExact(line.invoiceQty * line.invoiceUnitPrice, locale)}</bdi>
          </>
        ) : null}
      </span>
    </li>
  );
}

function Timeline({ events }: { events: AuditTimelineEvent[] }) {
  const locale = useLocale();
  return (
    <ol className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface">
      {events.map((e, i) => (
        <li key={i} className="flex gap-4 px-4 py-3">
          <span className="num shrink-0 text-body-sm text-fg-secondary">{localTime(e.at)}</span>
          <div className="min-w-0">
            <p className="text-body-sm font-medium text-fg">{mockText(e.action, locale)}</p>
            <p className="mt-0.5 text-body-sm text-fg-secondary">
              {mockText(e.actor, locale)}
              {e.detail ? <> · {mockText(e.detail, locale)}</> : null}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="text-title-sm text-fg">{title}</h3>
      {hint ? <p className="mt-0.5 text-body-sm text-fg-secondary">{hint}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}
