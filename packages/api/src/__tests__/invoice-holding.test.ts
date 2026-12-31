import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and,
  asc,
  auditLog,
  createDb,
  desc,
  discrepancies,
  eq,
  inArray,
  invoices,
  matchRuns,
  restaurants,
  sql,
  withRestaurant,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { resolveTolerances } from '@restomatch/matching';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { awaitingDecisionDetail } from '../approvals/awaiting';
import { buildRules, evaluateApproval, resolveApprovalThresholds, type ApprovalContext } from '../approvals/engine';
import {
  areaTimeZoneOf,
  daysBetweenIn,
  DEFAULT_AREA_TIME_ZONE,
  HOLDING_MAX_IDS,
  holdingsFor,
  type AgorotByBasis,
  type GapSeverity,
  type Holding,
} from '../invoices/holding';
import { canActOn } from '../lib/roles';
import { addCalendarDaysInTz } from '../lib/time';
import { resetDb } from './fixtures';
import type { Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';
import { restaurantDaysAgo, restaurantTodayAt } from './helpers/il-day';

/**
 * INV-00 slice 1 · with whom an invoice's open gaps are, since when and why (`holding`), read
 * through `invoices.holding`, `invoices.list`, `invoices.detail` and
 * `approvals.myQueue({ scope: 'all' })` on the RLS app role, for the owner, the manager and the
 * bookkeeper:
 *  1. the leading gap (the viewer's own routing first, blocking before warning, then the longest
 *     wait), `mine` (routed to the viewer as stored), `decideGapId` / `canAct` (canActOn), the
 *     leading gap's severity and the invoice's worst;
 *  2. `openCount` and `openAgorot`: the desk's own rows (never the ₪0 QTY_SHORT twin) and the
 *     desk's own ₪ by VAT basis (`awaitingDecisionDetail`, scope 'all');
 *  3. `since` and `passedOn`, from the gap row and its `discrepancy.escalated` audit rows;
 *  4. one definition: the list row, the detail and `invoices.holding` return the same object, and
 *     the desk row of the leading gap names the same role, since, reason and pass-on;
 *  5. tenant scope: another restaurant's rows never change A's holding.
 * Seeded with the owner connection; the desk's own writes (escalate, reopen, approve, reject) run
 * on the app role. The lab case at the end reads the seeded demo database and writes nothing.
 */

const ROLES = ['owner', 'manager', 'bookkeeper'] as const satisfies ReadonlyArray<UserRole>;
type Role = (typeof ROLES)[number];
type GapType = NonNullable<(typeof discrepancies.$inferInsert)['type']>;
type GapStatus = NonNullable<(typeof discrepancies.$inferInsert)['resolutionStatus']>;

/** Who may decide a gap of each routing, as the contract states canActOn (owner: any; manager: manager or unrouted; bookkeeper: bookkeeper). */
const MAY_DECIDE: Record<Role, ReadonlyArray<UserRole | 'unrouted'>> = {
  owner: ['owner', 'manager', 'bookkeeper', 'unrouted'],
  manager: ['manager', 'unrouted'],
  bookkeeper: ['bookkeeper'],
};
const SEVERITY_RANK: Record<GapSeverity, number> = { block: 0, warn: 1, info: 2 };

// The rule ids the fixture stores: each is the one the engine's default rules give for its case.
const THRESHOLDS = resolveApprovalThresholds(undefined);
const RULES = buildRules(THRESHOLDS);
const ruleOf = (d: Partial<ApprovalContext['discrepancy']>, m: Partial<ApprovalContext['matchRun']> = {}): string =>
  evaluateApproval(
    {
      discrepancy: { type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: 1, ...d },
      matchRun: { totalDiscrepancyAmount: 0, totalInvoiceAmount: 0, poExists: true, ...m },
    },
    RULES,
  ).ruleId;
const MID_BAND = (THRESHOLDS.cumulativeMediumAmountMin + THRESHOLDS.cumulativeLargeAmount) / 2;
const RULE = {
  severityBlock: ruleOf({ type: 'QTY_OVER', severity: 'block' }),
  duplicate: ruleOf({ type: 'DUPLICATE_INVOICE', severity: 'block' }),
  medium: ruleOf({}, { totalDiscrepancyAmount: MID_BAND, totalInvoiceAmount: (MID_BAND / THRESHOLDS.cumulativeMediumPctMin) * 10 }),
  fallback: ruleOf({}),
};
/** A's settings are the defaults: its blockPricePercent and its ₪ band before VAT, integer agorot. */
const DEFAULT_PERCENT = resolveTolerances(undefined).blockPricePercent;
const DEFAULT_BAND = {
  min: Math.round(THRESHOLDS.cumulativeMediumAmountMin * 100),
  max: Math.round(THRESHOLDS.cumulativeLargeAmount * 100),
};

/** The two instants of the zone case: 11.11 00:30 → 13.11 23:30 in Jerusalem (2 days), 10.11 14:30 → 13.11 13:30 in Los Angeles (3 days). */
const ZONE_CREATED = new Date('2026-11-10T22:30:00Z');
const ZONE_PASSED = new Date('2026-11-13T21:30:00Z');

describe('INV-00 · holding: with whom, since when, why (fixtures, RLS app role)', () => {
  let ownerDb: Database;
  let appDb: Database;
  let A: Desk;
  let B: Desk;
  let zone: string;
  let NOW: Date;
  /** A's fixture invoices and their match runs, by name. */
  const inv: Record<string, string> = {};
  const runOf: Record<string, string> = {};
  /** A's gaps, by name. */
  const gap: Record<string, string> = {};
  /** The audit `at` of each gap's pass-on, by gap name. */
  const passedAt: Record<string, Date> = {};
  let ownerReEscalatedAt: Date;
  /** `undoneThenOwner`: the manager's pass-on that was undone, and the owner's own escalation after it. */
  let undoneAt: Date;
  let ownerEscalatedAt: Date;
  /** `redone`: the manager's first pass-on (undone) before the second. */
  let firstPassAt: Date;

  const daysAgo = (n: number) => restaurantDaysAgo(n, { now: NOW });
  const invName = (id: string) => Object.keys(inv).find((k) => inv[k] === id) ?? id;
  const gapName = (id: string | null) => (id == null ? null : (Object.keys(gap).find((k) => gap[k] === id) ?? id));

  /** A writer as the desk calls it: the app role, with the owner connection as adminDb (escalate reads the owners). */
  const deskCaller = (T: Desk, role: UserRole) =>
    appRouter.createCaller({
      db: appDb,
      adminDb: ownerDb,
      session: { userId: T.users[role], restaurantId: T.restaurantId, role },
    } satisfies AppContext);

  /** One invoice of A dated today (₪1,170 with VAT unless given), with one match run. */
  async function addInv(name: string, o: { excl?: string; vat?: string; incl?: string; runTotal?: string; poId?: string } = {}) {
    const [row] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: A.restaurantId,
        supplierId: A.supplierId,
        invoiceNumber: `HLD-${name}`,
        invoiceDate: restaurantTodayAt(12, { now: NOW }),
        totalExclVat: o.excl ?? '1000.00',
        vatAmount: o.vat ?? '170.00',
        totalInclVat: o.incl ?? '1170.00',
        status: 'matched',
        source: 'photo',
        createdBy: A.ownerUserId,
      })
      .returning();
    inv[name] = row!.id;
    const [mr] = await ownerDb
      .insert(matchRuns)
      .values({
        restaurantId: A.restaurantId,
        invoiceId: row!.id,
        poId: o.poId ?? null,
        overallStatus: 'major',
        totalDiscrepancyAmount: o.runTotal ?? '0',
      })
      .returning();
    runOf[name] = mr!.id;
  }

  /** One gap row of A on an invoice's run (the manager's open ₪10 PRICE_HIGHER warning unless given). */
  async function addGapRow(
    name: string,
    invoiceName: string,
    g: {
      type?: GapType;
      severity?: GapSeverity;
      delta?: string | null;
      routing?: UserRole | null;
      status?: GapStatus;
      ruleId?: string | null;
      createdAt?: Date;
      expected?: string;
      actual?: string;
      tolerance?: string;
    } = {},
  ): Promise<string> {
    const [d] = await ownerDb
      .insert(discrepancies)
      .values({
        restaurantId: A.restaurantId,
        matchRunId: runOf[invoiceName]!,
        type: g.type ?? 'PRICE_HIGHER',
        severity: g.severity ?? 'warn',
        deltaAmount: g.delta === undefined ? '10.00' : g.delta,
        requiresRole: g.routing === undefined ? 'manager' : g.routing,
        resolutionStatus: g.status ?? 'open',
        ruleId: g.ruleId ?? null,
        expectedValue: g.expected ?? null,
        actualValue: g.actual ?? null,
        toleranceUsed: g.tolerance ?? null,
        createdAt: g.createdAt ?? daysAgo(1),
      })
      .returning();
    gap[name] = d!.id;
    return d!.id;
  }

  /** A `discrepancy.escalated` audit row written as a fixture, in the shapes decide() and a re-match write. */
  async function escalationRow(gapKey: string, invoiceName: string, o: { at: Date; by: Role; carried?: boolean }) {
    await ownerDb.insert(auditLog).values({
      restaurantId: A.restaurantId,
      userId: A.users[o.by],
      action: 'discrepancy.escalated',
      entityType: 'discrepancy',
      entityId: gap[gapKey]!,
      before: o.carried ? null : { status: 'open', requiresRole: o.by, note: null },
      after: o.carried
        ? { status: 'escalated', note: null, fromRole: o.by, escalatedBy: A.users[o.by], carried: true, matchRunId: runOf[invoiceName]! }
        : { status: 'escalated', note: null, fromRole: o.by, escalatedBy: A.users[o.by], decision: 'escalated', amountAgorot: 0, channel: 'desk' },
      at: o.at,
    });
  }

  /** The `at` of the latest pass-on of a gap written by `fromRole` (the desk's own audit row). */
  async function passOnAt(gapId: string, fromRole: Role): Promise<Date> {
    const [r] = await ownerDb
      .select({ at: auditLog.at })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.restaurantId, A.restaurantId),
          eq(auditLog.entityId, gapId),
          eq(auditLog.action, 'discrepancy.escalated'),
          sql`${auditLog.after} ->> 'fromRole' = ${fromRole}`,
        ),
      )
      .orderBy(desc(auditLog.at))
      .limit(1);
    return r!.at;
  }

  const setCreatedAt = (gapKey: string, at: Date) =>
    ownerDb.update(discrepancies).set({ createdAt: at }).where(eq(discrepancies.id, gap[gapKey]!));

  async function createdAtOf(gapKey: string): Promise<Date> {
    const [r] = await ownerDb.select({ at: discrepancies.createdAt }).from(discrepancies).where(eq(discrepancies.id, gap[gapKey]!));
    return r!.at;
  }

  /** `invoices.holding` for every fixture invoice, as `role`, by invoice name. */
  async function holdingsAs(role: Role): Promise<Record<string, Holding | null>> {
    const entries = await callerOn(appDb, A, role).invoices.holding({ invoiceIds: Object.values(inv) });
    expect(entries.map((e) => invName(e.invoiceId)).sort()).toEqual(Object.keys(inv).sort());
    return Object.fromEntries(entries.map((e) => [invName(e.invoiceId), e.holding]));
  }

  /** The open gaps of an invoice as stored (open or escalated, without the ₪0 QTY_SHORT twin), read on the owner connection. */
  async function openRowsOf(invoiceId: string) {
    const rows = await ownerDb
      .select({
        id: discrepancies.id,
        routing: discrepancies.requiresRole,
        severity: discrepancies.severity,
        type: discrepancies.type,
        delta: discrepancies.deltaAmount,
      })
      .from(discrepancies)
      .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
      .where(
        and(
          eq(matchRuns.invoiceId, invoiceId),
          eq(discrepancies.restaurantId, A.restaurantId),
          inArray(discrepancies.resolutionStatus, ['open', 'escalated']),
        ),
      );
    return rows.filter((r) => !(r.type === 'QTY_SHORT' && (r.delta == null || Number(r.delta) === 0)));
  }

  beforeAll(async () => {
    ({ ownerDb, appDb } = await areaDbs());
    ({ A, B } = await seedTwo(ownerDb, 'IHO'));
    NOW = new Date();
    zone = await areaTimeZoneOf(ownerDb, A.restaurantId);

    // The seeded invoice: one open PRICE_HIGHER (warn, ₪100, the manager's).
    inv.seeded = A.invoiceId;
    runOf.seeded = A.matchRunId;
    gap.seeded = A.discrepancyId;

    // A blocking gap at the owner (older) and a warning of the manager's (newer): the acceptance case.
    await addInv('twoRoles');
    await addGapRow('twoRolesBlock', 'twoRoles', { type: 'QTY_OVER', severity: 'block', delta: '80.00', routing: 'owner', ruleId: RULE.severityBlock, createdAt: daysAgo(3) });
    await addGapRow('twoRolesWarn', 'twoRoles', { delta: '20.00', ruleId: RULE.fallback, createdAt: daysAgo(1) });
    // Two of the manager's: an older warning and a newer blocking gap.
    await addInv('ownBlockFirst');
    await addGapRow('obfWarn', 'ownBlockFirst', { delta: '15.00', createdAt: daysAgo(6) });
    await addGapRow('obfBlock', 'ownBlockFirst', { severity: 'block', delta: '25.00', createdAt: daysAgo(1) });
    // Two warnings of the manager's, 2 and 7 days old.
    await addInv('longestWait');
    await addGapRow('lwNew', 'longestWait', { delta: '11.00', createdAt: daysAgo(2) });
    await addGapRow('lwOld', 'longestWait', { delta: '13.00', createdAt: daysAgo(7) });
    // Two of the owner's: one created 10 days ago and passed on yesterday, one created 5 days ago.
    await addInv('waitBySince');
    await addGapRow('wbsPassed', 'waitBySince', { delta: '14.00', routing: 'owner', status: 'escalated', createdAt: daysAgo(10) });
    passedAt.wbsPassed = daysAgo(1);
    await escalationRow('wbsPassed', 'waitBySince', { at: passedAt.wbsPassed, by: 'manager' });
    await addGapRow('wbsOwn', 'waitBySince', { delta: '16.00', routing: 'owner', createdAt: daysAgo(5) });
    // A gap with no routed role.
    await addInv('unrouted');
    await addGapRow('unrouted', 'unrouted', { delta: '12.00', routing: null, createdAt: daysAgo(4) });
    // A blocking gap at the owner and an unrouted warning.
    await addInv('ownerAndUnrouted');
    await addGapRow('oauBlock', 'ownerAndUnrouted', { type: 'QTY_OVER', severity: 'block', delta: '22.00', routing: 'owner', createdAt: daysAgo(2) });
    await addGapRow('oauWarn', 'ownerAndUnrouted', { delta: '9.00', routing: null, createdAt: daysAgo(4) });
    // A possible duplicate (the bookkeeper's), its ₪ the invoice's total including VAT.
    await addInv('bookkeeperOnly');
    await addGapRow('dup', 'bookkeeperOnly', { type: 'DUPLICATE_INVOICE', severity: 'block', delta: '1170.00', routing: 'bookkeeper', ruleId: RULE.duplicate, createdAt: daysAgo(2) });
    // The owner's only.
    await addInv('ownerOnly');
    await addGapRow('ownerOnly', 'ownerOnly', { delta: '30.00', routing: 'owner', createdAt: daysAgo(3) });
    // An older blocking gap of the manager's and a newer warning of the owner's.
    await addInv('decideOwnFirst');
    await addGapRow('dofBlock', 'decideOwnFirst', { severity: 'block', delta: '40.00', createdAt: daysAgo(5) });
    await addGapRow('dofOwn', 'decideOwnFirst', { delta: '8.00', routing: 'owner', createdAt: daysAgo(1) });
    // A newer warning of the manager's and an older unrouted blocking gap.
    await addInv('managerOwnFirst');
    await addGapRow('mofOwn', 'managerOwnFirst', { delta: '6.00', createdAt: daysAgo(1) });
    await addGapRow('mofUnrouted', 'managerOwnFirst', { severity: 'block', delta: '19.00', routing: null, createdAt: daysAgo(3) });
    // An open info gap.
    await addInv('info');
    await addGapRow('info', 'info', { severity: 'info', delta: '3.00', createdAt: daysAgo(2) });
    // A blocking bill above the receipt (the owner's) beside the engine's ₪0 QTY_SHORT twin (the
    // manager's, older) and a QTY_SHORT with no Δ at all (older still): neither is a gap.
    await addInv('twin');
    await addGapRow('twinOver', 'twin', { type: 'QTY_OVER', severity: 'block', delta: '38.70', routing: 'owner', ruleId: RULE.severityBlock, createdAt: daysAgo(2) });
    await addGapRow('twinZero', 'twin', { type: 'QTY_SHORT', delta: '0.00', createdAt: daysAgo(5) });
    await addGapRow('twinNull', 'twin', { type: 'QTY_SHORT', delta: null, createdAt: daysAgo(6) });
    // Its only open row is the twin.
    await addInv('twinOnly');
    await addGapRow('onlyTwin', 'twinOnly', { type: 'QTY_SHORT', delta: '0.00', createdAt: daysAgo(3) });
    // A real short (a QTY_SHORT with a Δ) beside a newer price warning.
    await addInv('realShort');
    await addGapRow('short', 'realShort', { type: 'QTY_SHORT', delta: '12.00', createdAt: daysAgo(4) });
    await addGapRow('shortPrice', 'realShort', { delta: '5.00', createdAt: daysAgo(2) });
    // The per-invoice cap: ₪100 with VAT; open ₪60 and ₪30, ₪50 accepted by the manager, ₪7 waived by
    // the manager, ₪2 the engine closed by itself. The claimable ₪ of the open rows is ₪60 (₪60, then
    // ₪40 of the accepted ₪50, then nothing is left for the ₪30), never the ₪90 of a sum.
    await addInv('capped', { excl: '84.75', vat: '15.25', incl: '100.00' });
    await addGapRow('cap60', 'capped', { delta: '60.00', createdAt: daysAgo(3) });
    await addGapRow('cap30', 'capped', { delta: '30.00', createdAt: daysAgo(2) });
    await addGapRow('cap50', 'capped', { delta: '50.00', createdAt: daysAgo(4) });
    await addGapRow('capWaived', 'capped', { delta: '7.00', createdAt: daysAgo(4) });
    await addGapRow('capEngine', 'capped', { severity: 'info', delta: '2.00', status: 'accepted', ruleId: RULE.fallback, createdAt: daysAgo(4) });
    await deskCaller(A, 'manager').approvals.approve({ discrepancyId: gap.cap50! });
    await deskCaller(A, 'manager').approvals.reject({ discrepancyId: gap.capWaived!, reason: 'מחיר מוסכם', reasonCode: 'price_agreed' });
    // Two VAT bases: a price gap (before VAT) and a VAT mismatch (the VAT itself).
    await addInv('bases');
    await addGapRow('basesPrice', 'bases', { delta: '30.00', createdAt: daysAgo(3) });
    await addGapRow('basesVat', 'bases', { type: 'VAT_MISMATCH', delta: '17.00', createdAt: daysAgo(2) });

    // Pass-ons. The manager passes a gap on (approvals.escalate); it was created 3 calendar days before.
    await addInv('escalated');
    await addGapRow('esc', 'escalated', { delta: '45.00' });
    await deskCaller(A, 'manager').approvals.escalate({ discrepancyId: gap.esc! });
    passedAt.esc = await passOnAt(gap.esc!, 'manager');
    await setCreatedAt('esc', addCalendarDaysInTz(passedAt.esc, -3, zone));
    // Passed on by the manager at two instants whose day count depends on the restaurant's zone.
    await addInv('zoneCase');
    await addGapRow('zone', 'zoneCase', { delta: '21.00', routing: 'owner', status: 'escalated', createdAt: ZONE_CREATED });
    await escalationRow('zone', 'zoneCase', { at: ZONE_PASSED, by: 'manager' });
    passedAt.zone = ZONE_PASSED;
    // A pass-on carried through a re-match (the re-match's audit row, `after.carried`).
    await addInv('carried');
    await addGapRow('carried', 'carried', { delta: '17.00', routing: 'owner', status: 'escalated', createdAt: daysAgo(4) });
    await escalationRow('carried', 'carried', { at: daysAgo(2), by: 'manager', carried: true });
    // Escalated with no audit row at all.
    await addInv('noRow');
    await addGapRow('noRow', 'noRow', { delta: '18.00', routing: 'owner', status: 'escalated', createdAt: daysAgo(3) });
    // The manager passes it on, then the owner escalates it again.
    await addInv('reEscalated');
    await addGapRow('reEsc', 'reEscalated', { delta: '27.00' });
    await deskCaller(A, 'manager').approvals.escalate({ discrepancyId: gap.reEsc! });
    await deskCaller(A, 'owner').approvals.escalate({ discrepancyId: gap.reEsc! });
    passedAt.reEsc = await passOnAt(gap.reEsc!, 'manager');
    ownerReEscalatedAt = await passOnAt(gap.reEsc!, 'owner');
    await setCreatedAt('reEsc', addCalendarDaysInTz(passedAt.reEsc, -2, zone));
    // The manager passes it on and undoes it at once (approvals.reopen): open again, the manager's.
    await addInv('undone');
    await addGapRow('undone', 'undone', { delta: '23.00' });
    await deskCaller(A, 'manager').approvals.escalate({ discrepancyId: gap.undone! });
    await deskCaller(A, 'manager').approvals.reopen({ discrepancyId: gap.undone! });
    await setCreatedAt('undone', daysAgo(2));
    // The manager passes it on and undoes it; then the owner escalates it itself.
    await addInv('undoneThenOwner');
    await addGapRow('uto', 'undoneThenOwner', { delta: '24.00' });
    await deskCaller(A, 'manager').approvals.escalate({ discrepancyId: gap.uto! });
    undoneAt = await passOnAt(gap.uto!, 'manager');
    await deskCaller(A, 'manager').approvals.reopen({ discrepancyId: gap.uto! });
    await deskCaller(A, 'owner').approvals.escalate({ discrepancyId: gap.uto! });
    ownerEscalatedAt = await passOnAt(gap.uto!, 'owner');
    await setCreatedAt('uto', addCalendarDaysInTz(undoneAt, -4, zone));
    // The manager passes it on, undoes it, and passes it on again.
    await addInv('redone');
    await addGapRow('redo', 'redone', { delta: '26.00' });
    await deskCaller(A, 'manager').approvals.escalate({ discrepancyId: gap.redo! });
    firstPassAt = await passOnAt(gap.redo!, 'manager');
    await deskCaller(A, 'manager').approvals.reopen({ discrepancyId: gap.redo! });
    await deskCaller(A, 'manager').approvals.escalate({ discrepancyId: gap.redo! });
    passedAt.redo = await passOnAt(gap.redo!, 'manager');
    await setCreatedAt('redo', addCalendarDaysInTz(passedAt.redo, -2, zone));
    // The bookkeeper passes its duplicate on; it was created a calendar day before.
    await addInv('bkPassed');
    await addGapRow('bkEsc', 'bkPassed', { type: 'DUPLICATE_INVOICE', severity: 'block', delta: '1170.00', routing: 'bookkeeper', ruleId: RULE.duplicate });
    await deskCaller(A, 'bookkeeper').approvals.escalate({ discrepancyId: gap.bkEsc! });
    passedAt.bkEsc = await passOnAt(gap.bkEsc!, 'bookkeeper');
    await setCreatedAt('bkEsc', addCalendarDaysInTz(passedAt.bkEsc, -1, zone));

    // Reasons that carry numbers: a blocking 15% price rise (A's blockPricePercent is the default
    // 10%), and a gap the medium rule routed by its ₪ (₪100 before VAT, under the band's percent).
    await addInv('priceRise');
    await addGapRow('priceRise', 'priceRise', {
      severity: 'block',
      delta: '15.00',
      routing: 'owner',
      ruleId: RULE.severityBlock,
      expected: '10.0000',
      actual: '11.5000',
      tolerance: 'price: ±2% or ₪5',
      createdAt: daysAgo(2),
    });
    await addInv('medium', { excl: '8500.00', vat: '1530.00', incl: '10030.00', runTotal: '100.00', poId: A.poId });
    await addGapRow('medium', 'medium', { delta: '100.00', ruleId: RULE.medium, createdAt: daysAgo(2) });

    // B's own life goes on beside: its manager passes B's seeded gap on.
    await deskCaller(B, 'manager').approvals.escalate({ discrepancyId: B.discrepancyId });
  }, 240_000);
  afterAll(async () => {
    await resetDb(ownerDb);
  });

  // ── 1 · the leading gap, mine, decideGapId, canAct, the severities ──────────────────────────

  interface Want {
    lead: string;
    role: Role;
    routed: boolean;
    mine: boolean;
    decide: string | null;
    severity: GapSeverity;
    worst: GapSeverity;
    openCount: number;
  }
  /** An invoice with one open gap: every viewer leads with it; who may decide it is the contract's table. */
  const single = (g: string, routing: Role | null, severity: GapSeverity): Record<Role, Want> => {
    const base = { lead: g, role: routing ?? 'manager', routed: routing != null, severity, worst: severity, openCount: 1 } as const;
    return {
      owner: { ...base, mine: routing === 'owner', decide: g },
      manager: { ...base, mine: routing === 'manager', decide: routing === 'manager' || routing === null ? g : null },
      bookkeeper: { ...base, mine: routing === 'bookkeeper', decide: routing === 'bookkeeper' ? g : null },
    };
  };
  /** An invoice with two of the manager's warnings: the older one leads for everyone. */
  const managersPair = (older: string): Record<Role, Want> => ({
    owner: { lead: older, role: 'manager', routed: true, mine: false, decide: older, severity: 'warn', worst: 'warn', openCount: 2 },
    manager: { lead: older, role: 'manager', routed: true, mine: true, decide: older, severity: 'warn', worst: 'warn', openCount: 2 },
    bookkeeper: { lead: older, role: 'manager', routed: true, mine: false, decide: null, severity: 'warn', worst: 'warn', openCount: 2 },
  });

  const LEADING: Record<string, Record<Role, Want> | null> = {
    seeded: single('seeded', 'manager', 'warn'),
    // The viewer's own routing first, whatever the severity and the wait of the others.
    twoRoles: {
      owner: { lead: 'twoRolesBlock', role: 'owner', routed: true, mine: true, decide: 'twoRolesBlock', severity: 'block', worst: 'block', openCount: 2 },
      manager: { lead: 'twoRolesWarn', role: 'manager', routed: true, mine: true, decide: 'twoRolesWarn', severity: 'warn', worst: 'block', openCount: 2 },
      bookkeeper: { lead: 'twoRolesBlock', role: 'owner', routed: true, mine: false, decide: null, severity: 'block', worst: 'block', openCount: 2 },
    },
    // Blocking before warning (the blocking one is the newer).
    ownBlockFirst: {
      owner: { lead: 'obfBlock', role: 'manager', routed: true, mine: false, decide: 'obfBlock', severity: 'block', worst: 'block', openCount: 2 },
      manager: { lead: 'obfBlock', role: 'manager', routed: true, mine: true, decide: 'obfBlock', severity: 'block', worst: 'block', openCount: 2 },
      bookkeeper: { lead: 'obfBlock', role: 'manager', routed: true, mine: false, decide: null, severity: 'block', worst: 'block', openCount: 2 },
    },
    // Then the longest wait.
    longestWait: managersPair('lwOld'),
    // The wait at the owner starts at the pass-on: passed on yesterday waits less than created 5 days ago.
    waitBySince: {
      owner: { lead: 'wbsOwn', role: 'owner', routed: true, mine: true, decide: 'wbsOwn', severity: 'warn', worst: 'warn', openCount: 2 },
      manager: { lead: 'wbsOwn', role: 'owner', routed: true, mine: false, decide: null, severity: 'warn', worst: 'warn', openCount: 2 },
      bookkeeper: { lead: 'wbsOwn', role: 'owner', routed: true, mine: false, decide: null, severity: 'warn', worst: 'warn', openCount: 2 },
    },
    // No routed role: the manager's for the place, routed false, nobody's "mine".
    unrouted: single('unrouted', null, 'warn'),
    // The manager has no own gap: the owner's blocking gap leads, but the manager decides the unrouted one.
    ownerAndUnrouted: {
      owner: { lead: 'oauBlock', role: 'owner', routed: true, mine: true, decide: 'oauBlock', severity: 'block', worst: 'block', openCount: 2 },
      manager: { lead: 'oauBlock', role: 'owner', routed: true, mine: false, decide: 'oauWarn', severity: 'block', worst: 'block', openCount: 2 },
      bookkeeper: { lead: 'oauBlock', role: 'owner', routed: true, mine: false, decide: null, severity: 'block', worst: 'block', openCount: 2 },
    },
    bookkeeperOnly: single('dup', 'bookkeeper', 'block'),
    ownerOnly: single('ownerOnly', 'owner', 'warn'),
    // The owner decides its own warning first, not the manager's older blocking gap it may also decide.
    decideOwnFirst: {
      owner: { lead: 'dofOwn', role: 'owner', routed: true, mine: true, decide: 'dofOwn', severity: 'warn', worst: 'block', openCount: 2 },
      manager: { lead: 'dofBlock', role: 'manager', routed: true, mine: true, decide: 'dofBlock', severity: 'block', worst: 'block', openCount: 2 },
      bookkeeper: { lead: 'dofBlock', role: 'manager', routed: true, mine: false, decide: null, severity: 'block', worst: 'block', openCount: 2 },
    },
    // The manager's own warning comes before the unrouted blocking gap, which is nobody's own.
    managerOwnFirst: {
      owner: { lead: 'mofUnrouted', role: 'manager', routed: false, mine: false, decide: 'mofUnrouted', severity: 'block', worst: 'block', openCount: 2 },
      manager: { lead: 'mofOwn', role: 'manager', routed: true, mine: true, decide: 'mofOwn', severity: 'warn', worst: 'block', openCount: 2 },
      bookkeeper: { lead: 'mofUnrouted', role: 'manager', routed: false, mine: false, decide: null, severity: 'block', worst: 'block', openCount: 2 },
    },
    info: single('info', 'manager', 'info'),
    // The twin and the Δ-less QTY_SHORT (the manager's, older) neither lead nor count.
    twin: single('twinOver', 'owner', 'block'),
    twinOnly: null,
    realShort: managersPair('short'),
    capped: managersPair('cap60'),
    bases: managersPair('basesPrice'),
    escalated: single('esc', 'owner', 'warn'),
    zoneCase: single('zone', 'owner', 'warn'),
    carried: single('carried', 'owner', 'warn'),
    noRow: single('noRow', 'owner', 'warn'),
    reEscalated: single('reEsc', 'owner', 'warn'),
    undone: single('undone', 'manager', 'warn'),
    undoneThenOwner: single('uto', 'owner', 'warn'),
    redone: single('redo', 'owner', 'warn'),
    bkPassed: single('bkEsc', 'owner', 'block'),
    priceRise: single('priceRise', 'owner', 'block'),
    medium: single('medium', 'manager', 'warn'),
  };

  const project = (h: Holding | null | undefined) =>
    h == null
      ? null
      : {
          lead: gapName(h.leadingGapId),
          role: h.role,
          routed: h.routed,
          mine: h.mine,
          decide: gapName(h.decideGapId),
          severity: h.severity,
          worst: h.worstSeverity,
          openCount: h.openCount,
          canAct: h.canAct,
        };

  describe('1 · the leading gap, mine, decideGapId and canAct', () => {
    it('every fixture invoice, as each role: the leading gap and its role, routed, mine, decideGapId, canAct, its severity and the worst', async () => {
      expect(Object.keys(LEADING).sort()).toEqual(Object.keys(inv).sort());
      for (const role of ROLES) {
        const h = await holdingsAs(role);
        for (const [name, want] of Object.entries(LEADING)) {
          const w = want?.[role];
          expect(project(h[name]), `${role} · ${name}`).toEqual(w ? { ...w, canAct: w.decide !== null } : null);
        }
      }
    }, 120_000);

    it("the acceptance case: a manager on an invoice with a blocking gap at the owner and a warning of the manager's — mine, and decideGapId is the warning (invoices.holding, invoices.detail, invoices.list)", async () => {
      const c = callerOn(appDb, A, 'manager');
      const [entry] = await c.invoices.holding({ invoiceIds: [inv.twoRoles!] });
      const detail = await c.invoices.detail({ invoiceId: inv.twoRoles! });
      const row = (await c.invoices.list({})).rows.find((r) => r.id === inv.twoRoles);
      for (const [where, h] of [
        ['invoices.holding', entry?.holding],
        ['invoices.detail', detail.holding],
        ['invoices.list', row?.holding],
      ] as const) {
        expect(h, where).toMatchObject({
          role: 'manager',
          mine: true,
          canAct: true,
          decideGapId: gap.twoRolesWarn,
          leadingGapId: gap.twoRolesWarn,
          severity: 'warn',
          worstSeverity: 'block',
        });
      }
      // The bookkeeper reads the owner's blocking gap and may decide neither.
      const [bk] = await callerOn(appDb, A, 'bookkeeper').invoices.holding({ invoiceIds: [inv.twoRoles!] });
      expect(bk!.holding).toMatchObject({ role: 'owner', mine: false, canAct: false, decideGapId: null, leadingGapId: gap.twoRolesBlock });
    });

    it('every holding, every role, against the stored rows: canAct = (decideGapId ≠ null); decideGapId is a gap the viewer may decide (canActOn), own routing first, blocking first, null only when none is decidable; the leading gap is the target only when decidable; mine = routed to the viewer as stored', async () => {
      // The contract's table is canActOn's, for every role and routing.
      for (const role of ROLES) {
        for (const routing of [...ROLES, null] as const) {
          expect([role, routing, MAY_DECIDE[role].includes(routing ?? 'unrouted')]).toEqual([role, routing, canActOn(role, routing)]);
        }
      }
      let undecidableLeads = 0;
      for (const role of ROLES) {
        const holdings = await holdingsAs(role);
        for (const [name, id] of Object.entries(inv)) {
          const at = `${role} · ${name}`;
          const open = await openRowsOf(id);
          const h = holdings[name] ?? null;
          if (open.length === 0) {
            expect(h, at).toBeNull();
            continue;
          }
          expect(h, at).not.toBeNull();
          const byId = new Map(open.map((g) => [g.id, g]));
          const lead = byId.get(h!.leadingGapId);
          expect(lead, `${at}: the leading gap is one of its open gaps`).toBeDefined();
          const own = (g: { routing: UserRole | null }) => g.routing != null && g.routing === role;
          const may = (g: { routing: UserRole | null }) => MAY_DECIDE[role].includes(g.routing ?? 'unrouted');
          const rank = (g: { severity: GapSeverity }) => SEVERITY_RANK[g.severity];

          // The leading gap: own routing first, then blocking first.
          const leadPool = open.some(own) ? open.filter(own) : open;
          expect(leadPool.map((g) => g.id), `${at}: own first`).toContain(lead!.id);
          expect(rank(lead!), `${at}: blocking first`).toBe(Math.min(...leadPool.map(rank)));
          expect(h!.mine, `${at}: mine`).toBe(own(lead!));
          expect(h!.routed, `${at}: routed`).toBe(lead!.routing != null);
          expect(h!.role, `${at}: role`).toBe(lead!.routing === 'owner' || lead!.routing === 'bookkeeper' ? lead!.routing : 'manager');
          expect(h!.severity, `${at}: severity`).toBe(lead!.severity);
          expect(h!.worstSeverity, `${at}: worst`).toBe([...open].sort((a, b) => rank(a) - rank(b))[0]!.severity);
          expect(h!.openCount, `${at}: openCount`).toBe(open.length);

          // decideGapId follows canActOn.
          expect(h!.canAct, `${at}: canAct`).toBe(h!.decideGapId !== null);
          const decidable = open.filter(may);
          if (decidable.length === 0) {
            expect(h!.decideGapId, `${at}: none decidable`).toBeNull();
          } else {
            const d = byId.get(h!.decideGapId ?? '');
            expect(d && may(d), `${at}: decideGapId is decidable`).toBe(true);
            const decidePool = decidable.some(own) ? decidable.filter(own) : decidable;
            expect(decidePool.map((g) => g.id), `${at}: decide own first`).toContain(d!.id);
            expect(rank(d!), `${at}: decide blocking first`).toBe(Math.min(...decidePool.map(rank)));
          }
          if (!may(lead!)) {
            undecidableLeads += 1;
            expect(h!.decideGapId, `${at}: the leading gap is never the target unless decidable`).not.toBe(h!.leadingGapId);
          }
        }
      }
      // Premise: the fixture holds leading gaps the viewer may not decide.
      expect(undecidableLeads).toBeGreaterThan(5);
    }, 120_000);
  });

  // ── 2 · openCount and openAgorot: the desk's own rows and ₪ ────────────────────────────────

  /** The desk's own figures for one invoice, as `role`: `awaitingDecisionDetail` (scope 'all') under RLS. */
  async function deskOf(role: Role, invoiceId: string): Promise<{ count: number; agorot: AgorotByBasis }> {
    return withRestaurant(appDb, A.restaurantId, async (tx) => {
      await tx.execute(sql`select set_config('app.current_user_id', ${A.users[role]}, true)`);
      const { summary } = await awaitingDecisionDetail(
        tx,
        { session: { restaurantId: A.restaurantId, role } },
        { scope: 'all', filters: { invoiceIds: [invoiceId] } },
      );
      return {
        count: summary.count,
        agorot: {
          excl: Math.round((summary.ils?.excl ?? 0) * 100),
          incl: Math.round((summary.ils?.incl ?? 0) * 100),
          vat: Math.round((summary.ils?.vat ?? 0) * 100),
        },
      };
    });
  }

  describe('2 · openCount and openAgorot', () => {
    it('the ₪0 QTY_SHORT twin never counts (nor a QTY_SHORT with no Δ): it never leads, and an invoice whose only open row is the twin has no holding; a QTY_SHORT with a Δ counts', async () => {
      // Premise: the twin rows are open and older than the gap that leads.
      const stored = await ownerDb
        .select({ id: discrepancies.id, status: discrepancies.resolutionStatus })
        .from(discrepancies)
        .where(inArray(discrepancies.id, [gap.twinZero!, gap.twinNull!, gap.onlyTwin!]));
      expect(stored.map((r) => r.status)).toEqual(['open', 'open', 'open']);
      for (const role of ROLES) {
        const h = await holdingsAs(role);
        expect(h.twin, role).toMatchObject({ openCount: 1, leadingGapId: gap.twinOver });
        expect(h.twinOnly, role).toBeNull();
        expect(h.realShort, role).toMatchObject({ openCount: 2, leadingGapId: gap.short });
      }
      // The manager would lead with its own twin if it counted: it reads the owner's gap and decides nothing.
      const [m] = await callerOn(appDb, A, 'manager').invoices.holding({ invoiceIds: [inv.twin!] });
      expect(m!.holding).toMatchObject({ role: 'owner', mine: false, canAct: false, decideGapId: null });
      // The detail keeps its old openCount (it counts the twin) and its queueOpenCount does not.
      const d = await callerOn(appDb, A, 'owner').invoices.detail({ invoiceId: inv.twin! });
      expect(d.openCount).toBe(3);
      expect(d.queueOpenCount).toBe(1);
      expect(d.holding!.openCount).toBe(1);
      const dOnly = await callerOn(appDb, A, 'owner').invoices.detail({ invoiceId: inv.twinOnly! });
      expect(dOnly.holding).toBeNull();
      expect(dOnly.queueOpenCount).toBe(0);
    });

    it("queueSummary.invoices counts the restaurant's invoices that have a holding, with their total incl. VAT; its timeZone is the restaurant's; a filter narrows it", async () => {
      // Every invoice of A (the fixture's and seedTwo's own), its total, and whether any reader sees a holding.
      const all = await ownerDb
        .select({ id: invoices.id, total: invoices.totalInclVat })
        .from(invoices)
        .where(eq(invoices.restaurantId, A.restaurantId));
      const [rest] = await ownerDb.select({ tz: restaurants.timezone }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
      for (const role of ROLES) {
        const c = callerOn(appDb, A, role);
        const held = new Set<string>();
        for (let at = 0; at < all.length; at += HOLDING_MAX_IDS) {
          const entries = await c.invoices.holding({ invoiceIds: all.slice(at, at + HOLDING_MAX_IDS).map((r) => r.id) });
          for (const e of entries) if (e.holding) held.add(e.invoiceId);
        }
        const totalOf = (ids: ReadonlySet<string>) =>
          all.filter((r) => ids.has(r.id)).reduce((n, r) => n + Math.round(Number(r.total ?? 0) * 100), 0);
        const s = await c.approvals.queueSummary({});
        expect(s.invoices, role).toEqual({ count: held.size, totalInclVatAgorot: totalOf(held) });
        expect(s.timeZone, role).toBe(rest!.tz ?? DEFAULT_AREA_TIME_ZONE);
        // The desk's filters narrow it like the rest of the summary: one invoice, then a foreign id.
        const one = new Set([inv.capped!]);
        expect((await c.approvals.queueSummary({ invoiceIds: [inv.capped!] })).invoices, role).toEqual({ count: 1, totalInclVatAgorot: totalOf(one) });
        expect((await c.approvals.queueSummary({ invoiceIds: [B.invoiceId] })).invoices, role).toEqual({ count: 0, totalInclVatAgorot: 0 });
        // A severity filter and a type filter narrow it too: only the invoices with such an open row
        // of the desk's set (open or escalated, never the ₪0 twin).
        const filters = [
          { filter: { severities: ['block' as const] }, where: inArray(discrepancies.severity, ['block']) },
          { filter: { types: ['DUPLICATE_INVOICE' as const] }, where: inArray(discrepancies.type, ['DUPLICATE_INVOICE']) },
        ];
        for (const { filter, where } of filters) {
          const rows = await ownerDb
            .selectDistinct({ id: matchRuns.invoiceId })
            .from(discrepancies)
            .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
            .where(
              and(
                eq(discrepancies.restaurantId, A.restaurantId),
                inArray(discrepancies.resolutionStatus, ['open', 'escalated']),
                where,
                sql`NOT (${discrepancies.type} = 'QTY_SHORT' AND COALESCE(${discrepancies.deltaAmount}, 0) = 0)`,
              ),
            );
          const ids = new Set(rows.map((r) => r.id!));
          expect(ids.size, `${role} ${JSON.stringify(filter)}`).toBeGreaterThan(0);
          expect((await c.approvals.queueSummary(filter)).invoices, `${role} ${JSON.stringify(filter)}`).toEqual({
            count: ids.size,
            totalInclVatAgorot: totalOf(ids),
          });
        }
      }
      // Premise: the fixture holds invoices with and without an open gap.
      expect(all.length).toBeGreaterThan(5);
      // Its timeZone is the restaurant's own, not the default: B is moved to New York for one read.
      const [bRest] = await ownerDb.select({ tz: restaurants.timezone }).from(restaurants).where(eq(restaurants.id, B.restaurantId));
      try {
        await ownerDb.update(restaurants).set({ timezone: 'America/New_York' }).where(eq(restaurants.id, B.restaurantId));
        expect((await callerOn(appDb, B, 'owner').approvals.queueSummary({})).timeZone).toBe('America/New_York');
      } finally {
        await ownerDb.update(restaurants).set({ timezone: bRest!.tz }).where(eq(restaurants.id, B.restaurantId));
      }
    }, 120_000);

    it("openAgorot is the desk's own ₪ for the invoice by VAT basis (awaitingDecisionDetail, scope 'all': the letters' rule, capped per invoice), never a sum of its own; openCount is the desk's row count", async () => {
      for (const role of ROLES) {
        const h = await holdingsAs(role);
        for (const [name, id] of Object.entries(inv)) {
          const desk = await deskOf(role, id);
          const x = h[name];
          if (!x) {
            expect([role, name, desk.count]).toEqual([role, name, 0]);
            continue;
          }
          expect([role, name, x.openAgorot], 'openAgorot').toEqual([role, name, desk.agorot]);
          expect([role, name, x.openCount], 'openCount').toEqual([role, name, desk.count]);
        }
        // The cap binds, by the one allocator (G-14 Q3, lib/claims.ts): of the ₪100 cap the
        // decided claim (cap50) takes ₪50, the waiver (capWaived) holds its ₪7, and the undecided
        // rows get what is left, oldest first: ₪43 of cap60, ₪0 of cap30. Σ|Δ| of the open rows
        // would say ₪90.
        expect(h.capped!.openAgorot, `${role} capped`).toEqual({ excl: 4300, incl: 0, vat: 0 });
        expect(h.capped!.openCount, `${role} capped`).toBe(2);
        // The bases stay apart: a duplicate is incl. VAT, a VAT mismatch is the VAT itself.
        expect(h.bases!.openAgorot, `${role} bases`).toEqual({ excl: 3000, incl: 0, vat: 1700 });
        expect(h.bookkeeperOnly!.openAgorot, `${role} duplicate`).toEqual({ excl: 0, incl: 117000, vat: 0 });
      }
      // The same ₪ through the desk's own procedure: queueSummary's routings, summed, for the invoice.
      const c = callerOn(appDb, A, 'owner');
      const h = await holdingsAs('owner');
      for (const name of ['capped', 'bases', 'bookkeeperOnly', 'twoRoles', 'twin']) {
        const s = await c.approvals.queueSummary({ invoiceIds: [inv[name]!] });
        const sum = s.byRouting.reduce(
          (a, r) => ({ excl: a.excl + r.openAgorot.excl, incl: a.incl + r.openAgorot.incl, vat: a.vat + r.openAgorot.vat }),
          { excl: 0, incl: 0, vat: 0 },
        );
        expect([name, h[name]!.openAgorot]).toEqual([name, sum]);
        expect([name, h[name]!.openCount]).toEqual([name, s.byRouting.reduce((n, r) => n + r.count, 0)]);
      }
    }, 120_000);
  });

  // ── 3 · since and passedOn ───────────────────────────────────────────────────────────────

  describe('3 · since and passedOn', () => {
    it('since is the creation of the gap row when nothing was passed on (passedOn null)', async () => {
      for (const role of ROLES) {
        const h = await holdingsAs(role);
        for (const [name, g] of [
          ['seeded', 'seeded'],
          ['ownerOnly', 'ownerOnly'],
          ['longestWait', 'lwOld'],
          ['unrouted', 'unrouted'],
          ['twoRoles', role === 'manager' ? 'twoRolesWarn' : 'twoRolesBlock'],
        ] as const) {
          expect([role, name, h[name]!.since, h[name]!.passedOn]).toEqual([role, name, await createdAtOf(g), null]);
        }
      }
    });

    it("a pass-on by the manager (approvals.escalate): since is its audit row's at; passedOn = { byRole: 'manager', at, waitedDays from the gap row's creation, carried: false }", async () => {
      const at = passedAt.esc!;
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).escalated!;
        expect(h.leadingGapId).toBe(gap.esc);
        expect(h.role).toBe('owner');
        expect(h.since, role).toEqual(at);
        expect(h.passedOn, role).toEqual({ byRole: 'manager', at, waitedDays: 3, carried: false });
      }
    });

    it("waitedDays counts whole calendar days in restaurants.timezone: the same two instants are 2 days in Jerusalem and 3 in Los Angeles", async () => {
      expect(zone).toBe('Asia/Jerusalem'); // the schema's default zone, A's
      const c = callerOn(appDb, A, 'owner');
      const [il] = await c.invoices.holding({ invoiceIds: [inv.zoneCase!] });
      expect(il!.timeZone).toBe('Asia/Jerusalem');
      expect(il!.holding!.since).toEqual(ZONE_PASSED);
      expect(il!.holding!.passedOn).toEqual({ byRole: 'manager', at: ZONE_PASSED, waitedDays: 2, carried: false });
      await ownerDb.update(restaurants).set({ timezone: 'America/Los_Angeles' }).where(eq(restaurants.id, A.restaurantId));
      try {
        const [la] = await c.invoices.holding({ invoiceIds: [inv.zoneCase!] });
        expect(la!.timeZone).toBe('America/Los_Angeles');
        expect(la!.holding!.since).toEqual(ZONE_PASSED);
        expect(la!.holding!.passedOn).toEqual({ byRole: 'manager', at: ZONE_PASSED, waitedDays: 3, carried: false });
        // The desk row and the detail read the same zone.
        const desk = await c.approvals.myQueue({ scope: 'all', invoiceIds: [inv.zoneCase!] });
        expect(desk.find((r) => r.id === gap.zone)!.passedOn).toEqual(la!.holding!.passedOn);
        expect((await c.invoices.detail({ invoiceId: inv.zoneCase! })).holding).toEqual(la!.holding);
      } finally {
        await ownerDb.update(restaurants).set({ timezone: zone }).where(eq(restaurants.id, A.restaurantId));
      }
    });

    it('a pass-on carried through a re-match (after.carried): at null, waitedDays null, carried true, and since is the creation of the gap row', async () => {
      const created = await createdAtOf('carried');
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).carried!;
        expect(h.since, role).toEqual(created);
        expect(h.passedOn, role).toEqual({ byRole: 'manager', at: null, waitedDays: null, carried: true });
      }
    });

    it('an escalated gap with no audit row: byRole null, at null, waitedDays null, carried true; since is the creation of the gap row', async () => {
      const created = await createdAtOf('noRow');
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).noRow!;
        expect(h.since, role).toEqual(created);
        expect(h.passedOn, role).toEqual({ byRole: null, at: null, waitedDays: null, carried: true });
      }
    });

    it("an owner's own re-escalation after the manager's does not replace the manager's pass-on", async () => {
      const at = passedAt.reEsc!;
      // Premise: both rows exist, the owner's is the newer.
      expect(ownerReEscalatedAt.getTime()).toBeGreaterThan(at.getTime());
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).reEscalated!;
        expect(h.since, role).toEqual(at);
        expect(h.passedOn, role).toEqual({ byRole: 'manager', at, waitedDays: 2, carried: false });
      }
    });

    it('a pass-on that was undone (approvals.reopen: open again) gives no passedOn; since is the creation of the gap row; the routing is the manager\'s again', async () => {
      // Premise: the escalation's audit row stays (append-only), followed by the undo's.
      const trail = await ownerDb
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(eq(auditLog.entityId, gap.undone!))
        .orderBy(asc(auditLog.at), asc(auditLog.id));
      expect(trail.map((r) => r.action)).toEqual(['discrepancy.escalated', 'discrepancy.reopened']);
      const created = await createdAtOf('undone');
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).undone!;
        expect(h.passedOn, role).toBeNull();
        expect(h.since, role).toEqual(created);
        expect(h.role, role).toBe('manager');
        expect(h.mine, role).toBe(role === 'manager');
      }
    });

    it('a pass-on undone and passed on again: the newer pass-on', async () => {
      const at = passedAt.redo!;
      expect(at.getTime()).toBeGreaterThan(firstPassAt.getTime()); // premise: two pass-ons, the first undone
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).redone!;
        expect(h.since, role).toEqual(at);
        expect(h.passedOn, role).toEqual({ byRole: 'manager', at, waitedDays: 2, carried: false });
      }
    });

    it("a pass-on undone, then the gap escalated by the owner itself: the undone pass-on is none — passedOn never names it and since never starts at it", async () => {
      // Premise: the trail is the manager's pass-on, its undo, then the owner's own escalation.
      const trail = await ownerDb
        .select({ action: auditLog.action, by: sql<string | null>`coalesce(${auditLog.after} ->> 'fromRole', ${auditLog.after} ->> 'role')` })
        .from(auditLog)
        .where(eq(auditLog.entityId, gap.uto!))
        .orderBy(asc(auditLog.at), asc(auditLog.id));
      expect(trail).toEqual([
        { action: 'discrepancy.escalated', by: 'manager' },
        { action: 'discrepancy.reopened', by: 'manager' },
        { action: 'discrepancy.escalated', by: 'owner' },
      ]);
      expect(ownerEscalatedAt.getTime()).toBeGreaterThan(undoneAt.getTime());
      const created = await createdAtOf('uto');
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).undoneThenOwner!;
        expect(h.role, role).toBe('owner');
        // "A pass-on undone by approvals.reopen is none, although its append-only audit row stays" (PassedOn).
        expect(h.passedOn?.byRole ?? null, `${role}: passedOn names the undone pass-on`).not.toBe('manager');
        expect(h.passedOn?.at ?? null, `${role}: passedOn carries the undone pass-on's time`).not.toEqual(undoneAt);
        // The wait at the owner starts at the owner's own escalation or at the gap row's creation, never at the undone pass-on.
        expect([ownerEscalatedAt.getTime(), created.getTime()], `${role}: since`).toContain(h.since.getTime());
      }
    });

    it('a pass-on by the bookkeeper names the bookkeeper', async () => {
      const at = passedAt.bkEsc!;
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).bkPassed!;
        expect(h.role, role).toBe('owner');
        expect(h.since, role).toEqual(at);
        expect(h.passedOn, role).toEqual({ byRole: 'bookkeeper', at, waitedDays: 1, carried: false });
      }
    });

    it("the longest wait counts from the pass-on, and passedOn is the leading gap's own: the gap passed on yesterday waits less than the one created 5 days ago", async () => {
      const created = await createdAtOf('wbsOwn');
      // Premise: the gap passed on has the older row.
      expect((await createdAtOf('wbsPassed')).getTime()).toBeLessThan(created.getTime());
      for (const role of ROLES) {
        const h = (await holdingsAs(role)).waitBySince!;
        expect(gapName(h.leadingGapId), role).toBe('wbsOwn');
        expect(h.since, role).toEqual(created);
        expect(h.passedOn, role).toBeNull();
      }
      // The desk row of the other gap still carries its own pass-on.
      const desk = await callerOn(appDb, A, 'owner').approvals.myQueue({ scope: 'all', invoiceIds: [inv.waitBySince!] });
      expect(desk.find((r) => r.id === gap.wbsPassed)).toMatchObject({
        since: passedAt.wbsPassed,
        passedOn: { byRole: 'manager', at: passedAt.wbsPassed, waitedDays: 9, carried: false },
      });
    });
  });

  // ── 4 · one definition ───────────────────────────────────────────────────────────────────

  describe('4 · one definition', () => {
    it("for the same invoice and caller: the list row's, invoices.detail's and invoices.holding's holding are deep-equal; the desk row of the leading gap has the same role, since, reason and pass-on; queueOpenCount is the desk's row count", async () => {
      for (const role of ROLES) {
        const c = callerOn(appDb, A, role);
        const list = await c.invoices.list({});
        const rowOf = new Map(list.rows.map((r) => [r.id, r]));
        const entries = new Map((await c.invoices.holding({ invoiceIds: Object.values(inv) })).map((e) => [e.invoiceId, e]));
        for (const [name, id] of Object.entries(inv)) {
          const at = `${role} · ${name}`;
          const entry = entries.get(id);
          const row = rowOf.get(id);
          expect(entry, at).toBeDefined();
          expect(row, `${at}: on this month's list`).toBeDefined();
          const detail = await c.invoices.detail({ invoiceId: id });
          expect(row!.holding, `${at}: the list row`).toEqual(entry!.holding);
          expect(detail.holding, `${at}: the detail`).toEqual(entry!.holding);
          const desk = await c.approvals.myQueue({ scope: 'all', invoiceIds: [id] });
          expect(detail.queueOpenCount, `${at}: queueOpenCount`).toBe(desk.length);
          const h = entry!.holding;
          if (!h) {
            expect(desk, `${at}: no desk row`).toHaveLength(0);
            continue;
          }
          expect(h.openCount, `${at}: openCount`).toBe(desk.length);
          const lead = desk.find((r) => r.id === h.leadingGapId);
          expect(lead, `${at}: the leading gap is a desk row`).toBeDefined();
          expect(
            { routing: lead!.routing, since: lead!.since, reason: lead!.reason, passedOn: lead!.passedOn },
            `${at}: the desk row of the leading gap`,
          ).toEqual({ routing: h.role, since: h.since, reason: h.reason, passedOn: h.passedOn });
        }
      }
    }, 240_000);

    it("the reasons are the routing rule's, with a number only where it is provably the routing one: A's own blockPricePercent and ₪ band", async () => {
      for (const role of ROLES) {
        const h = await holdingsAs(role);
        expect(h.priceRise!.reason, role).toEqual({ ruleId: RULE.severityBlock, kind: 'price_rise', blockPricePercent: DEFAULT_PERCENT, bandAgorot: null });
        expect(h.medium!.reason, role).toEqual({ ruleId: RULE.medium, kind: 'medium', blockPricePercent: null, bandAgorot: DEFAULT_BAND });
        expect(h.twin!.reason, role).toEqual({ ruleId: RULE.severityBlock, kind: 'billed_over_received', blockPricePercent: null, bandAgorot: null });
        expect(h.bookkeeperOnly!.reason, role).toEqual({ ruleId: RULE.duplicate, kind: 'duplicate', blockPricePercent: null, bandAgorot: null });
        expect(h.seeded!.reason, role).toEqual({ ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null });
      }
      expect((await holdingsAs('manager')).twoRoles!.reason).toEqual({ ruleId: RULE.fallback, kind: 'fallback', blockPricePercent: null, bandAgorot: null });
    });
  });

  // ── 5 · tenant scope ─────────────────────────────────────────────────────────────────────

  describe('5 · tenant scope', () => {
    /** Everything A's three roles read of the area: holdings, list rows, desk rows. */
    async function viewOfA() {
      const out: Record<string, unknown> = {};
      for (const role of ROLES) {
        const c = callerOn(appDb, A, role);
        const entries = await c.invoices.holding({ invoiceIds: Object.values(inv) });
        const list = await c.invoices.list({});
        const desk = await c.approvals.myQueue({ scope: 'all', limit: 100 });
        out[role] = {
          entries,
          list: list.rows.map((r) => ({ id: r.id, holding: r.holding, place: r.place, lastDecision: r.lastDecision })),
          open: list.open,
          desk: desk.map((r) => ({ id: r.id, routing: r.routing, since: r.since, reason: r.reason, passedOn: r.passedOn, claimAgorot: r.claimAgorot })),
        };
      }
      return out;
    }

    it("B's gaps (also on A's run, also on a B run pointing at A's invoice), B's audit rows on A's gap ids, B's settings and B's zone never change A's holding, list rows or desk rows", async () => {
      const before = await viewOfA();
      const [bRest] = await ownerDb
        .select({ settings: restaurants.settings, timezone: restaurants.timezone })
        .from(restaurants)
        .where(eq(restaurants.id, B.restaurantId));
      const hostileGaps: string[] = [];
      const hostileAudit: string[] = [];
      let bRunId: string | null = null;
      try {
        // A B row on A's run: older, blocking, the bookkeeper's — it would lead for A's bookkeeper.
        const [onARun] = await ownerDb
          .insert(discrepancies)
          .values({
            restaurantId: B.restaurantId,
            matchRunId: runOf.twoRoles!,
            type: 'DUPLICATE_INVOICE',
            severity: 'block',
            deltaAmount: '999.00',
            requiresRole: 'bookkeeper',
            resolutionStatus: 'open',
            createdAt: daysAgo(30),
          })
          .returning();
        hostileGaps.push(onARun!.id);
        // A B run pointing at A's invoice, with an open blocking row of the manager's.
        const [bRun] = await ownerDb
          .insert(matchRuns)
          .values({ restaurantId: B.restaurantId, invoiceId: inv.ownerOnly!, overallStatus: 'major', totalDiscrepancyAmount: '500.00' })
          .returning();
        bRunId = bRun!.id;
        const [onBRun] = await ownerDb
          .insert(discrepancies)
          .values({
            restaurantId: B.restaurantId,
            matchRunId: bRun!.id,
            type: 'QTY_OVER',
            severity: 'block',
            deltaAmount: '500.00',
            requiresRole: 'manager',
            resolutionStatus: 'open',
            createdAt: daysAgo(30),
          })
          .returning();
        hostileGaps.push(onBRun!.id);
        // B audit rows naming A's gap ids: newer pass-ons by another role, one uncarrying a carried one.
        const passOn = (entityId: string, fromRole: Role, extra: Record<string, unknown> = {}) => ({
          restaurantId: B.restaurantId,
          userId: B.users[fromRole],
          action: 'discrepancy.escalated',
          entityType: 'discrepancy',
          entityId,
          before: { status: 'open', requiresRole: fromRole, note: null },
          after: { status: 'escalated', note: null, fromRole, escalatedBy: B.users[fromRole], decision: 'escalated', amountAgorot: 0, channel: 'desk', ...extra },
          at: new Date(),
        });
        const rows = await ownerDb
          .insert(auditLog)
          .values([
            passOn(gap.esc!, 'bookkeeper'),
            passOn(gap.noRow!, 'manager'),
            passOn(gap.carried!, 'bookkeeper', { carried: false }),
            passOn(gap.reEsc!, 'bookkeeper'),
            passOn(gap.wbsOwn!, 'manager'),
          ])
          .returning({ id: auditLog.id });
        hostileAudit.push(...rows.map((r) => r.id));
        // B's settings and zone: a 50% price percent, another ₪ band, another calendar.
        await ownerDb
          .update(restaurants)
          .set({
            timezone: 'Pacific/Kiritimati',
            settings: { tolerances: { blockPricePercent: 0.5 }, approvalThresholds: { cumulativeMediumAmountMin: 500, cumulativeLargeAmount: 1000 } },
          })
          .where(eq(restaurants.id, B.restaurantId));
        // Premise: the rows are there, and live (B's desk reads its own row on its own run).
        expect(await ownerDb.select({ id: discrepancies.id }).from(discrepancies).where(inArray(discrepancies.id, hostileGaps))).toHaveLength(2);
        const bDesk = await callerOn(appDb, B, 'owner').approvals.myQueue({ scope: 'all', limit: 100 });
        expect(bDesk.map((r) => r.id)).toContain(onBRun!.id);

        expect(await viewOfA()).toEqual(before);
      } finally {
        if (hostileGaps.length) await ownerDb.delete(discrepancies).where(inArray(discrepancies.id, hostileGaps));
        if (bRunId) await ownerDb.delete(matchRuns).where(eq(matchRuns.id, bRunId));
        if (hostileAudit.length) await ownerDb.delete(auditLog).where(inArray(auditLog.id, hostileAudit));
        await ownerDb
          .update(restaurants)
          .set({ settings: bRest!.settings, timezone: bRest!.timezone })
          .where(eq(restaurants.id, B.restaurantId));
      }
    }, 240_000);

    it("B's caller gets no entry for A's invoices, and A's none for B's", async () => {
      expect(await callerOn(appDb, B, 'owner').invoices.holding({ invoiceIds: Object.values(inv) })).toEqual([]);
      expect(await callerOn(appDb, A, 'owner').invoices.holding({ invoiceIds: [B.invoiceId] })).toEqual([]);
    });

    it("G-09: an included page of the caller's answers holding null and lastDecision null, with no page question; a foreign id beside it stays absent", async () => {
      // A carrier and a page "checked together" into it: the page has no match run of its own.
      const base = {
        restaurantId: A.restaurantId,
        supplierId: A.supplierId,
        invoiceDate: restaurantTodayAt(12, { now: NOW }),
        totalExclVat: '100.00',
        vatAmount: '18.00',
        totalInclVat: '118.00',
        source: 'photo' as const,
        createdBy: A.ownerUserId,
      };
      const [carrier] = await ownerDb.insert(invoices).values({ ...base, invoiceNumber: 'HLD-carrier', status: 'matched' }).returning({ id: invoices.id });
      const [page] = await ownerDb
        .insert(invoices)
        .values({ ...base, invoiceNumber: 'HLD-page', status: 'parsed', ocrPayload: { raw: { paidWith: { invoiceId: carrier!.id } } } as never })
        .returning({ id: invoices.id });
      try {
        for (const role of ROLES) {
          const c = callerOn(appDb, A, role);
          expect(await c.invoices.holding({ invoiceIds: [page!.id, B.invoiceId] }), role).toEqual([
            { invoiceId: page!.id, holding: null, lastDecision: null, consolidated: false, timeZone: expect.any(String), pageQuestionOpen: false },
          ]);
          const d = await c.invoices.detail({ invoiceId: page!.id });
          expect([d.state, d.holding, d.lastDecision, d.queueOpenCount, d.pageQuestionOpen], role).toEqual(['included', null, null, 0, false]);
        }
      } finally {
        await ownerDb.delete(invoices).where(inArray(invoices.id, [page!.id, carrier!.id]));
      }
    });
  });
});

// ── 6 · the lab demo (read-only), as the precedent reads it (invoice-state.test.ts) ─────────

const LAB = process.env.LAB_DATABASE_URL;
/** The lab's DEMO_TODAY, as the precedent passes it. */
const LAB_NOW = new Date('2026-10-25T12:00:00+03:00');

describe.skipIf(!LAB)('lab demo (read-only): the four open invoices of the main restaurant, on 25.10.2026', () => {
  it('exactly four invoices have a holding (ST-24108, MF-24108, HK-24108, SH-24121), each with its role, severity, reason, days and open count, nothing passed on, for each role', async () => {
    const db = createDb(LAB!);
    const [main] = await db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(and(eq(restaurants.name, 'כפר הזיתים'), eq(restaurants.businessId, '514778123')))
      .orderBy(asc(restaurants.createdAt))
      .limit(1);
    expect(main, 'the main demo restaurant').toBeDefined();
    const rid = main!.id;
    const all = await db.select({ id: invoices.id, number: invoices.invoiceNumber }).from(invoices).where(eq(invoices.restaurantId, rid));
    const numberOf = new Map(all.map((r) => [r.id, r.number ?? r.id]));
    const timeZone = await areaTimeZoneOf(db, rid);
    expect(timeZone).toBe('Asia/Jerusalem');

    const BAND = { min: 5000, max: 30000 };
    const WANT: Record<string, { role: Role; severity: GapSeverity; kind: string; blockPricePercent: number | null; bandAgorot: { min: number; max: number } | null; days: number }> = {
      'ST-24108': { role: 'owner', severity: 'block', kind: 'price_rise', blockPricePercent: 0.1, bandAgorot: null, days: 4 },
      'MF-24108': { role: 'manager', severity: 'warn', kind: 'medium', blockPricePercent: null, bandAgorot: BAND, days: 5 },
      // HK-24108's run total (₪100) is inside (₪50, ₪300] with only before-VAT gaps: the band is proven too.
      'HK-24108': { role: 'manager', severity: 'warn', kind: 'medium', blockPricePercent: null, bandAgorot: BAND, days: 6 },
      'SH-24121': { role: 'owner', severity: 'block', kind: 'billed_over_received', blockPricePercent: null, bandAgorot: null, days: 10 },
    };

    for (const role of ROLES) {
      const holdings = await holdingsFor(db, { restaurantId: rid, role }, all.map((r) => r.id));
      const byNumber = new Map([...holdings].map(([id, h]) => [numberOf.get(id)!, { id, h }]));
      expect([...byNumber.keys()].sort(), role).toEqual(Object.keys(WANT).sort());
      for (const [number, want] of Object.entries(WANT)) {
        const at = `${role} · ${number}`;
        const { id, h } = byNumber.get(number)!;
        expect(
          {
            role: h.role,
            routed: h.routed,
            severity: h.severity,
            worstSeverity: h.worstSeverity,
            kind: h.reason.kind,
            blockPricePercent: h.reason.blockPricePercent,
            bandAgorot: h.reason.bandAgorot,
            days: daysBetweenIn(h.since, LAB_NOW, timeZone),
            openCount: h.openCount,
            passedOn: h.passedOn,
          },
          at,
        ).toEqual({ role: want.role, routed: true, severity: want.severity, worstSeverity: want.severity, kind: want.kind, blockPricePercent: want.blockPricePercent, bandAgorot: want.bandAgorot, days: want.days, openCount: 1, passedOn: null });
        // mine: routed to the viewer; canAct and decideGapId: canActOn (one open gap each).
        expect(h.mine, at).toBe(want.role === role);
        expect(h.canAct, at).toBe(MAY_DECIDE[role].includes(want.role));
        expect(h.decideGapId, at).toBe(h.canAct ? h.leadingGapId : null);
        // The leading gap as stored: its rule and its creation (nothing was passed on).
        const [lead] = await db
          .select({ ruleId: discrepancies.ruleId, createdAt: discrepancies.createdAt, type: discrepancies.type })
          .from(discrepancies)
          .where(and(eq(discrepancies.id, h.leadingGapId), eq(discrepancies.restaurantId, rid)));
        expect(h.reason.ruleId, at).toBe(lead!.ruleId);
        expect(h.since, at).toEqual(lead!.createdAt);
        if (number === 'SH-24121') expect(lead!.type, at).toBe('QTY_OVER');
        // openAgorot is the desk's own ₪ for the invoice.
        const { summary } = await awaitingDecisionDetail(db, { session: { restaurantId: rid, role } }, { scope: 'all', filters: { invoiceIds: [id] } });
        expect(h.openAgorot, at).toEqual({
          excl: Math.round((summary.ils?.excl ?? 0) * 100),
          incl: Math.round((summary.ils?.incl ?? 0) * 100),
          vat: Math.round((summary.ils?.vat ?? 0) * 100),
        });
        expect(summary.count, at).toBe(1);
      }
    }
    // SH-24121's twin is there and open: the open count of 1 excludes it.
    const sh = all.find((r) => r.number === 'SH-24121')!;
    const twins = await db
      .select({ id: discrepancies.id })
      .from(discrepancies)
      .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
      .where(
        and(
          eq(matchRuns.invoiceId, sh.id),
          eq(discrepancies.restaurantId, rid),
          eq(discrepancies.type, 'QTY_SHORT'),
          eq(discrepancies.deltaAmount, '0'),
          inArray(discrepancies.resolutionStatus, ['open', 'escalated']),
        ),
      );
    expect(twins).toHaveLength(1);
  }, 120_000);
});
