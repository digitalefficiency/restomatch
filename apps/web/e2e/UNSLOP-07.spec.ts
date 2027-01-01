import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { chain } from '../lib/i18n/messages/chain';
import { DEMO_OWNER_EMAIL, DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql, loginViaMagicLink } from './helpers';

/**
 * UNSLOP-07 · the shared finish (items 16, 17 and 22 of docs/ux/unslop/AUDIT.he.md):
 *  - the page title is the name in the menu, 24/32, from the shared title;
 *  - no fading line, side stripe, tile around an icon or glow on the screens of the package, and none
 *    on the shared 404, no-access and sign-in message screens;
 *  - dates are written one way (30.12.2026), and no screen prints the raw text of a message;
 *  - the network page: two separate links, buttons without arrows, amounts in ink;
 *  - the homes of the manager and of the bookkeeper: the cards start on the line of the title.
 * One of a thing in words ("חשבונית אחת"): lib/i18n/messages/accounting/__tests__/one-of-a-thing.test.ts.
 */
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SECOND_BRANCH = `${DEMO_RESTAURANT_NAME} — סניף UNSLOP-07`;
const SCREENS = [
  '/dashboard/chain',
  '/dashboard/branches',
  '/dashboard/integrations',
  '/dashboard/exports',
  '/dashboard/recipes',
  '/dashboard/settings',
] as const;
/** Screens of the package that the menu does not list under their own name. */
const INNER = [
  '/dashboard/recipes/new',
  '/dashboard/settings?s=security',
  '/dashboard/settings?s=restaurant',
  '/dashboard/settings?s=letterhead',
  '/no-such-page',
] as const;

let secondId = '';
let billingId = '';

/** The network page needs two branches; the seed has one. */
test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    const [main] = await sql<{ id: string; billing: string | null }[]>`
      select id, billing_account_id as billing from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    if (!main) throw new Error('demo restaurant missing from the e2e DB');
    const [owner] = await sql<{ id: string }[]>`select id from users where email = ${DEMO_OWNER_EMAIL}`;
    if (!main.billing) {
      const [acct] = await sql<{ id: string }[]>`
        insert into billing_accounts (name, owner_user_id) values ('e2e UNSLOP-07', ${owner!.id}) returning id`;
      billingId = acct!.id;
      await sql`update restaurants set billing_account_id = ${billingId} where id = ${main.id}`;
    }
    const [second] = await sql<{ id: string }[]>`
      insert into restaurants (name, billing_account_id) values (${SECOND_BRANCH}, ${billingId || main.billing}) returning id`;
    secondId = second!.id;
    await sql`insert into memberships (user_id, restaurant_id, role) values (${owner!.id}, ${secondId}, 'owner')`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    if (secondId) await sql`delete from restaurants where id = ${secondId}`;
    if (billingId) {
      await sql`update restaurants set billing_account_id = null where billing_account_id = ${billingId}`;
      await sql`delete from billing_accounts where id = ${billingId}`;
    }
  } finally {
    await sql.end();
  }
});

async function prepare(page: Page, locale: 'he' | 'en', width: number) {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
}

/** What item 17 took down, as it would be drawn: one line per element that still draws it. */
async function leftovers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const NONE = 'rgba(0, 0, 0, 0)';
    const say = (what: string, el: Element) => out.push(`${what}: <${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`);
    // A thin bar with a gradient, lying or standing, is the fading line; a radial or a blurred layer is the glow.
    const lineOrGlow = (css: CSSStyleDeclaration, width: number, height: number) =>
      (css.backgroundImage.includes('gradient') && (Math.min(width, height) <= 4 || css.backgroundImage.includes('radial'))) || css.filter.includes('blur');
    // A narrow bar laid over the edge of a card is a stripe too.
    const bar = (css: CSSStyleDeclaration, width: number, height: number) =>
      css.position === 'absolute' && width <= 8 && height >= 24 && css.backgroundColor !== NONE;

    for (const el of document.querySelectorAll('main *')) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const css = getComputedStyle(el);
      // A menu's own mark of the current row stays (settings, on a computer).
      const inMenu = Boolean(el.closest('nav'));
      if (lineOrGlow(css, box.width, box.height)) say('line or glow', el);
      const [left, right] = [parseFloat(css.borderLeftWidth), parseFloat(css.borderRightWidth)];
      if (Math.max(left, right) >= 2 && left !== right && box.height > 16) say('side stripe', el);
      if (bar(css, box.width, box.height) && !inMenu) say('side bar', el);
      for (const pseudo of ['::before', '::after']) {
        const drawn = getComputedStyle(el, pseudo);
        if (drawn.content === 'none' || drawn.display === 'none') continue;
        const [width, height] = [parseFloat(drawn.width), parseFloat(drawn.height)];
        if (lineOrGlow(drawn, width, height)) say(`line or glow (${pseudo})`, el);
        if (bar(drawn, width, height) && !inMenu) say(`side bar (${pseudo})`, el);
      }
      const icon = el.children.length === 1 && el.children[0]!.tagName === 'svg' && !el.textContent?.trim();
      const painted = css.backgroundColor !== NONE || css.boxShadow !== 'none' || parseFloat(css.borderTopWidth) > 0;
      const square = Math.abs(box.width - box.height) < 3;
      // The one mark that stays is the round one of the shared empty state (EmptyState.tsx, DS3).
      const emptyState = el.matches('.size-9.rounded-full.border') && Boolean(el.nextElementSibling?.matches('p.font-semibold'));
      if (icon && painted && square && box.width >= 28 && !emptyState && /^(SPAN|DIV)$/.test(el.tagName)) say('tile around an icon', el);
    }
    return out;
  });
}

/** Item 22 as the screen shows it: a date that is not 30.12.2026 (English: 30/12/2026), or a message printed raw. */
async function badText(page: Page, locale: 'he' | 'en'): Promise<string[]> {
  // The food-cost card belongs to the month close (inventory/period-card.tsx); its package writes its dates.
  const text = await page.evaluate(() => {
    const main = document.querySelector('main')!.cloneNode(true) as HTMLElement;
    main.querySelectorAll('[data-testid^="food-cost"], input, textarea').forEach((el) => el.remove());
    return main.textContent ?? '';
  });
  const good = locale === 'he' ? /^\d{2}\.\d{2}\.\d{4}$/ : /^\d{2}\/\d{2}\/\d{4}$/;
  const dates = (text.match(/(?<![\d.,/])\d{1,4}([./-])\d{1,2}\1\d{2,4}(?![\d./])/g) ?? []).filter((d) => !good.test(d));
  const inWords = text.match(/\d{1,2} ב(?:ינו|פבר|מרץ|אפר|מאי|יוני|יולי|אוג|ספט|אוק|נוב|דצמ)[א-ת]*[׳']?/g) ?? [];
  const raw = text.match(/\{\w+(?:, plural[^}]*)?\}?/g) ?? [];
  return [...dates, ...inWords, ...raw];
}

/**
 * A warning the dev server also prints on `main`, now and then: React numbers the two closed "install the app"
 * sheets (lib/pwa/AppPwa.tsx) differently on the server. Only that generated id is let through.
 */
const installSheetIds = (error: string) => {
  const changed = error.split('\n').filter((line) => /^\s*[+-]\s{2,}\S/.test(line)); // two spaces: React's explanation has bullets, "- …"
  return /hydrated but some attributes/.test(error) && changed.length > 0 && changed.every((line) => /^\s*[+-]\s+aria-labelledby="_R_\w+_"$/.test(line));
};

const color = (el: Locator) => el.evaluate((node) => getComputedStyle(node).color);
const titleType = (title: Locator) =>
  title.evaluate((el) => {
    const c = getComputedStyle(el);
    return `${c.fontSize}/${c.lineHeight} ${c.fontWeight}`;
  });
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Serious and critical WCAG A/AA findings of the screen itself; the shell has its own specs. */
async function axe(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run('main', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

test.describe('owner', () => {
  test.use({ storageState: OWNER_STATE });

  for (const locale of ['he', 'en'] as const) {
    test(`the title is the menu's name at 24/32, and no line, stripe, tile or glow is left (${locale})`, async ({ page }) => {
      test.setTimeout(240_000);
      const errors = collectPageErrors(page);
      for (const path of SCREENS) {
        await prepare(page, locale, 1440);
        await page.goto(path);
        const title = page.getByRole('heading', { level: 1 });
        await expect(title).toHaveCount(1);
        const inMenu = page.locator('aside a[aria-current="page"]').first();
        await expect(title, `the title of ${path}`).toHaveText((await inMenu.innerText()).trim());
        expect(await titleType(title), `the title of ${path}`).toBe('24px/32px 600');
        expect(await leftovers(page), path).toEqual([]);
        expect(await badText(page, locale), path).toEqual([]);

        await prepare(page, locale, 390);
        await expect(title).toBeVisible();
        expect(await sideways(page), `sideways scroll on ${path} at 390`).toBeLessThanOrEqual(0);
        expect(await leftovers(page), `${path} at 390`).toEqual([]);
      }
      expect(errors.filter((e) => !installSheetIds(e))).toEqual([]);
    });

    test(`the inner screens and the 404 page are as clean (${locale})`, async ({ page }) => {
      test.setTimeout(180_000);
      for (const path of INNER) {
        for (const width of [1440, 390]) {
          await prepare(page, locale, width);
          await page.goto(path);
          const title = page.getByRole('heading', { level: 1 });
          await expect(title, `one title on ${path}`).toHaveCount(1);
          expect(await titleType(title), `the title of ${path}`).toBe('24px/32px 600');
          expect(await leftovers(page), `${path} at ${width}`).toEqual([]);
          expect(await badText(page, locale), `${path} at ${width}`).toEqual([]);
          expect(await sideways(page), `sideways scroll on ${path} at ${width}`).toBeLessThanOrEqual(0);
        }
      }
    });

    test(`the network page: two separate links, buttons without arrows, amounts in ink (${locale})`, async ({ page }) => {
      test.setTimeout(120_000);
      const t = chain[locale];
      await prepare(page, locale, 1440);
      await page.goto('/dashboard/chain');
      const manage = page.getByTestId('chain-manage-branches');
      const all = page.getByTestId('chain-open-matrix');
      await expect(manage).toHaveText(t.switcher.manageLink);
      await expect(all).toHaveText(t.matrix.open);
      await expect(manage).toHaveAttribute('href', '/dashboard/branches');
      // Two links with a separator between them, so they never read as one sentence.
      const line = (await manage.locator('xpath=../..').innerText()).replace(/\s+/g, ' ');
      expect(line).toContain(`${t.switcher.manageLink} · ${t.matrix.open}`);

      const switches = page.getByTestId('chain-switch');
      expect(await switches.count()).toBeGreaterThan(0);
      await expect(switches.locator('svg')).toHaveCount(0);

      const ink = await color(page.getByRole('heading', { level: 1 }));
      for (const id of ['chain-leak', 'chain-leak-pct', 'chain-open']) expect(await color(page.getByTestId(id)), id).toBe(ink);
      // Money asked from suppliers has not come back yet: ink, never green (items 15 and 17).
      expect(await color(page.getByTestId('chain-kpis').getByTestId('chain-claimed')), 'asked from suppliers').toBe(ink);
      const rows = page.getByTestId('chain-branch-row');
      expect(await rows.count()).toBeGreaterThanOrEqual(2);
      for (const row of await rows.all()) expect(await color(row.locator('td').nth(2))).toBe(ink);

      expect(await axe(page)).toEqual([]);

      // A long branch name shortens inside its row: it never makes the page wider than a phone.
      const names = page.getByTestId('chain-alerts-branch').locator('.truncate');
      expect(await names.count()).toBeGreaterThanOrEqual(2);
      await page.setViewportSize({ width: 390, height: 844 });
      // On a phone the two links stand on a line of their own, and no "·" is left at the end of the first line.
      const note = manage.locator('xpath=../preceding-sibling::span');
      expect(await note.innerText(), 'a separator with nothing after it').not.toContain('·');
      const [noteBox, manageBox, allBox] = [await note.boundingBox(), await manage.boundingBox(), await all.boundingBox()];
      expect(manageBox!.y, 'the links are on their own line').toBeGreaterThanOrEqual(noteBox!.y + noteBox!.height - 1);
      expect(allBox!.y, 'the two links stay together').toBe(manageBox!.y);
      await names.first().evaluate((el) => {
        el.textContent = 'כפר הזיתים והכרמים של משפחת אלמוג — ירושלים, מתחם התחנה הראשונה';
      });
      expect(await sideways(page), 'a long branch name on a phone').toBeLessThanOrEqual(0);
      await page.setViewportSize({ width: 1440, height: 900 });
      await all.click();
      await expect(page).toHaveURL(/\/dashboard\/chain\/matrix/);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(t.matrix.title);
    });
  }
});

test.describe('the other homes', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const role of ['manager', 'bookkeeper'] as const) {
    test(`the ${role}'s cards start on the line of the title, in both directions`, async ({ page }) => {
      test.setTimeout(120_000);
      const sql = e2eSql();
      try {
        await sql`delete from rate_limit_counters where key like ${'magiclink:%'}`;
      } finally {
        await sql.end();
      }
      await prepare(page, 'he', 1440);
      await loginViaMagicLink(page, `${role}@kfar-hazeitim.test`);
      for (const locale of ['he', 'en'] as const) {
        await prepare(page, locale, 1440);
        await page.goto('/dashboard');
        const cards = page.locator(`[data-home-blocks="${role}"]`);
        await expect(cards).toBeVisible();
        const title = page.getByRole('heading', { level: 1 });
        // The start edge: right in Hebrew, left in English.
        const edge = (el: Locator) =>
          el.evaluate((node) => {
            const b = node.getBoundingClientRect();
            return document.documentElement.dir === 'rtl' ? b.right : b.left;
          });
        expect(Math.abs((await edge(cards)) - (await edge(title))), `${role}, ${locale}`).toBeLessThanOrEqual(1);
        expect(await leftovers(page), `${role}'s home, ${locale}`).toEqual([]);

        // The no-access page, which both roles meet on the network page.
        expect((await page.goto('/dashboard/chain'))?.status()).toBe(403);
        await expect(page.getByTestId('forbidden-page')).toBeVisible();
        expect(await leftovers(page), `no access, ${locale}`).toEqual([]);
      }
    });
  }

  test('the sign-in messages have no stripe, and the "check your mail" page no tile', async ({ page }) => {
    for (const locale of ['he', 'en'] as const) {
      for (const width of [1440, 390]) {
        await prepare(page, locale, width);
        for (const path of ['/login/check-email?resent=1', '/login/check-email?error=1', '/reset?sent=1']) {
          await page.goto(path);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          expect(await leftovers(page), `${path} at ${width}, ${locale}`).toEqual([]);
          expect(await sideways(page), `sideways scroll on ${path} at ${width}`).toBeLessThanOrEqual(0);
        }
      }
    }
  });
});
