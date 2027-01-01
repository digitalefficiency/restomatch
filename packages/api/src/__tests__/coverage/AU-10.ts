import type { CoverageFragment } from './index';

/** AU-10: intake with less handwork: loose uploads, known senders, one sender's documents, the same paper twice. */
const coverage: CoverageFragment = {
  'ingest.registerLooseInvoice': "attack — intake-loose-upload.test.ts: a path or a supplier of B → NOT_FOUND and nothing is written; receiver/chef FORBIDDEN",
  'ingest.readStatus': "attack — intake-loose-upload.test.ts: B's invoice id is absent from the answer; receiver/chef FORBIDDEN",
  'ingest.handwork': "attack — intake-sender-proposals.test.ts + intake-cross-channel.test.ts: B's documents, contacts and open copies never appear in A's; receiver/chef FORBIDDEN",
  'ingest.acceptSenderProposal': "attack — intake-sender-proposals.test.ts: A's supplier from B → NOT_FOUND, no row in B's list; bookkeeper/receiver/chef FORBIDDEN",
  'ingest.dismissSenderProposal': "attack — intake-sender-proposals.test.ts: writes only for a proposal of the session's restaurant; bookkeeper/receiver/chef FORBIDDEN",
  'ingest.copyQuestionOf': "attack — intake-cross-channel.test.ts: B asking about A's invoice id → NOT_FOUND; receiver/chef FORBIDDEN",
  'ingest.resolvePossibleDuplicate': "attack — intake-cross-channel.test.ts: B answering for A's invoice → NOT_FOUND, the row is unchanged; receiver/chef FORBIDDEN",
};
export default coverage;
