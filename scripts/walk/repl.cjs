// A browser that stays open between my steps. POST JS to http://127.0.0.1:4555 ; `p` holds named pages.
const http = require('http');
const lib = require('./lib.cjs');
const path = require('path');
(async () => {
  let browser = await lib.launch();
  const P = {}; // name -> {ctx,page,errs,reqs,w}
  const api = {
    ...lib,
    P,
    get browser() {
      return browser;
    },
    async start(name, role, o = {}) {
      if (P[name]) await P[name].ctx.close().catch(() => {});
      P[name] = await lib.open(browser, role, o);
      P[name].w = new lib.Walk(P[name].page, name);
      return P[name];
    },
    async shot(name, n, o = {}) {
      const f = path.join(lib.S, 'shots', `${name}-${n}.png`);
      await P[name].page.screenshot({ path: f, fullPage: !!o.full, clip: o.clip });
      return f;
    },
    async relaunch() {
      await browser.close().catch(() => {});
      browser = await lib.launch();
      for (const k of Object.keys(P)) delete P[k];
    },
  };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  http
    .createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', async () => {
        const out = [];
        const log = (...a) =>
          out.push(
            a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x, null, 1))).join(' '),
          );
        try {
          const r = await Promise.race([
            new AsyncFunction(
              'api',
              'log',
              'P',
              'require',
              `const {start,shot,outline,text,quiet,open,Walk}=api; ${body}`,
            )(api, log, P, require),
            new Promise((_, j) =>
              setTimeout(() => j(new Error('step timed out after 100 s')), 100000),
            ),
          ]);
          if (r !== undefined) log(r);
        } catch (e) {
          log('ERROR ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n'));
        }
        res.end(out.join('\n') + '\n');
      });
    })
    .listen(4555, '127.0.0.1', () => console.log('ready'));
})();
