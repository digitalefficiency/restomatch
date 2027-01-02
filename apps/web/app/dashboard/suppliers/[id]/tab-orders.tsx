import { Plus, ShoppingCart } from 'lucide-react';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { EmptyState, LinkButton } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import { OrdersTable } from '../../orders/orders-table';

/**
 * Orders tab — this supplier's purchase orders (orders.list filtered by
 * supplierId): date + status + estimated total. Empty → first-order CTA. Both
 * buttons are outlined: the page's one filled button is [הזמנה חדשה] in the
 * header, or [להחלטה] on the overview while something waits for a decision.
 */
export async function SupplierOrdersTab({ supplierId }: { supplierId: string }) {
  const caller = await createServerCaller();
  const [orders, t, session] = await Promise.all([
    caller.orders.list({ supplierId, limit: 50 }),
    getT(suppliersNs),
    auth(),
  ]);
  // The roles that order, as in the header of this page (layout.tsx).
  const role = session?.user?.role;
  const canOrder = role === 'owner' || role === 'manager' || role === 'chef';

  const newOrderHref = `/dashboard/orders/new?supplierId=${supplierId}`;

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <LinkButton href={newOrderHref} variant="secondary" size="sm">
          <Plus className="h-4 w-4" aria-hidden="true" /> {t('ordersTab.newOrder')}
        </LinkButton>
      </div>

      {orders.length === 0 ? (
        <EmptyState
          kind="first-use"
          icon={<ShoppingCart />}
          title={t('ordersTab.emptyTitle')}
          description={t('ordersTab.emptyBody')}
          action={
            canOrder ? (
              <LinkButton href={newOrderHref} variant="secondary" size="sm">
                {t('ordersTab.firstOrder')}
              </LinkButton>
            ) : null
          }
        />
      ) : (
        <OrdersTable orders={orders} hideSupplier />
      )}
    </div>
  );
}
