import { describe, expect, it } from 'vitest';
import type { HeldRoles } from '../invoices/holders';
import { decisionRecordOf } from '../invoices/holding';

/**
 * The ₪ a decision is told with. A claim stops at the invoice's total, so what could be claimed for a gap can be
 * less than the gap itself: a gap paid as billed was told with ₪150.00 on its card and ₪118.00 in the history.
 */
type Gap = Parameters<typeof decisionRecordOf>[0];
type Audit = NonNullable<Parameters<typeof decisionRecordOf>[1]>;

const gap = (over: Partial<Gap> = {}): Gap =>
  ({ id: 'g1', type: 'MISSING_ON_INVOICE', status: 'rejected', deltaAmount: '150.00', resolvedAt: new Date('2026-12-30T10:00:00Z'), resolvedBy: 'u1', ...over }) as Gap;
const audit = (action: 'discrepancy.approved' | 'discrepancy.rejected', after: Record<string, unknown>): Audit =>
  ({ action, userId: 'u1', before: { requiresRole: 'manager' }, after: { role: 'manager', ...after } }) as unknown as Audit;
/** Who works there says nothing about the ₪. */
const STAFF: HeldRoles = new Set(['owner', 'manager'] as const);
const sum = (g: Gap, a?: Audit) => decisionRecordOf(g, a, 'u1', STAFF).amountAgorot;

describe("a decision's ₪", () => {
  it('paid as billed: the gap’s own sum, not what could have been claimed for it', () => {
    expect(sum(gap(), audit('discrepancy.rejected', { reasonCode: 'price_agreed', amountAgorot: 11_800 }))).toBe(15_000);
    expect(sum(gap({ deltaAmount: '-150.00' }), audit('discrepancy.rejected', { reasonCode: 'price_agreed', amountAgorot: 0 }))).toBe(15_000);
  });

  it('a credit: what was asked for, as it was recorded', () => {
    expect(sum(gap({ status: 'accepted' }), audit('discrepancy.approved', { amountAgorot: 11_800 }))).toBe(11_800);
  });

  it('"reviewed" is of a gap with nothing to claim: no ₪, also when the gap carries a figure', () => {
    expect(sum(gap(), audit('discrepancy.rejected', { reasonCode: 'reviewed', amountAgorot: 0 }))).toBe(0);
  });

  it('with no record of the decision, the gap’s own sum', () => {
    expect(sum(gap({ status: 'accepted' }))).toBe(15_000);
  });
});
