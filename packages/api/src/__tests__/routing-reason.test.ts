import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  discrepancies,
  discrepancyType,
  eq,
  invoices,
  matchRuns,
  restaurants,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { resolveTolerances } from '@restomatch/matching';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import {
  buildRules,
  evaluateApproval,
  resolveApprovalThresholds,
  type ApprovalContext,
  type ApprovalThresholds,
  type DiscrepancyType,
} from '../approvals/engine';
import {
  DEFAULT_AREA_TIME_ZONE,
  REASON_KINDS,
  provenReason,
  reasonKindOf,
  reasonOfRule,
  type AreaSettings,
  type GapReason,
  type ReasonFacts,
  type ReasonKind,
} from '../invoices/holding';
import { vatBasisOf } from '../lib/claims';
import { resetDb } from './fixtures';
import type { Desk } from './approvals-desk.fixtures';
import { areaDbs, seedTwo } from './invoice-area.fixtures';
import { restaurantTodayAt } from './helpers/il-day';

/**
 * INV-00 slice 1 · why a gap is with its role (`GapReason`): the routing rule stored on the gap,
 * its kind, and a number only when it is provably the one that routed the gap with the
 * restaurant's settings today (`provenReason`). Every rule id is derived from the engine's own
 * rules (`buildRules(resolveApprovalThresholds(undefined))`, each found by the case it routes),
 * never from a literal list: a rule added or renamed in the engine fails this file. Pure, but
 * for one case on the database: `approvals.myQueue` rows carry exactly `provenReason` of their
 * stored facts.
 */

const THRESHOLDS = resolveApprovalThresholds(undefined);
const RULES = buildRules(THRESHOLDS);
const TYPES = discrepancyType.enumValues as readonly DiscrepancyType[];
const PERCENT = resolveTolerances(undefined).blockPricePercent;
/** The settings in force when a restaurant set none. */
const TODAY: AreaSettings = { thresholds: THRESHOLDS, blockPricePercent: PERCENT, timeZone: DEFAULT_AREA_TIME_ZONE };

const ctxOf = (d: Partial<ApprovalContext['discrepancy']> = {}, m: Partial<ApprovalContext['matchRun']> = {}): ApprovalContext => ({
  discrepancy: { type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: 1, ...d },
  matchRun: { totalDiscrepancyAmount: 0, totalInvoiceAmount: 0, poExists: true, ...m },
});
const ruleOf = (c: ApprovalContext, rules = RULES) => evaluateApproval(c, rules).ruleId;
/** An invoice total that keeps a run's cumulative ₪ far under every percentage band (a tenth of the medium rate). */
const quietTotal = (cumulative: number, t: Required<ApprovalThresholds> = THRESHOLDS) => (cumulative / t.cumulativeMediumPctMin) * 10;
/** An invoice total that puts a run's cumulative ₪ in the middle of the medium percentage band. */
const rateTotal = (cumulative: number, t: Required<ApprovalThresholds> = THRESHOLDS) =>
  cumulative / ((t.cumulativeMediumPctMin + t.cumulativeLargePct) / 2);
const MID = (THRESHOLDS.cumulativeMediumAmountMin + THRESHOLDS.cumulativeLargeAmount) / 2;

interface Case {
  what: string;
  ctx: ApprovalContext;
  kind: ReasonKind;
}
/** One case per routing of the engine, each with the kind its words take (REASON_KINDS). */
const CASES = {
  duplicate: { what: 'a duplicate invoice', ctx: ctxOf({ type: 'DUPLICATE_INVOICE', severity: 'block' }), kind: 'duplicate' },
  noOrder: {
    // The merged engine's boundary (#359): "₪X ומעלה", so exactly the no-order ₪ routes here.
    what: 'an arrival with no order, on an invoice of the no-order ₪ or more',
    ctx: ctxOf({ type: 'UNORDERED_ARRIVAL' }, { totalInvoiceAmount: THRESHOLDS.largeInvoiceWithoutPo, poExists: false }),
    kind: 'large_without_order',
  },
  unordered: {
    what: 'an item nobody ordered, above the significant ₪',
    ctx: ctxOf({ type: 'UNORDERED_ITEM', deltaAmount: THRESHOLDS.unorderedItemSignificant + 1 }),
    kind: 'unordered_item',
  },
  billedOver: { what: 'a blocking bill above what was received', ctx: ctxOf({ type: 'QTY_OVER', severity: 'block' }), kind: 'billed_over_received' },
  priceRise: { what: 'a blocking price rise', ctx: ctxOf({ type: 'PRICE_HIGHER', severity: 'block' }), kind: 'price_rise' },
  blocking: { what: 'a blocking gap of another kind', ctx: ctxOf({ type: 'UNIT_MISMATCH', severity: 'block' }), kind: 'blocking' },
  acknowledged: { what: 'a line the leak does not count (the system acknowledges it)', ctx: ctxOf({ type: 'PRICE_LOWER' }), kind: 'other' },
  large: {
    what: "the run's cumulative ₪ above the large band",
    ctx: ctxOf({}, { totalDiscrepancyAmount: THRESHOLDS.cumulativeLargeAmount + 1, totalInvoiceAmount: quietTotal(THRESHOLDS.cumulativeLargeAmount + 1) }),
    kind: 'large',
  },
  medium: { what: "the run's cumulative ₪ inside the medium band", ctx: ctxOf({}, { totalDiscrepancyAmount: MID, totalInvoiceAmount: quietTotal(MID) }), kind: 'medium' },
  minorInfo: { what: 'an info line kept for a person (the system closes it)', ctx: ctxOf({ type: 'MISSING_ON_INVOICE', severity: 'info' }), kind: 'other' },
  fallback: { what: 'nothing matched: the engine falls back to the manager', ctx: ctxOf(), kind: 'fallback' },
} satisfies Record<string, Case>;
type CaseName = keyof typeof CASES;
/** The rule id the engine gives each case: the ids are the engine's, found by what they route. */
const ID = Object.fromEntries(Object.entries(CASES).map(([k, c]) => [k, ruleOf(c.ctx)])) as Record<CaseName, string>;
/** The engine's answer when no rule matches. */
const FALLBACK = evaluateApproval(ctxOf(), []).ruleId;
const ALL_IDS: ReadonlyArray<string> = [...RULES.map((r) => r.id), FALLBACK];
/** The severity rule reads by the gap's own type. */
const severityKind = (type: string): ReasonKind => (type === 'QTY_OVER' ? 'billed_over_received' : type === 'PRICE_HIGHER' ? 'price_rise' : 'blocking');
const NO_NUMBER = { blockPricePercent: null, bandAgorot: null } as const;

describe('the rule ids and their kinds (derived from buildRules)', () => {
  it('every rule of buildRules, and the fallback, is the answer of a case here: a rule added or renamed in the engine fails this file', () => {
    expect([...new Set(Object.values(ID))].sort()).toEqual([...ALL_IDS].sort());
    // One severity rule takes the three blocking cases.
    expect(ID.priceRise).toBe(ID.billedOver);
    expect(ID.blocking).toBe(ID.billedOver);
  });

  it('the no-order rule is "at or above", compared in agorot (#359): exactly the ₪ routes to it, one agora less does not', () => {
    const noOrder = (total: number) => ctxOf({ type: 'UNORDERED_ARRIVAL' }, { totalInvoiceAmount: total, poExists: false });
    expect(ruleOf(noOrder(THRESHOLDS.largeInvoiceWithoutPo))).toBe(ID.noOrder);
    expect(ruleOf(noOrder(THRESHOLDS.largeInvoiceWithoutPo - 0.01))).not.toBe(ID.noOrder);
    expect(reasonKindOf(ruleOf(noOrder(THRESHOLDS.largeInvoiceWithoutPo)), 'UNORDERED_ARRIVAL')).toBe('large_without_order');
  });

  it("each case's rule maps to its kind", () => {
    for (const [name, c] of Object.entries(CASES) as Array<[CaseName, Case]>) {
      expect([name, reasonKindOf(ID[name], c.ctx.discrepancy.type)]).toEqual([name, c.kind]);
      expect(reasonOfRule(ID[name], c.ctx.discrepancy.type)).toEqual({ ruleId: ID[name], kind: c.kind, ...NO_NUMBER });
    }
  });

  it('the severity rule by the gap\'s type: QTY_OVER → billed_over_received, PRICE_HIGHER → price_rise, every other type → blocking', () => {
    for (const type of TYPES) expect([type, reasonKindOf(ID.billedOver, type)]).toEqual([type, severityKind(type)]);
    // Every blocking type no type-specific rule takes is routed by it, and reads by its own type.
    const routed = TYPES.filter((type) => ruleOf(ctxOf({ type, severity: 'block' })) === ID.billedOver);
    expect(routed).toEqual(TYPES.filter((type) => ruleOf(ctxOf({ type, severity: 'block' })) !== ID.duplicate));
    expect(routed.length).toBe(TYPES.length - 1);
    for (const type of routed) expect([type, reasonKindOf(ruleOf(ctxOf({ type, severity: 'block' })), type)]).toEqual([type, severityKind(type)]);
  });

  it("no other rule's kind depends on the type", () => {
    for (const id of ALL_IDS) {
      if (id === ID.billedOver) continue;
      expect([id, new Set(TYPES.map((t) => reasonKindOf(id, t))).size]).toEqual([id, 1]);
    }
  });

  it("the engine's own closes (its auto rules) read as 'other'; every rule that routes to a person has a kind of its own", () => {
    const auto = RULES.filter((r) => r.decision.action === 'auto_approve');
    expect(auto.length).toBeGreaterThan(0);
    for (const r of RULES) {
      for (const t of TYPES) {
        const kind = reasonKindOf(r.id, t);
        if (r.decision.action === 'auto_approve') expect([r.id, t, kind]).toEqual([r.id, t, 'other']);
        else expect([r.id, t, kind === 'other']).toEqual([r.id, t, false]);
      }
    }
    for (const t of TYPES) expect(reasonKindOf(FALLBACK, t)).toBe('fallback');
  });

  it("no stored rule id, or one this build does not know → 'other'", () => {
    for (const t of TYPES) {
      expect(reasonKindOf(null, t)).toBe('other');
      expect(reasonKindOf('a-rule-of-another-build', t)).toBe('other');
      expect(reasonOfRule(null, t)).toEqual({ ruleId: null, kind: 'other', ...NO_NUMBER });
    }
  });

  it('every kind of REASON_KINDS is reached by some rule and type, and nothing else is', () => {
    const seen = new Set<ReasonKind>();
    for (const id of [...ALL_IDS, null]) for (const t of TYPES) seen.add(reasonKindOf(id, t));
    expect([...seen].sort()).toEqual([...REASON_KINDS].sort());
  });
});

// ── price_rise: today's blockPricePercent, only when the gap's own rise is at or above it ──────

const price = (expected: number, actual: number, o: Partial<ReasonFacts> = {}): ReasonFacts => ({
  ruleId: ID.priceRise,
  type: 'PRICE_HIGHER',
  severity: 'block',
  deltaAmount: (actual - expected).toFixed(2),
  expectedValue: expected.toFixed(4),
  actualValue: actual.toFixed(4),
  toleranceUsed: 'price: ±2% or ₪5',
  runTotal: null,
  invoiceTotal: null,
  runHasPo: true,
  runAllExcl: true,
  ...o,
});
const withPercent = (blockPricePercent: number): AreaSettings => ({ ...TODAY, blockPricePercent });
const rise = (blockPricePercent: number | null): GapReason => ({ ruleId: ID.priceRise, kind: 'price_rise', blockPricePercent, bandAgorot: null });

describe('price_rise carries blockPricePercent only when the gap\'s own rise is at or above the setting', () => {
  it('exactly at the setting: carried (the boundary is in), as the setting stores it (a fraction)', () => {
    expect(provenReason(price(10, 10 * (1 + PERCENT)), TODAY)).toEqual(rise(PERCENT));
    // ₪1.10 → ₪1.21 at 10%: a float division says 0.0999…; the stored 4 decimals say exactly 10%.
    expect((1.21 - 1.1) / 1.1).toBeLessThan(0.1);
    expect(provenReason(price(1.1, 1.21), withPercent(0.1))).toEqual(rise(0.1));
  });

  it('above it: carried (the demo\'s ₪522.60 → ₪575.00 at 10%)', () => {
    expect(provenReason(price(522.6, 575), withPercent(0.1))).toEqual(rise(0.1));
    expect(provenReason(price(10, 20), TODAY)).toEqual(rise(PERCENT));
  });

  it('under it, by one ten-thousandth of a shekel: none', () => {
    expect(provenReason(price(10, 10 * (1 + PERCENT) - 0.0001), TODAY)).toEqual(rise(null));
  });

  it("a raised setting removes it; a lowered one carries today's (the lowered) value", () => {
    const f = price(10, 10 * (1 + PERCENT));
    expect(provenReason(f, withPercent(PERCENT + 0.01))).toEqual(rise(null));
    expect(provenReason(f, withPercent(PERCENT / 2))).toEqual(rise(PERCENT / 2));
  });

  it("a baseline gap (tolerance_used starts with 'actual exceeds historical p90') never carries it, whatever its rise", () => {
    expect(provenReason(price(10, 20), TODAY)).toEqual(rise(PERCENT)); // the same rise, not a baseline gap
    expect(provenReason(price(10, 20, { toleranceUsed: 'actual exceeds historical p90 of ₪10' }), TODAY)).toEqual(rise(null));
    expect(provenReason(price(10, 20, { toleranceUsed: 'actual exceeds historical p90' }), TODAY)).toEqual(rise(null));
  });

  it('no percent can be proven without both prices, with no expected price, or for a fall: none', () => {
    expect(provenReason(price(10, 20, { expectedValue: null }), TODAY)).toEqual(rise(null));
    expect(provenReason(price(10, 20, { actualValue: null }), TODAY)).toEqual(rise(null));
    expect(provenReason(price(0, 20), TODAY)).toEqual(rise(null));
    expect(provenReason(price(10, 8), TODAY)).toEqual(rise(null));
  });
});

// ── medium: today's ₪ band, only when the rules give cumulative-medium by its amount clause ────

const medium = (cumulative: number, invoiceTotal: number, o: Partial<ReasonFacts> = {}): ReasonFacts => ({
  ruleId: ID.medium,
  type: 'PRICE_HIGHER',
  severity: 'warn',
  deltaAmount: cumulative.toFixed(2),
  expectedValue: '10.0000',
  actualValue: '10.5000',
  toleranceUsed: 'price: ±2% or ₪5',
  runTotal: cumulative.toFixed(2),
  invoiceTotal: invoiceTotal.toFixed(2),
  runHasPo: true,
  runAllExcl: true,
  ...o,
});
const bandOf = (t: Required<ApprovalThresholds>) => ({
  min: Math.round(t.cumulativeMediumAmountMin * 100),
  max: Math.round(t.cumulativeLargeAmount * 100),
});
const withThresholds = (over: Partial<ApprovalThresholds>): AreaSettings => ({ ...TODAY, thresholds: { ...THRESHOLDS, ...over } });
const mediumReason = (bandAgorot: { min: number; max: number } | null): GapReason => ({ ruleId: ID.medium, kind: 'medium', blockPricePercent: null, bandAgorot });

/** The premise of each case: what the engine's rules say on these stored facts with these thresholds, and which clause holds. */
function engineOn(f: ReasonFacts, s: AreaSettings) {
  const total = Number(f.runTotal);
  const pct = total / Number(f.invoiceTotal);
  const t = s.thresholds;
  return {
    rule: ruleOf(
      ctxOf(
        { type: f.type as DiscrepancyType, severity: f.severity as ApprovalContext['discrepancy']['severity'], deltaAmount: Number(f.deltaAmount) },
        { totalDiscrepancyAmount: total, totalInvoiceAmount: Number(f.invoiceTotal), poExists: f.runHasPo },
      ),
      buildRules(t),
    ),
    amountClause: total > t.cumulativeMediumAmountMin && total <= t.cumulativeLargeAmount,
    rateClause: pct > t.cumulativeMediumPctMin && pct <= t.cumulativeLargePct,
  };
}

describe('medium carries bandAgorot only when the rules, run again on the stored facts with the given thresholds, give cumulative-medium by its amount clause', () => {
  const BAND = bandOf(THRESHOLDS);

  it('medium by its amount clause alone (the rate under the band): the band', () => {
    const f = medium(MID, quietTotal(MID));
    expect(engineOn(f, TODAY)).toEqual({ rule: ID.medium, amountClause: true, rateClause: false });
    expect(provenReason(f, TODAY)).toEqual(mediumReason(BAND));
  });

  it("medium by both clauses (as the demo's two medium invoices): the band", () => {
    const f = medium(MID, rateTotal(MID));
    expect(engineOn(f, TODAY)).toEqual({ rule: ID.medium, amountClause: true, rateClause: true });
    expect(provenReason(f, TODAY)).toEqual(mediumReason(BAND));
  });

  it('the band is (min, max]: its top is in, its bottom is out, one agora above the bottom is in', () => {
    const top = medium(THRESHOLDS.cumulativeLargeAmount, quietTotal(THRESHOLDS.cumulativeLargeAmount));
    expect(engineOn(top, TODAY)).toMatchObject({ rule: ID.medium, amountClause: true });
    expect(provenReason(top, TODAY)).toEqual(mediumReason(BAND));

    // At the bottom the amount clause fails: medium only by its rate, or no medium at all.
    const bottomByRate = medium(THRESHOLDS.cumulativeMediumAmountMin, rateTotal(THRESHOLDS.cumulativeMediumAmountMin));
    expect(engineOn(bottomByRate, TODAY)).toEqual({ rule: ID.medium, amountClause: false, rateClause: true });
    expect(provenReason(bottomByRate, TODAY)).toEqual(mediumReason(null));
    const bottomQuiet = medium(THRESHOLDS.cumulativeMediumAmountMin, quietTotal(THRESHOLDS.cumulativeMediumAmountMin));
    expect(engineOn(bottomQuiet, TODAY)).toMatchObject({ rule: FALLBACK, amountClause: false });
    expect(provenReason(bottomQuiet, TODAY)).toEqual(mediumReason(null));

    const justAbove = medium(THRESHOLDS.cumulativeMediumAmountMin + 0.01, quietTotal(THRESHOLDS.cumulativeMediumAmountMin + 0.01));
    expect(engineOn(justAbove, TODAY)).toMatchObject({ rule: ID.medium, amountClause: true });
    expect(provenReason(justAbove, TODAY)).toEqual(mediumReason(BAND));
  });

  it('a rate-only medium (the run total under the band): none', () => {
    const under = THRESHOLDS.cumulativeMediumAmountMin * 0.8;
    const f = medium(under, rateTotal(under));
    expect(engineOn(f, TODAY)).toEqual({ rule: ID.medium, amountClause: false, rateClause: true });
    expect(provenReason(f, TODAY)).toEqual(mediumReason(null));
  });

  it('thresholds changed since, so the rules now give another rule: none (the large rule; the fallback)', () => {
    const f = medium(MID, quietTotal(MID));
    const largeNow = withThresholds({ cumulativeLargeAmount: MID - 1 });
    expect(engineOn(f, largeNow).rule).toBe(ID.large);
    expect(provenReason(f, largeNow)).toEqual(mediumReason(null));
    const fallbackNow = withThresholds({ cumulativeMediumAmountMin: MID + 1 });
    expect(engineOn(f, fallbackNow).rule).toBe(FALLBACK);
    expect(provenReason(f, fallbackNow)).toEqual(mediumReason(null));
  });

  it("thresholds changed since and still medium by its amount: today's band, not the stored one", () => {
    const f = medium(MID, quietTotal(MID));
    const s = withThresholds({ cumulativeMediumAmountMin: THRESHOLDS.cumulativeMediumAmountMin / 2 });
    expect(engineOn(f, s)).toMatchObject({ rule: ID.medium, amountClause: true });
    expect(provenReason(f, s)).toEqual(mediumReason(bandOf(s.thresholds)));
    expect(bandOf(s.thresholds)).not.toEqual(BAND);
  });

  it('the stored facts now route elsewhere: an info line (the system acknowledges it), a blocking line (the severity rule): none', () => {
    for (const severity of ['info', 'block'] as const) {
      const f = medium(MID, quietTotal(MID), { severity });
      expect(engineOn(f, TODAY).rule).not.toBe(ID.medium);
      expect(provenReason(f, TODAY)).toEqual(mediumReason(null));
    }
  });

  it("a run whose ₪ mixes in a duplicate's, an arrival's or a VAT mismatch's: none (the band's words say before VAT)", () => {
    expect(provenReason(medium(MID, quietTotal(MID), { runAllExcl: false }), TODAY)).toEqual(mediumReason(null));
  });

  it('no run total, or no invoice total: none', () => {
    expect(provenReason(medium(MID, quietTotal(MID), { runTotal: null }), TODAY)).toEqual(mediumReason(null));
    expect(provenReason(medium(MID, quietTotal(MID), { invoiceTotal: null }), TODAY)).toEqual(mediumReason(null));
  });
});

describe('every other kind carries no number', () => {
  it('with facts that would prove a percent and a band, every rule (and none, and an unknown one) of any other kind carries neither', () => {
    const quiet = quietTotal(MID).toFixed(2);
    const riseFacts = (ruleId: string | null, type: string) =>
      price(10, 20, { ruleId, type, runTotal: MID.toFixed(2), invoiceTotal: quiet });
    const bandFacts = (ruleId: string | null, type: string) =>
      medium(MID, quietTotal(MID), { ruleId, type, expectedValue: '10.0000', actualValue: '20.0000' });
    let checked = 0;
    for (const id of [...ALL_IDS, null, 'a-rule-of-another-build']) {
      for (const type of TYPES) {
        const kind = reasonKindOf(id, type);
        if (kind === 'price_rise' || kind === 'medium') continue;
        for (const f of [riseFacts(id, type), bandFacts(id, type)]) {
          expect([id, type, provenReason(f, TODAY)]).toEqual([id, type, reasonOfRule(id, type)]);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it("price_rise never carries a band, and medium never a percent", () => {
    expect(provenReason(price(10, 20, { runTotal: MID.toFixed(2), invoiceTotal: quietTotal(MID).toFixed(2) }), TODAY)).toEqual(rise(PERCENT));
    expect(provenReason(medium(MID, quietTotal(MID), { expectedValue: '10.0000', actualValue: '20.0000' }), TODAY)).toEqual(
      mediumReason(bandOf(THRESHOLDS)),
    );
  });
});

// ── the desk on the database: each queue row's reason is provenReason of its stored facts ──────

describe("approvals.myQueue rows' reason = provenReason of their stored facts, with the restaurant's own settings (RLS app role)", () => {
  const ROLES = ['owner', 'manager', 'bookkeeper'] as const satisfies ReadonlyArray<UserRole>;
  type GapType = NonNullable<(typeof discrepancies.$inferInsert)['type']>;
  let ownerDb: Database;
  let appDb: Database;
  let A: Desk;
  let B: Desk;
  /** A's queue rows, by name (the seeded one included); B's, by name. */
  const gap: Record<string, string> = {};
  const bGap: Record<string, string> = {};
  /** Rows that are no queue row: the ₪0 twin and a closed VAT mismatch. */
  const side: Record<string, string> = {};

  const callerAs = (T: Desk, role: UserRole) =>
    appRouter.createCaller({ db: appDb, session: { userId: T.users[role], restaurantId: T.restaurantId, role } } satisfies AppContext);

  async function addRun(T: Desk, name: string, o: { incl?: string; runTotal?: string; po?: boolean } = {}): Promise<string> {
    const incl = Number(o.incl ?? '1170.00');
    const excl = Math.round((incl / 1.18) * 100) / 100;
    const [row] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: T.restaurantId,
        supplierId: T.supplierId,
        invoiceNumber: `RR-${name}`,
        invoiceDate: restaurantTodayAt(12),
        totalExclVat: excl.toFixed(2),
        vatAmount: (incl - excl).toFixed(2),
        totalInclVat: incl.toFixed(2),
        status: 'matched',
        source: 'photo',
        createdBy: T.ownerUserId,
      })
      .returning();
    const [mr] = await ownerDb
      .insert(matchRuns)
      .values({
        restaurantId: T.restaurantId,
        invoiceId: row!.id,
        poId: o.po ? T.poId : null,
        overallStatus: 'major',
        totalDiscrepancyAmount: o.runTotal ?? '0',
      })
      .returning();
    return mr!.id;
  }

  async function addRow(
    T: Desk,
    into: Record<string, string>,
    name: string,
    runId: string,
    g: {
      type?: GapType;
      severity?: 'info' | 'warn' | 'block';
      delta: string;
      routing?: UserRole | null;
      ruleId: string | null;
      status?: 'open' | 'escalated' | 'accepted';
      expected?: string;
      actual?: string;
      tolerance?: string;
    },
  ): Promise<void> {
    const [d] = await ownerDb
      .insert(discrepancies)
      .values({
        restaurantId: T.restaurantId,
        matchRunId: runId,
        type: g.type ?? 'PRICE_HIGHER',
        severity: g.severity ?? 'warn',
        deltaAmount: g.delta,
        requiresRole: g.routing === undefined ? 'manager' : g.routing,
        resolutionStatus: g.status ?? 'open',
        resolvedAt: g.status === 'accepted' ? new Date() : null,
        resolvedBy: g.status === 'accepted' ? T.users.manager : null,
        ruleId: g.ruleId,
        expectedValue: g.expected ?? null,
        actualValue: g.actual ?? null,
        toleranceUsed: g.tolerance ?? null,
      })
      .returning();
    into[name] = d!.id;
  }

  /** The stored facts of one gap, read on the owner connection (the run's every row for its basis). */
  async function storedFacts(id: string): Promise<ReasonFacts> {
    const [r] = await ownerDb
      .select({
        ruleId: discrepancies.ruleId,
        type: discrepancies.type,
        severity: discrepancies.severity,
        deltaAmount: discrepancies.deltaAmount,
        expectedValue: discrepancies.expectedValue,
        actualValue: discrepancies.actualValue,
        toleranceUsed: discrepancies.toleranceUsed,
        runId: discrepancies.matchRunId,
        runTotal: matchRuns.totalDiscrepancyAmount,
        poId: matchRuns.poId,
        invoiceTotal: invoices.totalInclVat,
      })
      .from(discrepancies)
      .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
      .leftJoin(invoices, eq(invoices.id, matchRuns.invoiceId))
      .where(eq(discrepancies.id, id));
    const runTypes = await ownerDb
      .selectDistinct({ type: discrepancies.type })
      .from(discrepancies)
      .where(eq(discrepancies.matchRunId, r!.runId));
    return {
      ruleId: r!.ruleId,
      type: String(r!.type),
      severity: String(r!.severity),
      deltaAmount: r!.deltaAmount,
      expectedValue: r!.expectedValue,
      actualValue: r!.actualValue,
      toleranceUsed: r!.toleranceUsed,
      runTotal: r!.runTotal,
      invoiceTotal: r!.invoiceTotal,
      runHasPo: r!.poId != null,
      runAllExcl: runTypes.every((t) => vatBasisOf(String(t.type)) === 'excl'),
    };
  }

  /** A restaurant's settings in force today, from its stored settings (the resolvers settings.effective reads). */
  async function settingsOf(T: Desk): Promise<AreaSettings> {
    const [r] = await ownerDb.select({ settings: restaurants.settings, tz: restaurants.timezone }).from(restaurants).where(eq(restaurants.id, T.restaurantId));
    return {
      thresholds: resolveApprovalThresholds(r!.settings.approvalThresholds),
      blockPricePercent: resolveTolerances(r!.settings.tolerances).blockPricePercent,
      timeZone: r!.tz,
    };
  }

  beforeAll(async () => {
    ({ ownerDb, appDb } = await areaDbs());
    ({ A, B } = await seedTwo(ownerDb, 'RRQ'));
    // A: an 8% price percent and a ₪40 medium floor. B: 50% and a ₪200–₪250 band (never read for A).
    await ownerDb
      .update(restaurants)
      .set({ settings: { tolerances: { blockPricePercent: 0.08 }, approvalThresholds: { cumulativeMediumAmountMin: 40 } } })
      .where(eq(restaurants.id, A.restaurantId));
    await ownerDb
      .update(restaurants)
      .set({ settings: { tolerances: { blockPricePercent: 0.5 }, approvalThresholds: { cumulativeMediumAmountMin: 200, cumulativeLargeAmount: 250 } } })
      .where(eq(restaurants.id, B.restaurantId));
    gap.seeded = A.discrepancyId;
    const PRICE = 'price: ±2% or ₪5';

    // Price rises: exactly at A's 8%, just under it, and a baseline gap (its expected is the p90).
    let run = await addRun(A, 'riseAt');
    await addRow(A, gap, 'riseAt', run, { severity: 'block', delta: '8.00', routing: 'owner', ruleId: ID.priceRise, expected: '10.0000', actual: '10.8000', tolerance: PRICE });
    run = await addRun(A, 'riseUnder');
    await addRow(A, gap, 'riseUnder', run, { severity: 'block', delta: '7.90', routing: 'owner', ruleId: ID.priceRise, expected: '10.0000', actual: '10.7900', tolerance: PRICE });
    run = await addRun(A, 'baseline');
    await addRow(A, gap, 'baseline', run, {
      severity: 'block',
      delta: '8.00',
      routing: 'owner',
      ruleId: ID.priceRise,
      expected: '12.0000',
      actual: '20.0000',
      tolerance: 'actual exceeds historical p90 of ₪12',
    });
    // Medium: ₪100 before VAT under the rate (the band), beside the engine's ₪0 twin.
    run = await addRun(A, 'medBand', { incl: '10030.00', runTotal: '100.00', po: true });
    await addRow(A, gap, 'medBand', run, { delta: '100.00', ruleId: ID.medium, expected: '10.0000', actual: '10.5000', tolerance: PRICE });
    await addRow(A, side, 'twin', run, { type: 'QTY_SHORT', delta: '0.00', ruleId: ID.medium });
    // Medium by its rate only (₪30, under A's ₪40 floor).
    run = await addRun(A, 'medRate', { incl: '1000.00', runTotal: '30.00', po: true });
    await addRow(A, gap, 'medRate', run, { delta: '30.00', ruleId: ID.medium });
    // Medium on a run whose ₪ include a VAT mismatch (closed by a person): not all before VAT.
    run = await addRun(A, 'medMixed', { incl: '10030.00', runTotal: '100.00', po: true });
    await addRow(A, gap, 'medMixed', run, { delta: '80.00', ruleId: ID.medium });
    await addRow(A, side, 'vatClosed', run, { type: 'VAT_MISMATCH', delta: '20.00', ruleId: ID.medium, status: 'accepted' });
    // Medium, passed on to the owner (escalated): its reason is still its rule's.
    run = await addRun(A, 'medEscalated', { incl: '10030.00', runTotal: '120.00', po: true });
    await addRow(A, gap, 'medEscalated', run, { delta: '120.00', routing: 'owner', status: 'escalated', ruleId: ID.medium });
    // Every other kind.
    run = await addRun(A, 'billedOver');
    await addRow(A, gap, 'billedOver', run, { type: 'QTY_OVER', severity: 'block', delta: '38.70', routing: 'owner', ruleId: ID.billedOver, expected: '6.5000', actual: '9.5000' });
    run = await addRun(A, 'blocking');
    await addRow(A, gap, 'blocking', run, { type: 'UNIT_MISMATCH', severity: 'block', delta: '12.00', routing: 'owner', ruleId: ID.blocking, expected: '10.0000', actual: '20.0000' });
    run = await addRun(A, 'duplicate');
    await addRow(A, gap, 'duplicate', run, { type: 'DUPLICATE_INVOICE', severity: 'block', delta: '1170.00', routing: 'bookkeeper', ruleId: ID.duplicate });
    run = await addRun(A, 'large', { runTotal: '400.00' });
    await addRow(A, gap, 'large', run, { delta: '400.00', routing: 'owner', ruleId: ID.large });
    run = await addRun(A, 'noOrder', { incl: '6000.00' });
    await addRow(A, gap, 'noOrder', run, { type: 'UNORDERED_ARRIVAL', severity: 'block', delta: '6000.00', routing: 'owner', ruleId: ID.noOrder });
    run = await addRun(A, 'unordered');
    await addRow(A, gap, 'unordered', run, { type: 'UNORDERED_ITEM', severity: 'block', delta: '150.00', routing: 'owner', ruleId: ID.unordered });
    run = await addRun(A, 'fallback');
    await addRow(A, gap, 'fallback', run, { delta: '4.00', ruleId: ID.fallback });
    run = await addRun(A, 'nullRule');
    await addRow(A, gap, 'nullRule', run, { delta: '5.00', ruleId: null });
    run = await addRun(A, 'unknownRule');
    await addRow(A, gap, 'unknownRule', run, { delta: '6.00', ruleId: 'a-rule-of-an-older-build' });

    // B's twins of A's medium and price rise, under B's own settings.
    run = await addRun(B, 'bMedBand', { incl: '10030.00', runTotal: '100.00', po: true });
    await addRow(B, bGap, 'bMedBand', run, { delta: '100.00', ruleId: ID.medium });
    run = await addRun(B, 'bRiseAt');
    await addRow(B, bGap, 'bRiseAt', run, { severity: 'block', delta: '8.00', routing: 'owner', ruleId: ID.priceRise, expected: '10.0000', actual: '10.8000', tolerance: PRICE });
    bGap.seeded = B.discrepancyId;
  }, 120_000);
  afterAll(async () => {
    await resetDb(ownerDb);
  });

  const nameOf = (id: string) => Object.keys(gap).find((k) => gap[k] === id) ?? Object.keys(bGap).find((k) => bGap[k] === id) ?? id;

  it("every desk row (scope 'all'), for each role, carries provenReason of its stored facts with the restaurant's settings today", async () => {
    const settings = await settingsOf(A);
    for (const role of ROLES) {
      const rows = await callerAs(A, role).approvals.myQueue({ scope: 'all', limit: 100 });
      // Premise: every queue row of A, none of B's, and neither the twin nor the closed row.
      expect(rows.map((r) => nameOf(r.id)).sort(), role).toEqual(Object.keys(gap).sort());
      for (const r of rows) {
        expect([role, nameOf(r.id), r.reason]).toEqual([role, nameOf(r.id), provenReason(await storedFacts(r.id), settings)]);
      }
    }
  });

  it("the numbers are A's own: its 8% (the boundary in) and its ₪40–₪300 band, only where provable; B's settings give B's rows none", async () => {
    const rows = new Map((await callerAs(A, 'owner').approvals.myQueue({ scope: 'all', limit: 100 })).map((r) => [nameOf(r.id), r.reason]));
    const A_BAND = { min: 4000, max: 30000 };
    expect(rows.get('riseAt')).toEqual({ ruleId: ID.priceRise, kind: 'price_rise', blockPricePercent: 0.08, bandAgorot: null });
    expect(rows.get('riseUnder')).toEqual({ ruleId: ID.priceRise, kind: 'price_rise', ...NO_NUMBER });
    expect(rows.get('baseline')).toEqual({ ruleId: ID.priceRise, kind: 'price_rise', ...NO_NUMBER });
    expect(rows.get('medBand')).toEqual({ ruleId: ID.medium, kind: 'medium', blockPricePercent: null, bandAgorot: A_BAND });
    expect(rows.get('medEscalated')).toEqual({ ruleId: ID.medium, kind: 'medium', blockPricePercent: null, bandAgorot: A_BAND });
    expect(rows.get('medRate')).toEqual({ ruleId: ID.medium, kind: 'medium', ...NO_NUMBER });
    expect(rows.get('medMixed')).toEqual({ ruleId: ID.medium, kind: 'medium', ...NO_NUMBER });
    expect(rows.get('billedOver')).toEqual({ ruleId: ID.billedOver, kind: 'billed_over_received', ...NO_NUMBER });
    expect(rows.get('blocking')).toEqual({ ruleId: ID.blocking, kind: 'blocking', ...NO_NUMBER });
    expect(rows.get('duplicate')).toEqual({ ruleId: ID.duplicate, kind: 'duplicate', ...NO_NUMBER });
    expect(rows.get('large')).toEqual({ ruleId: ID.large, kind: 'large', ...NO_NUMBER });
    expect(rows.get('noOrder')).toEqual({ ruleId: ID.noOrder, kind: 'large_without_order', ...NO_NUMBER });
    expect(rows.get('unordered')).toEqual({ ruleId: ID.unordered, kind: 'unordered_item', ...NO_NUMBER });
    expect(rows.get('fallback')).toEqual({ ruleId: ID.fallback, kind: 'fallback', ...NO_NUMBER });
    expect(rows.get('nullRule')).toEqual({ ruleId: null, kind: 'other', ...NO_NUMBER });
    expect(rows.get('unknownRule')).toEqual({ ruleId: 'a-rule-of-an-older-build', kind: 'other', ...NO_NUMBER });

    // B: the very same facts, B's settings (50%, a ₪200–₪250 band): no number, by provenReason too.
    const bSettings = await settingsOf(B);
    const bRows = await callerAs(B, 'owner').approvals.myQueue({ scope: 'all', limit: 100 });
    expect(bRows.map((r) => nameOf(r.id)).sort()).toEqual(Object.keys(bGap).sort());
    for (const r of bRows) expect([nameOf(r.id), r.reason]).toEqual([nameOf(r.id), provenReason(await storedFacts(r.id), bSettings)]);
    const bReason = new Map(bRows.map((r) => [nameOf(r.id), r.reason]));
    expect(bReason.get('bMedBand')).toEqual({ ruleId: ID.medium, kind: 'medium', ...NO_NUMBER });
    expect(bReason.get('bRiseAt')).toEqual({ ruleId: ID.priceRise, kind: 'price_rise', ...NO_NUMBER });
  });
});
