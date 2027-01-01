import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  discrepancies,
  eq,
  inArray,
  ingestChannels,
  ingestDocuments,
  ingestMessages,
  invoiceLines,
  invoices,
  matchRuns,
  recoveryClaims,
  restaurants,
  sql,
  suppliers,
  withRestaurant,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { vatBasisOf } from '../lib/claims';
import {
  DECIDED_MAX_ROWS,
  loadDecided,
  periodBounds,
  type DecidedFilters,
  type DecidedList,
  type DecidedPeriod,
} from '../invoices/history';
import { routedRoleOf } from '../invoices/holders';
import type { DecisionRecord, GapReason } from '../invoices/holding';
import { resetDb } from './fixtures';
import { addGap, addInvoice, seedDesk, type Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, deepKeys, IDENTITY_KEY, seedTwo } from './invoice-area.fixtures';

/**
 * INV-00 slice 6 · `approvals.decided`: the gaps a person decided in a period of the
 * restaurant's own calendar ("הוחלט היום"), every member's (not role-scoped; `byYou` marks the
 * caller's), never the system's close or the ₪0 twin, an undone decision leaving it; each row
 * with the queue row's keys and the decision; the head's count and ₪ by VAT basis. Decisions
 * are driven through the desk's own procedures on the RLS app role. The midnight cases call
 * `loadDecided` with a fixed `now` on the app role under the tenant's GUCs, after stamping the
 * decisions' `resolved_at` to fixed instants (no procedure writes a past time); their literal
 * bounds were checked against the IANA data independently. Declared in `coverage/IA-04.ts`.
 */
const TAG = 'AD';
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;
/** A third restaurant, on New York's calendar (EST, UTC−5 in January). */
let C: Desk;
const NY = 'America/New_York';

function deskCaller(T: Desk, role: UserRole) {
  const ctx: AppContext = { db: appDb, adminDb: ownerDb, session: { userId: T.users[role], restaurantId: T.restaurantId, role } };
  return appRouter.createCaller(ctx);
}

const decidedOf = (T: Desk, role: UserRole, input: Parameters<ReturnType<typeof callerOn>['approvals']['decided']>[0]) =>
  callerOn(appDb, T, role).approvals.decided(input);

/** `loadDecided` with a fixed `now`, on the RLS app role under the tenant's GUCs (as memberProcedure sets them). */
function decidedAt(T: Desk, period: DecidedPeriod, now: Date, filters?: DecidedFilters): Promise<DecidedList> {
  return withRestaurant(appDb, T.restaurantId, async (tx) => {
    await tx.execute(sql`select set_config('app.current_user_id', ${T.users.owner}, true)`);
    return loadDecided(tx, { restaurantId: T.restaurantId, userId: T.users.owner }, { period, now, filters });
  });
}

const ids = (l: DecidedList) => l.rows.map((r) => r.id);
const sorted = (xs: readonly string[]) => [...xs].sort();

/** A matched invoice of `supplierId` with one match run. */
async function addInvoiceOf(T: Desk, n: string, supplierId: string, totalInclVat: string) {
  const [inv] = await ownerDb
    .insert(invoices)
    .values({
      restaurantId: T.restaurantId,
      supplierId,
      invoiceNumber: `${TAG}-${n}`,
      invoiceDate: new Date('2026-10-20T00:00:00Z'),
      totalExclVat: (Number(totalInclVat) / 1.17).toFixed(2),
      vatAmount: (Number(totalInclVat) - Number(totalInclVat) / 1.17).toFixed(2),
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

async function stampResolvedAt(gapId: string, at: Date): Promise<void> {
  await ownerDb.update(discrepancies).set({ resolvedAt: at }).where(eq(discrepancies.id, gapId));
}

async function setRule(gapId: string, ruleId: string): Promise<void> {
  await ownerDb.update(discrepancies).set({ ruleId }).where(eq(discrepancies.id, gapId));
}

/** A's second supplier. */
let s2: string;
let inv1: { invoiceId: string; matchRunId: string };
let inv2: { invoiceId: string; matchRunId: string };
let inv3: { invoiceId: string; matchRunId: string };
let inv4: { invoiceId: string; matchRunId: string };
let line1: string;
/** A's gaps by what happens to them (see beforeAll). */
const d = {} as Record<
  | 'mgrCredit'
  | 'ownerWaive'
  | 'ownerInPlace'
  | 'reviewed'
  | 'unroutedWaive'
  | 'passedThenDecided'
  | 'dupHeld'
  | 'vat'
  | 'notDup'
  | 'twin'
  | 'twinNull'
  | 'systemClosed'
  | 'open'
  | 'escalatedOpen'
  | 'undone',
  string
>;
/** Decisions stamped at fixed instants (A on Jerusalem's calendar, C on New York's), and C's decision of now (`nyNow`). */
const x = {} as Record<'lastSecondWed' | 'midnightThu' | 'sundayStart' | 'saturdayEnd' | 'nyAfternoon' | 'nyLastSecond' | 'nyNow', string>;
/** The owner's queue rows before any decision (the evidence and the reason the desk showed). */
let queueBefore: Map<string, Awaited<ReturnType<ReturnType<typeof callerOn>['approvals']['myQueue']>>[number]>;
let beforeUndo: DecidedList;
let afterUndo: DecidedList;

/** The decisions of today, newest first, with what each must read. */
const TODAY = [
  'notDup',
  'vat',
  'dupHeld',
  'passedThenDecided',
  'unroutedWaive',
  'reviewed',
  'ownerInPlace',
  'ownerWaive',
  'mgrCredit',
] as const;

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
  ({ A, B } = await seedTwo(ownerDb, TAG));
  C = await seedDesk(ownerDb, `${TAG}C`);
  await ownerDb.update(restaurants).set({ timezone: NY }).where(eq(restaurants.id, C.restaurantId));

  const [sup] = await ownerDb.insert(suppliers).values({ restaurantId: A.restaurantId, name: `ספק שני ${TAG}` }).returning();
  s2 = sup!.id;

  // inv1 (supplier 1, ₪11,700): the line, the order line and the receipt line of the base fixture behind d.mgrCredit.
  inv1 = await addInvoiceOf(A, '1', A.supplierId, '11700.00');
  const [l] = await ownerDb
    .insert(invoiceLines)
    .values({ invoiceId: inv1.invoiceId, productId: A.productId, rawDescription: `עגבניות ${TAG}`, qtyBilled: '10', unit: 'kg', unitPriceBilled: '10.00', lineTotal: '100.00' })
    .returning();
  line1 = l!.id;
  const [credit] = await ownerDb
    .insert(discrepancies)
    .values({
      restaurantId: A.restaurantId,
      matchRunId: inv1.matchRunId,
      type: 'PRICE_HIGHER',
      severity: 'warn',
      deltaAmount: '100.00',
      expectedValue: '8.5000',
      actualValue: '10.0000',
      requiresRole: 'manager',
      ruleId: 'cumulative-medium',
      productId: A.productId,
      poLineId: A.poLineId,
      grLineId: A.grLineId,
      invoiceLineId: line1,
      resolutionStatus: 'open',
    })
    .returning();
  d.mgrCredit = credit!.id;
  d.ownerWaive = await addGap(ownerDb, A, inv1.matchRunId, { deltaAmount: '40.00', type: 'QTY_OVER', severity: 'block', requiresRole: 'owner' });
  await setRule(d.ownerWaive, 'severity-block');
  d.ownerInPlace = await addGap(ownerDb, A, inv1.matchRunId, { deltaAmount: '30.00', requiresRole: 'manager' });
  await setRule(d.ownerInPlace, 'fallback');
  d.reviewed = await addGap(ownerDb, A, inv1.matchRunId, { deltaAmount: '12.00', type: 'MISSING_ON_INVOICE', requiresRole: 'manager' });
  d.unroutedWaive = await addGap(ownerDb, A, inv1.matchRunId, { deltaAmount: '8.00', type: 'QTY_OVER', requiresRole: null });
  d.passedThenDecided = await addGap(ownerDb, A, inv1.matchRunId, { deltaAmount: '10.00', requiresRole: 'manager' });
  d.twin = await addGap(ownerDb, A, inv1.matchRunId, { deltaAmount: '0', type: 'QTY_SHORT', requiresRole: 'manager' });
  // A QTY_SHORT with no Δ is the twin too (the SQL filter drops it; `isZeroTwin` mirrors that).
  const [twinNull] = await ownerDb
    .insert(discrepancies)
    .values({ restaurantId: A.restaurantId, matchRunId: inv1.matchRunId, type: 'QTY_SHORT', severity: 'warn', deltaAmount: null, requiresRole: 'manager', resolutionStatus: 'open' })
    .returning();
  d.twinNull = twinNull!.id;
  // The engine's own close: accepted at insertion, no routing, no decision time.
  const [sys] = await ownerDb
    .insert(discrepancies)
    .values({ restaurantId: A.restaurantId, matchRunId: inv1.matchRunId, type: 'PRICE_LOWER', severity: 'info', deltaAmount: '-5.00', requiresRole: null, ruleId: 'minor-info', resolutionStatus: 'accepted' })
    .returning();
  d.systemClosed = sys!.id;
  d.open = await addGap(ownerDb, A, inv1.matchRunId, { deltaAmount: '5.00', requiresRole: 'manager' });
  d.escalatedOpen = await addGap(ownerDb, A, inv1.matchRunId, { deltaAmount: '6.00', requiresRole: 'manager' });

  // inv2 · inv3 · inv4 (supplier 2, ₪1,170 each): a duplicate held, a VAT mismatch, a duplicate that is not one.
  inv2 = await addInvoiceOf(A, '2', s2, '1170.00');
  d.dupHeld = await addGap(ownerDb, A, inv2.matchRunId, { deltaAmount: '1170.00', type: 'DUPLICATE_INVOICE', requiresRole: 'bookkeeper' });
  await setRule(d.dupHeld, 'duplicate-invoice');
  inv3 = await addInvoiceOf(A, '3', s2, '1170.00');
  d.vat = await addGap(ownerDb, A, inv3.matchRunId, { deltaAmount: '17.00', type: 'VAT_MISMATCH', requiresRole: 'manager' });
  await setRule(d.vat, 'fallback');
  inv4 = await addInvoiceOf(A, '4', s2, '1170.00');
  d.notDup = await addGap(ownerDb, A, inv4.matchRunId, { deltaAmount: '1170.00', type: 'DUPLICATE_INVOICE', requiresRole: 'bookkeeper' });
  await setRule(d.notDup, 'duplicate-invoice');

  const undoInv = await addInvoice(ownerDb, A, `${TAG}-undo`);
  d.undone = await addGap(ownerDb, A, undoInv.matchRunId, { deltaAmount: '20.00', requiresRole: 'manager' });

  const fixedInv = await addInvoice(ownerDb, A, `${TAG}-fixed`);
  x.lastSecondWed = await addGap(ownerDb, A, fixedInv.matchRunId, { deltaAmount: '1.00', requiresRole: 'manager' });
  x.midnightThu = await addGap(ownerDb, A, fixedInv.matchRunId, { deltaAmount: '2.00', requiresRole: 'manager' });
  x.sundayStart = await addGap(ownerDb, A, fixedInv.matchRunId, { deltaAmount: '3.00', requiresRole: 'manager' });
  x.saturdayEnd = await addGap(ownerDb, A, fixedInv.matchRunId, { deltaAmount: '4.00', requiresRole: 'manager' });
  const nyInv = await addInvoice(ownerDb, C, `${TAG}-ny`);
  x.nyAfternoon = await addGap(ownerDb, C, nyInv.matchRunId, { deltaAmount: '1.00', requiresRole: 'manager' });
  x.nyLastSecond = await addGap(ownerDb, C, nyInv.matchRunId, { deltaAmount: '2.00', requiresRole: 'manager' });
  x.nyNow = await addGap(ownerDb, C, nyInv.matchRunId, { deltaAmount: '3.00', requiresRole: 'manager' });

  const queue = await callerOn(appDb, A, 'owner').approvals.myQueue({ scope: 'all', limit: 100 });
  queueBefore = new Map(queue.map((r) => [r.id, r]));

  // The decisions, in this order (each its own transaction).
  const own = deskCaller(A, 'owner');
  const mgr = deskCaller(A, 'manager');
  const bk = deskCaller(A, 'bookkeeper');
  await mgr.approvals.approve({ discrepancyId: d.mgrCredit });
  await own.approvals.reject({ discrepancyId: d.ownerWaive, reason: 'התקבל בפועל', reasonCode: 'received_actual' });
  await own.approvals.approve({ discrepancyId: d.ownerInPlace });
  await mgr.approvals.reject({ discrepancyId: d.reviewed, reason: 'נבדק', reasonCode: 'reviewed' });
  await mgr.approvals.reject({ discrepancyId: d.unroutedWaive, reason: 'זוכה בחשבונית אחרת', reasonCode: 'credited_elsewhere' });
  await mgr.approvals.escalate({ discrepancyId: d.passedThenDecided });
  await own.approvals.approve({ discrepancyId: d.passedThenDecided });
  await bk.approvals.approve({ discrepancyId: d.dupHeld });
  await own.approvals.approve({ discrepancyId: d.vat });
  await own.approvals.reject({ discrepancyId: d.notDup, reason: 'לא כפולה', reasonCode: 'not_duplicate' });
  // A person deciding the ₪0 twin (the desk never shows it, the procedure allows it).
  await mgr.approvals.approve({ discrepancyId: d.twin });
  await mgr.approvals.approve({ discrepancyId: d.twinNull });
  await mgr.approvals.escalate({ discrepancyId: d.escalatedOpen });
  // Decided, then undone by the same person inside the undo window.
  await mgr.approvals.approve({ discrepancyId: d.undone });
  beforeUndo = await decidedOf(A, 'owner', { period: 'today' });
  await mgr.approvals.reopen({ discrepancyId: d.undone });
  afterUndo = await decidedOf(A, 'owner', { period: 'today' });

  // The fixed-time decisions: decided through the desk, then their decision time stamped.
  for (const id of [x.lastSecondWed, x.midnightThu, x.sundayStart, x.saturdayEnd]) await mgr.approvals.approve({ discrepancyId: id });
  await stampResolvedAt(x.lastSecondWed, new Date('2026-01-14T21:59:59.999Z')); // Wed 14.1 23:59:59.999 IST
  await stampResolvedAt(x.midnightThu, new Date('2026-01-14T22:00:00.000Z')); // Thu 15.1 00:00 IST
  await stampResolvedAt(x.sundayStart, new Date('2026-01-10T22:00:00.000Z')); // Sun 11.1 00:00 IST
  await stampResolvedAt(x.saturdayEnd, new Date('2026-01-10T21:59:59.999Z')); // Sat 10.1 23:59:59.999 IST
  const nyMgr = deskCaller(C, 'manager');
  for (const id of [x.nyAfternoon, x.nyLastSecond]) await nyMgr.approvals.approve({ discrepancyId: id });
  await stampResolvedAt(x.nyAfternoon, new Date('2026-01-14T21:30:00.000Z')); // Wed 14.1 16:30 EST = 23:30 IST
  await stampResolvedAt(x.nyLastSecond, new Date('2026-01-15T04:59:59.999Z')); // Wed 14.1 23:59:59.999 EST = Thu 06:59 IST
  await deskCaller(C, 'owner').approvals.approve({ discrepancyId: x.nyNow });

  // B decides too, today: none of it is A's.
  await deskCaller(B, 'manager').approvals.approve({ discrepancyId: B.discrepancyId });
});

afterAll(async () => {
  await resetDb(ownerDb);
});

describe('approvals.decided · a person\'s decisions of the period', () => {
  it('returns { rows, count, amountAgorot }: today\'s decisions, newest first', async () => {
    const out = await decidedOf(A, 'owner', { period: 'today' });
    expect(Object.keys(out).sort()).toEqual(['amountAgorot', 'count', 'rows']);
    expect(ids(out)).toEqual(TODAY.map((k) => d[k]));
    expect(out.count).toBe(TODAY.length);
    const ats = out.rows.map((r) => r.decision.at.getTime());
    for (let i = 1; i < ats.length; i++) expect(ats[i - 1]!).toBeGreaterThanOrEqual(ats[i]!);
  });

  it('count and amountAgorot: Σ decision.amountAgorot by VAT basis, integer agorot', async () => {
    const out = await decidedOf(A, 'owner', { period: 'today' });
    const sum = { excl: 0, incl: 0, vat: 0 };
    for (const r of out.rows) sum[r.decision.basis] += r.decision.amountAgorot;
    expect(out.amountAgorot).toEqual(sum);
    // excl: ₪100 + ₪40 (waived, the claimable ₪ seen) + ₪30 + ₪0 (reviewed) + ₪8 (waived) + ₪10 · incl: two duplicates of ₪1,170 · vat: ₪17.
    expect(out.amountAgorot).toEqual({ excl: 18_800, incl: 234_000, vat: 1_700 });
    for (const v of Object.values(out.amountAgorot)) expect(Number.isInteger(v)).toBe(true);
    expect(out.count).toBe(out.rows.length);
  });

  it('each decision: the result, the role, in whose place, the reason code, the ₪ and byYou', async () => {
    const out = await decidedOf(A, 'manager', { period: 'today' });
    const byId = new Map(out.rows.map((r) => [r.id, r.decision]));
    const expected: Record<(typeof TODAY)[number], Omit<DecisionRecord, 'gapId' | 'at'>> = {
      mgrCredit: { result: 'credit', role: 'manager', inPlaceOf: null, amountAgorot: 10_000, basis: 'excl', reasonCode: null, reasonText: null, byYou: true },
      ownerWaive: { result: 'as_billed', role: 'owner', inPlaceOf: null, amountAgorot: 4_000, basis: 'excl', reasonCode: 'received_actual', reasonText: null, byYou: false },
      ownerInPlace: { result: 'credit', role: 'owner', inPlaceOf: 'manager', amountAgorot: 3_000, basis: 'excl', reasonCode: null, reasonText: null, byYou: false },
      reviewed: { result: 'reviewed', role: 'manager', inPlaceOf: null, amountAgorot: 0, basis: 'excl', reasonCode: 'reviewed', reasonText: null, byYou: true },
      // No routing: nobody's place was taken.
      unroutedWaive: { result: 'as_billed', role: 'manager', inPlaceOf: null, amountAgorot: 800, basis: 'excl', reasonCode: 'credited_elsewhere', reasonText: null, byYou: true },
      // Passed on by the manager, decided by the owner: the owner's own routing then.
      passedThenDecided: { result: 'credit', role: 'owner', inPlaceOf: null, amountAgorot: 1_000, basis: 'excl', reasonCode: null, reasonText: null, byYou: false },
      dupHeld: { result: 'duplicate_held', role: 'bookkeeper', inPlaceOf: null, amountAgorot: 117_000, basis: 'incl', reasonCode: null, reasonText: null, byYou: false },
      vat: { result: 'credit', role: 'owner', inPlaceOf: 'manager', amountAgorot: 1_700, basis: 'vat', reasonCode: null, reasonText: null, byYou: false },
      notDup: { result: 'not_duplicate', role: 'owner', inPlaceOf: 'bookkeeper', amountAgorot: 117_000, basis: 'incl', reasonCode: 'not_duplicate', reasonText: null, byYou: false },
    };
    for (const k of TODAY) {
      const [row] = await ownerDb.select({ at: discrepancies.resolvedAt }).from(discrepancies).where(eq(discrepancies.id, d[k]));
      expect(byId.get(d[k]), k).toEqual({ gapId: d[k], at: row!.at, ...expected[k] });
    }
  });

  it('a decision appears in its period by the restaurant\'s calendar (the real clock: today and the week hold today\'s, yesterday none)', async () => {
    const today = await decidedOf(A, 'owner', { period: 'today' });
    const week = await decidedOf(A, 'owner', { period: 'week' });
    const yesterday = await decidedOf(A, 'owner', { period: 'yesterday' });
    expect(sorted(ids(today))).toEqual(sorted(TODAY.map((k) => d[k])));
    for (const id of ids(today)) expect(ids(week)).toContain(id);
    for (const id of ids(today)) expect(ids(yesterday)).not.toContain(id);
    // New York's restaurant: its decision of now is in its today.
    expect(ids(await decidedOf(C, 'owner', { period: 'today' }))).toEqual([x.nyNow]);
  });

  it('"today" turns at midnight in the restaurant\'s zone (Asia/Jerusalem): 23:59:59.999 is Wednesday, 00:00 is Thursday', async () => {
    const fixed = [x.lastSecondWed, x.midnightThu, x.sundayStart, x.saturdayEnd];
    const of = (l: DecidedList) => ids(l).filter((id) => fixed.includes(id));
    const lastSecond = new Date('2026-01-14T21:59:59.999Z');
    const midnight = new Date('2026-01-14T22:00:00.000Z');
    expect(of(await decidedAt(A, 'today', lastSecond))).toEqual([x.lastSecondWed]);
    expect(of(await decidedAt(A, 'today', midnight))).toEqual([x.midnightThu]);
    expect(of(await decidedAt(A, 'yesterday', midnight))).toEqual([x.lastSecondWed]);
    expect(of(await decidedAt(A, 'yesterday', lastSecond))).toEqual([]);
  });

  it('the week starts on Sunday 00:00 in the restaurant\'s zone and runs to the end of today', async () => {
    const fixed = [x.lastSecondWed, x.midnightThu, x.sundayStart, x.saturdayEnd];
    const of = (l: DecidedList) => sorted(ids(l).filter((id) => fixed.includes(id)));
    // Thursday 15.1: Sunday 11.1 00:00 → Friday 16.1 00:00.
    expect(of(await decidedAt(A, 'week', new Date('2026-01-14T22:00:00.000Z')))).toEqual(sorted([x.lastSecondWed, x.midnightThu, x.sundayStart]));
    // On the Sunday itself the week is that day; Saturday 23:59:59.999 belongs to the week before.
    expect(of(await decidedAt(A, 'week', new Date('2026-01-11T10:00:00.000Z')))).toEqual([x.sundayStart]);
    expect(of(await decidedAt(A, 'yesterday', new Date('2026-01-11T10:00:00.000Z')))).toEqual([x.saturdayEnd]);
    // Saturday 10.1 is the last day of the week of Sunday 4.1.
    expect(of(await decidedAt(A, 'week', new Date('2026-01-10T12:00:00.000Z')))).toEqual([x.saturdayEnd]);
  });

  it('a restaurant whose zone is not Asia/Jerusalem counts its own day (New York, UTC−5 in January)', async () => {
    const fixed = [x.nyAfternoon, x.nyLastSecond];
    const of = (l: DecidedList) => sorted(ids(l).filter((id) => fixed.includes(id)));
    // 22:30Z is Wednesday 17:30 in New York (Thursday 00:30 in Jerusalem): both are New York's today.
    const evening = new Date('2026-01-14T22:30:00.000Z');
    expect(of(await decidedAt(C, 'today', evening))).toEqual(sorted(fixed));
    expect(of(await decidedAt(C, 'yesterday', evening))).toEqual([]);
    // New York's midnight, not Jerusalem's, turns the day.
    expect(of(await decidedAt(C, 'today', new Date('2026-01-15T04:59:59.999Z')))).toEqual(sorted(fixed));
    expect(of(await decidedAt(C, 'today', new Date('2026-01-15T05:00:00.000Z')))).toEqual([]);
    expect(of(await decidedAt(C, 'yesterday', new Date('2026-01-15T05:00:00.000Z')))).toEqual(sorted(fixed));
    expect(of(await decidedAt(C, 'week', new Date('2026-01-15T05:00:00.000Z')))).toEqual(sorted(fixed));
  });

  it('an undone decision leaves the list (and its ₪ leave the head)', async () => {
    expect(ids(beforeUndo)).toContain(d.undone);
    expect(ids(afterUndo)).not.toContain(d.undone);
    expect(ids(afterUndo)).toEqual(ids(beforeUndo).filter((id) => id !== d.undone));
    expect(afterUndo.count).toBe(beforeUndo.count - 1);
    expect(beforeUndo.amountAgorot.excl - afterUndo.amountAgorot.excl).toBe(2_000);
    for (const period of ['today', 'yesterday', 'week'] as const) {
      expect(ids(await decidedOf(A, 'owner', { period }))).not.toContain(d.undone);
    }
  });

  it('the system\'s own close and the ₪0 twin never enter it (even a twin a person decided)', async () => {
    const rows = await ownerDb
      .select({ id: discrepancies.id, status: discrepancies.resolutionStatus, resolvedAt: discrepancies.resolvedAt })
      .from(discrepancies)
      .where(inArray(discrepancies.id, [d.twin, d.twinNull, d.systemClosed]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    // The fixture: both twins carry a person's decision; the system's close has no decision time.
    expect(byId.get(d.twin)).toMatchObject({ status: 'accepted', resolvedAt: expect.any(Date) });
    expect(byId.get(d.twinNull)).toMatchObject({ status: 'accepted', resolvedAt: expect.any(Date) });
    expect(byId.get(d.systemClosed)).toMatchObject({ status: 'accepted', resolvedAt: null });
    for (const period of ['today', 'yesterday', 'week'] as const) {
      const out = await decidedOf(A, 'owner', { period });
      for (const id of [d.twin, d.twinNull, d.systemClosed, d.open, d.escalatedOpen]) expect(ids(out)).not.toContain(id);
    }
  });

  it('every finance role sees every member\'s decisions (not role-scoped); byYou marks only the caller\'s', async () => {
    const mine: Record<'owner' | 'manager' | 'bookkeeper', Array<(typeof TODAY)[number]>> = {
      owner: ['notDup', 'vat', 'passedThenDecided', 'ownerInPlace', 'ownerWaive'],
      manager: ['unroutedWaive', 'reviewed', 'mgrCredit'],
      bookkeeper: ['dupHeld'],
    };
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      const out = await decidedOf(A, role, { period: 'today' });
      expect(ids(out), role).toEqual(TODAY.map((k) => d[k]));
      expect(out.rows.filter((r) => r.decision.byYou).map((r) => r.id), role).toEqual(mine[role].map((k) => d[k]));
    }
  });

  it('the desk\'s filters narrow it (types, severities, supplierIds, invoiceIds), with the head\'s count and ₪; an empty list filters nothing', async () => {
    const q = (f: Omit<Parameters<typeof decidedOf>[2], 'period'>) => decidedOf(A, 'owner', { period: 'today', ...f });
    const pick = (...ks: Array<(typeof TODAY)[number]>) => TODAY.filter((k) => ks.includes(k)).map((k) => d[k]);

    const priceOnly = await q({ types: ['PRICE_HIGHER'] });
    expect(ids(priceOnly)).toEqual(pick('mgrCredit', 'ownerInPlace', 'passedThenDecided'));
    expect(priceOnly.count).toBe(3);
    expect(priceOnly.amountAgorot).toEqual({ excl: 14_000, incl: 0, vat: 0 });
    expect(ids(await q({ types: ['DUPLICATE_INVOICE', 'VAT_MISMATCH'] }))).toEqual(pick('dupHeld', 'vat', 'notDup'));

    const blocking = await q({ severities: ['block'] });
    expect(ids(blocking)).toEqual(pick('ownerWaive'));
    expect(blocking.amountAgorot).toEqual({ excl: 4_000, incl: 0, vat: 0 });

    const second = await q({ supplierIds: [s2] });
    expect(ids(second)).toEqual(pick('dupHeld', 'vat', 'notDup'));
    expect(second).toMatchObject({ count: 3, amountAgorot: { excl: 0, incl: 234_000, vat: 1_700 } });
    expect(ids(await q({ supplierIds: [A.supplierId] }))).toEqual(pick('mgrCredit', 'ownerWaive', 'ownerInPlace', 'reviewed', 'unroutedWaive', 'passedThenDecided'));

    expect(ids(await q({ invoiceIds: [inv3.invoiceId] }))).toEqual(pick('vat'));
    expect(ids(await q({ invoiceIds: [inv1.invoiceId, inv2.invoiceId] }))).toEqual(
      pick('mgrCredit', 'ownerWaive', 'ownerInPlace', 'reviewed', 'unroutedWaive', 'passedThenDecided', 'dupHeld'),
    );
    expect(ids(await q({ supplierIds: [A.supplierId], severities: ['warn'] }))).toEqual(
      pick('mgrCredit', 'ownerInPlace', 'reviewed', 'unroutedWaive', 'passedThenDecided'),
    );

    // Another restaurant's supplier or invoice matches nothing (B decided today too).
    for (const f of [{ supplierIds: [B.supplierId] }, { invoiceIds: [B.invoiceId] }]) {
      expect(await q(f)).toEqual({ rows: [], count: 0, amountAgorot: { excl: 0, incl: 0, vat: 0 } });
    }
    // An empty filter list filters nothing.
    const all = await q({});
    expect(await q({ types: [], severities: [], supplierIds: [], invoiceIds: [] })).toEqual(all);
    expect(ids(all)).toEqual(TODAY.map((k) => d[k]));
  });

  it('each row has the queue row\'s keys and evidence (canAct false, passedOn null, since = creation), claimable only for a credit or a held duplicate', async () => {
    const out = await decidedOf(A, 'owner', { period: 'today' });
    // `claimed` is the leak ledger's live claim, as on the queue row (claimsByRow): a claim born with
    // a credit decision (W2-04 §5.8) is one; a written-off claim with nothing credited is not.
    const claimRows = await ownerDb
      .select({ gapId: recoveryClaims.discrepancyId, status: recoveryClaims.status, credited: recoveryClaims.creditedAgorot })
      .from(recoveryClaims)
      .where(inArray(recoveryClaims.discrepancyId, out.rows.map((r) => r.id)));
    const live = new Set(
      claimRows.filter((c) => c.gapId != null && !(c.status === 'written_off' && Number(c.credited) === 0)).map((c) => c.gapId!),
    );
    // Premise: the fixture holds decided rows with a live claim and rows without one.
    expect(live.has(d.vat)).toBe(true);
    expect(out.rows.some((r) => !live.has(r.id))).toBe(true);
    // The keys that follow the gap's state rather than its evidence (`claimed`: a live claim now).
    const STATE = new Set(['resolutionStatus', 'message', 'requiredRole', 'waitingOn', 'routing', 'canAct', 'claimable', 'claimAgorot', 'claimed']);
    // Not carried by this new read: the stored Hebrew rule text (`reason` carries the rule).
    const NOT_CARRIED = new Set(['ruleName']);
    for (const r of out.rows) {
      const q = queueBefore.get(r.id);
      expect(q, r.id).toBeDefined();
      const rowKeys = new Set(Object.keys(r));
      for (const k of Object.keys(q!)) expect(rowKeys.has(k), `decided row lacks the queue key ${k}`).toBe(true);
      for (const k of Object.keys(q!)) {
        if (STATE.has(k) || NOT_CARRIED.has(k)) continue;
        expect((r as unknown as Record<string, unknown>)[k], `${k} of ${r.id}`).toEqual((q as unknown as Record<string, unknown>)[k]);
      }
      const claimed = r.decision.result === 'credit' || r.decision.result === 'duplicate_held';
      expect(r).toMatchObject({
        canAct: false,
        passedOn: null,
        waitingOn: r.requiredRole ?? 'unrouted',
        // Every role has a person in this restaurant: whose a gap is = the role it is routed to.
        routing: routedRoleOf(r.requiredRole),
        since: r.createdAt,
        claimBasis: vatBasisOf(r.type),
        claimable: claimed && r.decision.amountAgorot > 0,
        claimAgorot: claimed ? r.decision.amountAgorot : 0,
        claimed: live.has(r.id),
        // No page of these invoices waits in the inbox (yet: see below).
        pageQuestion: false,
        ruleName: null,
      });
    }
    const byId = new Map(out.rows.map((r) => [r.id, r]));
    // A gap with no routing waits on 'unrouted' and reads as the manager's.
    expect(byId.get(d.unroutedWaive)).toMatchObject({ requiredRole: null, waitingOn: 'unrouted', routing: 'manager', claimable: false, claimAgorot: 0 });
    // An escalated-then-decided gap reads the owner's routing now, and no pass-on.
    expect(byId.get(d.passedThenDecided)).toMatchObject({ requiredRole: 'owner', waitingOn: 'owner', routing: 'owner', passedOn: null });
    expect(byId.get(d.ownerWaive)).toMatchObject({ claimable: false, claimAgorot: 0, resolutionStatus: 'rejected' });
    expect(byId.get(d.dupHeld)).toMatchObject({ claimable: true, claimAgorot: 117_000, claimBasis: 'incl' });
    expect(byId.get(d.vat)).toMatchObject({ claimable: true, claimAgorot: 1_700, claimBasis: 'vat' });
    // The facts a decided row adds to the queue row's: the invoice's date, the billed line, the ordered price.
    const [invRow] = await ownerDb.select({ invoiceDate: invoices.invoiceDate }).from(invoices).where(eq(invoices.id, inv1.invoiceId));
    expect(byId.get(d.mgrCredit)).toMatchObject({
      invoiceId: inv1.invoiceId,
      invoiceDate: invRow!.invoiceDate,
      invoiceLineId: line1,
      unitPriceBilled: '10.0000',
      lineTotal: '100.00',
      qtyBilled: '10.000',
      qtyOrdered: '10.000',
      unitPriceExpected: '8.5000',
      qtyReceived: '5.000',
      poId: A.poId,
      productName: expect.any(String),
    });

    // A live claim written off with nothing credited is no longer live: `claimed` turns off for
    // that row alone, and the decision's own facts and the head do not move.
    const [claim] = await ownerDb
      .select({ id: recoveryClaims.id, status: recoveryClaims.status })
      .from(recoveryClaims)
      .where(eq(recoveryClaims.discrepancyId, d.vat));
    await ownerDb.update(recoveryClaims).set({ status: 'written_off' }).where(eq(recoveryClaims.id, claim!.id));
    try {
      const written = await decidedOf(A, 'owner', { period: 'today' });
      expect(written.rows.filter((r) => r.claimed).map((r) => r.id).sort()).toEqual([...live].filter((id) => id !== d.vat).sort());
      expect({ ...written.rows.find((r) => r.id === d.vat)!, claimed: true }).toEqual(byId.get(d.vat));
      expect({ count: written.count, amountAgorot: written.amountAgorot }).toEqual({ count: out.count, amountAgorot: out.amountAgorot });
    } finally {
      await ownerDb.update(recoveryClaims).set({ status: claim!.status }).where(eq(recoveryClaims.id, claim!.id));
    }

    // `pageQuestion` reads the inbox now, as the queue row does: a page of inv3 waiting for a person
    // turns it on for that invoice's decided row alone.
    const [channel] = await ownerDb
      .insert(ingestChannels)
      .values({ restaurantId: A.restaurantId, kind: 'whatsapp', tokenHash: 'approvals-decided-page', tokenHint: 'dc' })
      .returning({ id: ingestChannels.id });
    const [message] = await ownerDb
      .insert(ingestMessages)
      .values({
        restaurantId: A.restaurantId,
        channelId: channel!.id,
        kind: 'whatsapp',
        provider: 'stub',
        providerMessageId: 'approvals-decided-page-1',
        sender: '+972500000002',
        senderAllowed: true,
        status: 'accepted',
      })
      .returning({ id: ingestMessages.id });
    const [doc] = await ownerDb
      .insert(ingestDocuments)
      .values({ restaurantId: A.restaurantId, messageId: message!.id, invoiceId: inv3.invoiceId, status: 'registered', error: 'page_other_invoice' })
      .returning({ id: ingestDocuments.id });
    try {
      const paged = await decidedOf(A, 'owner', { period: 'today' });
      expect(paged.rows.filter((r) => r.pageQuestion).map((r) => r.id)).toEqual([d.vat]);
      expect({ ...paged.rows.find((r) => r.id === d.vat)!, pageQuestion: false }).toEqual(byId.get(d.vat));
    } finally {
      await ownerDb.delete(ingestDocuments).where(eq(ingestDocuments.id, doc!.id));
      await ownerDb.delete(ingestMessages).where(eq(ingestMessages.id, message!.id));
      await ownerDb.delete(ingestChannels).where(eq(ingestChannels.id, channel!.id));
    }
  });

  it('reason: the rule that first routed the gap (the queue row\'s reason, one definition)', async () => {
    const out = await decidedOf(A, 'owner', { period: 'today' });
    const reasons = new Map<string, GapReason>(out.rows.map((r) => [r.id, r.reason]));
    for (const r of out.rows) expect(reasons.get(r.id)).toEqual(queueBefore.get(r.id)!.reason);
    expect(reasons.get(d.ownerWaive)).toEqual({ ruleId: 'severity-block', kind: 'billed_over_received', blockPricePercent: null, bandAgorot: null });
    expect(reasons.get(d.dupHeld)).toEqual({ ruleId: 'duplicate-invoice', kind: 'duplicate', blockPricePercent: null, bandAgorot: null });
    expect(reasons.get(d.ownerInPlace)).toEqual({ ruleId: 'fallback', kind: 'fallback', blockPricePercent: null, bandAgorot: null });
  });

  it('roles only: a deep scan finds no userId, name or e-mail key', async () => {
    for (const period of ['today', 'yesterday', 'week'] as const) {
      const out = await decidedOf(A, 'owner', { period });
      expect([...deepKeys(out)].filter((k) => IDENTITY_KEY.test(k))).toEqual([]);
      const text = JSON.stringify(out);
      for (const userId of Object.values(A.users)) expect(text).not.toContain(userId);
    }
  });

  it('receiver and chef: FORBIDDEN', async () => {
    for (const role of ['receiver', 'chef'] as const) {
      await expect(decidedOf(A, role, { period: 'today' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });
});

describe('the decision record of a bulk waive (approvals.decideMany)', () => {
  it('a reason code with no typed words has no reasonText (the code is never shown as the person\'s words)', async () => {
    // New York's restaurant, Monday 10.3.2025, so none of it meets the other cases.
    const inv = await addInvoice(ownerDb, C, `${TAG}-bulk`);
    const codeOnly = await addGap(ownerDb, C, inv.matchRunId, { deltaAmount: '3.00', requiresRole: 'manager' });
    const otherOnly = await addGap(ownerDb, C, inv.matchRunId, { deltaAmount: '4.00', requiresRole: 'manager' });
    const otherTyped = await addGap(ownerDb, C, inv.matchRunId, { deltaAmount: '5.00', requiresRole: 'manager' });
    const mgr = deskCaller(C, 'manager');
    const waive = (discrepancyId: string, f: { reasonCode: 'price_agreed' | 'other'; reason?: string }, key: string) =>
      mgr.approvals.decideMany({ items: [{ discrepancyId, expectedStatus: 'open' }], decision: 'rejected', clientMutationId: `${TAG}-${key}-bulk`, ...f });
    await waive(codeOnly, { reasonCode: 'price_agreed' }, 'code');
    await waive(otherOnly, { reasonCode: 'other' }, 'other');
    await waive(otherTyped, { reasonCode: 'other', reason: 'הספק זיכה בטלפון' }, 'typed');
    for (const id of [codeOnly, otherOnly, otherTyped]) await stampResolvedAt(id, new Date('2025-03-10T15:00:00.000Z'));
    const out = await decidedAt(C, 'today', new Date('2025-03-10T16:00:00.000Z'));
    const byId = new Map(out.rows.map((r) => [r.id, r.decision]));
    expect(byId.get(codeOnly)).toMatchObject({ result: 'as_billed', role: 'manager', reasonCode: 'price_agreed', reasonText: null });
    expect(byId.get(otherTyped)).toMatchObject({ result: 'as_billed', role: 'manager', reasonCode: 'other', reasonText: 'הספק זיכה בטלפון' });
    // "אחר" with nothing typed: the bulk path stores the code itself as `reason`; it is not words a person typed.
    expect(byId.get(otherOnly)).toMatchObject({ result: 'as_billed', role: 'manager', reasonCode: 'other', reasonText: null });
  });
});

describe('the row cap · the head counts every decision of the period, its ₪ too', () => {
  it('past DECIDED_MAX_ROWS decisions: rows is cut, count and amountAgorot are not (the screen never sums rows)', async () => {
    // New York's restaurant, Tuesday 10.6.2025 (EDT, UTC−4): DECIDED_MAX_ROWS + 1 decisions of ₪1 each.
    const inv = await addInvoice(ownerDb, C, `${TAG}-cap`, { totalInclVat: '99999.00' });
    const n = DECIDED_MAX_ROWS + 1;
    await ownerDb.insert(discrepancies).values(
      Array.from({ length: n }, (_, i) => ({
        restaurantId: C.restaurantId,
        matchRunId: inv.matchRunId,
        type: 'PRICE_HIGHER' as const,
        severity: 'warn' as const,
        deltaAmount: '1.00',
        requiresRole: 'manager' as const,
        resolutionStatus: 'accepted' as const,
        resolvedAt: new Date(Date.parse('2025-06-10T15:00:00.000Z') + i * 1000),
        resolvedBy: C.users.manager,
      })),
    );
    const out = await decidedAt(C, 'today', new Date('2025-06-10T20:00:00.000Z'));
    expect(out.rows).toHaveLength(DECIDED_MAX_ROWS);
    expect(out.count).toBe(n);
    // The head's ₪ is the period's, as its count is: every decision, not only the rows returned.
    expect(out.amountAgorot).toEqual({ excl: n * 100, incl: 0, vat: 0 });
  });
});

describe('periodBounds · the [from, to) of a period on the restaurant\'s calendar (pure)', () => {
  const bounds = (period: DecidedPeriod, now: string, tz = 'Asia/Jerusalem') => {
    const b = periodBounds(period, new Date(now), tz);
    return [b.from.toISOString(), b.to.toISOString()];
  };

  it('today, yesterday and the week (Sunday to the end of today), Jerusalem in winter (UTC+2)', () => {
    // Wednesday 14.1.2026 12:00 IST.
    expect(bounds('today', '2026-01-14T10:00:00.000Z')).toEqual(['2026-01-13T22:00:00.000Z', '2026-01-14T22:00:00.000Z']);
    expect(bounds('yesterday', '2026-01-14T10:00:00.000Z')).toEqual(['2026-01-12T22:00:00.000Z', '2026-01-13T22:00:00.000Z']);
    expect(bounds('week', '2026-01-14T10:00:00.000Z')).toEqual(['2026-01-10T22:00:00.000Z', '2026-01-14T22:00:00.000Z']);
  });

  it('at midnight the day turns: the last millisecond is still Wednesday', () => {
    expect(bounds('today', '2026-01-14T21:59:59.999Z')).toEqual(['2026-01-13T22:00:00.000Z', '2026-01-14T22:00:00.000Z']);
    expect(bounds('today', '2026-01-14T22:00:00.000Z')).toEqual(['2026-01-14T22:00:00.000Z', '2026-01-15T22:00:00.000Z']);
    expect(bounds('yesterday', '2026-01-14T22:00:00.000Z')).toEqual(['2026-01-13T22:00:00.000Z', '2026-01-14T22:00:00.000Z']);
  });

  it('the week on its Sunday is that day; on its Saturday it is the whole week', () => {
    expect(bounds('week', '2026-01-10T22:00:00.000Z')).toEqual(['2026-01-10T22:00:00.000Z', '2026-01-11T22:00:00.000Z']);
    expect(bounds('week', '2026-01-17T10:00:00.000Z')).toEqual(['2026-01-10T22:00:00.000Z', '2026-01-17T22:00:00.000Z']);
    // Saturday 23:59:59.999 is still in the week of Sunday 11.1.
    expect(bounds('week', '2026-01-17T21:59:59.999Z')).toEqual(['2026-01-10T22:00:00.000Z', '2026-01-17T22:00:00.000Z']);
  });

  it('across the clock change: a 23-hour Friday (27.3.2026) and a 25-hour Sunday (25.10.2026)', () => {
    // Summer time starts Friday 27.3 at 02:00: the week began Sunday 22.3 00:00 IST (+2), today ends Saturday 00:00 IDT (+3).
    expect(bounds('today', '2026-03-27T12:00:00.000Z')).toEqual(['2026-03-26T22:00:00.000Z', '2026-03-27T21:00:00.000Z']);
    expect(bounds('week', '2026-03-27T12:00:00.000Z')).toEqual(['2026-03-21T22:00:00.000Z', '2026-03-27T21:00:00.000Z']);
    expect(bounds('yesterday', '2026-03-27T12:00:00.000Z')).toEqual(['2026-03-25T22:00:00.000Z', '2026-03-26T22:00:00.000Z']);
    // Summer time ends Sunday 25.10 at 02:00: that Sunday starts at 00:00 IDT (+3) and ends at 00:00 IST (+2).
    expect(bounds('today', '2026-10-25T12:00:00.000Z')).toEqual(['2026-10-24T21:00:00.000Z', '2026-10-25T22:00:00.000Z']);
    expect(bounds('week', '2026-10-25T12:00:00.000Z')).toEqual(['2026-10-24T21:00:00.000Z', '2026-10-25T22:00:00.000Z']);
    expect(bounds('yesterday', '2026-10-25T12:00:00.000Z')).toEqual(['2026-10-23T21:00:00.000Z', '2026-10-24T21:00:00.000Z']);
  });

  it('another zone counts its own calendar (New York, UTC−5 in January)', () => {
    // 22:30Z is Wednesday 17:30 in New York and Thursday 00:30 in Jerusalem.
    expect(bounds('today', '2026-01-14T22:30:00.000Z', NY)).toEqual(['2026-01-14T05:00:00.000Z', '2026-01-15T05:00:00.000Z']);
    expect(bounds('yesterday', '2026-01-14T22:30:00.000Z', NY)).toEqual(['2026-01-13T05:00:00.000Z', '2026-01-14T05:00:00.000Z']);
    expect(bounds('week', '2026-01-14T22:30:00.000Z', NY)).toEqual(['2026-01-11T05:00:00.000Z', '2026-01-15T05:00:00.000Z']);
    expect(bounds('today', '2026-01-14T22:30:00.000Z')).toEqual(['2026-01-14T22:00:00.000Z', '2026-01-15T22:00:00.000Z']);
  });
});
