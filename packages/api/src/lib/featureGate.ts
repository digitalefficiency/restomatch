import { eq, restaurants, type Database } from '@restomatch/db';
import { appError } from '../errors';
import { featureEnabled, type FeatureKey } from './features';
import { oncePerTx } from './perTx';

/** `restaurants.settings`, null when the restaurant is not visible. Read once per request (`perTx.ts`). */
export function restaurantSettings(db: Database, restaurantId: string) {
  return oncePerTx(db, `settings ${restaurantId}`, async () => {
    const [row] = await db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
    return row?.settings ?? null;
  });
}

/** True when a wave-1 feature flag is on for this restaurant (reads restaurants.settings). */
export async function isFeatureOn(db: Database, restaurantId: string, key: FeatureKey): Promise<boolean> {
  return featureEnabled(await restaurantSettings(db, restaurantId), key);
}

/**
 * Throw FORBIDDEN (appCode FEATURE_DISABLED) unless `key` is on for the
 * restaurant. Call at the top of every procedure of a flag-gated feature; runs
 * inside the member RLS transaction (the restaurant row is GUC-visible).
 */
export async function assertFeature(db: Database, restaurantId: string, key: FeatureKey): Promise<void> {
  if (!(await isFeatureOn(db, restaurantId, key))) {
    throw appError('FORBIDDEN', 'FEATURE_DISABLED', `התכונה "${key}" אינה פעילה למסעדה זו`, { feature: key });
  }
}

/**
 * Throw FORBIDDEN / appCode FEATURE_DISABLED unless the flag is on
 * (MASTER-PLAN §1.3: a disabled feature's procedures are refused).
 */
export async function assertFeatureOn(db: Database, restaurantId: string, key: FeatureKey): Promise<void> {
  if (!(await isFeatureOn(db, restaurantId, key))) {
    throw appError('FORBIDDEN', 'FEATURE_DISABLED', `התכונה ${key} אינה פעילה במסעדה זו`, { feature: key });
  }
}
