import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activityEvents,
  and,
  asc,
  auditLog,
  discrepancies,
  eq,
  goodsReceipts,
  inArray,
  invoices,
  matchRuns,
  purchaseOrders,
  sql,
  withRestaurant,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { resolveTolerances } from '@restomatch/matching';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { DEFAULT_APPROVAL_THRESHOLDS } from '../approvals/engine';
import { loadInvoiceHistory, type HistoryEvent, type InvoiceHistory } from '../invoices/history';
import type { DecisionRecord, GapReason, GapRole } from '../invoices/holding';
import { resetDb } from './fixtures';
import type { Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, deepKeys, IDENTITY_KEY, seedTwo } from './invoice-area.fixtures';
import { restaurantTodayAt } from './helpers/il-day';

/**
 * INV-00 slice 3 · `invoices.history`: an invoice's story, newest first, from what the product
 * records, roles only. The acts are driven through the desk's own procedures
 * (`approvals.escalate` / `approve` / `reject` / `reopen`) on the RLS app role; audit rows are
 * inserted only for what no procedure can produce (a pass-on carried through a re-match). The
 * facts the procedures do not write (an order's send time, a receipt, the reading, a check, a
 * gap row, the system's own close, a carried decision) are seeded with the owner connection,
 * at fixed hours of past days on the restaurant's calendar, so the order of the story is
 * known. Every read under test runs on the RLS app role. Declared in `coverage/IA-04.ts`.
 */
const TAG = 'IH';
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;

/** One "now" for the whole file, so the seeded days and the expected days are the same days. */
const NOW = new Date();
/** `hour`:`minute` on the restaurant's day `dayOffset` days from today (Asia/Jerusalem, the default zone). */
const day = (dayOffset: number, hour: number, minute = 0) =>
  new Date(restaurantTodayAt(hour, { dayOffset, now: NOW }).getTime() + minute * 60_000);

/** A writer as the desk calls it: the RLS app role, with the owner connection as adminDb (escalate reads owners). */
function deskCaller(T: Desk, role: UserRole) {
  const ctx: AppContext = { db: appDb, adminDb: ownerDb, session: { userId: T.users[role], restaurantId: T.restaurantId, role } };
  return appRouter.createCaller(ctx);
}

const historyOf = (T: Desk, role: UserRole, invoiceId: string): Promise<InvoiceHistory> =>
  callerOn(appDb, T, role).invoices.history({ invoiceId });

type InvoiceSource = (typeof invoices.$inferInsert)['source'];
type GapType = (typeof discrepancies.$inferInsert)['type'];
type GapStatus = NonNullable<(typeof discrepancies.$inferInsert)['resolutionStatus']>;

interface StoryOpts {
  /** The order: absent = no order; null = an order with no send time (an imported one). */
  poSentAt?: Date | null;
  gr?: { receivedAt: Date; receivedBy: string | null; status: 'pending' | 'partial' | 'completed' | 'rejected' };
  createdAt: Date;
  source: InvoiceSource;
  /** The stored file of the invoice, when it has one. */
  rawImageUrl?: string;
  createdBy: string | null;
  /** null = not matched yet. */
  runAt: Date | null;
  runTotal?: string;
}

interface Story {
  invoiceId: string;
  matchRunId: string;
  poId: string | null;
  grId: string | null;
}

/** An invoice with its order, receipt and one match run, at the given times (₪11,700 incl. VAT). */
async function addStory(T: Desk, n: string, o: StoryOpts): Promise<Story> {
  let poId: string | null = null;
  if (o.poSentAt !== undefined) {
    const [po] = await ownerDb
      .insert(purchaseOrders)
      .values({
        restaurantId: T.restaurantId,
        supplierId: T.supplierId,
        status: 'sent',
        source: 'manual',
        sentAt: o.poSentAt,
        createdAt: o.poSentAt ?? day(-10, 9),
      })
      .returning();
    poId = po!.id;
  }
  let grId: string | null = null;
  if (o.gr) {
    const [gr] = await ownerDb
      .insert(goodsReceipts)
      .values({ restaurantId: T.restaurantId, poId, receivedAt: o.gr.receivedAt, receivedBy: o.gr.receivedBy, status: o.gr.status })
      .returning();
    grId = gr!.id;
  }
  const [inv] = await ownerDb
    .insert(invoices)
    .values({
      restaurantId: T.restaurantId,
      supplierId: T.supplierId,
      invoiceNumber: `${TAG}-${n}`,
      invoiceDate: o.createdAt,
      totalExclVat: '10000.00',
      vatAmount: '1700.00',
      totalInclVat: '11700.00',
      status: 'matched',
      source: o.source,
      rawImageUrl: o.rawImageUrl ?? null,
      createdBy: o.createdBy,
      createdAt: o.createdAt,
    })
    .returning();
  let matchRunId = '';
  if (o.runAt) {
    const [mr] = await ownerDb
      .insert(matchRuns)
      .values({
        restaurantId: T.restaurantId,
        invoiceId: inv!.id,
        poId,
        grId,
        runAt: o.runAt,
        overallStatus: 'major',
        totalDiscrepancyAmount: o.runTotal ?? '0',
      })
      .returning();
    matchRunId = mr!.id;
  }
  return { invoiceId: inv!.id, matchRunId, poId, grId };
}

interface GapOpts {
  type?: GapType;
  severity?: 'info' | 'warn' | 'block';
  deltaAmount: string | null;
  requiresRole: UserRole | null;
  ruleId: string | null;
  createdAt: Date;
  status?: GapStatus;
  resolvedAt?: Date | null;
  resolvedBy?: string | null;
  expectedValue?: string | null;
  actualValue?: string | null;
}

async function addGapAt(T: Desk, matchRunId: string, g: GapOpts): Promise<string> {
  const [d] = await ownerDb
    .insert(discrepancies)
    .values({
      restaurantId: T.restaurantId,
      matchRunId,
      type: g.type ?? 'PRICE_HIGHER',
      severity: g.severity ?? 'warn',
      deltaAmount: g.deltaAmount,
      requiresRole: g.requiresRole,
      ruleId: g.ruleId,
      createdAt: g.createdAt,
      resolutionStatus: g.status ?? 'open',
      resolvedAt: g.resolvedAt ?? null,
      resolvedBy: g.resolvedBy ?? null,
      expectedValue: g.expectedValue ?? null,
      actualValue: g.actualValue ?? null,
    })
    .returning();
  return d!.id;
}

/** `count` rows of `invoice_matched` for the invoice, as each match run writes one (metadata.invoiceId). */
async function matchedActivity(T: Desk, invoiceId: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await ownerDb.insert(activityEvents).values({
      restaurantId: T.restaurantId,
      eventType: 'invoice_matched',
      title: `matched ${i}`,
      entityType: 'match_run',
      metadata: { invoiceId },
    });
  }
}

async function resolvedAtOf(id: string): Promise<Date> {
  const [d] = await ownerDb.select({ at: discrepancies.resolvedAt }).from(discrepancies).where(eq(discrepancies.id, id));
  if (!d?.at) throw new Error(`gap ${id} has no resolved_at`);
  return d.at;
}

async function auditsOf(id: string) {
  return ownerDb
    .select({ action: auditLog.action, at: auditLog.at, userId: auditLog.userId })
    .from(auditLog)
    .where(and(eq(auditLog.entityType, 'discrepancy'), eq(auditLog.entityId, id)))
    .orderBy(asc(auditLog.at), asc(auditLog.id));
}

const seq = (h: InvoiceHistory) => h.events.map((e) => [e.kind, e.gapId, e.by] as const);
const ofKind = <K extends HistoryEvent['kind']>(h: InvoiceHistory, kind: K, gapId: string | null = null) =>
  h.events.filter((e): e is Extract<HistoryEvent, { kind: K }> => e.kind === kind && e.gapId === gapId);

// ── The rich story (H1): order → receipt → reading → check → routing, pass-ons, decisions, undos. ──
let h1: Story;
/** H1's gaps by what happens to them. */
const g = {} as Record<
  | 'passedOn' // the manager passes it on; still with the owner
  | 'ownerInPlace' // the owner decides the manager's gap
  | 'unrouted' // no routing; the owner waives it with a reason code
  | 'undone' // the manager approves, undoes, then waives with "other"
  | 'twin' // the engine's ₪0 QTY_SHORT twin
  | 'systemClosed' // the engine closed it by itself (accepted, no decision time)
  | 'passedThenDecided' // the manager passes it on; the owner approves it
  | 'passOnUndone' // the manager passes it on, then takes the pass-on back
  | 'priceRise', // a blocking price rise at the owner, still open
  string
>;
/** The owner's `approvals.myQueue({ scope: 'all' })` rows of H1 before any act (the reason's one definition). */
let queueReasons: Map<string, GapReason>;

// ── The other stories. ──
let hManual: Story;
let hNoRun: Story;
let hRematch: Story;
let hCarriedPassOn: Story;
let carriedPassOnGap: string;
let hCarriedDecision: Story;
let carriedDecisionGap: string;

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
  ({ A, B } = await seedTwo(ownerDb, TAG));

  h1 = await addStory(A, 'rich', {
    poSentAt: day(-9, 9),
    gr: { receivedAt: day(-8, 9), receivedBy: A.users.receiver, status: 'completed' },
    createdAt: day(-7, 9),
    source: 'photo',
    // A read invoice is the product's act whoever uploaded it: never "you".
    createdBy: A.users.bookkeeper,
    runAt: day(-6, 9),
    // The engine's cumulative ₪ of the run (Σ |Δ| of the gaps below): ₪160 of ₪11,700.
    runTotal: '160.00',
  });
  const run = h1.matchRunId;
  const medium = { requiresRole: 'manager' as const, ruleId: 'cumulative-medium' };
  g.passedOn = await addGapAt(A, run, { ...medium, deltaAmount: '40.00', createdAt: day(-6, 10, 1) });
  g.ownerInPlace = await addGapAt(A, run, { requiresRole: 'manager', ruleId: 'fallback', deltaAmount: '30.00', createdAt: day(-6, 10, 2) });
  g.unrouted = await addGapAt(A, run, { type: 'QTY_OVER', requiresRole: null, ruleId: null, deltaAmount: '20.00', createdAt: day(-6, 10, 3) });
  g.undone = await addGapAt(A, run, { ...medium, deltaAmount: '25.00', createdAt: day(-6, 10, 4) });
  g.twin = await addGapAt(A, run, { type: 'QTY_SHORT', ...medium, deltaAmount: '0', createdAt: day(-6, 10, 5) });
  g.systemClosed = await addGapAt(A, run, {
    type: 'PRICE_LOWER',
    severity: 'info',
    requiresRole: null,
    ruleId: 'minor-info',
    deltaAmount: '-5.00',
    status: 'accepted',
    createdAt: day(-6, 10, 6),
  });
  g.passedThenDecided = await addGapAt(A, run, { ...medium, deltaAmount: '15.00', createdAt: day(-6, 10, 7) });
  g.passOnUndone = await addGapAt(A, run, { ...medium, deltaAmount: '10.00', createdAt: day(-6, 10, 8) });
  g.priceRise = await addGapAt(A, run, {
    severity: 'block',
    requiresRole: 'owner',
    ruleId: 'severity-block',
    deltaAmount: '20.00',
    expectedValue: '10.0000',
    actualValue: '12.0000',
    createdAt: day(-6, 10, 9),
  });
  await matchedActivity(A, h1.invoiceId, 1);

  const queue = await callerOn(appDb, A, 'owner').approvals.myQueue({ scope: 'all', invoiceIds: [h1.invoiceId], limit: 100 });
  queueReasons = new Map(queue.map((r) => [r.id, r.reason]));

  // The acts, in this order (each its own transaction, so each later than the one before).
  const mgr = deskCaller(A, 'manager');
  const own = deskCaller(A, 'owner');
  await mgr.approvals.escalate({ discrepancyId: g.passedOn });
  await own.approvals.approve({ discrepancyId: g.ownerInPlace });
  await own.approvals.reject({ discrepancyId: g.unrouted, reason: 'התקבל בפועל', reasonCode: 'received_actual' });
  await mgr.approvals.approve({ discrepancyId: g.undone });
  await mgr.approvals.reopen({ discrepancyId: g.undone });
  await mgr.approvals.reject({ discrepancyId: g.undone, reason: 'סוכם בטלפון', reasonCode: 'other' });
  await mgr.approvals.escalate({ discrepancyId: g.passedThenDecided });
  await own.approvals.approve({ discrepancyId: g.passedThenDecided });
  await mgr.approvals.escalate({ discrepancyId: g.passOnUndone });
  await mgr.approvals.reopen({ discrepancyId: g.passOnUndone });

  // A typed invoice, a partial receipt by the manager, a check that found nothing.
  hManual = await addStory(A, 'manual', {
    poSentAt: day(-4, 9),
    gr: { receivedAt: day(-3, 9), receivedBy: A.users.manager, status: 'partial' },
    createdAt: day(-2, 9),
    source: 'manual',
    createdBy: A.users.bookkeeper,
    runAt: day(-2, 10),
  });

  // An e-mailed invoice not matched yet.
  hNoRun = await addStory(A, 'norun', { createdAt: day(-1, 9), source: 'email', createdBy: null, runAt: null });

  // Matched twice (two `invoice_matched` rows name it); its receipt (with no order) was rejected.
  hRematch = await addStory(A, 'rematch', {
    gr: { receivedAt: day(-6, 9), receivedBy: A.users.receiver, status: 'rejected' },
    createdAt: day(-5, 9),
    source: 'photo',
    createdBy: null,
    runAt: day(-1, 9),
  });
  await matchedActivity(A, hRematch.invoiceId, 2);

  // A pass-on carried through a re-match: its audit row written at the re-match, with no time of its own.
  hCarriedPassOn = await addStory(A, 'carried-pass', { createdAt: day(-5, 9), source: 'photo', createdBy: null, runAt: day(-1, 9) });
  carriedPassOnGap = await addGapAt(A, hCarriedPassOn.matchRunId, {
    ...medium,
    requiresRole: 'owner',
    status: 'escalated',
    deltaAmount: '35.00',
    createdAt: day(-1, 10),
  });
  await ownerDb.insert(auditLog).values({
    restaurantId: A.restaurantId,
    userId: A.users.manager,
    action: 'discrepancy.escalated',
    entityType: 'discrepancy',
    entityId: carriedPassOnGap,
    before: null,
    after: {
      status: 'escalated',
      note: null,
      fromRole: 'manager',
      escalatedBy: A.users.manager,
      carried: true,
      matchRunId: hCarriedPassOn.matchRunId,
    },
    at: day(-1, 10),
  });

  // A decision carried through a re-match: decided before the run that holds it, no audit row of its own.
  hCarriedDecision = await addStory(A, 'carried-decision', { createdAt: day(-5, 9), source: 'photo', createdBy: null, runAt: day(-1, 9) });
  carriedDecisionGap = await addGapAt(A, hCarriedDecision.matchRunId, {
    ...medium,
    deltaAmount: '12.50',
    status: 'accepted',
    resolvedAt: day(-3, 10),
    resolvedBy: A.users.manager,
    createdAt: day(-1, 10),
  });
});

afterAll(async () => {
  await resetDb(ownerDb);
});

describe('invoices.history · the story of one invoice, newest first', () => {
  it('the rich story, in order: undos, pass-ons and decisions, the routing per gap, the check, the reading, the receipt, the order', async () => {
    const h = await historyOf(A, 'manager', h1.invoiceId);
    expect(seq(h)).toEqual([
      ['undone', g.passOnUndone, 'manager'],
      ['passed_on', g.passOnUndone, 'manager'],
      ['decided', g.passedThenDecided, 'owner'],
      ['passed_on', g.passedThenDecided, 'manager'],
      ['decided', g.undone, 'manager'],
      ['undone', g.undone, 'manager'],
      ['decided', g.undone, 'manager'],
      ['decided', g.unrouted, 'owner'],
      ['decided', g.ownerInPlace, 'owner'],
      ['passed_on', g.passedOn, 'manager'],
      ['routed', g.priceRise, 'system'],
      ['routed', g.passOnUndone, 'system'],
      ['routed', g.passedThenDecided, 'system'],
      ['routed', g.undone, 'system'],
      ['routed', g.unrouted, 'system'],
      ['routed', g.ownerInPlace, 'system'],
      ['routed', g.passedOn, 'system'],
      ['checked', null, 'system'],
      ['invoice_read', null, 'system'],
      ['goods_received', null, 'receiver'],
      ['order_sent', null, null],
    ]);
    // Newest first by the time of each event (no event of this story lacks one).
    const times = h.events.map((e) => e.at!.getTime());
    for (let i = 1; i < times.length; i++) expect(times[i - 1]!).toBeGreaterThanOrEqual(times[i]!);
    expect(h.rematched).toBe(false);
  });

  it('order_sent at the send time and by no role; goods_received by the receiver (its role in memberships), counted when the receipt is completed', async () => {
    const h = await historyOf(A, 'owner', h1.invoiceId);
    expect(ofKind(h, 'order_sent')).toEqual([{ kind: 'order_sent', at: day(-9, 9), gapId: null, by: null, byYou: false }]);
    expect(ofKind(h, 'goods_received')).toEqual([
      { kind: 'goods_received', at: day(-8, 9), gapId: null, by: 'receiver', byYou: false, counted: true },
    ]);
  });

  it('an order with no send time gives no order_sent; a pending receipt is not counted; the receiver is "you" for the one who received it', async () => {
    // The base fixture: an imported order (status sent, no sent_at), a pending receipt the owner took.
    const asOwner = await historyOf(A, 'owner', A.invoiceId);
    expect(asOwner.events.map((e) => e.kind)).toEqual(['routed', 'checked', 'invoice_read', 'goods_received']);
    expect(ofKind(asOwner, 'order_sent')).toEqual([]);
    expect(ofKind(asOwner, 'goods_received')).toEqual([expect.objectContaining({ by: 'owner', byYou: true, counted: false })]);
    const asManager = await historyOf(A, 'manager', A.invoiceId);
    expect(ofKind(asManager, 'goods_received')).toEqual([expect.objectContaining({ by: 'owner', byYou: false, counted: false })]);
    // A rejected receipt is not counted either (and a receipt with no order gives no order_sent).
    const rejected = await historyOf(A, 'owner', hRematch.invoiceId);
    expect(ofKind(rejected, 'goods_received')).toEqual([
      { kind: 'goods_received', at: day(-6, 9), gapId: null, by: 'receiver', byYou: false, counted: false },
    ]);
    expect(ofKind(rejected, 'order_sent')).toEqual([]);
  });

  it('a partial receipt is counted; a typed invoice was entered by a role (memberships), "you" only for the one who typed it', async () => {
    const asBookkeeper = await historyOf(A, 'bookkeeper', hManual.invoiceId);
    expect(asBookkeeper.events.map((e) => e.kind)).toEqual(['checked', 'invoice_read', 'goods_received', 'order_sent']);
    expect(ofKind(asBookkeeper, 'invoice_read')).toEqual([
      { kind: 'invoice_read', at: day(-2, 9), gapId: null, by: 'bookkeeper', byYou: true, source: 'manual' },
    ]);
    expect(ofKind(asBookkeeper, 'goods_received')).toEqual([
      { kind: 'goods_received', at: day(-3, 9), gapId: null, by: 'manager', byYou: false, counted: true },
    ]);
    expect(ofKind(asBookkeeper, 'checked')).toEqual([{ kind: 'checked', at: day(-2, 10), gapId: null, by: 'system', byYou: false, gapsFound: 0 }]);
    const asManager = await historyOf(A, 'manager', hManual.invoiceId);
    expect(ofKind(asManager, 'invoice_read')[0]).toMatchObject({ by: 'bookkeeper', byYou: false });
    expect(ofKind(asManager, 'goods_received')[0]).toMatchObject({ by: 'manager', byYou: true });
  });

  it('a file a person uploaded is an upload, by the role that uploaded it, also when nothing could read it: never "typed by hand"', async () => {
    // "העלו חשבונית" registers every file with the source 'manual' (ingest/loose.ts), read or not.
    const uploaded = await addStory(A, 'uploaded', {
      createdAt: day(-1, 8),
      source: 'manual',
      rawImageUrl: `https://files.test/scans/${A.restaurantId}/0.pdf`,
      createdBy: A.users.bookkeeper,
      runAt: null,
    });
    expect((await historyOf(A, 'owner', uploaded.invoiceId)).events).toEqual([
      { kind: 'invoice_read', at: day(-1, 8), gapId: null, by: 'bookkeeper', byYou: false, source: 'upload' },
    ]);
    expect(ofKind(await historyOf(A, 'bookkeeper', uploaded.invoiceId), 'invoice_read')[0]).toMatchObject({ byYou: true, source: 'upload' });
  });

  it('invoice_read: a photo invoice is read by the system (never "you", whoever uploaded it), with its source', async () => {
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      const h = await historyOf(A, role, h1.invoiceId);
      expect(ofKind(h, 'invoice_read')).toEqual([{ kind: 'invoice_read', at: day(-7, 9), gapId: null, by: 'system', byYou: false, source: 'photo' }]);
    }
    const e = await historyOf(A, 'owner', hNoRun.invoiceId);
    expect(e.events).toEqual([{ kind: 'invoice_read', at: day(-1, 9), gapId: null, by: 'system', byYou: false, source: 'email' }]);
    expect(e.rematched).toBe(false);
  });

  it('checked by the system: gapsFound counts the gaps that reached a person, not the ₪0 twin and not what the system closed', async () => {
    const h = await historyOf(A, 'owner', h1.invoiceId);
    // 9 gap rows on the run: 7 reached a person (the twin and the system's close did not).
    expect(ofKind(h, 'checked')).toEqual([{ kind: 'checked', at: day(-6, 9), gapId: null, by: 'system', byYou: false, gapsFound: 7 }]);
    const gapIds = new Set(h.events.map((e) => e.gapId));
    expect(gapIds.has(g.twin)).toBe(false);
    expect(gapIds.has(g.systemClosed)).toBe(false);
  });

  it('routed: one per gap, at its creation, to the role it first reached (an escalated gap: the role before the pass-on), with the rule that routed it', async () => {
    const h = await historyOf(A, 'owner', h1.invoiceId);
    const t = DEFAULT_APPROVAL_THRESHOLDS;
    const medium: GapReason = {
      ruleId: 'cumulative-medium',
      kind: 'medium',
      blockPricePercent: null,
      // ₪160 cumulative on ₪11,700 (1.4%), every gap before VAT: the band is proven.
      bandAgorot: { min: Math.round(t.cumulativeMediumAmountMin * 100), max: Math.round(t.cumulativeLargeAmount * 100) },
    };
    const expected: Array<[string, number, GapRole, GapReason]> = [
      [g.passedOn, 1, 'manager', medium],
      [g.ownerInPlace, 2, 'manager', { ruleId: 'fallback', kind: 'fallback', blockPricePercent: null, bandAgorot: null }],
      [g.unrouted, 3, 'manager', { ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null }],
      [g.undone, 4, 'manager', medium],
      [g.passedThenDecided, 7, 'manager', medium],
      [g.passOnUndone, 8, 'manager', medium],
      [
        g.priceRise,
        9,
        'owner',
        { ruleId: 'severity-block', kind: 'price_rise', blockPricePercent: resolveTolerances().blockPricePercent, bandAgorot: null },
      ],
    ];
    for (const [gapId, minute, role, reason] of expected) {
      expect(ofKind(h, 'routed', gapId)).toEqual([
        { kind: 'routed', at: day(-6, 10, minute), gapId, by: 'system', byYou: false, role, reason },
      ]);
      // One definition: the same reason the desk's queue row carried before any act.
      expect(queueReasons.get(gapId)).toEqual(reason);
    }
  });

  it('passed_on: by the manager, at the pass-on, with the whole days the gap had waited (an undone pass-on stays in the story)', async () => {
    const h = await historyOf(A, 'owner', h1.invoiceId);
    for (const gapId of [g.passedOn, g.passedThenDecided, g.passOnUndone]) {
      const [esc] = (await auditsOf(gapId)).filter((a) => a.action === 'discrepancy.escalated');
      expect(ofKind(h, 'passed_on', gapId)).toEqual([
        {
          kind: 'passed_on',
          at: esc!.at,
          gapId,
          by: 'manager',
          byYou: false,
          // Created six restaurant days ago, passed on today.
          passedOn: { byRole: 'manager', at: esc!.at, waitedDays: 6, carried: false },
        },
      ]);
    }
  });

  it('decided: the role, in whose place (the owner on the manager\'s gap; nobody\'s on an unrouted one), the reason code, the ₪ and the result', async () => {
    const h = await historyOf(A, 'owner', h1.invoiceId);
    const decision = (gapId: string) => ofKind(h, 'decided', gapId).map((e) => e.decision);
    const at = {
      ownerInPlace: await resolvedAtOf(g.ownerInPlace),
      unrouted: await resolvedAtOf(g.unrouted),
      passedThenDecided: await resolvedAtOf(g.passedThenDecided),
    };
    expect(decision(g.ownerInPlace)).toEqual<DecisionRecord[]>([
      {
        gapId: g.ownerInPlace,
        result: 'credit',
        at: at.ownerInPlace,
        role: 'owner',
        inPlaceOf: 'manager',
        amountAgorot: 3000,
        basis: 'excl',
        reasonCode: null,
        reasonText: null,
        byYou: true,
      },
    ]);
    expect(decision(g.unrouted)).toEqual<DecisionRecord[]>([
      {
        gapId: g.unrouted,
        result: 'as_billed',
        at: at.unrouted,
        role: 'owner',
        inPlaceOf: null,
        amountAgorot: 2000,
        basis: 'excl',
        reasonCode: 'received_actual',
        reasonText: null,
        byYou: true,
      },
    ]);
    // Passed on to the owner, then the owner decided: the gap was the owner's when decided.
    expect(decision(g.passedThenDecided)).toEqual<DecisionRecord[]>([
      {
        gapId: g.passedThenDecided,
        result: 'credit',
        at: at.passedThenDecided,
        role: 'owner',
        inPlaceOf: null,
        amountAgorot: 1500,
        basis: 'excl',
        reasonCode: null,
        reasonText: null,
        byYou: true,
      },
    ]);
    // The event carries the decision's own time and role.
    for (const e of h.events.filter((x) => x.kind === 'decided')) {
      if (e.kind !== 'decided') continue;
      expect(e.at).toEqual(e.decision.at);
      expect(e.by).toBe(e.decision.role);
      expect(e.byYou).toBe(e.decision.byYou);
    }
  });

  it('undone after approvals.reopen, then a new decided: the undone decision from its own audit row, the undo, the decision in force', async () => {
    const h = await historyOf(A, 'manager', h1.invoiceId);
    const trail = await auditsOf(g.undone);
    expect(trail.map((a) => a.action)).toEqual(['discrepancy.approved', 'discrepancy.reopened', 'discrepancy.rejected']);
    const [approved, reopened] = trail;
    expect(h.events.filter((e) => e.gapId === g.undone && e.kind !== 'routed')).toEqual([
      {
        kind: 'decided',
        at: await resolvedAtOf(g.undone),
        gapId: g.undone,
        by: 'manager',
        byYou: true,
        decision: {
          gapId: g.undone,
          result: 'as_billed',
          at: await resolvedAtOf(g.undone),
          role: 'manager',
          inPlaceOf: null,
          amountAgorot: 2500,
          basis: 'excl',
          reasonCode: 'other',
          reasonText: 'סוכם בטלפון',
          byYou: true,
        },
      },
      { kind: 'undone', at: reopened!.at, gapId: g.undone, by: 'manager', byYou: true, undid: 'decision', role: 'manager' },
      {
        kind: 'decided',
        at: approved!.at,
        gapId: g.undone,
        by: 'manager',
        byYou: true,
        decision: {
          gapId: g.undone,
          result: 'credit',
          at: approved!.at,
          role: 'manager',
          inPlaceOf: null,
          amountAgorot: 2500,
          basis: 'excl',
          reasonCode: null,
          reasonText: null,
          byYou: true,
        },
      },
    ]);
    // A pass-on taken back: the pass-on, then its undo.
    const [, back] = await auditsOf(g.passOnUndone);
    expect(ofKind(h, 'undone', g.passOnUndone)).toEqual([
      { kind: 'undone', at: back!.at, gapId: g.passOnUndone, by: 'manager', byYou: true, undid: 'pass_on', role: 'manager' },
    ]);
    expect(ofKind(h, 'decided', g.passOnUndone)).toEqual([]);
  });

  it('byYou is true only for the caller\'s own acts (the receipt, the reading and the system\'s acts are nobody\'s here)', async () => {
    const mine = async (role: UserRole) =>
      (await historyOf(A, role, h1.invoiceId)).events.filter((e) => e.byYou).map((e) => [e.kind, e.gapId] as const);
    expect(await mine('manager')).toEqual([
      ['undone', g.passOnUndone],
      ['passed_on', g.passOnUndone],
      ['passed_on', g.passedThenDecided],
      ['decided', g.undone],
      ['undone', g.undone],
      ['decided', g.undone],
      ['passed_on', g.passedOn],
    ]);
    expect(await mine('owner')).toEqual([
      ['decided', g.passedThenDecided],
      ['decided', g.unrouted],
      ['decided', g.ownerInPlace],
    ]);
    expect(await mine('bookkeeper')).toEqual([]);
  });

  it('the system\'s own close is never a decided event, and no ₪0 twin appears at all', async () => {
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      const h = await historyOf(A, role, h1.invoiceId);
      expect(h.events.filter((e) => e.gapId === g.systemClosed || e.gapId === g.twin)).toEqual([]);
      // Every decided event is a person's: a role, and a decision time.
      for (const e of h.events) if (e.kind === 'decided') expect(e.decision.role).not.toBeNull();
    }
  });

  it('a carried pass-on: no time (at null), no days, marked carried, placed with its gap; the invoice reads as re-matched', async () => {
    const h = await historyOf(A, 'manager', hCarriedPassOn.invoiceId);
    expect(h.events.slice(0, 2)).toEqual([
      {
        kind: 'passed_on',
        at: null,
        gapId: carriedPassOnGap,
        by: 'manager',
        byYou: true,
        passedOn: { byRole: 'manager', at: null, waitedDays: null, carried: true },
      },
      {
        kind: 'routed',
        at: day(-1, 10),
        gapId: carriedPassOnGap,
        by: 'system',
        byYou: false,
        role: 'manager',
        reason: expect.objectContaining({ ruleId: 'cumulative-medium', kind: 'medium' }),
      },
    ]);
    expect(h.rematched).toBe(true);
    const asOwner = await historyOf(A, 'owner', hCarriedPassOn.invoiceId);
    expect(ofKind(asOwner, 'passed_on', carriedPassOnGap)[0]).toMatchObject({ byYou: false });
  });

  it('a carried decision: decided with no recorded role, reason or place; the invoice reads as re-matched', async () => {
    const h = await historyOf(A, 'manager', hCarriedDecision.invoiceId);
    expect(ofKind(h, 'decided', carriedDecisionGap)).toEqual([
      {
        kind: 'decided',
        at: day(-3, 10),
        gapId: carriedDecisionGap,
        by: null,
        byYou: true,
        decision: {
          gapId: carriedDecisionGap,
          result: 'credit',
          at: day(-3, 10),
          role: null,
          inPlaceOf: null,
          amountAgorot: 1250,
          basis: 'excl',
          reasonCode: null,
          reasonText: null,
          byYou: true,
        },
      },
    ]);
    expect(h.rematched).toBe(true);
  });

  it('rematched: true when two invoice_matched rows name the invoice, false with one', async () => {
    expect((await historyOf(A, 'owner', hRematch.invoiceId)).rematched).toBe(true);
    expect((await historyOf(A, 'owner', h1.invoiceId)).rematched).toBe(false);
    // The base fixture's invoice_matched row names no invoice (metadata {}): not counted.
    expect((await historyOf(A, 'owner', A.invoiceId)).rematched).toBe(false);
  });

  it('roles only: a deep scan of every story finds no userId, name or e-mail key', async () => {
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      for (const id of [h1.invoiceId, hManual.invoiceId, hNoRun.invoiceId, hRematch.invoiceId, hCarriedPassOn.invoiceId, hCarriedDecision.invoiceId, A.invoiceId]) {
        const h = await historyOf(A, role, id);
        expect([...deepKeys(h)].filter((k) => IDENTITY_KEY.test(k))).toEqual([]);
        // No user id of the tenant appears as a value either.
        const values = JSON.stringify(h);
        for (const userId of Object.values(A.users)) expect(values).not.toContain(userId);
      }
    }
  });

  it('a foreign or unknown invoice → NOT_FOUND (and the loader answers null under the caller\'s tenant)', async () => {
    const c = callerOn(appDb, A, 'owner');
    await expect(c.invoices.history({ invoiceId: B.invoiceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(c.invoices.history({ invoiceId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const direct = await withRestaurant(appDb, A.restaurantId, async (tx) => {
      await tx.execute(sql`select set_config('app.current_user_id', ${A.users.owner}, true)`);
      return loadInvoiceHistory(tx, { restaurantId: A.restaurantId, role: 'owner', userId: A.users.owner }, B.invoiceId);
    });
    expect(direct).toBeNull();
  });

  it('receiver and chef: FORBIDDEN', async () => {
    for (const role of ['receiver', 'chef'] as const) {
      await expect(historyOf(A, role, h1.invoiceId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });

  it('the fixture: every act went through the desk (one audit row per act, by the acting member)', async () => {
    const rows = await ownerDb
      .select({ action: auditLog.action, userId: auditLog.userId, entityId: auditLog.entityId })
      .from(auditLog)
      .where(and(eq(auditLog.restaurantId, A.restaurantId), inArray(auditLog.entityId, Object.values(g))))
      .orderBy(asc(auditLog.at), asc(auditLog.id));
    expect(rows.map((r) => [r.action, r.entityId, r.userId])).toEqual([
      ['discrepancy.escalated', g.passedOn, A.users.manager],
      ['discrepancy.approved', g.ownerInPlace, A.users.owner],
      ['discrepancy.rejected', g.unrouted, A.users.owner],
      ['discrepancy.approved', g.undone, A.users.manager],
      ['discrepancy.reopened', g.undone, A.users.manager],
      ['discrepancy.rejected', g.undone, A.users.manager],
      ['discrepancy.escalated', g.passedThenDecided, A.users.manager],
      ['discrepancy.approved', g.passedThenDecided, A.users.owner],
      ['discrepancy.escalated', g.passOnUndone, A.users.manager],
      ['discrepancy.reopened', g.passOnUndone, A.users.manager],
    ]);
  });
});
