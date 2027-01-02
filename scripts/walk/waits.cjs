// The waits that were still missing: owner's way to the letters, chef's order, unread invoice, branch switch.
const { launch, open, quiet, Walk, S } = require('./lib.cjs');
const PHOTO = process.env.RM_PHOTO; // any picture of an invoice, on this machine
const sum = (w) => {
  const ms = w.log
    .map((l) => +(l.match(/done (\d+) ms/) || [])[1])
    .filter(Boolean)
    .map((x) => Math.max(0, x - 260));
  return { presses: w.n.press, screens: w.n.screen, longest: Math.max(...ms, 0) };
};
const run = (n, f) =>
  f().catch((e) =>
    console.log(n, 'ERR', e.message.split('\n').slice(0, 2).join(' ').slice(0, 260)),
  );
(async () => {
  const b = await launch();
  const chef = async () => {
    const { page } = await open(b, 'chef', { vp: 'phone' });
    const w = new Walk(page, 'job-chef-order');
    await w.goto('/dashboard');
    await w.press(page.getByRole('link', { name: /^הזמנות/ }).last(), 'הזמנות');
    await w.press(
      page
        .getByRole('link', { name: 'הזמנה חדשה' })
        .or(page.getByRole('button', { name: 'הזמנה חדשה' })),
      'הזמנה חדשה',
    );
    await w.press(page.getByRole('button', { name: 'ירקות השרון' }), 'ירקות השרון');
    await w.press(page.getByRole('button', { name: 'כמו בפעם הקודמת' }), 'כמו בפעם הקודמת');
    await w.press(page.getByRole('button', { name: 'המשך לסקירה' }), 'המשך לסקירה');
    await w.press(page.getByRole('button', { name: /^שלחו ל/ }).last(), 'שלחו');
    console.log('chef order', JSON.stringify(sum(w)), page.url().slice(21));
    w.done();
  };
  const bk = async () => {
    const { page } = await open(b, 'bookkeeper', { vp: 'desk', photos: true });
    const w = new Walk(page, 'job-bk-unread');
    await w.goto('/dashboard/inbox');
    const t = Date.now();
    await page.locator('input[type=file]').first().setInputFiles(PHOTO);
    const l = page.getByRole('link', { name: /פתחו את החשבונית/ });
    await l.first().waitFor({ timeout: 15000 });
    console.log('unread: upload until the link', Date.now() - t, 'ms');
    w.n.press += 1;
    await w.press(l, 'פתחו את החשבונית');
    console.log(
      'bk unread',
      JSON.stringify(sum(w)),
      await page.evaluate(
        () => [...document.querySelectorAll('main input')].filter((i) => i.disabled).length,
      ),
      'fields off',
    );
    w.done();
  };
  const sw = async () => {
    const { page } = await open(b, 'owner', { vp: 'desk' });
    const w = new Walk(page, 'job-switch');
    await w.goto('/dashboard/invoices?month=-1');
    await w.press(page.getByRole('button', { name: /כפר הזיתים/ }).first(), 'switcher');
    await page.waitForTimeout(300);
    const o = page
      .getByRole('menuitem', { name: /חיפה/ })
      .or(page.getByRole('option', { name: /חיפה/ }))
      .or(page.getByRole('menuitemradio', { name: /חיפה/ }))
      .or(page.getByRole('button', { name: /חיפה/ }));
    await w.press(o.last(), 'חיפה');
    await page.waitForTimeout(800);
    console.log('switch', JSON.stringify(sum(w)), page.url().slice(21));
    w.done();
  };
  await Promise.all([run('chef', chef), run('bk', bk), run('switch', sw)]);
  await b.close();
})();
