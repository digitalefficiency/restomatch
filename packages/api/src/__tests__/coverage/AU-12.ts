/** AU-12 COVERAGE fragment (W2-01 pattern). Add-only. */
const coverage: Readonly<Record<string, string>> = {
  'digests.preview':
    "isolation — digests-preview.test.ts: A's caller never reads B's gaps and a forged restaurantId changes nothing; manager/bookkeeper as another role and receiver/chef → FORBIDDEN; no outbox or audit row",
};
export default coverage;
