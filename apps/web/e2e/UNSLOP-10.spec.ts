import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { CONSENT_FORCE_COOKIE, COOKIE_INVENTORY } from '../lib/cookieConsent';
import { marketing } from '../lib/i18n/messages/marketing';
import { LEGAL_LINKS } from '../lib/legal/registry';

/**
 * UNSLOP-10 · items 8 and 9 of docs/ux/unslop/AUDIT.he.md.
 *
 *  8. No cookie window while there is nothing to ask consent for. That it comes back by itself
 *     with the first non-essential cookie is proved in lib/legal/__tests__/cookie-inventory.test.ts;
 *     here the test cookie stands for that day.
 *  9. One box at the top of the legal pages says that they are a draft; no tag after the clauses.
 */
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const LANGS = ['he', 'en'] as const;
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } } as const;
const WINDOW = '[data-consent]';

// Every test here is a first visit: a new browser, no sign-in and no cookie.
test.use({ storageState: { cookies: [], origins: [] } });

const base = () => test.info().project.use.baseURL!;

async function visit(page: Page, path: string, lang: (typeof LANGS)[number], cookies: Record<string, string> = {}) {
  await page.context().clearCookies();
  // Hebrew is the default, so a Hebrew first visit carries no cookie at all.
  const jar = Object.entries({ ...(lang === 'en' ? { rm_locale: 'en' } : {}), ...cookies });
  if (jar.length) await page.context().addCookies(jar.map(([name, value]) => ({ name, value, url: base() })));
  await page.goto(path, { waitUntil: 'load' });
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await page.waitForLoadState('networkidle').catch(() => {});
}

/** The room that the window takes: `--consent-h` (unset reads as 0) and the space added under the page. */
const consentRoom = (page: Page) =>
  page.evaluate(() => ({
    height: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--consent-h')) || 0,
    padding: document.body.style.paddingBottom,
  }));

async function axeSerious(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; impact: string | null }[] }> };
    };
    const r = await axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
      // The wide tables of /privacy and /cookies on a phone: older than this package, reported in its pull request.
      rules: { 'scrollable-region-focusable': { enabled: false } },
    });
    return r.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => v.id);
  });
}

for (const [size, viewport] of Object.entries(SIZES)) {
  test.describe(`8 · no cookie window · ${size}`, () => {
    test.use({ viewport, isMobile: size === 'phone', hasTouch: size === 'phone' });

    test('a first visit shows no window and leaves --consent-h at 0', async ({ page }) => {
      for (const lang of LANGS) {
        for (const path of ['/', '/showcase', '/login']) {
          await visit(page, path, lang);
          await expect(page.locator(WINDOW), `${lang} ${path}`).toHaveCount(0);
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await page.waitForTimeout(300); // the old window came up once the page had scrolled past its main button
          await expect(page.locator(WINDOW), `${lang} ${path}, scrolled to the end`).toHaveCount(0);
          expect(await consentRoom(page), `${lang} ${path}`).toEqual({ height: 0, padding: '' });
        }
      }
    });

    test('with something to ask, the window is back; a choice closes it for good', async ({ page }) => {
      for (const lang of LANGS) {
        const texts = marketing[lang].cookie;
        for (const [path, placement] of [['/', 'floating'], ['/login', 'inline']] as const) {
          await visit(page, path, lang, { [CONSENT_FORCE_COOKIE]: '1' });
          const consent = page.getByRole('region', { name: texts.label });
          if (placement === 'floating') await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await expect(consent, `${lang} ${path}`).toBeVisible();
          await expect(consent).toHaveAttribute('data-consent', placement);
          const height = Math.round((await consent.boundingBox())!.height);
          await expect.poll(async () => (await consentRoom(page)).height).toBe(placement === 'floating' ? height : 0);

          await consent.getByRole('button', { name: texts.necessary }).click();
          await expect(page.locator(WINDOW)).toHaveCount(0);
          await expect.poll(() => consentRoom(page)).toEqual({ height: 0, padding: '' });
          await page.reload();
          await expect(page.locator(WINDOW), `${lang} ${path}, after the choice`).toHaveCount(0);
        }
      }
    });

    test('"cookie settings" at the foot of the page opens the list of cookies', async ({ page }) => {
      const link = LEGAL_LINKS.find((l) => l.id === 'cookieSettings')!;
      for (const lang of LANGS) {
        for (const path of ['/', '/login', '/cookies']) {
          await visit(page, path, lang);
          await page.getByRole('link', { name: link.label[lang], exact: true }).last().click();
          await expect(page).toHaveURL(/\/cookies#cookie-settings$/);
          const heading = page.getByRole('heading', { name: marketing[lang].legal.cookies.s2.heading });
          // On the screen, and not under the site's fixed header.
          await expect
            .poll(async () => {
              const header = (await page.getByRole('banner').boundingBox())!;
              const box = await heading.boundingBox();
              return Boolean(box && box.y >= header.y + header.height && box.y + box.height <= viewport.height / 2);
            }, `${lang} from ${path}`)
            .toBe(true);
          const rows = page.locator('#cookie-settings tbody tr');
          await expect(rows).toHaveCount(COOKIE_INVENTORY.length);
          await expect(rows.locator('td:first-child')).toHaveText(COOKIE_INVENTORY.map((c) => c.name));
        }
      }
    });
  });

  test.describe(`9 · one draft warning · ${size}`, () => {
    test.use({ viewport, isMobile: size === 'phone', hasTouch: size === 'phone' });

    test('one box above the title, in the approved words; no stripe, no tag', async ({ page }) => {
      const WORDS = {
        he: 'זו טיוטה שעוד לא נבדקה משפטית. אין להסתמך עליה.',
        en: 'This is a draft that has not been legally reviewed yet. Do not rely on it.',
      };
      for (const lang of LANGS) {
        for (const path of ['/privacy', '/terms', '/cookies']) {
          await visit(page, path, lang);
          const note = page.getByRole('note');
          await expect(note, `${lang} ${path}`).toHaveCount(1);
          await expect(note).toHaveText(WORDS[lang]);
          const box = (await note.boundingBox())!;
          const title = (await page.getByRole('heading', { level: 1 }).boundingBox())!;
          expect(box.y + box.height, `${lang} ${path}: the box is above the title`).toBeLessThanOrEqual(title.y);
          const sides = await note.evaluate((el) => {
            const s = getComputedStyle(el);
            return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth];
          });
          expect(new Set(sides), `${lang} ${path}: the same thin line on every side`).toEqual(new Set(['1px']));
          expect(await page.locator('main').innerText()).not.toMatch(/לאימות|pending legal/i);
          expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
          expect(await axeSerious(page), `${lang} ${path}`).toEqual([]);
        }
      }
    });
  });
}

test('8 · the public pages write only listed cookies and call no other host', async ({ page }) => {
  test.slow();
  const hosts = new Set<string>();
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.protocol.startsWith('http')) hosts.add(url.host);
  });
  const paths = ['/', '/product', '/pricing', '/about', '/leak-check', '/showcase', '/showcase/receiver', '/login', '/reset'];
  for (const path of [...paths, ...LEGAL_LINKS.filter((l) => l.kind === 'page').map((l) => l.href)]) {
    await page.goto(path, { waitUntil: 'load' });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForLoadState('networkidle').catch(() => {});
  }
  // Auth.js adds its prefixes only on https, so they are left out on both sides.
  const bare = (name: string) => name.replace(/^__(Secure|Host)-/, '');
  const listed = COOKIE_INVENTORY.map((c) => bare(c.name));
  const written = (await page.context().cookies()).map((c) => bare(c.name));
  expect(written.length).toBeGreaterThan(0);
  expect(written.filter((name) => !listed.includes(name))).toEqual([]);
  expect([...hosts]).toEqual([new URL(base()).host]);
});
