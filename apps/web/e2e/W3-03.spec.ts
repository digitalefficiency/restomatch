import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { decode, encode } from 'next-auth/jwt';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql } from './helpers';

/**
 * W3-03b · the app-wide PWA, without the receiving pages (released later):
 * the manifest (scope /dashboard, start_url a 200 inside it, no shortcuts, POST share target), the
 * share page (never a 404; text → order capture; empty share → calm card), the
 * server fallback for the share POST, and /dashboard/settings/notifications
 * (receiver: field events only, no ₪, 56 px controls; storage not deployed yet →
 * an honest "coming soon"), and the installed launch (controlled online; offline a
 * receiver's own kept "היום", or the offline page). Receiver on a phone, Hebrew. Axe wcag22aa clean.
 */
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const RECEIVER = 'receiver@kfar-hazeitim.test';
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

let cookies: Awaited<ReturnType<import('@playwright/test').BrowserContext['cookies']>> = [];
/** The receiver's branch: part of the stamp on what their phone keeps. */
let restaurantId = '';
test.beforeAll(async ({ browser }) => {
  const sql = e2eSql();
  try {
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    restaurantId = r!.id;
  } finally {
    await sql.end();
  }
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.locator('form:has(#password) [name=email]').fill(RECEIVER);
  await page.locator('#password').fill(process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!');
  await page.locator('form:has(#password) button[type=submit]').click();
  await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
  cookies = await ctx.cookies();
  await ctx.close();
});

test.beforeEach(async ({ page }) => {
  const url = test.info().project.use.baseURL!;
  await page.context().addCookies([
    { name: 'rm_locale', value: 'he', url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.context().addCookies(cookies);
});

async function axeSerious(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      { exclude: [['nextjs-portal']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } },
    );
    return res.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

test('the manifest is app-wide with a POST share target and no per-device shortcuts', async ({ page, request }) => {
  const res = await request.get('/pwa/manifest.webmanifest');
  expect(res.ok()).toBe(true);
  const m = await res.json();
  expect(m.scope).toBe('/dashboard');
  expect(m.share_target).toMatchObject({ action: '/dashboard/share/receive', method: 'POST' });
  expect(m.shortcuts).toBeUndefined();
  // The launch: start_url answers 200 itself (no 308 out of scope), on a path inside the scope.
  const launch = await page.request.get(m.start_url, { maxRedirects: 0 });
  expect(launch.status()).toBe(200);
  expect(new URL(launch.url()).pathname.startsWith(m.scope)).toBe(true);
});

test('an empty or expired share is a calm card, never a 404', async ({ page }) => {
  const res = await page.goto('/dashboard/share?id=000000000000000000000000');
  expect(res?.status()).toBe(200);
  await expect(page.getByTestId('share-page')).toHaveAttribute('data-route', 'empty');
  await expect(page.getByRole('link', { name: 'למסך הבית' })).toBeVisible();
  expect(await page.locator('main').innerText()).not.toContain('₪');
  expect(await axeSerious(page)).toEqual([]);
});

test('shared text without a worker reaches the order capture flow (server fallback)', async ({ page }) => {
  // The share sheet's POST, as the server sees it when no worker answers.
  const res = await page.request.post('/dashboard/share/receive', { multipart: { text: 'עגבניות 5 ק״ג' }, maxRedirects: 0 });
  expect(res.status()).toBe(303);
  const to = new URL(res.headers().location!, 'http://x');
  expect(to.pathname).toBe('/dashboard/share');
  expect(to.searchParams.get('text')).toBe('עגבניות 5 ק״ג');
  await page.goto(`${to.pathname}${to.search}`);
  // Order capture on → it opens there (the receiver gets the forward card); off → the share page keeps the text.
  await expect(page.locator('[data-testid="share-forward"], [data-testid="share-page"][data-route="orderText"]').first()).toBeVisible();
  await expect(page.getByText('עגבניות 5 ק״ג').first()).toBeVisible();
});

test('notification settings: field events only for the receiver, honest about storage', async ({ page }) => {
  const res = await page.goto('/dashboard/settings/notifications');
  expect(res?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 2, name: 'התראות' })).toBeVisible();
  await expect(page.getByTestId('push-unavailable')).toBeVisible();
  await expect(page.getByText('משלוחים היום (06:00)')).toBeVisible();
  await expect(page.getByText('חשבוניות שמחכות לאישור')).toHaveCount(0);
  const enable = page.getByRole('button', { name: 'הפעלת התראות בטלפון הזה' });
  await expect(enable).toBeVisible();
  expect((await enable.boundingBox())!.height).toBeGreaterThanOrEqual(56);
  expect(await page.locator('main').innerText()).not.toContain('₪');
  expect(await axeSerious(page)).toEqual([]);
});

const cutWorkers = (route: Route) => (route.request().serviceWorker() ? route.abort('internetdisconnected') : route.fallback());
/**
 * No connection, also for the service workers. In the browser build that Playwright installs on GitHub (Chromium 148)
 * `setOffline` holds for them only until the first page change: after it, a worker reaches the server again.
 */
async function goOffline(context: BrowserContext) {
  await context.route('**/*', cutWorkers);
  await context.setOffline(true);
}
async function goOnline(context: BrowserContext) {
  await context.unroute('**/*', cutWorkers);
  await context.setOffline(false);
}

test('the installed app launches controlled, and with nothing kept its offline launch is the offline page', async ({ page, context }) => {
  test.setTimeout(120_000);
  // The app-wide registration, as AppPwa makes it (the receiverPwa flag is off for this tenant).
  await page.goto('/dashboard/settings/notifications');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/receiver-sw.js', { scope: '/dashboard' });
    await navigator.serviceWorker.ready;
  });
  // The launch page itself is in the registration's scope: it gets a controller.
  await page.goto('/dashboard?source=pwa');
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? ''), { timeout: 30_000 })
    .toContain('/receiver-sw.js');
  // That page is the receiver's "היום", which keeps a copy of itself (UNSLOP-08). Let it, then
  // empty the phone: this test is a launch with nothing kept.
  await expect
    .poll(() => page.evaluate(async () => Boolean(await caches.match('/dashboard', { cacheName: 'rm-receiver-snapshot-v1' }))), { timeout: 30_000 })
    .toBe(true);
  await page.evaluate(() => caches.delete('rm-receiver-snapshot-v1'));
  // No signal: the launch shows the offline page, never the browser's error; its one
  // action retries the launch (every role can open it, not every role can open receiving).
  await goOffline(context);
  try {
    await page.goto('/dashboard?source=pwa');
    await expect(page.getByRole('heading', { name: 'אין חיבור לאינטרנט' })).toBeVisible();
    await expect(page.locator('a.retry')).toHaveAttribute('href', '/dashboard?source=pwa');
  } finally {
    await goOnline(context);
  }
  await page.evaluate(async () => {
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
  });
});

/** Both registrations, as AppPwa + ReceiverPwa make them, all active. */
async function registerBoth(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/receiver-sw.js', { scope: '/dashboard' });
    await navigator.serviceWorker.register('/receiver-sw.js', { scope: '/dashboard/receiving' });
    await navigator.serviceWorker.ready;
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      regs.map(
        (r) =>
          new Promise<void>((done) => {
            const sw = r.installing ?? r.waiting ?? r.active;
            if (!sw || sw.state === 'activated') return done();
            sw.addEventListener('statechange', () => sw.state === 'activated' && done());
          }),
      ),
    );
  });
}

/** The live login stamp this signed-in page wrote on mount (claimSharesFor): {userId, exp}. */
async function loginStamp(page: Page): Promise<{ userId: string; exp: number }> {
  let stamp: { userId: string; exp: number } | null = null;
  await expect
    .poll(async () => {
      stamp = await page.evaluate(async () => {
        const r = await caches.match('/__share/owner', { cacheName: 'rm-share-v1' });
        return r ? r.json() : null;
      });
      return stamp?.userId ?? '';
    }, { timeout: 30_000 })
    .not.toBe('');
  return stamp!;
}

/**
 * What the page keeps, owner-stamped "<userId>:<restaurantId>:<role>": the receiving list, and
 * /dashboard. The page keeps the second for a receiver only; here it is always put, so the
 * tests also show what the worker does when it is there under someone else's stamp.
 */
async function putBoard(page: Page, ownerUserId: string, role = 'receiver') {
  await page.evaluate(async (stamp) => {
    const snap = await caches.open('rm-receiver-snapshot-v1');
    const put = (path: string, title: string) =>
      snap.put(path, new Response(`<!doctype html><title>board</title><meta charset="utf-8"><h1>${title}</h1>`, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    await put('/dashboard/receiving', 'לוח הקבלה (שמור)');
    await put('/dashboard', 'היום (שמור)');
    await snap.put('/dashboard/receiving/__snapshot-owner', new Response(stamp));
  }, `${ownerUserId}:${restaurantId}:${role}`);
}

async function cleanUp(page: Page) {
  await page.evaluate(async () => {
    await caches.delete('rm-receiver-snapshot-v1');
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
  });
}

test("a receiver's cold offline start opens their own \"היום\"", async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard/settings/notifications');
  await registerBoth(page);
  const me = await loginStamp(page);
  expect(me.exp).toBeGreaterThan(Date.now());
  await putBoard(page, me.userId);
  await goOffline(context);
  try {
    await page.goto('/dashboard?source=pwa');
    await expect(page.getByRole('heading', { name: 'היום (שמור)' })).toBeVisible();
    await page.goto('/dashboard/receiving?source=pwa');
    await expect(page.getByRole('heading', { name: 'לוח הקבלה (שמור)' })).toBeVisible();
  } finally {
    await goOnline(context);
  }
  await cleanUp(page);
});

test("an owner's or a manager's home never opens from the copy: their cold offline start leads to the receiving list", async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard/settings/notifications');
  await registerBoth(page);
  const me = await loginStamp(page);
  for (const role of ['owner', 'manager']) {
    await putBoard(page, me.userId, role);
    await goOffline(context);
    try {
      await page.goto('/dashboard?source=pwa');
      await expect(page.getByRole('heading', { name: 'אין חיבור לאינטרנט' }), role).toBeVisible();
      await expect(page.getByRole('heading', { name: 'היום (שמור)' }), role).toHaveCount(0);
      const retry = page.locator('a.retry');
      await expect(retry, role).toHaveAttribute('href', '/dashboard/receiving?source=pwa');
      await retry.click();
      await expect(page.getByRole('heading', { name: 'לוח הקבלה (שמור)' }), role).toBeVisible();
    } finally {
      await goOnline(context);
    }
  }
  await cleanUp(page);
});

test("the previous user's board never shows offline: lapsed login, no login stamp, or another user's board", async ({ page, context }) => {
  test.setTimeout(180_000);
  await page.goto('/dashboard/settings/notifications');
  await registerBoth(page);
  const me = await loginStamp(page);
  const cases: Array<{ name: string; board: string; login: { userId: string; exp: number } | null }> = [
    { name: 'login lapsed without sign-out', board: me.userId, login: { userId: me.userId, exp: Date.now() - 1000 } },
    { name: 'no login stamp at all', board: me.userId, login: null },
    { name: "someone else's board", board: 'previous-user', login: me },
  ];
  for (const c of cases) {
    // Set up from a plain file of this site: a signed-in page may still be writing its own login stamp.
    await page.goto('/pwa/offline.html');
    await putBoard(page, c.board);
    await page.evaluate(async (login) => {
      const share = await caches.open('rm-share-v1');
      if (login) await share.put('/__share/owner', new Response(JSON.stringify(login), { headers: { 'content-type': 'application/json' } }));
      else await share.delete('/__share/owner');
    }, c.login);
    await goOffline(context);
    try {
      await page.goto('/dashboard?source=pwa');
      await expect(page.getByRole('heading', { name: 'אין חיבור לאינטרנט' }), c.name).toBeVisible();
      await expect(page.locator('a.retry'), c.name).toHaveAttribute('href', '/dashboard?source=pwa');
      await expect(page.getByRole('heading', { name: 'היום (שמור)' }), c.name).toHaveCount(0);
      // Straight to the board's URL: still never the board.
      await page.goto('/dashboard/receiving?source=pwa');
      await expect(page.getByRole('heading', { name: 'אין חיבור לאינטרנט' }), c.name).toBeVisible();
      await expect(page.getByRole('heading', { name: 'לוח הקבלה (שמור)' }), c.name).toHaveCount(0);
    } finally {
      await goOnline(context);
    }
  }
  await cleanUp(page);
});

test('a signed-in /login visit never pushes the offline-board gate past the real login end', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard/settings/notifications');
  const onDashboard = await loginStamp(page);
  // The signed-in "continue / switch user" screen mounts the session guard too.
  await page.goto('/login');
  await expect(page.locator('form[data-rm-logout]')).toBeVisible();
  await page.waitForLoadState('networkidle');
  const afterLogin = await loginStamp(page);
  expect(afterLogin.userId).toBe(onDashboard.userId);
  // Same login, same end: never "now + 24 h".
  expect(afterLogin.exp).toBe(onDashboard.exp);
});

test('a lapsed session that keeps its cookie lands on the signed-out sign-in screen, which drops its board', async ({ page, context }) => {
  test.setTimeout(180_000);
  await page.goto('/dashboard/settings/notifications');
  await registerBoth(page);
  const me = await loginStamp(page);
  await putBoard(page, me.userId);
  // A real lapse keeps the cookie: the same token, signed in 25 h ago without "remember me".
  // The jwt callback empties it, and Auth.js answers {"user":{},"expires":…}, not null.
  const saved = await context.cookies();
  const base = test.info().project.use.baseURL!;
  const name = 'authjs.session-token';
  const current = saved.find((c) => c.name === name);
  expect(current, 'the receiver session cookie').toBeTruthy();
  const secret = process.env.AUTH_SECRET ?? 'e2e-only-secret-32-characters-long!!';
  const token = await decode({ token: current!.value, secret, salt: name });
  expect(token?.userId ?? token?.sub).toBeTruthy();
  const lapsed = await encode({ token: { ...token, loginAt: Date.now() - 25 * 3600_000, rememberMe: false }, secret, salt: name });
  await context.addCookies([{ name, value: lapsed, url: base, httpOnly: true, sameSite: 'Lax' }]);
  try {
    const answer = await (await page.request.get('/api/auth/session')).json();
    expect(answer?.user?.id ?? null).toBeNull(); // signed out per the server, cookie still there
    await page.goto('/login');
    await expect(page.locator('#password')).toBeVisible(); // the signed-out screen
    await expect
      .poll(() => page.evaluate(async () => ({
        snapshot: (await caches.keys()).includes('rm-receiver-snapshot-v1'),
        stamp: Boolean(await caches.match('/__share/owner', { cacheName: 'rm-share-v1' })),
      })), { timeout: 30_000 })
      .toEqual({ snapshot: false, stamp: false });
    await goOffline(context);
    try {
      await page.goto('/dashboard?source=pwa');
      await expect(page.getByRole('heading', { name: 'אין חיבור לאינטרנט' })).toBeVisible();
      await expect(page.locator('a.retry')).toHaveAttribute('href', '/dashboard?source=pwa');
      await page.goto('/dashboard/receiving?source=pwa');
      await expect(page.getByRole('heading', { name: 'לוח הקבלה (שמור)' })).toHaveCount(0);
    } finally {
      await goOnline(context);
    }
  } finally {
    await context.clearCookies();
    await context.addCookies(saved);
  }
  await page.goto('/dashboard/settings/notifications');
  await cleanUp(page);
});

test("a live session's server answer carries a user id, so the signed-out purge keeps its board", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard/settings/notifications');
  await registerBoth(page);
  const me = await loginStamp(page);
  await putBoard(page, me.userId);
  // The signed-out purge asks the server; for a live session the answer has a user id (purgeSnapshotIfSignedOut keeps).
  const purged = await page.evaluate(async () => {
    const res = await fetch('/api/auth/session', { cache: 'no-store' });
    const body = await res.json();
    return !(body && body.user && typeof body.user.id === 'string' && body.user.id);
  });
  expect(purged).toBe(false);
  await page.goto('/dashboard/settings/notifications');
  expect(
    await page.evaluate(async () => (await caches.keys()).includes('rm-receiver-snapshot-v1')),
  ).toBe(true);
  await cleanUp(page);
});
