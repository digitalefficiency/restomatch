import { expect, test, type Page } from '@playwright/test';
import { he as lHe } from '../lib/i18n/messages/landing/he';
import { en as lEn } from '../lib/i18n/messages/landing/en';
import { he as mHe } from '../lib/i18n/messages/marketing/he';
import { en as mEn } from '../lib/i18n/messages/marketing/en';

/**
 * UNSLOP-01 · the public site without decoration (docs/ux/unslop/AUDIT.he.md items 2-7).
 */
const SITE = ['/', '/product', '/pricing', '/about'] as const;
const COPY = { he: { l: lHe, m: mHe }, en: { l: lEn, m: mEn } } as const;
type Lang = keyof typeof COPY;

async function open(page: Page, path: string, locale: Lang, width: number) {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
  await page.goto(path, { waitUntil: 'load' });
}

for (const locale of ['he', 'en'] as const) {
  const { l, m } = COPY[locale];

  test.describe(`UNSLOP-01 · ${locale}`, () => {
    for (const path of SITE) {
      test(`${path}: no decoration, no red amounts, no sideways scroll`, async ({ page }) => {
        for (const width of [1440, 390]) {
          await open(page, path, locale, width);
          const main = page.locator('main');
          await expect(main.locator('h1')).toBeVisible();
          await expect(
            main.locator('.flow-stream, .leak-gradient, .rm-grid, .bg-clip-text, [class*="shadow-glow"], [class*="-blob"]'),
          ).toHaveCount(0);
          const redAmounts = await main.evaluate((el) =>
            [...el.querySelectorAll<HTMLElement>('p, span')]
              .filter((n) => n.childElementCount === 0 && /₪\s?\d|\d\s?₪/.test(n.textContent ?? ''))
              .filter((n) => {
                const [r = 0, g = 0, b = 0] = (getComputedStyle(n).color.match(/\d+/g) ?? []).map(Number);
                return r > 120 && r > g * 2 && r > b * 2;
              })
              .map((n) => n.textContent),
          );
          expect(redAmounts).toEqual([]);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow).toBeLessThanOrEqual(0);
        }
      });
    }

    test('one name per destination: the leak check and the demo', async ({ page }) => {
      await open(page, '/', locale, 1440);
      await expect(page.locator('header').getByRole('link', { name: m.shell.nav.demo, exact: true })).toHaveAttribute('href', '/showcase');
      await expect(page.locator('header').getByRole('link', { name: l.hero.ctaPrimary })).toBeVisible();
      const footer = page.locator('footer').getByRole('link', { name: l.hero.ctaPrimary });
      const inHeader = page.locator('header').getByRole('link', { name: l.hero.ctaPrimary });
      expect(await footer.getAttribute('href')).toBe(await inHeader.getAttribute('href'));
    });

    test('pricing: said once, buttons at one height, VAT beside the price', async ({ page }) => {
      for (const width of [1440, 1024]) {
        await open(page, '/pricing', locale, width);
        await expect(page.getByTestId('all-plans')).toHaveText(m.pricing.allPlans);
        const ladder = page.getByTestId('pricing-ladder');
        await expect(ladder.getByText(m.pricing.core)).toHaveCount(0);
        await expect(ladder.getByText(m.pricing.features.integrations)).toHaveCount(1);
        await expect(page.getByTestId('plan-chain')).toContainText(m.pricing.allOfPro);
        await expect(page.getByTestId('plan-trial').getByRole('listitem')).toHaveCount(3);
        await expect(page.getByTestId('plan-pro')).toContainText(m.pricing.restaurantSingle);

        const boxes = await ladder.locator('[data-testid^="cta-"]').evaluateAll((els) =>
          els.map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, height: r.height }; }),
        );
        expect(boxes).toHaveLength(4);
        for (const box of boxes) {
          expect(Math.abs(box.top - boxes[0]!.top)).toBeLessThanOrEqual(1);
          expect(Math.abs(box.height - boxes[0]!.height)).toBeLessThanOrEqual(1);
        }
        for (const key of ['basic', 'pro', 'chain']) {
          const fits = await page.getByTestId(`price-${key}`).evaluate((el) => {
            const card = el.parentElement!.getBoundingClientRect();
            const vat = el.querySelector('[data-testid="plus-vat"]')!.getBoundingClientRect();
            const row = el.getBoundingClientRect();
            return vat.left >= card.left && vat.right <= card.right && vat.top >= row.top && el.scrollWidth <= el.clientWidth;
          });
          expect(fits, `${key} at ${width}`).toBe(true);
        }
      }
    });

    test('pricing on a phone keeps everything a plan includes in its card', async ({ page }) => {
      await open(page, '/pricing', locale, 390);
      await expect(page.getByTestId('all-plans')).toBeHidden();
      for (const key of ['trial', 'pro', 'chain']) {
        const card = page.getByTestId(`m-plan-${key}`);
        await expect(card).toContainText(m.pricing.core);
        for (const feature of Object.values(m.pricing.features)) await expect(card).toContainText(feature);
      }
    });

    test('the calculator shows both results in one card', async ({ page }) => {
      await open(page, '/pricing', locale, 1440);
      const results = page.getByTestId('roi-results');
      await expect(results).toContainText(m.roi.monthlyLeak);
      await expect(results).toContainText(m.roi.breakevenTitle);
    });
  });
}
