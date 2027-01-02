import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql } from './helpers';
import { gapHe } from '../lib/i18n/messages/invoices/gap';

/**
 * W1-07 · money-named approvals, on the seeded demo owner.
 *
 * A fixture invoice (due yesterday) carries three BLOCK findings so they sort
 * first in the priority order: a PRICE_HIGHER with the full why-line facts, a
 * QTY_OVER and a second PRICE_HIGHER. Every test re-arms them to `open`.
 *
 *   - phone 390×844: one gap at a time (DS3-04); its stacked full-width pair is
 *     above the fold, the filters fold into one chip, ₪ sits left of its digits in he;
 *   - approve: optimistic exit, focus moves to the next gap, a 10 s undo that
 *     really reopens the row (DB), the head = server totals;
 *   - "pay as billed": one tap on a reason chip, reasonCode in the audit;
 *   - a stale gap gets the decider named instead of overwriting;
 *   - desktop 1440: server totals, no row menu; axe (WCAG 2.2 AA + best practice):
 *     0 critical/serious, he + en.
 */
test.use({ storageState: OWNER_STATE });

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const TAG = 'e2e-W1-07';

interface Fx {
  restaurantId: string;
  ownerId: string;
  invoiceId: string;
  priceId: string;
  qtyId: string;
  price2Id: string;
}
let fx: Fx;

async function setLocale(page: Page, locale: 'he' | 'en') {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: locale, url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const [owner] = await sql<{ id: string }[]>`
      select user_id as id from memberships where restaurant_id = ${r!.id} and role = 'owner' limit 1`;
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${r!.id} order by name limit 1`;
    const [po] = await sql<{ id: string }[]>`
      insert into purchase_orders (restaurant_id, supplier_id, status, source, source_ref, sent_at, notes)
      values (${r!.id}, ${sup!.id}, 'sent', 'manual', 'PO-W107', now() - interval '10 days', ${TAG}) returning id`;
    const [pl] = await sql<{ id: string }[]>`
      insert into po_lines (po_id, raw_description, qty_ordered, unit, unit_price_expected)
      values (${po!.id}, 'בירה מהחבית', 2, 'חבית', 522.6) returning id`;
    const [inv] = await sql<{ id: string }[]>`
      insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, total_incl_vat, status, source)
      values (${r!.id}, ${sup!.id}, 'W107-1', now() - interval '6 days', now() - interval '1 day', 2000, 2360, 'matched', 'manual')
      returning id`;
    const [il] = await sql<{ id: string }[]>`
      insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
      values (${inv!.id}, 'בירה מהחבית', 2, 'חבית', 575, 1150) returning id`;
    const [mr] = await sql<{ id: string }[]>`
      insert into match_runs (restaurant_id, invoice_id, po_id, overall_status, total_discrepancy_amount)
      values (${r!.id}, ${inv!.id}, ${po!.id}, 'blocked', 204.3) returning id`;
    // INV-04: the desk orders the gaps of one level by their wait, to the millisecond, then by id (INV-00's order,
    // the server's too). Inserted one after another, two gaps can share a millisecond on a quick database, and then
    // their random ids order them: each gap starts its wait 1 ms after the one before it, so the beer keg, made
    // first, is the oldest gap.
    let made = 0;
    const ins = async (type: string, delta: number, extra: { exp?: number; act?: number; tol?: string; il?: string; pl?: string }) => {
      const [d] = await sql<{ id: string }[]>`
        insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value,
          tolerance_used, requires_role, resolution_status, invoice_line_id, po_line_id, rule_id, created_at)
        values (${mr!.id}, ${r!.id}, ${type}, 'block', ${delta}, ${extra.exp ?? null}, ${extra.act ?? null}, ${extra.tol ?? null},
          'owner', 'open', ${extra.il ?? null}, ${extra.pl ?? null}, ${TAG}, now() + ${made++}::int * interval '1 millisecond')
        returning id`;
      return d!.id;
    };
    // Biggest ₪ first inside the same severity + due date.
    const priceId = await ins('PRICE_HIGHER', 104.8, { exp: 522.6, act: 575, tol: 'price: ±2% or ₪5', il: il!.id, pl: pl!.id });
    const qtyId = await ins('QTY_OVER', 60.5, { exp: 6.5, act: 9.5, tol: 'billed quantity exceeds received quantity' });
    const price2Id = await ins('PRICE_HIGHER', 39, { exp: 89, act: 96, tol: 'price: ±2% or ₪5' });
    fx = { restaurantId: r!.id, ownerId: owner!.id, invoiceId: inv!.id, priceId, qtyId, price2Id };
  } finally {
    await sql.end();
  }
});

test.beforeEach(async () => {
  const sql = e2eSql();
  try {
    await sql`
      update discrepancies set resolution_status = 'open', resolved_by = null, resolved_at = null, resolution_note = null,
        requires_role = 'owner'
      where rule_id = ${TAG}`;
    await sql`delete from activity_events where entity_id in ${sql([fx.priceId, fx.qtyId, fx.price2Id])}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    const ids = [fx.priceId, fx.qtyId, fx.price2Id];
    await sql`delete from activity_events where entity_id in ${sql(ids)}`;
    // W2-04: an approve now creates its claim in the same transaction (claims at decision).
    await sql`delete from recovery_events where claim_id in (select c.id from recovery_claims c join discrepancies d on d.id = c.discrepancy_id where d.rule_id = ${TAG})`;
    await sql`delete from recovery_claims where discrepancy_id in (select id from discrepancies where rule_id = ${TAG})`;
    await sql`delete from discrepancies where rule_id = ${TAG}`;
    await sql`delete from match_runs where invoice_id = ${fx.invoiceId}`;
    await sql`delete from invoice_lines where invoice_id = ${fx.invoiceId}`;
    await sql`delete from invoices where id = ${fx.invoiceId}`;
    await sql`delete from po_lines where po_id in (select id from purchase_orders where notes = ${TAG})`;
    await sql`delete from purchase_orders where notes = ${TAG}`;
  } finally {
    await sql.end();
  }
});

async function dbStatus(id: string): Promise<string> {
  const sql = e2eSql();
  try {
    const [d] = await sql<{ s: string }[]>`select resolution_status as s from discrepancies where id = ${id}`;
    return d!.s;
  } finally {
    await sql.end();
  }
}

// Rows replace cards on purpose (DS3-04, SPEC §10.2): below 1280 px the desk shows one gap at a time, its evidence
// keyed by the gap's id (`data-id`), so a fixture gap is named by id instead of found among cards.
const evidence = (p: Page) => p.getByTestId('approval-evidence');

async function axeSerious(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      // `next dev`'s overlay and the lab worker banner are not part of this package.
      { exclude: [['nextjs-portal'], ['[data-testid="worker-status"]']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } },
    );
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .map((v) => `${v.id} @ ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  });
}

test.describe('phone 390×844', () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test('the first decision is above the fold: the two buttons side by side, filters folded, ₪ left of its digits', async ({ page }) => {
    const errors = collectPageErrors(page);
    await setLocale(page, 'he');
    // INV-04: the desk lists every open gap, own group first, the longest wait first, so the demo's older gaps would
    // come first; the fixture's invoice is opened as "להחלטה" opens it (`?invoice=`), its beer keg the oldest gap.
    await page.goto(`/dashboard/approvals?invoice=${fx.invoiceId}`);
    // One gap at a time on a phone (DS3-04): the first gap is the fixture's beer keg.
    await expect(evidence(page)).toHaveAttribute('data-id', fx.priceId);
    await expect(evidence(page)).toContainText('בירה מהחבית');
    // The buttons live in the decision bar (DS3-04), not in a card.
    const approve = page.getByTestId('decide-approve');
    const reject = page.getByTestId('decide-reject');
    await expect(approve).toHaveText(/בקשת זיכוי · .*104\.80/);
    // The button may carry an aria-hidden key cap (DS3-04 §5; hidden on a phone by CSS, but in the DOM): its name is
    // unchanged.
    await expect(reject).toHaveAccessibleName('שלמו כפי שחויב');
    const a = (await approve.boundingBox())!;
    const r = (await reject.boundingBox())!;
    expect(a.height).toBeGreaterThanOrEqual(48);
    expect(r.height).toBeGreaterThanOrEqual(48);
    expect(a.y + a.height).toBeLessThanOrEqual(PHONE.height);
    // UI-1 (approved 02.01.2027): the two share one row between the page's margins, the claim first. They were stacked.
    expect(Math.abs(a.y - r.y)).toBeLessThanOrEqual(1);
    expect(a.x).toBeGreaterThanOrEqual(r.x + r.width);
    expect(r.x).toBeGreaterThanOrEqual(15.5);
    expect(a.x + a.width).toBeLessThanOrEqual(PHONE.width - 15.5);
    expect(a.width + r.width).toBeGreaterThan(PHONE.width * 0.8);
    // Filters fold into one chip; the toolbar is not on screen until opened.
    await expect(page.getByTestId('approvals-filters-toggle')).toBeVisible();
    await expect(page.locator('#approvals-filters')).toBeHidden();
    // The calculation line and the three-way table replace the why-line (DS3-04): the price gap per unit, and the
    // order still named by its date (lab 11.11), never its raw code.
    await expect(evidence(page).getByTestId('calc-line')).toContainText('יותר ל');
    await expect(evidence(page).getByTestId('match-table')).toContainText('הזמנה מ־');
    await expect(evidence(page)).not.toContainText('PO-W107');
    // he-IL ₪: the glyph is LEFT of the first digit. Phone rows are hidden (DS3-04): the claim button's <Money> is
    // one text node.
    const amount = page.getByTestId('decide-approve').locator('bdi').first();
    const pos = await amount.evaluate((el) => {
      const text = el.textContent ?? '';
      const range = document.createRange();
      const node = el.firstChild!;
      const at = (i: number) => {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        return range.getBoundingClientRect().x;
      };
      return { shekel: at(text.indexOf('₪')), digit: at(text.search(/\d/)) };
    });
    expect(pos.shekel).toBeLessThan(pos.digit);
    expect(errors).toEqual([]);
  });

  test('approve: optimistic exit, focus to the next card, 10 s undo that really reopens', async ({ page }) => {
    await setLocale(page, 'he');
    await page.goto(`/dashboard/approvals?invoice=${fx.invoiceId}`);
    const before = Number(await page.getByTestId('approvals-summary-line').locator('bdi').first().textContent());
    // The bar's claim (DS3-04: the buttons live in the decision bar).
    await expect(evidence(page)).toHaveAttribute('data-id', fx.priceId);
    await page.getByTestId('decide-approve').click();
    // The next gap comes in (one gap at a time, DS3-04).
    await expect(evidence(page)).not.toHaveAttribute('data-id', fx.priceId);
    // Focus moved to the next gap's primary, not to <body>.
    await expect(page.locator(':focus')).toHaveAttribute('data-testid', 'decide-approve');
    await expect(page.getByTestId('approvals-announcer')).toContainText('נוסף לבקשת הזיכוי');
    await expect(page.getByTestId('approvals-undo')).toContainText('נוסף לבקשת הזיכוי');
    await expect.poll(() => dbStatus(fx.priceId)).toBe('accepted');
    await expect(page.getByTestId('approvals-summary-line').locator('bdi').first()).toHaveText(String(before - 1));

    await page.getByTestId('approvals-undo-button').click();
    // Undo brings the gap back as the current one (DS3-04).
    await expect(evidence(page)).toHaveAttribute('data-id', fx.priceId);
    await expect.poll(() => dbStatus(fx.priceId)).toBe('open');
    await expect(page.getByTestId('approvals-summary-line').locator('bdi').first()).toHaveText(String(before));
    // Back at its own index (first), through the position (DS3-04: no list of cards on a phone).
    await expect(page.getByTestId('desk-position')).toHaveText(/^1\s/);
  });

  test('"pay as billed" commits with one tap on a reason chip and stores the code', async ({ page }) => {
    await setLocale(page, 'he');
    // The gap is selected (DS3-04: one gap at a time), not found as a card.
    await page.goto(`/dashboard/approvals?sel=${fx.qtyId}`);
    await expect(evidence(page)).toHaveAttribute('data-id', fx.qtyId);
    await page.getByTestId('decide-reject').click();
    const reasons = page.getByTestId('waive-reasons');
    await expect(reasons).toBeVisible();
    // Focus lands on the first chip; Esc closes and returns to the button.
    await expect(reasons.getByRole('button').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('decide-reject')).toBeFocused();
    await page.getByTestId('decide-reject').click();
    await page.getByRole('button', { name: 'הגיע בפועל, הקבלה שגויה' }).click();
    // The next gap comes in (DS3-04).
    await expect(evidence(page)).not.toHaveAttribute('data-id', fx.qtyId);
    await expect.poll(() => dbStatus(fx.qtyId)).toBe('rejected');
    const sql = e2eSql();
    try {
      const [a] = await sql<{ after: { reasonCode?: string } }[]>`
        select after from audit_log where entity_id = ${fx.qtyId} and action = 'discrepancy.rejected' order by at desc limit 1`;
      expect(a!.after.reasonCode).toBe('received_actual');
    } finally {
      await sql.end();
    }
  });

  test('a stale card names who decided instead of overwriting', async ({ page }) => {
    await setLocale(page, 'he');
    await page.goto(`/dashboard/approvals?invoice=${fx.invoiceId}`);
    // The evidence of the one gap shown (DS3-04), the fixture's beer keg.
    await expect(evidence(page)).toHaveAttribute('data-id', fx.priceId);
    await expect(evidence(page)).toContainText('בירה מהחבית');
    // Someone else decides while this card is on screen.
    const sql = e2eSql();
    try {
      await sql`
        update discrepancies set resolution_status = 'rejected', resolved_by = null, resolved_at = now(), resolution_note = 'x'
        where id = ${fx.priceId}`;
      // A manager on another device (no user row: the name falls back to the role).
      await sql`
        insert into audit_log (restaurant_id, user_id, action, entity_type, entity_id, after)
        values (${fx.restaurantId}, null, 'discrepancy.rejected', 'discrepancy', ${fx.priceId},
          ${sql.json({ status: 'rejected', role: 'manager' })})`;
    } finally {
      await sql.end();
    }
    // The bar's claim (DS3-04).
    await page.getByTestId('decide-approve').click();
    // INV-04 slice 9 (decision 4): the role that decided, in INV-00's words ("ע״י הניהול"), never a name.
    await expect(page.getByRole('status').filter({ hasText: `כבר הוחלט ע״י ${gapHe.role.manager.the}` }).first()).toBeVisible();
    expect(await dbStatus(fx.priceId)).toBe('rejected');
  });
});

for (const locale of ['he', 'en'] as const) {
  test(`desktop 1440 ${locale}: server totals, no row menu, axe clean`, async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await setLocale(page, locale);
    const errors = collectPageErrors(page);
    await page.goto('/dashboard/approvals');
    // 1440: rows replace cards on purpose (DS3-04, SPEC §10.2).
    await expect(page.getByTestId('approval-row').first()).toBeVisible();
    // The head comes from approvals.queueSummary (whole queue, not the page).
    const res = await page.request.get(`/api/trpc/approvals.queueSummary?input=${encodeURIComponent(JSON.stringify({ json: {} }))}`);
    const summary = (
      (await res.json()) as { result: { data: { json: { count: number; byRouting: { mine: boolean; count: number }[] } } } }
    ).result.data.json;
    // INV-04 slice 5: the head counts the gaps routed to the viewer (the own routing in byRouting); the server's
    // "you may decide" count stays on the line as data-count.
    const mine = summary.byRouting.find((e) => e.mine)?.count ?? 0;
    await expect(page.getByTestId('summary-count')).toHaveText(String(mine));
    await expect(page.getByTestId('approvals-summary-line')).toHaveAttribute('data-count', String(summary.count));
    // No row menu (DS3-04): escalation is the bar's quiet action, and the owner never escalates.
    await expect(page.getByTestId('decide-escalate')).toHaveCount(0);
    expect(await axeSerious(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
}
