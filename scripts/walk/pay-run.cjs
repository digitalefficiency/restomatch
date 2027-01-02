// Bookkeeper pays seven invoices, from home to "paid".
const { launch, open, quiet, Walk } = require('./lib.cjs');
(async () => {
  const b = await launch();
  const { page } = await open(b, 'bookkeeper', { vp: 'desk' });
  const w = new Walk(page, 'job-bk-pay');
  await w.goto('/dashboard');
  await w.press(page.locator('main a').filter({ hasText: 'לריצה' }), 'לריצה');
  const top = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h2')].find((e) => /ניתן לשלם/.test(e.textContent));
    const c = document.querySelector('main table input[type=checkbox]');
    return {
      head: Math.round(h.getBoundingClientRect().top),
      firstBox: Math.round(c.getBoundingClientRect().top),
      window: innerHeight,
    };
  });
  console.log('where the list starts', top);
  const c = page.locator('main table input[type=checkbox]');
  const n = await c.count();
  for (let i = 0; i < n; i++) await w.press(c.nth(i), 'box ' + (i + 1));
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(300);
  await w.shot('boxes');
  await w.press(page.getByRole('button', { name: 'סמנו כשולמו…' }), 'סמנו כשולמו…');
  await page.waitForTimeout(500);
  await w.press(page.locator('dialog[open] button[type=submit]'), 'סמנו כשולמו');
  await page.waitForTimeout(900);
  const ms = w.log
    .map((l) => +(l.match(/done (\d+) ms/) || [])[1])
    .filter(Boolean)
    .map((x) => Math.max(0, x - 260));
  console.log({
    presses: w.n.press,
    screens: w.n.screen,
    longest: Math.max(...ms),
    said: await page.evaluate(
      () =>
        [...document.querySelectorAll('[role=status]')]
          .map((e) => e.innerText.replace(/\s+/g, ' '))
          .filter(Boolean)[0],
    ),
  });
  w.done();
  await b.close();
})().catch((e) => {
  console.log('ERR', e.message.split('\n').slice(0, 2).join(' ').slice(0, 300));
  process.exit(1);
});
