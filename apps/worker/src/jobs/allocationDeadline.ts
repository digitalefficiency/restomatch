/**
 * allocation-deadline — VAT invoices with no allocation number whose date is close, 08:15 IL
 * (AU-12 sends what AU-08's `allocationDeadlineItems` lists; A13).
 *
 * Nothing enqueues this queue until cron.ts gets its slot (a human change), and the option
 * `allocationCountdown` is off by default. One message per person per day, with the invoices that
 * reached a new step of the countdown; an invoice is listed once per step to each person.
 */
import {
  allocationBrief,
  allocationDeadlineItems,
  briefOptionOn,
  briefPayload,
  featureEnabled,
  heldRolesOf,
  holderOf,
  notify,
  resolveAudience,
} from '@restomatch/api';
import { and, eq, notificationsOutbox, restaurants, sql, type Database } from '@restomatch/db';
import { jobDb } from '../db';
import { appBaseUrl, ilDateKey } from '../lib/notifyHelpers';
import { makeWorker, type WorkerJob } from '../queue';

export interface AllocationDeadlineJob {
  /** When omitted, runs for ALL restaurants. */
  restaurantId?: string;
  /** Optional override for "now" (tests). */
  forDate?: string;
}

export function startAllocationDeadlineWorker() {
  return makeWorker<AllocationDeadlineJob>('allocation-deadline', processAllocationDeadline);
}

/** The steps (`AllocationDeadlineItem.dedupeKey`) this person was already told about. */
async function toldSteps(db: Database, restaurantId: string, userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ steps: sql<string[] | null>`${notificationsOutbox.payload}->'steps'` })
    .from(notificationsOutbox)
    .where(
      and(
        eq(notificationsOutbox.restaurantId, restaurantId),
        sql`${notificationsOutbox.dedupeKey} like 'au:A13:%'`,
        sql`${notificationsOutbox.payload}->>'userId' = ${userId}`,
      ),
    );
  return new Set(rows.flatMap((r) => r.steps ?? []));
}

export async function processAllocationDeadline(job: WorkerJob<AllocationDeadlineJob>) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = jobDb(url);
  const now = job.data.forDate ? new Date(job.data.forDate) : new Date();
  const ilDate = ilDateKey(now);
  const rows = job.data.restaurantId
    ? await db.select().from(restaurants).where(eq(restaurants.id, job.data.restaurantId))
    : await db.select().from(restaurants);

  let sent = 0;
  const failed: unknown[] = [];
  for (const restaurant of rows) {
    const rid = restaurant.id;
    try {
      if (!featureEnabled(restaurant.settings, 'vatAtRisk') || !briefOptionOn(restaurant.settings, 'allocationCountdown')) {
        console.log(`[allocation-deadline] restaurant=${rid} skipped: option off`);
        continue;
      }
      const items = await allocationDeadlineItems(db, rid, now, { withMoney: true });
      if (items.length === 0) continue;
      // The bookkeeper's work; the owner's in a restaurant without one.
      const people = await resolveAudience(db, rid, { roles: [holderOf('bookkeeper', await heldRolesOf(db, rid))] });
      for (const person of people) {
        const told = await toldSteps(db, rid, person.userId);
        const fresh = items.filter((i) => !told.has(i.dedupeKey));
        const m = allocationBrief({ restaurantId: rid, baseUrl: appBaseUrl(), locale: person.locale, ilDate, items: fresh });
        if (!m) continue;
        const res = await notify(db, {
          restaurantId: rid,
          event: `au:A13:${ilDate}`,
          audience: { userIds: [person.userId] },
          template: 'brief:A13',
          entity: { type: 'restaurant', id: rid },
          channels: ['email'],
          now,
          payload: { ...briefPayload(m), steps: fresh.map((i) => i.dedupeKey) },
          render: () => ({ subject: m.subject, body: m.text, html: m.html }),
        });
        sent += res.enqueued;
        if (res.failed > 0) throw new Error(`${res.failed} messages could not be queued`);
      }
    } catch (err) {
      console.error(`[allocation-deadline] restaurant=${rid} failed`, err);
      failed.push(err);
    }
  }
  console.log(`[allocation-deadline] date=${ilDate} restaurants=${rows.length} sent=${sent} failed=${failed.length}`);
  if (failed.length > 0) throw new AggregateError(failed, `allocation-deadline: ${failed.length} restaurants failed`);
  return { date: ilDate, sent };
}
