/**
 * weekly-digest — the bookkeeper's week, Sunday 08:00 IL (AU-12, A17w).
 *
 * Nothing enqueues this queue until cron.ts gets its slot (a human change). Until then the Sunday
 * 19:00 run of endOfDayReport.ts sends the same message in place of the bookkeeper's evening one.
 * Both use one key per person per week (`weeklyEvent`), so once this slot is live the 19:00 run
 * sees the week was sent and sends the ordinary evening message. Reminders ride 19:00 only.
 */
import {
  briefOptionOn,
  briefPayload,
  notify,
  resolveAudience,
  weeklyData,
  weeklyDigest,
  weekStartOf,
  WEEKLY_ROLES,
} from '@restomatch/api';
import { eq, restaurants } from '@restomatch/db';
import { jobDb } from '../db';
import { appBaseUrl, ilDateKey } from '../lib/notifyHelpers';
import { makeWorker, type WorkerJob } from '../queue';
import { weeklyEvent } from './endOfDayReport';

export interface WeeklyDigestJob {
  /** When omitted, runs for ALL restaurants. */
  restaurantId?: string;
  /** Optional override for "now" (tests). */
  forDate?: string;
}

export function startWeeklyDigestWorker() {
  return makeWorker<WeeklyDigestJob>('weekly-digest', processWeeklyDigest);
}

export async function processWeeklyDigest(job: WorkerJob<WeeklyDigestJob>) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = jobDb(url);
  const now = job.data.forDate ? new Date(job.data.forDate) : new Date();
  const weekStart = weekStartOf(ilDateKey(now));
  const rows = job.data.restaurantId
    ? await db.select().from(restaurants).where(eq(restaurants.id, job.data.restaurantId))
    : await db.select().from(restaurants);

  let sent = 0;
  const failed: unknown[] = [];
  for (const restaurant of rows) {
    try {
      if (!briefOptionOn(restaurant.settings, 'weeklyDigest')) {
        console.log(`[weekly-digest] restaurant=${restaurant.id} skipped: option off`);
        continue;
      }
      const people = await resolveAudience(db, restaurant.id, { roles: [...WEEKLY_ROLES] });
      const reader = people[0];
      if (!reader) continue;
      const session = { userId: reader.userId, restaurantId: restaurant.id, role: reader.role };
      const data = await weeklyData(db, { session, settings: restaurant.settings, now, weekStart });
      const res = await notify(db, {
        restaurantId: restaurant.id,
        event: weeklyEvent(weekStart),
        audience: { roles: [...WEEKLY_ROLES] },
        template: 'brief:A17w',
        entity: { type: 'restaurant', id: restaurant.id },
        channels: ['email'],
        now,
        payload: briefPayload({ automationId: 'A17w' }),
        render: ({ locale }) => {
          const m = weeklyDigest(data, { restaurantId: restaurant.id, baseUrl: appBaseUrl(), locale });
          return m && { subject: m.subject, body: m.text, html: m.html };
        },
      });
      sent += res.enqueued;
      if (res.failed > 0) throw new Error(`${res.failed} messages could not be queued`);
    } catch (err) {
      console.error(`[weekly-digest] restaurant=${restaurant.id} failed`, err);
      failed.push(err);
    }
  }
  console.log(`[weekly-digest] week=${weekStart} restaurants=${rows.length} sent=${sent} failed=${failed.length}`);
  if (failed.length > 0) throw new AggregateError(failed, `weekly-digest: ${failed.length} restaurants failed`);
  return { weekStart, sent };
}
