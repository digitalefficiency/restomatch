// Owner, phone: decide four gaps, then look for the way to sending, then what came back.
const { launch, open, quiet, Walk } = require('./lib.cjs');
const M = (p, n = 300) =>
  p.evaluate((n) => document.querySelector('main').innerText.replace(/\s+/g, ' ').slice(0, n), n);
const sum = (w) => {
  const ms = w.log
    .map((l) => +(l.match(/done (\d+) ms/) || [])[1])
    .filter(Boolean)
    .map((x) => Math.max(0, x - 260));
  return { presses: w.n.press, screens: w.n.screen, longest: Math.max(...ms, 0) };
};
(async () => {
  const b = await launch();
  const { page } = await open(b, 'owner', { vp: 'phone', photos: true });
  let w = new Walk(page, 'job-owner-4');
  const bell = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('nav a, [role=navigation] a')]
        .filter((a) => /אישורים|לטיפולי|בית/.test(a.textContent))
        .map((a) => a.textContent.replace(/\s+/g, ' ').trim()),
    );
  await w.goto('/dashboard');
  await w.press(page.locator('main a').filter({ hasText: 'להחלטה' }), 'להחלטה');
  for (let i = 0; i < 4; i++) {
    await w.press(page.getByRole('button', { name: /^בקשת זיכוי/ }), 'בקשת זיכוי ' + (i + 1));
    await page.waitForTimeout(500);
  }
  console.log('owner 4 gaps', JSON.stringify(sum(w)));
  console.log('end:', await M(page, 500));
  console.log(
    'links on the end page:',
    await page.evaluate(() =>
      [...document.querySelectorAll('main a')].map(
        (a) => a.innerText.replace(/\s+/g, ' ').trim() + ' → ' + a.getAttribute('href'),
      ),
    ),
  );
  await w.shot('end');
  w.done();
  w = new Walk(page, 'job-owner-send');
  w.last = '/dashboard/approvals';
  await w.press(page.getByRole('link', { name: /^בית/ }), 'בית');
  await w.press(page.locator('main a').filter({ hasText: 'לשליחה' }), 'לשליחה');
  const all = page.getByRole('button', { name: /שלחו ל-\d+ ספקים/ });
  console.log('on', page.url().slice(21), await all.count());
  console.log('from the last decision to the letters', JSON.stringify(sum(w)));
  w = new Walk(page, 'job-owner-returned');
  await w.goto('/dashboard');
  const back = page.locator('main a').filter({ hasText: 'הוחזר החודש' });
  if (!(await back.count())) {
    console.log(
      'returned: nothing came back this month in this database, so home has no row to press',
    );
    await b.close();
    return;
  }
  await w.press(back, 'הוחזר החודש');
  console.log('1:', await M(page, 260));
  await w.press(
    page
      .getByRole('button', { name: /^הוחזרו/ })
      .or(page.getByRole('tab', { name: /^הוחזרו/ }))
      .or(page.locator('main a').filter({ hasText: /^הוחזרו/ })),
    'הוחזרו',
  );
  console.log('returned', JSON.stringify(sum(w)));
  await b.close();
})().catch((e) => {
  console.log('ERR', e.message.split('\n').slice(0, 2).join(' ').slice(0, 300));
  process.exit(1);
});
