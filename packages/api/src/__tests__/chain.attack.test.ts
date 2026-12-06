import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  billingAccounts,
  createDb,
  discrepancies,
  ensureRlsAppRole,
  eq,
  invoiceLines,
  memberships,
  products,
  restaurants,
  subscriptions,
  suppliers,
  testDbUrl,
  users,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { alertWeek, chainScopeOf, NOT_BILLING_OWNER, pickAlertFocus, type ChainAlertBranch, type MembershipRow } from '../routers/chain';
import { attachSubscription, resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * CHAIN ATTACK SUITE — runs the chain router on the RLS-enforced app role
 * (`restomatch_app`, no BYPASSRLS), exactly like production.
 *
 * Topology (one billing account "ACCT" on the chain plan):
 *   A   — owner: userA        (ACCT)   leak ₪100
 *   A2  — owner: userA        (ACCT)   leak ₪40
 *   M   — userA is MANAGER    (ACCT)   leak ₪7     → excluded from A's chain
 *   B   — owner: userB only   (ACCT)   leak ₪90    → userA is not a member
 *   X   — owner: userA        (OTHER account) ₪3   → a different business
 *
 * userA's chain = {A, A2}: ₪140 of ₪200 spend. Nothing of B, M or X may leak
 * into it, and no client-supplied id may reach B.
 */

const TEST_DB_URL = testDbUrl();
const ownerDb = createDb(TEST_DB_URL);
let appDb: Database;

let A: Tenant;
let A2: Tenant;
let M: Tenant;
let B: Tenant;
let X: Tenant;
let acct: string;

function caller(userId: string, restaurantId: string | null, role: Session['role'] = 'owner') {
  const ctx: AppContext = { db: appDb, session: { userId, restaurantId, role } };
  return appRouter.createCaller(ctx);
}
const asA = () => caller(A.ownerUserId, A.restaurantId);

async function setLeak(t: Tenant, delta: string) {
  await ownerDb
    .update(discrepancies)
    .set({ deltaAmount: delta })
    .where(eq(discrepancies.restaurantId, t.restaurantId));
}

beforeAll(async () => {
  await applyCoreTenantRls(TEST_DB_URL);
  await applyAuditImmutableRls(TEST_DB_URL);
  await applyAuthCredentialTables(TEST_DB_URL);
  appDb = createDb(await ensureRlsAppRole(TEST_DB_URL));
  await resetDb(ownerDb);
  await seedPlans(ownerDb);

  A = await seedTenant(ownerDb, 'A');
  A2 = await seedTenant(ownerDb, 'A2');
  M = await seedTenant(ownerDb, 'M');
  B = await seedTenant(ownerDb, 'B');
  X = await seedTenant(ownerDb, 'X');

  acct = await attachSubscription(ownerDb, A.restaurantId, { planKey: 'chain', status: 'active' });
  // userA pays for ACCT.
  await ownerDb.update(billingAccounts).set({ ownerUserId: A.ownerUserId }).where(eq(billingAccounts.id, acct));
  for (const t of [A2, M, B]) {
    await ownerDb.update(restaurants).set({ billingAccountId: acct }).where(eq(restaurants.id, t.restaurantId));
  }
  await attachSubscription(ownerDb, X.restaurantId, { planKey: 'chain', status: 'active' });

  await ownerDb.insert(memberships).values([
    { userId: A.ownerUserId, restaurantId: A2.restaurantId, role: 'owner' },
    { userId: A.ownerUserId, restaurantId: M.restaurantId, role: 'manager' },
    { userId: A.ownerUserId, restaurantId: X.restaurantId, role: 'owner' },
  ]);

  await setLeak(A2, '40.00');
  await setLeak(M, '7.00');
  await setLeak(B, '90.00');
  await setLeak(X, '3.00');
});

afterAll(async () => {
  await resetDb(ownerDb);
});

describe('chain rule (pure)', () => {
  const row = (id: string, role: MembershipRow['role'], acctId: string | null): MembershipRow => ({
    restaurantId: id,
    name: id,
    role,
    billingAccountId: acctId,
  });

  it('owner branches on the active billing account only', () => {
    const rows = [row('a', 'owner', 'k'), row('a2', 'owner', 'k'), row('m', 'manager', 'k'), row('x', 'owner', 'z')];
    expect(chainScopeOf(rows, 'a').branches.map((b) => b.restaurantId).sort()).toEqual(['a', 'a2']);
  });
  it('no billing account ⇒ the active branch alone', () => {
    const rows = [row('a', 'owner', null), row('b', 'owner', null)];
    expect(chainScopeOf(rows, 'a').branches.map((b) => b.restaurantId)).toEqual(['a']);
  });
  it('a manager or a non-member active branch is FORBIDDEN', () => {
    const rows = [row('a', 'owner', 'k'), row('m', 'manager', 'k')];
    expect(() => chainScopeOf(rows, 'm')).toThrow(/owner-only/);
    expect(() => chainScopeOf(rows, 'nope')).toThrow(/owner-only/);
    expect(() => chainScopeOf(rows, null)).toThrow(/owner-only/);
  });
});

describe('chain.branches', () => {
  it('lists only the caller-owned branches of the shared billing account', async () => {
    const res = await asA().chain.branches();
    expect(res.branches.map((b) => b.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
    expect(res.branches.find((b) => b.isActive)?.restaurantId).toBe(A.restaurantId);
    expect(res.planKey).toBe('chain');
    expect(res.chainEnabled).toBe(true);
    expect(res.branchLimit).toBe(5);
  });

  it('B (same billing account, no shared membership) sees only its own branch', async () => {
    const res = await caller(B.ownerUserId, B.restaurantId).chain.branches();
    expect(res.branches.map((b) => b.restaurantId)).toEqual([B.restaurantId]);
    expect(res.canAddBranch).toBe(false); // not the payer of the shared account
  });

  it('is FORBIDDEN from a manager-only active branch', async () => {
    await expect(caller(A.ownerUserId, M.restaurantId, 'owner').chain.branches()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('a forged session pointing at B (no membership) is FORBIDDEN — DB membership wins', async () => {
    await expect(caller(A.ownerUserId, B.restaurantId, 'owner').chain.branches()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(caller(A.ownerUserId, B.restaurantId, 'owner').chain.overview()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});

describe('chain.overview', () => {
  it('sums A + A2 only (₪140 of ₪200) — nothing of B, M or X', async () => {
    const o = await asA().chain.overview();
    expect(o.branches.map((b) => b.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
    expect(o.totals.leakIls).toBe(140);
    expect(o.totals.spendIls).toBe(200);
    expect(o.totals.leakPct).toBeCloseTo(0.7, 10);
    expect(o.totals.pendingApprovals).toBe(2);
    expect(o.heatmap).toHaveLength(2);
    expect(o.months).toHaveLength(6);
    expect(o.periodStart).not.toBeNull();
    expect(o.compare).toBe('off');
    expect(o.totals.prevLeakIls).toBeNull();
    // Per-branch numbers are each branch's own.
    expect(o.branches.find((b) => b.restaurantId === A.restaurantId)?.leakIls).toBe(100);
    expect(o.branches.find((b) => b.restaurantId === A2.restaurantId)?.leakIls).toBe(40);
    expect(o.worstBranchId).toBe(A.restaurantId);
    // Suppliers are only the branches' own rows.
    const supplierNames = o.topSuppliers.map((s) => s.name);
    expect(supplierNames).not.toContain('ספק B');
    expect(supplierNames).not.toContain('ספק M');
    expect(o.topSuppliers.flatMap((s) => s.branchIds).every((id) => id === A.restaurantId || id === A2.restaurantId)).toBe(true);
  });

  it('B owner sees only B even though B shares the billing account', async () => {
    const o = await caller(B.ownerUserId, B.restaurantId).chain.overview();
    expect(o.branches.map((b) => b.restaurantId)).toEqual([B.restaurantId]);
    expect(o.totals.leakIls).toBe(90);
  });

  it('X (another billing account) is its own chain of one', async () => {
    const o = await caller(A.ownerUserId, X.restaurantId).chain.overview();
    expect(o.branches.map((b) => b.restaurantId)).toEqual([X.restaurantId]);
    expect(o.totals.leakIls).toBe(3);
  });

  it('follows the shared view period: a past custom range is empty, last_month has its own bounds', async () => {
    const past = await asA().chain.overview({ view: { period: 'custom', from: '2020-01-01', to: '2020-01-31' } });
    expect(past.totals.leakIls).toBe(0);
    expect(past.totals.spendIls).toBe(0);
    const thisMonth = await asA().chain.overview();
    const last = await asA().chain.overview({ view: { period: 'last_month' } });
    expect(last.periodEnd).toBe(thisMonth.periodStart);
    // last_12m includes this month's invoices.
    const year = await asA().chain.overview({ view: { period: 'last_12m' } });
    expect(year.totals.leakIls).toBe(140);
  });

  it('compare=prev returns the comparison totals and a per-branch delta', async () => {
    const o = await asA().chain.overview({ compare: 'prev' });
    expect(o.compare).toBe('prev');
    expect(o.totals.prevLeakIls).toBe(0);
    // The previous period has no invoices: nothing to compare against → no delta (not "▲ ₪100").
    expect(o.branches.find((b) => b.restaurantId === A.restaurantId)?.leakDeltaIls).toBeNull();
  });

  it('rejects malformed views and view filters', async () => {
    await expect(
      asA().chain.overview({ view: { period: 'custom', from: "2026-10-01'; --", to: '2026-10-31' } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(asA().chain.overview({ view: { period: 'custom' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      asA().chain.overview({ view: { period: 'this_month', filters: { supplierIds: [B.supplierId] } } as never }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('a single-branch tenant on a non-chain plan gets ENTITLEMENT_REQUIRED:chain', async () => {
    const solo = await seedTenant(ownerDb, 'S');
    await attachSubscription(ownerDb, solo.restaurantId, { planKey: 'pro', status: 'active' });
    await expect(caller(solo.ownerUserId, solo.restaurantId).chain.overview()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'ENTITLEMENT_REQUIRED:chain',
    });
  });
});

/* ── W3-01 · chain.matrix + chain.branchPeek (add-only) ───────────────────── */
describe('chain.matrix (W3-01)', () => {
  let bookkeeperId: string;
  beforeAll(async () => {
    // A bookkeeper on A and A2 (ACCT), and on X (another account) — never B or M.
    const [u] = await ownerDb
      .insert(users)
      .values({ email: 'bookkeeper-w301@attack.test', name: 'Bookkeeper W3-01', emailVerified: new Date() })
      .returning();
    bookkeeperId = u!.id;
    await ownerDb.insert(memberships).values([
      { userId: bookkeeperId, restaurantId: A.restaurantId, role: 'bookkeeper' },
      { userId: bookkeeperId, restaurantId: A2.restaurantId, role: 'bookkeeper' },
      { userId: bookkeeperId, restaurantId: X.restaurantId, role: 'bookkeeper' },
    ]);
  });

  const ids = (m: { branches: { restaurantId: string }[] }) => m.branches.map((b) => b.restaurantId).sort();

  it('scope all = A + A2 only; the pinned total equals chain.overview totals to the agora', async () => {
    const m = await asA().chain.matrix();
    const o = await asA().chain.overview();
    expect(ids(m)).toEqual([A.restaurantId, A2.restaurantId].sort());
    expect(m.pool.map((b) => b.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
    expect(m.branches.every((b) => b.status === 'ok')).toBe(true);
    expect(m.totals.partial).toBe(false);
    for (const k of ['leakIls', 'spendIls', 'claimedIls', 'caughtBeforePaymentIls', 'pendingApprovals'] as const) {
      expect(Math.round(m.totals[k] * 100)).toBe(Math.round(o.totals[k] * 100));
    }
    const ok = m.branches.filter((b) => b.status === 'ok');
    const sumAg = (f: (b: (typeof ok)[number]) => number) => ok.reduce((s, b) => s + Math.round(f(b) * 100), 0);
    expect(Math.round(m.totals.awaitingIls * 100)).toBe(sumAg((b) => (b.status === 'ok' ? b.awaitingIls : 0)));
    expect(m.worstBranchId).toBe(A.restaurantId);
    expect(m.lens).toBe('owner');
    const a = m.branches.find((b) => b.restaurantId === A.restaurantId);
    expect(a?.status === 'ok' && a.state).toBe('leak');
    expect(JSON.stringify(m)).not.toContain(B.restaurantId);
    expect(JSON.stringify(m)).not.toContain(M.restaurantId);
    expect(JSON.stringify(m)).not.toContain(X.restaurantId);
  });

  it('scope <id> narrows to one owned branch; B, M or a random id → NOT_FOUND', async () => {
    const one = await asA().chain.matrix({ scope: A2.restaurantId });
    expect(ids(one)).toEqual([A2.restaurantId]);
    expect(one.totals.leakIls).toBe(40);
    for (const bad of [B.restaurantId, M.restaurantId, X.restaurantId, randomUUID()]) {
      await expect(asA().chain.matrix({ scope: bad })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });

  it('scope g:<group> = the active billing account only; another group → NOT_FOUND; junk → all', async () => {
    const g = await asA().chain.matrix({ scope: `g:${acct}` });
    expect(ids(g)).toEqual([A.restaurantId, A2.restaurantId].sort());
    await expect(asA().chain.matrix({ scope: `g:${randomUUID()}` })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const junk = await asA().chain.matrix({ scope: "g:'; drop table x --" });
    expect(junk.scope).toEqual({ kind: 'all' });
    expect(ids(junk)).toEqual([A.restaurantId, A2.restaurantId].sort());
  });

  it('bookkeeper on the chain account reads the matrix (A + A2), never B / M / X', async () => {
    const m = await caller(bookkeeperId, A.restaurantId, 'bookkeeper').chain.matrix();
    expect(m.lens).toBe('bookkeeper');
    expect(ids(m)).toEqual([A.restaurantId, A2.restaurantId].sort());
    expect(m.totals.leakIls).toBe(140);
    for (const other of [B.restaurantId, M.restaurantId, X.restaurantId]) expect(JSON.stringify(m)).not.toContain(other);
    const bk = caller(bookkeeperId, A.restaurantId, 'bookkeeper');
    expect(ids(await bk.chain.matrix({ scope: `g:${acct}` }))).toEqual([A.restaurantId, A2.restaurantId].sort());
    for (const bad of [X.restaurantId, B.restaurantId, M.restaurantId, randomUUID(), `g:${randomUUID()}`]) {
      await expect(bk.chain.matrix({ scope: bad })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });

  it('bookkeeper active on X (another account) sees X alone, never A or A2', async () => {
    const m = await caller(bookkeeperId, X.restaurantId, 'bookkeeper').chain.matrix();
    expect(ids(m)).toEqual([X.restaurantId]);
    expect(JSON.stringify(m)).not.toContain(A.restaurantId);
    expect(JSON.stringify(m)).not.toContain(A2.restaurantId);
  });

  it('a forged session role is ignored: the DB membership decides the lens', async () => {
    const forged = caller(bookkeeperId, A.restaurantId, 'owner');
    expect((await forged.chain.matrix()).lens).toBe('bookkeeper');
    await expect(forged.chain.overview()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('bookkeeper stays read-only: chain writes and the owner-only overview are FORBIDDEN / NOT_FOUND', async () => {
    const bk = caller(bookkeeperId, A.restaurantId, 'bookkeeper');
    await expect(bk.chain.overview()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(bk.chain.addBranch({ name: 'bk branch' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(bk.chain.renameBranch({ restaurantId: A2.restaurantId, name: 'renamed by bk' })).rejects.toThrow();
    const [a2] = await ownerDb.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, A2.restaurantId));
    expect(a2?.name).not.toBe('renamed by bk');
  });

  it('manager-only active branch and a forged session (B, no membership) → FORBIDDEN', async () => {
    await expect(caller(A.ownerUserId, M.restaurantId, 'owner').chain.matrix()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(A.ownerUserId, B.restaurantId, 'owner').chain.matrix()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(bookkeeperId, B.restaurantId, 'bookkeeper').chain.matrix()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('branchPeek: own branch only; B / M / X / random → NOT_FOUND; forged session → FORBIDDEN', async () => {
    const p = await asA().chain.branchPeek({ restaurantId: A2.restaurantId });
    expect(p.restaurantId).toBe(A2.restaurantId);
    expect(p.leakIls).toBe(40);
    expect(p.biggestInvoices.length).toBeGreaterThan(0);
    for (const leak of [B.restaurantId, B.supplierId, M.restaurantId, M.supplierId, X.restaurantId]) {
      expect(JSON.stringify(p)).not.toContain(leak);
    }
    for (const bad of [B.restaurantId, M.restaurantId, X.restaurantId, randomUUID()]) {
      await expect(asA().chain.branchPeek({ restaurantId: bad })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    await expect(caller(A.ownerUserId, B.restaurantId, 'owner').chain.branchPeek({ restaurantId: A.restaurantId })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const bkCaller = caller(bookkeeperId, A.restaurantId, 'bookkeeper');
    const bk = await bkCaller.chain.branchPeek({ restaurantId: A2.restaurantId });
    expect(bk.leakIls).toBe(40);
    for (const bad of [B.restaurantId, M.restaurantId, X.restaurantId, randomUUID()]) {
      await expect(bkCaller.chain.branchPeek({ restaurantId: bad })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });
});

/* ── W3-01b · chain.byBranch (add-only) ───────────────────────────────────── */
describe('chain.byBranch (W3-01b)', () => {
  let bkId: string;
  const prevSettings = new Map<string, unknown>();
  const KINDS = ['approvals', 'payRun'] as const;
  const others = [() => B.restaurantId, () => M.restaurantId, () => X.restaurantId];

  beforeAll(async () => {
    const [u] = await ownerDb
      .insert(users)
      .values({ email: 'bookkeeper-w301b@attack.test', name: 'Bookkeeper W3-01b', emailVerified: new Date() })
      .returning();
    bkId = u!.id;
    await ownerDb.insert(memberships).values([
      { userId: bkId, restaurantId: A.restaurantId, role: 'bookkeeper' },
      { userId: bkId, restaurantId: A2.restaurantId, role: 'bookkeeper' },
      { userId: bkId, restaurantId: X.restaurantId, role: 'bookkeeper' },
    ]);
  });

  afterAll(async () => {
    for (const [id, settings] of prevSettings) {
      await ownerDb.update(restaurants).set({ settings: settings as never }).where(eq(restaurants.id, id));
    }
  });

  async function payRunOn(t: Tenant) {
    const [r] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, t.restaurantId));
    if (!prevSettings.has(t.restaurantId)) prevSettings.set(t.restaurantId, r?.settings ?? {});
    const s = (r?.settings ?? {}) as { features?: Record<string, unknown> };
    await ownerDb
      .update(restaurants)
      .set({ settings: { ...s, features: { ...(s.features ?? {}), payRun: true } } as never })
      .where(eq(restaurants.id, t.restaurantId));
  }

  it('approvals per branch equal each branch’s own approvals.queueSummary; A + A2 only, every row ok', async () => {
    const r = await asA().chain.byBranch({ kind: 'approvals' });
    expect(r.rows.map((x) => x.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
    expect(r.rows.every((x) => x.status === 'ok')).toBe(true);
    for (const t of [A, A2]) {
      const own = await caller(A.ownerUserId, t.restaurantId).approvals.queueSummary();
      const row = r.rows.find((x) => x.restaurantId === t.restaurantId);
      expect(row?.status).toBe('ok');
      if (row?.status === 'ok') {
        expect(row.approvals?.count).toBe(own.count);
        expect(Math.round((row.approvals?.toDecideIls ?? -1) * 100)).toBe(Math.round(own.toDecide.amountIls * 100));
      }
    }
    const sumAg = r.rows.reduce((s, x) => s + (x.status === 'ok' ? Math.round((x.approvals?.toDecideIls ?? 0) * 100) : 0), 0);
    expect(Math.round((r.totals.approvals?.toDecideIls ?? -1) * 100)).toBe(sumAg);
    for (const o of others) expect(JSON.stringify(r)).not.toContain(o());
  });

  it('payRun per branch: flag off ⇒ enabled false and no ₪ total (never a fake ₪0); B/M/X never in the payload', async () => {
    const r = await asA().chain.byBranch({ kind: 'payRun' });
    expect(r.rows.every((x) => x.status === 'ok' && x.payRun?.enabled === false)).toBe(true);
    expect(r.totals.payRun).toBeNull();
    for (const o of others) expect(JSON.stringify(r)).not.toContain(o());
  });

  it('payRun ₪: flag on for A, A2 and B ⇒ each row = that branch’s own payRun.month totals, Σ excludes B', async () => {
    for (const t of [A, A2, B]) await payRunOn(t);
    const r = await asA().chain.byBranch({ kind: 'payRun' });
    expect(r.rows.map((x) => x.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
    let sumAg = 0;
    for (const t of [A, A2]) {
      const own = await caller(A.ownerUserId, t.restaurantId).payRun.month();
      expect(own.enabled).toBe(true);
      const row = r.rows.find((x) => x.restaurantId === t.restaurantId);
      expect(row?.status).toBe('ok');
      if (row?.status !== 'ok' || !row.payRun) throw new Error('missing payRun row');
      expect(row.payRun.enabled).toBe(true);
      expect(row.payRun.invoices).toBe(own.totals.invoices);
      for (const k of ['payIls', 'holdIls', 'claimIls', 'creditIls', 'linkIls'] as const) {
        expect(Math.round(row.payRun[k]! * 100), `${t.restaurantId} ${k}`).toBe(Math.round(own.totals[k] * 100));
      }
      sumAg += Math.round(row.payRun.holdIls! * 100);
    }
    expect(Math.round((r.totals.payRun?.holdIls ?? -1) * 100)).toBe(sumAg);
    const bOwn = await caller(B.ownerUserId, B.restaurantId).payRun.month();
    expect(bOwn.enabled).toBe(true);
    for (const o of others) expect(JSON.stringify(r)).not.toContain(o());
  });

  it('bookkeeper (read-only lens): A + A2 only for both kinds; on X sees X alone; a forged owner role keeps the bookkeeper lens', async () => {
    for (const kind of KINDS) {
      const r = await caller(bkId, A.restaurantId, 'bookkeeper').chain.byBranch({ kind });
      expect(r.lens).toBe('bookkeeper');
      expect(r.rows.map((x) => x.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
      for (const o of others) expect(JSON.stringify(r)).not.toContain(o());
      const onX = await caller(bkId, X.restaurantId, 'bookkeeper').chain.byBranch({ kind });
      expect(onX.rows.map((x) => x.restaurantId)).toEqual([X.restaurantId]);
      expect(JSON.stringify(onX)).not.toContain(A.restaurantId);
      const forged = await caller(bkId, A.restaurantId, 'owner').chain.byBranch({ kind });
      expect(forged.lens).toBe('bookkeeper');
    }
  });

  it('scope outside the memberships → NOT_FOUND; manager / forged session → FORBIDDEN, for both kinds', async () => {
    for (const kind of KINDS) {
      for (const bad of [B.restaurantId, M.restaurantId, X.restaurantId, randomUUID(), `g:${randomUUID()}`]) {
        await expect(asA().chain.byBranch({ kind, scope: bad })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      const one = await asA().chain.byBranch({ kind, scope: A2.restaurantId });
      expect(one.rows.map((x) => x.restaurantId)).toEqual([A2.restaurantId]);
      for (const active of [M.restaurantId, B.restaurantId]) {
        await expect(caller(A.ownerUserId, active, 'owner').chain.byBranch({ kind })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
    }
  });

  it('rejects an unknown kind or month offset', async () => {
    await expect(asA().chain.byBranch({ kind: 'invoices' as never })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(asA().chain.byBranch({ kind: 'payRun', monthOffset: -5 as never })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('payRun strip per window (0 | -1 | all): payable / held = that branch’s own payRun.list(window).totals; month fields only for a month window (review 4 of #384)', async () => {
    for (const t of [A, A2]) await payRunOn(t);
    for (const monthOffset of [0, -1, 'all'] as const) {
      const r = await asA().chain.byBranch({ kind: 'payRun', monthOffset });
      expect(r.rows.map((x) => x.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
      let payAg = 0;
      for (const t of [A, A2]) {
        const own = await caller(A.ownerUserId, t.restaurantId).payRun.list(monthOffset === 'all' ? {} : { monthOffset });
        const row = r.rows.find((x) => x.restaurantId === t.restaurantId);
        if (row?.status !== 'ok' || !row.payRun) throw new Error('missing payRun row');
        expect(Math.round(row.payRun.payableIls * 100), `${monthOffset} payable`).toBe(Math.round(own.totals.payableIls * 100));
        expect(row.payRun.payableCount, `${monthOffset} payableCount`).toBe(own.totals.payableCount);
        expect(Math.round(row.payRun.heldIls * 100), `${monthOffset} held`).toBe(Math.round(own.totals.heldIls * 100));
        expect(row.payRun.heldCount, `${monthOffset} heldCount`).toBe(own.totals.heldCount);
        expect(row.payRun.invoices === undefined, `${monthOffset} month fields`).toBe(monthOffset === 'all');
        payAg += Math.round(row.payRun.payableIls * 100);
      }
      expect(Math.round((r.totals.payRun?.payableIls ?? -1) * 100)).toBe(payAg);
      expect(r.totals.payRun?.invoices === undefined).toBe(monthOffset === 'all');
      for (const o of others) expect(JSON.stringify(r)).not.toContain(o());
    }
  });

  it("monthOffset 'all': B/M/X never in the payload; a receiver is FORBIDDEN; a foreign scope is NOT_FOUND", async () => {
    for (const t of [A, A2, B]) await payRunOn(t);
    const r = await asA().chain.byBranch({ kind: 'payRun', monthOffset: 'all' });
    for (const o of others) expect(JSON.stringify(r)).not.toContain(o());
    const [rcv] = await ownerDb
      .insert(users)
      .values({ email: 'receiver-w301b-all@attack.test', name: 'Receiver all', emailVerified: new Date() })
      .returning();
    await ownerDb.insert(memberships).values({ userId: rcv!.id, restaurantId: A.restaurantId, role: 'receiver' });
    await expect(caller(rcv!.id, A.restaurantId, 'receiver').chain.byBranch({ kind: 'payRun', monthOffset: 'all' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    // …and a forged owner role keeps the receiver's own membership (still no ₪).
    await expect(caller(rcv!.id, A.restaurantId, 'owner').chain.byBranch({ kind: 'payRun', monthOffset: 'all' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    for (const bad of [B.restaurantId, M.restaurantId, X.restaurantId, randomUUID()]) {
      await expect(asA().chain.byBranch({ kind: 'payRun', monthOffset: 'all', scope: bad })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });
});

describe('chain.overview price disparities', () => {
  // The same supplier (ח.פ of A's supplier) + product "עגבניה A" at ₪10 in A, ₪11 in A2 and ₪30 in B.
  // B shares the billing account but is not A's: its ₪30 must never appear.
  beforeAll(async () => {
    for (const [t, price] of [[A2, '11.00'], [B, '30.00']] as const) {
      await ownerDb.update(products).set({ canonicalName: 'עגבניה A' }).where(eq(products.id, t.productId));
      await ownerDb.update(suppliers).set({ businessId: '512345671' }).where(eq(suppliers.id, t.supplierId));
      await ownerDb
        .update(invoiceLines)
        .set({ unitPriceBilled: price, lineTotal: (Number(price) * 10).toFixed(2) })
        .where(eq(invoiceLines.id, t.invoiceLineId));
    }
  });
  const setFlag = (on: boolean) =>
    ownerDb
      .update(restaurants)
      .set({ settings: (on ? { features: { priceDisparity: true } } : {}) as typeof restaurants.$inferInsert['settings'] })
      .where(eq(restaurants.id, A.restaurantId));

  it('is null while the priceDisparity feature is off', async () => {
    await setFlag(false);
    expect((await asA().chain.overview()).priceDisparities).toBeNull();
  });

  it("compares only the caller's chain branches (A ₪10 vs A2 ₪11) — never B's ₪30", async () => {
    await setFlag(true);
    try {
      const rows = (await asA().chain.overview()).priceDisparities!;
      expect(rows).toHaveLength(1);
      const r = rows[0]!;
      expect(r.method).toBe('name');
      expect(r.branches.map((b) => b.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
      expect(r.cheapest).toMatchObject({ restaurantId: A.restaurantId, avgPrice: 10 });
      expect(r.priciest).toMatchObject({ restaurantId: A2.restaurantId, avgPrice: 11 });
      expect(r.impactIls).toBe(10);
      expect(r.lines.every((l) => l.restaurantId !== B.restaurantId)).toBe(true);
      expect(JSON.stringify(rows)).not.toContain(B.invoiceId);
    } finally {
      await setFlag(false);
    }
  });
});

describe('chain.overview price disparities exclude billing errors', () => {
  it('an A2 line the engine flagged as PRICE_HIGHER is a leak, not a price gap', async () => {
    await ownerDb
      .update(restaurants)
      .set({ settings: { features: { priceDisparity: true } } as typeof restaurants.$inferInsert['settings'] })
      .where(eq(restaurants.id, A.restaurantId));
    await ownerDb.update(discrepancies).set({ invoiceLineId: A2.invoiceLineId }).where(eq(discrepancies.id, A2.discrepancyId));
    try {
      expect((await asA().chain.overview()).priceDisparities).toEqual([]);
    } finally {
      await ownerDb.update(discrepancies).set({ invoiceLineId: null }).where(eq(discrepancies.id, A2.discrepancyId));
      await ownerDb
        .update(restaurants)
        .set({ settings: {} as typeof restaurants.$inferInsert['settings'] })
        .where(eq(restaurants.id, A.restaurantId));
    }
  });
});

describe('chain.alerts (chainAlerts flag)', () => {
  const setFlag = (on: boolean) =>
    ownerDb
      .update(restaurants)
      .set({ settings: (on ? { features: { chainAlerts: true } } : {}) as typeof restaurants.$inferInsert['settings'] })
      .where(eq(restaurants.id, A.restaurantId));

  it('flag off ⇒ enabled:false and nothing computed', async () => {
    await setFlag(false);
    expect(await asA().chain.alerts()).toEqual({ enabled: false, from: null, to: null, focus: null, branches: [] });
  });

  it("covers A + A2 only — never B, M or X — and names A (₪100 PRICE_HIGHER) as this week's branch", async () => {
    await setFlag(true);
    try {
      const r = await asA().chain.alerts();
      expect(r.enabled).toBe(true);
      expect(r.branches.map((b) => b.restaurantId).sort()).toEqual([A.restaurantId, A2.restaurantId].sort());
      expect(JSON.stringify(r)).not.toContain(B.restaurantId);
      expect(JSON.stringify(r)).not.toContain(M.restaurantId);
      expect(JSON.stringify(r)).not.toContain(X.restaurantId);
      expect(r.focus).toMatchObject({ restaurantId: A.restaurantId, leakIls: 100, topDriver: { type: 'PRICE_HIGHER', leakIls: 100 } });
      expect(r.branches.find((b) => b.restaurantId === A2.restaurantId)).toMatchObject({ leakIls: 40, topDriver: { type: 'PRICE_HIGHER', leakIls: 40 } });
      expect(r.from! <= r.to!).toBe(true);
    } finally {
      await setFlag(false);
    }
  });

  it('the flag of the ACTIVE branch decides: B with the flag on still sees only B', async () => {
    await ownerDb
      .update(restaurants)
      .set({ settings: { features: { chainAlerts: true } } as typeof restaurants.$inferInsert['settings'] })
      .where(eq(restaurants.id, B.restaurantId));
    try {
      const r = await caller(B.ownerUserId, B.restaurantId).chain.alerts();
      expect(r.branches.map((b) => b.restaurantId)).toEqual([B.restaurantId]);
      expect(r.focus?.leakIls).toBe(90);
    } finally {
      await ownerDb
        .update(restaurants)
        .set({ settings: {} as typeof restaurants.$inferInsert['settings'] })
        .where(eq(restaurants.id, B.restaurantId));
    }
  });

  it('is FORBIDDEN from a manager-only branch and for a forged session restaurant', async () => {
    await expect(caller(A.ownerUserId, M.restaurantId, 'manager').chain.alerts()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(A.ownerUserId, B.restaurantId, 'owner').chain.alerts()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('chain alerts (pure)', () => {
  const br = (id: string, leakIls: number, leakPct: number | null = null): ChainAlertBranch => ({
    restaurantId: id, name: id, leakIls, spendIls: 1000, leakPct, topDriver: null,
  });
  it('the week is the last 7 Israel-local days, today included', () => {
    expect(alertWeek(new Date('2026-10-25T08:00:00Z'))).toEqual({ from: '2026-10-19', to: '2026-10-25' });
    // 23:30 UTC on the 24th is already the 25th in Israel.
    expect(alertWeek(new Date('2026-10-24T23:30:00Z'))).toEqual({ from: '2026-10-19', to: '2026-10-25' });
    expect(alertWeek(new Date('2026-03-03T10:00:00Z'))).toEqual({ from: '2026-02-25', to: '2026-03-03' });
  });
  it('focus = most leak ₪, only above the floor', () => {
    expect(pickAlertFocus([br('a', 60), br('b', 300), br('c', 0)]).focus?.restaurantId).toBe('b');
    expect(pickAlertFocus([br('a', 49.99), br('b', 10)]).focus).toBeNull();
    expect(pickAlertFocus([]).focus).toBeNull();
    expect(pickAlertFocus([br('a', 60), br('b', 300)]).branches.map((b) => b.restaurantId)).toEqual(['b', 'a']);
  });
});

describe('chain.switchTarget', () => {
  it('rejects a branch the caller is not a member of (B), and a random id', async () => {
    await expect(asA().chain.switchTarget({ restaurantId: B.restaurantId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(asA().chain.switchTarget({ restaurantId: randomUUID() })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('accepts any own membership, reporting that membership role', async () => {
    await expect(asA().chain.switchTarget({ restaurantId: M.restaurantId })).resolves.toMatchObject({
      restaurantId: M.restaurantId,
      role: 'manager',
    });
    await expect(asA().chain.switchTarget({ restaurantId: A2.restaurantId })).resolves.toMatchObject({
      role: 'owner',
    });
  });

  it('rejects an unauthenticated caller', async () => {
    const anon = appRouter.createCaller({ db: appDb, session: null });
    await expect(anon.chain.switchTarget({ restaurantId: A.restaurantId })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});

describe('chain.renameBranch', () => {
  it("cannot rename B or the manager-only branch M; B's name is untouched", async () => {
    await expect(asA().chain.renameBranch({ restaurantId: B.restaurantId, name: 'pwned' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(asA().chain.renameBranch({ restaurantId: M.restaurantId, name: 'pwned' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const [b] = await ownerDb.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, B.restaurantId));
    const [m] = await ownerDb.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, M.restaurantId));
    expect(b?.name).toBe('Resto B');
    expect(m?.name).toBe('Resto M');
  });

  it('renames an own chain branch', async () => {
    await asA().chain.renameBranch({ restaurantId: A2.restaurantId, name: 'סניף שני' });
    const [r] = await ownerDb.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, A2.restaurantId));
    expect(r?.name).toBe('סניף שני');
  });
});

describe('chain.addBranch', () => {
  it('opens a branch on the same account, owned by the caller, with copied suppliers + catalog', async () => {
    const res = await asA().chain.addBranch({ name: 'סניף חדש', copyCatalog: true });
    expect(res.copied.suppliers).toBe(1);
    expect(res.copied.products).toBe(1);
    const [r] = await ownerDb.select().from(restaurants).where(eq(restaurants.id, res.restaurantId));
    expect(r?.billingAccountId).toBe(acct);
    const mem = await ownerDb
      .select()
      .from(memberships)
      .where(eq(memberships.restaurantId, res.restaurantId));
    expect(mem).toEqual([expect.objectContaining({ userId: A.ownerUserId, role: 'owner' })]);
    // Copies are the SOURCE branch's rows only — never B's.
    const sups = await ownerDb.select().from(suppliers).where(eq(suppliers.restaurantId, res.restaurantId));
    expect(sups.map((s) => s.name)).toEqual(['ספק A']);
    const branches = await asA().chain.branches();
    expect(branches.branches.map((b) => b.restaurantId)).toContain(res.restaurantId);
  });

  it('enforces the plan branch limit', async () => {
    // A now has 3 owner branches on ACCT; cap the account at 3.
    await ownerDb
      .update(subscriptions)
      .set({ overrides: { limits: { restaurants: 3 } } })
      .where(eq(subscriptions.billingAccountId, acct));
    try {
      await expect(asA().chain.addBranch({ name: 'one too many' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'ENTITLEMENT_REQUIRED:chain',
      });
      expect((await asA().chain.branches()).canAddBranch).toBe(false);
    } finally {
      await ownerDb.update(subscriptions).set({ overrides: {} }).where(eq(subscriptions.billingAccountId, acct));
    }
  });

  it("B's owner (same account, not the payer) cannot bill a new branch to A's account", async () => {
    await expect(caller(B.ownerUserId, B.restaurantId).chain.addBranch({ name: 'free ride' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: NOT_BILLING_OWNER,
    });
    const rows = await ownerDb.select({ id: restaurants.id }).from(restaurants).where(eq(restaurants.name, 'free ride'));
    expect(rows).toEqual([]);
  });

  it('the in-transaction recount blocks concurrent adds past the limit', async () => {
    // userA is a member of 4 restaurants on ACCT (A, A2, M, the branch added above): room for exactly 2.
    await ownerDb
      .update(subscriptions)
      .set({ overrides: { limits: { restaurants: 6 } } })
      .where(eq(subscriptions.billingAccountId, acct));
    try {
      const results = await Promise.allSettled(
        ['race 1', 'race 2', 'race 3'].map((name) => asA().chain.addBranch({ name })),
      );
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      const visible = await ownerDb
        .select({ id: restaurants.id })
        .from(restaurants)
        .innerJoin(memberships, eq(memberships.restaurantId, restaurants.id))
        .where(and(eq(restaurants.billingAccountId, acct), eq(memberships.userId, A.ownerUserId)));
      expect(visible.length).toBeLessThanOrEqual(6);
      expect(ok).toBe(2);
    } finally {
      await ownerDb.update(subscriptions).set({ overrides: {} }).where(eq(subscriptions.billingAccountId, acct));
    }
  });

  it('a restaurant without a billing account (implicit trial) cannot add branches', async () => {
    const t = await seedTenant(ownerDb, 'T');
    await expect(caller(t.ownerUserId, t.restaurantId).chain.addBranch({ name: 'branch 2' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('a manager (active branch M) cannot add a branch to the account', async () => {
    await expect(caller(A.ownerUserId, M.restaurantId, 'manager').chain.addBranch({ name: 'nope' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const onAcct = await ownerDb
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(and(eq(restaurants.billingAccountId, acct), eq(restaurants.name, 'nope')));
    expect(onAcct).toEqual([]);
  });
});
