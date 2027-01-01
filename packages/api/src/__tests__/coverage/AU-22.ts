/** AU-22 COVERAGE fragment (W2-01 pattern). Add-only. */
const coverage: Readonly<Record<string, string>> = {
  'supplierPack.get': "attack — supplier-pack.attack.test.ts: B's supplier → NOT_FOUND; every other role FORBIDDEN",
  'supplierPack.pdf': "attack — supplier-pack.attack.test.ts: B's supplier → NOT_FOUND; every other role FORBIDDEN",
  'supplierPack.replyDraft': "attack — supplier-pack.attack.test.ts: B's supplier → NOT_FOUND; every other role FORBIDDEN",
};
export default coverage;
