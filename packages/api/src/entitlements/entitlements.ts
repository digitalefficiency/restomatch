import {
  and,
  eq,
  PLAN_SEED,
  plans,
  restaurants,
  sql,
  subscriptions,
  usageCounters,
  type Database,
  type FeatureKey,
  type PlanLimits,
  type UserRole,
} from '@restomatch/db';

export type UsageMetric = 'ocr_scans' | 'whatsapp_sends';

/**
 * Days after a trial ends in which new invoices are still read.
 * RECOMMENDATION, waiting for the owner (docs/billing/PROVIDERS.md, 7.2). A failed
 * charge gets the same days once the subscription records when it failed.
 */
export const GRACE_DAYS = 14;
const DAY_MS = 86_400_000;

/** May this account start NEW paid work (read a new invoice, send WhatsApp), and if not, why. */
export interface NewWorkState {
  open: boolean;
  /** What happened to the subscription; null = nothing to tell. Can be set while still open. */
  reason: 'trial_ended' | 'payment_failed' | 'canceled' | null;
  /** When it happened. null = not on record, never a guess. */
  since: Date | null;
  /** While open: when new work stops. null = no known date. */
  until: Date | null;
}

const NOTHING_TO_TELL: NewWorkState = { open: true, reason: null, since: null, until: null };

/**
 * The one rule for new paid work. It closes only on a date or a status that is on record:
 * `past_due` carries no start (updated_at moves with every admin edit, audit rows are not
 * written by every writer), so it stays open until a column says when the charge failed.
 */
export function newWorkOf(
  sub: {
    status: 'trialing' | 'active' | 'past_due' | 'canceled';
    trialEndsAt: Date | null;
    currentPeriodEnd: Date | null;
  },
  now: Date = new Date(),
): NewWorkState {
  switch (sub.status) {
    case 'active':
      return NOTHING_TO_TELL;
    case 'trialing': {
      if (!sub.trialEndsAt || sub.trialEndsAt > now) return NOTHING_TO_TELL;
      const until = new Date(sub.trialEndsAt.getTime() + GRACE_DAYS * DAY_MS);
      const open = now < until;
      return { open, reason: 'trial_ended', since: sub.trialEndsAt, until: open ? until : null };
    }
    case 'past_due':
      return { open: true, reason: 'payment_failed', since: null, until: null };
    case 'canceled': {
      const end = sub.currentPeriodEnd;
      return end && end > now
        ? { open: true, reason: 'canceled', since: null, until: end }
        : { open: false, reason: 'canceled', since: end, until: null };
    }
  }
}

/** What one role may be told about it. `floor` = receiver and kitchen: no reason, no date, no debt. */
export type NewWorkNotice =
  | ({ audience: 'owner' } & NewWorkState)
  | { audience: 'management' | 'floor'; open: false };

/** null = nothing to tell this role. Trimmed on the server, so a reason never reaches another role. */
export function newWorkNotice(state: NewWorkState, role: UserRole): NewWorkNotice | null {
  if (role === 'owner') return state.reason ? { audience: 'owner', ...state } : null;
  if (state.open) return null;
  return { audience: role === 'receiver' || role === 'chef' ? 'floor' : 'management', open: false };
}

export interface Entitlements {
  billingAccountId: string | null;
  planKey: 'trial' | 'basic' | 'pro' | 'chain';
  status: 'trialing' | 'active' | 'past_due' | 'canceled' | 'none';
  /**
   * May NEW paid work start (= newWork.open). Never a reason to hide or refuse what the
   * restaurant already has: for that, `features` alone decides.
   */
  active: boolean;
  newWork: NewWorkState;
  limits: PlanLimits;
  /** What the plan includes, in every state: an ended plan keeps these and gains none. */
  features: FeatureKey[];
}

/** Features whose use IS new paid work: they also stop when new work stops. */
const NEW_WORK_FEATURES: ReadonlySet<FeatureKey> = new Set(['whatsapp_alerts']);

/** Is a plan feature open now? Reading and taking out never depend on the subscription's state. */
export function featureOpen(ent: Pick<Entitlements, 'active' | 'features'>, feature: FeatureKey): boolean {
  return ent.features.includes(feature) && (ent.active || !NEW_WORK_FEATURES.has(feature));
}

/** YYYY-MM bucket for usage counters. */
export function usagePeriod(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function mergeLimits(base: PlanLimits, override?: Partial<PlanLimits>): PlanLimits {
  if (!override) return base;
  return {
    invoicesPerMonth: override.invoicesPerMonth ?? base.invoicesPerMonth,
    restaurants: override.restaurants ?? base.restaurants,
    seatsPerRestaurant: override.seatsPerRestaurant ?? base.seatsPerRestaurant,
  };
}

/**
 * Resolve the effective entitlements for a restaurant.
 *
 * No billing account / no subscription ⇒ implicit TRIAL (Pro features, low
 * volume) so a restaurant is usable from the first login; admin assigns a paid
 * plan later. The subscription's state decides only `active` (new paid work, see
 * newWorkOf); the plan's limits and features are returned as they are.
 */
export async function getEntitlements(
  db: Database,
  restaurantId: string,
  now: Date = new Date(),
): Promise<Entitlements> {
  const [r] = await db
    .select({ billingAccountId: restaurants.billingAccountId })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  const billingAccountId = r?.billingAccountId ?? null;
  if (!billingAccountId) return implicitTrial(null);

  const [sub] = await db
    .select({
      status: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
      overrides: subscriptions.overrides,
      planKey: plans.key,
      planLimits: plans.limits,
      planFeatures: plans.features,
    })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(eq(subscriptions.billingAccountId, billingAccountId))
    .limit(1);

  if (!sub) return implicitTrial(billingAccountId);

  const newWork = newWorkOf(sub, now);
  return {
    billingAccountId,
    planKey: sub.planKey,
    status: newWork.reason === 'trial_ended' ? 'past_due' : sub.status,
    active: newWork.open,
    newWork,
    limits: mergeLimits(sub.planLimits, sub.overrides?.limits),
    features: sub.overrides?.features ?? sub.planFeatures,
  };
}

function implicitTrial(billingAccountId: string | null): Entitlements {
  const seed = PLAN_SEED.trial;
  return {
    billingAccountId,
    planKey: 'trial',
    status: 'trialing',
    active: true,
    newWork: NOTHING_TO_TELL,
    limits: seed.limits,
    features: seed.features,
  };
}

export interface QuotaState {
  /** false when the restaurant has no billing account (implicit trial, untracked). */
  metered: boolean;
  used: number;
  limit: number | null;
  remaining: number | null;
  withinLimit: boolean;
}

/** Current usage vs the plan limit for a metric. */
export async function getQuota(
  db: Database,
  restaurantId: string,
  metric: UsageMetric,
  now: Date = new Date(),
): Promise<QuotaState> {
  const ent = await getEntitlements(db, restaurantId, now);
  if (!ent.billingAccountId) {
    return { metered: false, used: 0, limit: null, remaining: null, withinLimit: true };
  }

  const used = await readUsage(db, ent.billingAccountId, metric, now);

  // New work stopped: the plan's number stays true, and nothing is left to use.
  const limit = metricLimit(ent, metric);
  const withinLimit = ent.active && (limit === null || used < limit);
  return {
    metered: true,
    used,
    limit,
    remaining: !ent.active ? 0 : limit === null ? null : Math.max(0, limit - used),
    withinLimit,
  };
}

async function readUsage(
  db: Database,
  billingAccountId: string,
  metric: UsageMetric,
  now: Date,
): Promise<number> {
  const [counter] = await db
    .select({ used: usageCounters.used })
    .from(usageCounters)
    .where(
      and(
        eq(usageCounters.billingAccountId, billingAccountId),
        eq(usageCounters.period, usagePeriod(now)),
        eq(usageCounters.metric, metric),
      ),
    )
    .limit(1);
  return counter?.used ?? 0;
}

function metricLimit(ent: Entitlements, metric: UsageMetric): number | null {
  switch (metric) {
    case 'ocr_scans':
      return ent.limits.invoicesPerMonth;
    case 'whatsapp_sends':
      return null; // gated by the whatsapp_alerts feature, not volume-capped
  }
}

export class QuotaExceededError extends Error {
  constructor(
    message: string,
    readonly metric: UsageMetric,
    readonly limit: number | null,
  ) {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

/**
 * Authoritative OCR metering, called by the worker before processing a scan.
 *
 * Race-safe by construction: the counter is incremented atomically and the
 * scan is allowed iff the NEW value is within the limit. N concurrent calls
 * therefore admit at most `limit` of them — there is no read-then-write window
 * an attacker could exploit to exceed a paid cap. No-op when the restaurant has
 * no billing account (implicit trial, untracked).
 */
export async function meterOcrScan(
  db: Database,
  restaurantId: string,
  now: Date = new Date(),
): Promise<{ metered: boolean; used: number; limit: number | null }> {
  const ent = await getEntitlements(db, restaurantId, now);
  if (!ent.billingAccountId) return { metered: false, used: 0, limit: null };
  if (!ent.active) {
    // Any role may meet this text: no reason, no price, no debt. Limit 0 = subscription.inactive (errors.ts).
    throw new QuotaExceededError('חשבוניות חדשות ממתינות, דברו עם הבעלים', 'ocr_scans', 0);
  }
  const limit = ent.limits.invoicesPerMonth;
  const used = await recordUsage(db, ent.billingAccountId, 'ocr_scans', now);
  if (limit !== null && used > limit) {
    throw new QuotaExceededError(
      `הגעתם למכסת הסריקות החודשית (${limit}). שדרגו כדי להמשיך.`,
      'ocr_scans',
      limit,
    );
  }
  return { metered: true, used, limit };
}

/**
 * Atomically increment a usage counter for the current period and return the
 * new value. Authoritative metering happens at the worker (owner connection),
 * never the client, so it cannot be bypassed by skipping the web pre-check.
 */
export async function recordUsage(
  db: Database,
  billingAccountId: string,
  metric: UsageMetric,
  now: Date = new Date(),
): Promise<number> {
  const [row] = await db
    .insert(usageCounters)
    .values({ billingAccountId, period: usagePeriod(now), metric, used: 1 })
    .onConflictDoUpdate({
      target: [usageCounters.billingAccountId, usageCounters.period, usageCounters.metric],
      set: { used: sql`${usageCounters.used} + 1` },
    })
    .returning({ used: usageCounters.used });
  return row?.used ?? 0;
}
