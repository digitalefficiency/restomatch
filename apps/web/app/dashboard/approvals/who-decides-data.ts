/**
 * INV-04 slice 8 · the data of the card "מי מחליט על מה", on the server (the pages; never a client module: it reads
 * the engine, a value of `@restomatch/api`). The engine's rules in their order with the restaurant's thresholds
 * (`buildRules`, `packages/api/src/approvals/engine.ts`), then the engine's own answer when no rule matches (its
 * fallback, asked of `evaluateApproval` itself, never retyped), the engine's answer for the two kinds the matching
 * engine blocks at any amount (under their threshold and at it), and the numbers the card prints, from
 * `settings.effective`. The card describes the engine and follows it; it changes nothing in it.
 */
import type { inferRouterOutputs } from '@trpc/server';
import { buildRules, canDecideGap, evaluateApproval, type ApprovalContext, type AppRouter } from '@restomatch/api';
import type { AnyAmountRuleId, WhoDecidesData, WhoDecidesRole } from './who-decides';

type Effective = inferRouterOutputs<AppRouter>['settings']['effective'];

/** A gap no rule of the engine matches (a warning with no ₪ on an invoice with an order): the engine's fallback. */
const NO_RULE: ApprovalContext = {
  discrepancy: { type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: 0 },
  matchRun: { totalDiscrepancyAmount: 0, totalInvoiceAmount: 0, poExists: true },
};

const roleOf = (r: string | null): WhoDecidesRole => (r === 'owner' || r === 'manager' || r === 'bookkeeper' ? r : null);

/** An invoice that arrived with no order (the matching engine's UNORDERED_ARRIVAL, blocking, its ₪ the invoice's total). */
const noOrder = (total: number): ApprovalContext => ({
  discrepancy: { type: 'UNORDERED_ARRIVAL', severity: 'block', deltaAmount: total },
  matchRun: { totalDiscrepancyAmount: total, totalInvoiceAmount: total, poExists: false },
});
/** A billed item no order line has (UNORDERED_ITEM, blocking, its ₪ the line's total). */
const unorderedItem = (amount: number): ApprovalContext => ({
  discrepancy: { type: 'UNORDERED_ITEM', severity: 'block', deltaAmount: amount },
  matchRun: { totalDiscrepancyAmount: amount, totalInvoiceAmount: Math.max(1000, amount * 10), poExists: true },
});

/** The card's data from the restaurant's effective settings; `consolidated`: its consolidated invoices can be released. */
export function whoDecidesData(e: Effective, consolidated: boolean): WhoDecidesData {
  const a = e.approvalThresholds;
  const rules = buildRules({
    largeInvoiceWithoutPo: a.largeInvoiceWithoutPo.value,
    unorderedItemSignificant: a.unorderedItemSignificant.value,
    cumulativeLargeAmount: a.cumulativeLargeAmount.value,
    cumulativeLargePct: a.cumulativeLargePct.value,
    cumulativeMediumAmountMin: a.cumulativeMediumAmountMin.value,
    cumulativeMediumPctMin: a.cumulativeMediumPctMin.value,
  });
  // The engine tries its rules by priority, highest first (evaluateApproval); the first that matches decides.
  const order = [...rules].sort((x, y) => y.priority - x.priority).map((r) => ({ id: r.id, role: roleOf(r.decision.requiredRole) }));
  const fallback = evaluateApproval(NO_RULE, rules);
  if (!order.some((r) => r.id === fallback.ruleId)) order.push({ id: fallback.ruleId, role: roleOf(fallback.requiredRole) });
  // The two kinds the matching engine blocks at any amount: the engine's own answer under the rule's threshold (₪0, under
  // any threshold above 0) and at it, so the card says "בכל סכום" only while the two agree (owner, 31.12.2026).
  const ask = (c: ApprovalContext) => {
    const r = evaluateApproval(c, rules);
    return { role: roleOf(r.requiredRole), rule: r.ruleId };
  };
  const both = (id: AnyAmountRuleId, small: ApprovalContext, large: ApprovalContext) => {
    const [s, l] = [ask(small), ask(large)];
    return { id, small: s.role, large: l.role, smallRule: s.rule, largeRule: l.rule };
  };
  const anyAmount = [
    both('large-invoice-without-po', noOrder(0), noOrder(Math.max(1, a.largeInvoiceWithoutPo.value))),
    both('unordered-item-significant', unorderedItem(0), unorderedItem(a.unorderedItemSignificant.value + 1)),
  ];
  // Who may release an invoice with no order under the owner's limit and at it: the server's own answer (`canDecideGap`).
  const [arrival] = anyAmount;
  const managerMay = (role: WhoDecidesRole, ruleId: string) =>
    canDecideGap('manager', { type: 'UNORDERED_ARRIVAL', status: 'open', requiredRole: role, ruleId });
  return {
    order,
    anyAmount,
    consolidated,
    noOrder: { small: managerMay(arrival!.small, arrival!.smallRule), large: managerMay(arrival!.large, arrival!.largeRule) },
    values: {
      largeInvoiceWithoutPo: a.largeInvoiceWithoutPo.value,
      largeAmount: a.cumulativeLargeAmount.value,
      largePct: a.cumulativeLargePct.value,
      mediumAmount: a.cumulativeMediumAmountMin.value,
      mediumPct: a.cumulativeMediumPctMin.value,
      blockPricePct: e.tolerances.blockPricePercent.value,
    },
  };
}
