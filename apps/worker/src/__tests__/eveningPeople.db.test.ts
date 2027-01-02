import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queueSql } from '@restomatch/queue';
import { testDbUrl } from '@restomatch/db';
import { processAllocationDeadline } from '../jobs/allocationDeadline';
import { processEndOfDayReport } from '../jobs/endOfDayReport';
import { processWeeklyDigest } from '../jobs/weeklyDigest';
import type { WorkerJob } from '../queue';

/**
 * AU-12 · the 19:00 message per person, the 24 h / 48 h reminders that ride it, and the
 * bookkeeper's Sunday. One message per person per slot; each reminder once; no gap changes.
 */
process.env.DATABASE_URL ??= testDbUrl();
process.env.APP_BASE_URL = 'https://app.example.test';
const sql = queueSql(testDbUrl());
const job = <T>(data: T): WorkerJob<T> => ({ id: 't', name: 't', data, attemptsMade: 0, opts: { attempts: 1 } });
let seq = 0;
let rid = '';
let users: Record<string, string> = {};
const MON = '2026-11-09T17:00:00Z'; // 19:00 IL
const TUE = '2026-11-10T17:00:00Z';
const WED = '2026-11-11T17:00:00Z';
const SUN = '2026-11-08T17:00:00Z';
const SUN_0800 = '2026-11-08T06:00:00Z';

const run = (forDate: string) => processEndOfDayReport(job({ restaurantId: rid, forDate }));
const mail = () => sql<{ user: string; body: string; dedupe_key: string; subject: string }[]>`
  select payload->>'userId' as user, body, subject, dedupe_key from notifications_outbox
  where restaurant_id = ${rid} order by created_at, dedupe_key`;
const to = async (role: string) => (await mail()).filter((m) => m.user === users[role]);
const settings = (s: unknown) => sql`update restaurants set settings = ${sql.json(s as never)} where id = ${rid}`;
const gaps = () => sql`select * from discrepancies where restaurant_id = ${rid} order by id`;
const told = () => sql<{ level: string; invoice: string }[]>`
  select a.after->>'level' as level, i.invoice_number as invoice from audit_log a
  join invoices i on i.id = (a.after->>'invoiceId')::uuid
  where a.restaurant_id = ${rid} and a.action = 'approvals.sla_nudged' order by 2, 1`;

async function gap(n: string, role: string | null, createdAt: string, opts: { due?: string } = {}) {
  const [inv] = await sql<{ id: string }[]>`
    insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
    values (${rid}, (select id from suppliers where restaurant_id = ${rid}), ${n}, '2026-11-01', ${opts.due ?? null}, '1000.00', '180.00', '1180.00', 'matched', 'photo') returning id`;
  const [m] = await sql<{ id: string }[]>`
    insert into match_runs (restaurant_id, invoice_id, overall_status) values (${rid}, ${inv!.id}, 'minor') returning id`;
  await sql`insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, created_at)
            values (${m!.id}, ${rid}, 'PRICE_HIGHER', 'warn', '38.70', ${role}, ${createdAt})`;
  return inv!.id;
}
async function member(role: string) {
  const [u] = await sql<{ id: string }[]>`insert into users (email, name) values (${`eve-${process.pid}-${seq}-${role}@example.test`}, ${role}) returning id`;
  users[role] = u!.id;
  await sql`insert into memberships (user_id, restaurant_id, role) values (${u!.id}, ${rid}, ${role})`;
}

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  seq += 1;
  users = {};
  const [r] = await sql<{ id: string }[]>`insert into restaurants (name) values (${`eve-${process.pid}-${seq}`}) returning id`;
  rid = r!.id;
  await sql`insert into suppliers (restaurant_id, name) values (${rid}, 'תנובה')`;
  for (const role of ['owner', 'manager', 'bookkeeper', 'receiver', 'chef']) await member(role);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
  await sql`delete from invoices where restaurant_id = ${rid}`;
  await sql`delete from restaurants where id = ${rid}`;
  for (const u of Object.values(users)) await sql`delete from users where id = ${u}`;
});

describe('one message per person', () => {
  it('each finance role reads its own share; receiver and chef get nothing; a replay adds nothing', async () => {
    await gap('M1', 'manager', '2026-11-09T08:00:00Z');
    await gap('B1', 'bookkeeper', '2026-11-09T08:00:00Z');
    await gap('U1', null, '2026-11-09T08:00:00Z');
    expect((await run(MON)).sent).toBe(3);
    expect((await to('owner'))[0]!.body).toMatch(/מחכים להחלטה שלכם: 2 פערים[\s\S]*פערים שעוד אין להם אחראי: 1/);
    expect((await to('manager'))[0]!.body).toMatch(/מחכים להחלטה שלכם: פער אחד/);
    expect((await to('bookkeeper'))[0]!.body).toMatch(/מחכים להחלטה שלכם: פער אחד/);
    expect((await to('bookkeeper'))[0]!.body).not.toMatch(/אין להם אחראי|נמצאו? היום/);
    expect([...(await to('receiver')), ...(await to('chef'))]).toEqual([]);
    expect((await run(MON)).sent).toBe(0);
    expect(await mail()).toHaveLength(3);
  });

  it('what the owner read before AU-12 is still there: open ₪ and count, order links, and found today', async () => {
    await gap('M1', 'manager', '2026-11-09T08:00:00Z');
    const body = (await run(MON), await to('owner'))[0]!.body;
    expect(body).toMatch(/מחכים להחלטה שלכם: פער אחד · .*39.* לפני מע״מ/);
    expect(body).toMatch(/נמצא היום: פער אחד · .*39.* לפני מע״מ/);
    expect(body).toContain('/dashboard/go?');
  });
});

describe('24 hours to the holder, 48 hours to the owner', () => {
  it('each once, in the evening message itself, and no gap changes', async () => {
    await gap('M1', 'manager', '2026-11-09T08:00:00Z');
    const before = await gaps();
    await run(MON); // 9 hours old
    expect(await told()).toEqual([]);
    await run(TUE); // 33 hours: the manager is reminded
    expect((await to('manager'))[1]!.body).toMatch(/עבר יום בלי החלטה שלכם: פער אחד[\s\S]*תנובה · חשבונית M1 · .*38\.70/);
    expect((await to('owner'))[1]!.body).not.toContain('עברו יומיים');
    await run(WED); // 57 hours: the owner is told who holds it; the manager not again
    expect((await to('owner'))[2]!.body).toMatch(/עברו יומיים בלי החלטה, אצל הניהול: פער אחד/);
    expect((await to('manager'))[2]!.body).not.toContain('עבר יום');
    await run('2026-11-12T17:00:00Z');
    expect((await to('owner'))[3]!.body).not.toContain('עברו יומיים');
    expect((await told()).map((t) => [t.invoice, t.level])).toEqual([['M1', '24'], ['M1', '48']]);
    expect(await mail()).toHaveLength(8); // owner and manager, four evenings: one message each
    expect(await gaps()).toEqual(before);
  });

  it('nobody holds the role → the owner’s own reminder, and never "who holds it"', async () => {
    await sql`delete from memberships where restaurant_id = ${rid} and role in ('manager', 'bookkeeper')`;
    await gap('M1', 'manager', '2026-11-07T08:00:00Z');
    await run(MON);
    expect((await to('owner'))[0]!.body).toContain('עבר יום בלי החלטה שלכם');
    expect((await to('owner'))[0]!.body).not.toContain('עברו יומיים');
    expect((await told()).map((t) => t.level)).toEqual(['24']);
  });

  it('a gap with no ₪ makes no message on its first day and one reminder after it', async () => {
    await gap('R1', 'manager', '2026-11-09T08:00:00Z');
    await sql`update discrepancies set type = 'UNORDERED_ARRIVAL', severity = 'info', delta_amount = '0' where restaurant_id = ${rid}`;
    expect((await run(MON)).sent).toBe(0);
    await run(TUE);
    expect(await to('owner')).toHaveLength(0);
    expect((await to('manager'))[0]!.body).toMatch(/עבר יום בלי החלטה שלכם: פער אחד · הוותיק יום אחד/);
    expect((await to('manager'))[0]!.body).not.toContain('₪');
  });

  it('the switches are independent: reminders alone still go out; both off → nothing and nothing recorded', async () => {
    await gap('M1', 'manager', '2026-11-08T08:00:00Z');
    await settings({ automations: { eveningDigest: false, slaNudge: false } });
    expect((await run(MON)).sent).toBe(0);
    expect(await told()).toEqual([]);
    await settings({ automations: { eveningDigest: false } });
    await run(MON);
    const [only] = await to('manager');
    expect(only!.body).toContain('עבר יום בלי החלטה שלכם');
    expect(only!.body).not.toContain('מחכים להחלטה');
    await settings({ automations: { slaNudge: false } });
    await run(TUE);
    expect((await to('owner')).some((m) => m.body.includes('עברו יומיים'))).toBe(false);
  });

  it('one restaurant that fails does not cost the others, and the job asks for a retry', async () => {
    await gap('M1', 'manager', '2026-11-08T08:00:00Z');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await sql`create or replace function au12_boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$`;
    await sql.unsafe(`create trigger au12_boom before insert on audit_log for each row when (new.restaurant_id = '${rid}') execute function au12_boom()`);
    try {
      await expect(run(MON)).rejects.toThrow(/1 restaurants failed/);
      expect(await mail()).toEqual([]); // the message and its record: both or neither
    } finally {
      await sql`drop trigger au12_boom on audit_log`;
      await sql`drop function au12_boom()`;
    }
    expect((await run(MON)).sent).toBe(2);
    expect(await told()).toHaveLength(1);
  });
});

describe('the bookkeeper’s Sunday', () => {
  beforeEach(async () => {
    await settings({ features: { payRun: true } });
    await gap('B1', 'bookkeeper', '2026-11-08T08:00:00Z', { due: '2026-11-11' });
  });

  it('the week replaces the evening message of that Sunday: one message, and a normal one on Monday', async () => {
    await run(SUN);
    const [week, ...rest] = await to('bookkeeper');
    expect(rest).toEqual([]);
    expect(week!.subject).toBe('סיכום שבועי · השבוע של 08.11.2026');
    expect(week!.body).toMatch(/בהשהיה: חשבונית אחת · .*1,180.* כולל מע״מ/);
    expect(week!.body).toMatch(/ומה מחכה לכם מהיום[\s\S]*מחכים להחלטה שלכם: פער אחד/);
    expect((await to('owner'))[0]!.subject).not.toContain('סיכום שבועי');
    expect((await run(SUN)).sent).toBe(0); // a retry
    expect((await run('2026-11-08T22:30:00Z')).sent).toBe(0); // the 00:30 catch-up of Sunday
    await run(MON);
    expect((await to('bookkeeper'))[1]!.subject).toMatch(/^לסיום היום/);
  });

  it('once the 08:00 slot sends the week, 19:00 sends the ordinary evening message', async () => {
    expect((await processWeeklyDigest(job({ restaurantId: rid, forDate: SUN_0800 }))).sent).toBe(1);
    expect((await processWeeklyDigest(job({ restaurantId: rid, forDate: SUN_0800 }))).sent).toBe(0);
    await run(SUN);
    expect((await to('bookkeeper')).map((m) => m.subject.split(' · ')[0])).toEqual(['סיכום שבועי', 'לסיום היום']);
  });

  it('switched off → the ordinary evening message', async () => {
    await settings({ features: { payRun: true }, automations: { weeklyDigest: false } });
    await run(SUN);
    expect((await to('bookkeeper')).map((m) => m.subject.split(' · ')[0])).toEqual(['לסיום היום']);
    expect((await processWeeklyDigest(job({ restaurantId: rid, forDate: SUN_0800 }))).sent).toBe(0);
  });
});

it('allocation-deadline is off until the owner turns it on', async () => {
  await settings({ features: { vatAtRisk: true } });
  expect((await processAllocationDeadline(job({ restaurantId: rid, forDate: '2026-11-09T06:15:00Z' }))).sent).toBe(0);
});
