import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { he } from '../lib/i18n/messages/automations/he';
import { e2eSql } from './helpers';

/**
 * AU-12 · "כך ייראו ההודעות שלכם" (/dashboard/settings/notifications/digest-preview) on the demo tenant:
 * reached from the notification settings; the owner sees every message, the manager and the
 * bookkeeper their own; the receiver is turned away; the mail sits in a locked frame; looking
 * sends nothing. Hebrew, 390 and 1440, no sideways scroll, axe clean.
 * PW_SHOTS=<dir> also saves the pictures for docs/ux/build-1/au-12.
 */
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const SETTINGS = '/dashboard/settings/notifications';
const PATH = `${SETTINGS}/digest-preview`;
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } } as const;

async function signIn(context: BrowserContext, page: Page, role: string) {
  const base = test.info().project.use.baseURL!;
  await context.addCookies([
    { name: 'rm_cookie_consent', value: 'necessary', url: base },
    { name: 'rm_locale', value: 'he', url: base },
  ]);
  const csrf = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
  const res = await page.request.post('/api/auth/callback/credentials', {
    form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
    maxRedirects: 0,
  });
  expect(res.status(), `password sign-in for ${role}`).toBeLessThan(400);
}

async function axeSerious(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      { exclude: [['nextjs-portal'], ['[data-testid=worker-status]'], ['iframe']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } },
    );
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

async function shot(page: Page, name: string) {
  if (process.env.PW_SHOTS) await page.screenshot({ path: `${process.env.PW_SHOTS}/${name}.png`, scale: 'css' });
}

/** The mail by itself, as the inbox shows it (pictures only). */
async function shotMail(page: Page, name: string) {
  if (!process.env.PW_SHOTS) return;
  const html = await page.getByTestId('digest-frame').getAttribute('srcdoc');
  const mail = await page.context().newPage();
  await mail.setViewportSize(page.viewportSize()!);
  await mail.setContent(html!);
  await shot(mail, `mail-${name}`);
  await mail.close();
}

const outboxCount = async () => {
  const sql = e2eSql();
  try {
    const [r] = await sql<{ n: number }[]>`select count(*)::int as n from notifications_outbox`;
    return r!.n;
  } finally {
    await sql.end();
  }
};

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`owner ${size}: from the settings to every message, and nothing is sent`, async ({ context, page }) => {
    await page.setViewportSize(viewport);
    await signIn(context, page, 'owner');
    const before = await outboxCount();
    await page.goto(SETTINGS);
    await page.getByRole('link', { name: he.preview.link }).click();
    await expect(page.getByRole('heading', { level: 2, name: he.preview.title })).toBeVisible();
    const tabs = page.getByRole('navigation', { name: he.preview.which }).getByRole('link');
    await expect(tabs).toHaveCount(4);
    for (const box of await Promise.all((await tabs.all()).map((l) => l.boundingBox()))) expect(box!.height).toBeGreaterThanOrEqual(44);

    await expect(page.getByTestId('digest-subject')).toContainText('לסיום היום');
    const frame = page.getByTestId('digest-frame');
    // UI-1: the page is under "התראות", which now has its row in the settings menu, so that one row is marked.
    await expect(page.getByRole('navigation', { name: 'אזורי ההגדרות' }).locator('[aria-current]')).toHaveText('התראות');
    await expect(frame).toHaveAttribute('sandbox', '');
    await expect(page.frameLocator('[data-testid=digest-frame]').locator('li', { hasText: 'מחכים להחלטה שלכם' }).first()).toBeVisible();
    await shot(page, `owner-evening-${viewport.width}`);
    await shotMail(page, `owner-evening-${viewport.width}`);

    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'page');
    await shot(page, `manager-evening-${viewport.width}`);
    await shotMail(page, `manager-evening-${viewport.width}`);

    await tabs.nth(3).click();
    await expect(page.getByTestId('digest-subject')).toContainText('סיכום שבועי');
    await expect(page.frameLocator('[data-testid=digest-frame]').locator('li', { hasText: 'בהשהיה' }).first()).toBeVisible();
    await shot(page, `weekly-${viewport.width}`);
    await shotMail(page, `weekly-${viewport.width}`);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    expect(await axeSerious(page)).toEqual([]);
    expect(await outboxCount()).toBe(before);
  });
}

test('manager and bookkeeper see only their own; asking for another role shows their own', async ({ context, page }) => {
  await signIn(context, page, 'manager');
  await page.goto(`${PATH}?kind=evening&as=owner`);
  await expect(page.getByRole('heading', { level: 2, name: he.preview.title })).toBeVisible();
  await expect(page.getByRole('navigation', { name: he.preview.which })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('עברו יומיים');
  // Leave the page first: its own late requests set a new sign-in token between our two calls, and the sign-in is refused.
  await page.goto('about:blank');
  await context.clearCookies();
  await signIn(context, page, 'bookkeeper');
  await page.goto(PATH);
  await expect(page.getByRole('navigation', { name: he.preview.which }).getByRole('link')).toHaveCount(2);
});

test('the receiver finds no link and cannot open the page', async ({ context, page }) => {
  await signIn(context, page, 'receiver');
  await page.goto(SETTINGS);
  await expect(page.getByRole('heading', { level: 2, name: 'התראות' })).toBeVisible();
  await expect(page.getByRole('link', { name: he.preview.link })).toHaveCount(0);
  await page.goto(PATH);
  await expect(page.getByTestId('digest-frame')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('₪');
});
