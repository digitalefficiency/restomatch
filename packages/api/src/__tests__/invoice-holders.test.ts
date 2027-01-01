import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import {
  and,
  auditLog,
  discrepancies,
  ensureRlsAppRole,
  eq,
  inArray,
  invitations,
  invoices,
  matchRuns,
  memberships,
  restaurants,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { heldRolesOf, holderOf, waitingOnOf } from '../invoices/holders';
import { holdingsFor } from '../invoices/holding';
import type { HoldReason } from '../routers/payRun';
import { resetDb } from './fixtures';
import type { Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, seedTwo, TEST_DB_URL } from './invoice-area.fixtures';
import { restaurantDaysAgo, restaurantTodayAt } from './helpers/il-day';

/**
 * INV-02, second round · a gap routed to a role that nobody holds in the restaurant is the
 * OWNER'S, wherever the product says whose a gap is. The approval rules route to the manager or
 * to the bookkeeper without looking at who works there, and a new customer is an owner alone: such
 * a gap waited "with the management" for a person who does not exist.
 *
 *  1. One answer on every screen: the list (row, place, sentence, cards), the invoice's own screen
 *     and its story, the approvals desk and the pay run name the same role, for every staff.
 *  2. Nothing changes where somebody holds the role.
 *  3. "Holds" is a membership of THIS restaurant now: a person who was removed or moved to another
 *     role, an invitation not accepted yet, and another restaurant's manager are not one.
 *  4. What is stored and who may decide stay: `requires_role`, `canActOn`, the audit row, the badge.
 *  5. One read of the members per request.
 * Every call runs on the RLS app role; the staff is set on the owner connection.
 */

type Role = 'owner' | 'manager' | 'bookkeeper';
const DECIDERS: readonly Role[] = ['owner', 'manager', 'bookkeeper'];
type DecisionHold = Extract<HoldReason, { kind: 'decision' }>;

let ownerDb: Database;
let appDb: Database;
/** The app role's connection again, with every statement it runs written down. */
let loggedDb: Database;
let loggedClient: ReturnType<typeof postgres>;
const statements: string[] = [];
let A: Desk;
let B: Desk;
const inv: Record<string, string> = {};
const gap: Record<string, string> = {};

/** Exactly these roles have a person in `T`. */
async function staff(T: Desk, roles: readonly UserRole[]): Promise<void> {
  await ownerDb.delete(memberships).where(eq(memberships.restaurantId, T.restaurantId));
  await ownerDb.insert(memberships).values(roles.map((role) => ({ userId: T.users[role], restaurantId: T.restaurantId, role })));
}

const as = (role: UserRole, db: Database = appDb) => callerOn(db, A, role);
/** A writer as the desk calls it: the app role, with the owner connection as `adminDb`. */
const desk = (role: UserRole) =>
  appRouter.createCaller({
    db: appDb,
    adminDb: ownerDb,
    session: { userId: A.users[role], restaurantId: A.restaurantId, role },
  } satisfies AppContext);

async function addInvoice(name: string, gaps: Array<{ key: string; routing: UserRole | null; severity?: 'warn' | 'block'; delta?: string; daysAgo?: number }>) {
  const [row] = await ownerDb
    .insert(invoices)
    .values({
      restaurantId: A.restaurantId,
      supplierId: A.supplierId,
      invoiceNumber: `HOLDER-${name}`,
      invoiceDate: restaurantTodayAt(12),
      totalExclVat: '1000.00',
      vatAmount: '180.00',
      totalInclVat: '1180.00',
      status: 'matched',
      source: 'photo',
      createdBy: A.ownerUserId,
    })
    .returning();
  inv[name] = row!.id;
  const [run] = await ownerDb
    .insert(matchRuns)
    .values({ restaurantId: A.restaurantId, invoiceId: row!.id, overallStatus: 'major', totalDiscrepancyAmount: '0' })
    .returning();
  for (const g of gaps) {
    const [d] = await ownerDb
      .insert(discrepancies)
      .values({
        restaurantId: A.restaurantId,
        matchRunId: run!.id,
        type: 'PRICE_HIGHER',
        severity: g.severity ?? 'warn',
        deltaAmount: g.delta ?? '38.70',
        requiresRole: g.routing,
        resolutionStatus: 'open',
        createdAt: restaurantDaysAgo(g.daysAgo ?? 3),
      })
      .returning();
    gap[g.key] = d!.id;
  }
}

const storedRoutingOf = async (gapId: string) => {
  const [d] = await ownerDb.select({ role: discrepancies.requiresRole, status: discrepancies.resolutionStatus }).from(discrepancies).where(eq(discrepancies.id, gapId));
  return d!;
};

/** What each screen says of the one gap of `invoice`, in one shape. */
async function everyScreenSays(viewer: Role, invoice: string): Promise<Record<string, { role: string | null; mine: boolean }>> {
  const c = as(viewer);
  const id = inv[invoice]!;
  const said: Record<string, { role: string | null; mine: boolean }> = {};
  const put = (screen: string, role: string | null | undefined, mine = role === viewer) => void (said[screen] = { role: role ?? null, mine });

  const list = await c.invoices.list({});
  const row = list.rows.find((r) => r.id === id)!;
  put('list: the row', row.holding?.role, row.holding?.mine);
  put('list: the card', row.place?.replace(/^r-/, ''));
  const [held] = await c.invoices.holding({ invoiceIds: [id] });
  put('holding', held!.holding?.role, held!.holding?.mine);
  const detail = await c.invoices.detail({ invoiceId: id });
  put('invoice: the head', detail.holding?.role, detail.holding?.mine);
  const findings = [...detail.lines.flatMap((l) => l.findings), ...detail.headerFindings];
  put('invoice: the gap', findings.find((f) => f.routing != null)?.routing);
  const story = await c.invoices.history({ invoiceId: id });
  const routed = story.events.find((e) => e.kind === 'routed');
  put('invoice: the story', routed && 'role' in routed ? routed.role : null);
  const [queued] = await c.approvals.myQueue({ scope: 'all', invoiceIds: [id] });
  put('desk: the row', queued!.routing);
  put('desk: whom it waits for', queued!.waitingOn);
  const { byRouting } = await c.approvals.queueSummary({ invoiceIds: [id] });
  expect(byRouting, 'one gap, one group').toHaveLength(1);
  put('desk: the group', byRouting[0]!.role, byRouting[0]!.mine);
  const held2 = (await c.payRun.list()).rows.find((r) => r.invoiceId === id)!.holds.find((h): h is DecisionHold => h.kind === 'decision')!;
  put('pay run', held2.waitingFor);
  return said;
}

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
  loggedClient = postgres(await ensureRlsAppRole(TEST_DB_URL), { prepare: false, max: 1 });
  loggedDb = drizzle(loggedClient, { logger: { logQuery: (query: string) => void statements.push(query) } }) as unknown as Database;
  ({ A, B } = await seedTwo(ownerDb, 'HLDR'));
  await ownerDb
    .update(restaurants)
    .set({ settings: { features: { all: true } } as never })
    .where(inArray(restaurants.id, [A.restaurantId, B.restaurantId]));
  // The seeded gap is not part of any case.
  await ownerDb.delete(discrepancies).where(eq(discrepancies.id, A.discrepancyId));
  await addInvoice('manager', [{ key: 'manager', routing: 'manager', severity: 'block' }]);
  await addInvoice('bookkeeper', [{ key: 'bookkeeper', routing: 'bookkeeper', delta: '50.00' }]);
  await addInvoice('owner', [{ key: 'owner', routing: 'owner', delta: '80.00' }]);
}, 120_000);

beforeEach(async () => {
  await staff(A, ['owner', 'manager', 'receiver', 'bookkeeper', 'chef']);
  await staff(B, ['owner', 'manager', 'receiver', 'bookkeeper', 'chef']);
});

afterAll(async () => {
  await resetDb(ownerDb);
  await loggedClient.end();
});

describe('holderOf: the one rule', () => {
  it('a role somebody holds stays; a role nobody holds is the owner’s; no role is the manager’s, or the owner’s without one', () => {
    const all = new Set<UserRole>(['owner', 'manager', 'bookkeeper']);
    const alone = new Set<UserRole>(['owner']);
    expect((['owner', 'manager', 'bookkeeper', null, 'unrouted'] as const).map((r) => holderOf(r, all))).toEqual(['owner', 'manager', 'bookkeeper', 'manager', 'manager']);
    expect((['owner', 'manager', 'bookkeeper', null, 'unrouted'] as const).map((r) => holderOf(r, alone))).toEqual(['owner', 'owner', 'owner', 'owner', 'owner']);
    // Whoever else works there decides nothing.
    expect(holderOf('manager', new Set<UserRole>(['owner', 'receiver', 'chef', 'bookkeeper']))).toBe('owner');
    // A restaurant with no member at all still has an answer.
    expect(holderOf('bookkeeper', new Set<UserRole>())).toBe('owner');
  });

  it('a desk row keeps "unrouted" for a gap with no role, and else names the holder', () => {
    const alone = new Set<UserRole>(['owner', 'receiver']);
    expect([waitingOnOf(null, alone), waitingOnOf('manager', alone), waitingOnOf('owner', alone)]).toEqual(['unrouted', 'owner', 'owner']);
    expect(waitingOnOf('manager', new Set<UserRole>(['owner', 'manager']))).toBe('manager');
  });
});

describe('every screen names the same holder, for every staff (RLS app role)', () => {
  const STAFFS: Array<{ name: string; roles: readonly UserRole[]; holder: Record<Role, Role> }> = [
    { name: 'the owner alone', roles: ['owner'], holder: { owner: 'owner', manager: 'owner', bookkeeper: 'owner' } },
    { name: 'the owner and a receiver', roles: ['owner', 'receiver'], holder: { owner: 'owner', manager: 'owner', bookkeeper: 'owner' } },
    { name: 'the owner and a manager', roles: ['owner', 'manager'], holder: { owner: 'owner', manager: 'manager', bookkeeper: 'owner' } },
    { name: 'the owner and a bookkeeper', roles: ['owner', 'bookkeeper'], holder: { owner: 'owner', manager: 'owner', bookkeeper: 'bookkeeper' } },
    { name: 'a full staff: nothing changes', roles: ['owner', 'manager', 'receiver', 'bookkeeper', 'chef'], holder: { owner: 'owner', manager: 'manager', bookkeeper: 'bookkeeper' } },
  ];
  for (const s of STAFFS) {
    it(s.name, async () => {
      await staff(A, s.roles);
      for (const viewer of DECIDERS.filter((r) => s.roles.includes(r))) {
        for (const routing of DECIDERS) {
          const holder = s.holder[routing];
          const said = await everyScreenSays(viewer, routing);
          expect(Object.keys(said).length).toBe(10);
          for (const [screen, one] of Object.entries(said)) {
            expect(one, `${viewer} looks at a gap routed to ${routing}, ${screen}`).toEqual({ role: holder, mine: holder === viewer });
          }
        }
      }
    }, 60_000);
  }

  it('the month of an owner alone: one group, one card, and the same number as the badge', async () => {
    await staff(A, ['owner']);
    const c = as('owner');
    const [list, summary] = [await c.invoices.list({}), await c.approvals.queueSummary()];
    const one = [{ role: 'owner', count: 3, actCount: 3, unroutedCount: 0, openAgorot: { excl: 16_870, incl: 0, vat: 0 }, mine: true, canAct: true }];
    expect(list.open.byRouting).toEqual(one);
    expect(summary.byRouting).toEqual(one);
    expect(list.places.filter((p) => p.openCount > 0).map((p) => [p.id, p.count, p.openCount])).toEqual([['r-owner', 3, 3]]);
    // The badge (`awaitingDecision`, unchanged) counted these for the owner all along.
    expect(summary.count).toBe(3);
    expect(summary.others).toEqual({ count: 0, amountIls: 0, byRole: [] });
  });

  it('what waits for others: a manager without a bookkeeper reads the owner, once', async () => {
    await staff(A, ['owner', 'manager']);
    const s = await as('manager').approvals.queueSummary();
    expect(s.others).toEqual({ count: 2, amountIls: 130, byRole: [{ role: 'owner', count: 2, amountIls: 130 }] });
    expect(s.byRouting.map((r) => [r.role, r.count, r.mine, r.canAct])).toEqual([
      ['owner', 2, false, false],
      ['manager', 1, true, true],
    ]);
    // With a bookkeeper, each keeps its own line.
    await staff(A, ['owner', 'manager', 'bookkeeper']);
    expect((await as('manager').approvals.queueSummary()).others.byRole.map((r) => r.role)).toEqual(['owner', 'bookkeeper']);
  });
});

describe('the leading gap follows the holder', () => {
  beforeAll(async () => {
    await addInvoice('two', [
      { key: 'twoOwner', routing: 'owner', severity: 'warn', delta: '10.00', daysAgo: 9 },
      { key: 'twoManager', routing: 'manager', severity: 'block', delta: '20.00', daysAgo: 1 },
    ]);
  });
  afterAll(async () => {
    await ownerDb.delete(invoices).where(eq(invoices.id, inv.two!));
  });

  it('an owner alone sees the blocking one first; with a manager there, the owner’s own', async () => {
    await staff(A, ['owner']);
    const alone = (await as('owner').invoices.holding({ invoiceIds: [inv.two!] }))[0]!.holding!;
    expect(alone).toMatchObject({ role: 'owner', mine: true, leadingGapId: gap.twoManager, decideGapId: gap.twoManager, severity: 'block', openCount: 2 });
    await staff(A, ['owner', 'manager']);
    const both = (await as('owner').invoices.holding({ invoiceIds: [inv.two!] }))[0]!.holding!;
    expect(both).toMatchObject({ role: 'owner', mine: true, leadingGapId: gap.twoOwner, decideGapId: gap.twoOwner, severity: 'warn', worstSeverity: 'block' });
  });
});

describe('who counts as holding a role', () => {
  const holder = async (viewer: Role = 'owner') => (await as(viewer).invoices.holding({ invoiceIds: [inv.manager!] }))[0]!.holding!.role;

  it('a manager who was removed, and one who was moved to another role', async () => {
    expect(await holder()).toBe('manager');
    await desk('owner').team.removeMember({ userId: A.users.manager });
    expect(await holder()).toBe('owner');
    await staff(A, ['owner', 'manager']);
    await desk('owner').team.updateMemberRole({ userId: A.users.manager, role: 'receiver' });
    expect(await holder()).toBe('owner');
  });

  it('a second manager keeps the role when the first is removed', async () => {
    await ownerDb.insert(memberships).values({ userId: A.users.chef, restaurantId: A.restaurantId, role: 'manager' });
    await desk('owner').team.removeMember({ userId: A.users.manager });
    expect(await holder()).toBe('manager');
  });

  it('an invited manager who has not accepted does not hold it yet', async () => {
    await staff(A, ['owner']);
    await ownerDb.insert(invitations).values({
      restaurantId: A.restaurantId,
      email: 'invited-manager@desk.test',
      role: 'manager',
      tokenHash: 'f'.repeat(64),
      status: 'pending',
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    expect(await holder()).toBe('owner');
    await ownerDb.delete(invitations).where(eq(invitations.restaurantId, A.restaurantId));
  });

  it('another restaurant’s manager does not count, also when that person works here in another role, with row security and without it', async () => {
    await staff(A, ['owner', 'receiver']);
    await ownerDb.insert(memberships).values({ userId: A.users.receiver, restaurantId: B.restaurantId, role: 'manager' });
    expect(await holder()).toBe('owner');
    // On the owner connection no policy hides B's members: the read itself asks for this restaurant.
    expect([...(await heldRolesOf(ownerDb, A.restaurantId))].sort()).toEqual(['owner', 'receiver']);
    const unguarded = await holdingsFor(ownerDb, { restaurantId: A.restaurantId, role: 'owner' }, [inv.manager!]);
    expect(unguarded.get(inv.manager!)).toMatchObject({ role: 'owner', mine: true });
    // …and B, which has a manager, is not changed by A's staff.
    expect([...(await heldRolesOf(ownerDb, B.restaurantId))]).toContain('manager');
  });
});

describe('deciding works as before', () => {
  const decisionOf = async (invoice: string, gapId: string) => {
    const c = as('owner');
    const id = inv[invoice]!;
    const detail = await c.invoices.detail({ invoiceId: id });
    const finding = [...detail.lines.flatMap((l) => l.findings), ...detail.headerFindings].find((f) => f.id === gapId)!;
    const row = (await c.invoices.list({})).rows.find((r) => r.id === id)!;
    const entry = (await c.invoices.holding({ invoiceIds: [id] }))[0]!;
    const decided = (await c.approvals.decided({ period: 'today' })).rows.find((r) => r.id === gapId)!;
    const told = (await c.invoices.history({ invoiceId: id })).events.find((e) => e.kind === 'decided' && e.gapId === gapId)!;
    return {
      decisions: [finding.decision, detail.lastDecision, row.lastDecision, entry.lastDecision, decided.decision, 'decision' in told ? told.decision : null],
      decided,
    };
  };

  it('an owner alone decides a gap the rules sent to the manager: in nobody’s place; undone, it is with the owner again', async () => {
    await staff(A, ['owner']);
    await desk('owner').approvals.approve({ discrepancyId: gap.manager!, expectedStatus: 'open' });
    expect(await storedRoutingOf(gap.manager!)).toEqual({ role: 'manager', status: 'accepted' });
    const [audit] = await ownerDb
      .select({ before: auditLog.before, after: auditLog.after })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, gap.manager!), eq(auditLog.action, 'discrepancy.approved')));
    expect(audit).toMatchObject({ before: { requiresRole: 'manager' }, after: { role: 'owner' } });

    const alone = await decisionOf('manager', gap.manager!);
    for (const d of alone.decisions) expect(d).toMatchObject({ gapId: gap.manager, role: 'owner', inPlaceOf: null, byYou: true });
    expect(alone.decided).toMatchObject({ requiredRole: 'manager', waitingOn: 'owner', routing: 'owner' });

    // With a manager in the restaurant the same decision is told as before.
    await staff(A, ['owner', 'manager']);
    const both = await decisionOf('manager', gap.manager!);
    for (const d of both.decisions) expect(d).toMatchObject({ role: 'owner', inPlaceOf: 'manager' });
    expect(both.decided).toMatchObject({ requiredRole: 'manager', waitingOn: 'manager', routing: 'manager' });

    await staff(A, ['owner']);
    await desk('owner').approvals.reopen({ discrepancyId: gap.manager! });
    expect(await storedRoutingOf(gap.manager!)).toEqual({ role: 'manager', status: 'open' });
    expect((await as('owner').invoices.holding({ invoiceIds: [inv.manager!] }))[0]!.holding).toMatchObject({ role: 'owner', mine: true, canAct: true });
  }, 60_000);

  it('a manager may not decide a gap of a bookkeeper who does not exist: it is the owner’s', async () => {
    await staff(A, ['owner', 'manager']);
    const [row] = await as('manager').approvals.myQueue({ scope: 'all', invoiceIds: [inv.bookkeeper!] });
    expect(row).toMatchObject({ requiredRole: 'bookkeeper', waitingOn: 'owner', routing: 'owner', canAct: false });
    await expect(desk('manager').approvals.approve({ discrepancyId: gap.bookkeeper! })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // …and it is in nobody's own queue but the owner's, as before.
    expect((await as('manager').approvals.myQueue()).map((r) => r.id)).not.toContain(gap.bookkeeper);
    expect((await as('owner').approvals.myQueue()).map((r) => r.id)).toContain(gap.bookkeeper);
  });

  it('a decision of a bookkeeper who left is not "in place of" anybody', async () => {
    await desk('bookkeeper').approvals.reject({ discrepancyId: gap.bookkeeper!, reason: 'סוכם מראש', reasonCode: 'price_agreed' });
    await staff(A, ['owner']);
    for (const d of (await decisionOf('bookkeeper', gap.bookkeeper!)).decisions) expect(d).toMatchObject({ role: 'bookkeeper', inPlaceOf: null, byYou: false });
    // The story keeps the bookkeeper whom the gap did reach: it was decided there.
    const { events } = await as('owner').invoices.history({ invoiceId: inv.bookkeeper! });
    expect(events.find((e) => e.kind === 'routed')).toMatchObject({ role: 'bookkeeper' });
    // Only who decided may take it back.
    await staff(A, ['owner', 'bookkeeper']);
    await desk('bookkeeper').approvals.reopen({ discrepancyId: gap.bookkeeper! });
  }, 60_000);

  it('the story of a gap the manager passed on keeps the manager, also after that person left', async () => {
    await addInvoice('passed', [{ key: 'passed', routing: 'manager' }]);
    await desk('manager').approvals.escalate({ discrepancyId: gap.passed! });
    await staff(A, ['owner']);
    const { events } = await as('owner').invoices.history({ invoiceId: inv.passed! });
    expect(events.find((e) => e.kind === 'routed')).toMatchObject({ role: 'manager' });
    expect(events.find((e) => e.kind === 'passed_on')).toMatchObject({ by: 'manager', passedOn: { byRole: 'manager' } });
    expect((await as('owner').invoices.holding({ invoiceIds: [inv.passed!] }))[0]!.holding).toMatchObject({ role: 'owner', mine: true, passedOn: { byRole: 'manager' } });
    await ownerDb.delete(invoices).where(eq(invoices.id, inv.passed!));
  });
});

describe('one read of the members per request', () => {
  const READS: Array<[string, (c: ReturnType<typeof as>) => Promise<unknown>]> = [
    ['invoices.list', (c) => c.invoices.list({})],
    ['invoices.holding', (c) => c.invoices.holding({ invoiceIds: Object.values(inv) })],
    ['invoices.detail', (c) => c.invoices.detail({ invoiceId: inv.manager! })],
    ['invoices.history', (c) => c.invoices.history({ invoiceId: inv.manager! })],
    ['approvals.myQueue', (c) => c.approvals.myQueue({ scope: 'all' })],
    ['approvals.queueSummary', (c) => c.approvals.queueSummary()],
    ['approvals.decided', (c) => c.approvals.decided({ period: 'week' })],
    ['payRun.list', (c) => c.payRun.list()],
  ];
  for (const [name, read] of READS) {
    it(name, async () => {
      statements.length = 0;
      await read(as('owner', loggedDb));
      expect(statements.filter((q) => /"memberships"/.test(q)), name).toHaveLength(1);
    });
  }

  it('a receiver, who reads no role of a gap, asks for no members', async () => {
    statements.length = 0;
    await as('receiver', loggedDb).invoices.detail({ invoiceId: inv.manager! });
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter((q) => /"memberships"/.test(q))).toEqual([]);
  });
});
