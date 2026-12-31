import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { he as catalogHe } from '../lib/i18n/messages/catalog/he';
import { he as navHe } from '../lib/i18n/messages/nav/he';
import { en as navEn } from '../lib/i18n/messages/nav/en';
import { he as suppliersHe } from '../lib/i18n/messages/suppliers/he';
import { he as teamHe } from '../lib/i18n/messages/team/he';
import { DEMO_OWNER_EMAIL, DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql } from './helpers';

/**
 * UNSLOP-06 · suppliers, the catalogue, contracts and the team (docs/ux/unslop/AUDIT.he.md, items 14, 16 and 18).
 *   - the supplier page: the sum once, at the top, with "איך הגענו לסכום?" under it; one filled
 *     green button; no "פעיל" tag; on a phone every number of the supplier list has its name;
 *   - the ledger: a tag marks the exception, a month in order has none;
 *   - the catalogue and the team: what moved under "⋯" is reached by keyboard and by touch, the
 *     list of the last row is not cut, and a deletion still asks first;
 *   - a page's title is its name in the menu; nothing scrolls sideways; axe (WCAG 2.1 AA) is clean.
 * The contract cards are checked in W2-12.spec.ts, which loads the contracts demo.
 */
test.use({ storageState: OWNER_STATE });

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const DESK = { viewport: { width: 1440, height: 900 } } as const;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } as const;
const RUN = Date.now().toString(36);
const ITEM = { sku: `U06-${RUN}`, name: `פריט בדיקה ${RUN}` };
const MEMBER = { email: `u06-${RUN}@kfar-hazeitim.test`, name: `עובד בדיקה ${RUN}` };

let suppliers: Array<{ id: string; name: string }> = [];

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    suppliers = await sql<Array<{ id: string; name: string }>>`
      select s.id, s.name from suppliers s join restaurants r on r.id = s.restaurant_id
      where r.name = ${DEMO_RESTAURANT_NAME} and s.active order by s.name`;
    expect(suppliers.length).toBeGreaterThan(1);
    // Rows of this spec alone, so that a deletion can be carried out to its end.
    await sql`
      insert into supplier_catalog_items (restaurant_id, supplier_id, supplier_sku, supplier_name_raw, unit, list_price)
      select restaurant_id, id, ${ITEM.sku}, ${ITEM.name}, 'ק"ג', 12.5 from suppliers where id = ${suppliers[0]!.id}`;
    const [user] = await sql<{ id: string }[]>`
      insert into users (email, name, email_verified) values (${MEMBER.email}, ${MEMBER.name}, now()) returning id`;
    await sql`
      insert into memberships (user_id, restaurant_id, role)
      select ${user!.id}, id, 'receiver' from restaurants where name = ${DEMO_RESTAURANT_NAME}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await sql`delete from supplier_catalog_items where supplier_sku = ${ITEM.sku}`;
    await sql`delete from memberships where user_id in (select id from users where email = ${MEMBER.email})`;
    await sql`delete from users where email = ${MEMBER.email}`;
  } finally {
    await sql.end();
  }
});

async function open(page: Page, path: string, locale: 'he' | 'en' = 'he') {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.goto(path, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle').catch(() => {});
}

/** The words of the filled green buttons a person sees in `scope`, by their computed colour. */
async function filledGreen(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const probe = document.createElement('i');
    probe.className = 'bg-primary-bold';
    document.body.append(probe);
    const green = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return [...root.querySelectorAll<HTMLElement>('a, button')]
      .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).backgroundColor === green)
      .map((el) => el.innerText.trim());
  });
}

/** The items of an open "⋯" that a person can't reach: cut, covered or out of the window. */
async function outOfReach(menu: Locator): Promise<string[]> {
  return menu.getByRole('menuitem').evaluateAll((els) =>
    els
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const inside = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        const hits = [
          [r.left + 3, r.top + 3],
          [r.right - 3, r.bottom - 3],
          [r.left + r.width / 2, r.top + r.height / 2],
        ].every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)));
        return !inside || !hits;
      })
      .map((el) => el.textContent ?? ''),
  );
}

/**
 * Now and then `next dev` gives the app's frame other generated ids (React's `useId`, "_R_…_") in the
 * browser than on the server, and React lists every pair, from the frame's own install sheets down.
 * That warning alone is left out: one attribute that differs and is not such an id keeps it. (React
 * also prints the text inside such an element, unchanged, as a "+" line without a name and "=".)
 */
function realErrors(errors: string[]): string[] {
  return errors.filter((text) => {
    if (!text.includes('A tree hydrated but some attributes')) return true;
    const changed = text.match(/^(?:- {2,}.+|\+ {2,}[\w-]+=.+)$/gm) ?? [];
    return changed.length === 0 || changed.some((line) => !/="_R_\w+_[\w-]*"$/.test(line));
  });
}

async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

async function seriousAxe(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: object, o: object) => Promise<{ violations: Array<{ id: string; impact: string | null }> }> };
    };
    const r = await w.axe.run(
      { exclude: [['[data-worker-banner]']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } },
    );
    return r.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => v.id);
  });
}

test.describe('desk', () => {
  test.use(DESK);

  test('item 14 · the supplier page: the sum once, one filled button, no "active" tag', async ({ page }) => {
    const errors = collectPageErrors(page);
    const filled = new Set<string>();
    for (const [i, s] of suppliers.entries()) {
      if (i > 2 && filled.size === 2) break; // Three suppliers at least, and one of each kind.
      await open(page, `/dashboard/suppliers/${s.id}`);
      await expect(page.getByTestId('supplier-overview')).toBeVisible();
      const main = page.locator('main');
      const title = main.getByRole('heading', { level: 1 });
      await expect(title).toHaveText(s.name);
      await expect(title).toHaveCSS('font-size', '24px');
      await expect(main.getByText('פעיל', { exact: true })).toHaveCount(0);

      const header = page.getByTestId('supplier-leak-header');
      const agorot = Number(await header.getAttribute('data-agorot'));
      if (agorot > 0) {
        const how = header.getByRole('link', { name: suppliersHe.overview.leakHow });
        await expect(how).toHaveAttribute('href', /#leak-card$/);
        // Under the sum, not touching it.
        const sum = (await header.locator('p').nth(1).boundingBox())!;
        expect((await how.boundingBox())!.y).toBeGreaterThanOrEqual(sum.y + sum.height - 1);
        // Further down only the lines it is made of (one line alone is the sum itself).
        if ((await page.getByTestId('supplier-leak-line').count()) > 1) {
          const amount = (agorot / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          expect((await main.innerText()).split(amount).length - 1, `${s.name}: ${amount}`).toBe(1);
        }
      }

      const waits = (await page.getByTestId('act-now-awaiting').count()) > 0;
      const primary = waits ? suppliersHe.overview.awaitingCta : suppliersHe.overview.newOrder;
      expect(await filledGreen(main), s.name).toEqual([primary]);
      filled.add(primary);
      // The order stays one click away also when something waits.
      await expect(main.getByRole('link', { name: suppliersHe.overview.newOrder })).toBeVisible();
    }
    expect([...filled].sort(), 'the demo has a supplier of each kind').toEqual(
      [suppliersHe.overview.awaitingCta, suppliersHe.overview.newOrder].sort(),
    );
    expect(realErrors(errors)).toEqual([]);
  });

  test('item 18 · the ledger: a tag for the exception, none for a month in order', async ({ page }) => {
    await open(page, '/dashboard/suppliers/ledger');
    const res = await page.request.get(
      `/api/trpc/suppliers.ledgerGrid?input=${encodeURIComponent(JSON.stringify({ json: { months: 6 } }))}`,
    );
    const grid = (await res.json()) as {
      result: { data: { json: { suppliers: Array<{ cells: Array<{ status: { kind: string } }> }> } } };
    };
    const kinds = grid.result.data.json.suppliers.flatMap((s) => s.cells.map((c) => c.status.kind));
    const cells = page.getByTestId('ledger-grid').locator('tbody td');
    await expect(cells).toHaveCount(kinds.length);
    const read = await cells.evaluateAll((tds) =>
      tds.map((td) => {
        const quiet = td.querySelector('.sr-only')?.textContent ?? '';
        return { quiet, seen: (td.textContent ?? '').replace(quiet, '') };
      }),
    );
    expect(kinds.filter((k) => k === 'matched').length, 'the demo has months in order').toBeGreaterThan(0);
    kinds.forEach((kind, i) => {
      const { quiet, seen } = read[i]!;
      // In order: a screen reader hears it, the eye sees the amounts alone.
      expect(quiet, `cell ${i} (${kind})`).toBe(kind === 'matched' ? suppliersHe.ledger.matched : '');
      expect(/חשבונית|פער/.test(seen), `cell ${i} (${kind}): ${seen}`).toBe(['open', 'pending', 'diff'].includes(kind));
    });
  });

  test('item 18 · the catalogue: one name once, and "⋯" by keyboard, whole also in the last row', async ({ page }) => {
    const errors = collectPageErrors(page);
    await open(page, '/dashboard/catalog');
    const table = page.locator('main table');
    const buttons = table.getByRole('button', { name: /^פעולות: / });
    await expect(buttons.first()).toBeVisible();
    // Nothing destructive stands in the open.
    await expect(table.getByRole('button', { name: catalogHe.item.delete })).toHaveCount(0);

    const names = await table
      .locator('tbody tr')
      .evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td:nth-child(2) [lang="he"]')].map((el) => (el.textContent ?? '').trim())));
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((n) => new Set(n).size !== n.length)).toEqual([]);

    const last = buttons.last();
    await last.focus();
    await page.keyboard.press('ArrowDown');
    const menu = page.getByRole('menu');
    const items = menu.getByRole('menuitem');
    await expect(items).toHaveText([catalogHe.item.edit, catalogHe.item.deactivate, catalogHe.item.delete]);
    // The page still slides to the last row: the list stays beside it, and ends up whole.
    await expect(items.first()).toBeFocused();
    await expect.poll(() => outOfReach(menu)).toEqual([]);
    await expect
      .poll(async () => {
        const [at, el] = [(await last.boundingBox())!, (await menu.boundingBox())!];
        return Math.min(Math.abs(el.y - at.y - at.height), Math.abs(at.y - el.y - el.height));
      })
      .toBe(4);
    await page.keyboard.press('End');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(last).toBeFocused();
    await last.click();
    await expect(items).toHaveCount(3);
    await page.mouse.wheel(0, -300);
    await expect(menu).toHaveCount(0);
    expect(realErrors(errors)).toEqual([]);
  });

  test('item 18 · the catalogue: turn off, turn on and delete through "⋯"; a deletion asks first', async ({ page }) => {
    await open(page, '/dashboard/catalog');
    await page.locator('#cat-search').fill(ITEM.sku);
    const row = page.locator('main table tbody tr').filter({ hasText: ITEM.sku });
    const menuButton = row.getByRole('button', { name: `פעולות: ${ITEM.name}` });
    const choose = async (label: string) => {
      await menuButton.click();
      await page.getByRole('menuitem', { name: label }).click();
    };
    await expect(row).toHaveCount(1);
    await page.getByLabel(catalogHe.browser.showInactive).check();
    await choose(catalogHe.item.deactivate);
    await expect(page.getByRole('status').filter({ hasText: catalogHe.item.deactivated }).first()).toBeVisible();
    await expect(row).toContainText(catalogHe.item.inactive);
    await choose(catalogHe.item.activate);
    await expect(page.getByRole('status').filter({ hasText: catalogHe.item.activated }).first()).toBeVisible();
    await expect(row).not.toContainText(catalogHe.item.inactive);

    await choose(catalogHe.item.delete);
    const question = page.getByRole('alertdialog');
    await expect(question).toContainText(ITEM.name);
    await question.getByRole('button', { name: catalogHe.item.keep }).click();
    await expect(question).toHaveCount(0);
    await expect(menuButton).toBeFocused();
    await expect(row).toHaveCount(1);

    await choose(catalogHe.item.delete);
    await question.getByRole('button', { name: catalogHe.item.delete }).click();
    await expect(row).toHaveCount(0);
    const sql = e2eSql();
    try {
      expect(await sql`select 1 from supplier_catalog_items where supplier_sku = ${ITEM.sku}`).toHaveLength(0);
    } finally {
      await sql.end();
    }
  });

  test('item 18 · the team: removal in "⋯", by keyboard; it asks first; not on the own row', async ({ page }) => {
    const errors = collectPageErrors(page);
    await open(page, '/dashboard/team');
    const row = (email: string) => page.locator('main li').filter({ hasText: email });
    await expect(row(DEMO_OWNER_EMAIL).getByRole('combobox').first()).toBeVisible();
    await expect(row(DEMO_OWNER_EMAIL).getByRole('button')).toHaveCount(0);

    const member = row(MEMBER.email);
    // A selected role waits for a choice of its own, so the menu is the row's only button.
    await expect(member.getByRole('button')).toHaveCount(1);
    const menuButton = member.getByRole('button', { name: `פעולות עבור ${MEMBER.email}` });
    await menuButton.focus();
    await page.keyboard.press('ArrowDown');
    const remove = page.getByRole('menuitem', { name: teamHe.members.remove });
    await expect(remove).toBeFocused();
    await expect.poll(() => outOfReach(page.getByRole('menu'))).toEqual([]);
    await page.keyboard.press('Enter');
    const question = page.getByRole('alertdialog');
    await expect(question).toContainText(MEMBER.name);
    await question.getByRole('button', { name: teamHe.members.cancel }).click();
    await expect(question).toHaveCount(0);
    await expect(menuButton).toBeFocused();

    const sql = e2eSql();
    const memberships = () =>
      sql`select 1 from memberships m join users u on u.id = m.user_id where u.email = ${MEMBER.email}`;
    try {
      expect(await memberships()).toHaveLength(1);
      await menuButton.click();
      await remove.click();
      await question.getByRole('button', { name: teamHe.members.removeCta }).click();
      await expect(member).toHaveCount(0);
      expect(await memberships()).toHaveLength(0);
    } finally {
      await sql.end();
    }
    expect(realErrors(errors)).toEqual([]);
  });
});

test.describe('phone', () => {
  test.use(PHONE);

  test('item 14 · every number of the supplier list has its name', async ({ page }) => {
    await open(page, '/dashboard/suppliers');
    const cards = page.locator('[data-mobile-cards] > li');
    await expect(cards.first()).toBeVisible();
    const count = await cards.count();
    const { phoneMonthSpend, phoneLeak, phoneOpen, nextDelivery, terms } = suppliersHe.table;
    for (const name of [phoneMonthSpend, phoneLeak, phoneOpen, `${nextDelivery}:`, `${terms}:`]) {
      await expect(cards.filter({ hasText: name }), name).toHaveCount(count);
    }
    expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
  });

  test('item 18 · "⋯" by touch, in the catalogue and in the team', async ({ page }) => {
    for (const [path, name, action, cancel] of [
      ['/dashboard/catalog', /^פעולות: /, catalogHe.item.delete, catalogHe.item.keep],
      ['/dashboard/team', /^פעולות עבור /, teamHe.members.remove, teamHe.members.cancel],
    ] as const) {
      await open(page, path);
      const button = page.locator('main li').getByRole('button', { name }).last();
      await button.tap();
      const menu = page.getByRole('menu');
      await expect.poll(() => outOfReach(menu), path).toEqual([]);
      const heights = await menu.getByRole('menuitem').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      expect(Math.min(...heights, (await button.boundingBox())!.height), path).toBeGreaterThanOrEqual(44);
      await menu.getByRole('menuitem', { name: action }).tap();
      const question = page.getByRole('alertdialog');
      await question.getByRole('button', { name: cancel }).tap();
      await expect(question).toHaveCount(0);
      await expect(button).toBeVisible();
      expect(await sidewaysScroll(page), path).toBeLessThanOrEqual(0);
    }
  });
});

for (const [locale, nav, device] of [
  ['he', navHe, DESK],
  ['en', navEn, PHONE],
] as const) {
  test.describe(`every screen · ${locale} ${device.viewport.width}`, () => {
    test.use(device);
    test('the title is the name in the menu; no raw text; nothing scrolls sideways; axe', async ({ page }) => {
      test.slow(); // Nine screens, each compiled by next dev on its first visit.
      const errors = collectPageErrors(page);
      for (const [path, title] of [
        ['/dashboard/suppliers', nav.links.suppliers],
        ['/dashboard/suppliers/ledger', nav.links.ledger],
        ['/dashboard/catalog', nav.links.catalog],
        ['/dashboard/catalog/mapping', nav.links.catalogMapping],
        ['/dashboard/contracts', nav.links.contracts],
        ['/dashboard/contracts?tab=thresholds', nav.links.contracts],
        ['/dashboard/products', nav.links.products],
        ['/dashboard/team', nav.links.team],
        [`/dashboard/suppliers/${suppliers[0]!.id}`, null],
      ] as const) {
        await open(page, path, locale);
        const main = page.locator('main');
        const h1 = main.getByRole('heading', { level: 1 });
        await expect(h1, path).toHaveCount(1);
        if (title) await expect(h1, path).toHaveText(title);
        // A count given as text instead of a number leaves its pattern on the screen.
        expect(await main.innerText(), path).not.toMatch(/, plural|\{\w+\}|undefined|NaN/);
        expect(await sidewaysScroll(page), path).toBeLessThanOrEqual(0);
        expect(await seriousAxe(page), path).toEqual([]);
      }
      expect(realErrors(errors)).toEqual([]);
    });
  });
}
