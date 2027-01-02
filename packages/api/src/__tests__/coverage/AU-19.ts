import type { CoverageFragment } from './index';

/** AU-19 · from the payments to the bank (probes in bank-file.attack.test.ts). */
const coverage: CoverageFragment = {
  'supplierBank.get': "attack — bank-file.attack.test.ts: B's supplier → NOT_FOUND as an unknown one; receiver/chef FORBIDDEN; no answer has more than the last digits",
  'supplierBank.set': "attack — bank-file.attack.test.ts: B's supplier → NOT_FOUND; manager/bookkeeper/receiver/chef FORBIDDEN; the number is in no answer, audit row, log or error",
  'supplierBank.confirmChange': "attack — bank-file.attack.test.ts: B's supplier → NOT_FOUND, B's account under our supplier and a replaced change → CONFLICT; every role but the owner FORBIDDEN",
  'bankTransfers.list': "attack — bank-file.attack.test.ts: B's invoice alone or among ours → NOT_FOUND; B's files are never listed; receiver/chef FORBIDDEN",
  'bankTransfers.waiting': "isolation — bank-file.attack.test.ts: counts the caller's own restaurant only (no id in the input); receiver/chef FORBIDDEN",
  'bankTransfers.buildFile': "attack — bank-file.attack.test.ts: B's invoice → NOT_FOUND; bookkeeping only of what it may mark itself; a stale screen → CONFLICT and no file",
  'bankTransfers.markPaid': "attack — bank-file.attack.test.ts: B's file → NOT_FOUND; bookkeeping refused on the owner's invoices; receiver/chef FORBIDDEN; one change since → none marked",
  'bankTransfers.setAside': "attack — bank-file.attack.test.ts: B's file → NOT_FOUND; bookkeeping refused on the owner's invoices; receiver/chef FORBIDDEN; a marked file → CONFLICT",
  'bankTransfers.undoSetAside': "attack — bank-file.attack.test.ts: B's file → NOT_FOUND; bookkeeping refused on the owner's invoices; receiver/chef FORBIDDEN",
  'bankTransfers.codes': "isolation — bank-file.attack.test.ts: reads the caller's own restaurant only (no id in the input); receiver/chef FORBIDDEN",
  'bankTransfers.setCodes': "attack — bank-file.attack.test.ts: every role but the owner FORBIDDEN; writes the caller's own restaurant only (no id in the input)",
};
export default coverage;
