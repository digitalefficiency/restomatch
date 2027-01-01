import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, discrepancies, eq, invoiceLines, poLines, products, testDbUrl } from '@restomatch/db';
import { appRouter } from '../index';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/**
 * A gap's item on the invoice screen: while the gap is open its desk row (`approvals.myQueue`) names the
 * item and its unit; once decided, the row is gone. An item that has no line on the invoice (ordered and
 * received, never billed) then had no name and its quantities no unit: `invoices.detail` carries both.
 */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;

const findings = async (t: Tenant) => {
  const d = await appRouter
    .createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role: 'owner' } })
    .invoices.detail({ invoiceId: t.invoiceId });
  return [...d.headerFindings, ...d.lines.flatMap((l) => l.findings)];
};
const setGap = (t: Tenant, v: Partial<typeof discrepancies.$inferInsert>) =>
  db.update(discrepancies).set(v).where(eq(discrepancies.id, t.discrepancyId));

beforeEach(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'GN');
  B = await seedTenant(db, 'OT');
  await db.update(poLines).set({ productId: A.productId, unit: 'ארגז' }).where(eq(poLines.id, A.poLineId));
  // The invoice has no line for this item.
  await db.update(invoiceLines).set({ productId: null }).where(eq(invoiceLines.id, A.invoiceLineId));
  await setGap(A, { type: 'QTY_SHORT', invoiceLineId: null, productId: A.productId, poLineId: A.poLineId });
});
afterAll(async () => {
  await resetDb(db);
});

describe('invoices.detail · the item of a gap with no invoice line', () => {
  it('has its catalog name and the order line’s unit, open and decided alike', async () => {
    const [p] = await db.select({ name: products.canonicalName }).from(products).where(eq(products.id, A.productId));
    const open = (await findings(A)).find((f) => f.id === A.discrepancyId)!;
    expect(open).toMatchObject({ productName: p!.name, orderedUnit: 'ארגז' });

    await setGap(A, { resolutionStatus: 'accepted', resolvedAt: new Date(), resolvedBy: A.ownerUserId });
    const decided = (await findings(A)).find((f) => f.id === A.discrepancyId)!;
    expect(decided.resolutionStatus).toBe('accepted');
    expect(decided).toMatchObject({ productName: p!.name, orderedUnit: 'ארגז' });
  });

  it('never takes a name or a unit from another restaurant', async () => {
    await db.update(poLines).set({ unit: 'סודי' }).where(eq(poLines.id, B.poLineId));
    await setGap(A, { productId: B.productId, poLineId: B.poLineId });
    const f = (await findings(A)).find((x) => x.id === A.discrepancyId)!;
    expect(f).toMatchObject({ productName: null, orderedUnit: null });
  });
});
