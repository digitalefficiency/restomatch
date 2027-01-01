import type { CoverageFragment } from './index';

const WHERE = 'credits-in-payment.test.ts';
const coverage: CoverageFragment = {
  'payRun.deductions': `attack — ${WHERE}: a list with one of B's invoices → NOT_FOUND; receiver/chef FORBIDDEN`,
  'recovery.credits': `isolation — ${WHERE}: B's credit and settlement never appear in A's list; receiver/chef FORBIDDEN`,
  'recovery.settleCredit': `attack — ${WHERE}: B's credit → NOT_FOUND; receiver/chef FORBIDDEN`,
  'recovery.unsettleCredit': `attack — ${WHERE}: B's settlement → NOT_FOUND; receiver/chef FORBIDDEN`,
  'recovery.undoCreditDocument': `attack — ${WHERE}: B's document → NOT_FOUND; receiver/chef FORBIDDEN`,
};
export default coverage;
