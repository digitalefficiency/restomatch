import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyAuditImmutableRls, applyAuthCredentialTables, applyCoreTenantRls, auditLog, createDb, ensureRlsAppRole, priceHistory, restaurants, testDbUrl, type Database } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/** AU-22 ATTACK SUITE: the supplier pack on the RLS-enforced app role. Add-only. */
const ownerDb = createDb(testDbUrl());
let appDb: Database;
let A: Tenant;
let B: Tenant;
const caller = (role: Session['role'] = 'owner') => appRouter.createCaller({ db: appDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role } } satisfies AppContext).supplierPack;
const calls = (role: Session['role'], supplierId: string, productId: string) => [
  () => caller(role).get({ supplierId, months: 6 }),
  () => caller(role).pdf({ supplierId, months: 6 }),
  () => caller(role).replyDraft({ supplierId, productId, months: 6 }),
];

beforeAll(async () => {
  await applyCoreTenantRls(testDbUrl());
  await applyAuditImmutableRls(testDbUrl());
  await applyAuthCredentialTables(testDbUrl());
  appDb = createDb(await ensureRlsAppRole(testDbUrl()));
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'A');
  B = await seedTenant(ownerDb, 'B');
  await ownerDb.update(restaurants).set({ settings: { features: { supplierLeakCard: true, contracts: true } } as never });
  await ownerDb.insert(priceHistory).values({ restaurantId: B.restaurantId, supplierId: B.supplierId, productId: B.productId, observedAt: new Date(Date.now() - 45 * 86_400_000), unitPrice: '9', qty: '1' });
});
afterAll(async () => resetDb(ownerDb));

describe('supplier pack attack', () => {
  it('only the owner opens it, exports it or drafts from it', async () => {
    for (const role of ['manager', 'bookkeeper', 'chef', 'receiver'] as const) {
      for (const call of calls(role, A.supplierId, A.productId)) await expect(call(), role).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await ownerDb.select().from(auditLog)).filter((a) => a.action.startsWith('supplier.'))).toEqual([]);
  });
  it("B's supplier is NOT_FOUND, and A's own pack holds nothing of B", async () => {
    for (const call of calls('owner', B.supplierId, B.productId)) await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const own = JSON.stringify(await caller().get({ supplierId: A.supplierId, months: 6 }));
    expect(own).toContain('ספק A');
    for (const s of [B.supplierName, 'Resto B', B.productId]) expect(own).not.toContain(s);
  });
});
