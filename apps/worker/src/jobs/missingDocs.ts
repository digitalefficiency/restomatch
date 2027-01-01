/**
 * missing-docs — what is missing for last month, on the 8th at 08:00 IL (AU-18, A23).
 *
 * Nothing enqueues this queue until cron.ts gets its slot (a human change), and the option
 * `missingDocsReport` is off without a switch until then. The button "שלחו לי את הדוח" on the page
 * works before that. Both use one key per person per month (`missingDocsEvent`).
 *
 * To the restaurant's bookkeepers, or to its owner when no bookkeeper can be reached. Never to a
 * supplier. It reads; the only rows it writes are the message and, for a month with nothing
 * missing, one audit row that says it ran.
 */
import {
  automationOption,
  missingDocsReport,
  previousMonth,
  providerConfigured,
  queueMissingDocs,
  recordMissingDocsRun,
  resolveAudience,
} from '@restomatch/api';
import { eq, restaurants, type Database } from '@restomatch/db';
import { jobDb } from '../db';
import { appBaseUrl } from '../lib/notifyHelpers';
import { makeWorker, type WorkerJob } from '../queue';

export interface MissingDocsJob {
  /** When omitted, runs for ALL restaurants. */
  restaurantId?: string;
  /** Optional override for "now" (tests). */
  forDate?: string;
}

export function startMissingDocsWorker() {
  return makeWorker<MissingDocsJob>('missing-docs', processMissingDocs);
}

export async function processMissingDocs(job: WorkerJob<MissingDocsJob>) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = jobDb(url);
  const now = job.data.forDate ? new Date(job.data.forDate) : new Date();
  const rows = job.data.restaurantId
    ? await db.select().from(restaurants).where(eq(restaurants.id, job.data.restaurantId))
    : await db.select().from(restaurants);

  let sent = 0;
  let clean = 0;
  const failed: unknown[] = [];
  for (const restaurant of rows) {
    try {
      if (!automationOption(restaurant.settings, 'missingDocsReport')) {
        console.log(`[missing-docs] restaurant=${restaurant.id} skipped: option off`);
        continue;
      }
      const month = previousMonth(now, restaurant.timezone ?? 'Asia/Jerusalem');
      const report = await missingDocsReport(db, restaurant.id, month, now);
      if (report.openItems === 0) {
        clean += 1;
        await recordMissingDocsRun(db, restaurant.id, { month, openItems: 0, people: 0 });
        continue;
      }
      // A queued row would be parked and still use up the month's one message per person.
      if (!providerConfigured('email')) {
        console.warn(`[missing-docs] restaurant=${restaurant.id} skipped: no e-mail provider`);
        continue;
      }
      const userIds = await readers(db, restaurant.id);
      if (userIds.length === 0) {
        console.warn(`[missing-docs] restaurant=${restaurant.id} has nobody to send to`);
        continue;
      }
      const res = await queueMissingDocs(db, { restaurantId: restaurant.id, report, audience: { userIds }, baseUrl: appBaseUrl(), now });
      sent += res.enqueued;
      if (res.enqueued > 0) {
        await recordMissingDocsRun(db, restaurant.id, { month, openItems: report.openItems, people: res.enqueued });
      }
      if (res.failed > 0) throw new Error(`${res.failed} messages could not be queued`);
    } catch (err) {
      console.error(`[missing-docs] restaurant=${restaurant.id} failed`, err);
      failed.push(err);
    }
  }
  console.log(`[missing-docs] restaurants=${rows.length} sent=${sent} clean=${clean} failed=${failed.length}`);
  if (failed.length > 0) throw new AggregateError(failed, `missing-docs: ${failed.length} restaurants failed`);
  return { sent, clean };
}

/** Bookkeepers with an e-mail address; else owners with one. */
async function readers(db: Database, restaurantId: string): Promise<string[]> {
  for (const role of ['bookkeeper', 'owner'] as const) {
    const people = await resolveAudience(db, restaurantId, { roles: [role] });
    const reachable = people.filter((p) => p.addresses.some((a) => a.channel === 'email')).map((p) => p.userId);
    if (reachable.length > 0) return reachable;
  }
  return [];
}
