import type { UserRole } from '@restomatch/db';
import { REGISTRY } from './registry';
import type { BadgeKey, RouteDef } from './types';

/**
 * Which registry entry shows which `nav.badges` source (W2-08), for entries
 * whose `routes/<seg>.ts` belongs to another wave-2 package. An entry's own
 * `badge` key wins (a route owner moves it there on their next rebase; then the
 * line here goes). Edge-safe: pure data.
 */
export const DEFAULT_ROUTE_BADGES: Readonly<Partial<Record<string, BadgeKey>>> = {
  approvals: 'approvals', // W2-04 routes/approvals.ts
  payRun: 'payRun', // W2-03 (routes/approvals.ts)
  recovery: 'claims', // W2-10 routes/recovery.ts
  receiving: 'receiving', // W2-05 routes/receiving.ts
  inventory: 'count', // W2-07 routes/inventory.ts (the open count shows on its parent item)
  inbox: 'intake', // W2-02 routes/inbox.ts
  contracts: 'priceAlerts', // W2-12 routes/contracts.ts
};

/**
 * Where a role's badge hangs somewhere else than for everyone (UNSLOP-08): the receiver's waiting
 * deliveries are on their home, "היום", so the dot is there and not on "קבלות", which holds only
 * what was already received. `null` = no badge on that entry for this role.
 */
const ROLE_ROUTE_BADGES: Readonly<Partial<Record<UserRole, Readonly<Record<string, BadgeKey | null>>>>> = {
  receiver: { home: 'receiving', receiving: null },
};

/** The badge source a registry entry shows, or null. */
export function badgeFor(def: Pick<RouteDef, 'key' | 'badge'>): BadgeKey | null {
  if (def.badge !== undefined) return def.badge;
  return DEFAULT_ROUTE_BADGES[def.key] ?? null;
}

/** Route key → badge key, for every registry entry that shows one (to this role, when given). */
export function routeBadgeMap(role?: UserRole | null): Record<string, BadgeKey> {
  const own = role ? ROLE_ROUTE_BADGES[role] : undefined;
  const out: Record<string, BadgeKey> = {};
  for (const r of REGISTRY) {
    const b = own && r.key in own ? own[r.key] : badgeFor(r);
    if (b) out[r.key] = b;
  }
  return out;
}
