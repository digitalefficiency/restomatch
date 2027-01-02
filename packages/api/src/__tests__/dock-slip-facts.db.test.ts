import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  createDb,
  ensureRlsAppRole,
  eq,
  goodsReceipts,
  memberships,
  purchaseOrders,
  restaurants,
  suppliers,
  testDbUrl,
  users,
  withRestaurant,
  type Database,
} from '@restomatch/db';
import type { AppContext } from '../context';
import { appRouter } from '../index';
import { dockSlipFacts } from '../receiving/dockSlipFacts';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * The facts of the slip for the driver that the delivery's page reads ahead (a slip with no signal):
 * the same as the slip's own procedure says, on the RLS-enforced app role as in production, and
 * nothing of another restaurant or of another person.
 */
const TEST_DB_URL = testDbUrl();
const ownerDb = createDb(TEST_DB_URL);
let appDb: Database;
let A: Tenant;
let B: Tenant;
let colleague = '';

/** As the page reads them: inside the signed-in restaurant. */
const facts = (t: Tenant, poId: string, userId = t.ownerUserId) =>
  withRestaurant(appDb, t.restaurantId, (tx) => dockSlipFacts(tx, { restaurantId: t.restaurantId, userId }, poId));

beforeAll(async () => {
  await applyCoreTenantRls(TEST_DB_URL);
  await applyAuditImmutableRls(TEST_DB_URL);
  await applyAuthCredentialTables(TEST_DB_URL);
  appDb = createDb(await ensureRlsAppRole(TEST_DB_URL));
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'FA');
  B = await seedTenant(ownerDb, 'FB');
  for (const t of [A, B]) {
    await ownerDb
      .update(restaurants)
      .set({ settings: { features: { dockSlip: true } } as (typeof restaurants.$inferInsert)['settings'] })
      .where(eq(restaurants.id, t.restaurantId));
  }
  await ownerDb.update(suppliers).set({ contactWhatsapp: '050-1234567' }).where(eq(suppliers.id, A.supplierId));
  await ownerDb.update(suppliers).set({ contactWhatsapp: '052-7654321' }).where(eq(suppliers.id, B.supplierId));
  const [u] = await ownerDb.insert(users).values({ email: 'colleague-fa@example.test', name: 'קולגה' }).returning({ id: users.id });
  colleague = u!.id;
  await ownerDb.insert(memberships).values({ restaurantId: A.restaurantId, userId: colleague, role: 'receiver' });
});

afterAll(async () => {
  await resetDb(ownerDb);
  await ownerDb.$client.end();
  await appDb.$client.end();
});

describe('the facts of the slip, read with the page', () => {
  it.each([
    ['the buyer’s own number', { customerRef: ' 1207 ', sentAt: null, sentChannel: null }, '1207'],
    ['the number printed on the order that left from here', { customerRef: null, sentAt: new Date(), sentChannel: 'whatsapp' as const }, 'id'],
    ['no number was ever given to the supplier', { customerRef: null, sentAt: null, sentChannel: null }, null],
  ])('%s: the same as the procedure’s', async (_name, order, ref) => {
    await ownerDb.update(purchaseOrders).set(order).where(eq(purchaseOrders.id, A.poId));
    const mine = await facts(A, A.poId);
    const ctx: AppContext = { db: appDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'receiver' } };
    const slip = await appRouter.createCaller(ctx).receiving.dockSlip({ grId: A.grId });
    if (!slip.enabled) throw new Error('the slip is off');
    expect(mine).toEqual({ poRef: ref === 'id' ? A.poId.replace(/-/g, '').slice(0, 8).toUpperCase() : ref, supplierWhatsapp: '050-1234567', receivedByMe: true });
    expect([mine!.poRef, mine!.supplierWhatsapp]).toEqual([slip.header.poRef, slip.header.supplierWhatsapp]);
  });

  it('another person of the restaurant gets the order’s facts, and "not received by you"', async () => {
    expect(await facts(A, A.poId, colleague)).toMatchObject({ supplierWhatsapp: '050-1234567', receivedByMe: false });
  });

  it('before anybody received it: not received by you', async () => {
    await ownerDb.update(goodsReceipts).set({ receivedBy: null }).where(and(eq(goodsReceipts.id, A.grId), eq(goodsReceipts.restaurantId, A.restaurantId)));
    try {
      expect(await facts(A, A.poId)).toMatchObject({ receivedByMe: false });
    } finally {
      await ownerDb.update(goodsReceipts).set({ receivedBy: A.ownerUserId }).where(eq(goodsReceipts.id, A.grId));
    }
  });

  it('an order of another restaurant: nothing, also on a connection that no policy holds back', async () => {
    expect(await facts(A, B.poId)).toBeNull();
    expect(await dockSlipFacts(ownerDb, { restaurantId: A.restaurantId, userId: B.ownerUserId }, B.poId)).toBeNull();
  });
});
