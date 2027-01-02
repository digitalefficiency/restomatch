import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { createPageSeed } from '@/lib/trpc/pageSeed';
import { SectionHeader } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { inventory as inventoryNs } from '@/lib/i18n/messages/inventory';
import { InventoryHome, type InventoryRole } from '../inventory-home';

/**
 * Inventory counting → actual food cost (flag `inventoryCount`). Owner / manager /
 * chef count; the bookkeeper reads (owner decision). The chef sees no ₪ — the
 * server sends none. A restaurant without the flag gets a 404. What the cards of
 * this role ask for comes with the page: no card grows once it is open.
 */
export default async function InventoryPage() {
  const { caller, seed, Seeded } = await createPageSeed();
  const [{ enabled }, session] = await Promise.all([caller.inventory.enabled(), auth()]);
  if (!enabled) notFound();
  const t = await getT(inventoryNs);
  const role = (session?.user?.role ?? 'chef') as InventoryRole;
  await Promise.allSettled([
    seed.inventory.history(),
    ...(role === 'bookkeeper' ? [] : [seed.inventory.current()]),
    ...(role === 'chef' ? [seed.inventory.foodCostPercent()] : [seed.inventory.period(), seed.inventory.controlRoom()]),
  ]);
  return (
    <div>
      <SectionHeader level={1} title={t('title')} subtitle={t('subtitle')} />
      <Seeded>
        <InventoryHome role={role} />
      </Seeded>
    </div>
  );
}
