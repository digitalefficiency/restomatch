/** AU-15 COVERAGE fragment (W2-01 pattern). Add-only. */
const coverage: Readonly<Record<string, string>> = {
  'suggestions.list': "isolation — suggestions.attack.test.ts: B's agreed prices never reach A; receiver/chef FORBIDDEN",
  'suggestions.acceptContractPrice': "attack — suggestions.attack.test.ts: a key with B's supplier or product → NOT_FOUND, owner only",
  'suggestions.dismiss': "attack — suggestions.attack.test.ts: a key with B's supplier or product → NOT_FOUND, owner and manager only",
  'suggestions.undo': "attack — suggestions.attack.test.ts: a key with B's supplier or product → NOT_FOUND; an accepted price only by the owner",
};
export default coverage;
