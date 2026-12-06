import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDb,
  discrepancies,
  invoices,
  matchRuns,
  recoveryClaims,
  recoveryEvents,
  restaurants,
  sql,
  suppliers,
  testDbUrl,
  invoiceLines,
} from '@restomatch/db';
import { computeLeakHero } from '../leak-hero';
import * as views from '../leak-views';
import { computeLeakSummary } from '../leak-views';
import {
  caughtBefore,
  computeLeakLedger,
  computeLeakPartition,
  dayIn,
  parseBasis,
  partitionOf,
  type LeakLedgerRow,
} from '../leak-ledger';
import { computeLeakBreakdown } from '../leak-hero';
import { MONEY_STATES, type ClaimStatus } from '../decisions';
import { computeLeakReport } from '../leak-report';
import { computeBranchSnapshot } from '../chain';
import { computeClaimedIls } from '../leak-hero';
import { computeOwnerKpis } from '../owner-kpis';

const db = createDb(testDbUrl());

async function resetDb() {
  await db.delete(recoveryEvents);
  await db.delete(recoveryClaims);
  await db.delete(discrepancies);
  await db.delete(matchRuns);
  await db.delete(invoiceLines);
  await db.delete(invoices);
  await db.delete(suppliers);
  await db.delete(restaurants);
}

beforeEach(resetDb);
afterAll(resetDb);

const NOW = new Date('2026-10-15T09:00:00Z');
const THIS_MONTH = new Date('2026-10-10T08:00:00Z');
const LAST_MONTH = new Date('2026-09-20T08:00:00Z');
const SPEC = { period: 'this_month' as const, now: NOW };

type Status = 'open' | 'accepted' | 'rejected' | 'escalated' | 'resolved';
interface D {
  type: (typeof discrepancies.$inferInsert)['type'];
  severity?: 'info' | 'warn' | 'block';
  delta: string | null;
  status?: Status;
  /** A person decided (resolved_at set). Default: true for any decided status except a tolerated accept. */
  decidedAt?: Date | null;
  createdAt?: Date;
  claim?: { status: ClaimStatus; amountAgorot: number; creditedAgorot?: number };
  /** The engine auto-approved it (an approval rule, no person): the system decision `tolerate`. */
  tolerated?: boolean;
}

async function setup() {
  const [r] = await db.insert(restaurants).values({ name: 'Ledger Bistro' }).returning();
  const [s] = await db
    .insert(suppliers)
    .values({ restaurantId: r!.id, name: 'ירקות השרון' })
    .returning();
  let n = 0;
  async function invoice(opts: {
    date?: Date;
    inclVat: string;
    status?: 'matched' | 'paid' | 'approved';
    paidAt?: Date;
    d: D[];
  }) {
    n += 1;
    const [inv] = await db
      .insert(invoices)
      .values({
        restaurantId: r!.id,
        supplierId: s!.id,
        invoiceNumber: `L-${n}`,
        invoiceDate: opts.date ?? THIS_MONTH,
        totalExclVat: opts.inclVat,
        totalInclVat: opts.inclVat,
        status: opts.status ?? 'matched',
        source: 'manual',
        ...(opts.paidAt ? { updatedAt: opts.paidAt } : {}),
      })
      .returning();
    const [mr] = await db
      .insert(matchRuns)
      .values({
        restaurantId: r!.id,
        invoiceId: inv!.id,
        overallStatus: 'major',
        totalDiscrepancyAmount: '0',
      })
      .returning();
    let k = 0;
    const ids: string[] = [];
    for (const d of opts.d) {
      k += 1;
      const status = d.status ?? 'open';
      const decided = status !== 'open' && status !== 'escalated';
      const resolvedAt =
        d.decidedAt !== undefined ? d.decidedAt : decided ? new Date('2026-10-11T08:00:00Z') : null;
      const [row] = await db
        .insert(discrepancies)
        .values({
          matchRunId: mr!.id,
          restaurantId: r!.id,
          type: d.type,
          severity: d.severity ?? 'warn',
          deltaAmount: d.delta,
          resolutionStatus: status,
          resolvedAt: d.tolerated ? null : resolvedAt,
          ruleId: d.tolerated ? 'minor-info' : null,
          // Distinct, ordered creation times (the allocator's order).
          createdAt: d.createdAt ?? new Date(Date.UTC(2026, 9, 10, 9, 0, k)),
        })
        .returning();
      ids.push(row!.id);
      if (d.claim) {
        await db.insert(recoveryClaims).values({
          restaurantId: r!.id,
          discrepancyId: row!.id,
          supplierId: s!.id,
          invoiceId: inv!.id,
          status: d.claim.status,
          amountAgorot: d.claim.amountAgorot,
          creditedAgorot: d.claim.creditedAgorot ?? 0,
        });
      }
    }
    return { invoiceId: inv!.id, ids };
  }
  return { rid: r!.id, invoice };
}

/** Train-B #211 takes MISSING_ON_INVOICE out of the hero; main counts it until Tue 10.11. */
const HERO_HAS_211 = (
  ((views as Record<string, unknown>).LEAK_EXCLUDED_TYPES as readonly string[] | undefined) ?? []
).includes('MISSING_ON_INVOICE');

const heroAgorot = async (rid: string) =>
  Math.round((await computeLeakHero(db, rid, { now: NOW })).leakIls * 100);

describe('leak ledger · the money-state partition [G-14]', () => {
  it('Σ states = hero leak to the agora, every row in exactly one state', async () => {
    const { rid, invoice } = await setup();
    // Unpaid invoice: undecided, accepted (no claim yet), waived, tolerated, and two non-leak rows.
    await invoice({
      inclVat: '1000.00',
      d: [
        { type: 'PRICE_HIGHER', delta: '100.00' },
        { type: 'QTY_SHORT', delta: '50.00', status: 'accepted' },
        { type: 'UNIT_MISMATCH', delta: '20.00', status: 'rejected' },
        { type: 'PRICE_HIGHER', delta: '5.00', status: 'accepted', tolerated: true },
        // An accept with no person AND no engine rule (legacy / seeded) stays a plain accept.
        { type: 'QTY_SHORT', delta: '2.00', status: 'accepted', decidedAt: null },
        { type: 'PRICE_HIGHER', severity: 'info', delta: '9.00' },
        { type: 'PRICE_LOWER', delta: '7.00' },
        { type: 'QTY_OVER', delta: '3.33', status: 'escalated' },
      ],
    });
    // Paid invoice: claims in each status.
    const paidAt = new Date('2026-10-12T08:00:00Z');
    const claim = (status: ClaimStatus, a: number, c = 0) => ({
      status,
      amountAgorot: a,
      creditedAgorot: c,
    });
    await invoice({
      inclVat: '2000.00',
      status: 'paid',
      paidAt,
      d: [
        { type: 'QTY_SHORT', delta: '10.00', status: 'accepted', claim: claim('claimed', 1000) },
        {
          type: 'QTY_SHORT',
          delta: '11.00',
          status: 'accepted',
          claim: claim('letter_sent', 1100),
        },
        {
          type: 'QTY_SHORT',
          delta: '12.00',
          status: 'accepted',
          claim: claim('acknowledged', 1200),
        },
        { type: 'QTY_SHORT', delta: '13.00', status: 'accepted', claim: claim('disputed', 1300) },
        {
          type: 'QTY_SHORT',
          delta: '14.00',
          status: 'accepted',
          claim: claim('credited', 1400, 1400),
        },
        {
          type: 'QTY_SHORT',
          delta: '15.00',
          status: 'resolved',
          claim: claim('recovered', 1500, 1500),
        },
        {
          type: 'QTY_SHORT',
          delta: '16.00',
          status: 'rejected',
          claim: claim('written_off', 1600, 0),
        },
        { type: 'MISSING_ON_INVOICE', delta: '17.00', status: 'accepted' },
        { type: 'QTY_SHORT', delta: '18.00', status: 'accepted' },
      ],
    });
    // Last month: out of this month's partition.
    await invoice({
      date: LAST_MONTH,
      inclVat: '500.00',
      d: [{ type: 'PRICE_HIGHER', delta: '44.00' }],
    });

    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p.states).toEqual({
      undecided: 10000 + 333,
      to_offset: 5000 + 200,
      to_send: 1000 + 1800,
      requested: 1100 + 1200,
      disputed: 1300,
      credited: 1400,
      recovered: 1500,
      waived: 2000 + 500 + 1600, // never MISSING_ON_INVOICE (owner 31.10)
    });
    // Σ states = the post-#211 hero to the agora; before #211 main's hero still adds the ₪17.00.
    const missing = HERO_HAS_211 ? 0 : 1700;
    expect(p.heroAgorot).toBe(await heroAgorot(rid));
    expect(p.heroAgorot - missing).toBe(p.totalAgorot);
    expect(p.driftAgorot).toBe(missing);
    expect(p.rowCount).toBe(14); // info, PRICE_LOWER and MISSING_ON_INVOICE never enter
    expect(Object.keys(p.states).sort()).toEqual([...MONEY_STATES].sort());

    const last = await computeLeakPartition(db, rid, { period: 'last_month', now: NOW });
    expect(last).toMatchObject({ totalAgorot: 4400, heroAgorot: 4400, driftAgorot: 0 });
    expect(last.states.undecided).toBe(4400);
  });

  it('is tenant-scoped: another restaurant’s discrepancies, claims and ₪ never enter the partition', async () => {
    const a = await setup();
    const b = await setup();
    await a.invoice({ inclVat: '1000.00', d: [{ type: 'PRICE_HIGHER', delta: '10.00' }] });
    const bInv = await b.invoice({
      inclVat: '1000.00',
      d: [
        {
          type: 'QTY_SHORT',
          delta: '99.00',
          status: 'accepted',
          claim: { status: 'claimed', amountAgorot: 9900 },
        },
      ],
    });
    const rows = await computeLeakLedger(db, a.rid, SPEC);
    expect(rows.map((r) => r.invoiceId)).not.toContain(bInv.invoiceId);
    expect(rows.some((r) => bInv.ids.includes(r.discrepancyId) || r.claimId != null)).toBe(false);
    const p = await computeLeakPartition(db, a.rid, SPEC);
    expect(p).toMatchObject({ totalAgorot: 1000, heroAgorot: 1000, driftAgorot: 0 });
    expect((await computeLeakPartition(db, b.rid, SPEC)).states.to_offset).toBe(9900);
  });

  it('the canary scenarios, persisted: ₪32.00 and ₪5.63 to the agora', async () => {
    // Hand-computed numbers of packages/matching leak-canary (read-only use; files untouched).
    const { rid, invoice } = await setup();
    await invoice({
      inclVat: '93.60',
      d: [
        { type: 'QTY_SHORT', severity: 'warn', delta: '16.00' },
        { type: 'PRICE_HIGHER', severity: 'block', delta: '16.00' },
      ],
    });
    await invoice({
      inclVat: '35.10',
      d: [{ type: 'PRICE_HIGHER', severity: 'block', delta: '5.63' }],
    });
    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p).toMatchObject({ totalAgorot: 3200 + 563, heroAgorot: 3763, driftAgorot: 0 });
    expect(p.states.undecided).toBe(3763);
  });

  it('one allocator: a claim holds its persisted amount first; undecided rows get only what is left', async () => {
    const { rid, invoice } = await setup();
    // Cap ₪100. The undecided row is OLDER, but the claimed row holds its ₪50 first.
    await invoice({
      inclVat: '100.00',
      d: [
        { type: 'PRICE_HIGHER', delta: '80.00', createdAt: new Date('2026-10-10T09:00:00Z') },
        {
          type: 'QTY_SHORT',
          delta: '50.00',
          status: 'accepted',
          createdAt: new Date('2026-10-10T09:05:00Z'),
          claim: { status: 'claimed', amountAgorot: 5000 },
        },
      ],
    });
    const rows = await computeLeakLedger(db, rid, SPEC);
    const by = Object.fromEntries(rows.map((r) => [r.type, r]));
    expect(by.QTY_SHORT).toMatchObject({
      tier: 1,
      cappedAgorot: 5000,
      moneyState: 'to_offset',
      claimAmountAgorot: 5000,
    });
    expect(by.PRICE_HIGHER).toMatchObject({
      tier: 3,
      rawAgorot: 8000,
      cappedAgorot: 5000,
      moneyState: 'undecided',
    });
    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p).toMatchObject({ totalAgorot: 10000, heroAgorot: 10000, driftAgorot: 0 });
  });

  it('a duplicate bills the whole invoice: the cap binds and later rows get nothing', async () => {
    const { rid, invoice } = await setup();
    await invoice({
      inclVat: '585.00',
      d: [
        { type: 'DUPLICATE_INVOICE', severity: 'block', delta: '585.00', status: 'accepted' },
        { type: 'PRICE_HIGHER', delta: '40.00' },
      ],
    });
    const rows = await computeLeakLedger(db, rid, SPEC);
    expect(rows.map((r) => [r.type, r.cappedAgorot, r.moneyState])).toEqual([
      ['DUPLICATE_INVOICE', 58500, 'to_offset'],
      ['PRICE_HIGHER', 0, 'undecided'],
    ]);
    expect((await computeLeakPartition(db, rid, SPEC)).driftAgorot).toBe(0);
  });

  it('MISSING_ON_INVOICE never enters the partition, whatever was decided (owner 31.10)', async () => {
    const { rid, invoice } = await setup();
    await invoice({
      inclVat: '1000.00',
      d: [
        { type: 'MISSING_ON_INVOICE', delta: '17.00' },
        { type: 'MISSING_ON_INVOICE', delta: '18.00', status: 'accepted' },
        { type: 'MISSING_ON_INVOICE', delta: '19.00', status: 'rejected' },
        { type: 'PRICE_HIGHER', delta: '10.00' },
      ],
    });
    const rows = await computeLeakLedger(db, rid, SPEC);
    expect(rows.map((r) => r.type)).toEqual(['PRICE_HIGHER']);
    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p.totalAgorot).toBe(1000);
    expect(p.driftAgorot).toBe(HERO_HAS_211 ? 0 : 1700 + 1800 + 1900);
  });

  it('"not a duplicate" leaves the ledger, like the hero', async () => {
    const { rid, invoice } = await setup();
    await invoice({
      inclVat: '585.00',
      d: [{ type: 'DUPLICATE_INVOICE', delta: '585.00', status: 'rejected' }],
    });
    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p).toMatchObject({ rowCount: 0, totalAgorot: 0, heroAgorot: 0, driftAgorot: 0 });
  });

  it('a written-off claim with part credited: credited for what came back, waived for the rest', async () => {
    const { rid, invoice } = await setup();
    await invoice({
      inclVat: '1000.00',
      d: [
        {
          type: 'QTY_SHORT',
          delta: '100.00',
          status: 'accepted',
          claim: { status: 'written_off', amountAgorot: 10000, creditedAgorot: 3000 },
        },
      ],
    });
    const [row] = await computeLeakLedger(db, rid, SPEC);
    expect(row).toMatchObject({
      moneyState: 'credited',
      cappedAgorot: 10000,
      writtenOffAgorot: 7000,
    });
    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p.states).toMatchObject({ credited: 3000, waived: 7000 });
    expect(p).toMatchObject({ totalAgorot: 10000, heroAgorot: 10000, driftAgorot: 0 });
  });

  it('drift that cancels across invoices still shows (Σ|drift| per invoice)', () => {
    const row = (invoiceId: string, cappedAgorot: number) =>
      ({
        invoiceId,
        cappedAgorot,
        writtenOffAgorot: 0,
        moneyState: 'undecided',
        caughtBeforePayment: true,
        paidSource: null,
      }) as unknown as LeakLedgerRow;
    const p = partitionOf(
      [row('A', 10000), row('B', 0)],
      new Map([
        ['A', 7000],
        ['B', 3000],
      ]),
    );
    expect(p).toMatchObject({
      totalAgorot: 10000,
      heroAgorot: 10000,
      driftAgorot: 0,
      absDriftAgorot: 6000,
      driftInvoiceCount: 2,
    });
  });

  it('drift is reported, never hidden: a claim holding less than |Δ| while the cap is free', async () => {
    const { rid, invoice } = await setup();
    await invoice({
      inclVat: '1000.00',
      d: [
        {
          type: 'QTY_SHORT',
          delta: '50.00',
          status: 'accepted',
          claim: { status: 'claimed', amountAgorot: 3000 },
        },
      ],
    });
    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p).toMatchObject({ totalAgorot: 3000, heroAgorot: 5000, driftAgorot: 2000 });
  });

  it('agrees with the view summary for any period', async () => {
    const { rid, invoice } = await setup();
    await invoice({
      date: LAST_MONTH,
      inclVat: '70.00',
      d: [{ type: 'PRICE_HIGHER', delta: '90.00' }],
    });
    await invoice({
      inclVat: '300.00',
      d: [{ type: 'QTY_SHORT', delta: '12.34', status: 'accepted' }],
    });
    for (const period of ['this_month', 'last_month', 'ytd', 'last_12m'] as const) {
      const spec = { period, now: NOW };
      const p = await computeLeakPartition(db, rid, spec);
      const summary = await computeLeakSummary(db, rid, spec);
      expect(p.totalAgorot).toBe(Math.round(summary.leakIls * 100));
      expect(p.driftAgorot).toBe(0);
    }
  });
});

describe('caught before payment = detection or decision precedes paid_at [G-14]', () => {
  it('measures by time, not by today’s status (interim paid_at = updated_at of a paid invoice)', async () => {
    const { rid, invoice } = await setup();
    const paidAt = new Date('2026-10-12T08:00:00Z');
    await invoice({
      inclVat: '1000.00',
      status: 'paid',
      paidAt,
      d: [
        // Detected before payment → caught, though the invoice is paid now.
        { type: 'PRICE_HIGHER', delta: '10.00', createdAt: new Date('2026-10-11T08:00:00Z') },
        // Detected after payment (a re-match) → not caught.
        { type: 'QTY_SHORT', delta: '20.00', createdAt: new Date('2026-10-13T08:00:00Z') },
      ],
    });
    await invoice({ inclVat: '1000.00', d: [{ type: 'QTY_OVER', delta: '30.00' }] }); // unpaid → caught
    const rows = await computeLeakLedger(db, rid, SPEC);
    const by = Object.fromEntries(rows.map((r) => [r.type, r]));
    expect(by.PRICE_HIGHER).toMatchObject({
      invoicePaid: true,
      paidAt: paidAt.toISOString(),
      caughtBeforePayment: true,
    });
    expect(by.QTY_SHORT).toMatchObject({
      invoicePaid: true,
      caughtBeforePayment: false,
      moneyState: 'undecided',
    });
    expect(by.QTY_OVER).toMatchObject({
      invoicePaid: false,
      paidAt: null,
      caughtBeforePayment: true,
    });
    expect(by.PRICE_HIGHER!.paidSource).toBe('interim');
    expect(by.QTY_OVER!.paidSource).toBeNull();
    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p.caughtBeforePaymentAgorot).toBe(4000);
    // The ₪10 resting on the interim updated_at pay day is reported as an estimate.
    expect(p.caughtOnInterimPaidAgorot).toBe(1000);
  });

  it('caughtBefore compares Israel calendar days: same day as the payment = not caught', () => {
    // paid_at = the business pay day stored as Israel midnight: 12.10 00:00 IL = 11.10 21:00Z.
    const paid = '2026-10-11T21:00:00.000Z';
    expect(dayIn(paid, 'Asia/Jerusalem')).toBe('2026-10-12');
    expect(caughtBefore('2026-10-11T20:59:00.000Z', null, paid)).toBe(true); // 11.10 23:59 IL
    expect(caughtBefore('2026-10-11T21:00:00.000Z', null, paid)).toBe(false); // 12.10 00:00 IL, the pay day
    expect(caughtBefore('2026-10-12T15:00:00.000Z', null, paid)).toBe(false); // later the same day
    // The decision alone can precede the pay day.
    expect(caughtBefore('2026-10-13T00:00:00.000Z', '2026-10-10T00:00:00.000Z', paid)).toBe(true);
    expect(caughtBefore('2026-10-13T00:00:00.000Z', null, null)).toBe(true);
  });

  it('PAID_SOURCE: the payment ledger wins once it has allocations (covering payment day); else paid_at', async () => {
    const { rid, invoice } = await setup();
    // Status paid with a late updated_at — the ledger must override it.
    const a = await invoice({
      inclVat: '100.00',
      status: 'paid',
      paidAt: new Date('2026-10-20T08:00:00Z'),
      d: [{ type: 'PRICE_HIGHER', delta: '10.00', createdAt: new Date('2026-10-12T08:00:00Z') }],
    });
    const b = await invoice({ inclVat: '100.00', d: [{ type: 'QTY_SHORT', delta: '20.00' }] }); // half paid
    const c = await invoice({ inclVat: '100.00', d: [{ type: 'QTY_OVER', delta: '30.00' }] }); // no allocations
    const e = await invoice({ inclVat: '100.00', d: [{ type: 'UNIT_MISMATCH', delta: '10.00' }] }); // short-paid
    const [sup] = (await db.execute(
      sql`SELECT supplier_id FROM invoices WHERE id = ${a.invoiceId}`,
    )) as unknown as Array<{
      supplier_id: string;
    }>;
    // Schema-tolerant: G-03 / H-03 (0071) already create payment_deductions (with a NO ACTION FK
    // to invoices); H-04 will add payments / payment_invoices. Create only the missing tables;
    // afterwards delete just this test's rows from a table a migration owns (FK order), and drop
    // only the tables this test created.
    const tableExists = async (name: string) =>
      (
        (await db.execute(
          sql`SELECT to_regclass(${`public.${name}`}) IS NOT NULL AS ok`,
        )) as unknown as Array<{ ok: boolean }>
      )[0]!.ok;
    const PAYMENT_TABLES = ['payment_deductions', 'payment_invoices', 'payments'] as const; // FK order (children first)
    const existed = Object.fromEntries(
      await Promise.all(PAYMENT_TABLES.map(async (t) => [t, await tableExists(t)] as const)),
    ) as Record<(typeof PAYMENT_TABLES)[number], boolean>;
    await db.execute(sql`CREATE TABLE IF NOT EXISTS payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL, supplier_id uuid NOT NULL,
      paid_on date NOT NULL, amount_agorot bigint NOT NULL, method varchar(16) NOT NULL)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS payment_invoices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL, payment_id uuid NOT NULL,
      invoice_id uuid NOT NULL, amount_agorot bigint NOT NULL)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS payment_deductions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL, invoice_id uuid NOT NULL,
      amount_agorot bigint NOT NULL)`);
    try {
      const pay = async (on: string, inv: string, agorot: number) => {
        const [p] =
          (await db.execute(sql`INSERT INTO payments (restaurant_id, supplier_id, paid_on, amount_agorot, method)
          VALUES (${rid}, ${sup!.supplier_id}, ${on}::date, ${agorot}, 'bank_transfer') RETURNING id`)) as unknown as Array<{
            id: string;
          }>;
        await db.execute(sql`INSERT INTO payment_invoices (restaurant_id, payment_id, invoice_id, amount_agorot)
          VALUES (${rid}, ${p!.id}, ${inv}, ${agorot})`);
      };
      // A: two payments; the one that covers the ₪100 is on 13.10 (after 12.10 detection → caught).
      await pay('2026-10-11', a.invoiceId, 4000);
      await pay('2026-10-13', a.invoiceId, 6000);
      await pay('2026-10-11', b.invoiceId, 5000);
      // E: ₪10 offset before payment, ₪90 paid on 14.10 → paid on 14.10 (not parked unpaid forever).
      await db.execute(sql`INSERT INTO payment_deductions (restaurant_id, invoice_id, amount_agorot)
        VALUES (${rid}, ${e.invoiceId}, 1000)`);
      await pay('2026-10-14', e.invoiceId, 9000);
      const rows = await computeLeakLedger(db, rid, SPEC);
      const by = Object.fromEntries(rows.map((r) => [r.invoiceId, r]));
      expect(by[a.invoiceId]).toMatchObject({
        invoicePaid: true,
        paidAt: '2026-10-12T21:00:00.000Z',
        caughtBeforePayment: true,
        paidSource: 'ledger',
      });
      expect(by[b.invoiceId]).toMatchObject({
        invoicePaid: false,
        paidAt: null,
        moneyState: 'undecided',
      });
      expect(by[c.invoiceId]).toMatchObject({ invoicePaid: false, paidAt: null });
      expect(by[e.invoiceId]).toMatchObject({
        invoicePaid: true,
        paidAt: '2026-10-13T21:00:00.000Z',
      });
    } finally {
      for (const t of PAYMENT_TABLES) {
        if (existed[t])
          await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE restaurant_id = ${rid}`);
        else await db.execute(sql`DROP TABLE IF EXISTS ${sql.identifier(t)}`);
      }
    }
  });

  it('the breakdown marks tolerance rows the engine auto-approved (owner M7)', async () => {
    const { rid, invoice } = await setup();
    await invoice({
      inclVat: '1000.00',
      d: [
        { type: 'PRICE_HIGHER', delta: '5.00', status: 'accepted', tolerated: true },
        { type: 'QTY_SHORT', delta: '6.00', status: 'accepted', decidedAt: null },
      ],
    });
    const [inv] = await computeLeakBreakdown(db, rid, { now: NOW });
    const t = Object.fromEntries(inv!.lines.map((l) => [l.type, l.tolerated]));
    expect(t).toEqual({ PRICE_HIGHER: true, QTY_SHORT: false });
  });

  it('reads invoices.paid_at and discrepancies.basis once H-03 / G-03 add them (same SQL)', async () => {
    const { rid, invoice } = await setup();
    const { invoiceId, ids } = await invoice({
      inclVat: '1000.00',
      d: [{ type: 'PRICE_HIGHER', delta: '10.00' }],
    });
    // Schema-tolerant: H-03 (0072) may already have added paid_at (+ paid_amount, with the
    // invoices_paid_pair_check "both NULL or both set"), G-03 may have added basis. Add only
    // what is missing, set paid_amount with paid_at when it exists, and drop only what this
    // test added — never a migration's column.
    const existing = async (table: string, column: string) =>
      (
        (await db.execute(sql`SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${column}`)) as unknown as unknown[]
      ).length > 0;
    const addedPaidAt = !(await existing('invoices', 'paid_at'));
    const addedBasis = !(await existing('discrepancies', 'basis'));
    if (addedPaidAt) await db.execute(sql`ALTER TABLE invoices ADD COLUMN paid_at timestamptz`);
    if (addedBasis) await db.execute(sql`ALTER TABLE discrepancies ADD COLUMN basis jsonb`);
    const hasPaidAmount = await existing('invoices', 'paid_amount');
    try {
      // paid_at wins over the status fallback, even for an invoice not marked paid.
      if (hasPaidAmount) {
        await db.execute(
          sql`UPDATE invoices SET paid_at = '2026-10-09T08:00:00Z', paid_amount = total_incl_vat WHERE id = ${invoiceId}`,
        );
      } else {
        await db.execute(
          sql`UPDATE invoices SET paid_at = '2026-10-09T08:00:00Z' WHERE id = ${invoiceId}`,
        );
      }
      await db.execute(
        sql`UPDATE discrepancies SET basis = ${JSON.stringify({ source: 'po', qtyUsed: 2, unitPriceUsed: 5 })}::jsonb WHERE id = ${ids[0]!}`,
      );
      const [row] = await computeLeakLedger(db, rid, SPEC);
      expect(row).toMatchObject({
        invoicePaid: true,
        paidAt: '2026-10-09T08:00:00.000Z',
        caughtBeforePayment: false,
        paidSource: 'paid_at',
      });
      expect(row!.basis).toEqual({ source: 'po', qtyUsed: 2, unitPriceUsed: 5 });
    } finally {
      if (addedPaidAt) await db.execute(sql`ALTER TABLE invoices DROP COLUMN IF EXISTS paid_at`);
      if (addedBasis) await db.execute(sql`ALTER TABLE discrepancies DROP COLUMN IF EXISTS basis`);
    }
  });

  it('parseBasis: an object or null', () => {
    expect(parseBasis(null)).toBeNull();
    expect(parseBasis('[1]')).toBeNull();
    expect(parseBasis('{"source":"gr"}')).toEqual({ source: 'gr' });
    expect(parseBasis(3)).toBeNull();
  });
});

describe('G-14 Q3 · every screen counts the same shekel the same way', () => {
  it('hero recovered, leak report open/claimed/waived, owner savings and the partition agree; tolerated = waived', async () => {
    const { rid, invoice } = await setup();
    await invoice({
      inclVat: '1000.00',
      d: [
        // The engine auto-approved it within tolerance (owner M7): waived, never claimed.
        { type: 'PRICE_HIGHER', delta: '5.00', status: 'accepted', tolerated: true },
        { type: 'QTY_SHORT', delta: '6.00', status: 'accepted' },
        { type: 'QTY_OVER', delta: '7.00', status: 'open' },
        { type: 'UNORDERED_ITEM', delta: '8.00', status: 'rejected' },
      ],
    });

    const hero = await computeLeakHero(db, rid, { now: NOW });
    expect(hero.leakIls).toBe(26);
    expect(hero.recoveredIls).toBe(6);

    const report = await computeLeakReport(db, rid, '2026-10');
    expect(report.status).toMatchObject({
      stillOpenIls: 7,
      stillOpenCount: 1,
      claimedIls: 6,
      claimedCount: 1,
      waivedIls: 13,
      waivedCount: 2,
      creditRequestSuppliers: 1,
    });

    const kpis = await computeOwnerKpis(db, rid, { now: NOW });
    expect(kpis.monthSavingsCapturedIls).toBe(6);

    const p = await computeLeakPartition(db, rid, SPEC);
    expect(p.driftAgorot).toBe(0);
    expect(p.states.undecided).toBe(Math.round(report.status.stillOpenIls * 100));
    expect(p.states.waived).toBe(Math.round(report.status.waivedIls * 100));
    const claimStates =
      p.states.to_offset +
      p.states.to_send +
      p.states.requested +
      p.states.disputed +
      p.states.credited +
      p.states.recovered;
    expect(claimStates).toBe(Math.round(hero.recoveredIls * 100));
    expect(claimStates).toBe(Math.round(report.status.claimedIls * 100));

    // The chain page's "התבקש מהספקים" reads the same rule (not leak-views' status list).
    expect(await computeClaimedIls(db, rid, SPEC)).toBe(6);
    const snap = await computeBranchSnapshot(db, rid, 'Ledger Bistro', {
      spec: SPEC,
      trendMonths: 1,
    });
    expect(snap.claimedIls).toBe(6);
  });

  it('the report tiles are the capped money states: open + claimed + waived = hero leak, even when a cap binds', async () => {
    const { rid, invoice } = await setup();
    // Cap binds below the raw leak: ₪8 total, ₪10 claim + ₪5 open + ₪4 waived raw.
    await invoice({
      inclVat: '8.00',
      d: [
        { type: 'QTY_SHORT', delta: '10.00', status: 'accepted' },
        { type: 'QTY_OVER', delta: '5.00', status: 'open' },
        { type: 'UNORDERED_ITEM', delta: '4.00', status: 'rejected' },
      ],
    });
    // A zero total and a NULL total cap everything at ₪0 (the hero's rule).
    await invoice({
      inclVat: '0.00',
      d: [
        { type: 'QTY_SHORT', delta: '10.00', status: 'accepted' },
        { type: 'QTY_OVER', delta: '5.00' },
      ],
    });
    const { invoiceId: nullTotal } = await invoice({
      inclVat: '1.00',
      d: [{ type: 'QTY_SHORT', delta: '7.00', status: 'accepted' }],
    });
    await db.execute(
      sql`UPDATE invoices SET total_incl_vat = NULL, total_excl_vat = NULL WHERE id = ${nullTotal}`,
    );

    const hero = await computeLeakHero(db, rid, { now: NOW });
    expect(hero.leakIls).toBe(8);
    const { status } = await computeLeakReport(db, rid, '2026-10');
    // Claims take the cap first: ₪8 claimed, nothing left for the open or waived lines.
    expect([status.claimedIls, status.stillOpenIls, status.waivedIls]).toEqual([8, 0, 0]);
    expect(Math.round((status.claimedIls + status.stillOpenIls + status.waivedIls) * 100)).toBe(
      Math.round(hero.leakIls * 100),
    );
    expect(status.claimedIls).toBe(hero.recoveredIls);
  });

  it('S4–S7: "claimed" has one basis (the ledger claim states) on every screen; found = hero leak', async () => {
    const { rid, invoice } = await setup();
    // S4: a live claim held at a binding cap (₪8 invoice, ₪10 accepted, claim ₪8).
    await invoice({
      inclVat: '8.00',
      d: [
        {
          type: 'QTY_SHORT',
          delta: '10.00',
          status: 'accepted',
          claim: { status: 'claimed', amountAgorot: 800 },
        },
      ],
    });
    // S5: a live claim on a row a person later rejected (letter already sent) + an accepted ₪3.
    await invoice({
      inclVat: '1000.00',
      d: [
        {
          type: 'PRICE_HIGHER',
          delta: '6.00',
          status: 'rejected',
          claim: { status: 'letter_sent', amountAgorot: 600 },
        },
        { type: 'QTY_OVER', delta: '3.00', status: 'accepted' },
      ],
    });
    // S6: written off after ₪4 of ₪10 came back → ₪4 claimed (credited), ₪6 waived.
    await invoice({
      inclVat: '1000.00',
      d: [
        {
          type: 'UNIT_MISMATCH',
          delta: '10.00',
          status: 'accepted',
          claim: { status: 'written_off', amountAgorot: 1000, creditedAgorot: 400 },
        },
      ],
    });
    // S7: a binding cap over a claim, a waiver and an open gap (₪12: 8 + 3 + 5 raw).
    await invoice({
      inclVat: '12.00',
      d: [
        { type: 'QTY_SHORT', delta: '8.00', status: 'accepted' },
        { type: 'UNORDERED_ITEM', delta: '3.00', status: 'rejected' },
        { type: 'PRICE_HIGHER', delta: '5.00', status: 'open' },
      ],
    });

    const hero = await computeLeakHero(db, rid, { now: NOW });
    expect(hero.leakIls).toBe(39);
    const report = await computeLeakReport(db, rid, '2026-10');
    const snap = await computeBranchSnapshot(db, rid, 'Ledger Bistro', {
      spec: SPEC,
      trendMonths: 1,
    });
    expect(report.status.claimedIls).toBe(29); // 8 + 6 + 3 + 4 + 8
    expect(hero.recoveredIls).toBe(report.status.claimedIls);
    expect(snap.claimedIls).toBe(report.status.claimedIls);
    expect(await computeClaimedIls(db, rid, SPEC)).toBe(report.status.claimedIls);
    expect([report.status.waivedIls, report.status.stillOpenIls]).toEqual([9, 1]); // 6 + 3 ; 1
    const found = Math.round(
      (report.status.claimedIls + report.status.waivedIls + report.status.stillOpenIls) * 100,
    );
    expect(found).toBe(Math.round(hero.leakIls * 100));
    expect(report.ledgerDriftAgorot).toBe(0);
    // Counts follow the same rows (₪ > 0 per state group).
    expect([
      report.status.claimedCount,
      report.status.waivedCount,
      report.status.stillOpenCount,
    ]).toEqual([5, 2, 1]);
  });
});
