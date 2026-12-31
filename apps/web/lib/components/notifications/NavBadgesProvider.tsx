'use client';

import { createContext, useContext, useMemo } from 'react';
import { trpc } from '@/lib/trpc/client';
import { routeBadgeMap } from '@/lib/nav/badges';
import { useNavViewer } from '@/lib/nav/NavProvider';
import { toRouteBadges, type NavBadges } from './model';

const Ctx = createContext<NavBadges>({});
// Cast like the other providers: two @types/react copies (see lib/i18n/client.tsx).
const Provider = Ctx.Provider as unknown as React.ComponentType<{ value: NavBadges; children: React.ReactNode }>;

/**
 * Nav badges (W2-08 §5.3): ONE `nav.badges` request feeds the sidebar, the rail
 * dot, the bottom bar and the "עוד" sheet. Fresh for 30 s, refetched on focus
 * and every 60 s. Until it answers (or if it fails) there is no badge: a badge
 * is never a guess, and 0 is hidden anyway. Which entry shows which badge is the
 * viewer's own map: a receiver's waiting deliveries hang on "היום" (UNSLOP-08).
 */
export function NavBadgesProvider({ children }: { children: React.ReactNode }) {
  const q = trpc.nav.badges.useQuery(undefined, {
    staleTime: 30_000,
    refetchInterval: 120_000, // two queries per tab → 120 s each (train C review); focus still refreshes
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const role = useNavViewer()?.role;
  const routeMap = useMemo(() => routeBadgeMap(role), [role]);
  const value = useMemo(() => toRouteBadges(q.data?.badges, routeMap), [q.data, routeMap]);
  return <Provider value={value}>{children}</Provider>;
}

export function useNavBadges(): NavBadges {
  return useContext(Ctx);
}
