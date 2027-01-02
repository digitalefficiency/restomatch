'use client';

import { Button, EmptyState } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { inventory as inventoryNs } from '@/lib/i18n/messages/inventory';

/** In-shell error for the inventory screens: calm, with one retry ("נסו שוב"). */
export default function InventoryError({ reset }: { error: Error; reset: () => void }) {
  const t = useT(inventoryNs);
  return (
    <div role="status">
      <EmptyState
        kind="error"
        title={t('count.loadError')}
        action={
          <Button variant="secondary" size="sm" className="touch-target" onClick={reset}>
            {t('count.retry')}
          </Button>
        }
      />
    </div>
  );
}
