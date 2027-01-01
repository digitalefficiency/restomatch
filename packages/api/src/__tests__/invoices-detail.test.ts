import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyAuditImmutableRls,
  applyCoreTenantRls,
  createDb,
  discrepancies,
  ensureRlsAppRole,
  eq,
  invoiceLines,
  poLines,
  testDbUrl,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';
// INV-00 slices 2 and 5 (invoices.holding and the detail's new fields): the cases at the end of this file.
import { randomUUID } from 'node:crypto';
import { invoices, matchRuns, purchaseOrders, restaurants, type UserRole } from '@restomatch/db';
import type { AppContext } from '../context';
import { addGap, type Desk } from './approvals-desk.fixtures';
import { callerOn, seedTwo } from './invoice-area.fixtures';
import { restaurantTodayAt } from './helpers/il-day';
import { resolveTolerances } from '@restomatch/matching';
import { DEFAULT_APPROVAL_THRESHOLDS } from '../approvals/engine';

/** W2-02 invoices.detail: lines joined to findings; receiver gets no ₪; chef FORBIDDEN; A → B NOT_FOUND. */
const TEST_DB_URL = testDbUrl();
const ownerDb = createDb(TEST_DB_URL);
let appDb: Database;
let A: Tenant;
let B: Tenant;
const callerOf = (t: Tenant, role: 'owner' | 'manager' | 'bookkeeper' | 'receiver' | 'chef' = 'owner') =>
  appRouter.createCaller({ db: appDb, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } });

beforeAll(async () => {
  await applyCoreTenantRls(TEST_DB_URL);
  await applyAuditImmutableRls(TEST_DB_URL);
  appDb = createDb(await ensureRlsAppRole(TEST_DB_URL));
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'DA');
  B = await seedTenant(ownerDb, 'DB');
  // A persisted run links each finding to its line and records the expected/actual it compared.
  await ownerDb
    .update(discrepancies)
    .set({ invoiceLineId: A.invoiceLineId, expectedValue: '8.5', actualValue: '10', toleranceUsed: '±0%' })
    .where(eq(discrepancies.id, A.discrepancyId));
  await ownerDb.update(invoiceLines).set({ productId: A.productId }).where(eq(invoiceLines.id, A.invoiceLineId));
  await ownerDb.update(poLines).set({ productId: A.productId }).where(eq(poLines.id, A.poLineId));
});
afterAll(async () => {
  await resetDb(ownerDb);
});

const MONEY_KEYS = /Agorot$|^unitPriceBilled$|^expected$|^actual$/;
function moneyLeaves(v: unknown, path = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => moneyLeaves(x, `${path}[${i}]`));
  if (v && typeof v === 'object' && !(v instanceof Date))
    return Object.entries(v).flatMap(([k, x]) =>
      MONEY_KEYS.test(k) && typeof x === 'number' && !/qty|QTY/.test(path) ? [`${path}.${k}`] : moneyLeaves(x, `${path}.${k}`),
    );
  return [];
}

describe('invoices.detail', () => {
  it('returns state, the match refs and lines joined to their findings (expected, actual, Δ₪, tolerance)', async () => {
    const d = await callerOf(A, 'bookkeeper').invoices.detail({ invoiceId: A.invoiceId });
    expect(d.state).toBe('flagged_open');
    expect(d.match?.poId).toBe(A.poId);
    expect(d.match?.grId).toBe(A.grId);
    const line = d.lines.find((l) => l.id === A.invoiceLineId)!;
    expect(line.findings).toHaveLength(1);
    const f = line.findings[0]!;
    expect(f.type).toBe('PRICE_HIGHER');
    expect(f.deltaAgorot).toBe(10000);
    expect(f.expectedSource).toBe('po_price');
    expect(f.expected).toBe(8.5);
    expect(f.toleranceUsed).toBe('±0%');
    // Three-way: the fixture PO ordered 10 @ ₪8.50; the receipt counted 5.
    expect(line.qtyOrdered).toBe(10);
    expect(line.qtyReceived).toBe(5);
    expect(line.expectedPrice).toBe(8.5);
    expect(line.expectedPriceSource).toBe('po_price');
    expect(d.openCount).toBe(1);
    expect(d.openGapAgorot).toBe(10000);
    expect(d.totalInclVatAgorot).toBe(11700);
  });

  it('the receiver gets no ₪ or price field', async () => {
    const d = await callerOf(A, 'receiver').invoices.detail({ invoiceId: A.invoiceId });
    expect(d.totalInclVatAgorot).toBeNull();
    expect(d.gapAgorot).toBeNull();
    expect(d.lines[0]!.unitPriceBilled).toBeNull();
    expect(d.lines[0]!.expectedPrice).toBeNull();
    expect(d.lines[0]!.qtyReceived).toBe(5); // quantities are not ₪
    expect(d.lines[0]!.lineTotalAgorot).toBeNull();
    expect(d.lines[0]!.findings[0]!.deltaAgorot).toBeNull();
    expect(moneyLeaves(d)).toEqual([]);
  });

  it('a finding with no line sits in headerFindings', async () => {
    await ownerDb.update(discrepancies).set({ invoiceLineId: null }).where(eq(discrepancies.id, A.discrepancyId));
    const d = await callerOf(A).invoices.detail({ invoiceId: A.invoiceId });
    expect(d.headerFindings.map((f) => f.id)).toEqual([A.discrepancyId]);
    await ownerDb.update(discrepancies).set({ invoiceLineId: A.invoiceLineId }).where(eq(discrepancies.id, A.discrepancyId));
  });

  it('the chef is FORBIDDEN', async () => {
    await expect(callerOf(A, 'chef').invoices.detail({ invoiceId: A.invoiceId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it("A asking for B's invoice → NOT_FOUND", async () => {
    await expect(callerOf(A).invoices.detail({ invoiceId: B.invoiceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

// ── INV-00 slices 2 and 5 · invoices.holding, and the new fields of invoices.detail ──

/**
 * `invoices.holding` answers for the caller's own ids only (in the order asked, once each, any
 * month), and its `holding` is the very object the list row and the detail return for the same
 * invoice and caller. The detail's new fields are filled for a reader with money.view and null
 * for the receiver, finding by finding. Seeds its own two tenants (members of every role) once,
 * after the cases above have run (seedTwo resets the database).
 */
describe('INV-00 · invoices.holding and the new fields of invoices.detail', () => {
  const ROLES = ['owner', 'manager', 'bookkeeper'] as const satisfies ReadonlyArray<UserRole>;
  let HA: Desk;
  let HB: Desk;
  const id: Record<string, string> = {};
  const gap: Record<string, string> = {};
  let sentAt: Date;
  let unsentPoCreatedAt: Date;
  let typedDue: Date;
  let zone: string;

  const deskCaller = (T: Desk, role: UserRole) =>
    appRouter.createCaller({
      db: appDb,
      adminDb: ownerDb,
      session: { userId: T.users[role], restaurantId: T.restaurantId, role },
    } satisfies AppContext);

  /** One invoice of HA (₪500 before VAT, ₪590 with VAT, unless `totals`), dated today unless `invoiceDate`, with a match run unless `run: false`. */
  async function addInvoice(
    name: string,
    o: {
      status?: 'parsed' | 'matched';
      run?: false | { poId?: string };
      dueDate?: Date;
      invoiceDate?: Date;
      ocrPayload?: Record<string, unknown>;
      totals?: { excl: string; vat: string; incl: string };
    } = {},
  ): Promise<string | null> {
    const [row] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: HA.restaurantId,
        supplierId: HA.supplierId,
        invoiceNumber: `DET-${name}`,
        invoiceDate: o.invoiceDate ?? restaurantTodayAt(12),
        dueDate: o.dueDate ?? null,
        totalExclVat: o.totals?.excl ?? '500.00',
        vatAmount: o.totals?.vat ?? '90.00',
        totalInclVat: o.totals?.incl ?? '590.00',
        status: o.status ?? 'matched',
        source: 'photo',
        ocrPayload: (o.ocrPayload ?? null) as never,
        createdBy: HA.ownerUserId,
      })
      .returning();
    id[name] = row!.id;
    if (o.run === false) return null;
    const [mr] = await ownerDb
      .insert(matchRuns)
      .values({ restaurantId: HA.restaurantId, invoiceId: row!.id, poId: o.run?.poId ?? null, overallStatus: 'major', totalDiscrepancyAmount: '0' })
      .returning();
    return mr!.id;
  }

  beforeAll(async () => {
    ({ A: HA, B: HB } = await seedTwo(ownerDb, 'DH'));
    const [r] = await ownerDb.select({ tz: restaurants.timezone }).from(restaurants).where(eq(restaurants.id, HA.restaurantId));
    zone = r!.tz;
    typedDue = restaurantTodayAt(12, { dayOffset: 9 });

    // The seeded invoice: its open PRICE_HIGHER (warn, ₪100, the manager's) sits on its line and its
    // order line; beside it the engine's ₪0 QTY_SHORT twin. Its order was sent three days ago.
    id.seeded = HA.invoiceId;
    gap.seeded = HA.discrepancyId;
    await ownerDb
      .update(discrepancies)
      .set({ invoiceLineId: HA.invoiceLineId, poLineId: HA.poLineId, expectedValue: '8.5', actualValue: '10', toleranceUsed: '±0%' })
      .where(eq(discrepancies.id, HA.discrepancyId));
    gap.twin = await addGap(ownerDb, HA, HA.matchRunId, { type: 'QTY_SHORT', deltaAmount: '0' });
    // A QTY_SHORT with no Δ at all: the desk's SQL drops it with the twin (NOT (QTY_SHORT AND Δ = 0) is not true).
    gap.nullTwin = await addGap(ownerDb, HA, HA.matchRunId, { type: 'QTY_SHORT', deltaAmount: '0' });
    await ownerDb.update(discrepancies).set({ deltaAmount: null }).where(eq(discrepancies.id, gap.nullTwin));
    sentAt = new Date(Date.now() - 3 * 86_400_000);
    await ownerDb.update(purchaseOrders).set({ sentAt }).where(eq(purchaseOrders.id, HA.poId));

    // A gap the manager passed on to the owner; its run's order was never sent (no sent_at). A typed due date.
    const [po] = await ownerDb
      .insert(purchaseOrders)
      .values({ restaurantId: HA.restaurantId, supplierId: HA.supplierId, status: 'sent', source: 'manual' })
      .returning();
    unsentPoCreatedAt = po!.createdAt;
    let run = await addInvoice('escalated', { run: { poId: po!.id }, dueDate: typedDue });
    gap.escalated = await addGap(ownerDb, HA, run!, { deltaAmount: '45.00' });
    await deskCaller(HA, 'manager').approvals.escalate({ discrepancyId: gap.escalated });

    // The owner decided the manager's gap (in its place); the engine closed another by itself. No order.
    run = await addInvoice('decided');
    gap.decided = await addGap(ownerDb, HA, run!, { deltaAmount: '35.00' });
    await deskCaller(HA, 'owner').approvals.approve({ discrepancyId: gap.decided });
    gap.engineClosed = await addGap(ownerDb, HA, run!, { severity: 'info', deltaAmount: '2.00' });
    await ownerDb.update(discrepancies).set({ resolutionStatus: 'accepted' }).where(eq(discrepancies.id, gap.engineClosed));

    // A blocking gap at the owner and a warning of the manager's.
    run = await addInvoice('twoRoles');
    gap.twoRolesBlock = await addGap(ownerDb, HA, run!, { type: 'QTY_OVER', severity: 'block', deltaAmount: '80.00', requiresRole: 'owner' });
    gap.twoRolesWarn = await addGap(ownerDb, HA, run!, { deltaAmount: '20.00' });
    // A gap with no routed role.
    run = await addInvoice('unrouted');
    gap.unrouted = await addGap(ownerDb, HA, run!, { deltaAmount: '12.00', requiresRole: null });
    // A consolidated invoice waiting for its delivery notes (no run), and a clean one.
    await addInvoice('consolidated', { status: 'parsed', run: false, ocrPayload: { raw: { kind: 'consolidated' } } });
    await addInvoice('clean');
    // Reasons that carry numbers: a blocking price rise at or above the restaurant's own percent
    // (the owner's), and a gap the cumulative-medium rule routed by its ₪ band (the run's ₪ before
    // VAT, under the band's percent; the manager's).
    run = await addInvoice('priceRise');
    gap.priceRise = await addGap(ownerDb, HA, run!, { severity: 'block', deltaAmount: '20.00', requiresRole: 'owner' });
    await ownerDb
      .update(discrepancies)
      .set({ ruleId: 'severity-block', expectedValue: '10', actualValue: '12', toleranceUsed: '±10%' })
      .where(eq(discrepancies.id, gap.priceRise));
    run = await addInvoice('medium', { totals: { excl: '8500.00', vat: '1530.00', incl: '10030.00' } });
    await ownerDb.update(matchRuns).set({ totalDiscrepancyAmount: '100.00' }).where(eq(matchRuns.id, run!));
    gap.medium = await addGap(ownerDb, HA, run!, { deltaAmount: '100.00' });
    await ownerDb.update(discrepancies).set({ ruleId: 'cumulative-medium' }).where(eq(discrepancies.id, gap.medium));
    // An invoice of an earlier month with an open gap: not on this month's list, still the caller's.
    run = await addInvoice('old', { invoiceDate: restaurantTodayAt(12, { dayOffset: -62 }) });
    gap.old = await addGap(ownerDb, HA, run!, { deltaAmount: '18.00' });
    // A ₪0 twin that a person decided through a direct call (the desk never shows one): it is still
    // never a gap, so no read carries that decision.
    run = await addInvoice('twinDecided');
    gap.twinDecided = await addGap(ownerDb, HA, run!, { type: 'QTY_SHORT', deltaAmount: '0' });
    await deskCaller(HA, 'owner').approvals.reject({ discrepancyId: gap.twinDecided, reason: 'twin' });
  });

  const nameOf = (x: string) => Object.entries(id).find(([, v]) => v === x)?.[0] ?? x;
  const findingsOf = <F extends { id: string }>(d: { lines: Array<{ findings: F[] }>; headerFindings: F[] }): F[] => [
    ...d.lines.flatMap((l) => l.findings),
    ...d.headerFindings,
  ];

  describe('invoices.holding', () => {
    it('one entry per own id, in the order asked; duplicates collapse; a foreign or unknown id is absent; any month', async () => {
      const c = callerOn(appDb, HA, 'owner');
      const ask = [id.escalated!, HB.invoiceId, id.seeded!, randomUUID(), id.escalated!, id.consolidated!, id.old!, id.seeded!, id.clean!];
      const out = await c.invoices.holding({ invoiceIds: ask });
      expect(out.map((e) => nameOf(e.invoiceId))).toEqual(['escalated', 'seeded', 'consolidated', 'old', 'clean']);
      for (const e of out) {
        expect(Object.keys(e).sort(), nameOf(e.invoiceId)).toEqual(['consolidated', 'holding', 'invoiceId', 'lastDecision', 'pageQuestionOpen', 'timeZone']);
        expect(e.timeZone).toBe(zone);
        // No page of these invoices waits in the inbox (invoice-payment.test.ts holds the cases that do).
        expect(e.pageQuestionOpen, nameOf(e.invoiceId)).toBe(false);
        expect(e.consolidated, nameOf(e.invoiceId)).toBe(e.invoiceId === id.consolidated);
      }
      const of = (name: string) => out.find((e) => e.invoiceId === id[name])!;
      expect(of('seeded').holding).toMatchObject({ role: 'manager', leadingGapId: gap.seeded, openCount: 1 });
      expect(of('escalated').holding).toMatchObject({ role: 'owner', mine: true, passedOn: { byRole: 'manager' } });
      expect(of('old').holding).toMatchObject({ role: 'manager', leadingGapId: gap.old, openCount: 1 });
      expect(of('consolidated')).toMatchObject({ holding: null, lastDecision: null });
      expect(of('clean')).toMatchObject({ holding: null, lastDecision: null });
      expect(JSON.stringify(out)).not.toContain(HB.invoiceId);
      expect(JSON.stringify(out)).not.toContain(HB.discrepancyId);
      expect(await c.invoices.holding({ invoiceIds: [] })).toEqual([]);
      expect(await c.invoices.holding({ invoiceIds: [HB.invoiceId, randomUUID()] })).toEqual([]);
      // B reading A's ids gets nothing either.
      expect(await callerOn(appDb, HB, 'owner').invoices.holding({ invoiceIds: Object.values(id) })).toEqual([]);
    });

    it('at most 200 ids a call: 201 → BAD_REQUEST, 200 are read', async () => {
      const c = callerOn(appDb, HA, 'owner');
      const unknown = Array.from({ length: 201 }, () => randomUUID());
      await expect(c.invoices.holding({ invoiceIds: unknown })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(c.invoices.holding({ invoiceIds: [id.seeded!, ...unknown.slice(0, 200)] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      const out = await c.invoices.holding({ invoiceIds: [...unknown.slice(0, 199), id.seeded!] });
      expect(out.map((e) => e.invoiceId)).toEqual([id.seeded]);
    });

    it("its holding deep-equals the list row's and invoices.detail's for the same invoice and caller, for each role (and lastDecision, consolidated, timeZone)", async () => {
      for (const role of ROLES) {
        const c = callerOn(appDb, HA, role);
        const list = await c.invoices.list({});
        const monthIds = list.rows.map((r) => r.id);
        expect(monthIds.slice().sort(), role).toEqual(Object.values(id).filter((x) => x !== id.old).sort());
        const entries = await c.invoices.holding({ invoiceIds: [...monthIds, id.old!] });
        expect(entries.map((e) => e.invoiceId), role).toEqual([...monthIds, id.old]);
        for (const e of entries) {
          const name = `${role} ${nameOf(e.invoiceId)}`;
          const d = await c.invoices.detail({ invoiceId: e.invoiceId });
          expect(e.holding, name).toEqual(d.holding);
          expect(e.lastDecision, name).toEqual(d.lastDecision);
          expect(e.consolidated, name).toBe(d.consolidated);
          expect(e.timeZone, name).toBe(d.timeZone);
          const row = list.rows.find((r) => r.id === e.invoiceId);
          if (e.invoiceId === id.old) {
            expect(row, name).toBeUndefined();
            continue;
          }
          expect(e.holding, name).toEqual(row!.holding);
          expect(e.lastDecision, name).toEqual(row!.lastDecision);
          expect(e.consolidated, name).toBe(row!.consolidated);
          expect(e.timeZone, name).toBe(list.timeZone);
        }
        // Not vacuous: open gaps at every role, a pass-on, a decision.
        const withHolding = entries.filter((e) => e.holding).map((e) => nameOf(e.invoiceId)).sort();
        expect(withHolding, role).toEqual(['escalated', 'medium', 'old', 'priceRise', 'seeded', 'twoRoles', 'unrouted']);
        expect(entries.find((e) => e.invoiceId === id.decided)!.lastDecision, role).toMatchObject({ gapId: gap.decided, result: 'credit' });
      }
    }, 120_000);

    it('for one invoice the list, the detail, invoices.holding and the desk (myQueue, scope all) name the same role, since, rule and pass-on', async () => {
      const T = DEFAULT_APPROVAL_THRESHOLDS;
      for (const role of ROLES) {
        const c = callerOn(appDb, HA, role);
        const list = await c.invoices.list({});
        for (const name of ['seeded', 'escalated', 'twoRoles', 'unrouted', 'priceRise', 'medium', 'old']) {
          const x = id[name]!;
          const [entry] = await c.invoices.holding({ invoiceIds: [x] });
          const h = entry!.holding!;
          const want = { role: h.role, routed: h.routed, since: h.since, reason: h.reason, passedOn: h.passedOn };
          const desk = (await c.approvals.myQueue({ scope: 'all', invoiceIds: [x] })).find((r) => r.id === h.leadingGapId)!;
          expect(
            { role: desk.routing, routed: desk.requiredRole != null, since: desk.since, reason: desk.reason, passedOn: desk.passedOn },
            `${role} ${name}: the desk`,
          ).toEqual(want);
          const f = findingsOf(await c.invoices.detail({ invoiceId: x })).find((y) => y.id === h.leadingGapId)!;
          expect({ role: f.routing, routed: f.routed, since: f.since, reason: f.reason, passedOn: f.passedOn }, `${role} ${name}: the detail`).toEqual(want);
          const row = list.rows.find((r) => r.id === x);
          if (name !== 'old') expect(row!.holding, `${role} ${name}: the list`).toEqual(h);
        }
      }
      // The reasons that carry numbers carry them (derived from the settings in force, not literals).
      const [rise, med] = await callerOn(appDb, HA, 'manager').invoices.holding({ invoiceIds: [id.priceRise!, id.medium!] });
      expect(rise!.holding!.reason).toEqual({
        ruleId: 'severity-block',
        kind: 'price_rise',
        blockPricePercent: resolveTolerances(undefined).blockPricePercent,
        bandAgorot: null,
      });
      expect(med!.holding!.reason).toEqual({
        ruleId: 'cumulative-medium',
        kind: 'medium',
        blockPricePercent: null,
        bandAgorot: { min: T.cumulativeMediumAmountMin * 100, max: T.cumulativeLargeAmount * 100 },
      });
    }, 120_000);
  });

  describe('invoices.detail · the new fields', () => {
    it('queueOpenCount is the rows the desk shows for the invoice: the ₪0 twin never counts, though openCount still does', async () => {
      const c = callerOn(appDb, HA, 'owner');
      const d = await c.invoices.detail({ invoiceId: id.seeded! });
      // The existing fields keep their values: openCount counts both twins, openGapAgorot is Σ|Δ| of the open rows.
      expect(d.openCount).toBe(3);
      expect(d.openGapAgorot).toBe(10_000);
      expect(d.queueOpenCount).toBe(1);
      expect(d.holding?.openCount).toBe(1);
      const desk = await c.approvals.myQueue({ scope: 'all', invoiceIds: [id.seeded!] });
      expect(desk.map((r) => r.id)).toEqual([gap.seeded]);
      for (const role of ROLES) {
        const cr = callerOn(appDb, HA, role);
        for (const x of Object.values(id)) {
          const dx = await cr.invoices.detail({ invoiceId: x });
          const rows = await cr.approvals.myQueue({ scope: 'all', invoiceIds: [x] });
          expect([role, nameOf(x), dx.queueOpenCount], 'queueOpenCount').toEqual([role, nameOf(x), rows.length]);
          expect([role, nameOf(x), dx.holding?.openCount ?? 0], 'holding.openCount').toEqual([role, nameOf(x), rows.length]);
        }
      }
    }, 120_000);

    it("orderSentAt is COALESCE(purchase_orders.sent_at, created_at) of the run's order: the desk's poDate", async () => {
      const c = callerOn(appDb, HA, 'owner');
      const seeded = await c.invoices.detail({ invoiceId: id.seeded! });
      expect(seeded.orderSentAt).toEqual(sentAt);
      const [row] = await c.approvals.myQueue({ scope: 'all', invoiceIds: [id.seeded!] });
      expect(row!.poDate).toEqual(seeded.orderSentAt);
      expect((await c.invoices.detail({ invoiceId: id.escalated! })).orderSentAt).toEqual(unsentPoCreatedAt);
      // A run with no order, and no run at all.
      expect((await c.invoices.detail({ invoiceId: id.decided! })).orderSentAt).toBeNull();
      expect((await c.invoices.detail({ invoiceId: id.consolidated! })).orderSentAt).toBeNull();
    });

    it('each finding: an undecided gap carries its routing, rule and since when; a decided one its decision; the ₪0 twin and what the engine closed carry neither', async () => {
      const c = callerOn(appDb, HA, 'owner');
      const f = async (invoice: string, finding: string) =>
        findingsOf(await c.invoices.detail({ invoiceId: id[invoice]! })).find((x) => x.id === gap[finding])!;
      const open = await f('seeded', 'seeded');
      expect(open).toMatchObject({ routing: 'manager', routed: true, passedOn: null, decision: null, basis: 'excl' });
      expect(open.reason).toMatchObject({ kind: expect.any(String) });
      const [seededRow] = await ownerDb.select({ createdAt: discrepancies.createdAt }).from(discrepancies).where(eq(discrepancies.id, gap.seeded!));
      expect(open.since).toEqual(seededRow!.createdAt);
      const passed = await f('escalated', 'escalated');
      expect(passed).toMatchObject({ routing: 'owner', routed: true, passedOn: { byRole: 'manager', carried: false }, decision: null });
      expect(passed.since).toEqual(passed.passedOn!.at);
      const unrouted = await f('unrouted', 'unrouted');
      expect(unrouted).toMatchObject({ routing: 'manager', routed: false });
      const decided = await f('decided', 'decided');
      expect(decided).toMatchObject({ routing: null, routed: null, reason: null, since: null, passedOn: null, basis: 'excl' });
      expect(decided.decision).toMatchObject({ gapId: gap.decided, result: 'credit', role: 'owner', inPlaceOf: 'manager', byYou: true });
      for (const [invoice, finding] of [['seeded', 'twin'], ['seeded', 'nullTwin'], ['decided', 'engineClosed']] as const) {
        expect(await f(invoice, finding), finding).toMatchObject({ routing: null, routed: null, reason: null, since: null, passedOn: null, decision: null });
      }
      // The last decision of the invoice is the person's, never what the engine closed.
      expect((await c.invoices.detail({ invoiceId: id.decided! })).lastDecision).toMatchObject({ gapId: gap.decided, role: 'owner', inPlaceOf: 'manager' });
    });

    it('a ₪0 twin a person decided carries no decision: the finding, lastDecision, the history and approvals.decided all leave it out', async () => {
      const [row] = await ownerDb
        .select({ status: discrepancies.resolutionStatus, resolvedAt: discrepancies.resolvedAt })
        .from(discrepancies)
        .where(eq(discrepancies.id, gap.twinDecided!));
      // The premise: the server took the decision.
      expect(row!.status).not.toBe('open');
      expect(row!.resolvedAt).not.toBeNull();
      const c = callerOn(appDb, HA, 'owner');
      const d = await c.invoices.detail({ invoiceId: id.twinDecided! });
      expect(findingsOf(d).find((x) => x.id === gap.twinDecided)).toMatchObject({ routing: null, reason: null, decision: null });
      expect(d.lastDecision).toBeNull();
      const history = await c.invoices.history({ invoiceId: id.twinDecided! });
      expect(history.events.filter((e) => e.kind === 'decided')).toEqual([]);
      const decided = await c.approvals.decided({ period: 'today' });
      expect(decided.rows.map((r) => r.id)).not.toContain(gap.twinDecided);
    });

    it("timeZone: the restaurant's zone for every reader with money.view, on the detail, the list and invoices.holding; null for the receiver", async () => {
      for (const role of ROLES) {
        const c = callerOn(appDb, HA, role);
        expect((await c.invoices.detail({ invoiceId: id.seeded! })).timeZone, role).toBe(zone);
        expect((await c.invoices.list({})).timeZone, role).toBe(zone);
        expect((await c.invoices.holding({ invoiceIds: [id.seeded!] }))[0]!.timeZone, role).toBe(zone);
      }
      // Like every INV-00 field of the detail, it is null without money.view (the receiver reads this procedure).
      expect((await callerOn(appDb, HA, 'receiver').invoices.detail({ invoiceId: id.seeded! })).timeZone).toBeNull();
    });

    it('the receiver: every new field is null, and so is each finding\'s routing, routed, reason, since, passedOn, decision and basis', async () => {
      const owner = callerOn(appDb, HA, 'owner');
      const receiver = callerOn(appDb, HA, 'receiver');
      const NEW_FIELDS = ['holding', 'lastDecision', 'queueOpenCount', 'payment', 'allocation', 'payBy', 'orderSentAt', 'timeZone', 'pageQuestionOpen'] as const;
      const FINDING_FIELDS = ['routing', 'routed', 'reason', 'since', 'passedOn', 'decision', 'basis'] as const;
      const filled = new Set<string>();
      for (const x of Object.values(id)) {
        const d = await receiver.invoices.detail({ invoiceId: x });
        for (const k of NEW_FIELDS) expect(d[k], `${nameOf(x)}.${k}`).toBeNull();
        // `includedIn` too (filled only for an included page: invoice-payment and invoices-register hold those).
        expect(d.includedIn, `${nameOf(x)}.includedIn`).toBeNull();
        for (const f of findingsOf(d)) {
          const fx = f as unknown as Record<string, unknown>;
          for (const k of FINDING_FIELDS) expect(fx[k], `${nameOf(x)} finding ${f.id}.${k}`).toBeNull();
        }
        expect(moneyLeaves(d), nameOf(x)).toEqual([]);
        // The same invoice for the owner: the fields the fixture fills are there (the receiver's nulls are the strip).
        const o = await owner.invoices.detail({ invoiceId: x });
        for (const k of NEW_FIELDS) if (o[k] != null) filled.add(k);
        for (const f of findingsOf(o)) {
          const fx = f as unknown as Record<string, unknown>;
          for (const k of FINDING_FIELDS) if (fx[k] != null) filled.add(`finding.${k}`);
        }
      }
      expect([...filled].sort()).toEqual(
        [...NEW_FIELDS, ...FINDING_FIELDS.map((k) => `finding.${k}`)].sort(),
      );
    });
  });
});
