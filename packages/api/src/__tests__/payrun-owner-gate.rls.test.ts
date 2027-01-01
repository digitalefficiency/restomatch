import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  createDb,
  ensureRlsAppRole,
  eq,
  invoiceLines,
  invoices,
  matchRuns,
  memberships,
  restaurants,
  testDbUrl,
  users,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * W2-03 × G-15b on the RLS-enforced app role (`restomatch_app`, no BYPASSRLS), like production:
 * the gate's audit_log and memberships reads must see what they need under tenant RLS, or a
 * narrower visibility would fail OPEN. The editor and the marker are different users.
 * (review 3 of #380, item 4)
 */

const TEST_DB_URL = testDbUrl();
const ownerDb = createDb(TEST_DB_URL);
let appDb: Database;
let A: Tenant;
let B: Tenant;
const prevFlag = process.env.PAY_RUN_MARK_PAID;

async function user(email: string, restaurantId: string, role: 'owner' | 'manager' | 'bookkeeper') {
  const [u] = await ownerDb.insert(users).values({ email, name: email }).returning({ id: users.id });
  await ownerDb.insert(memberships).values({ userId: u!.id, restaurantId, role });
  return u!.id;
}
function as(userId: string, role: Session['role']) {
  const ctx: AppContext = { db: appDb, session: { userId, restaurantId: A.restaurantId, role } };
  return appRouter.createCaller(ctx);
}
async function invoice(total: string) {
  const [row] = await ownerDb
    .insert(invoices)
    .values({ restaurantId: A.restaurantId, supplierId: A.supplierId, totalInclVat: total, status: 'matched', source: 'manual' })
    .returning({ id: invoices.id, status: invoices.status });
  // Checked against its goods: payable, so only this gate is in play.
  await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: row!.id, overallStatus: 'clean', totalDiscrepancyAmount: '0' });
  return { invoiceId: row!.id, expectedStatus: row!.status };
}
async function line(invoiceId: string, lineTotal: string) {
  const [l] = await ownerDb
    .insert(invoiceLines)
    .values({ invoiceId, rawDescription: 'שמן זית', qtyBilled: '1', unit: 'יח', unitPriceBilled: lineTotal, lineTotal })
    .returning({ id: invoiceLines.id });
  return l!.id;
}
function markPaid(userId: string, item: { invoiceId: string; expectedStatus: string }) {
  return as(userId, 'manager').payRun.markPaid({
    items: [item as never],
    paidOn: '2026-11-20',
    method: 'bank_transfer',
    acknowledgedFlags: [{ invoiceId: item.invoiceId, kinds: ['possible_duplicate', 'first_payment'] }],
    clientMutationId: `cmid-rls-${crypto.randomUUID()}`,
  });
}

beforeAll(async () => {
  await applyCoreTenantRls(TEST_DB_URL);
  await applyAuditImmutableRls(TEST_DB_URL);
  await applyAuthCredentialTables(TEST_DB_URL);
  appDb = createDb(await ensureRlsAppRole(TEST_DB_URL));
});
beforeEach(async () => {
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'RA');
  B = await seedTenant(ownerDb, 'RB');
  await ownerDb
    .update(restaurants)
    .set({ settings: { features: { payRun: true } } as (typeof restaurants.$inferInsert)['settings'] })
    .where(eq(restaurants.id, A.restaurantId));
  // Known supplier: one earlier PAID invoice (only the amount rule in play).
  await ownerDb.insert(invoices).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, totalInclVat: '100.00', status: 'paid', source: 'manual' });
  process.env.PAY_RUN_MARK_PAID = '1';
});
afterEach(() => {
  if (prevFlag === undefined) delete process.env.PAY_RUN_MARK_PAID;
  else process.env.PAY_RUN_MARK_PAID = prevFlag;
});
afterAll(async () => {
  await resetDb(ownerDb);
});

describe('owner pay-approval gate on the app role', () => {
  it('P1: manager 1 lowers a hand line (no OCR total) ⇒ manager 2 is FORBIDDEN', async () => {
    const editor = await user('ed1@test.local', A.restaurantId, 'manager');
    const marker = await user('mk1@test.local', A.restaurantId, 'manager');
    const item = await invoice('5900.00');
    const l = await line(item.invoiceId, '5000.00');
    await as(editor, 'manager').receiving.updateInvoiceLine({ lineId: l, patch: { lineTotal: 100, unitPriceBilled: 100 } });
    await ownerDb.update(invoices).set({ totalInclVat: '118.00' }).where(eq(invoices.id, item.invoiceId));
    await expect(markPaid(marker, item)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });

  it('P2: manager 1 lowers the line and the header ⇒ manager 2 is FORBIDDEN', async () => {
    const editor = await user('ed2@test.local', A.restaurantId, 'manager');
    const marker = await user('mk2@test.local', A.restaurantId, 'manager');
    const item = await invoice('5900.00');
    const l = await line(item.invoiceId, '5000.00');
    await as(editor, 'manager').receiving.updateInvoiceLine({ lineId: l, patch: { lineTotal: 100, unitPriceBilled: 100 } });
    await as(editor, 'manager').receiving.updateInvoiceHeader({ invoiceId: item.invoiceId, patch: { totalExclVat: 100, vatAmount: 18, totalInclVat: 118 } });
    await expect(markPaid(marker, item)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it("the owner's own edits stay trusted ⇒ manager 2 reaches the write", async () => {
    const marker = await user('mk3@test.local', A.restaurantId, 'manager');
    const item = await invoice('5900.00');
    const l = await line(item.invoiceId, '5000.00');
    await as(A.ownerUserId, 'owner').receiving.updateInvoiceLine({ lineId: l, patch: { lineTotal: 100, unitPriceBilled: 100 } });
    await as(A.ownerUserId, 'owner').receiving.updateInvoiceHeader({ invoiceId: item.invoiceId, patch: { totalExclVat: 100, vatAmount: 18, totalInclVat: 118 } });
    await expect(markPaid(marker, item)).resolves.toMatchObject({ invoiceIds: [item.invoiceId] });
  });

  it("an owner of ANOTHER restaurant who is only a manager here counts as a non-owner", async () => {
    const crossOwner = await user('xo@test.local', B.restaurantId, 'owner');
    await ownerDb.insert(memberships).values({ userId: crossOwner, restaurantId: A.restaurantId, role: 'manager' });
    const marker = await user('mk4@test.local', A.restaurantId, 'manager');
    const item = await invoice('5900.00');
    const l = await line(item.invoiceId, '5000.00');
    await as(crossOwner, 'manager').receiving.updateInvoiceLine({ lineId: l, patch: { lineTotal: 100, unitPriceBilled: 100 } });
    await ownerDb.update(invoices).set({ totalInclVat: '118.00' }).where(eq(invoices.id, item.invoiceId));
    await expect(markPaid(marker, item)).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
  });
});
