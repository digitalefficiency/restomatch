import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDb,
  discrepancies,
  eq,
  goodsReceipts,
  grLines,
  invoiceLines,
  invoices,
  matchRuns,
  poLines,
  products,
  purchaseOrders,
  recoveryClaims,
  restaurants,
  suppliers,
  testDbUrl,
} from '@restomatch/db';
import {
  computeInvoiceLeak,
  computeInvoicesLeak,
  computeLeakBreakdown,
  computeLeakHero,
  expectedSourceOf,
  invoiceLeakStateCte,
  monthInvoicesCte,
} from '../leak-hero';
import { sql } from '@restomatch/db';
import { LEAK_FILTER } from '../leak-views';
import { computeLeakReport } from '../leak-report';
import { computeLeakGrouped, computeLeakSummary, computeLeakTrend } from '../leak-views';
import { computeBranchSnapshot } from '../chain';

const db = createDb(testDbUrl());

async function resetDb() {
  // A suite that ran earlier on the shared test DB (e.g. the worker's demo-seed
  // tests) can leave recovery claims; they reference discrepancies, so clear first.
  await db.delete(recoveryClaims);
  await db.delete(discrepancies);
  await db.delete(matchRuns);
  await db.delete(invoiceLines);
  await db.delete(invoices);
  await db.delete(grLines);
  await db.delete(goodsReceipts);
  await db.delete(poLines);
  await db.delete(purchaseOrders);
  await db.delete(products);
  await db.delete(suppliers);
  await db.delete(restaurants);
}

beforeEach(resetDb);
afterAll(resetDb);

// Mid-month in Asia/Jerusalem so the month bounds are unambiguous.
const NOW = new Date('2026-10-15T09:00:00Z');
const THIS_MONTH = new Date('2026-10-10T08:00:00Z');
const LAST_MONTH = new Date('2026-09-20T08:00:00Z');

type D = {
  type: (typeof discrepancies.$inferInsert)['type'];
  severity: 'info' | 'warn' | 'block';
  delta: string;
  status?: 'open' | 'accepted' | 'rejected' | 'escalated' | 'resolved';
  /** Invoice-level finding (DUPLICATE_INVOICE, TOTAL_MISMATCH, VAT_MISMATCH): no invoice line. */
  invoiceLevel?: boolean;
};

async function setup() {
  const [r] = await db.insert(restaurants).values({ name: 'Hero Bistro' }).returning();
  const [s] = await db
    .insert(suppliers)
    .values({ restaurantId: r!.id, name: 'ירקות השרון', nameEn: 'Sharon Produce' })
    .returning();
  const [p] = await db
    .insert(products)
    .values({ restaurantId: r!.id, canonicalName: 'עגבניה', nameEn: 'Tomato', defaultUnit: 'ק״ג' })
    .returning();

  let n = 0;
  async function invoice(opts: {
    date: Date;
    exclVat: string;
    inclVat: string;
    status?: 'matched' | 'disputed' | 'paid';
    d?: D[];
    matched?: boolean;
    /** Invoice number (default H-n); null = a held copy stored without its number. */
    number?: string | null;
    /** A held re-scan: ocr_payload.raw.duplicateOf points at this invoice. */
    duplicateOf?: string;
  }) {
    n += 1;
    const [inv] = await db
      .insert(invoices)
      .values({
        restaurantId: r!.id,
        supplierId: s!.id,
        invoiceNumber: opts.number === undefined ? `H-${n}` : opts.number,
        ...(opts.duplicateOf
          ? { ocrPayload: { provider: 'reconciled', raw: { duplicateOf: { invoiceId: opts.duplicateOf, invoiceNumber: 'H-1' } } } }
          : {}),
        createdAt: new Date(opts.date.getTime() + n * 60_000),
        invoiceDate: opts.date,
        totalExclVat: opts.exclVat,
        vatAmount: '0',
        totalInclVat: opts.inclVat,
        status: opts.status ?? 'matched',
        source: 'photo',
      })
      .returning();
    const [line] = await db
      .insert(invoiceLines)
      .values({
        invoiceId: inv!.id,
        productId: p!.id,
        rawDescription: 'עגבניות שרי',
        rawDescriptionEn: 'Cherry tomatoes',
        qtyBilled: '1',
        unit: 'ק״ג',
        unitPriceBilled: opts.exclVat,
        lineTotal: opts.exclVat,
      })
      .returning();
    if (opts.matched === false) return inv!.id;
    const [mr] = await db
      .insert(matchRuns)
      .values({ restaurantId: r!.id, invoiceId: inv!.id, overallStatus: 'major', totalDiscrepancyAmount: '0' })
      .returning();
    for (const d of opts.d ?? []) {
      await db.insert(discrepancies).values({
        restaurantId: r!.id,
        matchRunId: mr!.id,
        type: d.type,
        severity: d.severity,
        deltaAmount: d.delta,
        productId: p!.id,
        invoiceLineId: d.invoiceLevel ? null : line!.id,
        resolutionStatus: d.status ?? 'open',
      });
    }
    return inv!.id;
  }
  return { restaurantId: r!.id, invoice };
}

describe('computeLeakHero', () => {
  it('empty restaurant → zeros and a null pct', async () => {
    const { restaurantId } = await setup();
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero).toMatchObject({ leakIls: 0, spendIls: 0, leakPct: null, invoiceCount: 0 });
    // Local (Asia/Jerusalem, UTC+3 in October) month start.
    expect(hero.monthStart).toBe('2026-09-30T21:00:00.000Z');
  });

  it('counts warn/block leak, excludes info, PRICE_LOWER and goods nobody billed, computes % of spend', async () => {
    const { restaurantId, invoice } = await setup();
    await invoice({
      date: THIS_MONTH,
      exclVat: '1000',
      inclVat: '1180',
      d: [
        { type: 'PRICE_HIGHER', severity: 'block', delta: '30.50' },
        { type: 'QTY_OVER', severity: 'warn', delta: '19.50' },
        { type: 'QTY_OVER', severity: 'info', delta: '4.00' }, // inside tolerance band
        { type: 'QTY_SHORT', severity: 'warn', delta: '26.00' }, // did not come and was not billed (owner 02.01.2027)
        { type: 'PRICE_LOWER', severity: 'info', delta: '12.00' }, // supplier undercharged
      ],
    });
    await invoice({ date: THIS_MONTH, exclVat: '1000', inclVat: '1180' }); // clean
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero.leakIls).toBe(50);
    expect(hero.spendIls).toBe(2000);
    expect(hero.leakPct).toBeCloseTo(0.025, 10);
    expect(hero.invoicesWithLeak).toBe(1);
    expect(hero.invoiceCount).toBe(2);
    expect(hero.matchedInvoiceCount).toBe(2);
  });

  it('caps an invoice at its own total (stacked duplicate + line findings)', async () => {
    const { restaurantId, invoice } = await setup();
    await invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      d: [
        { type: 'DUPLICATE_INVOICE', severity: 'block', delta: '118' },
        { type: 'PRICE_HIGHER', severity: 'block', delta: '40' },
      ],
    });
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero.leakIls).toBe(118);
  });

  it('consolidated / no-PO invoices are pending, not leak', async () => {
    const { restaurantId, invoice } = await setup();
    await invoice({
      date: THIS_MONTH,
      exclVat: '5000',
      inclVat: '5900',
      d: [{ type: 'UNORDERED_ARRIVAL', severity: 'block', delta: '5900' }],
    });
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero.leakIls).toBe(0);
    expect(hero.pendingLinkCount).toBe(1);
    expect(hero.pendingLinkIls).toBe(5900);
  });

  it('an invoice that waits for its order is not a checked one: the home and the leak page count the same', async () => {
    const { restaurantId, invoice } = await setup();
    const waits: D = { type: 'UNORDERED_ARRIVAL', severity: 'block', delta: '590' };
    const both = async () => {
      const hero = await computeLeakHero(db, restaurantId, { now: NOW });
      const page = await computeLeakSummary(db, restaurantId, { period: 'this_month', now: NOW });
      for (const h of [hero, page]) expect(h.invoicesWithLeak).toBeLessThanOrEqual(h.matchedInvoiceCount);
      return [hero, page].map((h) => [h.invoiceCount, h.matchedInvoiceCount, h.pendingLinkCount, h.invoicesWithLeak]);
    };

    // Three invoices, no order for any: the run compared nothing.
    for (let i = 0; i < 3; i += 1) await invoice({ date: THIS_MONTH, exclVat: '500', inclVat: '590', d: [waits] });
    expect(await both()).toEqual([[3, 0, 3, 0], [3, 0, 3, 0]]);

    // One more, compared with its order and clean: one is checked, three still wait.
    await invoice({ date: THIS_MONTH, exclVat: '1000', inclVat: '1180' });
    expect(await both()).toEqual([[4, 1, 3, 0], [4, 1, 3, 0]]);

    // Waits for its order too, but its VAT is wrong: a gap was found on it, so it was checked.
    await invoice({
      date: THIS_MONTH,
      exclVat: '200',
      inclVat: '240',
      d: [{ ...waits, delta: '240' }, { type: 'VAT_MISMATCH', severity: 'warn', delta: '4', invoiceLevel: true }],
    });
    expect(await both()).toEqual([[5, 2, 4, 1], [5, 2, 4, 1]]);

    // Somebody confirmed that the goods were ordered: the question is closed, and nothing waits.
    await invoice({ date: THIS_MONTH, exclVat: '300', inclVat: '354', d: [{ ...waits, delta: '354', status: 'resolved' }] });
    expect(await both()).toEqual([[6, 3, 4, 1], [6, 3, 4, 1]]);
  });

  it('an unmatched invoice (e.g. parsed consolidated) is pending and kept out of the spend', async () => {
    const { restaurantId, invoice } = await setup();
    await invoice({
      date: THIS_MONTH,
      exclVat: '1000',
      inclVat: '1180',
      d: [{ type: 'PRICE_HIGHER', severity: 'warn', delta: '15' }],
    });
    await invoice({ date: THIS_MONTH, exclVat: '2000', inclVat: '2360', matched: false });
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero.spendIls).toBe(1000);
    expect(hero.leakPct).toBeCloseTo(0.015, 10);
    expect(hero.pendingLinkCount).toBe(1);
    expect(hero.pendingLinkIls).toBe(2360);
    expect(hero.invoiceCount).toBe(2);
    expect(hero.matchedInvoiceCount).toBe(1);
  });

  it('caught-before-payment excludes paid invoices; recovered = accepted claims', async () => {
    const { restaurantId, invoice } = await setup();
    await invoice({
      date: THIS_MONTH,
      exclVat: '500',
      inclVat: '590',
      d: [{ type: 'PRICE_HIGHER', severity: 'warn', delta: '20', status: 'accepted' }],
    });
    await invoice({
      date: THIS_MONTH,
      exclVat: '500',
      inclVat: '590',
      status: 'paid',
      d: [{ type: 'QTY_OVER', severity: 'block', delta: '30' }],
    });
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero.leakIls).toBe(50);
    expect(hero.caughtBeforePaymentIls).toBe(20);
    expect(hero.recoveredIls).toBe(20);
  });

  it('attributes by invoice month; monthOffset reaches last month', async () => {
    const { restaurantId, invoice } = await setup();
    await invoice({
      date: LAST_MONTH,
      exclVat: '200',
      inclVat: '236',
      d: [{ type: 'PRICE_HIGHER', severity: 'warn', delta: '9.99' }],
    });
    expect((await computeLeakHero(db, restaurantId, { now: NOW })).leakIls).toBe(0);
    const last = await computeLeakHero(db, restaurantId, { now: NOW, monthOffset: -1 });
    expect(last.leakIls).toBe(9.99);
    expect(last.spendIls).toBe(200);
  });

  it('computeInvoicesLeak is restaurant-scoped, dedupes ids and caps at the invoice total', async () => {
    const a = await setup();
    const capped = await a.invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      d: [
        { type: 'DUPLICATE_INVOICE', severity: 'block', delta: '118', invoiceLevel: true, status: 'accepted' },
        { type: 'PRICE_HIGHER', severity: 'warn', delta: '20' },
      ],
    });
    const b = await setup();
    const foreign = await b.invoice({ date: THIS_MONTH, exclVat: '50', inclVat: '59', d: [{ type: 'QTY_OVER', severity: 'warn', delta: '9' }] });
    const got = await computeInvoicesLeak(db, a.restaurantId, [capped, foreign, capped]);
    expect([...got.keys()]).toEqual([capped]);
    expect(got.get(capped)!.leakIls).toBe(118);
    expect(await computeInvoicesLeak(db, a.restaurantId, [])).toEqual(new Map());
    expect(await computeInvoiceLeak(db, a.restaurantId, foreign)).toBeNull();
    const rows = (r: unknown) => (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows) as Record<string, unknown>[];
    const [st] = rows(
      await db.execute(sql`WITH ${invoiceLeakStateCte(a.restaurantId, [capped])} SELECT raw_leak, leak, raw_recovered, recovered FROM per`),
    );
    expect([st!.raw_leak, st!.leak, st!.raw_recovered, st!.recovered].map(Number)).toEqual([138, 118, 118, 118]);
  });

  it('is restaurant-scoped', async () => {
    const a = await setup();
    const b = await setup();
    await b.invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      d: [{ type: 'PRICE_HIGHER', severity: 'block', delta: '10' }],
    });
    const hero = await computeLeakHero(db, a.restaurantId, { now: NOW });
    expect(hero.leakIls).toBe(0);
    expect(hero.spendIls).toBe(0);
  });
});

describe('duplicate invoices (a held, re-photographed copy)', () => {
  // The probe from #63–#65: an original with a ₪5 over-charge, then a copy of
  // it (same number) raised DUPLICATE_INVOICE (block) at its full value.
  async function originalAndCopy(dupStatus: D['status'], opts: { originalMatched?: boolean } = {}) {
    const t = await setup();
    const original = await t.invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      ...(opts.originalMatched === false ? { matched: false } : { d: [{ type: 'PRICE_HIGHER', severity: 'warn', delta: '5' }] }),
    });
    // What the worker stores for a re-scan whose number is taken (held copy).
    const copy = await t.invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      number: null,
      duplicateOf: original,
      d: [{ type: 'DUPLICATE_INVOICE', severity: 'block', delta: '118', status: dupStatus }],
    });
    return { ...t, original, copy };
  }

  it('original NOT in checked spend (unmatched / pending), copy open → the copy stays in spend', async () => {
    const { restaurantId } = await originalAndCopy('open', { originalMatched: false });
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    // Dropping the copy too would leave the goods in neither leak base nor spend.
    expect(hero.spendIls).toBe(100);
    expect(hero.leakIls).toBe(118);
    expect(hero.pendingLinkCount).toBe(1);
    expect(await computeLeakSummary(db, restaurantId, { period: 'this_month', now: NOW })).toEqual(hero);
    const report = await computeLeakReport(db, restaurantId, '2026-10');
    expect(report.bySupplier.reduce((a, x) => a + x.spendIls, 0)).toBe(100);
  });

  it('a copy of an invoice that has no order is a copy, not one more waiting for an order', async () => {
    const t = await setup();
    const noOrder: D = { type: 'UNORDERED_ARRIVAL', severity: 'block', delta: '118' };
    const original = await t.invoice({ date: THIS_MONTH, exclVat: '100', inclVat: '118', d: [noOrder] });
    const copy = (status: D['status']) =>
      t.invoice({ date: THIS_MONTH, exclVat: '100', inclVat: '118', number: null, duplicateOf: original, d: [noOrder, { type: 'DUPLICATE_INVOICE', severity: 'block', delta: '118', status }] });
    await copy('open');
    // Its whole sum is in the leak; the line "waiting to be linked … not included" counts the original alone.
    const hero = await computeLeakHero(db, t.restaurantId, { now: NOW });
    expect(hero).toMatchObject({ leakIls: 118, invoiceCount: 2, pendingLinkCount: 1, pendingLinkIls: 118 });
    expect(await computeLeakSummary(db, t.restaurantId, { period: 'this_month', now: NOW })).toEqual(hero);
    // One that a person ruled is no copy waits for its own order.
    await copy('rejected');
    expect(await computeLeakHero(db, t.restaurantId, { now: NOW })).toMatchObject({ leakIls: 118, invoiceCount: 3, pendingLinkCount: 2, pendingLinkIls: 236 });
  });

  it('original pending a PO link (open UNORDERED_ARRIVAL) → the copy stays in spend', async () => {
    const t = await setup();
    const original = await t.invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      d: [{ type: 'UNORDERED_ARRIVAL', severity: 'warn', delta: '118' }],
    });
    await t.invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      number: null,
      duplicateOf: original,
      d: [{ type: 'DUPLICATE_INVOICE', severity: 'block', delta: '118' }],
    });
    const hero = await computeLeakHero(db, t.restaurantId, { now: NOW });
    expect(hero.spendIls).toBe(100);
  });

  it('a copy found by its (normalized) number, not a held re-scan, is matched to its original too', async () => {
    const t = await setup();
    await t.invoice({ date: THIS_MONTH, exclVat: '100', inclVat: '118', number: 'INV-0012' });
    await t.invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      number: 'inv 12',
      d: [{ type: 'DUPLICATE_INVOICE', severity: 'block', delta: '118' }],
    });
    const hero = await computeLeakHero(db, t.restaurantId, { now: NOW });
    expect(hero.spendIls).toBe(100);
    expect(hero.leakIls).toBe(118);
  });

  it('an open duplicate counts at the copy value, and the copy is not food spend', async () => {
    const { restaurantId } = await originalAndCopy('open');
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero.leakIls).toBe(123);
    // The copy bills the original's goods: the spend is the original's only.
    expect(hero.spendIls).toBe(100);
    expect(hero.leakPct).toBeCloseTo(1.23, 10);
    expect(hero.invoicesWithLeak).toBe(2);
    expect(hero.caughtBeforePaymentIls).toBe(123);
  });

  it('an escalated or accepted duplicate still counts', async () => {
    for (const status of ['escalated', 'accepted'] as const) {
      await resetDb();
      const { restaurantId } = await originalAndCopy(status);
      const hero = await computeLeakHero(db, restaurantId, { now: NOW });
      expect(hero.leakIls, status).toBe(123);
      expect(hero.spendIls, status).toBe(100);
    }
  });

  it('a duplicate rejected as "not a duplicate" is no leak, and the invoice is ordinary spend', async () => {
    const { restaurantId, copy } = await originalAndCopy('rejected');
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero.leakIls).toBe(5);
    expect(hero.spendIls).toBe(200);
    expect(hero.leakPct).toBeCloseTo(0.025, 10);
    expect(hero.invoicesWithLeak).toBe(1);
    expect(hero.caughtBeforePaymentIls).toBe(5);

    const rows = await computeLeakBreakdown(db, restaurantId, { now: NOW });
    expect(rows.map((r) => r.invoiceId)).not.toContain(copy);
    expect(rows).toHaveLength(1);
  });

  it('other rejected findings are unaffected: still leak (waived, not claimed)', async () => {
    const { restaurantId, invoice } = await setup();
    await invoice({
      date: THIS_MONTH,
      exclVat: '1000',
      inclVat: '1180',
      d: [
        { type: 'PRICE_HIGHER', severity: 'block', delta: '30', status: 'rejected' },
        { type: 'QTY_OVER', severity: 'warn', delta: '20', status: 'rejected' },
        { type: 'VAT_MISMATCH', severity: 'warn', delta: '10', status: 'rejected' },
      ],
    });
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero.leakIls).toBe(60);
    expect(hero.spendIls).toBe(1000);
  });

  it('view summary and monthly report agree with the hero', async () => {
    for (const status of ['open', 'rejected'] as const) {
      await resetDb();
      const { restaurantId } = await originalAndCopy(status);
      const hero = await computeLeakHero(db, restaurantId, { now: NOW });
      expect(await computeLeakSummary(db, restaurantId, { period: 'this_month', now: NOW }), status).toEqual(hero);
      const report = await computeLeakReport(db, restaurantId, '2026-10');
      expect(report.hero, status).toEqual(hero);
      const supplierSpend = report.bySupplier.reduce((a, x) => a + x.spendIls, 0);
      expect(supplierSpend, status).toBe(hero.spendIls);
      const typeLeak = report.byType.reduce((a, x) => a + x.amountIls, 0);
      expect(typeLeak, status).toBe(status === 'open' ? 123 : 5);
      // A rejected duplicate is not a "waived" leak either.
      expect(report.status.waivedIls, status).toBe(0);
    }
  });
});

describe('computeLeakBreakdown', () => {
  it('lists leaking invoices biggest-first with their lines and English names', async () => {
    const { restaurantId, invoice } = await setup();
    const small = await invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      d: [{ type: 'PRICE_HIGHER', severity: 'warn', delta: '5' }],
    });
    const big = await invoice({
      date: THIS_MONTH,
      exclVat: '100',
      inclVat: '118',
      d: [
        { type: 'QTY_OVER', severity: 'block', delta: '40' },
        { type: 'PRICE_LOWER', severity: 'info', delta: '2' },
      ],
    });
    const pending = await invoice({
      date: THIS_MONTH,
      exclVat: '900',
      inclVat: '1062',
      d: [{ type: 'UNORDERED_ARRIVAL', severity: 'block', delta: '1062' }],
    });
    await invoice({ date: THIS_MONTH, exclVat: '100', inclVat: '118' }); // clean → omitted

    const rows = await computeLeakBreakdown(db, restaurantId, { now: NOW });
    expect(rows.map((r) => r.invoiceId)).toEqual([big, small, pending]);
    expect(rows[0]!.leakIls).toBe(40);
    expect(rows[0]!.supplierNameEn).toBe('Sharon Produce');
    expect(rows[0]!.lines.map((l) => [l.type, l.countsAsLeak])).toEqual([
      ['QTY_OVER', true],
      ['PRICE_LOWER', false],
    ]);
    expect(rows[0]!.lines[0]).toMatchObject({
      productName: 'עגבניה',
      productNameEn: 'Tomato',
      lineDescriptionEn: 'Cherry tomatoes',
    });
    expect(rows[2]).toMatchObject({ pendingLink: true, leakIls: 0 });
    // The breakdown sums to the hero.
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(rows.reduce((s, r) => s + r.leakIls, 0)).toBe(hero.leakIls);
  });
});

describe('leak proof sheet basis (flag leakProof: hero + breakdown only)', () => {
  it('breakdown leaks sum to the hero to the agora, counts are ordered, findings carry their invoice line', async () => {
    const { restaurantId, invoice } = await setup();
    const a = await invoice({
      date: THIS_MONTH,
      exclVat: '200',
      inclVat: '236',
      d: [
        { type: 'PRICE_HIGHER', severity: 'warn', delta: '12.34' },
        { type: 'DUPLICATE_INVOICE', severity: 'block', delta: '0.01', invoiceLevel: true },
      ],
    });
    await invoice({ date: THIS_MONTH, exclVat: '100', inclVat: '118', d: [{ type: 'TOTAL_MISMATCH', severity: 'block', delta: '-7.65', invoiceLevel: true }] });
    await invoice({ date: THIS_MONTH, exclVat: '50', inclVat: '59' }); // matched, clean
    await invoice({ date: THIS_MONTH, exclVat: '900', inclVat: '1062', matched: false }); // pending, unmatched
    // Pending-link (no PO) AND a ₪1.00 VAT finding: pending invoices still count toward the leak.
    const pendingWithLeak = await invoice({
      date: THIS_MONTH,
      exclVat: '50',
      inclVat: '59',
      d: [
        { type: 'UNORDERED_ARRIVAL', severity: 'block', delta: '59' },
        { type: 'VAT_MISMATCH', severity: 'warn', delta: '1', invoiceLevel: true },
      ],
    });

    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    const rows = await computeLeakBreakdown(db, restaurantId, { now: NOW, limit: 200 });
    const agorot = (v: number) => Math.round(v * 100);
    // Σ over ALL breakdown rows (pending ones included) == hero leak, to the agora.
    expect(rows.length).toBeLessThan(200);
    expect(rows.reduce((s, r) => s + agorot(r.leakIls), 0)).toBe(agorot(hero.leakIls));
    expect(agorot(hero.leakIls)).toBe(2100); // 12.34 + 0.01 + 7.65 + 1.00 (pending invoice)
    expect(rows.find((r) => r.invoiceId === pendingWithLeak)).toMatchObject({ pendingLink: true, leakIls: 1 });
    expect(hero.invoicesWithLeak).toBeLessThanOrEqual(hero.matchedInvoiceCount);
    expect(hero.matchedInvoiceCount).toBeLessThanOrEqual(hero.invoiceCount);
    expect(hero.pendingLinkCount).toBe(2);
    const lines = rows.find((r) => r.invoiceId === a)!.lines;
    expect(lines.find((l) => l.type === 'PRICE_HIGHER')!.invoiceLineId).toEqual(expect.any(String));
    expect(lines.find((l) => l.type === 'DUPLICATE_INVOICE')!.invoiceLineId).toBeNull();
  });
});

describe('every surface sums to the hero (mutation guards: trend, chain suppliers, breakdown countsAsLeak)', () => {
  // One month with each kind of invoice that the spend / leak rules treat differently.
  async function mixedMonth() {
    const t = await setup();
    await t.invoice({ date: THIS_MONTH, exclVat: '1000', inclVat: '1180' }); // clean
    await t.invoice({
      date: THIS_MONTH,
      exclVat: '500',
      inclVat: '590',
      d: [
        { type: 'PRICE_HIGHER', severity: 'block', delta: '30' },
        { type: 'QTY_OVER', severity: 'warn', delta: '20', status: 'rejected' }, // waived: still leak
        { type: 'PRICE_LOWER', severity: 'warn', delta: '7' }, // under-charge: not leak
        { type: 'QTY_OVER', severity: 'info', delta: '3' }, // inside tolerance: not leak
        // Owner 31.10: "להוציא את 'חסר בחשבונית' ממספר הדליפה" — an ordered line never billed
        // is a review item, never ₪ in the leak (hero, explorer, supplier card, chain, report).
        { type: 'MISSING_ON_INVOICE', severity: 'block', delta: '64' },
        // Owner 02.01.2027: units that did not come and were not billed. No credit, a question to the supplier.
        { type: 'QTY_SHORT', severity: 'warn', delta: '41' },
      ],
    });
    await t.invoice({ date: THIS_MONTH, exclVat: '300', inclVat: '354', matched: false }); // pending: neither
    await t.invoice({
      date: THIS_MONTH,
      exclVat: '200',
      inclVat: '236',
      d: [{ type: 'UNORDERED_ARRIVAL', severity: 'warn', delta: '236' }], // waiting for a PO link: neither
    });
    const original = await t.invoice({ date: THIS_MONTH, exclVat: '400', inclVat: '472' });
    await t.invoice({
      date: THIS_MONTH,
      exclVat: '400',
      inclVat: '472',
      number: null,
      duplicateOf: original,
      d: [{ type: 'DUPLICATE_INVOICE', severity: 'block', delta: '472' }], // leak, not spend
    });
    const notDup = await t.invoice({ date: THIS_MONTH, exclVat: '250', inclVat: '295', number: 'DUP-9' });
    await t.invoice({
      date: THIS_MONTH,
      exclVat: '250',
      inclVat: '295',
      number: 'dup 9',
      d: [{ type: 'DUPLICATE_INVOICE', severity: 'block', delta: '295', status: 'rejected' }], // "not a duplicate": spend, no leak
    });
    return { ...t, notDup };
  }
  // spend = 1000 + 500 + 400 (original) + 250 + 250; leak = 30 + 20 + 472.
  const SPEND = 2400;
  const LEAK = 522;

  it('hero', async () => {
    const { restaurantId } = await mixedMonth();
    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect([hero.leakIls, hero.spendIls]).toEqual([LEAK, SPEND]);
    expect(hero.pendingLinkCount).toBe(2);
  });

  it('trend: Σ bucket spend and leak = the hero', async () => {
    const { restaurantId } = await mixedMonth();
    const trend = await computeLeakTrend(db, restaurantId, { period: 'this_month', now: NOW });
    expect(trend.points.reduce((a, p) => a + p.spendIls, 0)).toBe(SPEND);
    expect(trend.points.reduce((a, p) => a + p.leakIls, 0)).toBe(LEAK);
  });

  it('chain branch: totals and Σ per-supplier spend / leak = the hero', async () => {
    const { restaurantId } = await mixedMonth();
    const snap = await computeBranchSnapshot(db, restaurantId, 'Hero Bistro', { spec: { period: 'this_month', now: NOW } });
    expect([snap.leakIls, snap.spendIls]).toEqual([LEAK, SPEND]);
    expect(snap.suppliers.reduce((a, x) => a + x.spendIls, 0)).toBe(SPEND);
    expect(snap.suppliers.reduce((a, x) => a + x.leakIls, 0)).toBe(LEAK);
  });

  it('explorer + supplier card: Σ grouped-by-supplier and by-type leak = the hero; goods nobody billed have no ₪ row', async () => {
    const { restaurantId } = await mixedMonth();
    const spec = { period: 'this_month' as const, now: NOW };
    const bySupplier = await computeLeakGrouped(db, restaurantId, spec, 'supplier');
    expect(bySupplier.reduce((a, x) => a + x.leakIls, 0)).toBe(LEAK);
    const byType = await computeLeakGrouped(db, restaurantId, spec, 'type');
    expect(byType.map((r) => r.key)).not.toContain('MISSING_ON_INVOICE');
    expect(byType.map((r) => r.key)).not.toContain('QTY_SHORT');
    expect((await computeLeakSummary(db, restaurantId, spec)).leakIls).toBe(LEAK);
  });

  it('report: supplier spend and by-type leak = the hero', async () => {
    const { restaurantId } = await mixedMonth();
    const report = await computeLeakReport(db, restaurantId, '2026-10');
    expect(report.bySupplier.reduce((a, x) => a + x.spendIls, 0)).toBe(SPEND);
    expect(report.byType.reduce((a, x) => a + x.amountIls, 0)).toBe(LEAK);
    expect(report.status.waivedIls).toBe(20);
  });

  it('batch computeInvoicesLeak = per-invoice computeInvoiceLeak, and Σ = the hero (W2-09a)', async () => {
    const { restaurantId } = await mixedMonth();
    const all = (await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.restaurantId, restaurantId))).map(
      (r) => r.id,
    );
    const batch = await computeInvoicesLeak(db, restaurantId, [...all].reverse());
    expect([...batch.keys()]).toEqual([...all].reverse()); // input order
    for (const id of all) expect(batch.get(id)).toEqual(await computeInvoiceLeak(db, restaurantId, id));
    // Σ over the non-pending invoices (the hero's leak basis) is the hero, to the agora.
    const agorot = [...batch.values()].reduce((a, v) => a + Math.round(v.leakIls * 100), 0);
    expect(agorot).toBe(LEAK * 100);
  });

  it('parity: the new batch = the pre-W2-09a single-invoice SQL (verbatim reference), every invoice', async () => {
    const { restaurantId } = await mixedMonth();
    const rows = (r: unknown) => (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows) as Record<string, unknown>[];
    // The computeInvoiceLeak query as it was before W2-09a (release/wave-1-clean), kept here as the oracle.
    const legacy = async (invoiceId: string) =>
      rows(
        await db.execute(sql`
        WITH per AS (
          SELECT
            i.id,
            i.status,
            COALESCE(i.total_incl_vat, 0) AS total,
            COALESCE(SUM(ABS(d.delta_amount)) FILTER (WHERE ${LEAK_FILTER}), 0) AS raw_leak,
            (NOT bool_or(mr.id IS NOT NULL))
              OR COALESCE(bool_or(d.type = 'UNORDERED_ARRIVAL' AND d.resolution_status IN ('open','escalated')), false)
              AS pending_link
          FROM invoices i
          LEFT JOIN match_runs mr ON mr.invoice_id = i.id AND mr.restaurant_id = ${restaurantId}
          LEFT JOIN discrepancies d ON d.match_run_id = mr.id AND d.restaurant_id = ${restaurantId}
          WHERE i.id = ${invoiceId}::uuid AND i.restaurant_id = ${restaurantId}
          GROUP BY i.id, i.status, i.total_incl_vat
        )
        SELECT per.id, per.status, per.total, LEAST(per.raw_leak, per.total) AS leak, per.pending_link FROM per`),
      )[0];
    const all = (await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.restaurantId, restaurantId))).map(
      (r) => r.id,
    );
    const batch = await computeInvoicesLeak(db, restaurantId, all);
    expect(batch.size).toBe(all.length);
    for (const id of all) {
      const old = (await legacy(id))!;
      const now = batch.get(id)!;
      expect([now.status, Math.round(now.totalInclVat * 100), Math.round(now.leakIls * 100), now.pendingLink]).toEqual([
        String(old.status),
        Math.round(Number(old.total) * 100),
        Math.round(Number(old.leak) * 100),
        Boolean(old.pending_link),
      ]);
    }
  });

  it('exported CTEs: monthInvoicesCte and invoiceLeakStateCte agree per invoice with the hero', async () => {
    const { restaurantId } = await mixedMonth();
    const rows = (r: unknown) => (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows) as Record<string, unknown>[];
    const month = rows(
      await db.execute(sql`WITH ${monthInvoicesCte(restaurantId, NOW, 0)}
        SELECT id, LEAST(raw_leak, total) AS leak, pending_link FROM per ORDER BY id`),
    );
    const ids = month.map((m) => String(m.id));
    const state = rows(
      await db.execute(sql`WITH ${invoiceLeakStateCte(restaurantId, ids)}
        SELECT id, leak, raw_leak, recovered, matched, pending_link FROM per ORDER BY id`),
    );
    expect(state.map((r) => [String(r.id), Number(r.leak)])).toEqual(month.map((m) => [String(m.id), Number(m.leak)]));
    expect(state.reduce((a, r) => a + Math.round(Number(r.leak) * 100), 0)).toBe(LEAK * 100);
    expect(() => invoiceLeakStateCte(restaurantId, [])).toThrow(/empty/);
  });

  it('breakdown: countsAsLeak marks exactly the lines the hero counts', async () => {
    const { restaurantId } = await mixedMonth();
    const rows = await computeLeakBreakdown(db, restaurantId, { now: NOW });
    const lines = rows.flatMap((r) => r.lines.map((l) => `${l.type}:${l.resolutionStatus}:${l.countsAsLeak}`)).sort();
    expect(lines).toEqual(
      [
        'DUPLICATE_INVOICE:open:true',
        'PRICE_HIGHER:open:true',
        'PRICE_LOWER:open:false',
        'QTY_OVER:open:false',
        'QTY_OVER:rejected:true',
        'QTY_SHORT:open:false',
        'UNORDERED_ARRIVAL:open:false',
        'MISSING_ON_INVOICE:open:false',
      ].sort(),
    );
    const counted = rows.flatMap((r) => r.lines).filter((l) => l.countsAsLeak).reduce((a, l) => a + l.deltaAmount, 0);
    expect(counted).toBe(LEAK);
    // The rejected "not a duplicate" invoice has no leak, so it isn't in the list at all.
    expect(rows.some((r) => r.lines.some((l) => l.type === 'DUPLICATE_INVOICE' && l.resolutionStatus === 'rejected'))).toBe(false);
  });

  it('breakdown with a view: the view’s line filter decides countsAsLeak', async () => {
    const { restaurantId } = await mixedMonth();
    const rows = await computeLeakBreakdown(db, restaurantId, {
      view: { period: 'this_month', now: NOW, filters: { types: ['PRICE_HIGHER'] } },
    });
    const counted = rows.flatMap((r) => r.lines).filter((l) => l.countsAsLeak);
    expect(counted.map((l) => l.type)).toEqual(['PRICE_HIGHER']);
  });
});

describe('a receiving scan waiting for its count (#94) is not "waiting to be linked"', () => {
  /** A goods receipt of the restaurant's supplier (the receiving wizard opens it before the photo). */
  async function receipt(restaurantId: string, status: 'pending' | 'completed') {
    const [s] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.restaurantId, restaurantId));
    const [po] = await db
      .insert(purchaseOrders)
      .values({ restaurantId, supplierId: s!.id, expectedDeliveryAt: THIS_MONTH, status: 'sent', source: 'manual' })
      .returning();
    const [gr] = await db.insert(goodsReceipts).values({ restaurantId, poId: po!.id, status }).returning();
    return gr!.id;
  }
  /** What the OCR job records when it holds the scan's match for those receipts' count. */
  const heldBy = (invoiceId: string, grIds: string[]) =>
    db
      .update(invoices)
      .set({ ocrPayload: { provider: 'reconciled', raw: { heldForReceipts: grIds } } })
      .where(eq(invoices.id, invoiceId));

  it('held by the OCR for a receipt still being counted: "waiting for the count" — not pending link, leak or spend', async () => {
    const { restaurantId, invoice } = await setup();
    const checked = await invoice({ date: THIS_MONTH, exclVat: '1000', inclVat: '1180', d: [{ type: 'PRICE_HIGHER', severity: 'warn', delta: '15' }] });
    const consolidated = await invoice({ date: THIS_MONTH, exclVat: '2000', inclVat: '2360', matched: false });
    const scan = await invoice({ date: THIS_MONTH, exclVat: '769.17', inclVat: '907.62', matched: false });
    const gr = await receipt(restaurantId, 'pending');
    await heldBy(scan, [gr]);
    await heldBy(checked, [gr]); // a run exists: matched, whatever the marker says

    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero).toMatchObject({
      leakIls: 15,
      spendIls: 1000,
      pendingLinkCount: 1,
      pendingLinkIls: 2360,
      awaitingCountCount: 1,
      awaitingCountIls: 907.62,
      invoiceCount: 3,
      matchedInvoiceCount: 1,
    });
    expect(await computeLeakSummary(db, restaurantId, { period: 'this_month', now: NOW })).toEqual(hero);
    expect((await computeLeakReport(db, restaurantId, '2026-10')).hero).toEqual(hero);
    const rows = await computeLeakBreakdown(db, restaurantId, { now: NOW });
    expect(rows.filter((r) => r.pendingLink).map((r) => r.invoiceId)).toEqual([consolidated]);
    expect(rows.map((r) => r.invoiceId)).not.toContain(scan);

    // The count is in (receipt closed) and still no run: an ordinary unmatched invoice again.
    await db.update(goodsReceipts).set({ status: 'completed' }).where(eq(goodsReceipts.id, gr));
    expect(await computeLeakHero(db, restaurantId, { now: NOW })).toMatchObject({
      spendIls: 1000,
      pendingLinkCount: 2,
      pendingLinkIls: 3267.62,
      awaitingCountCount: 0,
      awaitingCountIls: 0,
    });
  });

  it('an unmatched photo with no OCR hold on record stays "waiting to be linked", whatever receipt is open', async () => {
    const { restaurantId, invoice } = await setup();
    await receipt(restaurantId, 'pending');
    await invoice({ date: THIS_MONTH, exclVat: '2000', inclVat: '2360', matched: false });
    expect(await computeLeakHero(db, restaurantId, { now: NOW })).toMatchObject({
      pendingLinkCount: 1,
      pendingLinkIls: 2360,
      awaitingCountCount: 0,
      awaitingCountIls: 0,
    });
  });
});

describe('breakdown line evidence (W2-09c, additive)', () => {
  it('carries qty, unit, billed and PO prices, PO id/date, receipt note and the expected source', async () => {
    const [r] = await db.insert(restaurants).values({ name: 'Evidence Bistro' }).returning();
    const [s] = await db.insert(suppliers).values({ restaurantId: r!.id, name: 'קצביית הכרם' }).returning();
    const [p] = await db.insert(products).values({ restaurantId: r!.id, canonicalName: 'אנטריקוט', defaultUnit: 'ק״ג' }).returning();
    const poAt = new Date('2026-10-14T07:00:00Z');
    const [po] = await db.insert(purchaseOrders).values({ restaurantId: r!.id, supplierId: s!.id, status: 'sent', createdAt: poAt }).returning();
    const [pl] = await db.insert(poLines).values({ poId: po!.id, productId: p!.id, qtyOrdered: '10', unit: 'ק״ג', unitPriceExpected: '139.0000' }).returning();
    const grAt = new Date('2026-10-15T06:00:00Z');
    const [gr] = await db.insert(goodsReceipts).values({ restaurantId: r!.id, poId: po!.id, receivedAt: grAt, notes: 'ת.מ. 61036' }).returning();
    const [grl] = await db.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: p!.id, qtyReceived: '9' }).returning();
    const [inv] = await db.insert(invoices).values({
      restaurantId: r!.id, supplierId: s!.id, invoiceNumber: 'E-1', invoiceDate: THIS_MONTH,
      totalExclVat: '1490', vatAmount: '0', totalInclVat: '1490', status: 'matched', source: 'photo',
    }).returning();
    const [il] = await db.insert(invoiceLines).values({
      invoiceId: inv!.id, productId: p!.id, rawDescription: 'אנטריקוט', qtyBilled: '10', unit: 'ק״ג',
      unitPriceBilled: '149.0000', lineTotal: '1490',
    }).returning();
    const [mr] = await db.insert(matchRuns).values({
      restaurantId: r!.id, invoiceId: inv!.id, poId: po!.id, grId: gr!.id, overallStatus: 'major', totalDiscrepancyAmount: '0',
    }).returning();
    const base = { restaurantId: r!.id, matchRunId: mr!.id, productId: p!.id, invoiceLineId: il!.id, poLineId: pl!.id } as const;
    await db.insert(discrepancies).values([
      { ...base, type: 'PRICE_HIGHER', severity: 'block', expectedValue: '139', actualValue: '149', deltaAmount: '100', toleranceUsed: 'price: ±2% or ₪5' },
      { ...base, grLineId: grl!.id, type: 'QTY_OVER', severity: 'warn', expectedValue: '9', actualValue: '10', deltaAmount: '149', toleranceUsed: 'qty: ±2% or 0.5 units' },
    ]);

    const [row] = await computeLeakBreakdown(db, r!.id, { now: NOW });
    expect(row!.leakIls).toBe(249); // ₪ unchanged: Σ|Δ|, the evidence is display only
    const price = row!.lines.find((l) => l.type === 'PRICE_HIGHER')!;
    expect(price).toMatchObject({
      toleranceUsed: 'price: ±2% or ₪5', qtyBilled: 10, unit: 'ק״ג', unitPriceBilled: 149, unitPriceExpected: 139, poUnit: 'ק״ג',
      poId: po!.id, poNumber: null, deliveryNoteNumber: null, receiptNote: 'ת.מ. 61036',
      expectedSource: 'po', expectedAsOf: poAt.toISOString(),
    });
    const qty = row!.lines.find((l) => l.type === 'QTY_OVER')!;
    expect([qty.expectedSource, qty.expectedAsOf]).toEqual(['receipt', grAt.toISOString()]);
    // The same fields reach the per-invoice and batch readers.
    expect((await computeInvoiceLeak(db, r!.id, inv!.id))!.lines).toEqual(row!.lines);
  });

  it('expectedSourceOf: p90 wins, then by type', () => {
    expect(expectedSourceOf('PRICE_HIGHER', 'actual exceeds historical p90 of ₪139.00')).toBe('p90');
    expect(expectedSourceOf('PRICE_HIGHER', 'price: ±2% or ₪5')).toBe('po');
    expect(expectedSourceOf('QTY_OVER', null)).toBe('receipt');
    expect(expectedSourceOf('TOTAL_MISMATCH', '±₪1')).toBe('invoiceTotal');
    expect(expectedSourceOf('VAT_MISMATCH', null)).toBe('vat');
    expect(expectedSourceOf('DUPLICATE_INVOICE', null)).toBeNull();
  });
});

describe('G-08: an invoice held for a "זה אותו מוצר?" question', () => {
  it('is its own bucket — in neither leak, spend nor "waiting to be linked to an order"', async () => {
    const { restaurantId, invoice } = await setup();
    await invoice({ date: THIS_MONTH, exclVat: '1000', inclVat: '1180', d: [] });
    const consolidated = await invoice({ date: THIS_MONTH, exclVat: '2000', inclVat: '2360', matched: false });
    const held = await invoice({ date: THIS_MONTH, exclVat: '500', inclVat: '590', matched: false });
    await db
      .update(invoices)
      .set({ status: 'parsed', ocrPayload: { provider: 'reconciled', raw: { reviewReasons: ['unlinked'] } } as never })
      .where(eq(invoices.id, held));
    // …and its line really is unlinked (the flag is LIVE — round 3).
    await db.update(invoiceLines).set({ productId: null }).where(eq(invoiceLines.invoiceId, held));

    const hero = await computeLeakHero(db, restaurantId, { now: NOW });
    expect(hero).toMatchObject({
      spendIls: 1000,
      pendingLinkCount: 1,
      pendingLinkIls: 2360,
      awaitingQuestionCount: 1,
      awaitingQuestionIls: 590,
    });
    expect(await computeLeakSummary(db, restaurantId, { period: 'this_month', now: NOW })).toEqual(hero);
    const rows = await computeLeakBreakdown(db, restaurantId, { now: NOW });
    expect(rows.filter((r) => r.pendingLink).map((r) => r.invoiceId)).toEqual([consolidated]);
    expect(rows.map((r) => r.invoiceId)).not.toContain(held);

    // An order question ('unlinkedPo') counts the same; a low-confidence hold does not.
    await db
      .update(invoices)
      .set({ ocrPayload: { provider: 'reconciled', raw: { reviewReasons: ['confidence'] } } as never })
      .where(eq(invoices.id, held));
    expect(await computeLeakHero(db, restaurantId, { now: NOW })).toMatchObject({ awaitingQuestionCount: 0, pendingLinkCount: 2 });
    // 'unlinkedPo' counts while the order it waits for has an unlinked, name-only, non-blank line.
    const [{ supplierId }] = (await db.select({ supplierId: invoices.supplierId }).from(invoices).where(eq(invoices.id, held))) as [
      { supplierId: string },
    ];
    const [po] = await db
      .insert(purchaseOrders)
      .values({ restaurantId, supplierId, status: 'sent', source: 'manual', expectedDeliveryAt: THIS_MONTH })
      .returning({ id: purchaseOrders.id });
    const [pl] = await db
      .insert(poLines)
      .values({ poId: po!.id, productId: null, rawDescription: 'בצל סגול', qtyOrdered: '1', unit: 'ק״ג', unitPriceExpected: '5' })
      .returning({ id: poLines.id });
    const [prod] = await db.select({ id: products.id }).from(products).where(eq(products.restaurantId, restaurantId));
    const [line] = await db.select({ id: invoiceLines.id }).from(invoiceLines).where(eq(invoiceLines.invoiceId, held));
    await db.update(invoiceLines).set({ productId: prod!.id }).where(eq(invoiceLines.id, line!.id));
    await db
      .update(invoices)
      .set({ ocrPayload: { provider: 'reconciled', raw: { reviewReasons: ['unlinkedPo'] }, heldPoId: po!.id } as never })
      .where(eq(invoices.id, held));
    expect(await computeLeakHero(db, restaurantId, { now: NOW })).toMatchObject({ awaitingQuestionCount: 1, pendingLinkCount: 1 });

    // LIVE (round 3): once the order line is answered, the stale reason no longer counts —
    // the invoice is "waiting" like any other held invoice, never "waiting for a question".
    await db.update(poLines).set({ productId: prod!.id }).where(eq(poLines.id, pl!.id));
    expect(await computeLeakHero(db, restaurantId, { now: NOW })).toMatchObject({ awaitingQuestionCount: 0 });

    // …and a charge line ("שורת חיוב — לא מוצר") is never a question.
    await db.update(invoiceLines).set({ productId: null }).where(eq(invoiceLines.id, line!.id));
    await db
      .update(invoices)
      .set({ ocrPayload: { provider: 'reconciled', raw: { reviewReasons: ['unlinked'] }, chargeLineIds: [line!.id] } as never })
      .where(eq(invoices.id, held));
    expect(await computeLeakHero(db, restaurantId, { now: NOW })).toMatchObject({ awaitingQuestionCount: 0 });
  });
});
