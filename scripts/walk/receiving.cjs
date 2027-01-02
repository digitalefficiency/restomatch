// Receiver, phone and tablet: order of ירקות השרון, 11 items. usage: receiving.cjs <phone|tabL> <short|all> <photo|nophoto>
const { launch, open, quiet, Walk, S } = require('./lib.cjs');
const PHOTO = process.env.RM_PHOTO; // any picture of an invoice, on this machine
const [vp, kind, ph] = process.argv.slice(2);
const q = {
  'בצל יבש': '20',
  'חסה ערבית': '20',
  חצילים: '9',
  כוסברה: '9',
  לימונים: '6.5',
  מלפפונים: '12',
  'עגבניות שרי': '15',
  פטרוזיליה: '17',
  'פלפל אדום': '9',
  'שום קלוף': '2.5',
  'תפוחי אדמה': '25',
};
(async () => {
  const b = await launch();
  const { page } = await open(b, 'receiver', { vp, photos: true });
  const w = new Walk(page, `job-recv-${vp}-${kind}-${ph}`);
  const b1 = (x) => page.getByRole('button', { name: x, exact: true }).last();
  const keys = async (s) => {
    for (const c of s) await w.press(b1(c === '.' ? 'נקודה עשרונית' : c), 'digit ' + c);
  };
  await w.goto('/dashboard');
  await w.press(page.getByRole('link', { name: 'התחלת קבלה' }), 'התחלת קבלה');
  await page.waitForTimeout(500);
  if (kind === 'short') {
    const pen = page
      .getByRole('button', { name: /חצילים/ })
      .filter({ hasNotText: 'הגיע' })
      .last();
    await w.press(
      page
        .locator(
          '[aria-label*="חצילים"][aria-label*="כמות"],[aria-label*="חצילים"][aria-label*="שינוי"]',
        )
        .or(pen)
        .last(),
      'pencil חצילים',
    );
    await page.waitForTimeout(400);
    await keys('7');
    await w.press(page.getByRole('button', { name: /^(אישור|שמירה)/ }).last(), 'confirm quantity');
    await page.waitForTimeout(400);
    await w.press(page.getByRole('button', { name: /סמנו את השאר/ }), 'סמנו את השאר');
  } else await w.press(page.getByRole('button', { name: /הכול הגיע כמו בהזמנה/ }), 'הכול הגיע');
  const f = page.getByLabel(/כמות שנספרה/);
  await f.first().waitFor();
  await page.waitForTimeout(500);
  const want = await f.evaluateAll((a) => a.map((e) => e.getAttribute('aria-label')));
  for (let i = 0; i < want.length; i++) {
    if (i) await w.press(f.nth(i), 'second line');
    await keys(q[Object.keys(q).find((z) => want[i].includes(z))]);
  }
  await w.press(b1('אישור הבדיקה'), 'אישור הבדיקה');
  await page.waitForTimeout(700);
  const counted = w.n.press;
  if (!(await page.getByText('לפני הסגירה').count())) {
    await w.press(page.getByTestId('close-receipt'), 'סגירת קבלת הסחורה');
    await page.waitForTimeout(500);
  } else console.log('the close sheet opened by itself');
  if (ph === 'nophoto') await w.press(b1('סגירה בלי מסמך'), 'סגירה בלי מסמך');
  else {
    await w.press(b1('צילום המסמך וסגירה'), 'צילום המסמך וסגירה');
    await page.waitForTimeout(600);
    const ch = page.waitForEvent('filechooser', { timeout: 5000 });
    await w.press(
      page.getByText('צלמו חשבונית', { exact: true }).last(),
      'צלמו חשבונית (camera opens)',
    );
    await (await ch).setFiles(PHOTO);
    const r = b1('קראו את החשבונית');
    await r.waitFor();
    await page.waitForTimeout(400);
    await w.press(r, 'קראו את החשבונית');
  }
  await page.getByText('קבלת הסחורה נסגרה').first().waitFor({ timeout: 9000 });
  await page.waitForTimeout(700);
  await w.shot('end');
  const slip = await page.evaluate(() => {
    const e = [...document.querySelectorAll('h2,h3,p,span')].find(
      (x) => /תעודת פערים/.test(x.textContent) && x.children.length === 0,
    );
    const bar = [...document.querySelectorAll('*')]
      .filter(
        (x) =>
          getComputedStyle(x).position === 'fixed' &&
          x.getBoundingClientRect().bottom >= innerHeight - 2 &&
          x.getBoundingClientRect().height < 260 &&
          x.getBoundingClientRect().height > 30,
      )
      .map((x) => Math.round(x.getBoundingClientRect().top));
    return {
      slipTop: e ? Math.round(e.getBoundingClientRect().top) : null,
      bars: bar,
      h: innerHeight,
    };
  });
  const ms = w.log
    .map((l) => +(l.match(/done (\d+) ms/) || [])[1])
    .filter(Boolean)
    .map((x) => Math.max(0, x - 260));
  console.log(
    vp,
    kind,
    ph,
    {
      presses: w.n.press,
      digits: w.log.filter((l) => /digit/.test(l)).length,
      toCounted: counted,
      screens: w.n.screen,
      longest: Math.max(...ms),
      sampled: want.length,
    },
    slip,
  );
  w.done();
  await b.close();
})().catch((e) => {
  console.log('ERR', e.message.split('\n').slice(0, 2).join(' ').slice(0, 300));
  process.exit(1);
});
