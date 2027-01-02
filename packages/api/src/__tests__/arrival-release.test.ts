/**
 * Owner decision 01.01.2027: an invoice that came without an order can be released for payment, by the
 * owner for any sum and by management while it is under the owner's own ₪5,000 rule (11.11). The rows
 * here are routed by the real rules (`evaluateApproval`), never by hand.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { activityEvents, and, auditLog, createDb, discrepancies, eq, invoices, matchRuns, memberships, purchaseOrders, restaurants, sql, testDbUrl, type UserRole } from '@restomatch/db';
import { appRouter } from '../index';
import { evaluateApproval } from '../approvals/engine';
import { bulkRefusals } from '../approvals/bulkPolicy';
import { decisionStillApplies, type PriorDecision } from '../match/persist';
import { canDecideGap } from '../lib/roles';
import { resetDb, seedPlans, seedTenant } from './fixtures';
import { addGap, addInvoice, callerAs, seedDesk, type Desk } from './approvals-desk.fixtures';

const db = createDb(testDbUrl());
let T: Desk;
let B: Desk;

/** An invoice of `total` with no order: one row, as the engine writes it. */
async function arrival(total: string, t = T, n = total) {
  const { invoiceId, matchRunId } = await addInvoice(db, t, `ua-${n}`, { totalInclVat: total });
  const d = evaluateApproval({
    discrepancy: { type: 'UNORDERED_ARRIVAL', severity: 'block', deltaAmount: Number(total) },
    matchRun: { totalDiscrepancyAmount: Number(total), totalInvoiceAmount: Number(total), poExists: false },
  });
  const id = await addGap(db, t, matchRunId, { type: 'UNORDERED_ARRIVAL', severity: 'block', deltaAmount: total, requiresRole: d.requiredRole });
  await db.update(discrepancies).set({ ruleId: d.ruleId }).where(eq(discrepancies.id, id));
  return { id, invoiceId, matchRunId };
}
const release = (role: UserRole, id: string, t = T) =>
  callerAs(db, t, role).approvals.reject({ discrepancyId: id, reason: 'הוזמן בטלפון', reasonCode: 'ordered_by_phone', expectedStatus: 'open' });
const holdsOf = async (invoiceId: string) =>
  (await callerAs(db, T, 'owner').payRun.list({})).rows.find((r) => r.invoiceId === invoiceId)!.holds.map((h) => h.kind);

beforeEach(async () => {
  await resetDb(db);
  await seedPlans(db);
  T = await seedDesk(db, 'UA');
  B = await seedDesk(db, 'UB');
  await db.update(restaurants).set({ settings: { features: { payRun: true } } as never }).where(eq(restaurants.id, T.restaurantId));
});
afterAll(() => resetDb(db));

describe('who releases an invoice that came without an order', () => {
  it.each<[UserRole, string]>([['owner', '9000.00'], ['owner', '4999.99'], ['manager', '4999.99']])('%s releases ₪%s, and every place agrees', async (role, total) => {
    const a = await arrival(total);
    const me = callerAs(db, T, role);
    expect(await holdsOf(a.invoiceId)).toContain('pending_link');
    expect((await me.approvals.myQueue({ scope: 'all' })).find((r) => r.id === a.id)!.canAct).toBe(true);
    expect((await me.invoices.detail({ invoiceId: a.invoiceId })).holding).toMatchObject({ canAct: true, decideGapId: a.id });
    await release(role, a.id);
    expect(await holdsOf(a.invoiceId)).not.toContain('pending_link');
    expect((await me.invoices.detail({ invoiceId: a.invoiceId })).state).toBe('clean');
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, a.id), eq(auditLog.action, 'discrepancy.rejected')));
    expect(audit!.after).toMatchObject({ reasonCode: 'ordered_by_phone', role });
    expect(await db.select().from(activityEvents).where(eq(activityEvents.entityId, a.id))).toHaveLength(1);
    await me.approvals.reopen({ discrepancyId: a.id });
    expect(await holdsOf(a.invoiceId)).toContain('pending_link');
  });

  it('₪5,000.00 is the owner’s: management is refused and reads that it waits for the owner', async () => {
    const a = await arrival('5000.00');
    const manager = callerAs(db, T, 'manager');
    await expect(release('manager', a.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await manager.approvals.myQueue({ scope: 'all' })).find((r) => r.id === a.id)).toMatchObject({ canAct: false, waitingOn: 'owner' });
    expect((await manager.invoices.detail({ invoiceId: a.invoiceId })).holding).toMatchObject({ canAct: false, role: 'owner' });
  });

  it.each<UserRole>(['bookkeeper', 'receiver', 'chef'])('%s never releases one', async (role) => {
    const a = await arrival('100.00');
    await expect(release(role, a.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('another restaurant’s row does not exist', async () => {
    const theirs = await arrival('100.00', B);
    await expect(release('owner', theirs.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('management gives a reason: a bare approval stays the owner’s', async () => {
    const a = await arrival('100.00');
    await expect(callerAs(db, T, 'manager').approvals.approve({ discrepancyId: a.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('two people at once: one release, the other reads who decided', async () => {
    const a = await arrival('100.00');
    const both = await Promise.allSettled([release('owner', a.id), release('manager', a.id)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'CONFLICT' });
  });

  it('only who released takes it back, and only inside the window', async () => {
    const a = await arrival('100.00');
    await release('manager', a.id);
    await expect(callerAs(db, T, 'owner').approvals.reopen({ discrepancyId: a.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(callerAs(db, T, 'bookkeeper', T.users.manager).approvals.reopen({ discrepancyId: a.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await db.update(auditLog).set({ at: new Date(Date.now() - 16_000) }).where(eq(auditLog.entityId, a.id));
    await expect(callerAs(db, T, 'manager').approvals.reopen({ discrepancyId: a.id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('passed on to the owner, it is the owner’s', async () => {
    const a = await arrival('100.00');
    await callerAs(db, T, 'manager').approvals.escalate({ discrepancyId: a.id });
    const manager = callerAs(db, T, 'manager');
    expect((await manager.approvals.myQueue({ scope: 'all' })).find((r) => r.id === a.id)!.canAct).toBe(false);
    await expect(release('manager', a.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a row with no stored rule is the owner’s (fails closed)', () => {
    expect(canDecideGap('manager', { type: 'UNORDERED_ARRIVAL', status: 'open', requiredRole: 'owner', ruleId: null })).toBe(false);
    expect(canDecideGap('manager', { type: 'UNORDERED_ITEM', status: 'open', requiredRole: 'owner', ruleId: 'severity-block' })).toBe(false);
  });
});

describe('the counts of management', () => {
  it('its own queue, its tile and the other lanes say the same', async () => {
    const small = await arrival('100.00');
    await arrival('5000.00');
    const manager = callerAs(db, T, 'manager');
    const mine = await manager.approvals.myQueue();
    expect(mine.map((r) => r.id)).toContain(small.id);
    expect(mine.every((r) => r.canAct)).toBe(true);
    const s = await manager.approvals.queueSummary();
    expect(s.count).toBe(mine.length);
    expect(s.others.byRole).toEqual([{ role: 'owner', count: 1, amountIls: 0 }]);
    const owners = s.byRouting.find((r) => r.role === 'owner')!;
    expect(owners).toMatchObject({ count: 1, actCount: 0, canAct: false });
    expect(s.byRouting.find((r) => r.mine)).toMatchObject({ role: 'manager', count: mine.length, actCount: mine.length, canAct: true });
    const all = (await manager.approvals.myQueue({ scope: 'all' })).filter((r) => r.canAct).length;
    expect(s.byRouting.reduce((n, r) => n + r.actCount, 0)).toBe(all);
  });
});

describe('one answer to whose it is', () => {
  /** One arrival under the limit, one above it, and an ordinary gap of each role; the seed has one more of management's. */
  async function desk() {
    const small = await arrival('100.00');
    const large = await arrival('5000.00');
    const { matchRunId } = await addInvoice(db, T, 'ua-gaps');
    for (const requiresRole of ['owner', 'manager', 'bookkeeper'] as const) await addGap(db, T, matchRunId, { deltaAmount: '60.00', requiresRole });
    await db.update(invoices).set({ invoiceDate: new Date() }).where(eq(invoices.restaurantId, T.restaurantId)); // the list is a month's
    return { small, large };
  }
  const read = async (role: UserRole) => {
    const me = callerAs(db, T, role);
    const [badges, summary, rows, all, list] = [await me.nav.badges(), await me.approvals.queueSummary(), await me.approvals.myQueue({ scope: 'mine' }), await me.approvals.myQueue({ scope: 'all' }), await me.invoices.list({})];
    return { badge: badges.badges.approvals?.count ?? 0, summary, rows, all, list };
  };

  it('management: the badge, the desk’s headline, the list’s headline and its own rows are one number', async () => {
    const { small, large } = await desk();
    const r = await read('manager');
    expect(r.rows).toHaveLength(3);
    expect(r.summary.byRouting.find((g) => g.mine)).toMatchObject({ role: 'manager', count: 3, canAct: true });
    expect(r.list.open.byRouting.find((g) => g.mine)!.count).toBe(3);
    expect(r.badge).toBe(3);
    // Each row stands in the group that counts it, and the others are the rest.
    for (const g of r.summary.byRouting) expect(r.all.filter((x) => x.routing === g.role), g.role).toHaveLength(g.count);
    expect(r.summary.others.count).toBe(r.all.length - 3);
    expect(r.list.open.count).toBe(r.all.length);
    expect(r.all.find((x) => x.id === small.id)).toMatchObject({ routing: 'manager', waitingOn: 'manager', shared: true });
    expect(r.all.find((x) => x.id === large.id)).toMatchObject({ routing: 'owner', waitingOn: 'owner', shared: false });
    expect(r.list.rows.find((x) => x.id === small.invoiceId)!.holding).toMatchObject({ role: 'manager', mine: true, shared: true });
    const detail = await callerAs(db, T, 'manager').invoices.detail({ invoiceId: small.invoiceId });
    expect(detail.holding).toMatchObject({ role: 'manager', mine: true, shared: true });
  });

  it('the owner: every arrival stays in the owner’s own count', async () => {
    const { small } = await desk();
    const r = await read('owner');
    expect(r.summary.byRouting.map((g) => [g.role, g.count])).toEqual([['owner', 3], ['manager', 2], ['bookkeeper', 1]]);
    expect(r.all.find((x) => x.id === small.id)).toMatchObject({ routing: 'owner', shared: true });
  });

  it('a restaurant with no manager: it is the owner’s alone', async () => {
    const { small } = await desk();
    await db.delete(memberships).where(and(eq(memberships.restaurantId, T.restaurantId), eq(memberships.role, 'manager')));
    const r = await read('owner');
    expect(r.all.find((x) => x.id === small.id)).toMatchObject({ routing: 'owner', shared: false });
  });

  it('a month that is over leads management to what is theirs too', async () => {
    const a = await arrival('100.00');
    const then = new Date();
    then.setUTCDate(1);
    then.setUTCMonth(then.getUTCMonth() - 1, 15);
    await db.update(invoices).set({ invoiceDate: then }).where(eq(invoices.id, a.invoiceId));
    expect((await callerAs(db, T, 'manager').invoices.list({})).earlier).toMatchObject({ monthOffset: -1, count: 1 });
  });
});

describe('a release covers the arrival and nothing else', () => {
  it('is never part of a bulk decision, also at another severity', async () => {
    const a = await arrival('100.00');
    await expect(
      callerAs(db, T, 'owner').approvals.decideMany({
        items: [{ discrepancyId: a.id, expectedStatus: 'open' }], decision: 'rejected', reasonCode: 'ordered_by_phone', reason: 'הוזמן בטלפון', clientMutationId: 'bulk-arrival-1',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect([...bulkRefusals([{ discrepancyId: 'x', invoiceId: null, severity: 'warn', type: 'UNORDERED_ARRIVAL', claimAgorot: 0 }])]).toEqual([['x', 'block']]);
  });

  it('the release of management does not survive a re-match under the owner’s rule; the owner’s does', () => {
    const prior = (deciderRole: UserRole): PriorDecision => ({
      resolutionStatus: 'rejected', resolvedBy: 'u', resolvedAt: new Date(), resolutionNote: null, requiresRole: 'owner', severity: 'block', deltaAmount: 4500, deciderRole,
    });
    const next = (ruleId: string) => ({ type: 'UNORDERED_ARRIVAL', severity: 'block', deltaAmount: 4500, requiredRole: 'owner' as const, ruleId });
    expect(decisionStillApplies(prior('manager'), next('severity-block'))).toBe(true);
    expect(decisionStillApplies(prior('manager'), next('large-invoice-without-po'))).toBe(false);
    expect(decisionStillApplies(prior('owner'), next('large-invoice-without-po'))).toBe(true);
  });

  it('an order linked later opens its own gaps: the release stays with the arrival', async () => {
    const R = await seedTenant(db, 'R');
    await db.execute(sql`UPDATE goods_receipts SET status = 'completed' WHERE id = ${R.grId}`);
    const me = appRouter.createCaller({ db, session: { userId: R.ownerUserId, restaurantId: R.restaurantId, role: 'owner' } });
    // No order is in yet: the fixture's is still a draft, and nothing has run on the invoice.
    await db.delete(matchRuns).where(eq(matchRuns.invoiceId, R.invoiceId));
    const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, R.poId));
    await db.update(purchaseOrders).set({ status: 'draft' }).where(eq(purchaseOrders.id, R.poId));
    const first = await me.match.runForInvoice({ invoiceId: R.invoiceId });
    const arrivalOf = (run: string) => db.select().from(discrepancies).where(and(eq(discrepancies.matchRunId, run), eq(discrepancies.type, 'UNORDERED_ARRIVAL')));
    const [row] = await arrivalOf(first.matchRunId!);
    expect(row).toMatchObject({ type: 'UNORDERED_ARRIVAL', resolutionStatus: 'open' });
    await me.approvals.reject({ discrepancyId: row!.id, reason: 'הוזמן בטלפון', reasonCode: 'ordered_by_phone' });
    // Matched again with still no order, the release holds.
    const again = await me.match.runForInvoice({ invoiceId: R.invoiceId });
    expect(await arrivalOf(again.matchRunId!)).toMatchObject([{ type: 'UNORDERED_ARRIVAL', resolutionStatus: 'rejected' }]);
    await db.update(purchaseOrders).set({ status: po!.status }).where(eq(purchaseOrders.id, R.poId));
    const linked = await me.match.runForInvoice({ invoiceId: R.invoiceId });
    const gaps = await db.select().from(discrepancies).where(eq(discrepancies.matchRunId, linked.matchRunId!));
    expect(linked.poMatched).toBe(true);
    // Each waits for its own decision. Only the units that did not come, billed as QTY_OVER, are the system's: a ₪0 twin.
    expect(gaps.every((g) => g.type !== 'UNORDERED_ARRIVAL' && g.resolutionStatus === (g.type === 'QTY_SHORT' ? 'accepted' : 'open'))).toBe(true);
    expect(gaps.filter((g) => g.resolutionStatus === 'open').length).toBeGreaterThan(0);
  });
});
