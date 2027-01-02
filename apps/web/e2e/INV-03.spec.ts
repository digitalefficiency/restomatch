import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { e2eSql } from './helpers';

/**
 * INV-03 · the pay run: why each invoice is held, and what can be paid (docs/ux/inv WORKPLAN, INV-03;
 * SPEC §6). The demo tenant ("כפר הזיתים", every flag on) is dated from the day of the run and its
 * server runs on the real clock, so this spec asserts relations — the group order, one filled
 * button, Σ of the groups = the held tile, Σ of the payable = its tile and its totals row — and no
 * lab-day figure. The reference's own figures are pinned by the unit tests (`pay-run/__tests__/`).
 *
 * Fixture (invoices `INV03-*`, `rule_id 'e2e-INV-03'`, the demo restaurant's first supplier), created
 * and removed here; it decides nothing:
 *   INV03-DUP  · an undecided duplicate routed to the bookkeeper (the bookkeeper's own decision group);
 *   INV03-PAGE · a page whose carrier is gone: an open page (the last group, the inbox link, summed);
 *   INV03-CAR + INV03-INC · an invoice and a page included in it (the last group's end, in no sum).
 */

type Role = 'owner' | 'manager' | 'bookkeeper';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1440, height: 900 } };
const PATH = '/dashboard/approvals/pay-run';
const TAG = 'e2e-INV-03';
const PREFIX = 'INV03-';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const GROUP_ORDER = ['mine', 'owner', 'manager', 'bookkeeper', 'link', 'alloc', 'other'];
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

type Sql = ReturnType<typeof e2eSql>;
type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
const states = new Map<Role, StorageState>();

async function cleanup(sql: Sql) {
  const invoices = sql`select id from invoices where invoice_number like ${`${PREFIX}%`}`;
  await sql`delete from recovery_claims where invoice_id in (${invoices})
            or discrepancy_id in (select id from discrepancies where rule_id = ${TAG})`;
  await sql`delete from discrepancies where rule_id = ${TAG}`;
  await sql`delete from match_runs where invoice_id in (${invoices})`;
  await sql`delete from invoices where invoice_number like ${`${PREFIX}%`}`;
}

const ids: Record<'dup' | 'dupGap' | 'page' | 'car' | 'inc', string> = { dup: '', dupGap: '', page: '', car: '', inc: '' };

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    await cleanup(sql); // a crashed run's leftovers
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const rid = r!.id;
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${rid} order by name limit 1`;
    const invoice = async (key: string, status: 'matched' | 'disputed', excl: number, payload: Record<string, unknown> = {}) => {
      const [inv] = await sql<{ id: string }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, vat_amount,
          total_incl_vat, status, source, ocr_payload)
        values (${rid}, ${sup!.id}, ${PREFIX + key}, now() - interval '2 days', now() + interval '20 days', ${excl},
          ${Math.round(excl * 18) / 100}, ${Math.round(excl * 118) / 100}, ${status}::invoice_status, 'manual', ${JSON.stringify(payload)}::text::jsonb)
        returning id`;
      return inv!.id;
    };
    const run = async (inv: string, total: number) => {
      const [m] = await sql<{ id: string }[]>`
        insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
        values (${rid}, ${inv}, ${total > 0 ? 'major' : 'clean'}, ${total}) returning id`;
      return m!.id;
    };
    // An undecided duplicate copy: the engine routes it to the bookkeeper (the only rule that does).
    ids.dup = await invoice('DUP', 'disputed', 200);
    const dupRun = await run(ids.dup, 236);
    const [gap] = await sql<{ id: string }[]>`
      insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value,
        requires_role, resolution_status, rule_id)
      values (${dupRun}, ${rid}, 'DUPLICATE_INVOICE', 'block', 236, 0, 236, 'bookkeeper', 'open', ${TAG})
      returning id`;
    ids.dupGap = gap!.id;
    // A page whose carrier is gone reads as an open page (payRun.list: page_question; the inbox answers it).
    ids.page = await invoice('PAGE', 'matched', 300, { raw: { paidWith: { invoiceId: '00000000-0000-4000-8000-00000000e003' } } });
    await run(ids.page, 0);
    // A carrier, and a page included in it ("checked together"): the page is listed and summed nowhere.
    ids.car = await invoice('CAR', 'matched', 500);
    const carRun = await run(ids.car, 50);
    // A decided credit on the carrier: a person accepted a ₪50 price rise (`resolved_at` set: an accepted
    // row without it is the engine's tolerance, waived). The credit line, the carrier's note and the
    // export's credit columns read it, before VAT (`vatBasisOf`).
    await sql`
      insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value,
        requires_role, resolution_status, resolved_at, rule_id)
      values (${carRun}, ${rid}, 'PRICE_HIGHER', 'warn', 50, 0, 50, 'owner', 'accepted', now(), ${TAG})`;
    ids.inc = await invoice('INC', 'matched', 120, { raw: { paidWith: { invoiceId: ids.car } } });
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await cleanup(sql);
  } finally {
    await sql.end();
  }
});

async function stateFor(browser: Browser, baseURL: string, role: Role): Promise<StorageState> {
  if (!states.has(role)) {
    const ctx = await browser.newContext({ baseURL });
    await ctx.addCookies([{ name: 'rm_cookie_consent', value: 'necessary', url: baseURL }]);
    const page = await ctx.newPage();
    await page.goto('/login');
    await page.locator('form:has(#password) [name=email]').fill(`${role}@kfar-hazeitim.test`);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form:has(#password) button[type=submit]').click();
    await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
    states.set(role, await ctx.storageState());
    await ctx.close();
  }
  return states.get(role)!;
}

async function open(browser: Browser, baseURL: string, role: Role, locale: 'he' | 'en', device: typeof PHONE | typeof DESK) {
  const ctx = await browser.newContext({ ...device, baseURL, storageState: await stateFor(browser, baseURL, role) });
  await ctx.addCookies([
    { name: 'rm_locale', value: locale, url: baseURL },
    { name: 'rm_cookie_consent', value: 'necessary', url: baseURL },
  ]);
  const page = await ctx.newPage();
  const res = await page.goto(PATH);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  return { page, status: res?.status() ?? 0 };
}

/**
 * Every axe violation at every impact level on the screen's own content (a11y.spec's tags; `wcag22aa`
 * adds W3-01's target-size). The shared sidebar is DS3-02's (lib/nav/shell): on main its support links
 * already fail label-content-name-mismatch ("תנאים" shown, "תנאי שימוש" named), reported in the pull
 * request; a11y.spec.ts covers the shell.
 */
async function axeViolations(page: Page, tags: string[] = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']): Promise<string[]> {
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async (values) => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      { exclude: [['nextjs-portal'], ['#main-content [role=status]'], ['[data-testid="sidebar"]']] },
      { runOnly: { type: 'tag', values } },
    );
    return res.violations.flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact}) @ ${n.target.join(' ')}`));
  }, tags);
}

/** a11y.spec's touch-target rule, on the screen's content: 44×44, links inside running text exempt. */
async function smallTouchTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body;
    const sel = 'button, select, summary, input, textarea, [role=button], [role=radio], [role=tab], a[href]';
    return [...main.querySelectorAll<HTMLElement>(sel)]
      .filter((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1 || s.visibility === 'hidden' || el.closest('.sr-only')) return false;
        if (el.closest('nextjs-portal')) return false;
        if (el.tagName === 'A' && s.display === 'inline') return false;
        if (el instanceof HTMLInputElement && ['hidden', 'file'].includes(el.type)) return false;
        if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) {
          if ([...(el.labels ?? [])].some((l) => l.getBoundingClientRect().height >= 44)) return false;
        }
        return r.width < 44 || r.height < 44;
      })
      .map((el) => {
        const r = el.getBoundingClientRect();
        return `${Math.round(r.width)}×${Math.round(r.height)} ${el.outerHTML.slice(0, 100)}`;
      });
  });
}

/** A text without direction marks and no-break spaces (as a person reads it). */
const plain = (text: string) => text.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ').trim();

/** One CSV line's cells (RFC 4180: a quoted cell may hold commas and doubled quotes). */
function csvCells(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cell);
      cell = '';
    } else cell += ch;
  }
  out.push(cell);
  return out;
}

/** The last 2-dp ₪ amount in a text, in agorot ("₪1,234.56" → 123456). */
function agorotOf(text: string): number {
  const all = text.match(/\d{1,3}(?:,\d{3})*\.\d{2}/g) ?? [];
  return Math.round(Number((all[all.length - 1] ?? 'NaN').replace(/,/g, '')) * 100);
}

interface GroupInfo {
  id: string;
  dot: string;
  count: number;
  sum: number;
  rows: string[];
  included: string[];
  decide: { filled: boolean; href: string } | null;
  readOnly: boolean;
}

async function groupsOf(page: Page): Promise<GroupInfo[]> {
  const raw = await page.locator('[data-testid="payrun-group"]').evaluateAll((els) =>
    els.map((g) => {
      const decide = g.querySelector<HTMLAnchorElement>('[data-testid="payrun-decide"]');
      return {
        id: g.getAttribute('data-group') ?? '',
        dot: g.getAttribute('data-dot') ?? '',
        countText: g.querySelector('[data-testid="payrun-group-count"]')?.textContent ?? '0',
        sumText: g.querySelector('[data-testid="payrun-group-sum"]')?.textContent ?? '',
        rows: [...g.querySelectorAll('[data-testid="payrun-invoice"]')].map((r) => r.getAttribute('data-invoice') ?? ''),
        included: [...g.querySelectorAll('[data-testid="payrun-included"]')].map((r) => r.getAttribute('data-invoice') ?? ''),
        decide: decide ? { filled: decide.getAttribute('data-filled') === 'true', href: decide.getAttribute('href') ?? '' } : null,
        readOnly: !!g.querySelector('[data-testid="payrun-readonly"]'),
      };
    }),
  );
  return raw.map((g) => ({
    id: g.id,
    dot: g.dot,
    count: Number(g.countText.replace(/[^\d]/g, '') || '0'),
    sum: g.sumText ? agorotOf(g.sumText) : 0,
    rows: g.rows,
    included: g.included,
    decide: g.decide,
    readOnly: g.readOnly,
  }));
}

async function tile(page: Page, which: 'payable' | 'held'): Promise<{ count: number; agorot: number }> {
  const el = page.getByTestId(`payrun-tile-${which}`);
  const count = Number((await el.locator('.num').first().innerText()).replace(/[^\d]/g, ''));
  return { count, agorot: agorotOf(await el.innerText()) };
}

/** Σ of the desk table's payable rows and its totals row, in agorot. */
async function payableDesk(page: Page): Promise<{ rows: number[]; total: number }> {
  const table = page.getByTestId('payrun-payable-table');
  const rows = await table.locator('tbody [data-testid="payrun-invoice"]').evaluateAll((trs) =>
    trs.map((tr) => (tr.querySelectorAll('td')[5]?.textContent ?? '')),
  );
  const total = (await table.getByTestId('payrun-total').innerText()) ?? '';
  return { rows: rows.map(agorotOf), total: agorotOf(total) };
}

function expectGroupOrder(groups: GroupInfo[]) {
  const seen = groups.map((g) => g.id);
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen).toEqual(GROUP_ORDER.filter((id) => seen.includes(id)));
}

test.describe.configure({ mode: 'serial' });

test('owner at 1440: groups by who holds, own first, one filled "להחלטה", the sums add up', async ({ browser, baseURL }) => {
  const { page, status } = await open(browser, baseURL!, 'owner', 'he', DESK);
  expect(status).toBe(200);
  const groups = await groupsOf(page);
  expectGroupOrder(groups);

  // The head is the reference's (SPEC §6.1): the title, the quiet chip and the export; no back link.
  await expect(page.locator('main').getByRole('link', { name: 'אישורים', exact: true })).toHaveCount(0);
  // The chip shows the period in force; main's month filter opens from it, and Esc closes it.
  const chip = page.getByRole('button', { name: 'סינון לפי חודש חשבונית: כל מה שפתוח' });
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('payrun-month-last')).toHaveCount(0);
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  const choices = page.getByRole('navigation', { name: 'סינון לפי חודש חשבונית' }).getByRole('link');
  await expect(choices).toHaveText(['כל מה שפתוח', 'החודש', 'חודש קודם']);
  await expect(page.getByTestId('payrun-month-all')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('payrun-month-last')).toHaveAttribute('href', '/dashboard/approvals/pay-run?m=-1');
  await page.keyboard.press('Escape');
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await expect(chip).toBeFocused();

  // One filled "להחלטה" at most, on the first decision group the viewer may decide.
  const decideGroups = groups.filter((g) => g.decide);
  const filled = groups.filter((g) => g.decide?.filled);
  expect(filled.length).toBeLessThanOrEqual(1);
  if (decideGroups.length) expect(decideGroups[0]!.decide!.filled).toBe(true);
  for (const g of decideGroups) expect(g.decide!.href).toMatch(new RegExp(`^/dashboard/approvals\\?invoice=${UUID}&sel=${UUID}$`));

  // Σ of the groups = the held tile (to the agora); Σ of their counts = its count; included rows count nowhere.
  const held = await tile(page, 'held');
  expect(groups.reduce((s, g) => s + g.sum, 0)).toBe(held.agorot);
  expect(groups.reduce((s, g) => s + g.count, 0)).toBe(held.count);
  for (const g of groups) expect(g.count).toBe(g.rows.length);

  // Σ of the payable table = its totals row = the payable tile.
  const payable = await tile(page, 'payable');
  const desk = await payableDesk(page);
  expect(desk.rows.reduce((s, a) => s + a, 0)).toBe(desk.total);
  expect(desk.total).toBe(payable.agorot);
  expect(desk.rows.length).toBe(payable.count);

  // The fixture: the duplicate waits for the bookkeeper; the owner may decide it too (secondary).
  const bk = groups.find((g) => g.id === 'bookkeeper');
  expect(bk?.rows).toContain(ids.dup);
  expect(bk?.decide).not.toBeNull();
  expect(bk!.decide!.filled).toBe(decideGroups[0]!.id === 'bookkeeper');
  // "להחלטה" opens the very gap the fixture seeded.
  expect(bk!.decide!.href).toBe(`/dashboard/approvals?invoice=${ids.dup}&sel=${ids.dupGap}`);
  const dupWhy = await page.locator(`[data-invoice="${ids.dup}"] [data-testid="payrun-status"]`).innerText();
  expect(dupWhy).toContain('עותק כפול');
  expect(dupWhy).toContain('כולל מע״מ');
  expect(dupWhy).not.toContain('לפני מע״מ');

  // The last group: the open page (summed, its inbox link secondary), then the included page (summed nowhere).
  const other = groups.find((g) => g.id === 'other')!;
  expect(other.rows).toContain(ids.page);
  expect(other.rows).not.toContain(ids.inc);
  expect(other.included).toEqual(expect.arrayContaining([ids.inc]));
  const inbox = page.locator(`[data-invoice="${ids.page}"] [data-testid="payrun-to-inbox"]`);
  await expect(inbox).toHaveAttribute('href', `/dashboard/inbox/compare?invoice=${ids.page}`);
  await expect(page.locator(`[data-testid="payrun-included"][data-invoice="${ids.inc}"] [data-testid="payrun-carrier"]`)).toHaveAttribute(
    'href',
    `/dashboard/invoices/${ids.car}`,
  );
  // The carrier itself can be paid.
  await expect(page.locator(`[data-testid="payrun-payable-table"] [data-invoice="${ids.car}"]`)).toHaveCount(1);

  // The dots: a decision group is red or amber by its gaps, the allocation group amber, the link and the last group grey.
  for (const g of groups) {
    if (['mine', 'owner', 'manager', 'bookkeeper'].includes(g.id)) expect(['block', 'warn']).toContain(g.dot);
    else expect(g.dot).toBe(g.id === 'alloc' ? 'warn' : 'neutral');
  }
  // "ממתינות לשיוך" offers no decision; every row of "חסר מספר הקצאה" asks the supplier for the number.
  const link = page.locator('[data-testid="payrun-group"][data-group="link"]');
  if (await link.count()) await expect(link.locator('[data-testid^="payrun-decide"], [data-testid="payrun-readonly"]')).toHaveCount(0);
  for (const status of await page.locator('[data-testid="payrun-group"][data-group="alloc"] [data-testid="payrun-status"]').allInnerTexts()) {
    expect(status).toContain('בקשו את המספר מהספק');
  }
  // An included invoice prints no ₪ (its ₪ is its carrier's); a held row's basis is there for a screen reader at a desk.
  expect(await page.locator(`[data-testid="payrun-included"][data-invoice="${ids.inc}"]`).innerText()).not.toContain('₪');
  expect(await page.locator('[data-testid="payrun-group"] [data-testid="payrun-invoice"]').first().textContent()).toContain('כולל מע״מ');
  // Every row here is unpaid, so none says it was paid ("שולם כפי שחויב" and "שמשולמת" are a gap's decision
  // and an included invoice's carrier). Outside the rows, only the owner's offer for old invoices names it.
  for (const text of await page.locator('[data-testid="payrun-invoice"], [data-testid="payrun-included"]').allInnerTexts()) expect(text).not.toMatch(/שולמה|שולמו|כשולם/);

  // Decision 6 in words: while a decision group holds an invoice, the sentence sums it ("… מחזיקים חשבוניות
  // של ₪Y …"), never "none" ("אין פער שמחזיק חשבונית." contains "מחזיק" too) and, as no holding read fails
  // here, never "unknown"; its ₪Y (the last amount) is exactly the decision groups' sums.
  const sentence = await page.getByTestId('payrun-sentence').innerText();
  const decisionGroups = groups.filter((g) => ['mine', 'owner', 'manager', 'bookkeeper'].includes(g.id));
  if (decisionGroups.length) {
    expect(sentence).not.toMatch(/אין פער|לא כל הפרטים נטענו/);
    expect(sentence).toMatch(/מחזיק(ים)? חשבוני(ת|ות) של/);
    expect(agorotOf(sentence)).toBe(decisionGroups.reduce((s, g) => s + g.sum, 0));
  } else {
    expect(sentence).toBe('אין פער שמחזיק חשבונית.');
  }
  // The credit line carries the carrier's seeded ₪50 credit, with its basis (the demo has no credit on an
  // unpaid invoice of its own); the carrier's note says it too.
  const credit = plain(await page.getByTestId('payrun-credit').innerText());
  expect(credit).toMatch(/^זיכויים לקזז: .*\d.* לפני מע״מ$/);
  expect(agorotOf(credit)).toBe(5000);
  const carNote = plain(await page.locator(`[data-testid="payrun-payable-table"] tbody [data-invoice="${ids.car}"]`).innerText());
  expect(carNote).toMatch(/50\.00.*בבקשת זיכוי, לפני מע״מ/);

  // Marking as paid is in the batch bar alone, once something is selected, and is never filled.
  await expect(page.getByRole('button', { name: /סמנו כשולמ/ })).toHaveCount(0);
  const pick = page.locator('[data-testid="payrun-payable-table"] [data-testid="payrun-select"]').first();
  await pick.check();
  const bar = page.locator('[data-batchbar]');
  await expect(bar).toBeVisible();
  await expect(bar.getByRole('button', { name: 'סמנו כשולמו…' })).toBeVisible();
  await expect(bar.locator('button.bg-primary')).toHaveCount(0);
  await pick.uncheck();
  await expect(bar).toHaveCount(0);
  // At most one filled primary on the page (a decision group's "להחלטה"), never the export or a row's link.
  expect(await page.locator('main .bg-primary-bold').count()).toBeLessThanOrEqual(1);
  expect(await axeViolations(page)).toEqual([]);
  expect(await axeViolations(page, ['wcag22aa'])).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.context().close();
});

test('manager at 1440: own group first; the owner\'s and the bookkeeper\'s read "לקריאה בלבד"', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'manager', 'he', DESK);
  const groups = await groupsOf(page);
  expectGroupOrder(groups);
  for (const g of groups.filter((x) => x.id === 'owner' || x.id === 'bookkeeper')) {
    expect(g.readOnly).toBe(true);
    expect(g.decide).toBeNull();
  }
  const mine = groups.find((g) => g.id === 'mine');
  if (mine) expect(mine.decide?.filled).toBe(true);
  expect(groups.filter((g) => g.decide?.filled).length).toBeLessThanOrEqual(1);
  await page.context().close();
});

test('bookkeeper at 1440: its own duplicate first with the only filled button; dense rows carry ₪ in the head', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'bookkeeper', 'he', DESK);
  const groups = await groupsOf(page);
  expectGroupOrder(groups);
  expect(groups[0]!.id).toBe('mine');
  expect(groups[0]!.rows).toContain(ids.dup);
  expect(groups[0]!.decide?.filled).toBe(true);
  expect(groups[0]!.decide?.href).toBe(`/dashboard/approvals?invoice=${ids.dup}&sel=${ids.dupGap}`);
  for (const g of groups.filter((x) => x.id === 'owner' || x.id === 'manager')) {
    expect(g.readOnly).toBe(true);
    expect(g.decide).toBeNull();
  }
  // Dense at a desk by default: "סכום, ₪ כולל מע״מ" in the head, the figures without ₪.
  const table = page.getByTestId('payrun-payable-table');
  await expect(table.locator('thead')).toContainText('סכום, ₪ כולל מע״מ');
  const cell = await table.locator('tbody [data-testid="payrun-invoice"]').first().locator('td').nth(5).innerText();
  expect(cell).not.toContain('₪');
  await page.context().close();
});

test('the owner never gets ₪ in the column head, whatever density was chosen', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'owner', 'he', DESK);
  await page.context().addCookies([{ name: 'rm_density', value: 'compact', url: baseURL! }]);
  await page.reload();
  const table = page.getByTestId('payrun-payable-table');
  await expect(table.locator('thead')).toContainText('סכום כולל מע״מ');
  await expect(table.locator('thead')).not.toContainText('₪');
  expect(await table.locator('tbody [data-testid="payrun-invoice"]').first().locator('td').nth(5).innerText()).toContain('₪');
  await page.context().close();
});

test('"להחלטה" opens the desk on the invoice and the gap', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'bookkeeper', 'he', DESK);
  const decide = page.locator('[data-testid="payrun-decide"][data-filled="true"]');
  await expect(decide).toHaveCount(1);
  const href = (await decide.getAttribute('href'))!;
  expect(href).toBe(`/dashboard/approvals?invoice=${ids.dup}&sel=${ids.dupGap}`);
  await decide.click();
  await page.waitForURL((u) => u.pathname === '/dashboard/approvals' && u.searchParams.get('invoice') === ids.dup && u.searchParams.get('sel') === ids.dupGap);
  await page.context().close();
});

test('phone 390: tiles two in a row, rows stacked, every amount with ₪ and "כולל מע״מ", 44 px targets, no overflow', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'bookkeeper', 'he', PHONE);
  const a = await page.getByTestId('payrun-tile-payable').boundingBox();
  const b = await page.getByTestId('payrun-tile-held').boundingBox();
  expect(a && b && Math.abs(a.y - b.y) < 2).toBe(true);
  // On a phone the density is fixed: the payable cards carry ₪ and their basis.
  const cards = page.locator('[data-testid="payrun-payable"] li[data-testid="payrun-invoice"]');
  const n = await cards.count();
  for (let i = 0; i < Math.min(n, 4); i++) {
    const text = await cards.nth(i).innerText();
    expect(text).toContain('₪');
    expect(text).toContain('כולל מע״מ');
  }
  const heldRow = page.locator('[data-testid="payrun-group"] [data-testid="payrun-invoice"]').first();
  if (await heldRow.count()) expect(await heldRow.innerText()).toContain('כולל מע״מ');
  // Every control and every link that is not inside running text is at least 44×44 (a11y.spec's rule).
  expect(await smallTouchTargets(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(await axeViolations(page)).toEqual([]);
  await page.context().close();
});

test('owner at 390: 44 px targets, target-size (wcag22aa) and axe clean, with the open page\'s link', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'owner', 'he', PHONE);
  await expect(page.locator(`[data-invoice="${ids.page}"] [data-testid="payrun-to-inbox"]`)).toBeVisible();
  expect(await smallTouchTargets(page)).toEqual([]);
  expect(await axeViolations(page)).toEqual([]);
  expect(await axeViolations(page, ['wcag22aa'])).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.context().close();
});

test('the owner at 1280 and 1024: no horizontal scroll', async ({ browser, baseURL }) => {
  for (const width of [1280, 1024]) {
    const { page } = await open(browser, baseURL!, 'owner', 'he', { viewport: { width, height: 900 } });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `at ${width}`).toBeLessThanOrEqual(0);
    await page.context().close();
  }
});

test('the export: the twelve columns, one line per held, included and payable invoice', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'owner', 'he', DESK);
  await expect(page.getByTestId('payrun-csv')).toHaveText('ייצוא להנהלת החשבונות');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('payrun-csv').click()]);
  const text = readFileSync((await download.path())!, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split('\r\n');
  expect(lines[0]).toBe(
    [
      'ספק',
      'מספר חשבונית',
      'תאריך',
      'לתשלום עד',
      'קבוצה',
      'סיבה או הערה',
      'סכום החשבונית (כולל מע״מ)',
      'פער פתוח, ₪ לפני מע״מ',
      'פער פתוח, ₪ כולל מע״מ',
      'פער פתוח, ₪ מע״מ',
      'זיכוי לבקש, ₪ לפני מע״מ',
      'זיכוי לבקש, ₪ מע״מ',
    ]
      .map((h) => (/[",]/.test(h) ? `"${h.replace(/"/g, '""')}"` : h))
      .join(','),
  );
  const held = await page.locator('[data-testid="payrun-group"] [data-testid="payrun-invoice"]').count();
  const included = await page.locator('[data-testid="payrun-included"]').count();
  const payable = await page.locator('[data-testid="payrun-payable-table"] tbody [data-testid="payrun-invoice"]').count();
  expect(lines.length - 1).toBe(held + included + payable);
  expect(text).not.toMatch(/[\u200e\u200f\u2066-\u2069]/);
  // The carrier's credit in main's "זיכוי לבקש", by basis: ₪50 before VAT, nothing on VAT.
  const car = csvCells(lines.find((l) => l.includes(`${PREFIX}CAR`))!);
  expect(car[10]).toBe('50');
  expect(car[11]).toBe('');
  expect(car[5]).toContain('בבקשת זיכוי, לפני מע״מ');
  // The included page has no amount and no credit of its own.
  const inc = csvCells(lines.find((l) => l.includes(`${PREFIX}INC`))!);
  expect([inc[6], inc[10], inc[11]]).toEqual(['', '', '']);
  await page.context().close();
});

test('English at 1440: the same screen in English, axe-clean', async ({ browser, baseURL }) => {
  const { page, status } = await open(browser, baseURL!, 'owner', 'en', DESK);
  expect(status).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pay run');
  await expect(page.getByRole('heading', { level: 2, name: 'Why invoices are on hold' })).toBeVisible();
  // The sentence: "… hold invoices of …" while a decision group exists, else "No gap holds an invoice." ("holds" is in both).
  const en = await page.getByTestId('payrun-sentence').innerText();
  const enGroups = await page.locator('[data-testid="payrun-group"][data-group="mine"], [data-testid="payrun-group"][data-group="owner"], [data-testid="payrun-group"][data-group="manager"], [data-testid="payrun-group"][data-group="bookkeeper"]').count();
  if (enGroups > 0) {
    // Any of the four plurals ("Gap(s) … hold(s) an invoice / invoices of …"); never "none" or "unknown" here.
    expect(en).toMatch(/\bholds? (an invoice|invoices) of /);
    expect(en).not.toMatch(/No gap holds|Not every detail loaded/);
  } else {
    expect(en).toBe('No gap holds an invoice.');
  }
  expect(await axeViolations(page)).toEqual([]);
  await page.context().close();
});

test('he: ₪ sits left of the digits in a payable amount and in the held tile', async ({ browser, baseURL }) => {
  const { page } = await open(browser, baseURL!, 'owner', 'he', DESK);
  for (const target of [
    page.locator('[data-testid="payrun-payable-table"] tbody [data-testid="payrun-invoice"] td').nth(5),
    page.getByTestId('payrun-tile-held'),
  ]) {
    const pos = await target.evaluate((root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let glyph: DOMRect | null = null;
      let digit: DOMRect | null = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const s = n.textContent ?? '';
        for (let i = 0; i < s.length; i++) {
          if (!glyph && s[i] === '₪') {
            range.setStart(n, i);
            range.setEnd(n, i + 1);
            glyph = range.getBoundingClientRect();
          }
          if (!digit && /\d/.test(s[i]!)) {
            range.setStart(n, i);
            range.setEnd(n, i + 1);
            digit = range.getBoundingClientRect();
          }
        }
      }
      return glyph && digit ? { glyph: glyph.left, digit: digit.left } : null;
    });
    expect(pos).not.toBeNull();
    expect(pos!.glyph).toBeLessThan(pos!.digit);
  }
  await page.context().close();
});
