import type { CoverageFragment } from './index';

// UNSLOP-05, a follow-up of W2-06 (Orders 2): the "handled" mark on a supplier's changes.
// The file name must match a known package id (README, rule 2), which "UNSLOP-05" does not.
const coverage: CoverageFragment = {
  'orders.setChangesHandled':
    "attack — orders-changes-handled.test.ts: A marking B's order → NOT_FOUND, nothing written; a mark filed under A never moves B's count",
};
export default coverage;
