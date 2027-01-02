// The receiver's count, part way: three lines arrived, the fourth short. node count-cut.cjs <en|he> <out.png> <lines in the cut>
// ORDER: the id of the open order of HaSharon Produce. BASE, CLOCK: as in README.md.
// Start from an untouched delivery (fresh-count.sh): a screen that is opened again says "picking up where you left off".
const { chromium } = require('playwright');
(async () => { const [lang, out, lines] = process.argv.slice(2); const base = process.env.BASE; const po = process.env.ORDER; const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const c = await b.newContext({ viewport: { width: 390, height: 1100 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce', locale: lang === 'en' ? 'en-GB' : 'he-IL', timezoneId: 'Asia/Jerusalem' });
  await c.clock.install({ time: new Date(process.env.CLOCK) }); await c.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: base }]);
  const p = await c.newPage(); p.on('pageerror', (e) => console.log('ERR', e.message)); await p.goto(base + '/login', { waitUntil: 'networkidle' });
  const f = p.locator('form:has(input[type=password])'); await f.locator('input[type=email]').fill('receiver@kfar-hazeitim.test'); await f.locator('input[type=password]').fill(process.env.PASS || 'RestoMatch-Demo-2026!'); await f.locator('button[type=submit]').click(); await p.waitForURL(/dashboard/);
  await c.addCookies([{ name: 'rm_locale', value: lang, url: base }]); await p.goto(`${base}/dashboard/receiving/${po}`); await p.waitForTimeout(1500);
  const ok = p.locator('[data-testid=count-arrived]'); for (const i of [0, 1, 2]) { await ok.nth(i).tap(); await p.waitForTimeout(400); }
  await p.locator('[data-testid=count-edit]').nth(3).tap(); await p.waitForTimeout(600); await p.getByTestId('count-qty').fill(process.env.SHORT || '10'); await p.getByTestId('count-done').tap(); await p.waitForTimeout(1800);
  await p.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); }); await p.waitForTimeout(400);
  const top = await p.evaluate(() => { const h = [...document.querySelectorAll('main *')].find((x) => x.children.length === 0 && /^(HaSharon Produce|ירקות השרון)$/.test(x.textContent.trim())); return h.getBoundingClientRect().top; }); const row = await ok.nth(+lines - 1).evaluate((x) => (x.closest('li') || x.closest('[data-testid=count-line]') || x.parentElement.parentElement).getBoundingClientRect().bottom);
  const clip = { x: 0, y: Math.floor(top) - 14, width: 390, height: Math.ceil(row - top) + 14 }; await p.screenshot({ path: out, clip }); await p.screenshot({ path: out.replace('.png', '-full.png') }); console.log(lang, JSON.stringify(clip)); await b.close(); })().catch((e) => { console.error(e); process.exit(1); });
