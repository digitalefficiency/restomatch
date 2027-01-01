import type { CoverageFragment } from './index';

const coverage: CoverageFragment = {
  'missingDocs.report':
    "attack — missing-docs.attack.test.ts: B's delivery note, supplier id and name never in A's report; receiver/chef FORBIDDEN",
  'missingDocs.sendNow':
    'attack — missing-docs.attack.test.ts: one row, to the caller only, never to a supplier; manager/receiver/chef FORBIDDEN',
  'missingDocs.requestDraft':
    "attack — missing-docs.attack.test.ts: B's supplier id → NOT_FOUND and no audit row; receiver/chef FORBIDDEN",
};
export default coverage;
