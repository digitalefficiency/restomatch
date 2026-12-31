import type { CoverageFragment } from './index';

/** AU-02: the supplier is recognised from the ח״פ printed on the invoice. */
const coverage: CoverageFragment = {
  'ingest.supplierSuggestionOf': "attack — intake-supplier.test.ts: B asking about A's invoice id → NOT_FOUND; B's supplier with the same ח״פ is never suggested to A; receiver/chef FORBIDDEN",
  'ingest.setInvoiceSupplier': "attack — intake-supplier.test.ts: a foreign invoice or a foreign supplier → NOT_FOUND, neither restaurant's row, audit or queue changes; receiver/chef FORBIDDEN",
};
export default coverage;
