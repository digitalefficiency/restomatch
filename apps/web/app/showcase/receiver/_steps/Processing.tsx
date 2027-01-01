'use client';

import { Check, Circle, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  mockReconcile,
  type ContactChangeAlert,
  type ReconciliationLine,
  type ReconciliationResult,
} from '../_mock';
import { cn } from '@/lib/components/cn';
import { useDir, useT } from '@/lib/i18n/client';
import { receiving } from '@/lib/i18n/messages/receiving';
import { StepHeader } from './SupplierSelect';

interface Props {
  supplierId: string;
  /** Public URL of the uploaded invoice. When present, runs real Claude Vision OCR. */
  imageUrl?: string;
  onComplete: (result: ReconciliationResult) => void;
}

interface OcrLine {
  sku?: string;
  rawDescription: string;
  /** English rendering returned by the same Claude Vision call. */
  rawDescriptionEn?: string;
  qty: number;
  unit: string;
  unitPrice: number;
  lineTotal: number;
  vatRate?: number;
}
interface OcrResult {
  invoiceNumber?: string;
  invoiceDate?: string;
  supplier?: { businessId?: string };
  lines: OcrLine[];
  totals: { subtotal?: number; vat?: number; total?: number };
  confidence?: number;
}

/** Map the real OCR extraction into the wizard's reconciliation shape. */
function ocrToReconciliation(
  ocr: OcrResult,
  supplierId: string,
  contactAlerts?: ContactChangeAlert[],
): ReconciliationResult {
  const lines: ReconciliationLine[] = ocr.lines.map((l, i) => ({
    invoiceLineIndex: i,
    poLineId: null,
    productId: null,
    sku: l.sku ?? null,
    productName: l.rawDescription,
    productNameEn: l.rawDescriptionEn ?? null,
    poQty: null,
    poUnit: null,
    invoiceQty: l.qty,
    invoiceUnit: l.unit,
    poUnitPrice: null,
    invoiceUnitPrice: l.unitPrice,
    // The demo has no order to compare against: neutral, never "not ordered".
    status: 'pending_review',
    deltaIls: 0,
  }));
  return {
    invoiceMeta: {
      invoiceNumber: ocr.invoiceNumber ?? '—',
      invoiceDate: ocr.invoiceDate ?? '',
      totalInclVat: ocr.totals.total ?? 0,
      ocrConfidence: ocr.confidence ?? 0.9,
    },
    matchedSupplierId: supplierId,
    matchedPoIds: [],
    contactAlerts,
    supplierBusinessId: ocr.supplier?.businessId,
    lines,
    summary: {
      matchedCount: 0,
      qtyDiffCount: 0,
      priceDiffCount: 0,
      unorderedCount: 0,
      missingCount: 0,
      pendingCount: lines.length,
      overallConfidence: ocr.confidence ?? 0.9,
      headlineDelta: 0,
    },
  };
}

const STEPS = [
  { id: 'ocr', label: 'steps.processing.ocr', duration: 1100 },
  { id: 'catalog', label: 'steps.processing.catalog', duration: 900 },
  { id: 'compare', label: 'steps.processing.compare', duration: 800 },
] as const;

export function Processing({ supplierId, imageUrl, onComplete }: Props) {
  const t = useT(receiving);
  const dir = useDir();
  const [currentStep, setCurrentStep] = useState(0);
  const [ocrError, setOcrError] = useState<string | null>(null);

  // The parent re-renders with a fresh onComplete each time; keep the latest in
  // a ref so the effect below runs once per (supplier, image) — and survives
  // React StrictMode's mount → cleanup → re-mount (a run-once guard ref made
  // the re-mount a no-op after the cleanup had cancelled every timer, so the
  // demo hung at 0% in development).
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];

    // Drive the visual step indicator.
    let accumulated = 0;
    for (let i = 0; i < STEPS.length; i += 1) {
      accumulated += STEPS[i]!.duration;
      timers.push(
        setTimeout(() => {
          if (!cancelled) setCurrentStep((s) => Math.max(s, i + 1));
        }, accumulated),
      );
    }

    if (imageUrl) {
      // Real OCR — Claude Vision reads the uploaded invoice (items/qty/prices).
      void (async () => {
        try {
          const res = await fetch('/api/showcase/ocr', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: imageUrl }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            result?: OcrResult;
            contactAlerts?: ContactChangeAlert[];
            error?: string;
          };
          if (cancelled) return;
          setCurrentStep(STEPS.length);
          if (data.ok && data.result && data.result.lines.length > 0) {
            onCompleteRef.current(ocrToReconciliation(data.result, supplierId, data.contactAlerts));
          } else {
            setOcrError(data.error ?? t('steps.processing.noItems'));
            onCompleteRef.current(mockReconcile(supplierId));
          }
        } catch (err) {
          if (cancelled) return;
          setOcrError(err instanceof Error ? err.message : String(err));
          onCompleteRef.current(mockReconcile(supplierId));
        }
      })();
    } else {
      // No uploaded file (demo image) — keep the mock flow.
      timers.push(
        setTimeout(() => {
          if (!cancelled) onCompleteRef.current(mockReconcile(supplierId));
        }, accumulated + 400),
      );
    }

    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierId, imageUrl]);
  void ocrError;

  return (
    <div dir={dir} className="max-w-md mx-auto py-6">
      <StepHeader
        eyebrow={t('steps.stepOf', { current: 3, total: 5 })}
        title={t('steps.processing.title')}
        subtitle={t('steps.processing.subtitle')}
      />

      <div className="rounded-card border border-line-rule bg-surface p-5 shadow-e1">
        <ol className="space-y-4">
          {STEPS.map((step, idx) => {
            const isDone = idx < currentStep;
            const isActive = idx === currentStep;
            return (
              <li key={step.id} className="flex items-start gap-3">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center text-fg-secondary" aria-hidden="true">
                  {isDone ? (
                    <Check className="h-5 w-5" />
                  ) : isActive ? (
                    <Loader2 className="h-5 w-5 motion-safe:animate-spin" />
                  ) : (
                    <Circle className="h-5 w-5" />
                  )}
                </span>
                <div>
                  <p className={cn('text-body text-fg', isActive && 'font-medium')}>{t(step.label)}</p>
                  <p className="text-body-sm text-fg-secondary">
                    {isDone
                      ? t('steps.processing.done')
                      : isActive
                        ? t('steps.processing.running')
                        : t('steps.processing.waiting')}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>

        <div className="mt-5 border-t border-line-rule pt-4">
          <div className="flex items-center justify-between text-body-sm text-fg-secondary">
            <span>
              {t('steps.processing.progress', {
                current: Math.min(currentStep + 1, STEPS.length),
                total: STEPS.length,
              })}
            </span>
            <span className="num">{Math.round((currentStep / STEPS.length) * 100)}%</span>
          </div>
          <div
            role="progressbar"
            aria-label={t('steps.processing.title')}
            aria-valuemin={0}
            aria-valuemax={STEPS.length}
            aria-valuenow={currentStep}
            className="mt-2 h-1 overflow-hidden rounded-full bg-line-rule"
          >
            <div className="h-full bg-primary" style={{ width: `${(currentStep / STEPS.length) * 100}%` }} />
          </div>
        </div>
      </div>
    </div>
  );
}
