import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  createDb,
  discrepancies,
  ensureRlsAppRole,
  eq,
  invoices,
  matchRuns,
  restaurants,
  sql,
  suppliers,
  testDbUrl,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { claimableLines, sumClaims } from '../lib/claims';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * PAY RUN ATTACK SUITE — payRun.month on the RLS-enforced app role
 * (`restomatch_app`, no BYPASSRLS), like production.
 *
 *   A — flag payRun on; its seeded invoice has an open PRICE_HIGHER ₪100.
 *   B — another tenant with its own invoice + finding: never in A's payload.
 *
 * Also pins the money contract: the pay run's ₪ equal the credit letters'
 * (claimableLines over owner.leakBreakdown) for the same month, to the agora.
 */

const TEST_DB_URL = testDbUrl();
const ownerDb = createDb(TEST_DB_URL);
let appDb: Database;
let A: Tenant;
let B: Tenant;

function caller(userId: string, restaurantId: string, role: Session['role'] = 'owner') {
  const ctx: AppContext = { db: appDb, session: { userId, restaurantId, role } };
  return appRouter.createCaller(ctx);
}
const asA = (role: Session['role'] = 'owner') => caller(A.ownerUserId, A.restaurantId, role);
const setFlag = (t: Tenant, on: boolean) =>
  ownerDb
    .update(restaurants)
    .set({ settings: (on ? { features: { payRun: true } } : {}) as typeof restaurants.$inferInsert['settings'] })
    .where(eq(restaurants.id, t.restaurantId));

/** Σ letters' ₪ for the month, computed exactly like /dashboard/leaks/claims. */
async function lettersTotal(c: ReturnType<typeof asA>, monthOffset: 0 | -1 = 0) {
  const rows = await c.owner.leakBreakdown({ monthOffset, limit: 200 });
  return Math.round(rows.reduce((s, inv) => s + sumClaims(claimableLines(inv)) * 100, 0)) / 100;
}

beforeAll(async () => {
  await applyCoreTenantRls(TEST_DB_URL);
  await applyAuditImmutableRls(TEST_DB_URL);
  await applyAuthCredentialTables(TEST_DB_URL);
  appDb = createDb(await ensureRlsAppRole(TEST_DB_URL));
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'PA');
  B = await seedTenant(ownerDb, 'PB');
  await setFlag(A, true);
  await setFlag(B, true);
});

afterAll(async () => {
  await resetDb(ownerDb);
});

describe('payRun.month', () => {
  it('flag off ⇒ enabled:false, nothing listed', async () => {
    await setFlag(A, false);
    try {
      expect(await asA().payRun.month()).toMatchObject({ enabled: false, suppliers: [], totals: { invoices: 0 } });
      expect(await asA().payRun.enabled()).toBe(false);
      // B's flag is on — A never reads it.
      expect(await caller(B.ownerUserId, B.restaurantId).payRun.enabled()).toBe(true);
    } finally {
      await setFlag(A, true);
    }
  });

  it("lists only A's invoices — B's invoice, supplier and findings never appear", async () => {
    const r = await asA().payRun.month();
    expect(r.enabled).toBe(true);
    const ids = r.suppliers.flatMap((s) => s.invoices.map((i) => i.invoiceId));
    expect(ids).toEqual([A.invoiceId]);
    const json = JSON.stringify(r);
    expect(json).not.toContain(B.invoiceId);
    expect(json).not.toContain(B.discrepancyId);
    expect(json).not.toContain(B.supplierName);
  });

  it('an open finding holds the invoice; its ₪ equal the credit letters to the agora', async () => {
    const r = await asA().payRun.month();
    const inv = r.suppliers[0]!.invoices[0]!;
    expect(inv).toMatchObject({ status: 'hold', pendingIls: 100, creditIls: 0, totalInclVat: 117 });
    expect(inv.claims.map((c) => [c.discrepancyId, c.amount, c.basis])).toEqual([[A.discrepancyId, 100, 'excl']]);
    expect(r.totals.pendingIls + r.totals.creditIls + inv.duplicateIls).toBe(await lettersTotal(asA()));
    expect(inv).toMatchObject({ duplicate: false, duplicateIls: 0 });
    expect(r.totals).toMatchObject({ invoices: 1, holdIls: 117, payIls: 0, claimIls: 0 });
  });

  it('accepted claim ⇒ "ask for a credit" of exactly the letters amount', async () => {
    await ownerDb.update(discrepancies).set({ resolutionStatus: 'accepted' }).where(eq(discrepancies.id, A.discrepancyId));
    try {
      const r = await asA().payRun.month();
      const inv = r.suppliers[0]!.invoices[0]!;
      expect(inv).toMatchObject({ status: 'claim', creditIls: 100, pendingIls: 0 });
      expect(r.totals.creditIls).toBe(await lettersTotal(asA()));
      expect(r.totals.claimIls).toBe(117);
    } finally {
      await ownerDb.update(discrepancies).set({ resolutionStatus: 'open' }).where(eq(discrepancies.id, A.discrepancyId));
    }
  });

  it('an accepted DUPLICATE_INVOICE on an unpaid copy holds it — never a credit to ask for', async () => {
    await ownerDb
      .update(discrepancies)
      .set({ type: 'DUPLICATE_INVOICE', severity: 'block', resolutionStatus: 'accepted', deltaAmount: '117.00' })
      .where(eq(discrepancies.id, A.discrepancyId));
    try {
      const r = await asA().payRun.month();
      const inv = r.suppliers[0]!.invoices[0]!;
      expect(inv).toMatchObject({ status: 'hold', duplicate: true, creditIls: 0, pendingIls: 0 });
      expect(inv.duplicateIls).toBeGreaterThan(0);
      expect(inv.claims[0]).toMatchObject({ basis: 'incl' });
      expect(r.totals).toMatchObject({ creditIls: 0, payIls: 0, claimIls: 0, holdIls: 117 });
    } finally {
      await ownerDb
        .update(discrepancies)
        .set({ type: 'PRICE_HIGHER', severity: 'warn', resolutionStatus: 'open', deltaAmount: '100.00' })
        .where(eq(discrepancies.id, A.discrepancyId));
    }
  });

  it('a waived finding leaves the invoice payable, with nothing to claim', async () => {
    await ownerDb.update(discrepancies).set({ resolutionStatus: 'rejected' }).where(eq(discrepancies.id, A.discrepancyId));
    try {
      const inv = (await asA().payRun.month()).suppliers[0]!.invoices[0]!;
      expect(inv).toMatchObject({ status: 'pay', claims: [], creditIls: 0, pendingIls: 0 });
      expect(await lettersTotal(asA())).toBe(0);
    } finally {
      await ownerDb.update(discrepancies).set({ resolutionStatus: 'open' }).where(eq(discrepancies.id, A.discrepancyId));
    }
  });

  it('an invoice marked paid drops out; one without a match run waits for its link (T4)', async () => {
    await ownerDb.update(invoices).set({ status: 'paid' }).where(eq(invoices.id, A.invoiceId));
    try {
      expect((await asA().payRun.month()).totals.invoices).toBe(0);
    } finally {
      await ownerDb.update(invoices).set({ status: 'matched' }).where(eq(invoices.id, A.invoiceId));
    }
    await ownerDb.update(matchRuns).set({ invoiceId: null as unknown as string }).where(eq(matchRuns.id, A.matchRunId)).catch(() => {});
    const [mr] = await ownerDb.select({ invoiceId: matchRuns.invoiceId }).from(matchRuns).where(eq(matchRuns.id, A.matchRunId));
    if (mr?.invoiceId === null) {
      try {
        const r = await asA().payRun.month();
        expect(r.suppliers[0]!.invoices[0]).toMatchObject({ invoiceId: A.invoiceId, status: 'hold', pendingLink: true, creditIls: 0 });
        expect(r.totals).toMatchObject({ linkCount: 1, linkIls: 117, holdIls: 0, payIls: 0 });
      } finally {
        await ownerDb.update(matchRuns).set({ invoiceId: A.invoiceId }).where(eq(matchRuns.id, A.matchRunId));
      }
    }
  });

  it('G-08: an invoice OCR held for a person with no question open reads "לבדיקה" (T4), never "waiting to be linked"; the bookkeeper gets no mapper CTA', async () => {
    const [held] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: A.restaurantId,
        supplierId: A.supplierId,
        invoiceNumber: 'INV-PA-REVIEW',
        invoiceDate: new Date(),
        totalExclVat: '40.00',
        vatAmount: '7.20',
        totalInclVat: '47.20',
        status: 'parsed',
        source: 'photo',
        ocrPayload: { provider: 'reconciled', raw: { reviewReasons: ['confidence'] } } as never,
      })
      .returning();
    try {
      const r = await asA().payRun.month();
      const row = r.suppliers.flatMap((x) => x.invoices).find((i) => i.invoiceId === held!.id)!;
      expect(row).toMatchObject({ status: 'hold', awaitingReview: true, awaitingQuestion: false, pendingLink: false });
      expect(r.canAnswer).toBe(true);
      expect((await asA('bookkeeper').payRun.month()).canAnswer).toBe(false);
    } finally {
      await ownerDb.delete(invoices).where(eq(invoices.id, held!.id));
    }
  });

  it('an unmatched consolidated invoice is listed as "waiting to be linked" (T4), outside pay / hold ₪', async () => {
    const [extra] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: A.restaurantId,
        supplierId: A.supplierId,
        invoiceNumber: 'INV-PA-CONSOLIDATED',
        invoiceDate: new Date(),
        totalExclVat: '50.00',
        vatAmount: '8.50',
        totalInclVat: '58.50',
        status: 'parsed',
        source: 'photo',
      })
      .returning();
    try {
      const r = await asA().payRun.month();
      const row = r.suppliers.flatMap((x) => x.invoices).find((i) => i.invoiceId === extra!.id)!;
      expect(row).toMatchObject({ status: 'hold', pendingLink: true, claims: [], creditIls: 0, pendingIls: 0 });
      expect(r.totals).toMatchObject({ linkIls: 58.5, linkCount: 1, holdIls: 117, payIls: 0 });
      // Still never another tenant's.
      expect(JSON.stringify(r)).not.toContain(B.invoiceId);
    } finally {
      await ownerDb.delete(invoices).where(eq(invoices.id, extra!.id));
    }
  });

  it('a receiving scan the OCR held for its count is "waiting for the count" — on hold, never "waiting to be linked" (#94)', async () => {
    // A's receipt (A.grId) is still being counted; the OCR job recorded it when it held the match.
    const [scan] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: A.restaurantId,
        supplierId: A.supplierId,
        invoiceNumber: 'INV-PA-SCAN',
        invoiceDate: new Date(),
        totalExclVat: '50.00',
        vatAmount: '8.50',
        totalInclVat: '58.50',
        status: 'matched',
        source: 'photo',
        ocrPayload: { provider: 'reconciled', raw: { heldForReceipts: [A.grId] } },
      })
      .returning();
    try {
      const r = await asA().payRun.month();
      const row = r.suppliers.flatMap((x) => x.invoices).find((i) => i.invoiceId === scan!.id)!;
      expect(row).toMatchObject({ status: 'hold', pendingLink: false, awaitingCount: true, claims: [], creditIls: 0, pendingIls: 0 });
      expect(r.totals).toMatchObject({ linkIls: 0, linkCount: 0, holdIls: 175.5, payIls: 0 });
      expect(JSON.stringify(r)).not.toContain(B.invoiceId);
    } finally {
      await ownerDb.delete(invoices).where(eq(invoices.id, scan!.id));
    }
  });

  it('past the 200-row breakdown window an accepted claim is still a credit, never "can pay"', async () => {
    // 205 PAID invoices with bigger leaks fill the breakdown window ahead of A's invoice.
    await ownerDb.execute(sql`
      WITH inv AS (
        INSERT INTO invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
        SELECT ${A.restaurantId}, ${A.supplierId}, 'PAID-WIN-' || g, now(), 5000, 850, 5850, 'paid', 'photo'
        FROM generate_series(1, 205) g
        RETURNING id
      ), mr AS (
        INSERT INTO match_runs (restaurant_id, po_id, gr_id, invoice_id, overall_status, total_discrepancy_amount)
        SELECT ${A.restaurantId}, ${A.poId}, ${A.grId}, inv.id, 'major', 1000 FROM inv
        RETURNING id
      )
      INSERT INTO discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status)
      SELECT mr.id, ${A.restaurantId}, 'PRICE_HIGHER', 'warn', 1000, 'manager', 'resolved' FROM mr
    `);
    await ownerDb.update(discrepancies).set({ resolutionStatus: 'accepted' }).where(eq(discrepancies.id, A.discrepancyId));
    try {
      const r = await asA().payRun.month();
      const inv = r.suppliers.flatMap((x) => x.invoices).find((i) => i.invoiceId === A.invoiceId)!;
      expect(inv).toMatchObject({ status: 'claim', creditIls: 100 });
      expect(r.totals.creditIls).toBe(100);
      expect(r.totals.invoices).toBe(1); // paid ones never listed
    } finally {
      await ownerDb.update(discrepancies).set({ resolutionStatus: 'open' }).where(eq(discrepancies.id, A.discrepancyId));
      await ownerDb.execute(sql`
        DELETE FROM discrepancies WHERE match_run_id IN (
          SELECT mr.id FROM match_runs mr JOIN invoices i ON i.id = mr.invoice_id WHERE i.invoice_number LIKE 'PAID-WIN-%')`);
      await ownerDb.execute(sql`DELETE FROM match_runs WHERE invoice_id IN (SELECT id FROM invoices WHERE invoice_number LIKE 'PAID-WIN-%')`);
      await ownerDb.execute(sql`DELETE FROM invoices WHERE invoice_number LIKE 'PAID-WIN-%'`);
    }
  });

  it('past the window: an accepted MISSING_ON_INVOICE is never a credit to ask for (owner 31.10 — NEVER_CLAIMABLE_TYPES)', async () => {
    await ownerDb.execute(sql`
      WITH inv AS (
        INSERT INTO invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
        SELECT ${A.restaurantId}, ${A.supplierId}, 'PAID-WIN3-' || g, now(), 5000, 850, 5850, 'paid', 'photo'
        FROM generate_series(1, 205) g
        RETURNING id
      ), mr AS (
        INSERT INTO match_runs (restaurant_id, po_id, gr_id, invoice_id, overall_status, total_discrepancy_amount)
        SELECT ${A.restaurantId}, ${A.poId}, ${A.grId}, inv.id, 'major', 1000 FROM inv
        RETURNING id
      )
      INSERT INTO discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status)
      SELECT mr.id, ${A.restaurantId}, 'PRICE_HIGHER', 'warn', 1000, 'manager', 'resolved' FROM mr
    `);
    await ownerDb.execute(sql`
      WITH inv AS (
        INSERT INTO invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
        VALUES (${A.restaurantId}, ${A.supplierId}, 'EDGE-MOI', now(), 256.41, 43.59, 300, 'matched', 'photo')
        RETURNING id
      ), mr AS (
        INSERT INTO match_runs (restaurant_id, po_id, gr_id, invoice_id, overall_status, total_discrepancy_amount)
        SELECT ${A.restaurantId}, ${A.poId}, ${A.grId}, inv.id, 'major', 200 FROM inv
        RETURNING id
      )
      INSERT INTO discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status)
      SELECT mr.id, ${A.restaurantId}, 'MISSING_ON_INVOICE', 'warn', -200, 'manager', 'accepted' FROM mr
    `);
    try {
      const r = await asA().payRun.month();
      const moi = r.suppliers.flatMap((x) => x.invoices).find((i) => i.invoiceNumber === 'EDGE-MOI')!;
      expect(moi).toMatchObject({ status: 'pay', creditIls: 0 });
    } finally {
      await ownerDb.execute(sql`
        DELETE FROM discrepancies WHERE match_run_id IN (
          SELECT mr.id FROM match_runs mr JOIN invoices i ON i.id = mr.invoice_id
          WHERE i.invoice_number LIKE 'PAID-WIN3-%' OR i.invoice_number = 'EDGE-MOI')`);
      await ownerDb.execute(sql`DELETE FROM match_runs WHERE invoice_id IN (SELECT id FROM invoices WHERE invoice_number LIKE 'PAID-WIN3-%' OR invoice_number = 'EDGE-MOI')`);
      await ownerDb.execute(sql`DELETE FROM invoices WHERE invoice_number LIKE 'PAID-WIN3-%' OR invoice_number = 'EDGE-MOI'`);
    }
  });

  it('past the window: a tolerance row the engine auto-approved is waived, never a credit (G-14 Q3, owner M7)', async () => {
    await ownerDb.execute(sql`
      WITH inv AS (
        INSERT INTO invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
        SELECT ${A.restaurantId}, ${A.supplierId}, 'PAID-WIN4-' || g, now(), 5000, 850, 5850, 'paid', 'photo'
        FROM generate_series(1, 205) g
        RETURNING id
      ), mr AS (
        INSERT INTO match_runs (restaurant_id, po_id, gr_id, invoice_id, overall_status, total_discrepancy_amount)
        SELECT ${A.restaurantId}, ${A.poId}, ${A.grId}, inv.id, 'major', 1000 FROM inv
        RETURNING id
      )
      INSERT INTO discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status)
      SELECT mr.id, ${A.restaurantId}, 'PRICE_HIGHER', 'warn', 1000, 'manager', 'resolved' FROM mr
    `);
    // EDGE-TOL: accepted by an engine rule with no person (the system decision `tolerate`).
    await ownerDb.execute(sql`
      WITH inv AS (
        INSERT INTO invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
        VALUES (${A.restaurantId}, ${A.supplierId}, 'EDGE-TOL', now(), 256.41, 43.59, 300, 'matched', 'photo')
        RETURNING id
      ), mr AS (
        INSERT INTO match_runs (restaurant_id, po_id, gr_id, invoice_id, overall_status, total_discrepancy_amount)
        SELECT ${A.restaurantId}, ${A.poId}, ${A.grId}, inv.id, 'major', 40 FROM inv
        RETURNING id
      )
      INSERT INTO discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status, rule_id)
      SELECT mr.id, ${A.restaurantId}, 'PRICE_HIGHER', 'warn', 40, 'manager', 'accepted', 'minor-info' FROM mr
    `);
    try {
      const r = await asA().payRun.month();
      const tol = r.suppliers.flatMap((x) => x.invoices).find((i) => i.invoiceNumber === 'EDGE-TOL')!;
      expect(tol).toMatchObject({ status: 'pay', creditIls: 0 });
      const list = await asA().payRun.list({});
      const row = list.rows.find((x) => x.invoiceNumber === 'EDGE-TOL')!;
      expect(row.creditIls).toBe(0);
    } finally {
      await ownerDb.execute(sql`
        DELETE FROM discrepancies WHERE match_run_id IN (
          SELECT mr.id FROM match_runs mr JOIN invoices i ON i.id = mr.invoice_id
          WHERE i.invoice_number LIKE 'PAID-WIN4-%' OR i.invoice_number = 'EDGE-TOL')`);
      await ownerDb.execute(sql`DELETE FROM match_runs WHERE invoice_id IN (SELECT id FROM invoices WHERE invoice_number LIKE 'PAID-WIN4-%' OR invoice_number = 'EDGE-TOL')`);
      await ownerDb.execute(sql`DELETE FROM invoices WHERE invoice_number LIKE 'PAID-WIN4-%' OR invoice_number = 'EDGE-TOL'`);
    }
  });

  it('past the window: an accepted duplicate copy holds, an open unordered arrival waits for its link — never "can pay"', async () => {
    await ownerDb.execute(sql`
      WITH inv AS (
        INSERT INTO invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
        SELECT ${A.restaurantId}, ${A.supplierId}, 'PAID-WIN2-' || g, now(), 5000, 850, 5850, 'paid', 'photo'
        FROM generate_series(1, 205) g
        RETURNING id
      ), mr AS (
        INSERT INTO match_runs (restaurant_id, po_id, gr_id, invoice_id, overall_status, total_discrepancy_amount)
        SELECT ${A.restaurantId}, ${A.poId}, ${A.grId}, inv.id, 'major', 1000 FROM inv
        RETURNING id
      )
      INSERT INTO discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status)
      SELECT mr.id, ${A.restaurantId}, 'PRICE_HIGHER', 'warn', 1000, 'manager', 'resolved' FROM mr
    `);
    // EDGE-DUP: an accepted duplicate copy (₪300); EDGE-UA: a matched invoice with an open unordered arrival (₪400).
    await ownerDb.execute(sql`
      WITH inv AS (
        INSERT INTO invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source)
        VALUES (${A.restaurantId}, ${A.supplierId}, 'EDGE-DUP', now(), 256.41, 43.59, 300, 'matched', 'photo'),
               (${A.restaurantId}, ${A.supplierId}, 'EDGE-UA', now(), 341.88, 58.12, 400, 'matched', 'photo')
        RETURNING id, invoice_number
      ), mr AS (
        INSERT INTO match_runs (restaurant_id, po_id, gr_id, invoice_id, overall_status, total_discrepancy_amount)
        SELECT ${A.restaurantId}, ${A.poId}, ${A.grId}, inv.id, 'blocked', 0 FROM inv
        RETURNING id, invoice_id
      )
      INSERT INTO discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, requires_role, resolution_status)
      SELECT mr.id, ${A.restaurantId},
             CASE WHEN inv.invoice_number = 'EDGE-DUP' THEN 'DUPLICATE_INVOICE' ELSE 'UNORDERED_ARRIVAL' END::discrepancy_type,
             'block',
             CASE WHEN inv.invoice_number = 'EDGE-DUP' THEN 300 ELSE 400 END,
             'manager',
             CASE WHEN inv.invoice_number = 'EDGE-DUP' THEN 'accepted' ELSE 'open' END::resolution_status
      FROM mr JOIN inv ON inv.id = mr.invoice_id
    `);
    try {
      const r = await asA().payRun.month();
      const rows = r.suppliers.flatMap((x) => x.invoices);
      const dup = rows.find((i) => i.invoiceNumber === 'EDGE-DUP')!;
      const ua = rows.find((i) => i.invoiceNumber === 'EDGE-UA')!;
      expect(dup).toMatchObject({ status: 'hold', duplicate: true, duplicateIls: 300, creditIls: 0 });
      expect(ua).toMatchObject({ status: 'hold', pendingLink: true, creditIls: 0 });
      // Neither is counted as payable; the UA copy is a T4 link total.
      expect(r.totals.payIls).toBe(0);
      expect(r.totals.linkIls).toBe(400);
    } finally {
      await ownerDb.execute(sql`
        DELETE FROM discrepancies WHERE match_run_id IN (
          SELECT mr.id FROM match_runs mr JOIN invoices i ON i.id = mr.invoice_id
          WHERE i.invoice_number LIKE 'PAID-WIN2-%' OR i.invoice_number IN ('EDGE-DUP','EDGE-UA'))`);
      await ownerDb.execute(sql`DELETE FROM match_runs WHERE invoice_id IN (SELECT id FROM invoices WHERE invoice_number LIKE 'PAID-WIN2-%' OR invoice_number IN ('EDGE-DUP','EDGE-UA'))`);
      await ownerDb.execute(sql`DELETE FROM invoices WHERE invoice_number LIKE 'PAID-WIN2-%' OR invoice_number IN ('EDGE-DUP','EDGE-UA')`);
    }
  });

  it('manager and bookkeeper may read it; receiver and chef are FORBIDDEN', async () => {
    await expect(asA('manager').payRun.month()).resolves.toMatchObject({ enabled: true });
    await expect(asA('bookkeeper').payRun.month()).resolves.toMatchObject({ enabled: true });
    for (const role of ['receiver', 'chef'] as const) {
      await expect(asA(role).payRun.month()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(asA(role).payRun.enabled()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });

  it('rejects any month but this one and the previous', async () => {
    await expect(asA().payRun.month({ monthOffset: -2 as never })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(asA().payRun.month({ monthOffset: -1 })).resolves.toMatchObject({ enabled: true, totals: { invoices: 0 } });
  });
});

/**
 * W2-03 (add-only): payRun.list (the due-date desk) + payRun.markPaid / unmarkPaid.
 * tenant-security-warden reviews these probes.
 */
describe('payRun.list (W2-03)', () => {
  const NOW = new Date('2026-10-25T09:40:00Z'); // lab day, a Sunday

  it('flag off ⇒ enabled:false, no rows', async () => {
    await setFlag(A, false);
    try {
      expect(await asA().payRun.list({ now: NOW })).toMatchObject({ enabled: false, rows: [] });
    } finally {
      await setFlag(A, true);
    }
  });

  it("lists only A's rows — B's invoice, supplier and findings never appear", async () => {
    const r = await asA().payRun.list({ now: NOW });
    expect(r.rows.map((x) => x.invoiceId)).toEqual([A.invoiceId]);
    const json = JSON.stringify(r);
    for (const leak of [B.invoiceId, B.discrepancyId, B.supplierName, B.supplierId]) expect(json).not.toContain(leak);
  });

  it('a held row says who it waits for and how much of the total is in dispute', async () => {
    const r = await asA().payRun.list({ now: NOW });
    const row = r.rows[0]!;
    expect(row.selectable).toBe(false);
    expect(row.holds).toEqual([
      expect.objectContaining({ kind: 'decision', disputeIls: 100, ofIls: 117, canAct: true }),
    ]);
    // A bookkeeper can't decide an owner/manager item ⇒ "שלחו תזכורת", not "החליטו".
    const bk = await asA('bookkeeper').payRun.list({ now: NOW });
    expect(bk.rows[0]!.holds[0]).toMatchObject({ kind: 'decision', canAct: false });
    expect(r.totals).toMatchObject({ invoices: 1, heldCount: 1, heldIls: 117, disputeIls: 100, payableCount: 0 });
  });

  it('due date from the agreed terms (שוטף+30: 28.09 → 30.10) lands in השבוע; a human date wins', async () => {
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, A.invoiceId));
    await ownerDb.update(suppliers).set({ paymentTerms: 'שוטף + 30' }).where(eq(suppliers.id, A.supplierId));
    await ownerDb.update(invoices).set({ invoiceDate: new Date('2026-09-28T07:00:00Z') }).where(eq(invoices.id, A.invoiceId));
    try {
      let row = (await asA().payRun.list({ now: NOW })).rows[0]!;
      expect(row).toMatchObject({ dueDate: '2026-10-30', dueSource: 'agreed', bucket: 'this_week', daysToDue: 5 });
      expect(row.exceedsLawLimit).toBe(false);
      await ownerDb.update(invoices).set({ dueDate: new Date('2026-10-19T21:00:00Z') }).where(eq(invoices.id, A.invoiceId));
      row = (await asA().payRun.list({ now: NOW })).rows[0]!;
      expect(row).toMatchObject({ dueDate: '2026-10-20', dueSource: 'explicit', bucket: 'overdue', daysToDue: -5 });
      // The month filter (?m=) still works: September is last month on 25.10.
      expect((await asA().payRun.list({ now: NOW, monthOffset: -1 })).rows).toHaveLength(1);
      expect((await asA().payRun.list({ now: NOW, monthOffset: 0 })).rows).toHaveLength(0);
    } finally {
      await ownerDb.update(suppliers).set({ paymentTerms: null }).where(eq(suppliers.id, A.supplierId));
      await ownerDb
        .update(invoices)
        .set({ invoiceDate: inv!.invoiceDate, dueDate: null })
        .where(eq(invoices.id, A.invoiceId));
    }
  });

  it('no agreed terms and no date ⇒ bucket unknown (never a guess)', async () => {
    const row = (await asA().payRun.list({ now: NOW })).rows[0]!;
    expect(row).toMatchObject({ dueDate: null, dueSource: 'unknown', bucket: 'unknown' });
    expect(row.termsCheck.verdict).toBe('unknown');
  });

  it('receiver and chef are FORBIDDEN on every W2-03 procedure', async () => {
    const item = { invoiceId: A.invoiceId, expectedStatus: 'matched' as const };
    for (const role of ['receiver', 'chef'] as const) {
      await expect(asA(role).payRun.list()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        asA(role).payRun.markPaid({ items: [item], paidOn: '2026-10-25', method: 'bank_transfer', clientMutationId: 'cmid-rc-0001' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(asA(role).payRun.unmarkPaid({ items: [item], reason: 'נרשם בטעות', clientMutationId: 'cmid-rc-0002' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
  });

  it("markPaid / unmarkPaid with B's invoiceId ⇒ NOT_FOUND (flag on or off), and B is untouched", async () => {
    const prev = process.env.PAY_RUN_MARK_PAID;
    const foreign = { invoiceId: B.invoiceId, expectedStatus: 'matched' as const };
    const mixed = [{ invoiceId: A.invoiceId, expectedStatus: 'matched' as const }, foreign];
    try {
      for (const flag of ['0', '1']) {
        process.env.PAY_RUN_MARK_PAID = flag;
        await expect(
          asA().payRun.markPaid({ items: [foreign], paidOn: '2026-10-25', method: 'bank_transfer', clientMutationId: `cmid-x-${flag}-01` }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(
          asA().payRun.markPaid({ items: mixed, paidOn: '2026-10-25', method: 'bank_transfer', clientMutationId: `cmid-x-${flag}-02` }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(asA().payRun.unmarkPaid({ items: [foreign], reason: 'נרשם בטעות', clientMutationId: `cmid-x-${flag}-03` })).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
      }
    } finally {
      if (prev === undefined) delete process.env.PAY_RUN_MARK_PAID;
      else process.env.PAY_RUN_MARK_PAID = prev;
    }
    const [b] = await ownerDb.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, B.invoiceId));
    const [a] = await ownerDb.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, A.invoiceId));
    expect(b!.status).toBe('matched');
    expect(a!.status).toBe('matched');
  });

  it("payRun.remind: B's invoice → NOT_FOUND; receiver/chef FORBIDDEN; own invoice → NOT_IMPLEMENTED until G-06", async () => {
    await expect(asA().payRun.remind({ invoiceId: B.invoiceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const role of ['receiver', 'chef'] as const) {
      await expect(asA(role).payRun.remind({ invoiceId: A.invoiceId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    await expect(asA('bookkeeper').payRun.remind({ invoiceId: A.invoiceId })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });

  it('a never-seen invoice id is indistinguishable from a foreign one (same code + message)', async () => {
    const ghost = '00000000-0000-4000-8000-00000000abcd';
    const errOf = (p: Promise<unknown>) =>
      p.then(
        () => null,
        (e: { code?: string; message?: string }) => ({ code: e.code, message: e.message }),
      );
    const mp = (invoiceId: string, n: string) =>
      asA().payRun.markPaid({
        items: [{ invoiceId, expectedStatus: 'matched' }],
        paidOn: '2026-10-25',
        method: 'cash',
        clientMutationId: `cmid-ghost-${n}`,
      });
    expect(await errOf(mp(ghost, '01'))).toEqual(await errOf(mp(B.invoiceId, '02')));
    expect(await errOf(asA().payRun.remind({ invoiceId: ghost }))).toEqual(
      await errOf(asA().payRun.remind({ invoiceId: B.invoiceId })),
    );
    expect(await errOf(mp(ghost, '03'))).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('unmarkPaid with a mixed [A, B] batch → NOT_FOUND for the whole batch', async () => {
    const items = [
      { invoiceId: A.invoiceId, expectedStatus: 'paid' as const },
      { invoiceId: B.invoiceId, expectedStatus: 'paid' as const },
    ];
    await expect(
      asA().payRun.unmarkPaid({ items, reason: 'נרשם בטעות', clientMutationId: 'cmid-mixed-un1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it("list({monthOffset}) with B's invoice inside the same window never returns it", async () => {
    // Both tenants' invoices in September; NOW = 25.10 ⇒ monthOffset -1 = September.
    const sep = new Date('2026-09-15T08:00:00Z');
    const [a0] = await ownerDb.select({ d: invoices.invoiceDate }).from(invoices).where(eq(invoices.id, A.invoiceId));
    const [b0] = await ownerDb.select({ d: invoices.invoiceDate }).from(invoices).where(eq(invoices.id, B.invoiceId));
    await ownerDb.update(invoices).set({ invoiceDate: sep }).where(eq(invoices.id, A.invoiceId));
    await ownerDb.update(invoices).set({ invoiceDate: sep }).where(eq(invoices.id, B.invoiceId));
    try {
      for (const monthOffset of [0, -1] as const) {
        const r = await asA().payRun.list({ now: NOW, monthOffset });
        const json = JSON.stringify(r);
        for (const leak of [B.invoiceId, B.discrepancyId, B.supplierName]) expect(json).not.toContain(leak);
        expect(r.rows.map((x) => x.invoiceId)).toEqual(monthOffset === -1 ? [A.invoiceId] : []);
      }
    } finally {
      await ownerDb.update(invoices).set({ invoiceDate: a0!.d }).where(eq(invoices.id, A.invoiceId));
      await ownerDb.update(invoices).set({ invoiceDate: b0!.d }).where(eq(invoices.id, B.invoiceId));
    }
  });

  it('remind on an own invoice with the restaurant pay run OFF → PRECONDITION_FAILED; a foreign id still NOT_FOUND', async () => {
    await setFlag(A, false);
    try {
      await expect(asA().payRun.remind({ invoiceId: A.invoiceId })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      await expect(asA().payRun.remind({ invoiceId: B.invoiceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    } finally {
      await setFlag(A, true);
    }
  });

  it('unmarkPaid requires a reason (owner I7) — BAD_REQUEST without one, before any lookup', async () => {
    const items = [{ invoiceId: A.invoiceId, expectedStatus: 'paid' as const }];
    await expect(asA().payRun.unmarkPaid({ items, clientMutationId: 'cmid-noreason-1' } as never)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(asA().payRun.unmarkPaid({ items, reason: '  ', clientMutationId: 'cmid-noreason-2' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('PAY_RUN_MARK_PAID off ⇒ NOT_IMPLEMENTED on an own invoice, nothing written', async () => {
    const prev = process.env.PAY_RUN_MARK_PAID;
    delete process.env.PAY_RUN_MARK_PAID;
    try {
      const items = [{ invoiceId: A.invoiceId, expectedStatus: 'matched' as const }];
      await expect(
        asA('bookkeeper').payRun.markPaid({ items, paidOn: '2026-10-25', method: 'bank_transfer', clientMutationId: 'cmid-off-0001' }),
      ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
      await expect(asA().payRun.unmarkPaid({ items, reason: 'נרשם בטעות', clientMutationId: 'cmid-off-0002' })).rejects.toMatchObject({
        code: 'NOT_IMPLEMENTED',
      });
      expect((await asA().payRun.list({ now: NOW })).markPaidEnabled).toBe(false);
    } finally {
      if (prev !== undefined) process.env.PAY_RUN_MARK_PAID = prev;
    }
    const [a] = await ownerDb.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, A.invoiceId));
    expect(a!.status).toBe('matched');
  });
});

/* ── AU-14 · pre-flight + payment note (add-only) ─────────────────────────── */

describe('payRun.preflight / payRun.remittanceText / markPaid guard (AU-14)', () => {
  it("preflight: A never sees B's invoices, suppliers or ₪, even when B's ids are passed; receiver/chef FORBIDDEN", async () => {
    const all = await asA('bookkeeper').payRun.preflight();
    const json = JSON.stringify(all);
    for (const leak of [B.invoiceId, B.supplierId, B.supplierName]) expect(json).not.toContain(leak);
    const probed = await asA().payRun.preflight({ invoiceIds: [B.invoiceId] });
    expect(probed.invoices).toEqual([]);
    expect(probed.summary?.atRiskIls ?? 0).toBe(0);
    for (const role of ['receiver', 'chef'] as const) {
      await expect(asA(role).payRun.preflight()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });

  it("remittanceText: B's supplier or invoice (alone or mixed) → NOT_FOUND, same message as an unknown id; receiver/chef FORBIDDEN", async () => {
    const errOf = (p: Promise<unknown>) =>
      p.then(
        () => null,
        (e: { code?: string; message?: string }) => ({ code: e.code, message: e.message }),
      );
    const ghost = '00000000-0000-4000-8000-00000000beef';
    expect(await errOf(asA().payRun.remittanceText({ supplierId: B.supplierId, invoiceIds: [B.invoiceId] }))).toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await errOf(asA().payRun.remittanceText({ supplierId: B.supplierId, invoiceIds: [A.invoiceId] }))).toEqual(
      await errOf(asA().payRun.remittanceText({ supplierId: ghost, invoiceIds: [A.invoiceId] })),
    );
    const mixed = await errOf(asA().payRun.remittanceText({ supplierId: A.supplierId, invoiceIds: [A.invoiceId, B.invoiceId] }));
    expect(mixed).toMatchObject({ code: 'NOT_FOUND' });
    expect(mixed).toEqual(await errOf(asA().payRun.remittanceText({ supplierId: A.supplierId, invoiceIds: [A.invoiceId, ghost] })));
    for (const role of ['receiver', 'chef'] as const) {
      await expect(asA(role).payRun.remittanceText({ supplierId: A.supplierId, invoiceIds: [A.invoiceId] })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
  });

  it('markPaid (flag on): an unacknowledged soft flag → PRECONDITION_FAILED before any write; acknowledged → reaches the write (NOT_IMPLEMENTED until H-03)', async () => {
    const prev = process.env.PAY_RUN_MARK_PAID;
    process.env.PAY_RUN_MARK_PAID = '1';
    const items = [{ invoiceId: A.invoiceId, expectedStatus: 'matched' as const }];
    try {
      // A's supplier was never paid → `first_payment` (soft).
      await expect(
        asA('bookkeeper').payRun.markPaid({ items, paidOn: '2026-10-25', method: 'bank_transfer', clientMutationId: 'cmid-au14-0001' }),
      ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'preflight_unacknowledged' });
      // G-15b (orchestrator 28.11, owner sign-off): A's supplier was never paid ⇒ new supplier ⇒
      // owner-only. The owner, acknowledged, reaches the write (NOT_IMPLEMENTED until H-03).
      await expect(
        asA('owner').payRun.markPaid({
          items,
          paidOn: '2026-10-25',
          method: 'bank_transfer',
          acknowledgedFlags: [{ invoiceId: A.invoiceId, kinds: ['first_payment'] }],
          clientMutationId: 'cmid-au14-0002',
        }),
      ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
      // …and the bookkeeper, acknowledged, is FORBIDDEN by the owner rule — code only, nothing written.
      const auditsBefore = await ownerDb.execute(sql`SELECT count(*)::int AS n FROM audit_log WHERE restaurant_id = ${A.restaurantId}`);
      const invBefore = await ownerDb.select().from(invoices).where(eq(invoices.id, A.invoiceId));
      const refused = await asA('bookkeeper')
        .payRun.markPaid({
          items,
          paidOn: '2026-10-25',
          method: 'bank_transfer',
          acknowledgedFlags: [{ invoiceId: A.invoiceId, kinds: ['first_payment'] }],
          clientMutationId: 'cmid-au14-0004',
        })
        .catch((e: unknown) => e);
      expect(refused).toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
      expect((refused as { cause: { appParams?: unknown } }).cause.appParams).toBeUndefined();
      expect(await ownerDb.execute(sql`SELECT count(*)::int AS n FROM audit_log WHERE restaurant_id = ${A.restaurantId}`)).toEqual(auditsBefore);
      expect(await ownerDb.select().from(invoices).where(eq(invoices.id, A.invoiceId))).toEqual(invBefore);
      // A foreign id is still NOT_FOUND first (W2-03's ownership check runs before the guard).
      await expect(
        asA().payRun.markPaid({
          items: [{ invoiceId: B.invoiceId, expectedStatus: 'matched' }],
          paidOn: '2026-10-25',
          method: 'bank_transfer',
          acknowledgedFlags: [{ invoiceId: B.invoiceId, kinds: ['first_payment'] }],
          clientMutationId: 'cmid-au14-0003',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    } finally {
      if (prev === undefined) delete process.env.PAY_RUN_MARK_PAID;
      else process.env.PAY_RUN_MARK_PAID = prev;
    }
    const [a] = await ownerDb.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, A.invoiceId));
    expect(a!.status).toBe('matched');
  });
});
