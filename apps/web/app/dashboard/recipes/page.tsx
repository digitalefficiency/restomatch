import { routeAccess } from '@/lib/roleLens';
import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { createPageSeed } from '@/lib/trpc/pageSeed';
import { SectionHeader } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { recipes as recipesNs } from '@/lib/i18n/messages/recipes';
import { RecipesHome } from './recipes-home';
import { PeriodLine } from '../inventory/period-line';

/**
 * Food cost per dish (wave 1, flag `recipes`). Owner / manager / chef (route
 * roles in lib/roles.ts). A restaurant without the flag gets a 404 — the
 * feature is invisible, not "locked".
 */
export default async function RecipesPage() {
  const { caller, seed, Seeded } = await createPageSeed();
  const { enabled } = await caller.recipes.enabled();
  if (!enabled) notFound();
  // A tab and the warnings under the dishes hang on these two, so they come with the page.
  const late = Promise.allSettled([seed.recipes.posVsTheory({ month: 'current' }), seed.recipes.priceAlerts()]);
  const [initial, memberships, session, t, inventoryFlag] = await Promise.all([
    caller.recipes.list(),
    caller.onboarding.myMemberships(),
    auth(),
    getT(recipesNs),
    caller.inventory.enabled().catch(() => ({ enabled: false })),
  ]);
  const active = memberships.find((m) => m.restaurantId === session?.user?.restaurantId) ?? memberships[0];
  const canSetTarget = active?.role === 'owner' || active?.role === 'manager';
  // IA-02 (W3-02): inventory.period is owner/manager only (all ₪). Rendering the
  // card for the chef gave her an error card at the top of "עלות מנה"; she sees
  // the dishes first instead, and no ₪ query leaves her browser.
  const showPeriod = inventoryFlag.enabled && canSetTarget;
  await Promise.allSettled([late, showPeriod ? seed.inventory.period() : null]);
  return (
    <Seeded>
      <div>
        <SectionHeader level={1} title={t('title')} subtitle={t('subtitle')} />
        {/* Actual food cost from inventory counts (flag `inventoryCount`, owner/manager): one line above the dishes. */}
        {showPeriod ? (
          <div className="mb-3">
            <PeriodLine />
          </div>
        ) : null}
        <RecipesHome initial={initial} canSetTarget={canSetTarget} readOnly={!!active && routeAccess(active.role, '/dashboard/recipes') === 'read'} />
      </div>
    </Seeded>
  );
}
