'use client';

import { Check } from 'lucide-react';
import { Button } from '@/lib/components/Button';
import { cn } from '@/lib/components/cn';
import { StatusDot } from '@/lib/components/feedback/StatusChip';
import { useDir, useLocale, useT } from '@/lib/i18n/client';
import { receiving } from '@/lib/i18n/messages/receiving';
import { showcase } from '@/lib/i18n/messages/showcase';
import { formatIls } from '@/lib/money';
import { localTime } from '../../_lib/time';
import { MOCK_SUPPLIERS, type MockSupplierExpectation } from '../_mock';

interface Props {
  selected: MockSupplierExpectation | null;
  onSelect: (supplier: MockSupplierExpectation) => void;
  onContinue: () => void;
}

/** The demo's first step, under the name it has in the demo's menu. */
export function SupplierSelect({ selected, onSelect, onContinue }: Props) {
  const t = useT(receiving);
  const s = useT(showcase);
  const locale = useLocale();
  const dir = useDir();

  return (
    <div dir={dir}>
      <h1 tabIndex={-1} data-step-heading="" className="text-title-lg text-fg outline-none">
        {s('layout.nav.receiver')}
      </h1>
      <p className="mt-1 text-body text-fg-secondary">{t('steps.stepOf', { current: 1, total: 5 })}</p>

      <h2 className="mt-6 text-title-sm text-fg">{t('steps.supplier.title')}</h2>
      <p className="mt-0.5 text-body text-fg-secondary">{t('steps.supplier.subtitle')}</p>

      <div className="mb-8 mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
        {MOCK_SUPPLIERS.map((m) => {
          const isSelected = selected?.supplierId === m.supplierId;
          return (
            <button
              key={m.supplierId}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onSelect(m)}
              className={cn(
                'supplier-card rounded-card border bg-surface p-4 text-start shadow-e1 transition-colors duration-micro ease-standard sm:p-5',
                isSelected ? 'border-primary ring-1 ring-inset ring-primary' : 'border-line-rule hover:border-line-strong',
              )}
            >
              <span className="flex items-start justify-between gap-3">
                <span className="text-body font-medium text-fg">
                  {locale === 'en' && m.supplierNameEn ? m.supplierNameEn : m.supplierName}
                </span>
                {isSelected ? <Check className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" /> : null}
              </span>
              <span className="mt-0.5 block text-body-sm text-fg-secondary">
                <span className="num">{localTime(m.expectedAt)}</span>
                {' · '}
                {s('receiver.items', { count: m.totalLines })}
              </span>
              <span className="mt-3 flex items-baseline justify-between gap-3 text-body-sm">
                {m.hasActiveReceipt ? (
                  <span className="inline-flex items-center gap-1.5 text-fg">
                    <StatusDot tone="warn" />
                    {t('steps.supplier.receiptStarted')}
                  </span>
                ) : (
                  <span className="text-fg-secondary">{s('receiver.expected', { count: m.poIds.length })}</span>
                )}
                <bdi className="num text-body font-medium text-fg">{formatIls(m.totalEstimated, { locale })}</bdi>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="tertiary" size="lg" className="px-0">
          {t('steps.supplier.notListed')}
        </Button>
        <Button type="button" size="lg" disabled={!selected} onClick={onContinue}>
          {t('steps.supplier.continue')}
        </Button>
      </div>
    </div>
  );
}

/**
 * A wizard step's heading. The h1 is focusable (tabIndex -1) so the wizard can
 * move focus to it on every step change (a11y-06). The eyebrow is letter-spaced
 * and upper-cased in English only — never on Hebrew (RCV-25, mkt-27).
 */
export function StepHeader({
  eyebrow,
  title,
  subtitle,
  compact = false,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  /** Field screens: a smaller heading so the work starts higher on a phone. */
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'mb-4' : 'mb-8'}>
      {eyebrow ? (
        <p className="mb-1 text-sm font-semibold text-primary ltr:uppercase ltr:tracking-[0.18em] ltr:text-xs">
          {eyebrow}
        </p>
      ) : null}
      <h1
        tabIndex={-1}
        data-step-heading=""
        className={`${compact ? 'text-2xl' : 'text-3xl'} mb-1 font-extrabold text-ink outline-none ltr:tracking-tight`}
      >
        {title}
      </h1>
      {subtitle ? <p className="max-w-2xl text-base text-muted">{subtitle}</p> : null}
    </div>
  );
}
