/**
 * INV-04 slice 8 · the data of the card "מי מחליט על מה", on the server (the pages; never a client module: it reads
 * the engine, a value of `@restomatch/api`). The engine's rules in their order with the restaurant's thresholds
 * (`buildRules`, `packages/api/src/approvals/engine.ts`), then the engine's own answer when no rule matches (its
 * fallback, asked of `evaluateApproval` itself, never retyped), and the numbers the card prints, from
 * `settings.effective`. The card describes the engine and follows it; it changes nothing in it.
 */
import type { inferRouterOutputs } from '@trpc/server';
import { buildRules, evaluateApproval, type ApprovalContext, type AppRouter } from '@restomatch/api';
import type { WhoDecidesData, WhoDecidesRole } from './who-decides';

type Effective = inferRouterOutputs<AppRouter>['settings']['effective'];

/** A gap no rule of the engine matches (a warning with no ₪ on an invoice with an order): the engine's fallback. */
const NO_RULE: ApprovalContext = {
  discrepancy: { type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: 0 },
  matchRun: { totalDiscrepancyAmount: 0, totalInvoiceAmount: 0, poExists: true },
};

const roleOf = (r: string | null): WhoDecidesRole => (r === 'owner' || r === 'manager' || r === 'bookkeeper' ? r : null);

/** The card's data from the restaurant's effective settings. */
export function whoDecidesData(e: Effective): WhoDecidesData {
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
  return {
    order,
    values: {
      largeAmount: a.cumulativeLargeAmount.value,
      largePct: a.cumulativeLargePct.value,
      mediumAmount: a.cumulativeMediumAmountMin.value,
      mediumPct: a.cumulativeMediumPctMin.value,
      blockPricePct: e.tolerances.blockPricePercent.value,
    },
  };
}
