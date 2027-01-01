'use client';

import Link from 'next/link';
import { Check } from 'lucide-react';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { integrations } from '@/lib/i18n/messages/integrations';
import type { PackageKind } from './address';

export interface PackageResultView {
  kind: PackageKind;
  rowCount: number;
  skippedCount: number;
  unmappedCount: number;
  replacedChars: number;
  derivedVatCount: number;
}

/**
 * What an accounting-package file left out or changed (W2-14, admin-22): one lasting message
 * instead of up to four that disappear. It stays until the range or the file changes.
 */
export function PackageResult({ result }: { result: PackageResultView }) {
  const t = useT(integrations);
  const locale = useLocale();
  const n = (v: number) => formatNumber(v, locale);
  return (
    <div role="status" data-testid="accounting-result" className="mt-3 space-y-1 text-sub text-fg-secondary">
      <p className="flex items-start gap-2 font-medium text-fg">
        <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          {result.rowCount === 0 ? t('accounting.empty') : t('accounting.downloaded', { count: n(result.rowCount) })} ·{' '}
          {t(`accounting.formats.${result.kind}.name`)}
        </span>
      </p>
      {result.unmappedCount > 0 ? (
        <p className="text-warn">
          {t('accounting.unmapped', { count: result.unmappedCount })}{' '}
          <Link href="/dashboard/integrations#accounting" className="underline">
            {t('accounting.fixLink')}
          </Link>
        </p>
      ) : null}
      {result.skippedCount > 0 ? <p className="text-warn">{t('accounting.skipped', { count: n(result.skippedCount) })}</p> : null}
      {result.replacedChars > 0 ? <p className="text-warn">{t('accounting.replaced', { count: n(result.replacedChars) })}</p> : null}
      {result.derivedVatCount > 0 ? <p>{t('accounting.derivedVat', { count: n(result.derivedVatCount) })}</p> : null}
    </div>
  );
}
