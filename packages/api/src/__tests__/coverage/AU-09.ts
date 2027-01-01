import type { CoverageFragment } from './index';

/** AU-09 · which delivery notes a consolidated invoice covers, and the record that a person checked it. */
const coverage: CoverageFragment = {
  'consolidated.proposeSet':
    "attack — consolidated-propose.attack.test.ts: B's invoiceId → NOT_FOUND; A's sets, notes and lines never hold an id of B; receiver/chef FORBIDDEN",
  'consolidated.chooseSet':
    "attack — consolidated-propose.attack.test.ts: B's invoiceId, or a grId of B alone or mixed with A's → NOT_FOUND; another supplier's note → BAD_REQUEST; no audit row in either; receiver/chef FORBIDDEN",
  'consolidated.undoSet':
    "attack — consolidated-propose.attack.test.ts: B undoing A's check → NOT_FOUND, the check stands; receiver/chef FORBIDDEN; a settled invoice → CONFLICT",
};
export default coverage;
