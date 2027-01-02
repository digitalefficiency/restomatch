import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LEAK_CLOSE_SCHEMA,
  computeBranchSnapshot,
  computeLeakHero,
  computeLeakReportWithPartition,
  type LeakMonthPayload,
} from '@restomatch/charts';
import { createDb, eq, monthlyReports, restaurants, sql, testDbUrl } from '@restomatch/db';
import type { AppContext, Session } from '../context';
import { appRouter } from '../index';
import { leakComparison } from '../ask/compare';
import { offlineAnswer } from '../ask/offline';
import { runTool } from '../ask/tools';
import { computeMonthlyReport, previousMonthKey } from '../reports/monthly';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/**
 * One closed month, one number, on every surface, and only for its own restaurant.
 *
 * A's last month is closed on 777.77 of 11,111.00 while nothing at all is live in it (₪0), so a reader
 * that computes the month again, or takes half of its figures live, cannot pass.
 */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const NOW = new Date();
const MONTH = previousMonthKey(NOW);
const CLOSED_AT = new Date(NOW.getTime() - 3_600_000).toISOString();
const LEAK = 77777;
const SPEND = 1111100;
const SHARE = LEAK / SPEND;

const callerFor = (t: Tenant, role: Session['role'] = 'owner') =>
  appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as AppContext);

beforeAll(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
  for (const t of [A, B]) {
    await db
      .update(restaurants)
      .set({ settings: { features: { monthlyReport: true, monthlyDigestPreview: true, payRun: true, recovery: true } } as never })
      .where(eq(restaurants.id, t.restaurantId));
  }
  const { report, partition } = await computeLeakReportWithPartition(db, A.restaurantId, MONTH);
  expect(report.hero.leakIls).toBe(0);
  const payload: LeakMonthPayload = {
    schema: LEAK_CLOSE_SCHEMA,
    timezone: 'Asia/Jerusalem',
    report: {
      ...report,
      hero: {
        ...report.hero, leakIls: LEAK / 100, spendIls: SPEND / 100, leakPct: SHARE, invoiceCount: 9, matchedInvoiceCount: 8, invoicesWithLeak: 3,
        // What waited at the closing; today nothing does.
        pendingLinkCount: 1, awaitingCountCount: 2, awaitingQuestionCount: 3,
      },
      byType: [{ type: 'PRICE_HIGHER', count: 3, amountIls: LEAK / 100 }] as never,
      bySupplier: [
        { supplierId: A.supplierId, supplierName: A.supplierName, supplierNameEn: null, invoiceCount: 8, spendIls: SPEND / 100, leakIls: LEAK / 100, leakPct: SHARE },
      ] as never,
    },
    partition: { ...partition, heroAgorot: LEAK, states: { ...partition.states, undecided: LEAK } },
    issues: [{ type: 'PRICE_HIGHER', count: 3, amountAgorot: LEAK }],
    invoices: { [A.invoiceId]: { agorot: LEAK, supplier: A.supplierName, supplierEn: null, number: 'OLD-1' } },
  };
  const rows = (await db.execute(sql`
    INSERT INTO leak_month_snapshots (restaurant_id, month, version, computed_at, leak_agorot, payload)
    VALUES (${A.restaurantId}::uuid, ${`${MONTH}-01`}::date, 1, ${CLOSED_AT}::timestamptz, ${LEAK}, ${JSON.stringify(payload)}::jsonb)
    RETURNING id`)) as unknown as { id: string }[];
  for (const [delta, code] of [[-7000, 'decision_changed'], [7000, 'decision_changed'], [-100, 'date_moved']] as const) {
    await db.execute(sql`
      INSERT INTO leak_month_corrections (restaurant_id, snapshot_id, delta_agorot, reason, entity_type, entity_id, created_at)
      VALUES (${A.restaurantId}::uuid, ${rows[0]!.id}::uuid, ${delta}, ${code}, 'invoice', ${A.invoiceId}::uuid, now())`);
  }
});
afterAll(() => resetDb(db));

describe('one number on every surface', () => {
  it('the hero, the view, the report, its export, the pay run', async () => {
    const c = callerFor(A);
    const frozen = { leakIls: LEAK / 100, spendIls: SPEND / 100, leakPct: SHARE, matchedInvoiceCount: 8, closedAt: CLOSED_AT };
    expect(await c.owner.leakHero({ monthOffset: -1 })).toMatchObject(frozen);
    expect((await c.owner.leakSummary({ view: { period: 'last_month' }, compare: 'off' })).current).toMatchObject(frozen);
    const report = await c.owner.leakReport({ month: MONTH });
    expect(report.hero).toMatchObject(frozen);
    expect(report.bySupplier.map((s) => s.leakIls)).toEqual([LEAK / 100]);
    const file = await c.owner.leakReportExport({ month: MONTH, locale: 'he' });
    expect(file.csv.type).toContain('777.77');
    expect(file.csv.supplier).toContain('11111');
    const trend = await c.owner.leakTrend({ view: { period: 'custom', from: `${MONTH}-01`, to: `${new Date(NOW).toISOString().slice(0, 10)}` }, compare: 'off' });
    if (trend.bucket === 'month') expect(trend.points[0]).toMatchObject({ leakIls: LEAK / 100 });
  });

  it('"ask" and the chain', async () => {
    const ctx = { db, restaurantId: A.restaurantId, role: 'owner', now: NOW, locale: 'he' } as never;
    for (const tool of ['leak_hero', 'leak_report']) {
      const out = await runTool(tool, { month: MONTH }, ctx);
      expect(JSON.stringify(out.data)).toContain('777.77');
      expect(JSON.stringify(out.data)).toContain('11111');
      // What waited at the closing is not what waits today, so it is not said; the day of the closing is.
      expect(JSON.stringify(out.data)).toContain(CLOSED_AT);
      expect(JSON.stringify(out.data)).not.toMatch(/pendingLinkCount|awaitingQuestionCount/);
    }
    // The first day of the month after: "this month" is over, the month before is the whole closed one.
    const before = await leakComparison(db, A.restaurantId, NOW, 'he', -1);
    expect(before.cur.leakIls).toBe(LEAK / 100);
    const inTheMonth = new Date(`${MONTH}-15T10:00:00Z`);
    expect((await offlineAnswer(db, A.restaurantId, 'כמה דלף החודש?', inTheMonth, 'he', 'owner')).facts).toMatchObject({ leakIls: LEAK / 100 });
    expect((await offlineAnswer(db, A.restaurantId, 'איזה ספק הכי דולף?', inTheMonth, 'he', 'owner')).facts).toMatchObject({ leakIls: LEAK / 100 });
    const snap = await computeBranchSnapshot(db, A.restaurantId, 'A', { spec: { period: 'last_month', now: NOW }, trendMonths: 2 });
    expect(snap).toMatchObject({ leakIls: LEAK / 100, spendIls: SPEND / 100, leakPct: SHARE });
    expect(snap.trend.find((m) => m.month === MONTH)).toMatchObject({ leakIls: LEAK / 100, spendIls: SPEND / 100 });
  });

  it('the monthly report: page, e-mail, WhatsApp and PDF carry the closed number, its day and the corrections', async () => {
    const c = callerFor(A);
    const p = await c.monthlyReport.preview({ month: MONTH, locale: 'he' });
    expect(p.data).toMatchObject({ leakAgorot: LEAK, spendAgorot: SPEND, leakPct: SHARE });
    expect(p.data.topSuppliers.map((s) => s.leakAgorot)).toEqual([LEAK]);
    expect(p.close).toMatchObject({ state: 'closed', closedAt: CLOSED_AT, leakAgorot: LEAK, correctionsAgorot: -100 });
    if (p.close.state !== 'closed') throw new Error(p.close.state);
    // A change and its reversal are two rows.
    expect(p.close.corrections.map((x) => x.deltaAgorot)).toEqual([-7000, 7000, -100]);
    for (const text of [p.email.text, p.email.html, p.whatsapp]) {
      expect(text).toContain('778'); // these three print whole shekels
      expect(text).toContain('תיקונים');
    }
    expect((await c.monthlyReport.pdf({ month: MONTH, locale: 'he' })).base64.length).toBeGreaterThan(100);
    const b = await c.monthlyReport.breakdown({ month: MONTH });
    expect(b.hero.leakIls).toBe(LEAK / 100);
    expect(b.path.heroAgorot).toBe(LEAK);
    expect(b.pathToday?.heroAgorot).toBe(0);
  });

  it('what was asked for is live, and the stored e-mail stays as it was sent', async () => {
    const live = await computeMonthlyReport(db, A.restaurantId, MONTH);
    expect(live.claimedAgorot).toBe(0);
    await db.insert(monthlyReports).values({ restaurantId: A.restaurantId, month: `${MONTH}-01`, snapshot: { ...live, leakAgorot: 424200, closed: undefined } as never, sentAt: NOW } as never);
    const p = await callerFor(A).monthlyReport.preview({ month: MONTH, locale: 'he' });
    expect(p.data.leakAgorot).toBe(LEAK);
    expect(p.sent).toMatchObject({ leakAgorot: 424200 });
    expect(p.email.text).toContain('4,242');
    expect(p.email.text).not.toContain('תיקונים');
  });

  it('what to do next is what waits today, not what waited at the closing', async () => {
    const { nextActions } = await computeMonthlyReport(db, A.restaurantId, MONTH);
    const waits = nextActions.filter((a) => ['linkPending', 'finishCounts', 'answerQuestions'].includes(a.code));
    expect(waits).toEqual([]);
  });

  it('the month-close page says the same as the report', async () => {
    const c = callerFor(A);
    const { gapsClose } = await c.close.checklist({ month: MONTH });
    expect(gapsClose).toEqual((await c.monthlyReport.preview({ month: MONTH, locale: 'he' })).close);
  });
});

describe('attack: the closed month of another restaurant', () => {
  it("B sees its own live month, with nothing of A's closing", async () => {
    const c = callerFor(B);
    const all = [
      await c.owner.leakHero({ monthOffset: -1 }),
      await c.owner.leakReport({ month: MONTH, restaurantId: A.restaurantId } as never),
      await c.monthlyReport.preview({ month: MONTH, locale: 'he', restaurantId: A.restaurantId } as never),
      await c.monthlyReport.breakdown({ month: MONTH }),
      await c.close.checklist({ month: MONTH }),
    ];
    expect(JSON.stringify(all)).not.toContain('777.77');
    expect(JSON.stringify(all)).not.toContain(String(LEAK));
    expect(JSON.stringify(all)).not.toContain(A.supplierName);
    expect((await computeLeakHero(db, B.restaurantId, { monthOffset: -1 })).closedAt).toBeUndefined();
  });

  for (const role of ['receiver', 'chef'] as const) {
    it(`${role}: the hero without ₪, and nothing else of the closing`, async () => {
      const c = callerFor(A, role);
      const hero = await c.owner.leakHero({ monthOffset: -1 });
      expect(hero).toMatchObject({ leakIls: null, spendIls: null, leakPct: null });
      expect(JSON.stringify(hero)).not.toContain('777');
      await expect(c.owner.leakReport({ month: MONTH })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.owner.leakReportExport({ month: MONTH, locale: 'he' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.monthlyReport.preview({ month: MONTH, locale: 'he' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.close.checklist({ month: MONTH })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  }
});
