'use client';

/**
 * Side-by-side comparison of the original Purchase Order document and the
 * invoice scan from the supplier. Pressing a line marks it on the order, so
 * the owner can eyeball "this is what I ordered, this is what they billed me".
 *
 * Both papers are rendered as styled HTML+CSS (not real PDFs) so they
 * remain crisp at any zoom and respond to dark/light backgrounds.
 */

import { useGSAP } from '@gsap/react';
import { gsap } from 'gsap';
import { whenMotionOk } from '../../_lib/motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/components/cn';
import { useLocale, useT } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { showcase } from '@/lib/i18n/messages/showcase';
import { formatIls } from '@/lib/money';
import { demoDate } from '../../_lib/time';
import { mockText } from '../../_lib/mockText';
import { SHOWCASE_VAT_RATE } from '../../_lib/money';
import { InvoicePaper } from './InvoicePaperShared';
import type { ScanData } from './InvoiceScanViewer';
import { LineStatus, useGapCount } from './status';
import { ViewerTools } from './ViewerTools';

export interface CompareLine {
  productName: string;
  unit: string;
  poQty: number | null;
  poUnitPrice: number | null;
  invoiceQty: number | null;
  invoiceUnitPrice: number | null;
  status:
    | 'matched'
    | 'qty_short'
    | 'qty_over'
    | 'price_higher'
    | 'price_lower'
    | 'unordered'
    | 'missing_from_invoice';
  variance: number;
  note?: string;
}

export interface CompareData {
  supplierName: string;
  supplierInitials: string;
  supplierBusinessId: string;
  supplierColor: string;
  customerName: string;
  customerBusinessId: string;

  poNumber: string;
  poIssuedAt: string;
  poExpectedAt: string;
  poApprovedBy: string;

  invoiceNumber: string;
  invoiceDate: string;
  ocrConfidence: number;
  /** Database-backed URL of the original scanned invoice (tenant-private). */
  rawImageUrl: string;
}

interface Props {
  data: CompareData;
  lines: CompareLine[];
  /**
   * The supplier's paper, rendered inline. Preferred over `data.rawImageUrl`:
   * /scans/[id] requires a signed-in tenant, so it can't load in the public demo.
   */
  invoiceScan?: ScanData;
  onClose: () => void;
}

type LineKey = string;

function lineKey(line: CompareLine, idx: number): LineKey {
  return `${line.productName}-${idx}`;
}

export function InvoicePoCompareViewer({ data, lines, invoiceScan, onClose }: Props) {
  const t = useT(showcase);
  const locale = useLocale();
  const overlayRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0.72);

  // Fit the papers on small screens.
  useEffect(() => {
    if (window.innerWidth < 768) setZoom(Math.max(0.4, (window.innerWidth - 32) / 580));
  }, []);
  const [focusKey, setFocusKey] = useState<LineKey | null>(null);

  useGSAP(
    () =>
      whenMotionOk(() => {
        gsap.fromTo(overlayRef.current, { opacity: 0 }, { opacity: 1, duration: 0.2 });
        gsap.fromTo(
          sheetRef.current,
          { y: 24, opacity: 0, scale: 0.98 },
          { y: 0, opacity: 1, scale: 1, duration: 0.4, ease: 'power3.out' },
        );
      }),
    { dependencies: [data.invoiceNumber] },
  );

  // Body scroll lock + ESC + zoom shortcuts
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(1.4, z + 0.1));
      if (e.key === '-') setZoom((z) => Math.max(0.4, z - 0.1));
    };
    document.addEventListener('keydown', handler);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', handler);
    };
  }, [onClose]);

  const stats = useMemo(() => computeStats(lines), [lines]);
  const gaps = useGapCount();
  const money = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });

  const issueLines = lines.filter((l) => l.status !== 'matched');

  return (
    <div
      ref={overlayRef}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-[60] bg-black/75 flex items-stretch justify-center p-2 sm:p-4"
    >
      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        className="bg-surface border border-line-rule rounded-card shadow-card w-full max-w-[1400px] max-h-[96vh] flex flex-col overflow-hidden"
      >
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-rule px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 className="text-title-sm text-fg">{t('compare.title')}</h2>
            <p className="mt-0.5 text-body-sm text-fg-secondary">
              {mockText(data.supplierName, locale)}
              {' · '}
              <bdi className="num">{data.poNumber}</bdi>
              {' · '}
              <bdi className="num">{data.invoiceNumber}</bdi>
              {' · '}
              {stats.issueCount === 0 ? t('compare.allMatched') : gaps(stats.issueCount)}
            </p>
          </div>
          <ViewerTools
            zoom={zoom}
            onZoomOut={() => setZoom((z) => Math.max(0.4, z - 0.1))}
            onZoomIn={() => setZoom((z) => Math.min(1.4, z + 0.1))}
            downloadTitle={t('compare.downloadTitle')}
            onClose={onClose}
          />
        </div>

        {/* Body: 2 papers + diff panel */}
        <div className="flex-1 min-h-0 flex">
          {/* Diff panel */}
          <aside className="hidden w-80 shrink-0 flex-col overflow-y-auto border-e border-line-rule bg-surface xl:flex">
            <div className="border-b border-line-rule px-5 py-4">
              <h3 className="text-title-sm text-fg">{t('compare.analysis')}</h3>
              <p className="mt-0.5 text-body-sm text-fg-secondary">{t('compare.analysisHint')}</p>
            </div>

            <div className="flex-1 divide-y divide-line-rule overflow-y-auto">
              {lines.map((line, i) => {
                const key = lineKey(line, i);
                const isFocus = focusKey === key;
                const unit = mockText(line.unit, locale);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={isFocus}
                    data-focus="inset"
                    onClick={() => setFocusKey(isFocus ? null : key)}
                    className={cn(
                      'block w-full px-5 py-3 text-start transition-colors duration-micro ease-standard',
                      isFocus ? 'bg-surface-2' : 'hover:bg-surface-hover',
                    )}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0 text-body-sm font-medium text-fg">
                        {mockText(line.productName, locale)}
                      </span>
                      <LineStatus status={line.status} />
                    </span>
                    <span className="mt-1.5 grid grid-cols-2 gap-2">
                      <DiffCell
                        label={t('compare.order')}
                        missingLabel={t('compare.missing')}
                        qty={line.poQty}
                        price={line.poUnitPrice}
                        unit={unit}
                      />
                      <DiffCell
                        label={t('compare.invoice')}
                        missingLabel={t('compare.missing')}
                        qty={line.invoiceQty}
                        price={line.invoiceUnitPrice}
                        unit={unit}
                      />
                    </span>
                    {line.variance > 0 ? (
                      <span className="mt-1.5 flex items-baseline justify-between text-body-sm">
                        <span className="text-fg-secondary">{t('compare.potentialLoss')}</span>
                        <bdi className="num font-medium text-fg">{money(line.variance)}</bdi>
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* Footer summary */}
            <div className="space-y-1.5 border-t border-line-rule px-5 py-4">
              <SummaryRow label={t('compare.totalOrdered')} value={money(stats.totalPoIls)} />
              <SummaryRow label={t('compare.totalBilled')} value={money(stats.totalInvoiceIls)} />
              <div className="border-t border-line-rule pt-1.5">
                <SummaryRow
                  strong
                  label={t('compare.netDiff')}
                  value={signed(stats.delta, money)}
                />
              </div>
              <p className="pt-1 text-body-sm text-fg-secondary">
                {issueLines.length > 0
                  ? t('compare.toReview', {
                      count: issueLines.length,
                      adjusted: stats.adjustedCount,
                    })
                  : t('compare.allMatched')}
              </p>
            </div>
          </aside>

          {/* Papers canvas */}
          <div className="flex-1 overflow-auto bg-bg p-4 sm:p-8">
            {/* CSS `zoom` (not transform) so the scroll area follows the size. */}
            <div
              className="mx-auto grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8"
              style={{ zoom, width: 'fit-content' }}
            >
              {/* PO paper — first in reading order (it came first). */}
              <div className="order-1">
                <PaperLabel
                  label={t('compare.poLabel')}
                  sub={t('compare.poSub', {
                    number: data.poNumber,
                    date: demoDate(data.poIssuedAt, locale),
                  })}
                />
                <PoPaper data={data} lines={lines} focusKey={focusKey} locale={locale} />
              </div>

              {/* Invoice paper — the supplier's Hebrew document, rendered inline
                  at 75% (the stored /scans/[id] URL is tenant-private). */}
              <div className="order-2">
                <PaperLabel
                  label={t('compare.invoiceLabel')}
                  sub={t('compare.invoiceSub', {
                    number: data.invoiceNumber,
                    date: demoDate(data.invoiceDate, locale),
                  })}
                />
                <div
                  className="overflow-hidden rounded-control border border-line-rule bg-surface"
                  style={{ width: 540, height: 765 }}
                >
                  {invoiceScan ? (
                    <div dir="rtl" lang="he" style={{ zoom: 0.75 }}>
                      <InvoicePaper data={invoiceScan} />
                    </div>
                  ) : (
                    <iframe
                      key={data.rawImageUrl}
                      src={data.rawImageUrl}
                      title={data.invoiceNumber}
                      className="border-0"
                      style={{ zoom: 0.75, width: 720, height: 1020 }}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// PO Paper (clean, digital, restaurant-issued)
// ---------------------------------------------------------------------------

function PoPaper({
  data,
  lines,
  focusKey,
  locale,
}: {
  data: CompareData;
  lines: CompareLine[];
  focusKey: LineKey | null;
  locale: Locale;
}) {
  const t = useT(showcase);
  const money = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
  const poLines = lines.map((l, i) => ({ ...l, idx: i })).filter((l) => l.poQty !== null);
  const subtotal = poLines.reduce((s, l) => s + (l.poQty ?? 0) * (l.poUnitPrice ?? 0), 0);
  const vat = subtotal * SHOWCASE_VAT_RATE;
  const total = subtotal + vat;

  return (
    <div
      className="relative rounded-control border border-line-rule bg-surface text-fg"
      style={{
        width: 540,
        minHeight: 760,
        fontFamily: '"Heebo", system-ui, sans-serif',
      }}
    >
      <div className="border-b border-line-rule px-6 py-4">
        <p className="text-title-sm">{mockText(data.customerName, locale)}</p>
        <p className="mt-0.5 text-xs text-fg-secondary">
          {t('compare.po.companyNo', { id: data.customerBusinessId })} · {t('compare.po.address')}
        </p>
      </div>

      <div className="px-6 pb-8 pt-5">
        {/* Title row */}
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-title-md">{t('compare.po.title')}</h3>
          <div className="text-end text-xs space-y-0.5">
            <div className="flex items-baseline gap-2 justify-end">
              <span className="text-fg-secondary">{t('compare.po.number')}</span>
              <span className="num font-semibold">{data.poNumber}</span>
            </div>
            <div className="flex items-baseline gap-2 justify-end">
              <span className="text-fg-secondary">{t('compare.po.sent')}</span>
              <span className="tabular-nums">{demoDate(data.poIssuedAt, locale)}</span>
            </div>
            <div className="flex items-baseline gap-2 justify-end">
              <span className="text-fg-secondary">{t('compare.po.expected')}</span>
              <span className="tabular-nums font-medium">{demoDate(data.poExpectedAt, locale)}</span>
            </div>
          </div>
        </div>

        {/* Supplier block */}
        <div className="mb-5 text-xs">
          <div className="mb-1 text-fg-secondary">{t('compare.po.to')}</div>
          <div className="font-bold text-sm">{mockText(data.supplierName, locale)}</div>
          <div className="text-fg-secondary mt-0.5">
            {t('compare.po.companyNo', { id: data.supplierBusinessId })}
          </div>
        </div>

        {/* Lines */}
        <div className="overflow-hidden border border-line-rule rounded-control mb-5">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-fg-secondary">
                <th className="px-2 py-2 text-start font-semibold text-xs w-8">#</th>
                <th className="px-2 py-2 text-start font-semibold text-xs">
                  {t('compare.po.item')}
                </th>
                <th className="px-2 py-2 text-start font-semibold text-xs tabular-nums">
                  {t('compare.po.qty')}
                </th>
                <th className="px-2 py-2 text-start font-semibold text-xs tabular-nums">
                  {t('compare.po.price')}
                </th>
                <th className="px-2 py-2 text-start font-semibold text-xs tabular-nums">
                  {t('compare.po.total')}
                </th>
              </tr>
            </thead>
            <tbody>
              {poLines.map((line) => {
                const key = lineKey(line, line.idx);
                const focused = focusKey === key;
                const lineTotal = (line.poQty ?? 0) * (line.poUnitPrice ?? 0);
                return (
                  <tr
                    key={key}
                    className={cn(
                      'border-t border-line-rule',
                      focused && 'bg-surface-2 font-medium',
                    )}
                  >
                    <td className="px-2 py-2 text-fg-secondary tabular-nums">{line.idx + 1}</td>
                    <td className="px-2 py-2 font-medium">{mockText(line.productName, locale)}</td>
                    <td className="px-2 py-2 tabular-nums">
                      <DiffMark on={line.status === 'qty_short' || line.status === 'qty_over'}>
                        {line.poQty} {mockText(line.unit, locale)}
                      </DiffMark>
                    </td>
                    <td className="px-2 py-2 tabular-nums">
                      <DiffMark
                        on={line.status === 'price_higher' || line.status === 'price_lower'}
                      >
                        {line.poUnitPrice != null ? money(line.poUnitPrice) : '—'}
                      </DiffMark>
                    </td>
                    <td className="px-2 py-2 tabular-nums font-semibold">{money(lineTotal)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Totals */}
        <div className="flex rtl:justify-start ltr:justify-end">
          <div className="w-56 space-y-1 text-xs">
            <PaperTotalRow label={t('compare.po.subtotal')} value={money(subtotal)} />
            <PaperTotalRow label={t('compare.po.vat')} value={money(vat)} />
            <div className="flex items-baseline justify-between border-t border-line-rule pt-1.5 font-semibold">
              <span>{t('compare.po.orderTotal')}</span>
              <span className="tabular-nums">{money(total)}</span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="mt-8 border-t border-line-rule pt-3 text-xs text-fg-secondary flex items-end justify-between">
          <div>
            <div>{t('compare.po.approvedBy', { name: mockText(data.poApprovedBy, locale) })}</div>
            <div className="mt-0.5">{t('compare.po.terms')}</div>
          </div>
          <div>{t('compare.po.emailed')}</div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Subcomponents
// ---------------------------------------------------------------------------

/** What differs from the invoice is underlined on the order; the list beside it says how. */
function DiffMark({ children, on }: { children: React.ReactNode; on: boolean }) {
  return on ? (
    <span className="font-semibold underline decoration-2 underline-offset-4">{children}</span>
  ) : (
    <>{children}</>
  );
}

function PaperLabel({ label, sub }: { label: string; sub: string }) {
  return (
    <p className="mb-3 text-body-sm">
      <span className="font-medium text-fg">{label}</span>
      <span className="ms-2 text-fg-secondary">{sub}</span>
    </p>
  );
}

function PaperTotalRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-fg-secondary">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function DiffCell({
  label,
  missingLabel,
  qty,
  price,
  unit,
}: {
  label: string;
  missingLabel: string;
  qty: number | null;
  price: number | null;
  unit: string;
}) {
  const locale = useLocale();
  return (
    <span className="block text-body-sm">
      <span className="block text-fg-secondary">{label}</span>
      {qty !== null ? (
        <span className="num block text-fg">
          {qty} {unit}
          {price !== null ? (
            <>
              {' × '}
              <bdi>{formatIls(price, { locale, maximumFractionDigits: 2 })}</bdi>
            </>
          ) : null}
        </span>
      ) : (
        <span className="block text-fg-secondary">{missingLabel}</span>
      )}
    </span>
  );
}

function SummaryRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <p
      className={cn(
        'flex items-baseline justify-between text-body-sm',
        strong ? 'font-semibold text-fg' : 'text-fg-secondary',
      )}
    >
      <span>{label}</span>
      <bdi className="num text-fg">{value}</bdi>
    </p>
  );
}

function computeStats(lines: CompareLine[]) {
  let totalPoIls = 0;
  let totalInvoiceIls = 0;
  let issueCount = 0;
  let adjustedCount = 0;

  for (const line of lines) {
    if (line.poQty !== null && line.poUnitPrice !== null) {
      totalPoIls += line.poQty * line.poUnitPrice;
    }
    if (line.invoiceQty !== null && line.invoiceUnitPrice !== null) {
      totalInvoiceIls += line.invoiceQty * line.invoiceUnitPrice;
    }
    if (line.status !== 'matched') {
      issueCount += 1;
      if (line.variance > 0) adjustedCount += 1;
    }
  }

  return {
    totalPoIls,
    totalInvoiceIls,
    delta: totalInvoiceIls - totalPoIls,
    issueCount,
    adjustedCount,
  };
}

/** A signed ₪, written as Intl writes it: in Hebrew the sign stays before the number (RLM, LRM, sign). */
function signed(value: number, money: (v: number) => string): string {
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return money(Math.abs(value)).replace(/^\u200F?/, (rlm) => (rlm ? `${rlm}\u200E${sign}` : sign));
}
