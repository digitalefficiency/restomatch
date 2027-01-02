// Counts what a job costs a person on the running demo restaurant: presses, fields, screens, waits.
// Local only (see README.md). No password in here: it comes from DEMO_PASSWORD.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
// Sign-ins, pictures and walk notes: never committed (.gitignore).
const S = process.env.RM_OUT || path.join(__dirname, 'out');
for (const d of ['auth', 'shots', 'walk']) fs.mkdirSync(path.join(S, d), { recursive: true });
const BASE = process.env.RM_BASE || 'http://localhost:3310';
/** Seconds the browser's clock runs ahead of (or behind) this machine: only for a server with another clock. */
const OFFSET = Number(process.env.RM_OFFSET ?? 0) * 1000;
if (!['localhost', '127.0.0.1'].includes(new URL(BASE).hostname))
  throw new Error('RM_BASE must be this machine: the walks press real buttons.');
const VP = {
  desk: { width: 1440, height: 900 },
  desk1280: { width: 1280, height: 800 },
  phone: { width: 390, height: 844, touch: true },
  phoneS: { width: 360, height: 740, touch: true },
  tabP: { width: 820, height: 1180, touch: true },
  tabL: { width: 1180, height: 820, touch: true },
};
const INIT = `(() => {
  const OFF = ${OFFSET}; const R = Date;
  const P = new Proxy(R, {
    construct(t, a) { return a.length ? new t(...a) : new t(t.now() + OFF); },
    apply(t) { return new t(t.now() + OFF).toString(); },
    get(t, k) { if (k === 'now') return () => t.now() + OFF; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; },
  });
  try { globalThis.Date = P; R.prototype.constructor = P; } catch {}
  const w = window; w.__rm = { t0: 0, first: 0, what: '' };
  const vis = (n) => { const e = n.nodeType === 1 ? n : n.parentElement; if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  w.__rm.last = 0; w.__rm.log = [];
  const arm = () => { w.__rm.log = []; w.__rm.t0 = performance.now(); w.__rm.first = 0; w.__rm.what = ''; };
  addEventListener('click', arm, true); addEventListener('submit', () => { if (!w.__rm.t0) arm(); }, true);
  const start = () => new MutationObserver((ms) => {
    w.__rm.last = performance.now();
    if (!w.__rm.t0 || w.__rm.first) return;
    for (const m of ms) {
      const t = m.type === 'childList' ? (m.addedNodes[0] || m.target) : m.target;
      if (m.type === 'attributes' && /^(tabindex|data-focus|data-hover|data-scrolled|aria-describedby|data-rm-.*)$/.test(m.attributeName || '')) continue;
      if (!vis(t)) continue;
      w.__rm.first = performance.now();
      const e = t.nodeType === 1 ? t : t.parentElement;
      w.__rm.what = m.type + ':' + (m.attributeName || '') + ' ' + (e ? e.tagName.toLowerCase() + '.' + String(e.className && e.className.baseVal === undefined ? e.className : '').slice(0, 40) + ' «' + (e.textContent || '').trim().slice(0, 40) + '»' : '');
      return;
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  if (document.documentElement) start(); else addEventListener('DOMContentLoaded', start);
})();`;
const USERS = {
  owner: 'owner',
  manager: 'manager',
  bookkeeper: 'bookkeeper',
  receiver: 'receiver',
  chef: 'chef',
};

/** The browser that comes with the cloud session, when there is one: the repository's own Playwright looks for another build. */
const BROWSER =
  process.env.RM_CHROMIUM ||
  (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);

async function launch() {
  // Only this machine answers: no request of a walk reaches anyone outside.
  return chromium.launch({
    executablePath: BROWSER,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    ],
  });
}
async function open(browser, role, o = {}) {
  const v = VP[o.vp || 'desk'];
  const file = path.join(S, 'auth', `${role}${o.suffix || ''}.json`);
  const ctx = await browser.newContext({
    baseURL: BASE,
    viewport: { width: v.width, height: o.height || v.height },
    hasTouch: !!v.touch,
    isMobile: !!v.touch,
    deviceScaleFactor: o.scale || 1,
    locale: 'he-IL',
    timezoneId: 'Asia/Jerusalem',
    ...(role && fs.existsSync(file) ? { storageState: file } : {}),
    ...(o.ctx || {}),
  });
  await ctx.addInitScript(INIT);
  if (o.locale) await ctx.addCookies([{ name: 'rm_locale', value: o.locale, url: BASE }]);
  if (o.photos) {
    await ctx.route(/verify-placeholder\.supabase\.co/, async (r) => {
      const q = r.request();
      const u = new URL(q.url());
      const res = await fetch('http://127.0.0.1:3399' + u.pathname + u.search, {
        method: q.method(),
        headers: { 'content-type': q.headers()['content-type'] || '' },
        body: ['GET', 'HEAD'].includes(q.method()) ? undefined : q.postDataBuffer(),
      });
      await r.fulfill({
        status: res.status,
        headers: {
          'content-type': res.headers.get('content-type') || '',
          'access-control-allow-origin': '*',
        },
        body: Buffer.from(await res.arrayBuffer()),
      });
    });
  }
  // A letter's WhatsApp link opens an empty page here: nothing leaves this machine.
  await ctx.route(/wa\.me|whatsapp\.com/, (r) =>
    r.fulfill({ status: 200, contentType: 'text/html', body: '<title>whatsapp</title>' }),
  );
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errs = [];
  const reqs = [];
  page.__net = { n: 0 };
  const skip = (r) =>
    /\/_next\/static|\.(woff2?|png|svg|ico)(\?|$)|receiver-sw|_rsc=.*prefetch/.test(r.url()) ||
    r.headers()['next-router-prefetch'] === '1' ||
    r.headers()['purpose'] === 'prefetch';
  page.on('request', (r) => {
    if (!skip(r)) {
      r.__c = 1;
      page.__net.n += 1;
    }
  });
  const end = (r) => {
    if (r.__c) {
      r.__c = 0;
      page.__net.n -= 1;
    }
  };
  page.on('requestfinished', end);
  page.on('requestfailed', end);
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message.slice(0, 200)));
  page.on('response', (r) => {
    const u = r.url();
    if (u.includes('/api/'))
      reqs.push([r.status(), r.request().method(), u.replace(BASE, '').slice(0, 140)]);
  });
  return { ctx, page, errs, reqs };
}
async function signIn(browser, role, email, suffix = '') {
  if (!process.env.DEMO_PASSWORD)
    throw new Error(
      'Set DEMO_PASSWORD first (the demo password is in the README of the repository).',
    );
  const ctx = await browser.newContext({ baseURL: BASE });
  await ctx.addCookies([
    { name: 'rm_cookie_consent', value: 'necessary', url: BASE },
    { name: 'rm_locale', value: 'he', url: BASE },
  ]);
  const csrf = await (await ctx.request.get('/api/auth/csrf')).json();
  const r = await ctx.request.post('/api/auth/callback/credentials', {
    form: {
      email: email || `${USERS[role]}@kfar-hazeitim.test`,
      password: process.env.DEMO_PASSWORD,
      rememberMe: 'false',
      csrfToken: csrf.csrfToken,
      callbackUrl: '/dashboard',
    },
    maxRedirects: 0,
  });
  await ctx.storageState({ path: path.join(S, 'auth', `${role}${suffix}.json`) });
  const loc = r.headers()['location'];
  await ctx.close();
  return [r.status(), loc];
}
// Quiet: nothing in flight and the page unchanged for `ms`.
async function quiet(page, ms = 250, max = 15000) {
  if (!page.__net) {
    page.__net = { n: 0 };
  }
  const t = Date.now();
  while (Date.now() - t < max) {
    await page.waitForTimeout(60);
    if (page.__net.n > 0) continue;
    const q = await page
      .evaluate(() => ({
        since: performance.now() - ((window.__rm && window.__rm.last) || 0),
        ready: document.readyState,
        busy: !!document.querySelector(
          'main [aria-busy=true], main [data-skeleton], main .animate-pulse',
        ),
        empty: !(document.querySelector('main') || document.body).innerText.trim(),
      }))
      .catch(() => null);
    if (q && q.ready === 'complete' && q.since > ms && !q.busy && !q.empty) return Date.now() - t;
  }
  return -1;
}
// A counted walk.
class Walk {
  constructor(page, name) {
    this.page = page;
    this.name = name;
    this.n = { press: 0, field: 0, screen: 0 };
    this.log = [];
    this.last = '';
  }
  url() {
    return this.page.url().replace(BASE, '');
  }
  note(s) {
    this.log.push('   · ' + s);
  }
  async settle(ms = 250, max = 15000) {
    await quiet(this.page, ms, max);
    this.screen();
  }
  screen() {
    const p = this.url().split('?')[0];
    if (p !== this.last) {
      this.n.screen += 1;
      this.last = p;
      this.log.push(`[screen ${this.n.screen}] ${this.url()}`);
    }
  }
  async goto(u) {
    const t = Date.now();
    await this.page.goto(u);
    await this.settle();
    this.log.push(`   open ${u} ${Date.now() - t} ms`);
  }
  async press(loc, label, o = {}) {
    const l = typeof loc === 'string' ? this.page.locator(loc).first() : loc.first();
    await l.waitFor({ state: 'visible', timeout: 10000 });
    const inView = await l.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    });
    const before = this.url();
    const box = await l.boundingBox();
    const t = Date.now();
    await l.click(o.click || {});
    this.n.press += 1;
    await this.page.waitForTimeout(o.wait ?? 60);
    await this.settle(o.settle ?? 200);
    const r = await this.page.evaluate(() => window.__rm).catch(() => null);
    const fb = r && r.first && r.t0 ? Math.round(r.first - r.t0) : null;
    this.log.push(
      `   press ${this.n.press}: ${label}${inView ? '' : ' (had to scroll)'} [${box ? Math.round(box.width) + 'x' + Math.round(box.height) : '?'}] first sign ${fb === null ? '-' : fb + ' ms'} (${r && r.what ? r.what.slice(0, 70) : ''}) done ${Date.now() - t} ms${before !== this.url() ? ' → ' + this.url() : ''}`,
    );
  }
  async type(loc, text, label) {
    const l = typeof loc === 'string' ? this.page.locator(loc).first() : loc.first();
    await l.fill(text);
    this.n.field += 1;
    this.log.push(`   field ${this.n.field}: ${label} = ${text}`);
  }
  async shot(n, o = {}) {
    const f = path.join(S, 'shots', `${this.name}-${n}.png`);
    await this.page.screenshot({ path: f, fullPage: !!o.full });
    return f;
  }
  done() {
    const out = `# ${this.name}: presses ${this.n.press}, fields ${this.n.field}, screens ${this.n.screen}\n${this.log.join('\n')}\n`;
    fs.writeFileSync(path.join(S, 'walk', this.name + '.txt'), out);
    return out;
  }
}
// What a person meets in the window: visible text by position, and the controls.
async function outline(page, o = {}) {
  return page.evaluate(
    ({ max }) => {
      const out = [];
      const sel =
        'h1,h2,h3,button,a[href],input,select,textarea,[role=tab],[role=button],[role=status],[role=alert]';
      for (const e of document.querySelectorAll(sel)) {
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none') continue;
        if (e.closest('[aria-hidden=true],[inert]')) continue;
        out.push(
          `${Math.round(r.top + scrollY)}y ${Math.round(r.left)}x ${Math.round(r.width)}x${Math.round(r.height)} ${e.tagName.toLowerCase()}${e.getAttribute('role') ? '[' + e.getAttribute('role') + ']' : ''} «${(e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 90)}»${e.tagName === 'A' ? ' → ' + String(e.getAttribute('href')).slice(0, 70) : ''}${e.disabled ? ' (disabled)' : ''}`,
        );
      }
      return out.slice(0, max).join('\n');
    },
    { max: o.max || 200 },
  );
}
async function text(page, sel = 'main') {
  return page.evaluate(
    (s) => (document.querySelector(s) || document.body).innerText.replace(/\n{2,}/g, '\n'),
    sel,
  );
}
module.exports = { quiet, launch, open, signIn, Walk, outline, text, VP, BASE, S, OFFSET, USERS };
