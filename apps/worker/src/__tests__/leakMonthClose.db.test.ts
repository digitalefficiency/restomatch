import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  computeLeakComparison,
  computeLeakHero,
  computeLeakReport,
  computeLeakReportWithPartition,
  readClosedLeakMonth,
  readLeakMonthClose,
  readLeakSummary,
  readLeakTrend,
} from '@restomatch/charts';
import { discrepancies, eq, invoices, sql, testDbUrl } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import { changedInvoices, closeRestaurantMonths, correctionCode, processLeakMonthClose } from '../jobs/leakMonthClose';
import type { WorkerJob } from '../queue';
import { cleanup, db, tenant } from './leakMonthCloseFixture';

/**
 * A closed month keeps its numbers: it closes once at 00:00 on the 10th (restaurant time), to the
 * agora; whatever changes later is a dated row beside it, and no reader computes it again.
 */
process.env.DATABASE_URL = testDbUrl();
const job = <T>(data: T): WorkerJob<T> => ({ id: 't', name: 't', data, attemptsMade: 0, opts: { attempts: 1 } });

// Jerusalem is UTC+2 in winter: 00:00 on 10.01.2027 there is 22:00Z the evening before.
const JAN9_2359 = new Date('2027-01-09T21:59:00Z');
const JAN10_0000 = new Date('2027-01-09T22:00:00Z');
const JAN10 = new Date('2027-01-10T02:15:00Z');
const JAN11 = new Date('2027-01-11T02:15:00Z');
const JAN12 = new Date('2027-01-12T02:15:00Z');
const DEC = (d: number) => new Date(Date.UTC(2026, 11, d, 10));

type Row = Record<string, unknown>;
const q = async (query: ReturnType<typeof sql>) => (await db.execute(query)) as unknown as Row[];
const snapshots = async (rid: string) =>
  (await q(sql`SELECT to_char(month, 'YYYY-MM') AS month, version, leak_agorot FROM leak_month_snapshots
               WHERE restaurant_id = ${rid}::uuid ORDER BY month, version`)).map((r) => [r.month, Number(r.version), Number(r.leak_agorot)]);
const corrections = async (rid: string) => {
  const c = await readLeakMonthClose(db, rid, '2026-12', JAN12);
  if (c.state !== 'closed') throw new Error(c.state);
  return c.corrections.map((x) => [x.at, x.code, x.deltaAgorot]);
};

beforeAll(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(cleanup);

describe('correctionCode / changedInvoices', () => {
  const was = { agorot: 500, inMonth: true, corrected: false };
  const today = { exists: true, inMonth: true, arrivedAfterClosing: false, otherDecisionAgorot: null };
  it('one code per thing that can happen', () => {
    expect(correctionCode(was, { ...today, exists: false, inMonth: false })).toBe('deleted');
    expect(correctionCode(was, { ...today, inMonth: false })).toBe('date_moved');
    expect(correctionCode({ ...was, inMonth: false }, today)).toBe('date_moved');
    expect(correctionCode({ agorot: 0, inMonth: false, corrected: false }, { ...today, arrivedAfterClosing: true })).toBe('late_invoice');
    expect(correctionCode({ agorot: 0, inMonth: false, corrected: true }, { ...today, arrivedAfterClosing: true })).toBe('date_moved');
    expect(correctionCode(was, { ...today, otherDecisionAgorot: 500 })).toBe('decision_changed');
    expect(correctionCode(was, { ...today, otherDecisionAgorot: 400 })).toBe('rechecked');
    expect(correctionCode(was, today)).toBe('rechecked');
  });
  it('changed = known is not today, absent is 0', () => {
    const known = new Map([['a', { agorot: 1 }], ['b', { agorot: 0 }], ['c', { agorot: 3 }]]);
    expect(changedInvoices(known, new Map([['a', 1], ['c', 4], ['d', 2]]))).toEqual(['c', 'd']);
    expect(changedInvoices(known, new Map([['a', 1]]))).toEqual(['c']);
  });
});

describe('closing', () => {
  it('not a minute before 00:00 on the 10th; then the live number, to the agora', async () => {
    const t = await tenant('close');
    await t.invoice(new Date('2026-11-02T10:00:00Z'), '500', [{ delta: '12.34' }]);
    await t.invoice(DEC(10), '1000', [{ delta: '50' }, { delta: '3', severity: 'info' }, { delta: '9', type: 'PRICE_LOWER' }]);
    await t.invoice(DEC(20), '30', [{ delta: '20' }, { delta: '25', severity: 'block' }]); // capped at its 30
    await t.invoice(new Date('2026-11-30T22:30:00Z'), '100', [{ delta: '7.01' }]); // 00:30 on 01.12 there

    expect((await closeRestaurantMonths(db, t.restaurantId, JAN9_2359)).closed).not.toContain('2026-12');
    expect(await readLeakMonthClose(db, t.restaurantId, '2026-12', JAN9_2359)).toEqual({ state: 'open', month: '2026-12', closesOn: '2027-01-10' });
    expect(await readLeakMonthClose(db, t.restaurantId, '2026-12', JAN10_0000)).toMatchObject({ state: 'due' });

    const live = await computeLeakReportWithPartition(db, t.restaurantId, '2026-12');
    const r = await closeRestaurantMonths(db, t.restaurantId, JAN10_0000);
    expect(r).toMatchObject({ closed: ['2026-12'], recomputed: [], corrections: 0, failed: [] });
    const closed = (await readClosedLeakMonth(db, t.restaurantId, '2026-12'))!;
    expect(closed.leakAgorot).toBe(5000 + 3000 + 701);
    expect(closed.closedAt).toBe(JAN10_0000.toISOString());
    const { closedAt, ...hero } = closed.report.hero;
    expect(closedAt).toBe(closed.closedAt);
    expect({ ...closed.report, hero }).toEqual(live.report);
    expect(closed.partition).toEqual(live.partition);
    expect(closed.issues.reduce((a, i) => a + i.amountAgorot, 0)).toBe(closed.leakAgorot);
  });

  it('closes every month since the restaurant worked here, and only those; a second run writes nothing', async () => {
    const t = await tenant('since');
    const first = new Date('2026-10-20T10:00:00Z');
    await t.invoice(new Date('2026-08-10T10:00:00Z'), '100', [{ delta: '1' }], first); // an old document brought in later
    await t.invoice(DEC(10), '100', [{ delta: '4' }]);
    await t.invoice(new Date('2027-01-02T10:00:00Z'), '100', [{ delta: '9' }]);
    expect((await closeRestaurantMonths(db, t.restaurantId, JAN10)).closed).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(await snapshots(t.restaurantId)).toEqual([['2026-10', 1, 0], ['2026-11', 1, 0], ['2026-12', 1, 400]]);
    expect(await readLeakMonthClose(db, t.restaurantId, '2026-08', JAN10)).toMatchObject({ state: 'updating' });
    expect((await computeLeakReport(db, t.restaurantId, '2026-08')).hero).toMatchObject({ leakIls: 1 });
    expect(await closeRestaurantMonths(db, t.restaurantId, JAN11)).toEqual({ closed: [], recomputed: [], corrections: 0, failed: [] });
    expect(await snapshots(t.restaurantId)).toHaveLength(3);
  });

  it('a month closes only if the first document came in before the month ENDED, not before its closing', async () => {
    // Jerusalem: December ends at 22:00Z on the 31st.
    const during = await tenant('during');
    await during.invoice(DEC(10), '100', [{ delta: '4' }], new Date('2026-12-31T21:59:59Z'));
    const after = await tenant('after');
    await after.invoice(DEC(10), '100', [{ delta: '4' }], new Date('2026-12-31T22:00:00Z'));
    await after.invoice(new Date('2027-01-03T10:00:00Z'), '100', []);

    // Between the month's end and its closing day: the one will close, the other never does and promises no day.
    expect(await readLeakMonthClose(db, during.restaurantId, '2026-12', JAN9_2359)).toMatchObject({ state: 'open', closesOn: '2027-01-10' });
    expect(await readLeakMonthClose(db, after.restaurantId, '2026-12', JAN9_2359)).toMatchObject({ state: 'updating' });
    expect(await readLeakMonthClose(db, after.restaurantId, '2027-01', JAN9_2359)).toMatchObject({ state: 'open', closesOn: '2027-02-10' });

    expect(await readLeakMonthClose(db, during.restaurantId, '2026-12', JAN10)).toMatchObject({ state: 'due' });
    expect((await closeRestaurantMonths(db, during.restaurantId, JAN10)).closed).toEqual(['2026-12']);
    expect((await closeRestaurantMonths(db, after.restaurantId, JAN10)).closed).toEqual([]);
    expect(await readLeakMonthClose(db, after.restaurantId, '2026-12', JAN10)).toMatchObject({ state: 'updating' });
    expect((await closeRestaurantMonths(db, after.restaurantId, new Date('2027-02-10T02:15:00Z'))).closed).toEqual(['2027-01']);
  });

  it('the types add up to the closed number also with a rejected duplicate, which neither counts', async () => {
    const t = await tenant('types');
    await t.invoice(DEC(10), '100', [{ delta: '4' }]);
    const dup = await t.invoice(DEC(11), '70', [{ delta: '3', type: 'QTY_OVER' }]);
    const finding = await dup.add({ type: 'DUPLICATE_INVOICE', severity: 'block', delta: '70' });
    await db.update(discrepancies).set({ resolutionStatus: 'rejected' }).where(eq(discrepancies.id, finding));
    await closeRestaurantMonths(db, t.restaurantId, JAN10);
    const closed = (await readClosedLeakMonth(db, t.restaurantId, '2026-12'))!;
    expect(closed.leakAgorot).toBe(700);
    expect(closed.issues.reduce((a, i) => a + i.amountAgorot, 0)).toBe(700);
    expect(closed.issues.map((i) => i.type)).not.toContain('DUPLICATE_INVOICE');
  });

  it('two runs at once close a month once and write a correction once', async () => {
    const t = await tenant('race');
    const a = await t.invoice(DEC(10), '100', [{ delta: '4' }]);
    const both = await Promise.all([closeRestaurantMonths(db, t.restaurantId, JAN10), closeRestaurantMonths(db, t.restaurantId, JAN10)]);
    expect(both.flatMap((r) => r.failed)).toEqual([]);
    expect(both.flatMap((r) => r.closed)).toEqual(['2026-12']);
    await a.add({ delta: '2' });
    const again = await Promise.all([closeRestaurantMonths(db, t.restaurantId, JAN11), closeRestaurantMonths(db, t.restaurantId, JAN11)]);
    expect(again.flatMap((r) => r.failed)).toEqual([]);
    expect(again[0]!.corrections + again[1]!.corrections).toBe(1);
  });

  it('the snapshot cannot be changed, not even by the connection that writes it (0072)', async () => {
    const t = await tenant('append');
    await t.invoice(DEC(10), '100', [{ delta: '2' }]);
    await closeRestaurantMonths(db, t.restaurantId, JAN10);
    await expect(q(sql`UPDATE leak_month_snapshots SET leak_agorot = 0 WHERE restaurant_id = ${t.restaurantId}::uuid`)).rejects.toThrow();
  });
});

describe('one month has one number, whatever happens later', () => {
  it('hero, report, summary, comparison and trend all keep the closed month; live: true sees today', async () => {
    const t = await tenant('readers');
    const a = await t.invoice(DEC(10), '1000', [{ delta: '50' }]);
    await closeRestaurantMonths(db, t.restaurantId, JAN10);
    await a.add({ delta: '10.5' });
    await t.invoice(DEC(11), '2000', [{ delta: '100' }], JAN10);
    await db.update(invoices).set({ totalExclVat: '9999' }).where(eq(invoices.id, a.invoiceId));
    await closeRestaurantMonths(db, t.restaurantId, JAN11);

    const now = JAN12;
    const frozen = { leakIls: 50, spendIls: 1000, leakPct: 0.05, invoiceCount: 1, invoicesWithLeak: 1, closedAt: JAN10.toISOString() };
    const lastMonth = { period: 'last_month' as const, now };
    expect(await computeLeakHero(db, t.restaurantId, { now, monthOffset: -1 })).toMatchObject(frozen);
    const report = await computeLeakReport(db, t.restaurantId, '2026-12');
    expect(report.hero).toMatchObject(frozen);
    expect(report.bySupplier.map((s) => s.leakIls)).toEqual([50]);
    expect(report.byType.map((x) => x.amountIls)).toEqual([50]);
    expect(report.status).toMatchObject({ stillOpenIls: 50, stillOpenCount: 1 });
    expect(await readLeakSummary(db, t.restaurantId, lastMonth)).toMatchObject(frozen);
    expect(await readLeakSummary(db, t.restaurantId, { period: 'custom', from: '2026-12-01', to: '2026-12-31', now })).toMatchObject(frozen);
    expect((await computeLeakComparison(db, t.restaurantId, lastMonth)).current).toMatchObject({ leakIls: 50, spendIls: 1000 });
    expect((await readLeakTrend(db, t.restaurantId, { period: 'last_12m', now })).points.find((p) => p.leakIls > 0)).toMatchObject({ leakIls: 50, spendIls: 1000 });

    expect((await computeLeakHero(db, t.restaurantId, { now, monthOffset: -1, live: true })).leakIls).toBe(160.5);
    // A part of the month, or one supplier of it, is not the month.
    expect((await readLeakSummary(db, t.restaurantId, { period: 'custom', from: '2026-12-02', to: '2026-12-31', now })).closedAt).toBeUndefined();
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, a.invoiceId));
    expect((await readLeakSummary(db, t.restaurantId, { ...lastMonth, filters: { supplierIds: [inv!.supplierId!] } })).leakIls).toBe(160.5);
  });

  it('a snapshot of an unknown shape is an error, never a number computed today', async () => {
    const t = await tenant('unknown');
    await t.invoice(DEC(10), '100', [{ delta: '2' }]);
    await q(sql`INSERT INTO leak_month_snapshots (restaurant_id, month, version, leak_agorot, payload)
                VALUES (${t.restaurantId}::uuid, '2026-12-01', 1, 0, '{"schema":"other"}'::jsonb)`);
    await expect(computeLeakReport(db, t.restaurantId, '2026-12')).rejects.toThrow(/unknown payload/);
  });
});

describe('corrections', () => {
  it('a change and its reversal are two rows; the number stays; only the changed month is computed again', async () => {
    const t = await tenant('reverse');
    await t.invoice(new Date('2026-11-02T10:00:00Z'), '100', [{ delta: '1' }]);
    const a = await t.invoice(DEC(10), '1000', [{ delta: '50' }]);
    await closeRestaurantMonths(db, t.restaurantId, JAN10);
    const late = await a.add({ delta: '10.5' });
    expect(await closeRestaurantMonths(db, t.restaurantId, JAN11)).toEqual({ closed: [], recomputed: ['2026-12'], corrections: 1, failed: [] });
    expect(await closeRestaurantMonths(db, t.restaurantId, JAN11)).toMatchObject({ recomputed: [], corrections: 0 });
    await a.remove(late);
    expect(await closeRestaurantMonths(db, t.restaurantId, JAN12)).toMatchObject({ corrections: 1 });
    expect(await corrections(t.restaurantId)).toEqual([[JAN11.toISOString(), 'rechecked', 1050], [JAN12.toISOString(), 'rechecked', -1050]]);
    expect(await snapshots(t.restaurantId)).toEqual([['2026-11', 1, 100], ['2026-12', 1, 5000]]);
  });

  it('says what happened: late, moved, deleted, a decision and its reversal', async () => {
    const t = await tenant('codes');
    const moved = await t.invoice(DEC(5), '100', [{ delta: '5' }]);
    const gone = await t.invoice(DEC(6), '100', [{ delta: '6' }]);
    const dup = await t.invoice(DEC(7), '70', []);
    const finding = await dup.add({ type: 'DUPLICATE_INVOICE', severity: 'block', delta: '70' });
    await closeRestaurantMonths(db, t.restaurantId, JAN10);

    await t.invoice(DEC(30), '100', [{ delta: '8' }], new Date('2027-01-10T12:00:00Z'));
    await db.update(invoices).set({ invoiceDate: new Date('2027-01-03T10:00:00Z') }).where(eq(invoices.id, moved.invoiceId));
    await db.delete(invoices).where(eq(invoices.id, gone.invoiceId));
    await db.update(discrepancies).set({ resolutionStatus: 'rejected' }).where(eq(discrepancies.id, finding));
    expect((await closeRestaurantMonths(db, t.restaurantId, JAN11)).corrections).toBe(4);
    const byCode = Object.fromEntries((await corrections(t.restaurantId)).map(([, code, d]) => [code, d]));
    expect(byCode).toEqual({ late_invoice: 800, date_moved: -500, deleted: -600, decision_changed: -7000 });

    // The deleted invoice still has its name, from the closing.
    const c = await readLeakMonthClose(db, t.restaurantId, '2026-12', JAN11);
    if (c.state !== 'closed') throw new Error(c.state);
    expect(c.corrections.find((x) => x.code === 'deleted')).toMatchObject({ invoiceId: null, supplierName: 'ספק codes', invoiceNumber: expect.stringMatching(/^MC-/) });
    expect(c.correctionsAgorot).toBe(800 - 500 - 600 - 7000);
    expect(c.leakAgorot).toBe(500 + 600 + 7000);

    await db.update(discrepancies).set({ resolutionStatus: 'open' }).where(eq(discrepancies.id, finding));
    await db.update(invoices).set({ invoiceDate: DEC(5) }).where(eq(invoices.id, moved.invoiceId));
    await closeRestaurantMonths(db, t.restaurantId, JAN12);
    expect((await corrections(t.restaurantId)).filter(([at]) => at === JAN12.toISOString()).map(([, code, d]) => [code, d]).sort()).toEqual([
      ['date_moved', 500],
      ['decision_changed', 7000],
    ]);
  });
});

describe('failures', () => {
  it('a month that cannot be closed does not stop the others, and fails the job', async () => {
    const t = await tenant('fail');
    await t.invoice(new Date('2026-11-10T10:00:00Z'), '100', [{ delta: '1' }]);
    await t.invoice(DEC(10), '100', [{ delta: '4' }]);
    await q(sql.raw(`
      CREATE OR REPLACE FUNCTION test_refuse_november() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN IF NEW.restaurant_id = '${t.restaurantId}' AND NEW.month = '2026-11-01' THEN RAISE EXCEPTION 'no november'; END IF; RETURN NEW; END $f$`));
    await q(sql`CREATE TRIGGER test_refuse BEFORE INSERT ON leak_month_snapshots FOR EACH ROW EXECUTE FUNCTION test_refuse_november()`);
    try {
      await expect(processLeakMonthClose(job({ restaurantId: t.restaurantId, forDate: JAN10.toISOString() }))).rejects.toThrow(/2026-11/);
    } finally {
      await q(sql`DROP TRIGGER test_refuse ON leak_month_snapshots`);
      await q(sql`DROP FUNCTION test_refuse_november()`);
    }
    expect(await snapshots(t.restaurantId)).toEqual([['2026-12', 1, 400]]);
    expect((await closeRestaurantMonths(db, t.restaurantId, JAN11)).closed).toEqual(['2026-11']);
  });

  it('the nightly slot queues one job per restaurant with documents, once a night', async () => {
    const [a, b, empty] = [await tenant('qa'), await tenant('qb'), await tenant('qempty')];
    await a.invoice(DEC(1), '10', []);
    await b.invoice(DEC(1), '10', []);
    await processLeakMonthClose(job({ forDate: JAN10.toISOString() }));
    await processLeakMonthClose(job({ forDate: JAN10.toISOString() }));
    const pool = queueSql(process.env.DATABASE_URL!, 1, 5);
    const rows = await pool<Array<{ rid: string }>>`SELECT restaurant_id AS rid FROM job_queue WHERE queue = 'leak-month-close' AND dedupe_key LIKE '%2027-01-10'`;
    const ids = rows.map((r) => r.rid);
    expect(ids.filter((x) => x === a.restaurantId)).toHaveLength(1);
    expect(ids.filter((x) => x === b.restaurantId)).toHaveLength(1);
    expect(ids).not.toContain(empty.restaurantId);
    await pool`DELETE FROM job_queue WHERE queue = 'leak-month-close' AND dedupe_key LIKE '%2027-01-10'`;
  });
});
