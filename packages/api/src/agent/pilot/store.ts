/**
 * What the trial remembers between messages: that a message id was taken, and
 * that a person wrote "עצור". Both live in the existing non-tenant
 * `rate_limit_counters` table (owner connection; the app role has no access),
 * so there is no new table. Keys hold hashes only: a WhatsApp message id
 * contains the phone number in base64, so it is never stored or logged as is.
 */
import { sql, type Database } from '@restomatch/db';
import { sha256Hex, type PilotBinding } from './config';

export interface PilotStore {
  /** Take a message id, once ever. False = taken before. */
  claim(messageId: string): Promise<boolean>;
  muted(b: PilotBinding): Promise<boolean>;
  setMuted(b: PilotBinding, on: boolean): Promise<void>;
}

/** Longer than the 24 h in which a message can be answered, and than Meta's 7 days of redelivery. */
const CLAIM_DAYS = 8;
const MUTE_DAYS = 365;
const muteKey = (b: PilotBinding) => `wa:pilot:mute:${b.restaurantId}:${b.userId}`;

export function pgPilotStore(ownerDb: Database): PilotStore {
  return {
    async claim(messageId) {
      const rows = (await ownerDb.execute(sql`
        insert into rate_limit_counters (key, count, expires_at)
        values (${`wa:pilot:msg:${sha256Hex(messageId)}`}, 1, now() + ${CLAIM_DAYS} * interval '1 day')
        on conflict (key) do nothing returning key`)) as unknown as unknown[];
      return rows.length === 1;
    },
    async muted(b) {
      const rows = (await ownerDb.execute(
        sql`select 1 from rate_limit_counters where key = ${muteKey(b)} and expires_at > now()`,
      )) as unknown as unknown[];
      return rows.length > 0;
    },
    async setMuted(b, on) {
      if (!on) {
        await ownerDb.execute(sql`delete from rate_limit_counters where key = ${muteKey(b)}`);
        return;
      }
      await ownerDb.execute(sql`
        insert into rate_limit_counters (key, count, expires_at)
        values (${muteKey(b)}, 1, now() + ${MUTE_DAYS} * interval '1 day')
        on conflict (key) do update set expires_at = excluded.expires_at`);
    },
  };
}
