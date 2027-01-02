import { Boxes, Upload } from 'lucide-react';
import { auth } from '@/auth';
import { createPageSeed } from '@/lib/trpc/pageSeed';
import { EmptyState, LinkButton } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import { CatalogBrowser } from '../../catalog/browser';
import { ImportHistory } from '../../catalog/import-history';

/**
 * Catalog tab — the supplier's price list, scoped via CatalogBrowser's
 * lockedSupplierId (filter dropdown hidden, items locked to this supplier).
 * Owners/managers get the same inline add/edit controls as the catalog page.
 * Empty → a clear "import price list" CTA (pre-selects this supplier), outlined:
 * the page's one filled button is [הזמנה חדשה] in the header, or [להחלטה] on the
 * overview while something waits for a decision.
 */
export async function SupplierCatalogTab({ supplierId }: { supplierId: string }) {
  const { caller, seed, Seeded } = await createPageSeed();
  const [suppliers, initial, memberships, session, t] = await Promise.all([
    caller.suppliers.list({}),
    caller.catalog.items({ supplierId, limit: 50 }),
    caller.onboarding.myMemberships(),
    auth(),
    getT(suppliersNs),
    // The list under the prices, as `ImportHistory` asks for it.
    Promise.allSettled([seed.catalog.imports({ supplierId, limit: 10 })]),
  ]);
  const active =
    memberships.find((m) => m.restaurantId === session?.user?.restaurantId) ?? memberships[0];
  const canEdit = active?.role === 'owner' || active?.role === 'manager';

  const importHref = `/dashboard/catalog/import?supplierId=${supplierId}`;

  if (initial.length === 0) {
    return (
      <div className="space-y-6">
      <EmptyState
        kind="first-use"
        icon={<Boxes />}
        title={t('catalogTab.emptyTitle')}
        description={t('catalogTab.emptyBody')}
        action={
          canEdit ? (
            <LinkButton href={importHref} variant="secondary" size="sm">
              <Upload className="h-4 w-4" aria-hidden="true" /> {t('catalogTab.import')}
            </LinkButton>
          ) : null
        }
      />
      <Seeded>
        <ImportHistory supplierId={supplierId} />
      </Seeded>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <LinkButton href={importHref} size="sm" variant="secondary">
          <Upload className="h-4 w-4" aria-hidden="true" /> {t('catalogTab.import')}
        </LinkButton>
      </div>
      <CatalogBrowser suppliers={suppliers} initial={initial} lockedSupplierId={supplierId} canEdit={canEdit} />
      <Seeded>
        <ImportHistory supplierId={supplierId} />
      </Seeded>
    </div>
  );
}
