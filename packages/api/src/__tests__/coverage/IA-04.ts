// INV-00 (the invoices area: the server reads and the words every screen shares). Add-only
// fragment (coverage/README.md). The file is named by a free package id the pattern accepts:
// `INV-00.ts` is refused by coverage/index.ts, and no IA-* fragment existed on main.
import type { CoverageFragment } from './index';

const coverage: CoverageFragment = {
  'invoices.holding':
    "isolation — invoice-area.attack.test.ts: A asking for B's invoice ids gets no entry for them; A's holding (role, since, reason, passedOn, open ₪) is deep-equal before and after B seeds the same shapes and forges rows on A's ids (audit rows on A's gaps, gaps on A's match run, a run on A's invoice), and never holds a B id; receiver/chef FORBIDDEN",
  'invoices.history':
    "attack — invoice-area.attack.test.ts + invoice-history.test.ts: A reading B's invoiceId (or an unknown one) → NOT_FOUND; A's story is deep-equal before and after B's rows, also B's audit and invoice_matched rows that name A's gaps and invoices, with roles from A's memberships only; no userId/name/email key and no user id in the payload; receiver/chef FORBIDDEN",
  'approvals.decided':
    "isolation — invoice-area.attack.test.ts + approvals-decided.test.ts: A's decided list (today, week) is deep-equal before and after B decides, undoes and forges a decided gap on A's match run, and never holds a B id; B's supplier or invoice ids as filters match nothing; no userId/name/email key; receiver/chef FORBIDDEN",
};
export default coverage;
