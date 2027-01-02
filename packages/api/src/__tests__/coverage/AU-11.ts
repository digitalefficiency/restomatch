import type { CoverageFragment } from './index';

// AU-11, a follow-up: the question to the supplier about goods that did not come and were not billed.
const coverage: CoverageFragment = {
  'orders.stockQuestion': "attack — stock-question.test.ts: A asking about B's order or B's completion draft → NOT_FOUND, no text of B",
  'orders.markStockAsked': "attack — stock-question.test.ts: A marking B's order → NOT_FOUND, nothing written for A or B",
};
export default coverage;
