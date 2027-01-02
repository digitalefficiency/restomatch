'use client';

import { useGSAP } from '@gsap/react';
import { gsap } from 'gsap';
import { whenMotionOk } from '../../_lib/motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatPercent } from '@/lib/i18n/format';
import { showcase } from '@/lib/i18n/messages/showcase';
import { formatIls } from '@/lib/money';
import { demoDate } from '../../_lib/time';
import { mockText } from '../../_lib/mockText';
import { SHOWCASE_VAT_RATE } from '../../_lib/money';
import { InvoicePaper } from './InvoicePaperShared';
import { ViewerTools } from './ViewerTools';

export interface ScanLine {
  name: string;
  qty: number;
  unit: string;
  unitPrice: number;
  /** OCR confidence per line (0..1). When omitted, defaults to invoice-level confidence. */
  confidence?: number;
  /** Optional hand-written/stamped correction (e.g. driver wrote -2 in pen). */
  correction?: { value: string; tone: 'red' | 'blue' };
}

export interface ScanData {
  supplierName: string;
  supplierInitials: string;
  supplierBusinessId: string;
  /** Brand colour — used for the supplier's logotype across the top. */
  supplierColor: string;
  /** Supplier street address (one line). Matches the printed letterhead. */
  supplierAddress?: string;
  /** Phone / fax line for the supplier letterhead. */
  supplierPhone?: string;
  /**
   * Document type. Produce / fish / bakery suppliers usually issue
   * "תעודת משלוח" (delivery note) — the receiver signs it on arrival;
   * meat / liquor often jump straight to "חשבונית מס" (tax invoice).
   */
  documentType?: 'delivery_note' | 'tax_invoice';
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string;
  customerBusinessId: string;
  /** Customer's accounts-receivable balance, printed bottom-right. */
  customerBalanceIls?: number;
  lines: ScanLine[];
  /** Overall OCR confidence 0..1. */
  ocrConfidence: number;
  /** Optional camera/source label shown in viewer header. */
  capturedBy?: string;
  /** Optional notes scrawled on the scan (e.g. driver signature). */
  driverSignature?: string;
  /**
   * URL of the original scan as stored in the database / object storage
   * (/scans/[invoiceId]). That route is tenant-private (auth required), so the
   * public showcase renders the paper inline instead of loading this URL.
   */
  rawImageUrl: string;
}

interface Props {
  data: ScanData;
  onClose: () => void;
}

export function InvoiceScanViewer({ data, onClose }: Props) {
  const t = useT(showcase);
  const locale = useLocale();
  const overlayRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);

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

  // Fit the 720px paper on small screens.
  useEffect(() => {
    if (window.innerWidth < 768) setZoom(Math.max(0.4, (window.innerWidth - 48) / 760));
  }, []);

  // Body scroll lock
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
      if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(1.6, z + 0.1));
      if (e.key === '-') setZoom((z) => Math.max(0.4, z - 0.1));
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const subtotal = useMemo(
    () => data.lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0),
    [data.lines],
  );
  const vat = subtotal * SHOWCASE_VAT_RATE;
  const total = subtotal + vat;

  const dateText = demoDate(data.invoiceDate, locale);

  return (
    <div
      ref={overlayRef}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-2 sm:p-8"
    >
      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        className="bg-surface border border-line-rule rounded-card shadow-card max-w-6xl w-full max-h-[92vh] overflow-hidden flex flex-col"
      >
        {/* Viewer toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-rule px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 className="text-title-sm text-fg">{t('scan.title', { number: data.invoiceNumber })}</h2>
            <p className="mt-0.5 text-body-sm text-fg-secondary">
              {t('scan.confidence', { pct: formatPercent(data.ocrConfidence, locale, 0) })}
              {' · '}
              {mockText(data.capturedBy ?? 'נסרק מטלפון', locale)}
              {' · '}
              <span className="num">{dateText}</span>
            </p>
          </div>
          <ViewerTools
            zoom={zoom}
            onZoomOut={() => setZoom((z) => Math.max(0.4, z - 0.1))}
            onZoomIn={() => setZoom((z) => Math.min(1.6, z + 0.1))}
            downloadTitle={t('scan.downloadTitle')}
            onClose={onClose}
          />
        </div>

        {/* Body: scan canvas + extraction panel */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Scan canvas — the supplier's paper, rendered inline. (The stored
              /scans/[id] URL is tenant-private, so the public demo can't
              iframe it.) The paper is a Hebrew Israeli supplier document in
              every locale: that's what the receiver actually photographs. */}
          <div className="flex-1 relative overflow-auto bg-bg">
            <p className="px-4 pt-3 text-body-sm text-fg-secondary">{t('scan.original')}</p>
            <div className="w-max mx-auto px-4 pb-8 pt-4">
              {/* CSS `zoom` (not transform) so the scroll area follows the size. */}
              <div dir="rtl" lang="he" style={{ zoom }}>
                <InvoicePaper data={data} />
              </div>
            </div>
          </div>

          {/* Extraction sidebar */}
          <aside className="hidden w-80 shrink-0 overflow-y-auto border-s border-line-rule bg-surface lg:block">
            <div className="border-b border-line-rule px-5 py-4">
              <h3 className="text-title-sm text-fg">{t('scan.extracted')}</h3>
              <p className="mt-0.5 text-body-sm text-fg-secondary">{t('scan.extractedBody')}</p>
            </div>

            <dl className="space-y-3 px-5 py-4">
              <ReadField label={t('scan.fields.supplier')} value={mockText(data.supplierName, locale)} confidence={0.99} />
              <ReadField label={t('scan.fields.supplierId')} value={data.supplierBusinessId} confidence={0.97} />
              <ReadField label={t('scan.fields.invoiceNumber')} value={data.invoiceNumber} confidence={0.98} />
              <ReadField label={t('scan.fields.date')} value={dateText} confidence={0.94} />
              <ReadField label={t('scan.fields.customer')} value={mockText(data.customerName, locale)} confidence={0.91} />
              <ReadField
                label={t('scan.fields.total')}
                value={formatIls(total, { locale, maximumFractionDigits: 2 })}
                confidence={0.99}
              />
            </dl>

            <div className="border-t border-line-rule px-5 py-4">
              <h3 className="text-body-sm font-medium text-fg">{t('scan.lines', { count: data.lines.length })}</h3>
              <ul className="mt-1 divide-y divide-line-rule">
                {data.lines.map((line, i) => (
                  <li key={i} className="flex items-start justify-between gap-2 py-2 text-body-sm">
                    <div className="min-w-0">
                      <p className="text-fg">{mockText(line.name, locale)}</p>
                      <p className="num text-fg-secondary">
                        {line.qty} {mockText(line.unit, locale)} ×{' '}
                        <bdi>{formatIls(line.unitPrice, { locale, maximumFractionDigits: 2 })}</bdi>
                      </p>
                    </div>
                    <span className="num shrink-0 text-fg-secondary">
                      {formatPercent(line.confidence ?? data.ocrConfidence, locale, 0)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <p className="border-t border-line-rule px-5 py-4 text-body-sm text-fg-secondary">{t('scan.archived')}</p>
          </aside>
        </div>
      </div>
    </div>
  );
}

function ReadField({ label, value, confidence }: { label: string; value: string; confidence: number }) {
  const locale = useLocale();
  return (
    <div>
      <dt className="flex items-baseline justify-between text-body-sm text-fg-secondary">
        <span>{label}</span>
        <span className="num">{formatPercent(confidence, locale, 0)}</span>
      </dt>
      <dd className="text-body text-fg">
        <bdi>{value}</bdi>
      </dd>
    </div>
  );
}
