import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testDbUrl } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import { processMissingDocs } from '../jobs/missingDocs';
import type { WorkerJob } from '../queue';

/** AU-18 · the list on the 8th (fixed Israel clock): to the bookkeeper, once a month, never to a supplier. */
process.env.DATABASE_URL ??= testDbUrl();
process.env.APP_BASE_URL = 'https://app.example.test';

const sql = queueSql(testDbUrl());
const TAG = `au18-${process.pid}`;
/** Tuesday 08.12.2026 08:00 in Israel. */
const SLOT = '2026-12-08T06:00:00Z';
const job = (forDate = SLOT): WorkerJob<{ restaurantId: string; forDate: string }> => ({
  id: 'test',
  name: 'test',
  data: { restaurantId: rid, forDate },
  attemptsMade: 0,
  opts: { attempts: 1 },
});

let rid = '';
let sid = '';
/** Deliverable-looking: with a provider, reserved addresses (.test) are dropped. Nothing here dispatches. */
const mail = (role: string) => `${TAG}-${role}@example.com`;

const settings = (on: boolean) =>
  sql`update restaurants set settings = ${sql.json({ features: { supplierLedger: true }, automations: { missingDocsReport: on } })} where id = ${rid}`;
const outbox = () =>
  sql<{ target: string; subject: string; dedupe_key: string; scheduled_at: Date | null }[]>`
    select target, subject, dedupe_key, scheduled_at from notifications_outbox where restaurant_id = ${rid} order by target`;
const audits = () =>
  sql<{ action: string; month: string }[]>`
    select action, after->>'month' as month from audit_log where restaurant_id = ${rid} and action like 'missingDocs.%' order by at`;

async function member(role: string) {
  const [u] = await sql<{ id: string }[]>`insert into users (email, name) values (${mail(role)}, ${role}) returning id`;
  await sql`insert into memberships (user_id, restaurant_id, role) values (${u!.id}, ${rid}, ${role})`;
}
/** A received delivery that no invoice covers. */
async function note(at: string) {
  const [po] = await sql<{ id: string }[]>`
    insert into purchase_orders (restaurant_id, supplier_id, status, source) values (${rid}, ${sid}, 'sent', 'manual') returning id`;
  await sql`insert into goods_receipts (restaurant_id, po_id, status, received_at) values (${rid}, ${po!.id}, 'completed', ${at})`;
}

beforeAll(async () => {
  const [r] = await sql<{ id: string }[]>`insert into restaurants (name) values (${TAG}) returning id`;
  rid = r!.id;
  const [s] = await sql<{ id: string }[]>`
    insert into suppliers (restaurant_id, name, contact_email) values (${rid}, 'תנובה', 'supplier@target.example.com') returning id`;
  sid = s!.id;
});

afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  vi.stubEnv('RESEND_API_KEY', 'test-only');
  await sql`delete from notifications_outbox where restaurant_id = ${rid}`;
  await sql`delete from goods_receipts where restaurant_id = ${rid}`;
  await sql`delete from purchase_orders where restaurant_id = ${rid}`;
  await sql`delete from memberships where restaurant_id = ${rid}`;
  await sql`delete from users where email like ${`${TAG}-%`}`;
  await settings(true);
});

afterAll(async () => {
  await sql`delete from restaurants where id = ${rid}`;
  await sql`delete from users where email like ${`${TAG}-%`}`;
});

describe('processMissingDocs', () => {
  it('off by default and when turned off: nothing is sent and nothing is written', async () => {
    await member('bookkeeper');
    await note('2026-11-10T08:00:00Z');
    for (const clear of [() => settings(false), () => sql`update restaurants set settings = ${sql.json({ features: { supplierLedger: true } })} where id = ${rid}`]) {
      await clear();
      expect(await processMissingDocs(job())).toEqual({ sent: 0, clean: 0 });
    }
    expect(await outbox()).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it('a month with nothing missing: no message, one "ran" row however often it runs', async () => {
    await member('bookkeeper');
    await note('2026-12-02T08:00:00Z'); // this month, not the one reported
    await processMissingDocs(job());
    await processMissingDocs(job());
    expect(await outbox()).toHaveLength(0);
    expect([...(await audits())]).toEqual([{ action: 'missingDocs.clean', month: '2026-11' }]);
  });

  it('one message to the bookkeeper, not to the owner, the kitchen or the supplier; a second run adds none', async () => {
    for (const r of ['owner', 'manager', 'bookkeeper', 'chef', 'receiver']) await member(r);
    await note('2026-11-10T08:00:00Z');
    expect(await processMissingDocs(job())).toEqual({ sent: 1, clean: 0 });
    expect(await processMissingDocs(job())).toEqual({ sent: 0, clean: 0 });
    const rows = await outbox();
    expect(rows.map((r) => r.target)).toEqual([mail('bookkeeper')]);
    expect(rows[0]!.subject).toBe('מה חסר לחודש 11/2026');
    expect(rows[0]!.dedupe_key).toMatch(/^au:A23:2026-11:/);
  });

  it('with no e-mail provider it skips and writes nothing, so the month stays open', async () => {
    await member('bookkeeper');
    await note('2026-11-10T08:00:00Z');
    const before = (await audits()).length; // append-only: earlier tests' rows stay
    vi.stubEnv('RESEND_API_KEY', '');
    expect(await processMissingDocs(job())).toEqual({ sent: 0, clean: 0 });
    expect(await outbox()).toHaveLength(0);
    expect(await audits()).toHaveLength(before);

    vi.stubEnv('RESEND_API_KEY', 'test-only');
    expect(await processMissingDocs(job())).toEqual({ sent: 1, clean: 0 });
  });

  it('no bookkeeper: the owner gets it', async () => {
    await member('owner');
    await member('manager');
    await note('2026-11-10T08:00:00Z');
    await processMissingDocs(job());
    expect((await outbox()).map((r) => r.target)).toEqual([mail('owner')]);
  });

  it('when the 8th is Shabbat it waits until Shabbat is out', async () => {
    await member('bookkeeper');
    await note('2027-04-10T08:00:00Z');
    await processMissingDocs(job('2027-05-08T05:00:00Z')); // Saturday 08.05.2027, 08:00 in Israel
    const [row] = await outbox();
    expect(new Date(row!.scheduled_at!).toISOString()).toBe('2027-05-08T16:00:00.000Z'); // 19:00 in Israel
  });
});
