import type { Database } from '@restomatch/db';
import { automationOption, type AutomationOptionKey } from '../automations/options';
import { appError } from '../errors';
import { restaurantSettings } from '../lib/featureGate';

/** AU-10: is this intake option on for the restaurant (the registry default when it was never set)? */
export async function intakeOption(db: Database, restaurantId: string, key: AutomationOptionKey): Promise<boolean> {
  return automationOption(await restaurantSettings(db, restaurantId), key);
}

export async function requireOption(db: Database, restaurantId: string, key: AutomationOptionKey): Promise<void> {
  if (!(await intakeOption(db, restaurantId, key))) {
    throw appError('FORBIDDEN', 'OPTION_OFF', 'האפשרות כבויה עבור המסעדה');
  }
}
