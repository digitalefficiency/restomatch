import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql } from './helpers';
import { he as apHe } from '../lib/i18n/messages/approvals/he';
import { he as viewsHe } from '../lib/i18n/messages/views/he';
import { gapHe } from '../lib/i18n/messages/invoices/gap';

/**
 * INV-04 · approvals by role (WORKPLAN INV-04; SPEC §5), on the seeded demo restaurant: the owner's saved session, the
 * manager and the bookkeeper signed in once each with the seeded password (Auth.js's own endpoints, as DS3-04 does:
 * no magic link, no extra member), their sessions kept for the file.
 *
 * Fixture (invoices `INV04-*`, the cleanup key for every row; `rule_id 'e2e-INV-04'`, except A-O's 'severity-block',
 * the rule its "why" line reads; the demo restaurant's first supplier by name), created and removed here. Every
 * scenario opens `?invoice=` or `?sel=`, and a decision is pressed only once the evidence shows a fixture gap: a demo
 * gap is never decided.
 *   INV04-A · A-O QTY_OVER block Δ60 (the owner's), A-M PRICE_HIGHER warn Δ25 (the manager's), A-K DUPLICATE_INVOICE
 *             block Δ1180 (the bookkeeper's): one gap in each role's group;
 *   INV04-F · F-O PRICE_HIGHER warn Δ20 (the owner's), the invoice's only gap: deciding it empties the filtered desk;
 *   INV04-P · P-M PRICE_HIGHER warn Δ20 (the manager's), made 3 days ago: the manager passes it on;
 *   INV04-D · D-K DUPLICATE_INVOICE block Δ1180 (bookkeeping's): the bookkeeper may pass a duplicate on;
 *   INV04-T · T-O1 PRICE_HIGHER warn Δ20 and T-O2 PRICE_HIGHER warn Δ15 (the owner's): decided under "הוחלט היום".
 *
 * Counts, sums and days are read from the API as the same viewer (`approvals.queueSummary`), never typed here; words
 * come from the message files.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const TAG = 'e2e-INV-04';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

test.use({ storageState: OWNER_STATE, viewport: DESKTOP });

type Role = 'owner' | 'manager' | 'bookkeeper';
type GapKey = 'AO' | 'AM' | 'AK' | 'FO' | 'PM' | 'DK' | 'TO1' | 'TO2';
interface Fx {
  inv: Record<'A' | 'F' | 'P' | 'D' | 'T', string>;
  gap: Record<GapKey, string>;
}
let fx: Fx;

/** Where each fixture gap is routed when the fixture is fresh (beforeEach puts it back). */
const ROUTED: Record<GapKey, Role> = {
  AO: 'owner',
  AM: 'manager',
  AK: 'bookkeeper',
  FO: 'owner',
  PM: 'manager',
  DK: 'bookkeeper',
  TO1: 'owner',
  TO2: 'owner',
};
/** INV04-A's gap in each role's group. */
const A_GAP: Record<Role, GapKey> = { owner: 'AO', manager: 'AM', bookkeeper: 'AK' };
/** The groups' order for each viewer: the own group first, then the others in the places' order (SPEC §5.2). */
const ORDER: Record<Role, Role[]> = {
  owner: ['owner', 'manager', 'bookkeeper'],
  manager: ['manager', 'owner', 'bookkeeper'],
  bookkeeper: ['bookkeeper', 'owner', 'manager'],
};

type Sql = ReturnType<typeof e2eSql>;

/** Everything the fixture made, and what the decisions wrote, in FK order; the gaps found through their invoices. */
async function cleanup(sql: Sql) {
  const invoices = sql`select id from invoices where invoice_number like 'INV04-%'`;
  const gaps = sql`select d.id from discrepancies d join match_runs m on m.id = d.match_run_id where m.invoice_id in (${invoices})`;
  await sql`delete from recovery_events where claim_id in (
    select id from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices}))`;
  await sql`delete from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices})`;
  await sql`delete from notifications_outbox where related_entity_id in (${gaps})`;
  await sql`delete from activity_events where entity_id in (${gaps})`;
  await sql`delete from audit_log where entity_id in (${gaps})`;
  await sql`delete from discrepancies where id in (${gaps})`;
  await sql`delete from match_runs where invoice_id in (${invoices})`;
  await sql`delete from invoice_lines where invoice_id in (${invoices})`;
  await sql`delete from invoices where invoice_number like 'INV04-%'`;
}

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    await cleanup(sql); // a crashed run's leftovers
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const rid = r!.id;
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${rid} order by name limit 1`;
    const invoice = async (n: string) => {
      const [inv] = await sql<{ id: string }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, total_incl_vat,
          status, source)
        values (${rid}, ${sup!.id}, ${n}, now() - interval '5 days', now() + interval '20 days', 1000, 1180, 'matched', 'manual')
        returning id`;
      return inv!.id;
    };
    const line = async (inv: string, item: string, qty: number, unit: string, price: number) => {
      const [l] = await sql<{ id: string }[]>`
        insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
        values (${inv}, ${item}, ${qty}, ${unit}, ${price}, ${qty * price}) returning id`;
      return l!.id;
    };
    const run = async (inv: string, status: string) => {
      const [m] = await sql<{ id: string }[]>`
        insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
        values (${rid}, ${inv}, ${status}, 0) returning id`;
      return m!.id;
    };
    // The desk orders the gaps of one level by their wait, to the millisecond, then by id (INV-00's order, the
    // server's too). Inserted one after another, two gaps can share a millisecond on a quick database, and then their
    // random ids order them: each gap starts its wait 1 ms after the one before it (T-O1 before T-O2).
    let made = 0;
    const gap = async (
      mr: string,
      type: string,
      severity: 'block' | 'warn',
      delta: number,
      role: Role,
      o: { exp?: number; act?: number; tol?: string; il?: string; rule?: string; ageDays?: number },
    ) => {
      const [d] = await sql<{ id: string }[]>`
        insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value,
          tolerance_used, requires_role, resolution_status, invoice_line_id, rule_id, created_at)
        values (${mr}, ${rid}, ${type}, ${severity}, ${delta}, ${o.exp ?? null}, ${o.act ?? null}, ${o.tol ?? null}, ${role},
          'open', ${o.il ?? null}, ${o.rule ?? TAG},
          now() - make_interval(days => ${o.ageDays ?? 0}) + ${made++}::int * interval '1 millisecond')
        returning id`;
      return d!.id;
    };
    const PRICE_TOL = 'price: ±2% or ₪5';

    const invA = await invoice('INV04-A');
    const mrA = await run(invA, 'blocked');
    const AO = await gap(mrA, 'QTY_OVER', 'block', 60, 'owner', {
      exp: 5,
      act: 8,
      tol: 'billed quantity exceeds received quantity',
      il: await line(invA, 'גבינת פטה', 8, 'ק״ג', 20),
      rule: 'severity-block',
    });
    const AM = await gap(mrA, 'PRICE_HIGHER', 'warn', 25, 'manager', {
      exp: 10,
      act: 12.5,
      tol: PRICE_TOL,
      il: await line(invA, 'קמח לבן', 10, 'שק', 12.5),
    });
    const AK = await gap(mrA, 'DUPLICATE_INVOICE', 'block', 1180, 'bookkeeper', {});

    const invF = await invoice('INV04-F');
    const FO = await gap(await run(invF, 'major'), 'PRICE_HIGHER', 'warn', 20, 'owner', {
      exp: 4,
      act: 6,
      tol: PRICE_TOL,
      il: await line(invF, 'חלב 3%', 10, 'ליטר', 6),
    });

    const invP = await invoice('INV04-P');
    const PM = await gap(await run(invP, 'major'), 'PRICE_HIGHER', 'warn', 20, 'manager', {
      exp: 4,
      act: 6,
      tol: PRICE_TOL,
      il: await line(invP, 'שמנת מתוקה', 10, 'ליטר', 6),
      ageDays: 3,
    });
    const invD = await invoice('INV04-D');
    const DK = await gap(await run(invD, 'blocked'), 'DUPLICATE_INVOICE', 'block', 1180, 'bookkeeper', {});

    const invT = await invoice('INV04-T');
    const mrT = await run(invT, 'major');
    const TO1 = await gap(mrT, 'PRICE_HIGHER', 'warn', 20, 'owner', {
      exp: 4,
      act: 6,
      tol: PRICE_TOL,
      il: await line(invT, 'שמן זית', 10, 'ליטר', 6),
    });
    const TO2 = await gap(mrT, 'PRICE_HIGHER', 'warn', 15, 'owner', {
      exp: 3,
      act: 4.5,
      tol: PRICE_TOL,
      il: await line(invT, 'מלח גס', 10, 'ק״ג', 4.5),
    });

    fx = { inv: { A: invA, F: invF, P: invP, D: invD, T: invT }, gap: { AO, AM, AK, FO, PM, DK, TO1, TO2 } };
  } finally {
    await sql.end();
  }
});

test.beforeEach(async ({ context }) => {
  const sql = e2eSql();
  try {
    const ids = Object.values(fx.gap);
    await sql`delete from recovery_events where claim_id in (select id from recovery_claims where discrepancy_id in ${sql(ids)})`;
    await sql`delete from recovery_claims where discrepancy_id in ${sql(ids)}`;
    await sql`delete from notifications_outbox where related_entity_id in ${sql(ids)}`;
    await sql`delete from activity_events where entity_id in ${sql(ids)}`;
    await sql`delete from audit_log where entity_id in ${sql(ids)}`;
    for (const [key, role] of Object.entries(ROUTED) as [GapKey, Role][]) {
      await sql`
        update discrepancies set resolution_status = 'open', resolved_by = null, resolved_at = null, resolution_note = null,
          requires_role = ${role}
        where id = ${fx.gap[key]}`;
    }
  } finally {
    await sql.end();
  }
  await setCookies(context);
});

test.afterAll(async () => {
  const sql = e2eSql();
  try {
    await cleanup(sql);
  } finally {
    await sql.end();
  }
});

/* ───────────────────────────── helpers ───────────────────────────── */

async function setCookies(context: BrowserContext) {
  const url = test.info().project.use.baseURL!;
  await context.addCookies([
    { name: 'rm_locale', value: 'he', url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
}

/** The seeded demo password through Auth.js's own endpoints (W1-04:26-39): no magic link, no extra member. */
async function signIn(page: Page, email: string): Promise<void> {
  const csrf = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
  const res = await page.request.post('/api/auth/callback/credentials', {
    form: { email, password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
    maxRedirects: 0,
  });
  expect(res.status(), `password sign-in for ${email}`).toBeLessThan(400);
}

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
/** One sign-in per role for the file (the shared sign-in budget, e2e/helpers.ts). */
const states = new Map<Role, StorageState>();

async function stateFor(browser: Browser, role: Role): Promise<StorageState | string> {
  if (role === 'owner') return OWNER_STATE;
  const known = states.get(role);
  if (known) return known;
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL! });
  try {
    await signIn(await ctx.newPage(), `${role}@kfar-hazeitim.test`);
    const state = await ctx.storageState();
    states.set(role, state);
    return state;
  } finally {
    await ctx.close();
  }
}

/** A fresh context signed in as `role`, in Hebrew, consent given. */
async function pageAs(browser: Browser, role: Role, viewport = DESKTOP): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: test.info().project.use.baseURL!,
    viewport,
    storageState: await stateFor(browser, role),
  });
  await setCookies(ctx);
  return { ctx, page: await ctx.newPage() };
}

/** `approvals.queueSummary` as the page's viewer (its cookies), under the given invoices. */
async function queueSummaryOf(page: Page, invoiceIds: string[]) {
  const input = encodeURIComponent(JSON.stringify({ json: { invoiceIds } }));
  const res = await page.request.get(`/api/trpc/approvals.queueSummary?input=${input}`);
  expect(res.ok(), 'approvals.queueSummary').toBe(true);
  type Entry = { role: Role; count: number; openAgorot: { excl: number; incl: number; vat: number }; mine: boolean; canAct: boolean };
  return ((await res.json()) as { result: { data: { json: { byRouting: Entry[] } } } }).result.data.json;
}

interface Call {
  path: string;
  input: unknown;
}
/** Every tRPC POST (`/api/trpc/<a,b>?batch=1`, superjson `{"0":{"json":…}}`) as `{path, input}`, in order (DS3-04). */
function recordTrpc(page: Page): Call[] {
  const calls: Call[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/trpc/')) return;
    const paths = decodeURIComponent(url.pathname.slice('/api/trpc/'.length)).split(',');
    let body: Record<string, { json?: unknown }> = {};
    try {
      body = JSON.parse(req.postData() ?? '{}') as typeof body;
    } catch {
      /* not a JSON batch */
    }
    paths.forEach((path, i) => calls.push({ path, input: body[String(i)]?.json }));
  });
  return calls;
}
const DECISIONS = ['approve', 'reject', 'escalate', 'decideMany', 'reopen', 'reopenMany'].map((p) => `approvals.${p}`);
/** The decision calls among the recorded ones. */
const decisions = (calls: Call[]) => calls.filter((c) => DECISIONS.includes(c.path));
const DECISION_RE = /\/api\/trpc\/[^?]*approvals\.(approve|reject|escalate|decideMany|reopen|reopenMany)\b/;
/** Do it and wait for the decision's response. */
async function sent(page: Page, act: () => Promise<unknown>) {
  const response = page.waitForResponse((r) => DECISION_RE.test(r.url()));
  await act();
  await response;
}

const ev = (p: Page) => p.getByTestId('approval-evidence');

/** `settings.effective` as the page's viewer reads it: the card's numbers (amounts in ₪, percents as fractions). */
async function settingsEffective(page: Page) {
  const res = await page.request.get('/api/trpc/settings.effective');
  expect(res.ok(), 'settings.effective').toBe(true);
  type V = Record<string, { value: number }>;
  const d = ((await res.json()) as { result: { data: { json: { approvalThresholds: V; tolerances: V } } } }).result.data.json;
  return {
    largeNoOrder: d.approvalThresholds.largeInvoiceWithoutPo!.value,
    large: d.approvalThresholds.cumulativeLargeAmount!.value,
    largePct: d.approvalThresholds.cumulativeLargePct!.value,
    medium: d.approvalThresholds.cumulativeMediumAmountMin!.value,
    mediumPct: d.approvalThresholds.cumulativeMediumPctMin!.value,
    blockPct: d.tolerances.blockPricePercent!.value,
  };
}

/** A fixture gap as the database has it now. */
async function dbRow(id: string): Promise<{ requires_role: string | null; resolution_status: string }> {
  const sql = e2eSql();
  try {
    const [r] = await sql<{ requires_role: string | null; resolution_status: string }[]>`
      select requires_role, resolution_status from discrepancies where id = ${id}`;
    return r!;
  } finally {
    await sql.end();
  }
}

/** Without the bidi isolates and marks (U+2066-2069, U+200E, U+200F), spaces (NBSP included) as one space (DS3-04). */
const plainText = (text: string | null) =>
  (text ?? '')
    .replace(/[\u2066-\u2069\u200e\u200f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

async function notBody(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.activeElement != null && document.activeElement !== document.body))
    .toBe(true);
}

/** The desk has hydrated: React's fiber sits on its last control. */
async function hydrated(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="decision-bar"]') ?? document.querySelector('[data-desk]');
        return el != null && Object.keys(el).some((k) => k.startsWith('__reactFiber'));
      }),
    )
    .toBe(true);
  await page.waitForTimeout(150);
}

async function open(page: Page, url: string) {
  await page.goto(url);
  // The page streams its content through a Suspense boundary (page.tsx): while React reveals it, the evidence can sit
  // in the hidden streamed segment, and once in CI it was there twice for a moment (A11, retry green). Wait, in one
  // look at the page, for exactly one evidence and visible; a second copy that stayed would still fail here.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const all = document.querySelectorAll('[data-testid="approval-evidence"]');
        return all.length === 1 && all[0]!.checkVisibility();
      }),
    )
    .toBe(true);
  await hydrated(page);
}

/** axe's critical and serious findings on the page, or inside `within` (a selector) only. */
async function axeSerious(page: Page, within?: string): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async (region) => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      // `next dev`'s overlay and the lab worker banner are not part of this package.
      region
        ? { include: [[region]], exclude: [['nextjs-portal'], ['[data-testid="worker-status"]']] }
        : { exclude: [['nextjs-portal'], ['[data-testid="worker-status"]']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } },
    );
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .map((v) => `${v.id} @ ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  }, within ?? null);
}

/* ─────────────────── A1 · every open gap, in groups by who decides (slice 2) ─────────────────── */

test.describe('A1 · every open gap, in groups by who decides', () => {
  for (const viewer of ['owner', 'manager', 'bookkeeper'] as const) {
    test(`${viewer}: own group first, then the places' order; heads print the server's counts and ₪; no "ממתין לאחרים"`, async ({
      browser,
    }) => {
      const { ctx, page } = await pageAs(browser, viewer);
      try {
        await open(page, `/dashboard/approvals?invoice=${fx.inv.A}`);
        const summary = await queueSummaryOf(page, [fx.inv.A]);
        // The groups are the sections (DS3-04's "עוד פער אחד בחשבונית" line is `desk-group-more`).
        const groups = page.locator('section[data-testid^="desk-group-"]');
        await expect(groups).toHaveCount(ORDER[viewer].length);
        for (const [i, role] of ORDER[viewer].entries()) {
          const g = groups.nth(i);
          const entry = summary.byRouting.find((e) => e.role === role);
          expect(entry, `byRouting has the ${role}'s gap`).toBeTruthy();
          await expect(g).toHaveAttribute('data-testid', `desk-group-${role}`);
          await expect(g).toHaveAttribute('data-count', String(entry!.count));
          await expect(g).toHaveAttribute('data-open-excl', String(entry!.openAgorot.excl));
          await expect(g).toHaveAttribute('data-open-incl', String(entry!.openAgorot.incl));
          await expect(g).toHaveAttribute('data-open-vat', String(entry!.openAgorot.vat));
          await expect(g).toHaveAttribute('data-mine', String(entry!.mine));
          await expect(g).toHaveAttribute('data-can-act', String(entry!.canAct));
          expect(entry!.mine).toBe(role === viewer);
          // The head: with whom (INV-00's words: "אצלכם" for the viewer's own) and the server's count.
          const head = g.locator('h3');
          await expect(head).toContainText(role === viewer ? gapHe.who.mine : gapHe.who[role]);
          await expect(head.locator('.num').first()).toHaveText(String(entry!.count));
          // The printed ₪ is the server's on each basis (never a sum of the loaded rows), two decimals.
          for (const agorot of [entry!.openAgorot.excl, entry!.openAgorot.incl, entry!.openAgorot.vat].filter((a) => a > 0)) {
            const shown = (agorot / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            await expect(head).toContainText(shown);
          }
          // The gap routed there is a row of that group, every role's alike (read-only ones included).
          const id = fx.gap[A_GAP[role]];
          await expect(g.locator(`[data-testid="approval-row"][data-id="${id}"]`)).toHaveCount(1);
        }
        // The box "ממתין לאחרים" is gone: the others' gaps are rows of their groups.
        await expect(page.getByTestId('approvals-others')).toHaveCount(0);
        await expect(page.locator('[data-testid="approval-row"]')).toHaveCount(3);
      } finally {
        await ctx.close();
      }
    });
  }
});

/* ─────────── A12 · opened on one invoice: the filter is visible and clears in one press (slice 2) ─────────── */

test.describe('A12 · opened on one invoice', () => {
  test('manager: `sel` picks another role\'s gap; the chip names the invoice and one press clears it, the live `sel` kept, focus kept', async ({
    browser,
  }) => {
    const { ctx, page } = await pageAs(browser, 'manager');
    try {
      await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AO}`);
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO); // the owner's gap, read by the manager
      // The desk moves `sel` in the browser (replaceState), past what the server rendered: the clear keeps the gap the
      // manager is on now (A-M), not the one the page was opened on (A-O).
      await page.locator(`[data-row-id="${fx.gap.AM}"]`).click();
      await expect(page).toHaveURL((u) => u.searchParams.get('sel') === fx.gap.AM);
      const chip = page.getByTestId('desk-invoice-filter');
      await expect(chip).toBeVisible();
      await expect(chip).toHaveAttribute('role', 'group');
      await expect(chip).toHaveAccessibleName(viewsHe.filteredNote);
      await expect(chip).toContainText('INV04-A');
      const clear = chip.getByTestId('desk-invoice-filter-clear');
      await expect(clear).toHaveText(viewsHe.toolbar.clearFilters);
      expect((await clear.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await clear.focus();
      await clear.press('Enter');
      await expect(page).toHaveURL((u) => !u.searchParams.has('invoice') && u.searchParams.get('sel') === fx.gap.AM);
      await expect(chip).toHaveCount(0);
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AM);
      // Focus is handed to the desk's roving row (the current gap's cell), never left on body.
      await notBody(page);
      await expect(page.locator(':focus')).toHaveAttribute('data-row-id', fx.gap.AM);
    } finally {
      await ctx.close();
    }
  });

  test('owner: the invoice\'s last gap decided → its filtered note, never "הכול מטופל"; the way out clears every filter', async ({
    page,
  }) => {
    await open(page, `/dashboard/approvals?invoice=${fx.inv.F}`);
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.FO);
    await sent(page, () => page.getByTestId('decide-approve').click());
    const empty = page.getByTestId('approvals-empty');
    await expect(empty).toBeVisible();
    await expect(empty).not.toContainText(apHe.empty.title);
    await expect(empty.locator('[role="heading"][aria-level="2"]')).toHaveText(apHe.desk.landingDone);
    await expect(empty).toContainText(viewsHe.filteredNote);
    await empty.getByTestId('approvals-empty-clear').click();
    await expect(page).toHaveURL((u) => !u.searchParams.has('invoice'));
    await expect(page.getByTestId('approvals-empty')).toHaveCount(0); // the demo's gaps are open: the desk is not empty
    await notBody(page);
  });

  test.describe('at 390', () => {
    test.use({ viewport: PHONE, isMobile: true, hasTouch: true });
    test('the chip stays out of the folded filters, its clear is a 44 px target, axe clean', async ({ page }) => {
      await open(page, `/dashboard/approvals?invoice=${fx.inv.A}`);
      const chip = page.getByTestId('desk-invoice-filter');
      await expect(chip).toBeVisible();
      await expect(page.locator('#approvals-filters')).toBeHidden(); // the toolbar is folded; the chip is not in it
      expect((await chip.getByTestId('desk-invoice-filter-clear').boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width).toBeLessThanOrEqual(PHONE.width);
      expect(await axeSerious(page)).toEqual([]);
    });
  });
});

/* ───────────── A3 · a gap the viewer may not decide: its sentence, and keys that say why (slice 3) ───────────── */

/** The read-only sentence for a gap with `role` (INV-00's words, gapHe.notYours.full). */
const notYours = (role: Role) => gapHe.notYours.full.replace('{role}', gapHe.role[role].the);

test.describe('A3 · a gap the viewer may not decide', () => {
  for (const [viewer, key] of [
    ['manager', 'AO'],
    ['bookkeeper', 'AO'],
    ['bookkeeper', 'AM'],
  ] as const) {
    test(`${viewer} on ${key}: the sentence in place of the buttons; 1, 2, 3 say it and send nothing`, async ({ browser }) => {
      const { ctx, page } = await pageAs(browser, viewer);
      try {
        const calls = recordTrpc(page);
        await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap[key]}`);
        await expect(ev(page)).toHaveAttribute('data-id', fx.gap[key]);
        const bar = page.getByTestId('decision-bar');
        await expect(bar).toHaveAttribute('data-variant', 'readOnly');
        await expect(bar.getByTestId('gap-readonly')).toHaveText(notYours(ROUTED[key]));
        await expect(bar.locator('[data-testid^="decide-"]')).toHaveCount(0);
        await expect(page.getByTestId('desk-next-line')).toHaveCount(0);
        // The group the gap sits in says "לקריאה בלבד" (the viewer may decide nothing routed there).
        await expect(page.getByTestId(`desk-group-${ROUTED[key]}`).getByTestId('desk-group-note')).toHaveText(gapHe.note.readOnly);
        // 1, 2 and 3 on the gap's row: the announcer says the sentence; no decision is sent.
        const cell = page.locator(`[data-row-id="${fx.gap[key]}"]`);
        await cell.focus();
        for (const k of ['Digit1', 'Digit2', 'Digit3']) {
          await page.keyboard.press(k);
          await expect(page.getByTestId('approvals-announcer')).toHaveText(notYours(ROUTED[key]));
        }
        await page.waitForTimeout(500);
        expect(decisions(calls)).toEqual([]);
        await expect(cell).toBeFocused(); // nothing moved
      } finally {
        await ctx.close();
      }
    });
  }

  test('bookkeeper on A-K (a duplicate routed to bookkeeping): the duplicate\'s buttons and the pass-on', async ({ browser }) => {
    const { ctx, page } = await pageAs(browser, 'bookkeeper');
    try {
      await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AK}`);
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AK);
      const bar = page.getByTestId('decision-bar');
      await expect(bar).toHaveAttribute('data-variant', 'duplicate');
      await expect(bar.getByTestId('decide-approve')).toBeVisible();
      await expect(bar.getByTestId('decide-reject')).toBeVisible();
      await expect(bar.getByTestId('decide-escalate')).toBeVisible();
      await expect(bar.getByTestId('gap-readonly')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('an empty own group says what will arrive there (manager at ?invoice=F: nothing is the manager\'s)', async ({ browser }) => {
    const { ctx, page } = await pageAs(browser, 'manager');
    try {
      await open(page, `/dashboard/approvals?invoice=${fx.inv.F}`);
      const own = page.getByTestId('desk-group-manager');
      await expect(own).toHaveAttribute('data-count', '0');
      await expect(own.getByTestId('desk-group-empty')).toHaveText(
        apHe.desk.group.emptyManager.replace('{role}', gapHe.role.manager.to),
      );
      await expect(own.locator('[role="grid"]')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});

/* ────────── A4 · the owner on another role's gap: the same request, "החלטתם במקום הניהול" (slice 4) ────────── */

test.describe('A4 · the owner on the manager\'s gap', () => {
  test('"גם אתם רשאים להחליט" on the group and in the evidence; the same approve input; the toast and the announcer end with the role; the audit row keeps both roles', async ({
    page,
  }) => {
    const calls = recordTrpc(page);
    await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AM}`);
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AM);
    await expect(page.getByTestId('desk-group-manager').getByTestId('desk-group-note')).toHaveText(gapHe.note.mayDecideToo);
    await expect(ev(page).getByTestId('desk-who-also')).toHaveText(gapHe.note.mayDecideToo);
    const inPlace = gapHe.decided.youInPlaceOf.replace('{role}', gapHe.role.manager.the);
    await sent(page, () => page.getByTestId('decide-approve').click());
    // The same procedure with the same input as the manager would send (one implementation, S9).
    expect(decisions(calls)).toEqual([
      { path: 'approvals.approve', input: { discrepancyId: fx.gap.AM, expectedStatus: 'open', seenClaimAgorot: 2500 } },
    ]);
    const toastText = plainText(await page.getByTestId('approvals-undo').innerText());
    expect(toastText).toContain(`, ${inPlace}`);
    await expect.poll(async () => plainText(await page.getByTestId('approvals-announcer').innerText())).toContain(`, ${inPlace}`);
    // The server records the routing it was decided in place of and the role that decided.
    const sql = e2eSql();
    try {
      const [a] = await sql<{ before: { requiresRole?: string }; after: { role?: string } }[]>`
        select before, after from audit_log where entity_id = ${fx.gap.AM} and action = 'discrepancy.approved'
        order by at desc limit 1`;
      expect(a?.before.requiresRole).toBe('manager');
      expect(a?.after.role).toBe('owner');
    } finally {
      await sql.end();
    }
  });

  test('the owner\'s own gap names no role (A-O)', async ({ page }) => {
    await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AO}`);
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
    await expect(ev(page).getByTestId('desk-who-also')).toHaveCount(0);
    await sent(page, () => page.getByTestId('decide-approve').click());
    expect(plainText(await page.getByTestId('approvals-undo').innerText())).not.toContain('במקום');
  });
});

/* ───────────── A2 · the why line, the days, the head lines (slice 5) ───────────── */

test.describe('A2 · why each gap is where it is, and what the head says', () => {
  test('A-O (rule severity-block, billed over received) carries its why line; A-M (no phrase read) none; rows print days', async ({
    page,
  }) => {
    await open(page, `/dashboard/approvals?invoice=${fx.inv.A}`);
    const ao = page.locator(`[data-testid="approval-row"][data-id="${fx.gap.AO}"]`);
    await expect(ao.getByTestId('row-why')).toHaveText(`${gapHe.reason.billedOverReceived}.`);
    const am = page.locator(`[data-testid="approval-row"][data-id="${fx.gap.AM}"]`);
    await expect(am.getByTestId('row-why')).toHaveCount(0);
    // Unslop item 21: the second line is the supplier and the invoice; the third is said once and never cut.
    await expect(ao.getByTestId('row-kind')).toHaveCount(0);
    await expect(am.getByTestId('row-kind')).not.toBeEmpty();
    for (const gapRow of [ao, am]) {
      const number = await gapRow.getAttribute('data-invoice-number');
      expect(number).toBeTruthy();
      await expect(gapRow).toContainText(` · `);
      await expect(gapRow).toContainText(number!);
      const third = gapRow.getByTestId('row-reason');
      expect(await third.evaluate((el) => el.scrollWidth - el.clientWidth), 'the third line is not cut').toBeLessThanOrEqual(0);
      expect(await third.evaluate((el) => getComputedStyle(el).textOverflow)).not.toBe('ellipsis');
    }
    // The fixture's gaps were made today: "מהיום".
    await expect(am).toContainText(gapHe.wait.today);
  });

  for (const viewer of ['owner', 'manager', 'bookkeeper'] as const) {
    test(`${viewer}: line 1 counts the own routing with its ₪, line 2 the invoices, both the server's`, async ({ browser }) => {
      const { ctx, page } = await pageAs(browser, viewer);
      try {
        await open(page, `/dashboard/approvals?invoice=${fx.inv.A}`);
        const summary = await queueSummaryOf(page, [fx.inv.A]);
        const mine = summary.byRouting.find((e) => e.mine);
        const line = page.getByTestId('approvals-summary-line');
        await expect(line).toHaveAttribute('data-mine-count', String(mine?.count ?? 0));
        await expect(line).toContainText(gapHe.who.mine);
        const invoices = page.getByTestId('approvals-summary-invoices');
        await expect(invoices).toHaveAttribute('data-count', '1');
        await expect(invoices).toContainText(gapHe.count.invoices.replace(/\{count, plural, one \{([^}]*)\} other \{[^}]*\}\}/, '$1'));
      } finally {
        await ctx.close();
      }
    });
  }

  test('nothing open under the filter after F-O is decided: "אין פערים פתוחים." and no invoices line', async ({ page }) => {
    await open(page, `/dashboard/approvals?invoice=${fx.inv.F}`);
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.FO);
    await sent(page, () => page.getByTestId('decide-approve').click());
    await expect(page.getByTestId('approvals-summary-line')).toHaveText(apHe.desk.head.empty);
    await expect(page.getByTestId('approvals-summary-invoices')).toHaveCount(0);
  });
});

/* ───────────── A5 · the pass-on: kept, read-only, named; the owner reads the note (slice 6) ───────────── */

test.describe('A5 · a gap passed to the owner', () => {
  test('the manager passes P-M on: it stays, in the owner\'s group, read-only, with the pass-on phrase and "מהיום"; undo puts it back; the owner reads the note', async ({
    browser,
  }) => {
    const { ctx, page } = await pageAs(browser, 'manager');
    const note = 'הספק ביקש לדבר עם הבעלים';
    try {
      const calls = recordTrpc(page);
      await open(page, `/dashboard/approvals?invoice=${fx.inv.P}&sel=${fx.gap.PM}`);
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.PM);
      // Pass it on with a note: the sheet's own words, then a written note.
      await page.getByTestId('decide-escalate').click();
      const sheet = page.getByRole('dialog');
      await expect(sheet).toContainText(apHe.desk.escalateDescription);
      await sheet.locator('textarea').fill(note);
      await sent(page, () => page.getByTestId('escalate-send').click());
      expect(decisions(calls).at(-1)).toMatchObject({ path: 'approvals.escalate', input: { discrepancyId: fx.gap.PM } });
      // It stays, now the owner's, read-only to the manager: the sentence, the pass-on phrase, the days from today.
      const owner = page.getByTestId('desk-group-owner');
      const rowPM = owner.locator(`[data-testid="approval-row"][data-id="${fx.gap.PM}"]`);
      await expect(rowPM).toHaveCount(1);
      await expect(rowPM.getByTestId('row-why')).toContainText(gapHe.reason.passedOnByManager.split('{days')[0]!.trim());
      await expect(rowPM).toContainText(gapHe.wait.today);
      await rowPM.locator('[data-row-id]').click();
      await expect(page.getByTestId('gap-readonly')).toHaveText(notYours('owner'));
      // Undo inside the window: back with the manager, with its buttons.
      await page.getByTestId('approvals-undo-button').click();
      const mine = page.getByTestId('desk-group-manager');
      await expect(mine.locator(`[data-testid="approval-row"][data-id="${fx.gap.PM}"]`)).toHaveCount(1);
      await expect.poll(async () => (await dbRow(fx.gap.PM)).requires_role).toBe('manager');
      // Pass it on again and let it settle.
      await mine.locator(`[data-row-id="${fx.gap.PM}"]`).click();
      await page.getByTestId('decide-escalate').click();
      await page.getByRole('dialog').locator('textarea').fill(note);
      await sent(page, () => page.getByTestId('escalate-send').click());
      await expect.poll(async () => (await dbRow(fx.gap.PM)).requires_role).toBe('owner');
    } finally {
      await ctx.close();
    }
    // The owner, on the same gap: the note, by whom and when, and the buttons.
    const owner = await pageAs(browser, 'owner');
    try {
      await open(owner.page, `/dashboard/approvals?invoice=${fx.inv.P}&sel=${fx.gap.PM}`);
      await expect(ev(owner.page)).toHaveAttribute('data-id', fx.gap.PM);
      await expect(ev(owner.page).getByTestId('desk-passed-on-note')).toContainText(note);
      await expect(ev(owner.page).getByTestId('desk-passed-on')).toContainText(apHe.decision.escalated);
      await expect(ev(owner.page).getByTestId('desk-passed-on')).toContainText(gapHe.role.manager.bare);
      await expect(owner.page.getByTestId('decide-approve')).toBeVisible();
    } finally {
      await owner.ctx.close();
    }
  });

  test('the bookkeeper may pass a duplicate on (D-K)', async ({ browser }) => {
    const { ctx, page } = await pageAs(browser, 'bookkeeper');
    try {
      await open(page, `/dashboard/approvals?invoice=${fx.inv.D}`);
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.DK);
      await expect(page.getByTestId('decide-escalate')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
});

/* ───────────── A6 · "הוחלט היום" (slice 7) ───────────── */

test.describe('A6 · "הוחלט היום"', () => {
  test('a decided gap settles under "הוחלט היום" in grey, with its result and role, for the three roles; it survives a reload, an undone one does not; it is picked and stepped through', async ({
    page,
    browser,
  }) => {
    const decidedRow = (p: Page, id: string) => p.locator(`[data-testid="approval-decided-row"][data-id="${id}"]`);
    const ownRow = (p: Page, id: string) => p.getByTestId('desk-group-owner').locator(`[data-testid="approval-row"][data-id="${id}"]`);
    await open(page, `/dashboard/approvals?invoice=${fx.inv.T}`);
    // T-O1: while its undo lives its done row stays in place (DS3-04 Q4), and nothing is listed twice.
    await page.locator(`[data-row-id="${fx.gap.TO1}"]`).click();
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO1);
    await sent(page, () => page.getByTestId('decide-approve').click());
    await expect(ownRow(page, fx.gap.TO1)).toHaveAttribute('data-state', 'done');
    await expect(decidedRow(page, fx.gap.TO1)).toHaveCount(0);
    // T-O2 decided: T-O1's undo ends and it settles under "הוחלט היום".
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO2);
    await page.waitForTimeout(400); // past the 350 ms double-activation guard
    await sent(page, () => page.getByTestId('decide-approve').click());
    const group = page.getByTestId('desk-group-decided');
    await expect(decidedRow(page, fx.gap.TO1)).toBeVisible();
    await expect(group).toContainText(gapHe.decided.today);
    // Nothing open, the rows on screen: the group is there, so the empty evidence has no link to it (31.12).
    await expect(page.getByTestId('approvals-empty')).toBeVisible();
    await expect(page.getByTestId('desk-decided-link')).toHaveCount(0);
    await expect(decidedRow(page, fx.gap.TO1).getByTestId('decided-result')).toContainText(gapHe.result.credit);
    await expect(decidedRow(page, fx.gap.TO1).getByTestId('decided-result')).toContainText(gapHe.role.owner.bare);
    await expect(decidedRow(page, fx.gap.TO1).locator('[data-dot="neutral"]')).toHaveCount(1);
    await expect(ownRow(page, fx.gap.TO1)).toHaveCount(0);
    // T-O2 undone inside the window: back with the owner, open.
    await page.getByTestId('approvals-undo-button').click();
    await expect(ownRow(page, fx.gap.TO2)).toHaveAttribute('data-state', 'open');
    await expect.poll(async () => (await dbRow(fx.gap.TO2)).resolution_status).toBe('open');
    await expect(decidedRow(page, fx.gap.TO2)).toHaveCount(0);

    // A reload: T-O1 is still decided; the undone T-O2 is open and not decided.
    await open(page, `/dashboard/approvals?invoice=${fx.inv.T}`);
    await expect(decidedRow(page, fx.gap.TO1)).toBeVisible();
    await expect(decidedRow(page, fx.gap.TO2)).toHaveCount(0);
    await expect(ownRow(page, fx.gap.TO2)).toHaveCount(1);
    await expect(group).toHaveAttribute('data-count', '1');

    // Picked: the evidence in grey under its result, the decided bar with no button, its place after the open gap.
    await decidedRow(page, fx.gap.TO1).locator('[data-row-id]').click();
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO1);
    await expect(ev(page)).toHaveAttribute('data-state', 'decided');
    await expect(decidedRow(page, fx.gap.TO1).locator('[data-row-id]')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('desk-pill-severity')).toHaveText(gapHe.result.credit);
    await expect(page.getByTestId('decided-bar-result')).toHaveText(gapHe.result.credit);
    await expect(page.getByTestId('decided-bar-hint')).toContainText(gapHe.role.owner.bare);
    await expect(page.locator('[data-testid^="decide-"]')).toHaveCount(0);
    await expect(page.getByTestId('desk-position')).toHaveText(/^2 מתוך 2/);
    // Stepped through: K back to the open T-O2, J on to T-O1 again; 1 on a decided gap sends nothing.
    await page.keyboard.press('k');
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO2);
    await page.keyboard.press('j');
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO1);
    await expect(decidedRow(page, fx.gap.TO1).locator('[data-row-id]')).toBeFocused();
    const calls = recordTrpc(page);
    await page.keyboard.press('Digit1');
    await page.waitForTimeout(400);
    expect(decisions(calls)).toEqual([]);
    // axe on the desk (acceptance 13): its rows, the decided group, the grey evidence and the bar. The shell's one
    // finding at ≥1024 px is DS3-02's (the pull request's "Requests to other packages").
    expect(await axeSerious(page, '[data-desk]')).toEqual([]);

    // The manager and the bookkeeper read the same decision, with the role that took it.
    for (const role of ['manager', 'bookkeeper'] as const) {
      const other = await pageAs(browser, role);
      try {
        await open(other.page, `/dashboard/approvals?invoice=${fx.inv.T}`);
        const r = decidedRow(other.page, fx.gap.TO1);
        await expect(r).toBeVisible();
        await expect(r.getByTestId('decided-result')).toContainText(gapHe.result.credit);
        await expect(r.getByTestId('decided-result')).toContainText(gapHe.role.owner.bare);
        await expect(decidedRow(other.page, fx.gap.TO2)).toHaveCount(0);
      } finally {
        await other.ctx.close();
      }
    }
  });
});

/* ───────────── A8 · the card "מי מחליט על מה" (slice 8) ───────────── */

test.describe('A8 · the card "מי מחליט על מה"', () => {
  const pct = (fraction: number) => `${Math.round(fraction * 1000) / 10}%`;
  for (const [label, viewport] of [
    ['1440', DESKTOP],
    ['390', PHONE],
  ] as const) {
    test(`${label}: opened from the who line; the engine's order with the restaurant's numbers; the base once; Escape closes and focus returns; axe`, async ({
      browser,
    }) => {
      const { ctx, page } = await pageAs(browser, 'owner', viewport);
      try {
        await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AO}`);
        await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
        const link = ev(page).getByTestId('desk-who-decides');
        const box = await link.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        await link.click();
        const card = page.locator('dialog[open]');
        await expect(card).toBeVisible();
        await expect(card.getByRole('heading', { name: apHe.whoDecides.title })).toBeVisible();
        await expect(card.getByTestId('who-decides-base')).toHaveText(apHe.whoDecides.base);
        const row = (id: string) => card.locator(`[data-rule-id="${id}"]`);
        const ids = await card.locator('[data-rule-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-rule-id')));
        expect(ids).toEqual([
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
        // An unordered item: the owner, at any amount (no ₪ on the row, 31.12).
        await expect(row('unordered-item-significant')).toContainText(gapHe.role.owner.bare);
        await expect(row('unordered-item-significant')).toContainText('בכל סכום');
        expect(await row('unordered-item-significant').innerText()).not.toMatch(/\d|₪/);
        // The restaurant's numbers, read from the server as the same viewer: never typed here.
        const eff = await settingsEffective(page);
        // An invoice with no order: the owner's from the limit, either's under it; a consolidated one: either's (owner, 01.01.2027).
        const limit = eff.largeNoOrder.toLocaleString('en-US');
        await expect(row('large-invoice-without-po')).toContainText(limit);
        await expect(row('large-invoice-without-po')).toContainText(gapHe.role.owner.bare);
        await expect(row('large-invoice-without-po')).not.toContainText(gapHe.role.manager.bare);
        await expect(row('no-order-small')).toContainText(limit);
        for (const id of ['no-order-small', 'consolidated']) {
          await expect(row(id)).toContainText(gapHe.role.owner.bare);
          await expect(row(id)).toContainText(gapHe.role.manager.bare);
        }
        await expect(row('cumulative-large')).toContainText(String(eff.large));
        await expect(row('cumulative-large')).toContainText(pct(eff.largePct));
        await expect(row('cumulative-medium')).toContainText(String(eff.medium));
        await expect(row('cumulative-medium')).toContainText(pct(eff.mediumPct));
        await expect(card.getByTestId('who-decides-blocks')).toContainText(pct(eff.blockPct));
        await expect(row('duplicate-invoice')).toContainText(gapHe.role.bookkeeper.bare);
        await expect(row('cumulative-medium')).toContainText(gapHe.role.manager.bare);
        // axe on the open card (at 390 it is the bottom sheet).
        expect(await axeSerious(page, 'dialog[open]')).toEqual([]);
        if (viewport === PHONE) {
          const width = await page.evaluate(() => document.documentElement.scrollWidth);
          expect(width).toBeLessThanOrEqual(PHONE.width);
        }
        await page.keyboard.press('Escape');
        await expect(card).toHaveCount(0);
        await expect(link).toBeFocused();
      } finally {
        await ctx.close();
      }
    });
  }
});

/* ───────────── A10 · Home / End / PageUp / PageDown; the legend by the current row (slice 10) ───────────── */

test.describe('A10 · the keys of the list, and the legend by the current row', () => {
  test('owner at ?invoice=A: End, Home, PageDown and PageUp walk A-O, A-M, A-K; the legend says what each row allows', async ({ page }) => {
    await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AO}`);
    const legend = page.getByTestId('desk-keys-legend');
    const cell = (id: string) => page.locator(`[data-row-id="${id}"]`);
    await cell(fx.gap.AO).focus();
    await page.keyboard.press('End');
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AK);
    await expect(cell(fx.gap.AK)).toBeFocused();
    // The duplicate (bookkeeping's, the owner may decide): its own two keys; no 3 for the owner; no Z with no undo.
    // Each label after its own key cap: "שלמו" alone is inside "אל תשלמו" too.
    const after = (cap: string, label: string) => new RegExp(`${cap}\\s*${label}`);
    await expect(legend).toContainText(after('1', apHe.desk.legend.hold));
    await expect(legend).toContainText(after('2', apHe.desk.legend.payDuplicate));
    await expect(legend).not.toContainText(apHe.desk.legend.undo);
    await page.keyboard.press('Home');
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
    await expect(legend).toContainText(after('1', apHe.desk.legend.claim));
    await expect(legend).toContainText(after('2', apHe.desk.legend.pay));
    await page.keyboard.press('PageDown');
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AK);
    await page.keyboard.press('PageUp');
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
    // A numpad key with Num Lock off is the key it is now: 1 as End walks to A-K, 7 as Home back; neither decides.
    const calls = recordTrpc(page);
    await cell(fx.gap.AO).dispatchEvent('keydown', { code: 'Numpad1', key: 'End', bubbles: true });
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AK);
    await cell(fx.gap.AK).dispatchEvent('keydown', { code: 'Numpad7', key: 'Home', bubbles: true });
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
    await page.waitForTimeout(400);
    expect(decisions(calls)).toEqual([]);
    // Home from another row's checkbox (focusing it picks nothing) while the first row is the current one: the focus
    // goes to the current row.
    await page.locator(`[data-testid="approval-row"][data-id="${fx.gap.AM}"] [data-row-check]`).focus();
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
    await page.keyboard.press('Home');
    await expect(cell(fx.gap.AO)).toBeFocused();
    await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
    // The reasons question open: the rows' description says the legend's one key, then the row's keys again.
    await page.keyboard.press('Digit2');
    await expect(legend).toContainText(apHe.desk.legend.asking);
    await expect(page.locator('#desk-keys-sr')).toHaveText(`Esc ${apHe.desk.legend.asking}`);
    await page.keyboard.press('Escape');
    await expect(legend).not.toContainText(apHe.desk.legend.asking);
    // The rows' description says the same keys.
    await expect(page.locator('#desk-keys-sr')).toHaveText(
      plainText(`${apHe.desk.sr.keys.move}, ${apHe.desk.sr.keys.claimPay}`),
    );
  });

  test('the keys help lists Home / End and PageUp / PageDown only where the rows are on screen: at 1440, not at 1100', async ({ page }) => {
    for (const [width, rows] of [
      [1440, true],
      [1100, false],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AO}`);
      await page.getByTestId('approvals-keys-open').click();
      const list = page.getByTestId('approvals-keys');
      await expect(list).toBeVisible();
      for (const line of [apHe.desk.keyJump, apHe.desk.keyPage]) {
        if (rows) await expect(list, `${width}: ${line}`).toContainText(line);
        else await expect(list, `${width}: ${line}`).not.toContainText(line);
      }
      await expect(list).toContainText(apHe.desk.keyApprove);
      await page.keyboard.press('Escape');
      await expect(list).toBeHidden();
    }
  });

  test('manager: 3 "לבעלים" on its own gap; on the owner\'s gap only J K', async ({ browser }) => {
    const { ctx, page } = await pageAs(browser, 'manager');
    try {
      await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AM}`);
      const legend = page.getByTestId('desk-keys-legend');
      await expect(legend).toContainText(gapHe.role.owner.to);
      await page.locator(`[data-row-id="${fx.gap.AO}"]`).click();
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
      await expect(legend).not.toContainText(apHe.desk.legend.claim);
      await expect(legend).not.toContainText(gapHe.role.owner.to);
      await expect(legend).toContainText(apHe.desk.legend.move);
    } finally {
      await ctx.close();
    }
  });
});

/* ───────────── A11 · the phone (slice 10) ───────────── */

test.describe('A11 · 390 px: one gap at a time, the who line, the sentence, no horizontal scroll', () => {
  test('owner at ?invoice=T, both decided: the empty evidence links to "הוחלט היום" (44 px); it picks the newest in grey, reloaded too; nothing decided, no link', async ({
    browser,
  }) => {
    const { ctx, page } = await pageAs(browser, 'owner', PHONE);
    try {
      await open(page, `/dashboard/approvals?invoice=${fx.inv.T}`);
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO1);
      await sent(page, () => page.getByTestId('decide-approve').click());
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO2);
      await page.waitForTimeout(400); // past the 350 ms double-activation guard
      await sent(page, () => page.getByTestId('decide-approve').click());
      const empty = page.getByTestId('approvals-empty');
      await expect(empty).toBeVisible();
      const link = empty.getByTestId('desk-decided-link');
      await expect(link).toContainText(gapHe.decided.today);
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await link.click();
      // T-O1 settled when T-O2 was decided; T-O2's undo still lives in place: the newest listed is T-O1.
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO1);
      await expect(ev(page)).toHaveAttribute('data-state', 'decided');
      await expect(page.locator('[data-desk-heading]')).toBeFocused();
      await expect(page.locator('[data-testid^="decide-"]:visible')).toHaveCount(0);
      // Reloaded, neither is drawn in place: both are in the group, newest first (the server's order), and the link opens
      // the newest, T-O2, never the oldest.
      await page.goto(`/dashboard/approvals?invoice=${fx.inv.T}`);
      await expect(page.getByTestId('approvals-empty')).toBeVisible();
      await hydrated(page);
      await page.getByTestId('desk-decided-link').click();
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.TO2);
      await expect(ev(page)).toHaveAttribute('data-state', 'decided');
      // An invoice with no gap: nothing open and nothing decided today under the filter, so no link.
      await page.goto(`/dashboard/approvals?invoice=${randomUUID()}`);
      await expect(page.getByTestId('approvals-empty')).toBeVisible();
      await hydrated(page);
      await expect(page.getByTestId('desk-decided-link')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('manager at ?invoice=A&sel=A-O: the who line and the link (44 px), the read-only sentence in the bar, prev/next 44 px', async ({
    browser,
  }) => {
    const { ctx, page } = await pageAs(browser, 'manager', PHONE);
    try {
      await open(page, `/dashboard/approvals?invoice=${fx.inv.A}&sel=${fx.gap.AO}`);
      await expect(ev(page)).toHaveAttribute('data-id', fx.gap.AO);
      await expect(page.getByTestId('desk-who')).toBeVisible();
      await expect(page.getByTestId('gap-readonly')).toBeVisible();
      await expect(page.locator('[data-testid^="decide-"]:visible')).toHaveCount(0);
      for (const id of ['desk-prev', 'desk-next', 'desk-who-decides']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box!.height, id).toBeGreaterThanOrEqual(44);
      }
      await expect(page.getByTestId('desk-position')).toContainText('מתוך');
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width).toBeLessThanOrEqual(PHONE.width);
      expect(await axeSerious(page)).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});

