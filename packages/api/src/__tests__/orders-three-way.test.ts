import { testDbUrl } from '@restomatch/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, discrepancies, eq, grLines, invoiceLines, matchRuns, poLines } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/** W2-06 §5.5 — ordered · received · billed · gap ₪ per PO line; receiver gets no ₪; tenant-isolated. */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const callerFor = (t: Tenant, role: Session['role'] = 'manager') =>
  appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as AppContext);

describe('orders.threeWay', () => {
  beforeAll(async () => {
    await resetDb(db);
    A = await seedTenant(db, 'A');
    B = await seedTenant(db, 'B');
    // Pair the fixture discrepancy with the PO line and the invoice line.
    const [il] = await db.select({ id: invoiceLines.id }).from(invoiceLines).where(eq(invoiceLines.invoiceId, A.invoiceId));
    await db
      .update(discrepancies)
      .set({ poLineId: A.poLineId, invoiceLineId: il!.id })
      .where(eq(discrepancies.id, A.discrepancyId));
  });
  afterAll(async () => {
    await resetDb(db);
  });

  it('per line: ordered 10, received 5 (the GR), billed 10 at ₪10, gap ₪100', async () => {
    const r = await callerFor(A).orders.threeWay({ poId: A.poId });
    expect(r).toMatchObject({ hasReceipt: true, hasInvoice: true, gapTotalIls: 100 });
    expect(r.lines).toEqual([
      expect.objectContaining({
        poLineId: A.poLineId,
        ordered: 10,
        received: 5,
        billed: 10,
        unitPriceExpected: 8.5,
        unitPriceBilled: 10,
        gapIls: 100,
      }),
    ]);
  });

  it('the receiver gets the quantities and no ₪ key', async () => {
    const r = await callerFor(A, 'receiver').orders.threeWay({ poId: A.poId });
    expect(r.lines[0]).toMatchObject({ ordered: 10, received: 5, billed: 10 });
    expect(JSON.stringify(r)).not.toMatch(/"(unitPrice\w*|\w*Ils|total\w*)"/);
  });

  it('a line nobody counted is unknown, and goods marked missing are 0', async () => {
    for (const [name, rejectReason] of [['שורה שלא נספרה', null], ['שורה שלא הגיעה', 'missing']] as const) {
      const [pl] = await db.insert(poLines).values({ poId: B.poId, productId: B.productId, rawDescription: name, qtyOrdered: '4', unit: 'kg' }).returning();
      await db.insert(grLines).values({ grId: B.grId, poLineId: pl!.id, qtyReceived: '0', qtyRejected: '0', rejectReason });
    }
    const r = await callerFor(B).orders.threeWay({ poId: B.poId });
    const received = Object.fromEntries(r.lines.map((l) => [l.name, l.received]));
    expect(received).toMatchObject({ 'שורה שלא נספרה': null, 'שורה שלא הגיעה': 0 });
  });

  it('goods nobody billed show what came and what was billed, and add no ₪ to the gap', async () => {
    const [run] = await db.select({ id: matchRuns.id }).from(matchRuns).where(eq(matchRuns.invoiceId, A.invoiceId));
    for (const [type, name, qtyBilled] of [['QTY_SHORT', 'הגיע פחות', '6'], ['MISSING_ON_INVOICE', 'לא חויב', null]] as const) {
      const [pl] = await db.insert(poLines).values({ poId: A.poId, rawDescription: name, qtyOrdered: '8', unit: 'kg', unitPriceExpected: '8' }).returning();
      const [il] = qtyBilled ? await db.insert(invoiceLines).values({ invoiceId: A.invoiceId, rawDescription: name, qtyBilled, unit: 'kg', unitPriceBilled: '8', lineTotal: '48' }).returning() : [];
      await db.insert(discrepancies).values({ restaurantId: A.restaurantId, matchRunId: run!.id, type, severity: 'warn', deltaAmount: '16', poLineId: pl!.id, invoiceLineId: il?.id ?? null, resolutionStatus: 'accepted' });
    }
    const r = await callerFor(A).orders.threeWay({ poId: A.poId });
    expect(r.gapTotalIls).toBe(100); // the fixture's own line, as before
    expect(Object.fromEntries(r.lines.map((l) => [l.name, [l.billed, l.gapIls]]))).toMatchObject({ 'הגיע פחות': [6, 0], 'לא חויב': [0, 0] });
  });

  it("B's PO → NOT_FOUND", async () => {
    await expect(callerFor(A).orders.threeWay({ poId: B.poId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
