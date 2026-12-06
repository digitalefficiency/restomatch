import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activityEvents,
  auditLog,
  discrepancies,
  invoices,
  matchRuns,
  memberships,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { resetDb } from './fixtures';
import { addGap, type Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, deepKeys, IDENTITY_KEY, seedTwo } from './invoice-area.fixtures';
import { restaurantTodayAt } from './helpers/il-day';

/**
 * INV-00 · the invoices area's new reads (`invoices.holding`, `invoices.history`,
 * `approvals.decided`) are role-gated and tenant-scoped, on the RLS app role. Declared in
 * `coverage/IA-04.ts`. Slice 7 ("isolation", at the end): another restaurant's gaps, audit
 * rows, pass-ons, decisions and undos, also ones that name the caller's own ids, never change
 * the caller's holding, pass-ons, routings, places, history or decided list.
 */
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
  ({ A, B } = await seedTwo(ownerDb, 'IA'));
});
afterAll(async () => {
  await resetDb(ownerDb);
});

describe('role gate', () => {
  for (const role of ['receiver', 'chef'] as const) {
    it(`${role}: FORBIDDEN on invoices.holding, invoices.history and approvals.decided`, async () => {
      const c = callerOn(appDb, A, role);
      await expect(c.invoices.holding({ invoiceIds: [A.invoiceId] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.invoices.history({ invoiceId: A.invoiceId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.approvals.decided({ period: 'today' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  }

  for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
    it(`${role}: may read all three`, async () => {
      const c = callerOn(appDb, A, role);
      await expect(c.invoices.holding({ invoiceIds: [A.invoiceId] })).resolves.toBeInstanceOf(Array);
      await expect(c.invoices.history({ invoiceId: A.invoiceId })).resolves.toMatchObject({ events: expect.any(Array) });
      await expect(c.approvals.decided({ period: 'today' })).resolves.toMatchObject({ rows: expect.any(Array) });
    });
  }
});

describe('tenant scope', () => {
  it("invoices.holding: B's invoice ids give A no entry", async () => {
    const out = await callerOn(appDb, A, 'owner').invoices.holding({ invoiceIds: [B.invoiceId] });
    expect(out.map((e) => e.invoiceId)).not.toContain(B.invoiceId);
    expect(out).toEqual([]);
  });

  it("invoices.history: A reading B's invoice → NOT_FOUND", async () => {
    await expect(callerOn(appDb, A, 'owner').invoices.history({ invoiceId: B.invoiceId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it("approvals.decided: A's list never holds one of B's gaps", async () => {
    const { rows } = await callerOn(appDb, A, 'owner').approvals.decided({ period: 'week' });
    expect(rows.map((r) => r.id)).not.toContain(B.discrepancyId);
  });

  it('no new read carries a userId, name or e-mail key', async () => {
    const c = callerOn(appDb, A, 'owner');
    const payloads = [
      await c.invoices.holding({ invoiceIds: [A.invoiceId] }),
      await c.invoices.history({ invoiceId: A.invoiceId }),
      await c.approvals.decided({ period: 'week' }),
    ];
    for (const p of payloads) expect([...deepKeys(p)].filter((k) => IDENTITY_KEY.test(k))).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Slice 7 · isolation: B's rows (the same shapes as A's, and rows that name A's own ids) never
// change what A reads. A snapshot of A's reads is taken before B's rows exist and again after;
// the two are deep-equal and neither holds one of B's ids. Seeded with the owner connection,
// the acts driven through the desk's procedures, every read on the RLS app role.
// ───────────────────────────────────────────────────────────────────────────────

describe("isolation: B's gaps, audit rows, pass-ons, decisions and undos never change A's reads", () => {
  const FINANCE = ['owner', 'manager', 'bookkeeper'] as const;

  /** A writer as the desk calls it: the RLS app role, with the owner connection as adminDb (escalate reads owners). */
  function deskCaller(T: Desk, role: UserRole) {
    const ctx: AppContext = { db: appDb, adminDb: ownerDb, session: { userId: T.users[role], restaurantId: T.restaurantId, role } };
    return appRouter.createCaller(ctx);
  }

  /** An invoice of this month (so `invoices.list` holds it) with one match run. */
  async function addMonthInvoice(T: Desk, n: string, totalInclVat = '1170.00') {
    const [inv] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: T.restaurantId,
        supplierId: T.supplierId,
        invoiceNumber: `ISO-${n}`,
        invoiceDate: restaurantTodayAt(9),
        totalExclVat: '1000.00',
        vatAmount: '170.00',
        totalInclVat,
        status: 'matched',
        source: 'photo',
        createdBy: T.ownerUserId,
      })
      .returning();
    const [mr] = await ownerDb
      .insert(matchRuns)
      .values({ restaurantId: T.restaurantId, invoiceId: inv!.id, overallStatus: 'major', totalDiscrepancyAmount: '0' })
      .returning();
    return { invoiceId: inv!.id, matchRunId: mr!.id };
  }

  /**
   * The shapes: open gaps at every routing (and one unrouted), a duplicate at the bookkeeper, a
   * pass-on (the leading gap of its own invoice), a decision, a decision undone.
   */
  async function seedShapes(T: Desk, tag: string) {
    const inv = await addMonthInvoice(T, `${tag}-gaps`);
    const pass = await addMonthInvoice(T, `${tag}-pass`);
    const dup = await addMonthInvoice(T, `${tag}-dup`);
    const gaps = {
      manager: await addGap(ownerDb, T, inv.matchRunId, { deltaAmount: '40.00', requiresRole: 'manager' }),
      owner: await addGap(ownerDb, T, inv.matchRunId, { deltaAmount: '30.00', severity: 'block', requiresRole: 'owner' }),
      unrouted: await addGap(ownerDb, T, inv.matchRunId, { deltaAmount: '20.00', requiresRole: null }),
      decided: await addGap(ownerDb, T, inv.matchRunId, { deltaAmount: '10.00', requiresRole: 'manager' }),
      undone: await addGap(ownerDb, T, inv.matchRunId, { deltaAmount: '5.00', requiresRole: 'manager' }),
      passedOn: await addGap(ownerDb, T, pass.matchRunId, { deltaAmount: '15.00', requiresRole: 'manager' }),
      duplicate: await addGap(ownerDb, T, dup.matchRunId, { deltaAmount: '1170.00', type: 'DUPLICATE_INVOICE', requiresRole: 'bookkeeper' }),
    };
    await deskCaller(T, 'manager').approvals.escalate({ discrepancyId: gaps.passedOn });
    await deskCaller(T, 'owner').approvals.approve({ discrepancyId: gaps.decided });
    await deskCaller(T, 'manager').approvals.approve({ discrepancyId: gaps.undone });
    await deskCaller(T, 'manager').approvals.reopen({ discrepancyId: gaps.undone });
    return { invoiceIds: [inv.invoiceId, pass.invoiceId, dup.invoiceId], runIds: [inv.matchRunId, pass.matchRunId, dup.matchRunId], gaps };
  }

  /** Every new read of the area for each finance role of T (complete responses, compared whole). */
  async function snapshotOf(T: Desk, invoiceIds: readonly string[], foreignIds: readonly string[]) {
    const out: Record<string, Record<string, unknown>> = {};
    for (const role of FINANCE) {
      const c = callerOn(appDb, T, role);
      const history: unknown[] = [];
      for (const invoiceId of invoiceIds) history.push(await c.invoices.history({ invoiceId }));
      const list = await c.invoices.list();
      const summary = await c.approvals.queueSummary();
      out[role] = {
        holding: await c.invoices.holding({ invoiceIds: [...invoiceIds, ...foreignIds] }),
        listRows: list.rows.map((r) => ({ id: r.id, holding: r.holding, passedOn: r.holding?.passedOn ?? null, lastDecision: r.lastDecision, place: r.place })),
        listPlaces: list.places,
        listOpenByRouting: list.open.byRouting,
        list,
        summaryByRouting: summary.byRouting,
        summaryInvoices: summary.invoices,
        summary,
        queue: await c.approvals.myQueue({ scope: 'all', limit: 100 }),
        history,
        decidedToday: await c.approvals.decided({ period: 'today' }),
        decidedWeek: await c.approvals.decided({ period: 'week' }),
      };
    }
    return out;
  }

  let a: Awaited<ReturnType<typeof seedShapes>>;
  let b: Awaited<ReturnType<typeof seedShapes>>;
  let aInvoices: string[];
  let before: Awaited<ReturnType<typeof snapshotOf>>;
  let after: Awaited<ReturnType<typeof snapshotOf>>;
  /** Every id B's rows carry (restaurant, members, catalogue, documents, runs, gaps, audit and activity rows). */
  const bIds = new Set<string>();

  beforeAll(async () => {
    a = await seedShapes(A, 'A');
    aInvoices = [A.invoiceId, ...a.invoiceIds];
    before = await snapshotOf(A, aInvoices, [B.invoiceId]);

    // B, the same shapes, through B's own members.
    b = await seedShapes(B, 'B');

    // B's rows that name A's own ids: B's audit rows on A's gaps (a later pass-on, a carried one, a
    // decision with another role and ₪, an undo, a waive), B's gaps on A's match run (open, passed
    // on, decided today), B's match run on A's invoice with a blocking gap, B's `invoice_matched`
    // rows naming A's invoices, and A's owner a member of B in another role.
    const forgedAudit = await ownerDb
      .insert(auditLog)
      .values([
        {
          restaurantId: B.restaurantId,
          userId: B.users.bookkeeper,
          action: 'discrepancy.escalated',
          entityType: 'discrepancy',
          entityId: a.gaps.passedOn,
          before: { status: 'open', requiresRole: 'bookkeeper', note: null },
          after: { status: 'escalated', note: null, fromRole: 'bookkeeper', escalatedBy: B.users.bookkeeper, decision: 'escalated', amountAgorot: 1, channel: 'desk' },
        },
        {
          restaurantId: B.restaurantId,
          userId: B.users.manager,
          action: 'discrepancy.escalated',
          entityType: 'discrepancy',
          entityId: a.gaps.passedOn,
          before: null,
          after: { status: 'escalated', note: null, fromRole: 'manager', escalatedBy: B.users.manager, carried: true },
        },
        {
          restaurantId: B.restaurantId,
          userId: B.users.bookkeeper,
          action: 'discrepancy.approved',
          entityType: 'discrepancy',
          entityId: a.gaps.decided,
          before: { status: 'open', requiresRole: 'owner', note: null },
          after: { status: 'accepted', note: null, role: 'bookkeeper', decision: 'accepted', amountAgorot: 999_999, channel: 'desk' },
        },
        {
          restaurantId: B.restaurantId,
          userId: B.users.manager,
          action: 'discrepancy.reopened',
          entityType: 'discrepancy',
          entityId: a.gaps.decided,
          before: { status: 'accepted', undoes: a.gaps.decided },
          after: { status: 'open', requiresRole: 'manager', role: 'manager' },
        },
        {
          restaurantId: B.restaurantId,
          userId: B.users.manager,
          action: 'discrepancy.rejected',
          entityType: 'discrepancy',
          entityId: a.gaps.undone,
          before: { status: 'open', requiresRole: 'manager', note: null },
          after: { status: 'rejected', reason: 'forged', reasonCode: 'other', role: 'manager', decision: 'rejected', amountAgorot: 500, channel: 'desk' },
        },
      ])
      .returning({ id: auditLog.id });
    const forgedGaps = await ownerDb
      .insert(discrepancies)
      .values([
        { restaurantId: B.restaurantId, matchRunId: a.runIds[0]!, type: 'PRICE_HIGHER', severity: 'block', deltaAmount: '500.00', requiresRole: 'owner', resolutionStatus: 'open' },
        { restaurantId: B.restaurantId, matchRunId: a.runIds[1]!, type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: '50.00', requiresRole: 'owner', resolutionStatus: 'escalated' },
        {
          restaurantId: B.restaurantId,
          matchRunId: a.runIds[0]!,
          type: 'PRICE_HIGHER',
          severity: 'warn',
          deltaAmount: '60.00',
          requiresRole: 'manager',
          resolutionStatus: 'accepted',
          resolvedAt: new Date(),
          resolvedBy: B.users.manager,
        },
      ])
      .returning({ id: discrepancies.id });
    const [bRun] = await ownerDb
      .insert(matchRuns)
      .values({ restaurantId: B.restaurantId, invoiceId: a.invoiceIds[0]!, overallStatus: 'blocked', totalDiscrepancyAmount: '700.00' })
      .returning({ id: matchRuns.id });
    const [bRunGap] = await ownerDb
      .insert(discrepancies)
      .values({ restaurantId: B.restaurantId, matchRunId: bRun!.id, type: 'PRICE_HIGHER', severity: 'block', deltaAmount: '700.00', requiresRole: 'owner', resolutionStatus: 'open' })
      .returning({ id: discrepancies.id });
    const forgedActivity = await ownerDb
      .insert(activityEvents)
      .values(
        [A.invoiceId, ...a.invoiceIds].flatMap((invoiceId) => [
          { restaurantId: B.restaurantId, eventType: 'invoice_matched' as const, title: 'B 1', entityType: 'match_run', metadata: { invoiceId } },
          { restaurantId: B.restaurantId, eventType: 'invoice_matched' as const, title: 'B 2', entityType: 'match_run', metadata: { invoiceId } },
        ]),
      )
      .returning({ id: activityEvents.id });
    await ownerDb.insert(memberships).values({ userId: A.ownerUserId, restaurantId: B.restaurantId, role: 'receiver' });

    for (const v of [
      B.restaurantId,
      ...Object.values(B.users),
      B.supplierId,
      B.productId,
      B.productAliasId,
      B.poId,
      B.poLineId,
      B.grId,
      B.grLineId,
      B.invoiceId,
      B.invoiceLineId,
      B.matchRunId,
      B.discrepancyId,
      ...b.invoiceIds,
      ...b.runIds,
      ...Object.values(b.gaps),
      ...forgedAudit.map((r) => r.id),
      ...forgedGaps.map((r) => r.id),
      bRun!.id,
      bRunGap!.id,
      ...forgedActivity.map((r) => r.id),
    ]) {
      bIds.add(v);
    }

    after = await snapshotOf(A, aInvoices, [B.invoiceId]);
  });

  it("the fixture: A's reads hold the shapes (a pass-on, a decision, an undo, open gaps at every routing) and B's acts landed", async () => {
    const own = before.owner!;
    const holding = own.holding as Array<{ invoiceId: string; holding: { passedOn: unknown } | null }>;
    expect(holding.map((e) => e.invoiceId).sort()).toEqual([...aInvoices].sort());
    expect(holding.find((e) => e.invoiceId === a.invoiceIds[1])?.holding?.passedOn).toMatchObject({ byRole: 'manager', carried: false });
    const decided = own.decidedToday as { rows: Array<{ id: string }> };
    expect(decided.rows.map((r) => r.id)).toEqual([a.gaps.decided]);
    const byRouting = own.summaryByRouting as Array<{ role: string; count: number }>;
    expect(byRouting.map((r) => r.role)).toEqual(['owner', 'manager', 'bookkeeper']);
    const kinds = (own.history as Array<{ events: Array<{ kind: string }> }>).flatMap((h) => h.events.map((e) => e.kind));
    for (const k of ['passed_on', 'decided', 'undone', 'routed', 'checked']) expect(kinds).toContain(k);
    // B's own story through B's members: its pass-on, its decision and its undo are B's.
    const bDecided = await callerOn(appDb, B, 'owner').approvals.decided({ period: 'today' });
    expect(bDecided.rows.map((r) => r.id)).toEqual([b.gaps.decided]);
  });

  it("A's holding, list (holding, passedOn, places, open.byRouting), queueSummary (byRouting, invoices), queue, history and decided are deep-equal before and after B's rows exist", () => {
    for (const role of FINANCE) {
      for (const part of Object.keys(before[role]!)) {
        expect(after[role]![part], `${role} · ${part}`).toEqual(before[role]![part]);
      }
    }
  });

  it("A's reads never hold one of B's ids (also not the ids B's rows forged onto A's run and invoice)", () => {
    const text = JSON.stringify(after);
    const leaked = [...bIds].filter((id) => text.includes(id));
    expect(leaked).toEqual([]);
  });

  it("targeted: B's forged rows give A no pass-on, decision, undo, re-match, open gap or decided row", async () => {
    const c = callerOn(appDb, A, 'owner');
    // The pass-on is still A's manager's, not carried, not B's bookkeeper's.
    const [passEntry] = await c.invoices.holding({ invoiceIds: [a.invoiceIds[1]!] });
    expect(passEntry?.holding?.passedOn).toMatchObject({ byRole: 'manager', carried: false });
    // The decision is still A's owner's own ₪10, in the manager's place.
    const story = await c.invoices.history({ invoiceId: a.invoiceIds[0]! });
    expect(story.rematched).toBe(false);
    expect(story.events.filter((e) => e.gapId === a.gaps.decided && e.kind !== 'routed')).toEqual([
      expect.objectContaining({ kind: 'decided', by: 'owner', decision: expect.objectContaining({ role: 'owner', inPlaceOf: 'manager', amountAgorot: 1000 }) }),
    ]);
    expect(story.events.filter((e) => e.gapId === a.gaps.undone).map((e) => e.kind)).toEqual(['undone', 'decided', 'routed']);
    // B's gaps on A's run and invoice are none of A's.
    const queueIds = (await c.approvals.myQueue({ scope: 'all', limit: 100 })).map((r) => r.id);
    const decidedIds = (await c.approvals.decided({ period: 'week' })).rows.map((r) => r.id);
    for (const id of bIds) {
      expect(queueIds).not.toContain(id);
      expect(decidedIds).not.toContain(id);
      expect(story.events.map((e) => e.gapId)).not.toContain(id);
    }
    // The base invoice's receipt is still A's owner's (A's membership, not the role B gave the same person).
    const base = await c.invoices.history({ invoiceId: A.invoiceId });
    expect(base.events.find((e) => e.kind === 'goods_received')).toMatchObject({ by: 'owner', byYou: true });
    expect(base.rematched).toBe(false);
  });

  it("B's newly seeded invoices: A's holding gives no entry for them and A's history answers NOT_FOUND", async () => {
    for (const role of FINANCE) {
      const c = callerOn(appDb, A, role);
      expect(await c.invoices.holding({ invoiceIds: b.invoiceIds })).toEqual([]);
      for (const invoiceId of b.invoiceIds) {
        await expect(c.invoices.history({ invoiceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
    }
  });
});
