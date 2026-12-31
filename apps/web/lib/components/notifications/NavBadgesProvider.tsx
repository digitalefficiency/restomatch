'use client';

import { createContext, useContext, useMemo } from 'react';
import { createHeldStore, useHeld, useHeldStore, type HeldStore } from '@/lib/heldStore';
import { trpc } from '@/lib/trpc/client';
import { routeBadgeMap } from '@/lib/nav/badges';
import { toRouteBadges, type NavBadges } from './model';

// The answer comes while the page may still be streaming in: the context holds its store (see `lib/heldStore.ts`).
const Ctx = createContext<HeldStore<NavBadges>>(createHeldStore<NavBadges>({}));
// Cast like the other providers: two @types/react copies (see lib/i18n/client.tsx).
const Provider = Ctx.Provider as unknown as React.ComponentType<{ value: HeldStore<NavBadges>; children: React.ReactNode }>;

const ROUTE_MAP = routeBadgeMap();

/**
 * Nav badges (W2-08 §5.3): ONE `nav.badges` request feeds the sidebar, the rail
 * dot, the bottom bar and the "עוד" sheet. Fresh for 30 s, refetched on focus
 * and every 60 s. Until it answers (or if it fails) there is no badge: a badge
 * is never a guess, and 0 is hidden anyway.
 */
export function NavBadgesProvider({ children }: { children: React.ReactNode }) {
  const q = trpc.nav.badges.useQuery(undefined, {
    staleTime: 30_000,
    refetchInterval: 120_000, // two queries per tab → 120 s each (train C review); focus still refreshes
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const value = useMemo(() => toRouteBadges(q.data?.badges, ROUTE_MAP), [q.data]);
  return <Provider value={useHeldStore(value)}>{children}</Provider>;
}

export function useNavBadges(): NavBadges {
  return useHeld(useContext(Ctx));
}
