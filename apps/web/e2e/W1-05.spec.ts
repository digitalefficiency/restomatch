import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { he as ovHe } from '../lib/i18n/messages/overview/he';
import { en as ovEn } from '../lib/i18n/messages/overview/en';
import { he as apHe } from '../lib/i18n/messages/approvals/he';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql, loginViaMagicLink } from './helpers';
import { seedMonthFacts } from './seededMonth';

/**
 * W1-05 · Role homes ("Today") and the receiving board, with an honest leak hero.
 *
 *  - /dashboard renders by role: the receiver gets the board, the chef the
 *    kitchen — no leak hero, no restaurant spend, no view toolbar for either.
 *  - Owner: "מחכה לך" in ₪ + a compact hero; the layout gates at 375×667 and
 *    1440×900; each Needs-you row lands on a list showing the same ₪.
 *  - A card that fails shows "לא נטען · נסו שוב" while the hero still renders.
 *  - The board: closed receipts read "התקבל ✓" and open read-only; an open one
 *    is neutral; a past-dated open PO is late.
 */

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const BIDI = /[‎‏‪-‮⁦-⁩]/g;
const amount = (text: string) => {
  const m = /-?\d[\d,]*(?:\.\d+)?/.exec(text.replace(BIDI, ' '));
  if (!m) throw new Error(`no number in ${JSON.stringify(text)}`);
  return Number(m[0].replace(/,/g, ''));
};
const PHONE_SMALL = { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1440, height: 900 } };

let restaurantId = '';

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    if (!r) throw new Error('no demo restaurant');
    restaurantId = r.id;
    // The lab worker banner would sit above the fold: mock a healthy worker.
    await sql`insert into worker_heartbeats (worker_id, host, pid, workers, started_at, beat_at)
              values ('e2e-w1-05', 'e2e', 1, 1, now(), now() + interval '1 day')
              on conflict (worker_id) do update set beat_at = now() + interval '1 day'`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await sql`delete from worker_heartbeats where worker_id = 'e2e-w1-05'`;
  } finally {
    await sql.end();
  }
  await removeParityRows();
});

/** Open queue rows the demo seed lacks: a no-PO arrival (owner) and a duplicate (bookkeeper). */
const PARITY_TAG = 'e2e-w1-05-parity';
async function addParityRows() {
  const sql = e2eSql();
  try {
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${restaurantId} order by name limit 1`;
    for (const [n, type, role, total] of [
      ['1', 'UNORDERED_ARRIVAL', 'owner', '4130.00'],
      ['2', 'DUPLICATE_INVOICE', 'bookkeeper', '590.00'],
    ] as const) {
      const [inv] = await sql<{ id: string }[]>`insert into invoices (restaurant_id, supplier_id, source, invoice_number, total_excl_vat, total_incl_vat, status)
        values (${restaurantId}, ${sup!.id}, 'manual', ${`${PARITY_TAG}-${n}`}, ${total}, ${total}, 'matched') returning id`;
      const [mr] = await sql<{ id: string }[]>`insert into match_runs (restaurant_id, invoice_id, overall_status)
        values (${restaurantId}, ${inv!.id}, 'major') returning id`;
      await sql`insert into discrepancies (restaurant_id, match_run_id, type, severity, delta_amount, requires_role, resolution_status)
        values (${restaurantId}, ${mr!.id}, ${type}, 'block', ${total}, ${role}, 'open')`;
    }
  } finally {
    await sql.end();
  }
}
async function removeParityRows() {
  const sql = e2eSql();
  try {
    const ids = sql`select id from invoices where restaurant_id = ${restaurantId} and invoice_number like ${PARITY_TAG + '%'}`;
    await sql`delete from discrepancies where match_run_id in (select id from match_runs where invoice_id in (${ids}))`;
    await sql`delete from match_runs where invoice_id in (${ids})`;
    await sql`delete from invoices where restaurant_id = ${restaurantId} and invoice_number like ${PARITY_TAG + '%'}`;
  } finally {
    await sql.end();
  }
}

async function consent(page: Page, base: string) {
  await page.context().addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: base }]);
}

async function asRole(browser: Browser, email: string, opts: Parameters<Browser['newContext']>[0], baseURL: string) {
  const context = await browser.newContext({ ...opts, baseURL });
  const page = await context.newPage();
  await consent(page, baseURL);
  await loginViaMagicLink(page, email);
  return { context, page };
}

async function axeSerious(page: Page) {
  // The menu's counts fade in once they arrive; a colour halfway through a fade is not the screen's colour.
  await page.waitForLoadState('networkidle');
  await page.evaluate(() =>
    Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))),
  );
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: { id: string; impact: string; nodes: unknown[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => `${v.id} (${v.nodes.length})`);
  });
}

function messagesOf(lang: string | null) {
  return lang === 'en' ? ovEn : ovHe;
}

test.describe('staff homes: no owner money', () => {
  test('receiver lands on the receiving board — next truck CTA ≥56 px, no hero, no spend, no toolbar', async ({ browser, baseURL }) => {
    const { context, page } = await asRole(browser, 'receiver@kfar-hazeitim.test', PHONE_SMALL, baseURL!);
    try {
      await page.goto('/dashboard');
      await expect(page.locator('[data-home="receiver"]')).toBeVisible();
      const m = messagesOf(await page.locator('html').getAttribute('lang'));
      await expect(page.locator('main h1')).toHaveText(m.homeTitle.receiver);
      await expect(page.getByTestId('receiving-board')).toBeVisible();
      await expect(page.getByTestId('leak-hero')).toHaveCount(0);
      await expect(page.getByTestId('needs-you')).toHaveCount(0);
      await expect(page.getByTestId('home-view-toggle')).toHaveCount(0);
      // The back door never sees the restaurant's money (the server side — which
      // procedures the home calls — is pinned by staff-homes.server.test.ts).
      await expect(page.locator('main')).not.toContainText('₪');
      await expect(page.getByTestId('home-activity')).toHaveCount(0);
      const cta = page.getByTestId('board-next-cta');
      if (await cta.count()) {
        const box = (await cta.boundingBox())!;
        expect(box.height, 'next-truck CTA height').toBeGreaterThanOrEqual(56);
        expect(box.y + box.height, 'next-truck CTA above the fold at 375×667').toBeLessThanOrEqual(667);
      } else {
        await expect(page.getByTestId('board-empty')).toBeVisible();
      }
      await expect(page.getByTestId('board-no-po')).toBeVisible();
      expect(await axeSerious(page)).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('chef lands on the kitchen — count tile and dishes over target, no hero, no spend', async ({ browser, baseURL }) => {
    const { context, page } = await asRole(browser, 'chef@kfar-hazeitim.test', PHONE_SMALL, baseURL!);
    try {
      await page.goto('/dashboard');
      await expect(page.locator('[data-home="chef"]')).toBeVisible();
      await expect(page.getByTestId('chef-count')).toBeVisible();
      await expect(page.getByTestId('chef-dishes')).toBeVisible();
      await expect(page.getByTestId('leak-hero')).toHaveCount(0);
      await expect(page.getByTestId('home-view-toggle')).toHaveCount(0);
      const m = messagesOf(await page.locator('html').getAttribute('lang'));
      await expect(page.locator('main')).not.toContainText(m.hero.leakedLabel);
      // Food-cost % only: no ₪ and no activity feed on the kitchen home.
      await expect(page.locator('main')).not.toContainText('₪');
      await expect(page.getByTestId('home-activity')).toHaveCount(0);
      expect(await axeSerious(page)).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

test.describe('owner home', () => {
  test.use({ storageState: OWNER_STATE });
  test.beforeEach(async ({ page, baseURL }) => consent(page, baseURL!));

  // DS3-03 (SPEC §10.1 over I1 7.11): the phone home opens on the leak card; the first row follows it. A touch phone, so the hero's links have their 44 px floor.
  test('375×667: the hero ₪ is visible without scrolling, the first Needs-you row right under the hero', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ ...PHONE_SMALL, baseURL, storageState: OWNER_STATE });
    const page = await context.newPage();
    try {
      await consent(page, baseURL!);
      await page.goto('/dashboard');
      const amountBox = (await page.getByTestId('leak-hero-amount').boundingBox())!;
      const firstRow = page.locator('[data-testid="needs-you"] li a, [data-testid="needs-you-zero"]').first();
      await expect(firstRow).toBeVisible();
      const rowBox = (await firstRow.boundingBox())!;
      // Under the fixed bottom nav, not the raw viewport.
      const navTop = await page.evaluate(() => {
        const nav = [...document.querySelectorAll('nav')].find((n) => getComputedStyle(n).position === 'fixed' && n.getBoundingClientRect().top > 300);
        return nav ? nav.getBoundingClientRect().top : window.innerHeight;
      });
      expect(amountBox.y + amountBox.height, 'hero ₪ bottom').toBeLessThanOrEqual(navTop);
      // DS3-03: the first row sits below the whole leak card and is reached by scrolling (no longer inside the 375×667 fold).
      const heroBox = (await page.getByTestId('leak-hero').boundingBox())!;
      expect(rowBox.y, 'first Needs-you row under the leak card').toBeGreaterThanOrEqual(heroBox.y + heroBox.height);
      await firstRow.scrollIntoViewIfNeeded();
      await expect(firstRow).toBeInViewport();
      // Owner decision I1 (7.11): the home has no view toolbar at all (views live on the leaks page).
      await expect(page.getByTestId('home-view-toggle')).toHaveCount(0);
      await expect(page.locator('#home-view-toolbar')).toHaveCount(0);

      // DS3-03: the split tiles became a legend with a link under each figure; the links are the phone's targets (≥44 px on a coarse pointer).
      for (const id of ['hero-unpaid-link', 'hero-paid-link']) {
        const link = page.getByTestId(id);
        if (await link.count()) expect((await link.boundingBox())!.height, `${id} target height`).toBeGreaterThanOrEqual(44);
      }
      // DS3-03: the ⓘ note became "איך הגענו לסכום?", the calculation opened in place: it opens inside the viewport.
      const why = page.getByTestId('hero-why-toggle');
      if (await why.count()) {
        await why.click();
        const note = page.locator('[data-testid="hero-why"] [role="region"]');
        await expect(note).toBeVisible();
        const box = (await note.boundingBox())!;
        expect(box.x, 'calculation left edge').toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, 'calculation right edge').toBeLessThanOrEqual(PHONE_SMALL.viewport.width);
      }
    } finally {
      await context.close();
    }
  });

  test('1440×900: the blocks fit the fold, the pace line in the hero (no trend card), no target line', async ({ page }) => {
    await page.setViewportSize(DESKTOP.viewport);
    await page.goto('/dashboard');
    await expect(page.getByTestId('leak-hero')).toBeVisible();
    // Each card streams on its own: wait for the strip itself before measuring it.
    await expect(page.getByTestId('needs-you')).toBeVisible();
    // Owner decision I1 (7.11): hero first, then the task rows — the whole home fits 1440×900.
    const strip = (await page.getByTestId('needs-you').boundingBox())!;
    expect(strip.y + strip.height, 'Needs-you rows bottom').toBeLessThanOrEqual(900);
    // DS3-03: no "hero ≤260 px" any more — SPEC §10.1 (decision 1, 14.11) supersedes I1's compact hero: the card holds the number, its pace line and its split.
    await page.waitForLoadState('networkidle');
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(height, 'desktop home height').toBeLessThanOrEqual(1100);
    // DS3-03: the old collapsed trend card stays off the home; the pace line inside the hero replaces it (asserted below, in the leak state).
    await expect(page.getByTestId('home-trend')).toHaveCount(0);
    // No target line (R-14 default) and no full-month "חודש קודם" caption in the hero.
    await expect(page.getByTestId('leak-hero')).not.toContainText('יעד');
    await expect(page.getByTestId('leak-hero')).not.toContainText('חודש קודם');
    // Which state the hero must be in comes from an oracle the hero does not compute (raw SQL over
    // the seed's findings — e2e/seededMonth.ts): the seed leaked this month (before today) → 'leak'.
    // Only in a month's first days, before the seed's first leak lands, may it be in another state.
    const state = await page.getByTestId('leak-hero').getAttribute('data-state');
    const seeded = await seedMonthFacts(0);
    if (seeded.leakFindings > 0) expect(state, `oracle: ${seeded.leakFindings} seeded leak findings this month → hero in 'leak'`).toBe('leak');
    else if (seeded.matchedInvoices > 0) expect(['leak', 'clean'], `oracle: ${seeded.matchedInvoices} checked invoices this month → the hero has data`).toContain(state);
    else expect(['leak', 'noData', 'pendingOnly', 'clean'], 'hero state before the seed checks an invoice this month').toContain(state);
    if (state === 'noData' || state === 'pendingOnly') {
      // Nothing checked yet, or only invoices waiting for an order link (another spec left one today): no amount, no delta.
      await expect(page.getByTestId('leak-hero-delta')).toHaveCount(0);
      if (state === 'pendingOnly') await expect(page.getByTestId('leak-hero-amount')).toHaveText('—');
      test.info().annotations.push({ type: 'month-start', description: `hero in '${state}' this month: no amount and no delta asserted` });
      expect(await axeSerious(page)).toEqual([]);
      return;
    }
    // DS3-03: in the leak state from the 2nd of the month (Israel time) the hero draws its pace line.
    const israelDay = Number(new Intl.DateTimeFormat('en-GB', { day: 'numeric', timeZone: 'Asia/Jerusalem' }).format(new Date()));
    if (state === 'leak' && israelDay >= 2) await expect(page.getByTestId('leak-hero-pace')).toBeVisible();
    // The delta compares the same day-span, never the whole previous month.
    const delta = page.getByTestId('leak-hero-delta');
    if (state === 'leak' || state === 'clean') {
      await expect(delta).toBeVisible();
      // DS3-03: the same span is said in words ("לעומת אותם ימים באוקטובר"), no longer as a day range ("לעומת 1–25 בספטמבר").
      if ((await delta.getAttribute('data-direction')) !== 'none') await expect(delta).toContainText(/לעומת אותם ימים ב/);
    } else {
      await expect(delta, 'no delta while only invoices waiting for a PO link').toHaveCount(0);
    }
    // DoD-4: in Hebrew the ₪ glyph sits left of the first digit.
    // DS3-03: the hero ₪ is its own span now (<Money context="hero">, .money-glyph): its right edge vs the first digit's left edge.
    const shekelLeft = await page.getByTestId('leak-hero-amount').evaluate((el) => {
      const text = el.textContent ?? '';
      const glyph = el.querySelector('.money-glyph');
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node: Text | null = null;
      for (let n = walker.nextNode(); n && !node; n = walker.nextNode()) if (/\d/.test(n.textContent ?? '')) node = n as Text;
      if (!glyph || !node) return { ok: false, text };
      const r = document.createRange();
      const i = node.data.search(/\d/);
      r.setStart(node, i);
      r.setEnd(node, i + 1);
      return { ok: glyph.getBoundingClientRect().right <= r.getBoundingClientRect().left + 1, text };
    });
    expect(shekelLeft.ok, `₪ left of the digits in "${shekelLeft.text}"`).toBe(true);
    expect(await axeSerious(page)).toEqual([]);
  });

  test('undecided money is a T2 Needs-you row (not a gold "נתפס" tile), and 3 rows land on the same ₪', async ({ page }) => {
    await addParityRows();
    await page.setViewportSize(DESKTOP.viewport);
    await page.goto('/dashboard');
    const hero = page.getByTestId('leak-hero');
    await expect(hero).toBeVisible();
    await expect(hero).not.toContainText('נתפס לפני תשלום');
    // The hero's two parts (by payment status) add up to the hero.
    // DS3-03: exactly — the parts and the hero carry their agorot (G-16 markers), no whole-shekel tolerance.
    if (await hero.getByTestId('hero-unpaid').count()) {
      const part = async (id: string) => Number(await hero.getByTestId(id).locator('[data-money-row-of="hero-split"]').getAttribute('data-money-agorot'));
      const sum = (await part('hero-unpaid')) + (await part('hero-paid'));
      expect(sum, 'unpaid + paid = hero, in agorot').toBe(Number(await hero.getByTestId('leak-hero-amount').getAttribute('data-money-agorot')));
    }
    const rows = page.locator('[data-testid="needs-you"] [data-needs-row] a');
    // The rows stream in after the hero (inside a Suspense boundary that is still hidden for a few
    // hundred ms): wait until they are on screen before measuring them.
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(0);
    for (const a of await rows.all()) {
      await expect(a).toBeVisible();
      const box = (await a.boundingBox())!;
      expect(box.height, 'Needs-you row target').toBeGreaterThanOrEqual(48);
    }

    const checked: string[] = [];
    // decide → approvals "ניתן לדרוש מהספקים" (the same server rule, before VAT). The fixture
    // adds an open no-PO arrival and an open duplicate, which must NOT move that ₪.
    {
      await expect(page.getByTestId('needs-decide')).toBeVisible();
      const v = amount(await page.getByTestId('needs-decide-value').innerText());
      await expect(page.getByTestId('needs-decide-sub')).toContainText(ovHe.needs.decide.review.split('{count}')[1]!.trim());
      await expect(page.getByTestId('needs-decide-notes')).toBeVisible();
      await page.getByTestId('needs-decide').click();
      await page.waitForURL(/\/dashboard\/approvals/);
      // DS3-04: the four tiles became one head sentence. INV-04 slice 5 (SPEC §5.2): the head prints the ₪ routed to
      // the viewer, its basis "לפני מע״מ" beside it; the server's "you may decide" ₪ stays on the line as
      // `data-claimable-agorot`, the figure the Needs-you row shows.
      const head = page.getByTestId('approvals-summary-line');
      await expect(head).toContainText(apHe.summary.atRiskBasis);
      const claimable = Number(await head.getAttribute('data-claimable-agorot')) / 100;
      // Home renders whole ₪, the line agorot: compare at whole-shekel precision.
      expect(Math.abs(claimable - v), 'approvals claimable ₪ vs the Needs-you row').toBeLessThanOrEqual(0.5);
      checked.push('decide');
      await page.goto('/dashboard');
    }
    // claims → the recovery page's follow-up queue with the same figure (to the agora).
    for (const [key, testId] of [
      ['claimsWaiting', 'recovery-followup-waiting'],
      ['claimsUnsent', 'recovery-followup-unsent'],
    ] as const) {
      if (!(await page.getByTestId(`needs-${key}`).count())) continue;
      const v = amount(await page.getByTestId(`needs-${key}-value`).innerText());
      await page.getByTestId(`needs-${key}`).click();
      await page.waitForURL(/\/dashboard\/recovery/);
      const q = page.getByTestId(testId);
      await expect(q).toBeVisible();
      expect(Number(await q.getAttribute('data-agorot')) / 100, `recovery ${testId} ₪ vs the Needs-you row`).toBe(v);
      checked.push(key);
      await page.goto('/dashboard');
    }
    // VAT → the invoice (or the card) with the same ₪
    if (await page.getByTestId('needs-vat').count()) {
      const v = amount(await page.getByTestId('needs-vat-value').innerText());
      await page.getByTestId('needs-vat').click();
      await page.waitForLoadState('load');
      const text = (await page.locator('main').innerText()).replace(BIDI, ' ');
      expect(text.replace(/[\s,]/g, ''), 'VAT landing repeats the ₪').toContain(String(v));
      checked.push('vat');
      await page.goto('/dashboard');
    }
    // pay run → its "to pay" total
    if (checked.length < 3 && (await page.getByTestId('needs-payRun').count())) {
      const v = amount(await page.getByTestId('needs-payRun-value').innerText());
      await page.getByTestId('needs-payRun').click();
      await page.waitForURL(/pay-run/);
      const text = (await page.locator('main').innerText()).replace(BIDI, ' ');
      expect(text.replace(/[\s,]/g, ''), 'pay run repeats the ₪ to pay').toContain(String(v));
      checked.push('payRun');
    }
    expect(checked.length, `rows checked against their landing: ${checked.join(', ')}`).toBeGreaterThanOrEqual(3);
    await removeParityRows();
  });

  test('a card that fails shows "לא נטען · נסו שוב" — never ₪0 — and the hero still renders', async ({ page }) => {
    await page.setViewportSize(DESKTOP.viewport);
    // The VAT card and the activity log left the home (I1); its other blocks fail on their own.
    await page.goto('/dashboard?homeFail=needs,returned');
    await expect(page.getByTestId('leak-hero')).toBeVisible();
    for (const name of ['needs', 'returned']) {
      const failed = page.getByTestId(`home-section-failed-${name}`);
      await expect(failed).toBeVisible();
      await expect(failed).toContainText(ovHe.section.failed);
      await expect(failed.getByRole('button', { name: ovHe.section.retry })).toBeVisible();
    }
    // "נסו שוב" never drops focus to <body> (it fails again here: the new retry button takes it).
    await page.getByTestId('home-section-failed-returned').getByRole('button', { name: ovHe.section.retry }).click();
    await expect(page.getByTestId('home-section-failed-returned').getByRole('button', { name: ovHe.section.retry })).toBeFocused();
  });
});

test.describe('receiving board', () => {
  test.use({ storageState: OWNER_STATE });
  const created: { receipts: string[]; pos: string[] } = { receipts: [], pos: [] };

  test.afterEach(async () => {
    const sql = e2eSql();
    try {
      if (created.receipts.length) await sql`delete from goods_receipts where id in ${sql(created.receipts)}`;
      if (created.pos.length) {
        await sql`delete from po_lines where po_id in ${sql(created.pos)}`;
        await sql`delete from purchase_orders where id in ${sql(created.pos)}`;
      }
    } finally {
      created.receipts = [];
      created.pos = [];
      await sql.end();
    }
  });

  async function newPo(daysFromToday: number): Promise<{ id: string; supplier: string }> {
    const sql = e2eSql();
    try {
      const [s] = await sql<{ id: string; name: string }[]>`
        select id, name from suppliers where restaurant_id = ${restaurantId} order by name desc limit 1`;
      const [po] = await sql<{ id: string }[]>`
        insert into purchase_orders (restaurant_id, supplier_id, expected_delivery_at, status, source)
        values (${restaurantId}, ${s!.id}, date_trunc('day', now() at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem' + ${`${daysFromToday} days`}::interval + interval '9 hours', 'sent', 'manual')
        returning id`;
      await sql`insert into po_lines (po_id, raw_description, qty_ordered, unit, unit_price_expected) values (${po!.id}, 'e2e W1-05', '1', 'יח׳', '10')`;
      created.pos.push(po!.id);
      return { id: po!.id, supplier: s!.name };
    } finally {
      await sql.end();
    }
  }

  async function receipt(poId: string, status: 'pending' | 'completed') {
    const sql = e2eSql();
    try {
      const [gr] = await sql<{ id: string }[]>`
        insert into goods_receipts (restaurant_id, po_id, status) values (${restaurantId}, ${poId}, ${status}) returning id`;
      created.receipts.push(gr!.id);
    } finally {
      await sql.end();
    }
  }

  test('closed receipts read "התקבל ✓" and open read-only; open is neutral; past-dated open POs are late', async ({ page, baseURL }) => {
    await consent(page, baseURL!);
    const closed = await newPo(0);
    await receipt(closed.id, 'completed');
    const open = await newPo(0);
    await receipt(open.id, 'pending');
    const late = await newPo(-1);

    await page.goto('/dashboard/receiving');
    await expect(page.getByTestId('receiving-board')).toBeVisible();
    await expect(page.getByTestId('board-summary')).toContainText('היום:');

    const closedCard = page.locator(`[data-po="${closed.id}"]`);
    await expect(closedCard).toHaveAttribute('data-state', 'received');
    await expect(closedCard).toContainText(ovHe.board.cta.received);
    await expect(closedCard).toHaveAttribute('href', `/dashboard/receiving?receipt=${closed.id}`);

    // In progress: the "בקבלה" badge is neutral, never the warning tone.
    const openCard = page.locator(`[data-po="${open.id}"]`).first();
    await expect(openCard).toContainText(ovHe.board.state.inProgress);
    const badgeClass = await openCard.getByText(ovHe.board.state.inProgress, { exact: true }).getAttribute('class');
    expect(badgeClass).not.toMatch(/warn/);

    // Yesterday's open PO is under "באיחור" (or is the next truck itself).
    const lateGroup = page.getByTestId('board-group-late');
    const next = page.getByTestId('board-next');
    const inLate = (await lateGroup.locator(`[data-po="${late.id}"]`).count()) > 0;
    const isNext = (await next.getAttribute('data-po')) === late.id;
    expect(inLate || isNext, 'yesterday’s open PO is late').toBe(true);

    // The closed receipt opens read-only, never the wizard.
    await closedCard.click();
    await page.waitForURL(new RegExp(`receipt=${closed.id}`));
    await expect(page.getByTestId('receipt-view')).toBeVisible();
    await expect(page.getByTestId('receipt-view')).toContainText(ovHe.board.receipt.readOnly);
    await expect(page.locator('input[type="number"], input[inputmode="decimal"]')).toHaveCount(0);
    expect(await axeSerious(page)).toEqual([]);
  });
});
