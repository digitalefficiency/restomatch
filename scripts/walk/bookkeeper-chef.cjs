// Bookkeeper and chef: presses, screens, longest wait.
const { launch, open, quiet, Walk, text } = require('./lib.cjs');
const fs = require('fs');
const sum = (w) => {
  const ms = w.log
    .map((l) => +(l.match(/done (\d+) ms/) || [])[1])
    .filter(Boolean)
    .map((x) => Math.max(0, x - 260));
  return {
    presses: w.n.press,
    fields: w.n.field,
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
const M = (p, n = 300) =>
  p.evaluate((n) => document.querySelector('main').innerText.replace(/\s+/g, ' ').slice(0, n), n);
(async () => {
  const b = await launch();
  const bk = async () => {
    const { page } = await open(b, 'bookkeeper', {
      vp: 'desk',
      photos: true,
      ctx: { acceptDownloads: true },
    });
    let w = new Walk(page, 'job-bk-file');
    await w.goto('/dashboard/close?month=2026-11');
    await w.press(page.locator('main a').filter({ hasText: 'עברו לייצוא' }), 'עברו לייצוא');
    await w.press(page.getByText('החודש הקודם', { exact: true }), 'החודש הקודם');
    const d = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
    await w.press(page.getByRole('button', { name: /הורידו קובץ/ }), 'הורידו קובץ');
    const f = await d;
    console.log('file', f && f.suggestedFilename());
    end('bk file', w);
    w = new Walk(page, 'job-bk-missing');
    await w.goto('/dashboard/close');
    await w.press(page.locator('main a').filter({ hasText: 'פתחו את הכרטסת' }), 'פתחו את הכרטסת');
    console.log('ledger:', await M(page, 200));
    end('bk missing by the button (dead end)', w);
    w = new Walk(page, 'job-bk-missing2');
    await w.goto('/dashboard/close');
    await w.press(page.locator('main a').filter({ hasText: 'מסמכים חסרים' }), 'מסמכים חסרים');
    await w.press(page.getByRole('button', { name: /בקשו מהספק/ }), 'בקשו מהספק');
    await page.waitForTimeout(400);
    console.log('asks:', (await M(page, 900)).slice(200));
    console.log(
      await page.evaluate(() =>
        [...document.querySelectorAll('main a,main button')]
          .map((e) => e.innerText.replace(/\s+/g, ' ').trim())
          .filter((x) => /וואטסאפ|מייל|העתק/.test(x)),
      ),
    );
    end('bk missing by the small link', w);
  };
  const chef = async () => {
    const { page } = await open(b, 'chef', { vp: 'phone' });
    let w = new Walk(page, 'job-chef-price');
    await w.goto('/dashboard');
    console.log('chef home', await M(page, 400));
    const rise = page.locator('main a').filter({ hasText: /סטייק|עלה|מחיר/ });
    if (!(await rise.count())) {
      console.log('chef price: no price went up in this database, so home has no row to press');
      return;
    }
    await w.press(rise, 'price rise');
    end('chef price', w);
    console.log('→', page.url().slice(21));
  };
  await Promise.all(
    [bk(), chef()].map((p) =>
      p.catch((e) =>
        console.log('ERR', e.message.split('\n').slice(0, 3).join(' | ').slice(0, 300)),
      ),
    ),
  );
  await b.close();
})();
