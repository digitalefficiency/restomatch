// Signs the five demo users in once; the walks reuse the sessions (out/auth).
const { launch, signIn } = require('./lib.cjs');
(async () => {
  const b = await launch();
  for (const r of ['owner', 'manager', 'bookkeeper', 'receiver', 'chef'])
    console.log(r, await signIn(b, r));
  await b.close();
})();
