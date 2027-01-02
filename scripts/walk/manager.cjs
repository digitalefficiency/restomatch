// One clean measurement per job: presses, screens, longest wait after a press. Owner and manager; fresh morning.
const { launch, open, quiet, Walk } = require('./lib.cjs');
const fs = require('fs');
const sum = (w) => {
  const ms = w.log
    .map((l) => +(l.match(/done (\d+) ms/) || [])[1])
    .filter(Boolean)
    .map((x) => Math.max(0, x - 260));
  return {
    presses: w.n.press,
    screens: w.n.screen,
    longest: Math.max(...ms, 0),
    total: ms.reduce((a, b) => a + b, 0),
  };
};
const out = {};
const end = (name, w) => {
  out[name] = sum(w);
  w.done();
  console.log(name, JSON.stringify(out[name]));
};
(async () => {
  const b = await launch();
  const mgr = (async () => {
    const { page } = await open(b, 'manager', { vp: 'desk', photos: true });
    let w = new Walk(page, 'job-manager-gaps');
    await w.goto('/dashboard');
    await w.press(page.locator('main a').filter({ hasText: 'להחלטה' }), 'להחלטה');
    for (let i = 0; i < 2; i++)
      await w.press(page.getByRole('button', { name: /^בקשת זיכוי/ }), 'בקשת זיכוי ' + (i + 1));
    await page.waitForTimeout(500);
    end('manager 2 gaps', w);
    w = new Walk(page, 'job-manager-letters');
    await w.goto('/dashboard');
    await w.press(page.locator('main a').filter({ hasText: 'לשליחה' }), 'לשליחה');
    const all = page.getByRole('button', { name: /שלחו ל-\d+ ספקים/ });
    const n = +(await all.innerText()).match(/\d+/)[0];
    await w.press(all, 'שלחו ל-' + n);
    for (let i = 0; i < n; i++) {
      const wa = page
        .getByRole('button', { name: /שליחה בוואטסאפ/ })
        .or(page.getByRole('link', { name: /שליחה בוואטסאפ/ }))
        .first();
      if (!(await wa.count())) break;
      await w.press(wa, 'WA ' + (i + 1));
      await page.waitForTimeout(500);
    }
    end('manager letters ' + n, w);
  })();
  await mgr;
  await b.close();
})().catch((e) => {
  console.log('ERR', e.message.split('\n')[0]);
  process.exit(1);
});
