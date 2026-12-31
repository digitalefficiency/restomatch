import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { chain } from '../lib/i18n/messages/chain';
import { DEMO_OWNER_EMAIL, DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql, loginViaMagicLink } from './helpers';

/**
 * UNSLOP-07 · the shared finish (items 16, 17 and 22 of docs/ux/unslop/AUDIT.he.md):
 *  - the page title is the name in the menu, 24/32, from the shared title;
 *  - no fading line, side stripe, tile around an icon or glow on the screens of the package;
 *  - the network page: two separate links, buttons without arrows, amounts in ink;
 *  - the homes of the manager and of the bookkeeper: the cards start on the line of the title.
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
    const say = (what: string, el: Element) => out.push(`${what}: <${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`);
    for (const el of document.querySelectorAll('main *')) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const css = getComputedStyle(el);
      // A thin bar with a gradient is the fading line; a blurred or radial layer is the glow.
      if (css.backgroundImage.includes('gradient') && (box.height <= 4 || css.backgroundImage.includes('radial'))) say('line or glow', el);
      const [start, end] = [parseFloat(css.borderLeftWidth), parseFloat(css.borderRightWidth)];
      if (Math.max(start, end) >= 2 && start !== end && box.height > 16) say('side stripe', el);
      // The other way to draw it: a narrow bar laid over the edge of a card. A menu's own mark of the current row stays.
      if (css.position === 'absolute' && box.width <= 8 && box.height >= 24 && css.backgroundColor !== 'rgba(0, 0, 0, 0)' && !el.closest('nav')) say('side bar', el);
      const icon = el.children.length === 1 && el.children[0]!.tagName === 'svg' && !el.textContent?.trim();
      const painted = css.backgroundColor !== 'rgba(0, 0, 0, 0)' || css.boxShadow !== 'none' || parseFloat(css.borderTopWidth) > 0;
      // A tile is a square drawn around an icon. A round mark is something else: the shared empty state has one (DS3).
      const square = Math.abs(box.width - box.height) < 3 && parseFloat(css.borderTopLeftRadius) < box.width / 2;
      if (icon && painted && square && box.width >= 28 && /^(SPAN|DIV)$/.test(el.tagName)) say('tile around an icon', el);
    }
    return out;
  });
}

const color = (el: Locator) => el.evaluate((node) => getComputedStyle(node).color);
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
        const type = await title.evaluate((el) => {
          const c = getComputedStyle(el);
          return `${c.fontSize}/${c.lineHeight} ${c.fontWeight}`;
        });
        expect(type, `the title of ${path}`).toBe('24px/32px 600');
        expect(await leftovers(page), path).toEqual([]);

        await prepare(page, locale, 390);
        await expect(title).toBeVisible();
        expect(await sideways(page), `sideways scroll on ${path} at 390`).toBeLessThanOrEqual(0);
        expect(await leftovers(page), `${path} at 390`).toEqual([]);
      }
      expect(errors).toEqual([]);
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
      const claimed = page.getByTestId('chain-kpis').getByTestId('chain-claimed');
      if (await claimed.count()) expect(await color(claimed.first()), 'asked from suppliers').toBe(ink);
      for (const row of await page.getByTestId('chain-branch-row').all()) expect(await color(row.locator('td').nth(2))).toBe(ink);

      expect(await axe(page)).toEqual([]);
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
      }
    });
  }
});
