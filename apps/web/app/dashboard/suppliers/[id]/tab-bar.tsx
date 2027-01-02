'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Tabs } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { suppliers } from '@/lib/i18n/messages/suppliers';
import { resolveSupplierTab, supplierTabs, type SupplierTab } from './tab-model';

export type { SupplierTab } from './tab-model';

/**
 * URL-driven tab bar (W2-11): סקירה · מחירים · הזמנות · כרטסת · פרטים. Real
 * <Link>s, so the active tab is refresh-stable and shareable; old `?tab=`
 * values highlight their new home. `ledgerTab` adds the ledger (flag
 * `supplierLedger`).
 */
export function SupplierTabBar({ supplierId, ledgerTab = false }: { supplierId: string; ledgerTab?: boolean }) {
  const TABS = supplierTabs({ ledger: ledgerTab });
  const t = useT(suppliers);
  const params = useSearchParams();
  // The print card (/suppliers/[id]/leak-card) belongs to the overview.
  const raw = usePathname().endsWith('/leak-card') ? 'leak' : params.get('tab');
  const active: SupplierTab = resolveSupplierTab(raw, { ledger: ledgerTab });

  return (
    <Tabs
      label={t('detail.tabsLabel')}
      scroll={false}
      items={TABS.map((key) => ({
        href: `/dashboard/suppliers/${supplierId}?tab=${key}`,
        label: t(`detail.tabs.${key}`),
        current: active === key,
      }))}
    />
  );
}
