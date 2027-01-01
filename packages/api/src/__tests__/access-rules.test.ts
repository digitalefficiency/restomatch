/**
 * ACCESS RULES — nothing locks a restaurant out of its own data.
 *
 * Two questions, answered apart: may this restaurant start NEW paid work (read a new
 * invoice, send WhatsApp), and may it see, decide, receive and take out what it has.
 * The table below asks both, in every subscription state, on every plan. Only new
 * paid work may ever stop, and an ended plan opens nothing it never had.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDb,
  discrepancies,
  eq,
  PLAN_SEED,
  plans,
  restaurants,
  subscriptions,
  testDbUrl,
  usageCounters,
  type SubscriptionOverrides,
} from '@restomatch/db';
import { appRouter } from '../index';
import {
  featureOpen,
  getEntitlements,
  getQuota,
  GRACE_DAYS,
  meterOcrScan,
  newWorkOf,
  QuotaExceededError,
} from '../entitlements';
import type { AppContext, Session } from '../context';
import { attachSubscription, resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

const db = createDb(testDbUrl());
const DAY = 86_400_000;
const PLANS = ['trial', 'basic', 'pro', 'chain'] as const;
type Plan = (typeof PLANS)[number];
type Row = { status: 'trialing' | 'active' | 'past_due' | 'canceled'; trialEndsAt?: number; currentPeriodEnd?: number };

/** Every state a subscription row can be in (days from now), and whether new paid work may start. */
const STATES: Array<[name: string, row: Row, newWork: boolean]> = [
  ['trial with no end', { status: 'trialing' }, true],
  ['trial running', { status: 'trialing', trialEndsAt: 5 }, true],
  ['trial ended today', { status: 'trialing', trialEndsAt: -0.01 }, true],
  ['trial ended, last day of grace', { status: 'trialing', trialEndsAt: -(GRACE_DAYS - 0.01) }, true],
  ['trial ended, grace over', { status: 'trialing', trialEndsAt: -(GRACE_DAYS + 0.01) }, false],
  ['trial ended long ago', { status: 'trialing', trialEndsAt: -900 }, false],
  ['active', { status: 'active' }, true],
  // No column says when the charge failed, so nothing closes on a guess.
  ['charge failed', { status: 'past_due' }, true],
  ['canceled, paid period still running', { status: 'canceled', currentPeriodEnd: 5 }, true],
  ['canceled, paid period over', { status: 'canceled', currentPeriodEnd: -5 }, false],
  ['canceled, no period on record', { status: 'canceled' }, false],
];

let T: Tenant;
let accountId: string;

function caller(t: Tenant, role: Session['role'] = 'owner') {
  const ctx: AppContext = { db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } };
  return appRouter.createCaller(ctx);
}

async function put(planKey: Plan, row: Row, overrides: SubscriptionOverrides = {}) {
  const [plan] = await db.select({ id: plans.id }).from(plans).where(eq(plans.key, planKey));
  const at = (days?: number) => (days === undefined ? null : new Date(Date.now() + days * DAY));
  await db
    .update(subscriptions)
    .set({
      planId: plan!.id,
      status: row.status,
      trialEndsAt: at(row.trialEndsAt),
      currentPeriodEnd: at(row.currentPeriodEnd),
      overrides,
    })
    .where(eq(subscriptions.billingAccountId, accountId));
  await db.delete(usageCounters).where(eq(usageCounters.billingAccountId, accountId));
}

beforeAll(async () => {
  await resetDb(db);
  await seedPlans(db);
  T = await seedTenant(db, 'AccessRules');
  accountId = await attachSubscription(db, T.restaurantId, { planKey: 'pro' });
  await db
    .update(restaurants)
    .set({ settings: { features: { integrations: true } } as never })
    .where(eq(restaurants.id, T.restaurantId));
});
afterAll(async () => {
  await resetDb(db);
});

const PERIOD = { from: '2026-01-01', to: '2027-12-31' };
const open = (p: Promise<unknown>) =>
  p.then(
    () => true,
    (e: { code?: string; message?: string }) => {
      // Only a plan refusal counts as "closed"; anything else is a broken test.
      if (e.code === 'FORBIDDEN' && e.message?.startsWith('ENTITLEMENT_REQUIRED:')) return false;
      throw e;
    },
  );

/** What the plan sells as a feature: open exactly when the plan has it, in every state. */
const PLAN_READS = [
  ['accounting_export', 'exports.summary', () => caller(T).exports.summary(PERIOD)],
  ['accounting_export', 'exports.invoicesCsv', () => caller(T, 'bookkeeper').exports.invoicesCsv(PERIOD)],
  ['accounting_export', 'exports.uniform1000', () => caller(T).exports.uniform1000(PERIOD)],
  ['accounting_export', 'integrations.accountingConfig', () => caller(T).integrations.accountingConfig()],
  ['advanced_analytics', 'owner.leaks', () => caller(T).owner.leaks()],
  ['advanced_analytics', 'owner.suppliers', () => caller(T).owner.suppliers()],
] as const;

/** The restaurant's own records: open on every plan, in every state. */
const OWN_DATA: Array<[name: string, run: () => Promise<unknown>]> = [
  // The register: its CSV file is built from these rows.
  ['the invoice register', async () => expect((await caller(T).invoices.list({})).rows.length).toBeGreaterThan(0)],
  ['one invoice with its picture', async () => expect((await caller(T).receiving.getInvoice({ invoiceId: T.invoiceId })).id).toBe(T.invoiceId)],
  ['home numbers', () => caller(T).owner.kpis()],
  ['the decision queue', () => caller(T).approvals.myQueue({})],
  ['personal data export', () => caller(T).dsr.exportMyData()],
  ['receive goods', () => caller(T, 'receiver').receiving.markGrLine({ grLineId: T.grLineId, qtyReceived: 5 })],
  [
    'decide on a gap',
    async () => {
      const [d] = await db
        .insert(discrepancies)
        .values({ matchRunId: T.matchRunId, restaurantId: T.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: '1.00', requiresRole: 'manager', resolutionStatus: 'open' })
        .returning();
      await caller(T, 'manager').approvals.reject({ discrepancyId: d!.id, reason: 'מחיר מוסכם', reasonCode: 'price_agreed' });
    },
  ],
];

describe.each(STATES)('%s', (_name, row, newWork) => {
  describe.each(PLANS)('plan %s', (plan) => {
    beforeAll(() => put(plan, row));

    it(`new paid work is ${newWork ? 'open' : 'stopped'}`, async () => {
      const ent = await getEntitlements(db, T.restaurantId);
      expect(ent.active).toBe(newWork);
      expect(ent.planKey).toBe(plan);
      expect(featureOpen(ent, 'whatsapp_alerts')).toBe(newWork && PLAN_SEED[plan].features.includes('whatsapp_alerts'));
      const limit = PLAN_SEED[plan].limits.invoicesPerMonth;
      expect(await getQuota(db, T.restaurantId, 'ocr_scans')).toMatchObject({
        used: 0,
        limit,
        remaining: newWork ? limit : 0,
        withinLimit: newWork,
      });
      if (newWork) {
        await expect(meterOcrScan(db, T.restaurantId)).resolves.toMatchObject({ metered: true, used: 1, limit });
      } else {
        await expect(meterOcrScan(db, T.restaurantId)).rejects.toBeInstanceOf(QuotaExceededError);
        // A refused read is never counted.
        expect((await getQuota(db, T.restaurantId, 'ocr_scans')).used).toBe(0);
      }
    });

    it('the plan’s own screens and files stay, and nothing the plan never had opens', async () => {
      for (const [feature, name, run] of PLAN_READS) {
        expect(await open(run()), name).toBe(PLAN_SEED[plan].features.includes(feature));
      }
    });

    it('its own records stay open: see, decide, receive, download', async () => {
      for (const [, run] of OWN_DATA) await run();
    });
  });
});

describe('admin overrides keep their meaning after the plan ended', () => {
  const ended: Row = { status: 'canceled' };
  it('a feature added to a basic plan stays', async () => {
    await put('basic', ended, { features: ['accounting_export'] });
    expect(await open(caller(T).exports.summary(PERIOD))).toBe(true);
    expect(await open(caller(T).owner.leaks())).toBe(false);
  });
  it('a feature taken from a pro plan stays closed', async () => {
    await put('pro', ended, { features: [] });
    expect(await open(caller(T).exports.summary(PERIOD))).toBe(false);
  });
});

describe('newWorkOf: what stopped and since when', () => {
  const now = new Date('2027-01-20T10:00:00Z');
  const day = (n: number) => new Date(now.getTime() + n * DAY);
  const none = { trialEndsAt: null, currentPeriodEnd: null };

  it('grace is 14 days, to the millisecond', () => {
    expect(GRACE_DAYS).toBe(14);
    const end = new Date(now.getTime() - 14 * DAY);
    expect(newWorkOf({ ...none, status: 'trialing', trialEndsAt: new Date(end.getTime() + 1) }, now).open).toBe(true);
    expect(newWorkOf({ ...none, status: 'trialing', trialEndsAt: end }, now).open).toBe(false);
  });
  it('a running trial and an active plan have nothing to say', () => {
    const quiet = { open: true, reason: null, since: null, until: null };
    expect(newWorkOf({ ...none, status: 'trialing', trialEndsAt: day(1) }, now)).toEqual(quiet);
    expect(newWorkOf({ ...none, status: 'active' }, now)).toEqual(quiet);
  });
  it('an ended trial knows its end and the last day of reading', () => {
    expect(newWorkOf({ ...none, status: 'trialing', trialEndsAt: day(-2) }, now)).toEqual({
      open: true, reason: 'trial_ended', since: day(-2), until: day(12),
    });
  });
  it('a failed charge has no known date: open, and no date is made up', () => {
    // Dates that exist on the row but do not say when the charge failed change nothing.
    expect(newWorkOf({ status: 'past_due', trialEndsAt: day(-400), currentPeriodEnd: day(-300) }, now)).toEqual({
      open: true, reason: 'payment_failed', since: null, until: null,
    });
  });
  it('a canceled plan runs to the end of its paid period, then stops', () => {
    expect(newWorkOf({ ...none, status: 'canceled', currentPeriodEnd: day(3) }, now)).toEqual({
      open: true, reason: 'canceled', since: null, until: day(3),
    });
    expect(newWorkOf({ ...none, status: 'canceled', currentPeriodEnd: day(-3) }, now)).toEqual({
      open: false, reason: 'canceled', since: day(-3), until: null,
    });
    expect(newWorkOf({ ...none, status: 'canceled' }, now)).toEqual({ open: false, reason: 'canceled', since: null, until: null });
  });
});

describe('the refusal text', () => {
  it('fits every role: no price, no debt, and what to do', async () => {
    await put('pro', { status: 'canceled' });
    const err = await meterOcrScan(db, T.restaurantId).catch((e: Error) => e);
    expect((err as Error).message).toBe('חשבוניות חדשות ממתינות, דברו עם הבעלים');
  });
  it('a full month names the number and not a blame', async () => {
    await put('pro', { status: 'active' }, { limits: { invoicesPerMonth: 1 } });
    await meterOcrScan(db, T.restaurantId);
    const err = await meterOcrScan(db, T.restaurantId).catch((e: Error) => e);
    expect((err as Error).message).toBe('הגעתם למכסת הסריקות החודשית (1). שדרגו כדי להמשיך.');
  });
});
