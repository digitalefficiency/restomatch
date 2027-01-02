import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyAuditImmutableRls, applyAuthCredentialTables, applyCoreTenantRls, auditLog, createDb, discrepancies, ensureRlsAppRole, eq, invoices, matchRuns,
  restaurants, supplierContractPrices, testDbUrl, type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { contractPriceKey } from '../suggestions/keys';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/** AU-15 ATTACK SUITE: suggestions on the RLS-enforced app role. Add-only. */
const ownerDb = createDb(testDbUrl());
let appDb: Database;
let A: Tenant;
let B: Tenant;
const caller = (t: Tenant, role: Session['role'] = 'owner') => appRouter.createCaller({ db: appDb, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } satisfies AppContext);
const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

async function agreedPrices(t: Tenant) {
  for (const d of [1, 8, 15]) {
    const at = new Date(Date.now() - d * 86_400_000);
    const [inv] = await ownerDb.insert(invoices).values({ restaurantId: t.restaurantId, supplierId: t.supplierId, invoiceNumber: `X-${randomUUID().slice(0, 8)}`, invoiceDate: at, status: 'matched', source: 'photo', totalExclVat: '420', vatAmount: '75.6', totalInclVat: '495.6' }).returning();
    const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: t.restaurantId, invoiceId: inv!.id, overallStatus: 'major' }).returning();
    const [gap] = await ownerDb.insert(discrepancies).values({ restaurantId: t.restaurantId, matchRunId: run!.id, type: 'PRICE_HIGHER', severity: 'warn', productId: t.productId, poLineId: t.poLineId, expectedValue: '38', actualValue: '42', deltaAmount: '40', resolutionStatus: 'rejected', resolvedBy: t.ownerUserId, resolvedAt: at }).returning();
    await ownerDb.insert(auditLog).values({ restaurantId: t.restaurantId, userId: t.ownerUserId, action: 'discrepancy.rejected', entityType: 'discrepancy', entityId: gap!.id, at, after: { status: 'rejected', reasonCode: 'price_agreed', reason: null } });
  }
}

beforeAll(async () => {
  await applyCoreTenantRls(testDbUrl());
  await applyAuditImmutableRls(testDbUrl());
  await applyAuthCredentialTables(testDbUrl());
  appDb = createDb(await ensureRlsAppRole(testDbUrl()));
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'A');
  B = await seedTenant(ownerDb, 'B');
  await ownerDb.update(restaurants).set({ settings: { features: { contracts: true } } as never });
  await agreedPrices(B);
});
afterAll(async () => resetDb(ownerDb));

describe('suggestions attack', () => {
  const key = (t: Tenant, unit = 'kg') => contractPriceKey({ supplierId: t.supplierId, productId: t.productId, unit });
  it("B's agreed prices are B's alone", async () => {
    expect((await caller(B).suggestions.list()).items).toHaveLength(1);
    expect((await caller(A).suggestions.list()).items).toEqual([]);
  });
  it("a key with B's supplier or product is NOT_FOUND on every write, and writes nothing", async () => {
    const mixed = contractPriceKey({ supplierId: A.supplierId, productId: B.productId, unit: 'kg' });
    for (const k of [key(B), mixed]) {
      await expect(caller(A).suggestions.acceptContractPrice({ key: k, contractPrice: 42, validFrom: day(), clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(caller(A).suggestions.dismiss({ key: k, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(caller(A).suggestions.undo({ key: k, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(await ownerDb.select().from(supplierContractPrices)).toEqual([]);
    expect(await ownerDb.select().from(auditLog).where(eq(auditLog.action, 'suggestion.dismissed'))).toEqual([]);
  });
  it('receiving and the kitchen are refused everywhere; the books read only; management does not accept', async () => {
    const input = { key: key(B), contractPrice: 42, validFrom: day(), clientMutationId: randomUUID() };
    for (const role of ['receiver', 'chef'] as const) {
      await expect(caller(B, role).suggestions.list()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    for (const role of ['receiver', 'chef', 'bookkeeper'] as const) {
      await expect(caller(B, role).suggestions.dismiss({ key: key(B), clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(caller(B, role).suggestions.undo({ key: key(B), clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    for (const role of ['receiver', 'chef', 'bookkeeper', 'manager'] as const) {
      await expect(caller(B, role).suggestions.acceptContractPrice(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });
  it('the owner accepts and takes it back on the app role', async () => {
    await caller(B).suggestions.acceptContractPrice({ key: key(B), contractPrice: 42, validFrom: day(), clientMutationId: randomUUID() });
    expect(await ownerDb.select().from(supplierContractPrices)).toHaveLength(1);
    await caller(B).suggestions.undo({ key: key(B), clientMutationId: randomUUID() });
    expect(await ownerDb.select().from(supplierContractPrices)).toEqual([]);
  });
});
