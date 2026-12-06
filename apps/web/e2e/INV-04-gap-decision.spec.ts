import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, OWNER_STATE } from './env';
import { e2eSql } from './helpers';

/**
 * INV-04 slice 1 · the exported decision (`approvals/gap-decision`) in a browser, mounted the way the invoice screen
 * (INV-05) will mount it: the lab's host on `/dashboard/lab/desk?lab=decision&invoice=<id>` (platform admins only:
 * the seeded demo owner, as W1-02). It mounts a gap's card, the phone's dock (absent while the reasons question is
 * open, as the invoice screen's dock is) and the undo message, the last a second time inside "the full screen" with
 * `modal`, as the invoice screen's whole-screen dialog. This runs what the unit tests cannot: the views' registration
 * (layout effects), the host's row handed to the tab's store, the presenter, the undo's clock across a remount, a real
 * refusal followed by the dock's remount, and React's strict double mount (`next dev`).
 *
 * Fixture (`rule_id 'e2e-INV-04-harness'`, invoices `INV04H-*`, apart from INV-04.spec.ts's, the demo restaurant's first supplier by name), created and
 * removed here: INV04H-A · A1 PRICE_HIGHER warn Δ20 (claim ₪20.00, the owner's); INV04H-B · B1 the same.
 */

const DESKTOP = { width: 1440, height: 900 };
const TAG = 'e2e-INV-04-harness';

test.use({ storageState: OWNER_STATE, viewport: DESKTOP });

interface Fx {
  inv: Record<'A' | 'B', string>;
  gap: Record<'A1' | 'B1', string>;
}
let fx: Fx;

type Sql = ReturnType<typeof e2eSql>;

/** Everything the fixture made, and what the decisions wrote, in FK order. */
async function cleanup(sql: Sql) {
  const gaps = sql`select id from discrepancies where rule_id = ${TAG}`;
  const invoices = sql`select id from invoices where invoice_number like 'INV04H-%'`;
  await sql`delete from recovery_events where claim_id in (
    select id from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices}))`;
  await sql`delete from recovery_claims where discrepancy_id in (${gaps}) or invoice_id in (${invoices})`;
  await sql`delete from notifications_outbox where related_entity_id in (${gaps})`;
  await sql`delete from activity_events where entity_id in (${gaps})`;
  await sql`delete from audit_log where entity_id in (${gaps})`;
  await sql`delete from discrepancies where rule_id = ${TAG}`;
  await sql`delete from match_runs where invoice_id in (${invoices})`;
  await sql`delete from invoice_lines where invoice_id in (${invoices})`;
  await sql`delete from invoices where invoice_number like 'INV04H-%'`;
}

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    await cleanup(sql); // a crashed run's leftovers
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} limit 1`;
    const rid = r!.id;
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${rid} order by name limit 1`;
    const make = async (n: string) => {
      const [inv] = await sql<{ id: string }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat,
          total_incl_vat, status, source)
        values (${rid}, ${sup!.id}, ${n}, now() - interval '5 days', now() + interval '20 days', 300, 354, 'matched', 'manual')
        returning id`;
      const [line] = await sql<{ id: string }[]>`
        insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
        values (${inv!.id}, 'חלב 3%', 10, 'ליטר', 6, 60) returning id`;
      const [mr] = await sql<{ id: string }[]>`
        insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
        values (${rid}, ${inv!.id}, 'major', 0) returning id`;
      const [gap] = await sql<{ id: string }[]>`
        insert into discrepancies (match_run_id, restaurant_id, type, severity, delta_amount, expected_value, actual_value,
          tolerance_used, requires_role, resolution_status, invoice_line_id, rule_id)
        values (${mr!.id}, ${rid}, 'PRICE_HIGHER', 'warn', 20, 4, 6, 'price: ±2% or ₪5', 'owner', 'open', ${line!.id}, ${TAG})
        returning id`;
      return { inv: inv!.id, gap: gap!.id };
    };
    const a = await make('INV04H-A');
    const b = await make('INV04H-B');
    fx = { inv: { A: a.inv, B: b.inv }, gap: { A1: a.gap, B1: b.gap } };
  } finally {
    await sql.end();
  }
});

test.beforeEach(async ({ context }) => {
  const sql = e2eSql();
  try {
    const gaps = sql`select id from discrepancies where rule_id = ${TAG}`;
    await sql`delete from recovery_events where claim_id in (select id from recovery_claims where discrepancy_id in (${gaps}))`;
    await sql`delete from recovery_claims where discrepancy_id in (${gaps})`;
    await sql`delete from notifications_outbox where related_entity_id in (${gaps})`;
    await sql`delete from activity_events where entity_id in (${gaps})`;
    await sql`delete from audit_log where entity_id in (${gaps})`;
    await sql`
      update discrepancies set resolution_status = 'open', resolved_by = null, resolved_at = null, resolution_note = null,
        requires_role = 'owner', delta_amount = 20
      where rule_id = ${TAG}`;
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

interface Call {
  path: string;
  input: unknown;
}
/** Every tRPC POST (`/api/trpc/<a,b>?batch=1`, superjson `{"0":{"json":…}}`) as `{path, input}`, in order. */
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
const decisions = (calls: Call[]) => calls.filter((c) => DECISIONS.includes(c.path));
const answer = (page: Page, procedure: string) =>
  page.waitForResponse((r) => new RegExp(`/api/trpc/[^?]*approvals\\.${procedure}\\b`).test(r.url()));

/** The lab's event log, one line per delivered callback. */
const logLines = (page: Page) => page.getByTestId('lab-log').locator('li').allInnerTexts();
const lines = async (page: Page, re: RegExp) => (await logLines(page)).filter((l) => re.test(l));

/** Without the bidi isolates and marks, spaces (NBSP included) as one space. */
const plain = (text: string | null) =>
  (text ?? '')
    .replace(/[⁦-⁩‎‏]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

async function open(page: Page, invoice: string) {
  await page.goto(`/dashboard/lab/desk?lab=decision&invoice=${invoice}`);
  await expect(page.getByTestId('lab-card').getByTestId('decide-approve')).toBeVisible();
  // Hydrated: React's fiber sits on the lab's root.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="decision-lab"]');
        return el != null && Object.keys(el).some((k) => k.startsWith('__reactFiber'));
      }),
    )
    .toBe(true);
  await page.waitForTimeout(150);
}

/* ───────────────────────────── scenarios ───────────────────────────── */

test('one state for two views: a claim in the dock shows in the card; the undo shows once and moves into the full screen with its clock', async ({ page }) => {
  const calls = recordTrpc(page);
  await open(page, fx.inv.A);
  const card = page.getByTestId('lab-card');
  const dock = page.getByTestId('lab-dock');
  await expect(dock.getByTestId('decide-approve')).toBeVisible();
  await expect(page.getByTestId('approvals-undo')).toHaveCount(0);

  const approved = answer(page, 'approve');
  await dock.getByTestId('decide-approve').click();
  await approved;
  await expect(card.getByTestId('decide-approve')).toHaveCount(0);
  await expect(dock.getByTestId('decide-approve')).toHaveCount(0);
  await expect(page.getByTestId('approvals-undo')).toHaveCount(1);
  expect(decisions(calls)).toEqual([
    { path: 'approvals.approve', input: { discrepancyId: fx.gap.A1, expectedStatus: 'open', seenClaimAgorot: 2000 } },
  ]);
  // Each event once, to the view that was pressed.
  await expect.poll(() => lines(page, / · decided · /)).toHaveLength(1);
  expect(await lines(page, / · (sent|decided) · /)).toEqual([
    'dock · sent · approve',
    expect.stringMatching(/^dock · decided · approve · /),
  ]);

  // The full screen opens: its message view (modal) presents, the page's draws nothing; the clock goes on.
  await page.waitForTimeout(1_500);
  const before = Number(await page.getByTestId('approvals-undo').getAttribute('data-undo-left-ms'));
  await page.getByTestId('lab-dialog-toggle').click();
  const inDialog = page.getByTestId('lab-dialog').getByTestId('approvals-undo');
  await expect(inDialog).toHaveCount(1);
  await expect(page.getByTestId('approvals-undo')).toHaveCount(1);
  const moved = Number(await inDialog.getAttribute('data-undo-left-ms'));
  expect(moved).toBeGreaterThan(0);
  expect(moved).toBeLessThanOrEqual(before); // continued, never restarted at 10 s

  // It closes: the page's view presents again, once.
  await page.getByTestId('lab-dialog-toggle').click();
  await expect(page.getByTestId('lab-dialog')).toHaveCount(0);
  await expect(page.getByTestId('approvals-undo')).toHaveCount(1);

  // "בטלו": the gap is open again in both views; the undone event once, to the view that pressed it.
  const reopened = answer(page, 'reopen');
  await page.getByTestId('approvals-undo-button').click();
  await reopened;
  await expect(card.getByTestId('decide-approve')).toBeVisible();
  await expect(dock.getByTestId('decide-approve')).toBeVisible();
  expect(decisions(calls).at(-1)).toEqual({ path: 'approvals.reopen', input: { discrepancyId: fx.gap.A1 } });
  await expect.poll(() => lines(page, / · undone · /)).toEqual(['message · undone · ההחלטה בוטלה']);
  const sql = e2eSql();
  try {
    const [d] = await sql<{ resolution_status: string }[]>`select resolution_status from discrepancies where id = ${fx.gap.A1}`;
    expect(d!.resolution_status).toBe('open');
  } finally {
    await sql.end();
  }
});

test('a refusal\'s new claim survives the dock stepping aside for the question and coming back with the host\'s old row', async ({ page }) => {
  const calls = recordTrpc(page);
  await open(page, fx.inv.B);
  const card = page.getByTestId('lab-card');
  await expect(card.getByTestId('decide-approve')).toContainText(/20[.,]00/);

  // The claim changes on the server after the page read it: the press is refused with the new figure.
  const sql = e2eSql();
  try {
    await sql`update discrepancies set delta_amount = 15 where id = ${fx.gap.B1}`;
  } finally {
    await sql.end();
  }
  const refused = answer(page, 'approve');
  await card.getByTestId('decide-approve').click();
  await refused;
  await expect.poll(() => lines(page, / · failed · /)).toEqual(['card · failed · amountChanged']);
  await expect(card.getByTestId('decide-approve')).toContainText(/15[.,]00/);
  await expect(page.getByTestId('lab-dock').getByTestId('decide-approve')).toContainText(/15[.,]00/);

  // "שלמו כפי שחויב" in the dock: the question opens in the card and the dock steps aside.
  await page.getByTestId('lab-dock').getByTestId('decide-reject').click();
  await expect(card.getByTestId('waive-reasons')).toBeVisible();
  await expect(page.getByTestId('lab-dock')).toHaveCount(0);
  // "חזרה": the question closes, the dock comes back — a new mount, handed the host's row (still ₪20.00) — and it
  // shows the refusal's new claim, as the card does.
  await card.getByTestId('reasons-back').click();
  const dock = page.getByTestId('lab-dock');
  await expect(dock.getByTestId('decide-approve')).toBeVisible();
  await expect(dock.getByTestId('decide-approve')).toContainText(/15[.,]00/);
  expect(plain(await dock.getByTestId('decide-approve').textContent())).not.toMatch(/20[.,]00/);
  expect(await lines(page, / · ask · /)).toEqual(['dock · ask · open · opened', 'card · ask · closed · back']);

  // The next press sends the new claim and is taken.
  const approved = answer(page, 'approve');
  await dock.getByTestId('decide-approve').click();
  await approved;
  expect(decisions(calls).at(-1)).toEqual({
    path: 'approvals.approve',
    input: { discrepancyId: fx.gap.B1, expectedStatus: 'open', seenClaimAgorot: 1500 },
  });
  await expect(card.getByTestId('decide-approve')).toHaveCount(0);
  await expect.poll(() => lines(page, / · decided · /)).toEqual([expect.stringMatching(/^dock · decided · approve · /)]);
});
