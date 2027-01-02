import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { he } from '../lib/i18n/messages/showcase/he';
import { en } from '../lib/i18n/messages/showcase/en';
import { he as oHe } from '../lib/i18n/messages/overview/he';
import { en as oEn } from '../lib/i18n/messages/overview/en';
import { he as aHe } from '../lib/i18n/messages/approvals/he';
import { en as aEn } from '../lib/i18n/messages/approvals/en';

/**
 * UNSLOP-02 · the demo looks like the product.
 *
 *   - the opening page: four screens by their menu names, no numbering, no tags;
 *   - "deliveries" is out of the menu and its address opens the demo's opening page;
 *   - the home is the product's home (title, sample line, two cards, the counts line);
 *   - the approvals page is the product's card "who decides what", and one list of decisions by role;
 *   - dates as the product writes them: dots in Hebrew, slashes in English;
 *   - plain words, in Hebrew and in English;
 *   - one filled button per screen, no sideways scroll, no serious axe finding, at 390 and 1440.
 */

const AXE_SOURCE = readFileSync(
  createRequire(import.meta.url).resolve('axe-core/axe.min.js'),
  'utf8',
);
type Locale = 'he' | 'en';
const M = { he, en } as const;
const O = { he: oHe, en: oEn } as const;
const A = { he: aHe, en: aEn } as const;
const SCREENS = [
  '/showcase',
  '/showcase/dashboard',
  '/showcase/dashboard/invoices',
  '/showcase/dashboard/suppliers/sup-avi',
  '/showcase/receiver',
  '/showcase/approvals',
];

async function open(page: Page, path: string, locale: Locale = 'he') {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.goto(path, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function axeSerious(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: {
        run: (
          c: Document,
          o: object,
        ) => Promise<{ violations: { id: string; impact: string | null }[] }>;
      };
    };
    const r = await w.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    });
    return r.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .map((v) => v.id);
  });
}

/** Buttons and links painted in the primary colour, inside the page and its header. */
const filledButtons = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 'bg-primary';
    document.body.append(probe);
    const primary = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return Array.from(
      document.querySelectorAll<HTMLElement>('header a, header button, main a, main button'),
    )
      .filter((el) => el.offsetParent !== null && getComputedStyle(el).backgroundColor === primary)
      .map((el) => el.textContent?.trim());
  });

/** Left and right edge of the content (inside the padding) of the bar, the page and the foot. */
const edges = (page: Page) =>
  page.evaluate(() =>
    ['header > div', 'main', 'footer > div'].map((sel) => {
      const el = document.querySelector<HTMLElement>(sel)!;
      const box = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return [box.left + parseFloat(cs.paddingLeft), box.right - parseFloat(cs.paddingRight)];
    }),
  );

for (const locale of ['he', 'en'] as const) {
  const m = M[locale];

  test.describe(`UNSLOP-02 · ${locale}`, () => {
    test('the opening page lists four screens by their menu names, without numbers or tags', async ({
      page,
    }) => {
      await open(page, '/showcase', locale);
      const main = page.locator('main');
      await expect(main.locator('h1')).toHaveText(m.index.title);
      const cards = page.locator('[data-testid^="demo-card-"]');
      await expect(cards).toHaveCount(4);
      await expect(cards.locator('h2')).toHaveText([
        m.layout.nav.receiver,
        m.layout.nav.dashboard,
        m.layout.nav.invoices,
        m.layout.nav.approvals,
      ]);
      await expect(main).not.toContainText(/0[1-5]/);
      await expect(page.getByTestId('demo-index-cta')).toHaveText(m.endCard.ctaPilot);
    });

    test('the menu has the four screens, and deliveries leads to the opening page', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page, '/showcase/deliveries', locale);
      await expect(page).toHaveURL(/\/showcase$/);
      await expect(page.locator('header nav a')).toHaveText([
        m.layout.nav.receiver,
        m.layout.nav.dashboard,
        m.layout.nav.invoices,
        m.layout.nav.approvals,
      ]);
      await expect(page.locator('a[href*="deliveries"]')).toHaveCount(0);
    });

    test('the home is the product home on the sample month', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page, '/showcase/dashboard', locale);
      await expect(page.locator('main h1')).toHaveText(O[locale].homeTitle.owner);
      await expect(page.getByTestId('sample-badge')).toHaveText(m.dashboard.sample);
      const hero = page.getByTestId('leak-hero');
      await expect(hero).toContainText(
        locale === 'he'
          ? '35 חשבוניות נבדקו, ב-13 מהן נמצא פער, ו-7 עוד בבדיקה'
          : '35 invoices checked, a gap found in 13 of them, 7 still being checked',
      );
      // Side by side, as in the product.
      const [a, b] = [await hero.boundingBox(), await page.getByTestId('needs-you').boundingBox()];
      expect(Math.abs((a?.y ?? 0) - (b?.y ?? 99))).toBeLessThan(4);
    });

    test('an invoice opens with the plain words, and its scan says how sure the read was', async ({
      page,
    }) => {
      await open(page, '/showcase/dashboard/invoices', locale);
      await page
        .locator('main button', { hasText: 'INV-7821' })
        .or(page.getByRole('button', { name: /INV-7821/ }))
        .first()
        .click();
      const detail = page.getByTestId('demo-invoice-detail');
      await expect(detail).toBeVisible();
      await expect(detail).not.toContainText(/OCR|variance/i);
      await expect(detail).toContainText(
        locale === 'he' ? 'קריאת החשבונית, 94% ביטחון' : 'Invoice reading, 94% confidence',
      );
    });

    test('the approvals page: the product\'s rows, what blocks payment, and decisions by role', async ({
      page,
    }) => {
      const a = A[locale].whoDecides;
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page, '/showcase/approvals', locale);
      const main = page.locator('main');
      await expect(main.locator('h1')).toHaveText(a.title);
      await expect(main).toContainText(a.lede);

      const rows = page.getByTestId('demo-who-decides').locator('tbody tr');
      expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-rule-id')))).toEqual([
        'duplicate-invoice',
        'large-invoice-without-po',
        'no-order-small',
        'consolidated',
        'unordered-item-significant',
        'severity-block',
        'cumulative-large',
        'cumulative-medium',
        'minor-info',
        'fallback',
      ]);
      await expect(rows.nth(0)).toContainText(a.rows.duplicate);
      await expect(rows.nth(3)).toContainText(a.rows.consolidated);
      await expect(rows.nth(1)).toContainText('5,000');
      await expect(page.getByTestId('demo-blocks-list').locator('li')).toHaveCount(5);

      const log = page.getByTestId('demo-decisions');
      await expect(log.getByTestId('demo-decision')).toHaveCount(8);
      await expect(log).toContainText(
        locale === 'he' ? 'נוסף לבקשת הזיכוי' : 'Added to credit request',
      );
      const date = locale === 'he' ? /^\d{2}\.\d{2}\.\d{4} · \d{2}:\d{2}$/ : /^\d{2}\/\d{2}\/\d{4} · \d{2}:\d{2}$/;
      for (const cell of await log.locator('tbody tr td:first-child').allInnerTexts())
        expect(cell.trim()).toMatch(date);

      // No person's name, and none of the old page's words, numbering or accordions.
      await expect(main).not.toContainText(
        /נועה|שיינוס|Noa|Shinus|מנהל משמרת|shift manager|PO\b|WhatsApp alert|התראת|אושר|נדחה|0[1-6]$/,
      );
      await expect(main.locator('[aria-expanded]')).toHaveCount(0);

      // On a phone the cards are one under the other, and every decision is there.
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(log.getByTestId('demo-decision-phone').filter({ visible: true })).toHaveCount(8);
      const [table, blocks] = [
        await page.getByTestId('demo-who-decides').boundingBox(),
        await page.getByTestId('demo-blocks-list').boundingBox(),
      ];
      expect(blocks!.y).toBeGreaterThan(table!.y + table!.height);
    });

    test('the supplier page writes its dates as the product does', async ({ page }) => {
      await open(page, '/showcase/dashboard/suppliers/sup-avi', locale);
      const main = page.locator('main');
      await expect(main).toContainText(locale === 'he' ? /\d{2}\.\d{2}\.\d{4} · / : /\d{2}\/\d{2}\/\d{4} · /);
      if (locale === 'en') await expect(main).not.toContainText(/\d{2}\.\d{4}/);
    });

    for (const width of [390, 1440]) {
      test(`every screen: one filled button, no sideways scroll, axe clean (${width})`, async ({
        page,
      }) => {
        test.setTimeout(180_000);
        await page.setViewportSize({ width, height: 900 });
        // Fade-ins would be measured half way.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        for (const path of SCREENS) {
          await open(page, path, locale);
          expect((await filledButtons(page)).length, `${path}: filled buttons`).toBeLessThanOrEqual(
            1,
          );
          const over = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          expect(over, `${path}: sideways scroll`).toBeLessThanOrEqual(0);
          expect(await axeSerious(page), path).toEqual([]);
          // The bar, the page and the foot share both edges (the receiving wizard is a narrow form).
          if (path !== '/showcase/receiver') {
            const [bar, main, foot] = await edges(page);
            expect(main, `${path}: page edges against the bar`).toEqual(bar);
            expect(foot, `${path}: foot edges against the bar`).toEqual(bar);
          }
          // The screen's name in the menu is not cut.
          const cut = await page
            .getByTestId('demo-picker')
            .locator('span')
            .evaluate((el) => el.scrollWidth - el.clientWidth);
          expect(cut, `${path}: menu name cut`).toBeLessThanOrEqual(0);
        }
      });
    }
  });
}
