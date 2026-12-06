import { describe, expect, it } from 'vitest';
import type { LeakBreakdownInvoice, LeakBreakdownLine } from '@restomatch/charts';
import {
  CLAIM_ANSWER_DAYS,
  CLAIMABLE_DECIDED_STATUSES,
  NEVER_CLAIMABLE_TYPES,
  claimableLines,
  decidedClaimLines,
  isClaimable,
  isDecidedClaim,
  isNeverClaimable,
  sumClaims,
  vatBasisOf,
} from '../lib/claims';
import { isClaimableRow } from '../routers/approvals';
import { OVERDUE_DAYS } from '../recovery/service';
import { payRunStatusOf } from '../routers/payRun';
import { claimableData } from '../ask/tools';

/**
 * The claimable-line rule moved out of apps/web/app/dashboard/leaks/claims/page.tsx
 * into lib/claims.ts (shared with the pay run). `referenceLetterLines` is the
 * page's loop as it was before the move, verbatim in substance: the helper must
 * give the same lines and the same ₪ on every invoice.
 *
 * W2-03 (owner decision: a paid invoice keeps its claims): the reference no longer
 * drops `status === 'paid'` — the only intended change to the rule.
 */
// W2-03 M5 (owner 7.11): 'resolved' is decided, like 'accepted'.
const REF_CLAIMABLE = new Set(['open', 'escalated', 'accepted', 'resolved']);
function referenceLetterLines(inv: LeakBreakdownInvoice): Array<{ id: string; amount: number }> {
  const out: Array<{ id: string; amount: number }> = [];
  if (inv.pendingLink) return out;
  let invClaimed = 0;
  // G-14 Q3: the leak ledger's tiers — decided claims, then waivers (rejected: they hold their
  // share of the cap, never emitted), then undecided; inside a tier (created_at, id).
  const tier = (l: LeakBreakdownLine) =>
    l.resolutionStatus === 'open' || l.resolutionStatus === 'escalated' ? 2 : REF_CLAIMABLE.has(l.resolutionStatus) ? 0 : 1;
  const ordered = inv.lines
    .filter((l) => l.countsAsLeak)
    .sort((x, y) => tier(x) - tier(y) || x.discrepancyId.localeCompare(y.discrepancyId));
  for (const l of ordered) {
    const amount = Math.min(Math.abs(l.deltaAmount), Math.max(0, Math.round((inv.leakIls - invClaimed) * 100) / 100));
    if (amount <= 0) continue;
    invClaimed = Math.round((invClaimed + amount) * 100) / 100;
    if (tier(l) === 1) continue;
    out.push({ id: l.discrepancyId, amount });
  }
  return out;
}

const TYPES = ['PRICE_HIGHER', 'QTY_SHORT', 'QTY_OVER', 'DUPLICATE_INVOICE', 'VAT_MISMATCH', 'PRICE_LOWER', 'TOTAL_MISMATCH'];
const STATUSES = ['open', 'escalated', 'accepted', 'rejected', 'resolved'];

function line(over: Partial<LeakBreakdownLine> & { discrepancyId: string }): LeakBreakdownLine {
  return {
    type: 'PRICE_HIGHER',
    severity: 'warn',
    resolutionStatus: 'open',
    deltaAmount: 10,
    expected: null,
    actual: null,
    countsAsLeak: true,
    productId: null,
    poLineId: null,
    invoiceLineId: null,
    productName: null,
    productNameEn: null,
    lineDescription: null,
    lineDescriptionEn: null,
    ...over,
  };
}
function invoice(over: Partial<LeakBreakdownInvoice> = {}): LeakBreakdownInvoice {
  return {
    invoiceId: 'i',
    invoiceNumber: 'N-1',
    invoiceDate: '2026-10-20T00:00:00.000Z',
    status: 'matched',
    supplierName: 'ספק',
    supplierNameEn: null,
    totalInclVat: 1000,
    leakIls: 100,
    pendingLink: false,
    lines: [],
    ...over,
  };
}

/** Deterministic PRNG so a failure reproduces. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe('claimableLines — no behaviour change vs the claims letters', () => {
  it('matches the pre-extraction loop on 2,000 random invoices, line by line and to the agora', () => {
    const r = rng(20261025);
    for (let k = 0; k < 2000; k++) {
      const n = Math.floor(r() * 6);
      const lines = Array.from({ length: n }, (_, j) => {
        const type = TYPES[Math.floor(r() * TYPES.length)]!;
        return line({
          discrepancyId: `d${j}`,
          type,
          resolutionStatus: STATUSES[Math.floor(r() * STATUSES.length)]!,
          deltaAmount: Math.round((r() * 400 - 50) * 100) / 100,
          countsAsLeak: type !== 'PRICE_LOWER' && r() > 0.1,
        });
      });
      const inv = invoice({
        lines,
        leakIls: Math.round(r() * 500 * 100) / 100,
        status: r() > 0.85 ? 'paid' : 'matched',
        pendingLink: r() > 0.9,
      });
      const ref = referenceLetterLines(inv);
      const got = claimableLines(inv);
      expect(got.map((g) => ({ id: g.line.discrepancyId, amount: g.amount }))).toEqual(ref);
      expect(sumClaims(got)).toBe(Math.round(ref.reduce((s, l) => s + l.amount, 0) * 100) / 100);
    }
  });

  it('caps per invoice in breakdown order', () => {
    const inv = invoice({
      leakIls: 50,
      lines: [line({ discrepancyId: 'a', deltaAmount: 40 }), line({ discrepancyId: 'b', deltaAmount: -30 })],
    });
    expect(claimableLines(inv).map((c) => [c.line.discrepancyId, c.amount])).toEqual([
      ['a', 40],
      ['b', 10],
    ]);
  });

  it('labels the VAT basis of each amount', () => {
    expect(vatBasisOf('DUPLICATE_INVOICE')).toBe('incl');
    expect(vatBasisOf('VAT_MISMATCH')).toBe('vat');
    expect(vatBasisOf('PRICE_HIGHER')).toBe('excl');
    expect(vatBasisOf('TOTAL_MISMATCH')).toBe('excl');
  });
});

describe('W2-03 claims rule — a paid invoice keeps its claims', () => {
  it('a paid invoice keeps its accepted lines (same ₪ as unpaid)', () => {
    const lines = [line({ discrepancyId: 'a', resolutionStatus: 'accepted', deltaAmount: 40 })];
    const unpaid = claimableLines(invoice({ lines, leakIls: 40, status: 'matched' }));
    const paid = claimableLines(invoice({ lines, leakIls: 40, status: 'paid' }));
    expect(paid).toEqual(unpaid);
    expect(sumClaims(paid)).toBe(40);
  });

  it('G-14 Q3: a persisted line reads the ledger allocation — a live claim is "claimed" at what is outstanding, never undecided', () => {
    const led = (tier: 1 | 2 | 3, effect: 'claim' | 'waive' | 'undecided', cappedAgorot: number, claim?: { status: 'claimed' | 'credited' | 'written_off' | 'disputed'; amount: number; credited?: number }) => ({
      tier,
      effect,
      cappedAgorot,
      claimStatus: claim?.status ?? null,
      claimAmountAgorot: claim?.amount ?? null,
      creditedAgorot: claim?.credited ?? 0,
      liveClaim: claim != null && !(claim.status === 'written_off' && (claim.credited ?? 0) === 0),
    });
    const lines = [
      // accepted ₪10 holding a live ₪3 claim; a disputed ₪6 claim on a reopened (open) row
      line({ discrepancyId: 'a', resolutionStatus: 'accepted', deltaAmount: 10, ledger: led(1, 'claim', 300, { status: 'claimed', amount: 300 }) }),
      line({ discrepancyId: 'd', resolutionStatus: 'open', deltaAmount: 6, ledger: led(1, 'undecided', 600, { status: 'disputed', amount: 600 }) }),
      // a credited claim with ₪1 back; a written-off one with ₪2 back (nothing left to ask)
      line({ discrepancyId: 'c', resolutionStatus: 'resolved', deltaAmount: 5, ledger: led(1, 'claim', 500, { status: 'credited', amount: 500, credited: 100 }) }),
      line({ discrepancyId: 'w', resolutionStatus: 'accepted', deltaAmount: 4, ledger: led(1, 'claim', 400, { status: 'written_off', amount: 400, credited: 200 }) }),
      // rejected (waived); open, with what the cap left
      line({ discrepancyId: 'r', resolutionStatus: 'rejected', deltaAmount: 7, ledger: led(2, 'waive', 700) }),
      line({ discrepancyId: 'o', resolutionStatus: 'open', deltaAmount: 9, ledger: led(3, 'undecided', 250) }),
      // outside the ledger (not counting)
      line({ discrepancyId: 'x', resolutionStatus: 'open', deltaAmount: 9, countsAsLeak: false, ledger: null }),
    ];
    // leakIls is ignored for persisted lines: the allocator already capped every line.
    const out = claimableLines(invoice({ lines, leakIls: 1 }));
    expect(out.map((c) => [c.line.discrepancyId, c.amount, c.undecided, c.claimed])).toEqual([
      ['a', 3, false, true],
      ['d', 6, false, true],
      ['c', 4, false, true],
      ['o', 2.5, true, false],
    ]);
  });

  it('the cap is still per invoice, paid or not', () => {
    const lines = [
      line({ discrepancyId: 'a', resolutionStatus: 'accepted', deltaAmount: 80 }),
      line({ discrepancyId: 'b', resolutionStatus: 'accepted', deltaAmount: 80 }),
    ];
    expect(sumClaims(claimableLines(invoice({ lines, leakIls: 100, status: 'paid' })))).toBe(100);
  });

  it('undecided (open / escalated) lines are flagged so letters can keep excluding them', () => {
    const lines = [
      line({ discrepancyId: 'o', resolutionStatus: 'open', deltaAmount: 5 }),
      line({ discrepancyId: 'e', resolutionStatus: 'escalated', deltaAmount: 5 }),
      line({ discrepancyId: 'a', resolutionStatus: 'accepted', deltaAmount: 5 }),
    ];
    // G-14 Q3: decided lines come first (they take the cap first); inside a tier (created_at, id).
    expect(claimableLines(invoice({ lines, leakIls: 15 })).map((c) => [c.line.discrepancyId, c.undecided])).toEqual([
      ['a', false],
      ['e', true],
      ['o', true],
    ]);
  });

  it('a pending-link invoice still has nothing to claim', () => {
    const lines = [line({ discrepancyId: 'a', resolutionStatus: 'accepted' })];
    expect(claimableLines(invoice({ lines, pendingLink: true, status: 'paid' }))).toEqual([]);
  });
});

describe('W2-03 M5 — the one claimable rule (shared with recovery CLAIMABLE_FILTER)', () => {
  it("'resolved' is decided and claimable, exactly like 'accepted'", () => {
    expect([...CLAIMABLE_DECIDED_STATUSES]).toEqual(['accepted', 'resolved']);
    const lines = [line({ discrepancyId: 'r', resolutionStatus: 'resolved', deltaAmount: 25 })];
    expect(claimableLines(invoice({ lines, leakIls: 25 })).map((c) => [c.amount, c.undecided])).toEqual([[25, false]]);
  });
  it('isClaimable / isDecidedClaim: severity, never-claimable types and status', () => {
    const d = (over: Partial<{ type: string; severity: string; resolutionStatus: string }>) => ({
      type: 'PRICE_HIGHER',
      severity: 'warn',
      resolutionStatus: 'accepted',
      ...over,
    });
    expect(isDecidedClaim(d({}))).toBe(true);
    expect(isDecidedClaim(d({ resolutionStatus: 'resolved' }))).toBe(true);
    expect(isDecidedClaim(d({ resolutionStatus: 'open' }))).toBe(false);
    expect(isClaimable(d({ resolutionStatus: 'escalated' }))).toBe(true);
    expect(isClaimable(d({ resolutionStatus: 'rejected' }))).toBe(false);
    expect(isClaimable(d({ severity: 'info' }))).toBe(false);
    for (const type of NEVER_CLAIMABLE_TYPES) expect(isClaimable(d({ type }))).toBe(false);
  });
  it('a resolved claim is a credit to ask for in the pay run, not a hold', () => {
    const inv = invoice({ lines: [line({ discrepancyId: 'r', resolutionStatus: 'resolved', deltaAmount: 30 })], leakIls: 30 });
    expect(payRunStatusOf(inv)).toMatchObject({ status: 'claim', creditIls: 30, pendingIls: 0 });
  });
});

describe('G-14 Q1 — decided lines take the cap first (decision 18), one allocator', () => {
  const inv = () =>
    invoice({
      leakIls: 50,
      lines: [
        // Biggest first in the breakdown: the open ₪40 used to take the cap ahead of the decided ₪30.
        line({ discrepancyId: 'open', resolutionStatus: 'open', deltaAmount: 40 }),
        line({ discrepancyId: 'acc', resolutionStatus: 'accepted', deltaAmount: 30 }),
      ],
    });
  it('the one allocator gives the decided line its full ₪ first; the open one gets what is left', () => {
    expect(claimableLines(inv()).map((c) => [c.line.discrepancyId, c.amount, c.undecided])).toEqual([
      ['acc', 30, false],
      ['open', 20, true],
    ]);
  });
  it('decidedClaimLines: "אפשר לבקש" never includes an open gap', () => {
    expect(decidedClaimLines(inv()).map((c) => [c.line.discrepancyId, c.amount])).toEqual([['acc', 30]]);
  });
  it('the pay run credits the decided ₪ in full; the open gap is the held "in dispute" ₪', () => {
    expect(payRunStatusOf(inv())).toMatchObject({ status: 'hold', creditIls: 30, pendingIls: 20 });
  });
});

describe('G-14 Q3 — claimableLines splits the cap in the leak ledger\'s tiers', () => {
  it('a waiver (rejected / tolerated) holds its share of the cap; undecided gets only what is left', () => {
    const inv = invoice({
      leakIls: 8,
      lines: [
        line({ discrepancyId: 'rej', resolutionStatus: 'rejected', deltaAmount: 4 }),
        line({ discrepancyId: 'open', resolutionStatus: 'open', deltaAmount: 5 }),
      ],
    });
    expect(claimableLines(inv).map((c) => [c.line.discrepancyId, c.amount, c.undecided])).toEqual([['open', 4, true]]);
    expect(payRunStatusOf(inv)).toMatchObject({ pendingIls: 4, creditIls: 0 });
    const tol = invoice({
      leakIls: 8,
      lines: [
        line({ discrepancyId: 'tol', resolutionStatus: 'accepted', deltaAmount: 4, tolerated: true }),
        line({ discrepancyId: 'open', resolutionStatus: 'open', deltaAmount: 5 }),
      ],
    });
    expect(claimableLines(tol).map((c) => c.amount)).toEqual([4]);
  });
  it('inside a tier the order is (created_at, id), not |Δ|', () => {
    const inv = invoice({
      leakIls: 10,
      lines: [
        line({ discrepancyId: 'z', resolutionStatus: 'accepted', deltaAmount: 9, createdAt: '2026-10-02T00:00:00.000Z' }),
        line({ discrepancyId: 'y', resolutionStatus: 'accepted', deltaAmount: 6, createdAt: '2026-10-01T00:00:00.000Z' }),
      ],
    });
    expect(claimableLines(inv).map((c) => [c.line.discrepancyId, c.amount])).toEqual([
      ['y', 6],
      ['z', 4],
    ]);
  });
});

describe('payRunStatusOf', () => {
  it('no finding at all ⇒ can pay', () => {
    expect(payRunStatusOf(null)).toEqual({ status: 'pay', duplicate: false, duplicateIls: 0, claims: [], pendingIls: 0, creditIls: 0 });
  });
  it('an open or escalated leak finding holds the invoice', () => {
    for (const st of ['open', 'escalated']) {
      const s = payRunStatusOf(invoice({ lines: [line({ discrepancyId: 'a', resolutionStatus: st, deltaAmount: 30 })] }));
      expect(s).toMatchObject({ status: 'hold', pendingIls: 30, creditIls: 0 });
    }
  });
  it('only accepted claims ⇒ ask for a credit of exactly the letters amount', () => {
    const inv = invoice({
      leakIls: 50,
      lines: [
        line({ discrepancyId: 'a', resolutionStatus: 'accepted', deltaAmount: 40 }),
        line({ discrepancyId: 'b', resolutionStatus: 'accepted', deltaAmount: 30 }),
        line({ discrepancyId: 'c', resolutionStatus: 'rejected', deltaAmount: 99 }),
      ],
    });
    const s = payRunStatusOf(inv);
    expect(s.status).toBe('claim');
    expect(s.creditIls).toBe(50);
    expect(s.creditIls).toBe(sumClaims(referenceLetterLines(inv)));
  });
  it('an open finding whose ₪ the cap already used still holds (never "can pay" by omission)', () => {
    const inv = invoice({
      leakIls: 40,
      lines: [
        line({ discrepancyId: 'a', resolutionStatus: 'accepted', deltaAmount: 40 }),
        line({ discrepancyId: 'b', resolutionStatus: 'open', deltaAmount: 20 }),
      ],
    });
    expect(payRunStatusOf(inv)).toMatchObject({ status: 'hold', creditIls: 40, pendingIls: 0 });
  });
  it('a ₪0 finding (the QTY_SHORT twin of a billed QTY_OVER) never keeps the invoice on hold', () => {
    const inv = invoice({
      leakIls: 38.7,
      lines: [
        line({ discrepancyId: 'over', type: 'QTY_OVER', resolutionStatus: 'accepted', deltaAmount: 38.7 }),
        line({ discrepancyId: 'twin', type: 'QTY_SHORT', resolutionStatus: 'open', deltaAmount: 0 }),
      ],
    });
    expect(payRunStatusOf(inv)).toMatchObject({ status: 'claim', creditIls: 38.7, pendingIls: 0 });
    // Waived instead: payable.
    inv.lines[0]!.resolutionStatus = 'rejected';
    expect(payRunStatusOf(inv)).toMatchObject({ status: 'pay', creditIls: 0 });
  });

  it('an invoice waiting for its PO link is held, calmly, with nothing to claim', () => {
    expect(payRunStatusOf(invoice({ pendingLink: true, leakIls: 0 }))).toMatchObject({ status: 'hold', claims: [] });
  });
  it('an unpaid duplicate copy is held ("don\'t pay this copy"), never a credit to ask for', () => {
    for (const st of ['open', 'accepted']) {
      const s = payRunStatusOf(
        invoice({ leakIls: 1170, lines: [line({ discrepancyId: 'dup', type: 'DUPLICATE_INVOICE', severity: 'block', resolutionStatus: st, deltaAmount: 1170 })] }),
      );
      expect(s).toMatchObject({ status: 'hold', duplicate: true, duplicateIls: 1170, creditIls: 0, pendingIls: 0 });
      expect(s.claims[0]).toMatchObject({ basis: 'incl' });
    }
    // A duplicate the team waived ("not a duplicate") does not hold.
    const waived = payRunStatusOf(
      invoice({ lines: [line({ discrepancyId: 'dup', type: 'DUPLICATE_INVOICE', resolutionStatus: 'rejected', deltaAmount: 1170 })] }),
    );
    expect(waived).toMatchObject({ status: 'pay', duplicate: false });
  });

  it('waived lines do not hold and are not claimed; a resolved line is a credit (M5, owner 7.11)', () => {
    const waived = payRunStatusOf(invoice({ lines: [line({ discrepancyId: 'a', resolutionStatus: 'rejected' })] }));
    expect(waived).toMatchObject({ status: 'pay', claims: [], creditIls: 0 });
    const resolved = payRunStatusOf(invoice({ lines: [line({ discrepancyId: 'b', resolutionStatus: 'resolved' })] }));
    expect(resolved).toMatchObject({ status: 'claim', pendingIls: 0 });
    expect(resolved.creditIls).toBeGreaterThan(0);
  });
});

describe('owner decisions 31.10 — the claim rules', () => {
  it('ONE never-claimable set: PRICE_LOWER, UNORDERED_ARRIVAL and MISSING_ON_INVOICE ("לא")', () => {
    expect([...NEVER_CLAIMABLE_TYPES].sort()).toEqual(['MISSING_ON_INVOICE', 'PRICE_LOWER', 'UNORDERED_ARRIVAL']);
    for (const t of NEVER_CLAIMABLE_TYPES) {
      expect(isNeverClaimable(t)).toBe(true);
      // approvals uses the same set: never "דרוש ₪X" for these.
      expect(isClaimableRow({ type: t, severity: 'block', deltaAmount: '30.00' })).toBe(false);
    }
    expect(isClaimableRow({ type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: '30.00' })).toBe(true);
  });

  it('a MISSING_ON_INVOICE line is never a claim line, even if it counts and is accepted', () => {
    const inv = invoice({
      leakIls: 200,
      lines: [
        line({ discrepancyId: 'm', type: 'MISSING_ON_INVOICE', resolutionStatus: 'accepted', deltaAmount: 64, countsAsLeak: true }),
        line({ discrepancyId: 'p', type: 'PRICE_HIGHER', resolutionStatus: 'accepted', deltaAmount: 30 }),
      ],
    });
    expect(claimableLines(inv).map((c) => c.line.discrepancyId)).toEqual(['p']);
  });

  it('owner M7 (7.11): a tolerance row the engine auto-approved is waived — never a claim line', () => {
    const inv = invoice({
      leakIls: 100,
      lines: [
        line({ discrepancyId: 't', resolutionStatus: 'accepted', deltaAmount: 70, tolerated: true }),
        line({ discrepancyId: 'h', resolutionStatus: 'accepted', deltaAmount: 50 }),
      ],
    });
    // The tolerated ₪70 takes no cap: the person-accepted line gets its full ₪50.
    expect(claimableLines(inv).map((c) => [c.line.discrepancyId, c.amount])).toEqual([['h', 50]]);
    // Absent flag = not tolerated (hand-built lines keep their old meaning).
    expect(claimableLines(invoice({ lines: [line({ discrepancyId: 'x', resolutionStatus: 'accepted' })] }))).toHaveLength(1);
  });

  it('a claim is overdue after a week ("שבוע"): one constant, the reminder job uses it', () => {
    expect(CLAIM_ANSWER_DAYS).toBe(7);
    expect(OVERDUE_DAYS).toBe(CLAIM_ANSWER_DAYS);
  });
});

describe('ask "what to claim" (claimableData / offline claimWeek) = the claims rule (money review B)', () => {
  it('never lists an open MISSING_ON_INVOICE, keeps open/escalated only, and caps at the invoice leak', () => {
    const inv = invoice({
      leakIls: 50,
      lines: [
        line({ discrepancyId: 'moi', type: 'MISSING_ON_INVOICE', deltaAmount: -500 }),
        line({ discrepancyId: 'a', deltaAmount: 40 }),
        line({ discrepancyId: 'b', resolutionStatus: 'escalated', deltaAmount: 30 }),
        line({ discrepancyId: 'c', resolutionStatus: 'accepted', deltaAmount: 5 }),
      ],
    });
    const c = claimableData([inv]);
    expect(c.lines.map((l) => l.type)).not.toContain('MISSING_ON_INVOICE');
    // G-14 Q3: the decided ₪5 takes the cap first; the open lines get what is left.
    expect(c.lines.map((l) => l.amountIls)).toEqual([40, 5]);
    expect(c.totalIls).toBe(45);
    // W2-03 (owner decision): a paid invoice KEEPS its claims — same lines as unpaid.
    expect(claimableData([{ ...inv, status: 'paid' }]).totalIls).toBe(45);
  });
});
