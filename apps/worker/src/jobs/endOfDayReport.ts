/**
 * end-of-day-report — the 19:00 IL message, ONE per person by role (AU-12).
 *
 * Owner, manager and bookkeeper each get what waits for THEM (`eveningBrief`), through
 * notify(): verified addresses, quiet hours, Shabbat, at most 6 a day. Two sections ride it:
 * the gaps nobody decided for 24 hours, to whoever holds them, and the owner's notice of what
 * waits 48 hours and with whom (`briefs/waiting.ts`; each gap once per level). On a Sunday the
 * bookkeeper's message is the week's summary, until cron.ts has its Sunday 08:00 slot. Friday's
 * evening is told with Saturday's (`eveningDays`): Shabbat holds both until the same minute.
 *
 * It reads gaps and never changes one. The one thing it records is that a reminder was sent, in
 * the same transaction as the message that carries it. Delivery happens through outbox-dispatch.
 */
import {
  briefOptionOn,
  briefPayload,
  dueWaiting,
  eveningBrief,
  eveningDays,
  eveningFacts,
  eveningInputFor,
  EVENING_ROLES,
  notify,
  notifyDedupeKey,
  recordTold,
  resolveAudience,
  waitingGaps,
  waitingSections,
  weeklyData,
  weeklyDigest,
  weeklyEvening,
  weekStartOf,
  type BriefMessage,
  type EveningRole,
  type WeeklyData,
} from '@restomatch/api';
import { and, eq, notificationsOutbox, or, restaurants, sql, type Database } from '@restomatch/db';
import { makeWorker, type WorkerJob } from '../queue';
import { appBaseUrl, ilDateKey, startOfIlDay } from '../lib/notifyHelpers';
import { jobDb } from '../db';

export interface EndOfDayReportJob {
  /** When omitted, runs for ALL restaurants. */
  restaurantId?: string;
  /** Optional override for "today" (tests). */
  forDate?: string;
}

export { endOfDayFigures } from '@restomatch/api';

export function startEndOfDayReportWorker() {
  return makeWorker<EndOfDayReportJob>('end-of-day-report', processEndOfDayReport);
}

/** Before this Israel hour a run is a CATCH-UP of the previous evening's 19:00 slot. */
export const EOD_CATCHUP_BEFORE_HOUR = 6;

/**
 * The Israel day an end-of-day report is ABOUT. A 19:00 run reports its own day; a
 * catch-up that runs after Israel midnight (the serverless runner's window tail,
 * 00:00–06:00 IL) reports the day the slot belonged to — never the new day, which
 * would show "nothing caught today" and take the next evening's dedupe key.
 */
export function eodReportDay(now: Date): { startOfDay: Date; endOfDay: Date; dayKey: string } {
  let start = startOfIlDay(now);
  const ilHour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hourCycle: 'h23' }).format(now),
  );
  if (ilHour < EOD_CATCHUP_BEFORE_HOUR) start = startOfIlDay(new Date(start.getTime() - 1));
  // +36 h always lands in the next IL day (days are 23–25 h around DST).
  const endOfDay = startOfIlDay(new Date(start.getTime() + 36 * 3600_000));
  // Midday of the report day: its Israel date, whatever the DST offset.
  return { startOfDay: start, endOfDay, dayKey: ilDateKey(new Date(start.getTime() + 12 * 3600_000)) };
}

/**
 * `eod-report:v2:<rid>:<IL report day>:<email>` — the key of the restaurant-wide mail this job sent
 * before AU-12. Nothing writes it any more; it is read so that on the day of the change nobody who
 * already got that mail gets a second one. Delete with `legacyEodKey` once AU-12 has run a full day.
 */
export function eodDedupeKey(restaurantId: string, dayKey: string, email: string): string {
  return `eod-report:v2:${restaurantId}:${dayKey}:${email}`;
}

/**
 * DEPLOY-DAY GUARD (one-time; delete once the fix has been deployed a full day).
 * The dedupe key used to carry the UTC date of Israel midnight (always the PREVIOUS
 * Israel date); it now carries the Israel report day. A same-day re-run after the
 * deploy would get a new key and send twice, so a recipient who already has the
 * old-format row for this report day is skipped.
 */
export function legacyEodKey(restaurantId: string, startOfReportDay: Date, email: string): string {
  return `eod-report:${restaurantId}:${startOfReportDay.toISOString().slice(0, 10)}:${email}`;
}

/** The notify() event of a person's evening message: one per Israel report day. */
export const eveningEvent = (dayKey: string) => `au:A7:${dayKey}`;
/** The notify() event of the bookkeeper's week: one per week, whichever slot sends it. */
export const weeklyEvent = (weekStart: string) => `au:A17w:${weekStart}`;

/** People of this restaurant who already got the old restaurant-wide mail of this report day. */
async function gotOldMail(db: Database, restaurantId: string, start: Date, dayKey: string): Promise<Set<string>> {
  const rows = await db
    .select({ target: notificationsOutbox.target })
    .from(notificationsOutbox)
    .where(
      and(
        eq(notificationsOutbox.restaurantId, restaurantId),
        or(
          sql`${notificationsOutbox.dedupeKey} like ${`${eodDedupeKey(restaurantId, dayKey, '')}%`}`,
          sql`${notificationsOutbox.dedupeKey} like ${`${legacyEodKey(restaurantId, start, '')}%`}`,
        ),
      ),
    );
  return new Set(rows.map((r) => r.target.toLowerCase()));
}

/** The message already queued under this key, with the slot that queued it. */
async function queuedAs(db: Database, key: string): Promise<{ slot: string | null } | null> {
  const [row] = await db
    .select({ slot: sql<string | null>`${notificationsOutbox.payload}->>'slot'` })
    .from(notificationsOutbox)
    .where(eq(notificationsOutbox.dedupeKey, key))
    .limit(1);
  return row ?? null;
}

/** Marks a week sent by THIS job: it was that person's evening message, so no other one follows it. */
const EVENING_SLOT = '19:00';

type Restaurant = typeof restaurants.$inferSelect;
interface Report {
  now: Date;
  start: Date;
  end: Date;
  dayKey: string;
  /** How many days it tells (`eveningDays`), and where the first of them begins. */
  days: number;
  since: Date;
}

/** One restaurant's evening: every message and every reminder record, or none of them. */
async function reportRestaurant(db: Database, restaurant: Restaurant, day: Report): Promise<{ sent: number; told: number }> {
  const rid = restaurant.id;
  const on = {
    evening: briefOptionOn(restaurant.settings, 'eveningDigest'),
    reminders: briefOptionOn(restaurant.settings, 'slaNudge'),
    weekly: briefOptionOn(restaurant.settings, 'weeklyDigest'),
  };
  for (const [key, isOn] of Object.entries(on)) {
    if (!isOn) console.log(`[end-of-day-report] restaurant=${rid} ${key} skipped: option off`);
  }
  const weekStart = weekStartOf(day.dayKey);
  const isSunday = weekStart === day.dayKey;
  if (!on.evening && !on.reminders && !(on.weekly && isSunday)) return { sent: 0, told: 0 };

  const old = await gotOldMail(db, rid, day.start, day.dayKey);
  const people = (await resolveAudience(db, rid, { roles: [...EVENING_ROLES] })).filter((p) => {
    const email = p.addresses.find((a) => a.channel === 'email');
    return email && !old.has(email.value.toLowerCase());
  });
  if (people.length === 0) return { sent: 0, told: 0 };
  // The pay run is read as one of them: its rows are the same for every finance role.
  const reader = people.find((p) => p.role === 'owner') ?? people[0]!;
  const session = { userId: reader.userId, restaurantId: rid, role: reader.role };

  const facts = on.evening
    ? await eveningFacts(db, { session, settings: restaurant.settings, now: day.now, day: { start: day.since, end: day.end } })
    : null;
  const due = dueWaiting(on.reminders ? await waitingGaps(db, rid, day.now) : []);
  let week: WeeklyData | null = null;

  return db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    let sent = 0;
    const reached = new Set<EveningRole>();
    for (const person of people) {
      const role = person.role as EveningRole;
      const ctx = { restaurantId: rid, baseUrl: appBaseUrl(), locale: person.locale };
      const sections = waitingSections(ctx, role, due);
      const evening = { ...(facts ? eveningInputFor(facts, role) : { role }), ...ctx, ilDate: day.dayKey, days: day.days, sections };

      let message: BriefMessage | null = null;
      let event = eveningEvent(day.dayKey);
      const sentWeek =
        role === 'bookkeeper' && isSunday
          ? await queuedAs(tx, notifyDedupeKey(weeklyEvent(weekStart), rid, rid, person.userId, 'email'))
          : null;
      // A retry or a catch-up after midnight: the week was this evening's message already.
      if (sentWeek?.slot === EVENING_SLOT) continue;
      if (
        role === 'bookkeeper' &&
        on.weekly &&
        isSunday &&
        !sentWeek &&
        !(await queuedAs(tx, notifyDedupeKey(event, rid, rid, person.userId, 'email')))
      ) {
        week ??= await weeklyData(tx, { session, settings: restaurant.settings, now: day.now, weekStart });
        message = weeklyDigest(week, { ...ctx, evening: weeklyEvening(evening) });
        if (message) event = weeklyEvent(weekStart);
      }
      message ??= eveningBrief(evening);
      if (!message) continue;
      const { subject, text, html, automationId } = message;
      const res = await notify(tx, {
        restaurantId: rid,
        event,
        audience: { userIds: [person.userId] },
        template: `brief:${automationId}`,
        entity: { type: 'restaurant', id: rid },
        channels: ['email'],
        now: day.now,
        payload: { ...briefPayload({ automationId }), slot: EVENING_SLOT },
        render: () => ({ subject, body: text, html }),
      });
      if (res.failed > 0) throw new Error(`[end-of-day-report] restaurant=${rid} could not queue a message`);
      sent += res.enqueued;
      if (res.enqueued > 0) reached.add(role);
    }
    // Told = it is in a message that was queued now. Nobody reachable: it stays due for tomorrow.
    const reminded = due.remind.filter((g) => reached.has(g.holder));
    const noticed = reached.has('owner') ? due.notice : [];
    await recordTold(tx, rid, reminded, 24);
    await recordTold(tx, rid, noticed, 48);
    return { sent, told: reminded.length + noticed.length };
  });
}

/** The end-of-day-report job: run by the worker loop (above) and by the serverless runner (handlers.ts). */
export async function processEndOfDayReport(job: WorkerJob<EndOfDayReportJob>) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = jobDb(url);

  const now = job.data.forDate ? new Date(job.data.forDate) : new Date();
  const { startOfDay: start, endOfDay: end, dayKey } = eodReportDay(now);
  const days = eveningDays(dayKey);
  if (days === 0) {
    console.log(`[end-of-day-report] date=${dayKey} held by Shabbat: the next evening tells it`);
    return { date: dayKey, sent: 0, skipped: 0 };
  }
  let since = start;
  for (let i = 1; i < days; i += 1) since = startOfIlDay(new Date(since.getTime() - 1));

  const restaurantRows = job.data.restaurantId
    ? await db.select().from(restaurants).where(eq(restaurants.id, job.data.restaurantId))
    : await db.select().from(restaurants);

  let sent = 0;
  let skipped = 0;
  let told = 0;
  const failed: unknown[] = [];
  for (const restaurant of restaurantRows) {
    try {
      const r = await reportRestaurant(db, restaurant, { now, start, end, dayKey, days, since });
      sent += r.sent;
      told += r.told;
      if (r.sent === 0) skipped += 1;
    } catch (err) {
      // One restaurant never costs the others their evening; the retry is safe (dedupe keys).
      console.error(`[end-of-day-report] restaurant=${restaurant.id} failed`, err);
      failed.push(err);
    }
  }

  console.log(
    `[end-of-day-report] date=${dayKey} restaurants=${restaurantRows.length} sent=${sent} skipped=${skipped} told=${told} failed=${failed.length}`,
  );
  if (failed.length > 0) throw new AggregateError(failed, `end-of-day-report: ${failed.length} restaurants failed`);
  return { date: dayKey, sent, skipped };
}
