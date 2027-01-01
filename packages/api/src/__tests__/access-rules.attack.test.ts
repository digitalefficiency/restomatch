/**
 * ACCESS RULES, attacked: an ended plan gives nothing it never had, one restaurant's
 * state never reaches another, and no caller can send or write its own state.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  billingAccounts,
  applyCoreTenantRls,
  createDb,
  ensureRlsAppRole,
  eq,
  restaurants,
  subscriptions,
  testDbUrl,
  withRestaurant,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import { getEntitlements, meterOcrScan, QuotaExceededError } from '../entitlements';
import type { AppContext, Session } from '../context';
import { attachSubscription, resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

const ownerDb = createDb(testDbUrl());
let appDb: Database;
let ended: Tenant; // a basic plan, canceled
let paying: Tenant; // pro, active
let sibling: Tenant; // second branch on the paying account
let endedAccount: string;
const PERIOD = { from: '2026-01-01', to: '2027-12-31' };

function caller(t: Tenant, role: Session['role'] = 'owner', db = appDb) {
  const ctx: AppContext = { db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } };
  return appRouter.createCaller(ctx);
}

beforeAll(async () => {
  await applyCoreTenantRls(testDbUrl());
  await applyAuditImmutableRls(testDbUrl());
  await applyAuthCredentialTables(testDbUrl());
  appDb = createDb(await ensureRlsAppRole(testDbUrl()));
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  ended = await seedTenant(ownerDb, 'Ended');
  paying = await seedTenant(ownerDb, 'Paying');
  sibling = await seedTenant(ownerDb, 'Sibling');
  endedAccount = await attachSubscription(ownerDb, ended.restaurantId, { planKey: 'basic', status: 'canceled' });
  const acct = await attachSubscription(ownerDb, paying.restaurantId, { planKey: 'pro', status: 'active' });
  await ownerDb.update(restaurants).set({ billingAccountId: acct }).where(eq(restaurants.id, sibling.restaurantId));
});
afterAll(async () => {
  await resetDb(ownerDb);
});

describe('an ended plan gives no feature it never had', () => {
  it('a canceled basic plan opens no export and no analytics', async () => {
    await expect(caller(ended).exports.invoicesCsv(PERIOD)).rejects.toMatchObject({ message: 'ENTITLEMENT_REQUIRED:accounting_export' });
    await expect(caller(ended).owner.leaks()).rejects.toMatchObject({ message: 'ENTITLEMENT_REQUIRED:advanced_analytics' });
  });
  it('the role gate still holds on an ended plan that has the feature', async () => {
    await ownerDb.update(subscriptions).set({ overrides: { features: ['accounting_export', 'advanced_analytics'] } }).where(eq(subscriptions.billingAccountId, endedAccount));
    await expect(caller(ended).exports.summary(PERIOD)).resolves.toBeDefined();
    for (const role of ['manager', 'receiver', 'chef'] as const) {
      await expect(caller(ended, role).exports.summary(PERIOD)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    await ownerDb.update(subscriptions).set({ overrides: {} }).where(eq(subscriptions.billingAccountId, endedAccount));
  });
});

describe('another restaurant’s state changes nothing', () => {
  it('the paying restaurant and its branch keep reading while the other one is stopped', async () => {
    await expect(meterOcrScan(ownerDb, ended.restaurantId)).rejects.toBeInstanceOf(QuotaExceededError);
    await expect(meterOcrScan(ownerDb, paying.restaurantId)).resolves.toMatchObject({ metered: true });
    await expect(meterOcrScan(ownerDb, sibling.restaurantId)).resolves.toMatchObject({ metered: true });
    expect(await caller(paying).settings.newWork()).toBeNull();
    expect(await caller(sibling).settings.newWork()).toBeNull();
    expect(await caller(ended).settings.newWork()).toMatchObject({ audience: 'owner', open: false });
  });
  it('under row security, the stopped restaurant cannot resolve the paying one', async () => {
    const seen = await withRestaurant(appDb, ended.restaurantId, (tx) => getEntitlements(tx, paying.restaurantId));
    expect(seen.billingAccountId).toBeNull();
    const rows = await withRestaurant(appDb, ended.restaurantId, (tx) => tx.select().from(subscriptions));
    expect(rows.map((r) => r.billingAccountId)).toEqual([endedAccount]);
  });
});

describe('the client cannot send its own state', () => {
  const forged = { status: 'active', active: true, planKey: 'pro', features: ['accounting_export'], restaurantId: '' };
  it('fields added to a call are ignored', async () => {
    forged.restaurantId = paying.restaurantId;
    await expect(caller(ended).exports.summary({ ...PERIOD, ...forged } as never)).rejects.toMatchObject({ message: 'ENTITLEMENT_REQUIRED:accounting_export' });
    expect(await (caller(ended).settings.newWork as (i: unknown) => Promise<unknown>)(forged)).toMatchObject({ open: false });
  });
  it('fields added to the session are ignored', async () => {
    const session = { userId: ended.ownerUserId, restaurantId: ended.restaurantId, role: 'owner', ...{ planKey: 'pro', active: true, features: ['accounting_export'] } } as Session;
    await expect(appRouter.createCaller({ db: appDb, session }).exports.summary(PERIOD)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('the app role cannot write a subscription', async () => {
    await expect(
      withRestaurant(appDb, ended.restaurantId, (tx) =>
        tx.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.billingAccountId, endedAccount)),
      ),
    ).rejects.toThrow(/permission denied/i);
  });
});

describe('settings.newWork tells each role only what is theirs', () => {
  const as = (role: Session['role']) => caller(ended, role).settings.newWork();
  it('owner: what, since when', async () => {
    const at = new Date('2026-11-01T10:00:00Z');
    await ownerDb.update(subscriptions).set({ currentPeriodEnd: at }).where(eq(subscriptions.billingAccountId, endedAccount));
    expect(await as('owner')).toEqual({ audience: 'owner', open: false, reason: 'canceled', since: at, until: null });
  });
  it('management and bookkeeping: only that reading stopped', async () => {
    expect(await as('manager')).toEqual({ audience: 'management', open: false });
    expect(await as('bookkeeper')).toEqual({ audience: 'management', open: false });
  });
  it('receiver and kitchen: only that invoices wait', async () => {
    expect(await as('receiver')).toEqual({ audience: 'floor', open: false });
    expect(await as('chef')).toEqual({ audience: 'floor', open: false });
  });
  it('while reading goes on, only the owner hears about a failed charge', async () => {
    await ownerDb.update(subscriptions).set({ status: 'past_due' }).where(eq(subscriptions.billingAccountId, endedAccount));
    expect(await as('owner')).toEqual({ audience: 'owner', open: true, reason: 'payment_failed', since: null, until: null });
    for (const role of ['manager', 'bookkeeper', 'receiver', 'chef'] as const) expect(await as(role), role).toBeNull();
  });
});

describe('the chain screens of a plan with one branch', () => {
  const setPlan = (planKey: 'chain' | 'pro', status: 'active' | 'canceled') =>
    attachSubscription(ownerDb, ended.restaurantId, { planKey, status });

  it('an ended chain plan still sees them, and adds no branch', async () => {
    const account = await setPlan('chain', 'active');
    await ownerDb.update(billingAccounts).set({ ownerUserId: ended.ownerUserId }).where(eq(billingAccounts.id, account));
    // While it runs the payer may add a branch, so the refusal below is the ended plan's.
    expect(await caller(ended).chain.branches()).toMatchObject({ chainEnabled: true, canAddBranch: true });

    await ownerDb.update(subscriptions).set({ status: 'canceled' }).where(eq(subscriptions.billingAccountId, account));
    expect(await caller(ended).chain.branches()).toMatchObject({ chainEnabled: true, canAddBranch: false });
    await expect(caller(ended).chain.overview()).resolves.toBeDefined();
    await expect(caller(ended).chain.addBranch({ name: 'סניף חדש' })).rejects.toMatchObject({ message: 'ENTITLEMENT_REQUIRED:chain' });
  });

  it.each(['active', 'canceled'] as const)('a %s plan that never was a chain opens nothing', async (status) => {
    await setPlan('pro', status);
    expect(await caller(ended).chain.branches()).toMatchObject({ chainEnabled: false, canAddBranch: false });
    await expect(caller(ended).chain.overview()).rejects.toMatchObject({ message: 'ENTITLEMENT_REQUIRED:chain' });
  });
});
