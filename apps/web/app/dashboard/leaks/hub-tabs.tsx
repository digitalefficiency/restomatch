import { Tabs } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { leaks as leaksNs } from '@/lib/i18n/messages/leaks';

export type HubTab = 'overview' | 'breakdown' | 'proof' | 'prices' | 'report';

const HREF: Record<HubTab, string> = {
  overview: '/dashboard/leaks',
  breakdown: '/dashboard/leaks/breakdown',
  proof: '/dashboard/leaks/proof',
  prices: '/dashboard/leaks#prices',
  report: '/dashboard/leaks/report',
};

/**
 * W2-09c · the leak area is one hub (leaks-20, ia-nav-12 scoped): the same tab
 * row on every page, with the current one marked. Rendered per page — not a
 * `leaks/layout.tsx`, which would also wrap W2-10's `leaks/claims/**`.
 * `proof` shows only with the leakProof flag; `report` only for finance roles.
 */
export async function HubTabs({
  active,
  proof = true,
  report = true,
}: {
  active: HubTab;
  proof?: boolean;
  report?: boolean;
}) {
  const t = await getT(leaksNs);
  const tabs = (['overview', 'breakdown', 'proof', 'prices', 'report'] as const).filter(
    (k) => (k !== 'proof' || proof) && (k !== 'report' || report),
  );
  return (
    <Tabs
      label={t('hub.tabsLabel')}
      className="mb-4 print:hidden"
      testId="leak-hub-tabs"
      items={tabs.map((k) => ({ href: HREF[k], label: t(`hub.tabs.${k}`), current: k === active }))}
    />
  );
}
