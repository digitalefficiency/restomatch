import type { CoverageFragment } from './index';

/** A12: a supplier's credit note that arrived as a document, and how long a credit takes (see ./README.md). */
const coverage: CoverageFragment = {
  'recovery.creditDocuments':
    "isolation — credit-document.attack.test.ts: A's list never holds B's document; receiver/chef FORBIDDEN; read-only (no credit note, no status change)",
  'recovery.recordCreditDocument':
    "attack — credit-document.attack.test.ts: B's document or B's request from A's session → NOT_FOUND, B untouched; another supplier's request → BAD_REQUEST; approved twice or at the same moment → one credit note",
  'recovery.confirmCreditDocumentRecorded':
    "attack — credit-document.attack.test.ts: B's document from A's session → NOT_FOUND; with no credit on file → CONFLICT; adds no credit note and changes no request",
  'recovery.creditDocumentIsInvoice':
    "attack — credit-document.attack.test.ts: B's document from A's session → NOT_FOUND and still held; a recorded document → CONFLICT",
  'recovery.timings':
    "isolation — recovery-timings.test.ts: B's closed requests never count in A's medians; receiver FORBIDDEN",
};
export default coverage;
