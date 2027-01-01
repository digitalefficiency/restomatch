import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notifyDedupeKey } from '@restomatch/api';
import { testDbUrl } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import { eodDedupeKey, eodReportDay, eveningEvent, legacyEodKey, processEndOfDayReport } from '../jobs/endOfDayReport';
import type { WorkerJob } from '../queue';

/**
 * The end-of-day report labels (and dedupes) the ISRAEL day it reports on. It used
 * to take the UTC date of Israel midnight — always the previous Israel date — so a
 * catch-up after Israel midnight took the NEXT evening's key and that evening's
 * real digest was deduped away for every recipient.
 */
process.env.DATABASE_URL ??= testDbUrl();
process.env.APP_BASE_URL = 'https://app.example.test';

const sql = queueSql(testDbUrl());
const job = <T>(data: T): WorkerJob<T> => ({ id: 'test', name: 'test', data, attemptsMade: 0, opts: { attempts: 1 } });
const TAG = `eod-day-${process.pid}`;
// Wed 11.11.2026 (IST, UTC+2): 19:00 IL = 17:00Z; the 00:30 IL catch-up = 22:30Z.
const WED_1900 = '2026-11-11T17:00:00Z';
const THU_0030 = '2026-11-11T22:30:00Z';
const THU_1900 = '2026-11-12T17:00:00Z';
const FRI_1900 = '2026-11-13T17:00:00Z';
const SAT_0030 = '2026-11-13T22:30:00Z';
const SAT_1900 = '2026-11-14T17:00:00Z';
const SUN_1900 = '2026-11-15T17:00:00Z';

describe('eodReportDay', () => {
  it.each([
    [WED_1900, '2026-11-11'], // the 19:00 slot reports its own day
    [THU_0030, '2026-11-11'], // a catch-up after midnight reports the slot's day, not Thursday
    ['2026-11-12T03:59:00Z', '2026-11-11'], // 05:59 IL, still the catch-up window
    ['2026-11-12T04:00:00Z', '2026-11-12'], // 06:00 IL, a new day
    ['2026-10-25T17:00:00Z', '2026-10-25'], // the DST-change day (IDT → IST at 02:00)
  ])('%s → %s', (iso, day) => {
    expect(eodReportDay(new Date(iso)).dayKey).toBe(day);
  });

  it('the window is the whole report day in Israel time', () => {
    const w = eodReportDay(new Date(THU_0030));
    expect(w.startOfDay.toISOString()).toBe('2026-11-10T22:00:00.000Z');
    expect(w.endOfDay.toISOString()).toBe('2026-11-11T22:00:00.000Z');
  });
});

describe('end-of-day report dedupe on the Israel day (DB)', () => {
  let rid = '';
  let uid = '';
  const email = `${TAG}-owner@example.test`;

  const keyOf = (day: string) => notifyDedupeKey(eveningEvent(day), rid, rid, uid, 'email');

  async function outbox() {
    return sql<{ dedupe_key: string }[]>`
      select dedupe_key from notifications_outbox where restaurant_id = ${rid} order by created_at`;
  }

  beforeAll(async () => {
    const [r] = await sql<{ id: string }[]>`insert into restaurants (name) values (${TAG}) returning id`;
    rid = r!.id;
    const [u] = await sql<{ id: string }[]>`insert into users (email, name) values (${email}, 'owner') returning id`;
    uid = u!.id;
    await sql`insert into memberships (user_id, restaurant_id, role) values (${uid}, ${rid}, 'owner')`;
    // On a matched invoice, so the open finding carries claimable ₪ (an open credit):
    // a finding with no ₪ makes a quiet day once nothing is caught (Train C r6).
    const [inv] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, total_incl_vat, status, source)
      values (${rid}, '100.00', 'matched', 'photo') returning id`;
    const [m] = await sql<{ id: string }[]>`
      insert into match_runs (restaurant_id, invoice_id, overall_status) values (${rid}, ${inv!.id}, 'minor') returning id`;
    // One open finding caught on Wednesday afternoon, so no day is "quiet".
    await sql`insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, created_at)
              values (${m!.id}, ${rid}, 'PRICE_HIGHER', 'warn', '12.50', '2026-11-11T10:00:00Z')`;
  });

  afterAll(async () => {
    if (rid) {
      await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
      await sql`delete from memberships where restaurant_id = ${rid}`;
      await sql`delete from restaurants where id = ${rid}`;
    }
    if (uid) await sql`delete from users where id = ${uid}`;
  });

  it('a 00:30 catch-up of Wednesday never takes Thursday evening’s key', async () => {
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
    const wed = await processEndOfDayReport(job({ restaurantId: rid, forDate: WED_1900 }));
    expect(wed).toMatchObject({ date: '2026-11-11', sent: 1 });
    const catchUp = await processEndOfDayReport(job({ restaurantId: rid, forDate: THU_0030 }));
    expect(catchUp).toMatchObject({ date: '2026-11-11', sent: 0 }); // same day: deduped
    const thu = await processEndOfDayReport(job({ restaurantId: rid, forDate: THU_1900 }));
    expect(thu).toMatchObject({ date: '2026-11-12', sent: 1 }); // Thursday's digest still goes out
    expect((await outbox()).map((o) => o.dedupe_key)).toEqual([
      keyOf('2026-11-11'),
      keyOf('2026-11-12'),
    ]);
  });

  it('a catch-up alone (the 19:00 run missed) is keyed and windowed on Wednesday', async () => {
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
    const r = await processEndOfDayReport(job({ restaurantId: rid, forDate: THU_0030 }));
    expect(r).toMatchObject({ date: '2026-11-11', sent: 1 });
    expect((await outbox())[0]!.dedupe_key).toBe(keyOf('2026-11-11'));
  });

  it('AU-04 A7: the eveningDigest option off → nothing; back on → sent', async () => {
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
    await sql`update restaurants set settings = ${sql.json({ automations: { eveningDigest: false } })} where id = ${rid}`;
    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: WED_1900 }))).sent).toBe(0);
    await sql`update restaurants set settings = '{}'::jsonb where id = ${rid}`;
    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: WED_1900 }))).sent).toBe(1);
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
  });

  it('AU-04 A7 REPLACES the end-of-day digest: one evening mail per recipient per Israel day (19:00 + catch-up + replay)', async () => {
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
    await processEndOfDayReport(job({ restaurantId: rid, forDate: WED_1900 }));
    await processEndOfDayReport(job({ restaurantId: rid, forDate: WED_1900 }));
    await processEndOfDayReport(job({ restaurantId: rid, forDate: THU_0030 }));
    const evening = await sql<{ target: string; dedupe_key: string }[]>`
      select target, dedupe_key from notifications_outbox where restaurant_id = ${rid}`;
    expect(evening).toHaveLength(1);
    expect(evening[0]!.dedupe_key).toBe(keyOf('2026-11-11'));
    // One evening producer: only this job sends the eveningBrief builder or an au:A7 key (AU-12).
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const jobsDir = fileURLToPath(new URL('../jobs/', import.meta.url));
    const producers = readdirSync(jobsDir).filter(
      (n) => n.endsWith('.ts') && /eveningBrief\(|au:A7:/.test(readFileSync(join(jobsDir, n), 'utf8')),
    );
    expect(producers).toEqual(['endOfDayReport.ts']);
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
  });

  it('deploy day: a recipient already sent the OLD-format key for the report day is not sent again', async () => {
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
    const day = eodReportDay(new Date(WED_1900));
    const old = legacyEodKey(rid, day.startOfDay, email);
    expect(old).toBe(`eod-report:${rid}:2026-11-10:${email}`); // what the old code wrote on Wednesday
    await sql`insert into notifications_outbox (restaurant_id, channel, target, body, status, dedupe_key)
              values (${rid}, 'email', ${email}, 'old', 'sent', ${old})`;
    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: WED_1900 }))).sent).toBe(0);
    // …and the new-format Wednesday key can never be mistaken for Thursday's legacy key.
    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: THU_1900 }))).sent).toBe(1);
  });

  it('AU-12 go-live day: a person who already got the restaurant-wide mail of that day gets no second one', async () => {
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
    await sql`insert into notifications_outbox (restaurant_id, channel, target, body, status, dedupe_key)
              values (${rid}, 'email', ${email}, 'old', 'sent', ${eodDedupeKey(rid, '2026-11-11', email)})`;
    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: WED_1900 }))).sent).toBe(0);
    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: THU_0030 }))).sent).toBe(0);
    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: THU_1900 }))).sent).toBe(1);
  });

  it('Friday is told with Saturday: one message after Shabbat, over both days', async () => {
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
    const [m] = await sql<{ id: string }[]>`select id from match_runs where restaurant_id = ${rid} limit 1`;
    const [friday] = await sql<{ id: string }[]>`
      insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, created_at)
      values (${m!.id}, ${rid}, 'PRICE_HIGHER', 'warn', '20.00', '2026-11-13T10:00:00Z') returning id`;
    const bodies = () => sql<{ body: string; scheduled_at: Date; dedupe_key: string }[]>`
      select body, scheduled_at, dedupe_key from notifications_outbox where restaurant_id = ${rid} order by created_at`;

    expect(await processEndOfDayReport(job({ restaurantId: rid, forDate: FRI_1900 }))).toMatchObject({ date: '2026-11-13', sent: 0 });
    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: SAT_0030 }))).sent).toBe(0); // its catch-up too
    expect(await bodies()).toHaveLength(0);

    expect((await processEndOfDayReport(job({ restaurantId: rid, forDate: SAT_1900 }))).sent).toBe(1);
    const [sat] = await bodies();
    expect(sat!.dedupe_key).toBe(keyOf('2026-11-14'));
    expect(sat!.body).toContain('נמצאו ביומיים האחרונים: פער אחד');
    expect(sat!.body).not.toContain('נמצאו היום');

    // A Sunday tells its own day only.
    await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
    await processEndOfDayReport(job({ restaurantId: rid, forDate: SUN_1900 }));
    expect((await bodies())[0]!.body).not.toMatch(/נמצאו/);
    await sql`delete from discrepancies where id = ${friday!.id}`;
  });
});
