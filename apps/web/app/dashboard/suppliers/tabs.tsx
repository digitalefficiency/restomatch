'use client';

import { useState } from 'react';
import { PanelTabs } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { suppliers } from '@/lib/i18n/messages/suppliers';

type Tab = 'table' | 'manage' | 'scores';

/**
 * Client tab shell for the suppliers page. Both panels stay mounted (scorecards
 * is a server-rendered node passed as a prop); we toggle visibility so switching
 * tabs is instant and the entitlement-gated scorecards keep their server render.
 * The active tab is mirrored to `?view=` so a refresh/shared link keeps it.
 */
export function SuppliersTabs({
  management,
  scorecards,
  table,
  initialTab = 'manage',
  defaultTab = 'manage',
}: {
  management: React.ReactNode;
  scorecards: React.ReactNode;
  /** W2-11 · the vendor table (finance roles); absent → no tab. */
  table?: React.ReactNode;
  initialTab?: Tab;
  /** The tab with no `?view=` (owner: the table). */
  defaultTab?: Tab;
}) {
  const t = useT(suppliers);
  const [tab, setTab] = useState<Tab>(initialTab);
  const select = (next: Tab) => {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === defaultTab) url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    window.history.replaceState(null, '', url);
  };
  return (
    <div className="space-y-5">
      <PanelTabs
        label={t('tabs.label')}
        idBase="suppliers-"
        active={tab}
        onSelect={select}
        tabs={[
          ...(table ? [{ key: 'table' as const, label: t('table.tab') }] : []),
          { key: 'manage', label: t('tabs.manage') },
          { key: 'scores', label: t('tabs.scores') },
        ]}
      />
      {table ? (
        <div role="tabpanel" id="suppliers-panel-table" aria-labelledby="suppliers-tab-table" hidden={tab !== 'table'}>
          {table}
        </div>
      ) : null}
      <div role="tabpanel" id="suppliers-panel-manage" aria-labelledby="suppliers-tab-manage" hidden={tab !== 'manage'}>
        {management}
      </div>
      <div role="tabpanel" id="suppliers-panel-scores" aria-labelledby="suppliers-tab-scores" hidden={tab !== 'scores'}>
        {scorecards}
      </div>
    </div>
  );
}
