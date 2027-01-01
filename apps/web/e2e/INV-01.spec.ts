import { constants, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { DEMO_RESTAURANT_NAME } from './env';
import { collectPageErrors, e2eSql, expectShekelLeftOfDigits } from './helpers';
import { measureCopy } from './helpers/copyBudget';

/**
 * INV-01 · the invoice screen: the document beside the data (WORKPLAN INV-01, acceptance 1–16).
 *
 * The spec's own invoices (tagged `INV01-…`, removed with their files in `afterAll`, as W2-04 does):
 * one with an open gap of the owner's and a stored JPEG, one with a gap of the manager's and a stored
 * PNG, and two with a stored file only (a WebP, a PDF). A stored file is a synthetic document
 * (`e2e/INV-01/`, rendered for this spec — "מסמך הדגמה מקומי · לא מסמך אמיתי") copied into the
 * dev-only local scan storage, which the e2e dev server serves at `/scans/<scanId>/file`. The demo's
 * own invoices are only read (the count of open gaps, the lines, the history). No real storage, no OCR,
 * and no decision is taken anywhere.
 *
 * A PDF is drawn by the browser's sandboxed frame, which the app's own `X-Frame-Options: DENY` refuses
 * to fill (a request to the owners of `lib/securityHeaders.ts`): the spec asserts the frame's
 * structure, the toolbar's "PDF" and "פתחו את המקור", and filters exactly that console message.
 *
 * The button to the desk, "no decision control" and the copy numbers stand in tests of their own:
 * INV-05 has a seam on exactly those (S6).
 */
const PASSWORD = process.env.DEMO_PASSWORD ?? 'RestoMatch-Demo-2026!';
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'INV-01');
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' } as const;
type Kind = keyof typeof MIME;
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
/** The browser refuses to frame the app's own file route (X-Frame-Options: DENY): expected, see above. */
const FRAME_REFUSED = /Refused to display .* in a frame because it set 'X-Frame-Options' to 'deny'/i;

test.describe.configure({ mode: 'serial' });

type StorageState = Awaited<ReturnType<Awaited<ReturnType<Browser['newContext']>>['storageState']>>;
/**
 * One sign-in per role for the whole spec: every sign-in of the e2e run comes from one address and shares
 * the login throttle (10 per e-mail, 30 per address in 15 minutes; e2e/helpers.ts `ensurePasswordUser`).
 */
const sessions = new Map<string, StorageState>();
async function sessionOf(browser: Browser, role: string): Promise<StorageState> {
  const kept = sessions.get(role);
  if (kept) return kept;
  const context = await browser.newContext();
  const page = await context.newPage();
  const csrf = (await (await page.request.get('/api/auth/csrf')).json()) as { csrfToken: string };
  const res = await page.request.post('/api/auth/callback/credentials', {
    form: { email: `${role}@kfar-hazeitim.test`, password: PASSWORD, rememberMe: 'false', csrfToken: csrf.csrfToken, callbackUrl: '/dashboard' },
    maxRedirects: 0,
  });
  expect(res.status(), `sign-in ${role}`).toBeLessThan(400);
  const state = await context.storageState();
  await context.close();
  sessions.set(role, state);
  return state;
}

async function signedIn(
  browser: Browser,
  role: string,
  lang: 'he' | 'en' = 'he',
  viewport = DESK,
  opts: { reducedMotion?: 'reduce'; rail?: boolean } = {},
) {
  const context = await browser.newContext({ viewport, reducedMotion: opts.reducedMotion, storageState: await sessionOf(browser, role) });
  const base = test.info().project.use.baseURL!;
  await context.addCookies([
    { name: 'rm_cookie_consent', value: 'necessary', url: base },
    { name: 'rm_locale', value: lang, url: base },
    // The person chose the side menu's rail (honoured from 1280 px; under it the menu is the rail anyway).
    ...(opts.rail ? [{ name: 'rm_nav_rail', value: '1', url: base }] : []),
  ]);
  return context.newPage();
}

/** Serious and critical axe findings, the whole page (a modal dialog makes the rest inert). */
async function axe(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
    };
    const res = await w.axe.run(
      { exclude: [['nextjs-portal'], ['[data-testid=worker-status]']] },
      { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } },
    );
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .flatMap((v) => v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}`));
  });
}

const TAG = 'INV01-E2E';
interface Own {
  id: string;
  /** The open gap's id, or null for an invoice with a file only. */
  gapId: string | null;
  /** `&month=N` for the register month of the invoice ('' for the current month). */
  month: string;
}
const own = {} as Record<'owner' | 'manager' | 'webp' | 'pdf', Own>;
const stored: string[] = [];
const scanDir = () => process.env.LOCAL_SCAN_DIR || join(tmpdir(), 'restomatch-scans');

async function cleanup(sql: ReturnType<typeof e2eSql>) {
  await sql`delete from notifications_outbox where related_entity_id in (select id from discrepancies where rule_id = ${TAG})`;
  await sql`delete from activity_events where entity_id in (select id from discrepancies where rule_id = ${TAG})`;
  await sql`delete from audit_log where entity_id in (select id from discrepancies where rule_id = ${TAG})`;
  await sql`delete from discrepancies where rule_id = ${TAG}`;
  await sql`delete from match_runs where invoice_id in (select id from invoices where invoice_number like 'INV01-%')`;
  await sql`delete from invoices where invoice_number like 'INV01-%'`;
}

test.beforeAll(async () => {
  const sql = e2eSql();
  try {
    await cleanup(sql);
    const [r] = await sql<{ id: string }[]>`select id from restaurants where name = ${DEMO_RESTAURANT_NAME} order by created_at limit 1`;
    const [sup] = await sql<{ id: string }[]>`select id from suppliers where restaurant_id = ${r!.id} order by name limit 1`;
    const base = test.info().project.use.baseURL!;
    const make = async (n: string, kind: Kind, gap: { role: 'owner' | 'manager'; severity: 'block' | 'warn' } | null): Promise<Own> => {
      // A file of the invoice, in the dev-only local scan storage (as scans.upload writes it with no storage provider).
      const scanId = `scan-inv01${kind}-${randomBytes(4).toString('hex')}`;
      const dir = join(scanDir(), r!.id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // In a shared temporary folder: new files only (never one that is already there), readable by
      // this user alone; the dev server runs as the same user.
      copyFileSync(join(FIXTURES, `invoice.${kind}`), join(dir, `${scanId}.${kind}`), constants.COPYFILE_EXCL);
      writeFileSync(
        join(dir, `${scanId}.json`),
        JSON.stringify({ scanId, restaurantId: r!.id, mimeType: MIME[kind], ext: kind, supplierName: null, createdAt: new Date().toISOString() }),
        { mode: 0o600, flag: 'wx' },
      );
      stored.push(join(dir, `${scanId}.${kind}`), join(dir, `${scanId}.json`));
      const [inv] = await sql<{ id: string; off: number }[]>`
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, due_date, total_excl_vat, vat_amount, total_incl_vat, status, source, raw_image_url)
        values (${r!.id}, ${sup!.id}, ${n}, now() - interval '3 days', now() + interval '20 days', 122.55, 22.06, 144.61, 'matched', 'photo', ${`${base}/scans/${scanId}/file`})
        returning id,
          ((extract(year from (invoice_date at time zone 'Asia/Jerusalem')) * 12 + extract(month from (invoice_date at time zone 'Asia/Jerusalem')))
            - (extract(year from (now() at time zone 'Asia/Jerusalem')) * 12 + extract(month from (now() at time zone 'Asia/Jerusalem'))))::int as off`;
      const [line] = await sql<{ id: string }[]>`
        insert into invoice_lines (invoice_id, raw_description, supplier_sku, qty_billed, unit, unit_price_billed, line_total, ocr_confidence_line)
        values (${inv!.id}, 'עגבניות שרי', '10129', 9.5, 'ק״ג', 12.9, 122.55, 0.98)
        returning id`;
      let gapId: string | null = null;
      if (gap) {
        const [mr] = await sql<{ id: string }[]>`
          insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
          values (${r!.id}, ${inv!.id}, 'major', 13.3) returning id`;
        // A price 12.90 against an expected 11.50 on 9.5 ק״ג: a gap of 13.30 before VAT.
        const [d] = await sql<{ id: string }[]>`
          insert into discrepancies (match_run_id, restaurant_id, type, severity, invoice_line_id, expected_value, actual_value, delta_amount, requires_role, resolution_status, rule_id)
          values (${mr!.id}, ${r!.id}, 'PRICE_HIGHER', ${gap.severity}, ${line!.id}, 11.5, 12.9, 13.3, ${gap.role}, 'open', ${TAG})
          returning id`;
        gapId = d!.id;
      }
      return { id: inv!.id, gapId, month: inv!.off < 0 ? `&month=${inv!.off}` : '' };
    };
    own.owner = await make('INV01-OWNER', 'jpg', { role: 'owner', severity: 'block' });
    own.manager = await make('INV01-MANAGER', 'png', { role: 'manager', severity: 'warn' });
    own.webp = await make('INV01-WEBP', 'webp', null);
    own.pdf = await make('INV01-PDF', 'pdf', null);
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
  for (const f of stored) rmSync(f, { force: true });
});

/**
 * INV-05 decides from this screen while its key `decideOnInvoice` is on, which it is unless it is stored `false`. The
 * tests about the screen without the decision (the button to the desk, no decision control, the copy numbers) store it
 * `false` first, which is this package's screen exactly; what was stored comes back after the test, passed or failed.
 */
let restoreDecideKey: (() => Promise<unknown>) | undefined;
test.afterEach(async () => {
  await restoreDecideKey?.();
  restoreDecideKey = undefined;
});
async function withoutTheDecision(): Promise<void> {
  const before = await storeDecideKey(false);
  restoreDecideKey = () => storeDecideKey(before);
}
/** Stores `features.decideOnInvoice` on the demo restaurant (null: takes it out, so its default counts). Returns what was there. */
async function storeDecideKey(value: boolean | null): Promise<boolean | null> {
  const sql = e2eSql();
  try {
    const settings = sql`(case jsonb_typeof(settings) when 'object' then settings when 'string' then (settings #>> '{}')::jsonb else '{}'::jsonb end)`;
    const [r] = await sql<{ id: string; before: string | null }[]>`
      select id, ${settings} #>> '{features,decideOnInvoice}' as before
      from restaurants where name = ${DEMO_RESTAURANT_NAME} order by created_at limit 1`;
    const next =
      value === null
        ? sql`${settings} #- '{features,decideOnInvoice}'`
        : sql`jsonb_set(${settings}, '{features,decideOnInvoice}', to_jsonb(${value}::boolean), true)`;
    await sql`update restaurants set settings = ${next} where id = ${r!.id}`;
    return r!.before === null ? null : r!.before === 'true';
  } finally {
    await sql.end();
  }
}

/** A demo invoice whose open gap is routed to `role` — read only, never decided. */
async function demoInvoiceWithGapOf(role: 'owner' | 'manager', opts: { cleanLine?: boolean } = {}): Promise<string> {
  const sql = e2eSql();
  try {
    // `cleanLine`: the invoice also has a line with no open gap (so the lines switch is drawn).
    const clean = opts.cleanLine
      ? sql`and exists (
          select 1 from invoice_lines l where l.invoice_id = i.id and not exists (
            select 1 from match_runs m2 join discrepancies d2 on d2.match_run_id = m2.id
            where m2.invoice_id = i.id and d2.invoice_line_id = l.id
              and d2.resolution_status in ('open', 'escalated') and abs(d2.delta_amount) > 0))`
      : sql``;
    const [row] = await sql<{ id: string }[]>`
      select i.id from invoices i
      join restaurants r on r.id = i.restaurant_id
      join match_runs m on m.invoice_id = i.id
      join discrepancies d on d.match_run_id = m.id
      where r.name = ${DEMO_RESTAURANT_NAME} and i.status <> 'paid' and i.invoice_number not like 'INV01-%'
        and d.resolution_status in ('open', 'escalated') and abs(d.delta_amount) > 0 and d.requires_role = ${role}
        and coalesce(i.ocr_payload -> 'raw' ->> 'kind', '') <> 'consolidated'
        ${clean}
      order by i.invoice_date desc, i.id
      limit 1`;
    if (!row) throw new Error(`no demo invoice with an open gap of the ${role}`);
    return row.id;
  } finally {
    await sql.end();
  }
}

const frameWidth = (page: Page) => page.getByTestId('invoice-frame').evaluate((el) => el.clientWidth);
const width = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => el.getBoundingClientRect().width);
/** The document's widest share where the data pane keeps 448 px, exact (divider-math.ts `docStop`). */
const stopOf = (w: number) => Math.max(34, Math.min(62, Math.floor(((w - 468) / w) * 100 * 10_000) / 10_000));
/** A share as `aria-valuenow` reports it: to a tenth of a percent. */
const tenth = (v: number) => String(Math.round(v * 10) / 10);
const SCAN = (kind: Kind) => new RegExp(`/scans/scan-inv01${kind}-[0-9a-f]{8}/file$`);

test('desk 1440: two panes, the document at the end edge 58 %, the divider moves, stops and resets (owner, JPEG)', async ({ browser }) => {
  const page = await signedIn(browser, 'owner');
  const errors = collectPageErrors(page);
  await page.goto(`/dashboard/invoices/${own.owner.id}?from=approvals`);
  await expect(page.getByTestId('invoice-frame')).toBeVisible();
  // The data at the start edge (right in Hebrew), the document at the end edge.
  const data = await page.getByTestId('invoice-data-pane').boundingBox();
  const doc = await page.getByTestId('invoice-doc-pane').boundingBox();
  expect(data!.x).toBeGreaterThan(doc!.x);
  const divider = page.getByTestId('invoice-divider');
  const stop = stopOf(await frameWidth(page));
  const start = Math.min(58, stop);
  await expect(divider).toHaveAttribute('aria-valuemax', tenth(stop));
  await expect(divider).toHaveAttribute('aria-valuenow', tenth(start));
  await expect(divider).toHaveAttribute('aria-valuetext', `${tenth(start)}%`);
  // The arrows move it by 2; Home and End go to its ends; Enter resets it.
  await divider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow', tenth(start - 2));
  await page.keyboard.press('Home');
  await expect(divider).toHaveAttribute('aria-valuenow', '34');
  await page.keyboard.press('End');
  await expect(divider).toHaveAttribute('aria-valuenow', tenth(stop));
  // The data pane never goes under 448 px.
  expect(await width(page, 'invoice-data-pane')).toBeGreaterThanOrEqual(447.5);
  await page.keyboard.press('Enter');
  await expect(divider).toHaveAttribute('aria-valuenow', tenth(start));
  // A double press resets it too.
  await page.keyboard.press('Home');
  await divider.dblclick();
  await expect(divider).toHaveAttribute('aria-valuenow', tenth(start));
  // Dragged toward the start edge, the document widens up to its stop and no further.
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 400, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(divider).toHaveAttribute('aria-valuenow', tenth(stop));
  expect(await width(page, 'invoice-data-pane')).toBeGreaterThanOrEqual(447.5);
  // "חפשו במסמך" under the viewer, the SKU isolated; nothing speaks of a mark (step one only).
  await expect(page.getByTestId('look-for')).toHaveText('חפשו במסמך: עגבניות שרי, מק״ט 10129.');
  await expect(page.locator('main')).not.toContainText('מסומנ');
  expect(await axe(page)).toEqual([]);
  expect(errors).toEqual([]);
  await page.context().close();
});

// A press in the first moment must not miss: the server draws the phone's layout (it does not know the window), and CSS
// draws the desk in it. With the page's scripts blocked the browser stays at that first paint.
for (const kind of ['a document', 'a document and no gap', 'no document'] as const) {
  test(`desk 1440: the first paint holds its place after hydration, ${kind} (owner)`, async ({ browser }) => {
    const withDoc = kind !== 'no document';
    const id = withDoc ? own[kind === 'a document' ? 'owner' : 'webp'].id : await demoInvoiceWithGapOf('owner');
    const place = async (scripts: boolean) => {
      const page = await signedIn(browser, 'owner');
      if (!scripts) await page.route(/\/_next\/static\/.*\.js/, (route) => route.abort());
      await page.goto(`/dashboard/invoices/${id}`);
      const pane = page.getByTestId('invoice-data-pane').filter({ visible: true });
      await expect(pane.locator('..')).toHaveAttribute('data-layout', scripts ? (withDoc ? 'frame' : 'single') : 'phone');
      const box = async (testId: string) => {
        // The server's stream waits in a hidden box for a moment before it is shown.
        const drawn = page.getByTestId(testId).filter({ visible: true });
        await expect(drawn).toHaveCount(1);
        const b = (await drawn.boundingBox())!;
        return { left: Math.round(b.x), width: Math.round(b.width), top: Math.round(b.y) };
      };
      const found = { pane: await box('invoice-data-pane'), payment: await box('invoice-payment') };
      await page.context().close();
      return found;
    };
    const first = await place(false);
    console.log(`[INV-01 first paint] ${kind}: ${JSON.stringify(first)}`);
    expect(await place(true)).toEqual(first);
  });
}

// The side menu of pull request 349: the 64 px rail from 1024 to 1279 px, the 248 px panel from 1280 px
// unless the person chose the rail (SPEC §4.1: frames of 896, 968 and 1,152 px, without a scrollbar).
for (const c of [
  { vw: 1280, rail: false, menu: 248, floor: true, name: '1280 beside the panel: the floor stops the document (500 px)' },
  { vw: 1280, rail: true, menu: 64, floor: false, name: '1280 beside the rail: 58 % is reached' },
  { vw: 1024, rail: false, menu: 64, floor: true, name: '1024 beside the rail: the floor stops the document (428 px)' },
]) {
  test(`desk ${c.name} (manager, PNG)`, async ({ browser }) => {
    const page = await signedIn(browser, 'manager', 'he', { width: c.vw, height: 900 }, { rail: c.rail });
    await page.goto(`/dashboard/invoices/${own.manager.id}`);
    await expect(page.getByTestId('invoice-frame')).toBeVisible();
    // Two panes at 1024 and at 1280, the rail or the panel beside them.
    await expect(page.getByTestId('invoice-frame')).toHaveAttribute('data-layout', 'frame');
    expect(Math.round(await width(page, 'sidebar'))).toBe(c.menu);
    const frame = await frameWidth(page);
    const stop = stopOf(frame);
    const divider = page.getByTestId('invoice-divider');
    // The floor and the stop it gives — never a fixed 58 where the floor comes first.
    await expect(divider).toHaveAttribute('aria-valuemax', tenth(stop));
    await expect(divider).toHaveAttribute('aria-valuenow', tenth(Math.min(58, stop)));
    const docPane = await width(page, 'invoice-doc-pane');
    const dataPane = await width(page, 'invoice-data-pane');
    console.log(`[INV-01 frame] ${c.vw} ${c.rail ? 'rail' : c.menu === 248 ? 'panel' : 'rail'}: frame ${frame} px · document ${docPane.toFixed(1)} px · data ${dataPane.toFixed(1)} px`);
    expect(dataPane).toBeGreaterThanOrEqual(447.5);
    if (c.floor) {
      // At the floor the data pane is 448 px and the document has the rest, to the pixel.
      expect(stop).toBeLessThan(58);
      expect(Math.abs(docPane - (frame - 448 - 20))).toBeLessThanOrEqual(1);
    } else {
      expect(stop).toBeGreaterThanOrEqual(58);
      await expect(divider).toHaveAttribute('aria-valuenow', '58');
    }
    // A pane too narrow to read the page fitted opens at a reading size, the head of the page in sight.
    const canvas = page.getByTestId('viewer-canvas');
    await expect(page.getByTestId('viewer-picture')).toBeVisible();
    const fit = (await canvas.evaluate((el) => el.clientWidth)) - 32;
    if (fit / 760 < 0.6) {
      await expect(page.getByTestId('viewer-fit')).toHaveAttribute('aria-pressed', 'false');
      expect(Number((await page.getByTestId('viewer-size').textContent())!.replace(/\D/g, ''))).toBeGreaterThan(100);
      expect(await canvas.evaluate((el) => el.scrollTop)).toBe(0);
    }
    expect(await axe(page)).toEqual([]);
    // The data pane never scrolls sideways (SPEC §2.5): the lines table holds a remainder in a box of its
    // own, a stop the keyboard reaches. At the floor, four-digit sums written into its cells prove it.
    const pane = page.getByTestId('invoice-data-pane');
    const sideways = () => pane.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(await sideways()).toBeLessThanOrEqual(0);
    const box = page.getByTestId('cockpit-lines-scroll');
    await expect(box).not.toHaveAttribute('data-overflow', 'x');
    if (c.floor) {
      await page.getByTestId('cockpit-lines').evaluate((table) => {
        for (const row of table.querySelectorAll('tbody tr')) for (const td of [...row.querySelectorAll('td')].slice(-3)) td.textContent = '₪12,345.6789';
      });
      await expect(box).toHaveAttribute('data-overflow', 'x');
      await expect(box).toHaveAttribute('tabindex', '0');
      expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
      expect(await sideways()).toBeLessThanOrEqual(0);
    }
    await page.context().close();
  });
}

test('the viewer: fit, 50–400 % in quarters, a turn that lays the page out again, drag, Ctrl + wheel, the keys (owner, JPEG)', async ({ browser }) => {
  const page = await signedIn(browser, 'owner');
  await page.goto(`/dashboard/invoices/${own.owner.id}`);
  const size = page.getByTestId('viewer-size');
  await expect(page.getByTestId('viewer-picture')).toBeVisible();
  await expect(page.getByTestId('viewer-kind')).toHaveText('תמונה');
  await expect(page.getByTestId('viewer-open-original')).toHaveAttribute('href', SCAN('jpg'));
  await expect(size).toHaveText('100%');
  await expect(page.getByTestId('viewer-fit')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('viewer-zoom-in').click();
  await expect(size).toHaveText('125%');
  await page.getByTestId('viewer-zoom-out').click();
  await expect(size).toHaveText('100%');
  // The turn lays the page out again.
  await page.getByTestId('viewer-turn').click();
  await expect(page.getByTestId('viewer-picture')).toHaveAttribute('style', /rotate\(90deg\)/);
  for (let i = 0; i < 3; i++) await page.getByTestId('viewer-turn').click();
  await expect(page.getByTestId('viewer-picture')).not.toHaveAttribute('style', /rotate\((90|180|270)deg\)/);
  // The keys + − 0 R with the focus anywhere in the viewer (the physical key: a Hebrew layout works).
  const canvas = page.getByTestId('viewer-canvas');
  await canvas.focus();
  await page.keyboard.press('Shift+Equal');
  await expect(size).toHaveText('125%');
  await page.keyboard.press('Minus');
  await expect(size).toHaveText('100%');
  await page.keyboard.press('KeyR');
  await expect(page.getByTestId('viewer-picture')).toHaveAttribute('style', /rotate\(90deg\)/);
  await page.keyboard.press('Digit0');
  await expect(page.getByTestId('viewer-fit')).toHaveAttribute('aria-pressed', 'true');
  // Ctrl + wheel changes the size, and never the browser's own zoom.
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect(size).not.toHaveText('100%');
  // A mouse drags the page.
  const before = await canvas.evaluate((el) => el.scrollTop);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 160, { steps: 6 });
  await page.mouse.up();
  expect(await canvas.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
  // The end of the range: the button says so (aria-disabled) and stays in the tab order.
  const zoomIn = page.getByTestId('viewer-zoom-in');
  for (let i = 0; i < 16 && (await zoomIn.getAttribute('aria-disabled')) !== 'true'; i++) await zoomIn.click();
  await expect(size).toHaveText('400%');
  await expect(zoomIn).toHaveAttribute('aria-disabled', 'true');
  await zoomIn.focus();
  await expect(zoomIn).toBeFocused();
  await page.context().close();
});

for (const kind of ['png', 'webp'] as const) {
  test(`the viewer draws a ${kind.toUpperCase()} as an image`, async ({ browser }) => {
    const page = await signedIn(browser, 'owner');
    await page.goto(`/dashboard/invoices/${(kind === 'png' ? own.manager : own.webp).id}`);
    const picture = page.getByTestId('viewer-picture');
    await expect(picture).toBeVisible();
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
    await expect(page.getByTestId('viewer-kind')).toHaveText('תמונה');
    await expect(page.getByTestId('viewer-open-original')).toHaveAttribute('href', SCAN(kind));
    await expect(page.getByTestId('viewer-cannot-show')).toHaveCount(0);
    await page.context().close();
  });
}

test('a PDF: the sandboxed frame in the pane, "PDF" and "פתחו את המקור"; on a phone one calm line and the link (no PDF library)', async ({ browser }) => {
  const page = await signedIn(browser, 'owner');
  const errors = collectPageErrors(page);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(`/dashboard/invoices/${own.pdf.id}`);
  const viewer = page.getByTestId('scan-viewer');
  await expect(viewer.getByTestId('viewer-kind')).toHaveText('PDF');
  const frame = viewer.locator('iframe');
  await expect(frame).toHaveAttribute('sandbox', 'allow-same-origin');
  await expect(frame).toHaveAttribute('src', SCAN('pdf'));
  await expect(viewer.getByTestId('viewer-open-original')).toHaveAttribute('href', SCAN('pdf'));
  await expect(viewer.getByTestId('viewer-zoom-in')).toHaveCount(0);
  // No page count reaches this page: the toolbar says "PDF" alone, never "עמוד N מתוך M".
  await expect(viewer.getByTestId('viewer-kind')).not.toContainText('מתוך');
  expect(requests.filter((u) => /pdf(\.min)?\.(m?js)|pdfjs|pdf\.worker/i.test(u))).toEqual([]);
  // The whole screen on a PDF: its frame is no Tab stop (keys pressed inside a frame never reach the
  // dialog), so Shift+Tab from the first stop lands on the last real one, and Tab comes round again.
  await viewer.getByTestId('viewer-full').click();
  await expect(page.getByTestId('doc-dialog-close')).toBeFocused();
  const focusIn = () =>
    page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      inside: !!document.activeElement?.closest('[data-testid=doc-dialog]'),
    }));
  await page.keyboard.press('Shift+Tab');
  const back = await focusIn();
  expect(back.inside).toBe(true);
  expect(back.tag).not.toBe('IFRAME');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('doc-dialog-close')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(viewer.getByTestId('viewer-full')).toBeFocused();
  expect(errors.filter((e) => !FRAME_REFUSED.test(e))).toEqual([]);
  await page.context().close();

  const phone = await signedIn(browser, 'owner', 'he', PHONE);
  await phone.goto(`/dashboard/invoices/${own.pdf.id}`);
  const win = phone.getByTestId('doc-window');
  await expect(win.getByTestId('viewer-cannot-show')).toBeVisible();
  await expect(win.getByTestId('viewer-open-original')).toHaveAttribute('href', SCAN('pdf'));
  await expect(phone.getByTestId('doc-window-open')).toHaveCount(0);
  await phone.context().close();
});

test('the whole screen is a real dialog: from the toolbar, Escape and its button close it, the focus stays in and comes back (owner)', async ({ browser }) => {
  const page = await signedIn(browser, 'owner');
  await page.goto(`/dashboard/invoices/${own.owner.id}`);
  const opener = page.getByTestId('viewer-full');
  await opener.click();
  const dialog = page.getByTestId('doc-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(page.getByTestId('doc-dialog-close')).toBeFocused();
  // The page behind is out of reach: Tab goes round inside the dialog.
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid=doc-dialog]'))).toBe(true);
  }
  // Its foot: "חפשו במסמך" and "להחלטה" to the desk on this gap.
  await expect(page.getByTestId('look-for-dialog')).toHaveText('חפשו במסמך: עגבניות שרי, מק״ט 10129.');
  // The action's place at the foot, for the screen's current gap (what it draws is the next test's: S6).
  await expect(page.getByTestId('doc-dialog-foot').locator(`[data-testid=gap-actions][data-slot=dialog][data-gap="${own.owner.gapId}"]`)).toHaveCount(1);
  // The viewer's keys act anywhere in the dialog.
  await page.getByTestId('doc-dialog-close').focus();
  await page.keyboard.press('Shift+Equal');
  await expect(page.getByTestId('doc-dialog-viewer').getByTestId('viewer-size')).not.toHaveText('100%');
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(opener).toBeFocused();
  await opener.click();
  await page.getByTestId('doc-dialog-close').click();
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(opener).toBeFocused();
  await page.context().close();
  // A role that may not decide reads the short form at the foot.
  const manager = await signedIn(browser, 'manager');
  await manager.goto(`/dashboard/invoices/${own.owner.id}`);
  await manager.getByTestId('viewer-full').click();
  await expect(manager.getByTestId('doc-dialog-foot').getByTestId('gap-readonly')).toHaveText('ההחלטה אצל הבעלים.');
  await expect(manager.getByTestId('cockpit-decide-dialog')).toHaveCount(0);
  await manager.context().close();
});

test('"large text" (the content zoomed 1.1): the document\'s dialog and the framed screen still fit the window (owner)', async ({ browser }) => {
  const large = async (viewport: typeof DESK) => {
    const page = await signedIn(browser, 'owner', 'he', viewport);
    await page.context().addCookies([{ name: 'rm_text', value: 'large', url: test.info().project.use.baseURL! }]);
    await page.addInitScript(() => localStorage.setItem('rm:text', 'large'));
    await page.goto(`/dashboard/invoices/${own.owner.id}`);
    expect(await page.locator('.rm-text-zoom').evaluate((el) => Number(getComputedStyle(el).zoom))).toBeCloseTo(1.1, 5);
    return page;
  };
  /** The dialog and what stands at its foot, in window pixels: nothing of them is outside the window. */
  const fits = async (page: Page) => {
    for (const id of ['doc-dialog', 'doc-dialog-close', 'doc-dialog-foot']) {
      const box = (await page.getByTestId(id).boundingBox())!;
      const { width, height } = page.viewportSize()!;
      expect(Math.min(box.x, box.y), id).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width, id).toBeLessThanOrEqual(width + 1);
      expect(box.y + box.height, id).toBeLessThanOrEqual(height + 1);
    }
  };

  const desk = await large(DESK);
  await expect(desk.getByTestId('viewer-full')).toBeVisible();
  // The framed panes scroll inside themselves: the page ends where its content ends, not far below it.
  await expect
    .poll(() =>
      desk.evaluate(() => {
        const last = document.getElementById('main-content')!.getBoundingClientRect().bottom + scrollY;
        return document.documentElement.scrollHeight - Math.max(last, innerHeight);
      }),
    )
    .toBeLessThanOrEqual(2);
  await desk.getByTestId('viewer-full').click();
  await expect(desk.getByTestId('doc-dialog')).toHaveAttribute('open', '');
  await fits(desk);
  await desk.context().close();

  const phone = await large(PHONE);
  await phone.getByTestId('doc-window-open').click();
  await expect(phone.getByTestId('doc-dialog')).toHaveAttribute('open', '');
  await fits(phone);
  await phone.context().close();
});

test('the gap card and the button to the desk (S7, S8): "להחלטה" carries the invoice and the gap; the role that may not decide reads the sentence', async ({ browser }) => {
  await withoutTheDecision();
  // The owner may decide the owner's gap and the manager's.
  const owner = await signedIn(browser, 'owner');
  for (const inv of [own.owner, own.manager]) {
    await owner.goto(`/dashboard/invoices/${inv.id}`);
    const card = owner.locator('[data-testid=gap-card][data-current=true]');
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId('cockpit-decide')).toHaveAttribute('href', `/dashboard/approvals?invoice=${inv.id}&sel=${inv.gapId}`);
    // The prices side by side, the amount with its basis and its arithmetic.
    await expect(card.getByTestId('gap-evidence')).toHaveAttribute('data-kind', 'price');
    await expect(card.getByTestId('gap-amount')).toContainText('לפני מע״מ');
    await expect(card.getByTestId('gap-arithmetic')).toContainText('9.5');
    await expect(card.getByTestId('gap-line')).toHaveText(/\.$/);
  }
  // In Hebrew the ₪ sits left of the digits everywhere on the screen.
  expect(await expectShekelLeftOfDigits(owner)).toEqual([]);
  await owner.context().close();
  // The manager decides the manager's gap; the owner's is read-only, with the role's word.
  const manager = await signedIn(browser, 'manager');
  await manager.goto(`/dashboard/invoices/${own.manager.id}`);
  await expect(manager.locator('[data-current=true] [data-testid=cockpit-decide]')).toHaveAttribute(
    'href',
    `/dashboard/approvals?invoice=${own.manager.id}&sel=${own.manager.gapId}`,
  );
  await manager.goto(`/dashboard/invoices/${own.owner.id}`);
  await expect(manager.locator('[data-current=true] [data-testid=gap-readonly]')).toHaveText('ההחלטה אצל הבעלים, ואין צורך בפעולה מצדכם.');
  await expect(manager.getByTestId('cockpit-decide')).toHaveCount(0);
  await manager.context().close();
  // The bookkeeper decides a duplicate only: the manager's gap reads the sentence.
  const bookkeeper = await signedIn(browser, 'bookkeeper');
  await bookkeeper.goto(`/dashboard/invoices/${own.manager.id}`);
  await expect(bookkeeper.locator('[data-current=true] [data-testid=gap-readonly]')).toHaveText('ההחלטה אצל הניהול, ואין צורך בפעולה מצדכם.');
  await bookkeeper.context().close();
  // The same button at the foot of the whole screen, and in the phone's dock.
  const desk = await signedIn(browser, 'owner');
  await desk.goto(`/dashboard/invoices/${own.owner.id}`);
  await desk.getByTestId('viewer-full').click();
  await expect(desk.getByTestId('cockpit-decide-dialog')).toHaveAttribute('href', `/dashboard/approvals?invoice=${own.owner.id}&sel=${own.owner.gapId}`);
  await desk.context().close();
  const phone = await signedIn(browser, 'owner', 'he', PHONE);
  await phone.goto(`/dashboard/invoices/${own.owner.id}`);
  const dockButton = phone.getByTestId('cockpit-decide-dock');
  await expect(dockButton).toHaveAttribute('href', `/dashboard/approvals?invoice=${own.owner.id}&sel=${own.owner.gapId}`);
  expect((await dockButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await phone.context().close();
});

test('the count of open gaps equals the desk\'s for the demo invoices (the ₪0 twin is never a gap)', async ({ browser }) => {
  const sql = e2eSql();
  let rows: { id: string; n: number }[] = [];
  try {
    rows = await sql<{ id: string; n: number }[]>`
      select i.id, count(*)::int as n from invoices i
      join restaurants r on r.id = i.restaurant_id
      join match_runs m on m.invoice_id = i.id
      join discrepancies d on d.match_run_id = m.id
      where r.name = ${DEMO_RESTAURANT_NAME} and i.invoice_number not like 'INV01-%'
        and d.resolution_status in ('open', 'escalated') and abs(d.delta_amount) > 0
      group by i.id`;
  } finally {
    await sql.end();
  }
  expect(rows.length).toBeGreaterThan(0);
  const page = await signedIn(browser, 'owner');
  for (const r of rows) {
    await page.goto(`/dashboard/invoices/${r.id}`);
    await expect(page.locator('[data-testid=gap-card]').first()).toBeVisible();
    await expect(page.locator('[data-testid=gap-card] [data-testid=gap-line]'), `open cards on ${r.id}`).toHaveCount(r.n);
  }
  await page.context().close();
});

test('no decision control exists on this screen in INV-01', async ({ browser }) => {
  await withoutTheDecision();
  const page = await signedIn(browser, 'owner');
  await page.goto(`/dashboard/invoices/${own.owner.id}`);
  await expect(page.locator('[data-testid=gap-card][data-current=true]')).toBeVisible();
  // Every place the screen acts on a gap holds a link to the desk or a sentence; the one button is the
  // pinned bar's way back to the card.
  await expect(page.locator('[data-testid=gap-actions] button:not([data-testid=gap-bar-button])')).toHaveCount(0);
  await expect(page.locator('[data-testid=gap-actions] form')).toHaveCount(0);
  // The desk's controls by their own names (messages/approvals: decision.approve "בקשת זיכוי · {amount}",
  // decision.reject "שלמו כפי שחויב"), and the pass-on and the review mark.
  for (const words of ['בקשת זיכוי ·', 'שלמו כפי שחויב', 'העבירו לבעלים', 'סמנו כנבדק']) {
    await expect(page.getByRole('button', { name: words })).toHaveCount(0);
  }
  await page.context().close();
});

test('the copy numbers (owner 1440): within the detail budget 110 / 320 / 3', async ({ browser }) => {
  await withoutTheDecision();
  const page = await signedIn(browser, 'owner');
  await page.goto(`/dashboard/invoices/${await demoInvoiceWithGapOf('owner')}?from=approvals`);
  await expect(page.getByTestId('invoice-payment')).toBeVisible();
  // Measured once the page is hydrated: the server's first paint is the phone's layout (its snapshot of
  // the window's width), and a desk switches right after.
  await expect(page.locator('[data-testid=invoice-data-pane]').locator('..')).toHaveAttribute('data-layout', 'single');
  // The lab runs no worker, so the shell shows "העיבוד מתעכב." on every page; production never does.
  // It is not this screen's copy: removed before measuring, as IA-01 does (stripLabOnlyBanners).
  const withBanner = await measureCopy(page);
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('main [role="status"]')) if ((el.textContent ?? '').includes('העיבוד מתעכב')) el.remove();
  });
  const m = await measureCopy(page);
  console.log(
    `[INV-01 copy] first=${m.first} page=${m.page} blocks=${m.blocks.length} body=${m.bodyWords} exempt=${m.exemptWords} (with the lab's worker banner: first=${withBanner.first} page=${withBanner.page})`,
  );
  expect(m.first).toBeLessThanOrEqual(110);
  expect(m.page).toBeLessThanOrEqual(320);
  expect(m.blocks.length).toBeLessThanOrEqual(3);
  await page.context().close();
});

test('the payment block: held by the gap alone, the sums, the check with no percentage, the allocation said once', async ({ browser }) => {
  const page = await signedIn(browser, 'owner');
  await page.goto(`/dashboard/invoices/${own.owner.id}`);
  const block = page.getByTestId('invoice-payment');
  await expect(block.getByRole('heading', { name: 'התשלום' })).toBeVisible();
  // The spec's own invoice: one open block gap and nothing else holding it (no other reason: a match run,
  // no unordered arrival, under the allocation threshold), so held by the gap alone, and it says so.
  await expect(block.getByTestId('invoice-payment-status')).toHaveAttribute('data-status', 'held');
  await expect(block.getByTestId('invoice-payment-status')).toHaveText('בהשהיה');
  await expect(block.getByTestId('invoice-payment-line')).toHaveText('ההחלטה על הפער תשחרר את החשבונית לתשלום.');
  await expect(block.getByTestId('invoice-payment-sums')).toContainText('לפני מע״מ');
  await expect(block.getByTestId('invoice-payment-sums')).toContainText('כולל מע״מ');
  await expect(block.getByTestId('invoice-payment-checks')).not.toContainText('%');
  // Where the field is mounted (vatAtRisk, a finance role) the block never says the number's state itself.
  if (await page.getByTestId('allocation-field').count()) {
    await expect(block.getByTestId('invoice-allocation-slot').getByTestId('allocation-field')).toBeVisible();
    await expect(block.getByTestId('invoice-payment-checks')).not.toContainText('חסר מספר הקצאה');
  }
  await page.context().close();
});

test('the lines by the three documents: the gap lines by default for the owner, every line and ₪ in the heads for the bookkeeper', async ({ browser }) => {
  const id = await demoInvoiceWithGapOf('owner', { cleanLine: true });
  const owner = await signedIn(browser, 'owner');
  await owner.goto(`/dashboard/invoices/${id}`);
  const lines = owner.getByTestId('invoice-lines');
  await expect(lines.getByRole('heading', { name: 'שורות החשבונית' })).toBeVisible();
  await expect(lines).toContainText('המחירים והפער לפני מע״מ');
  const table = owner.getByTestId('cockpit-lines');
  for (const group of ['הזמנה', 'קבלת סחורה', 'חשבונית']) await expect(table.locator('thead th[scope=colgroup]', { hasText: group })).toHaveCount(1);
  // The invoice has a line with no gap, so the switch is there: "כל N השורות", the gap lines alone, and how
  // many more there are.
  const switchAll = owner.getByTestId('invoice-lines-switch').getByRole('radio').nth(1);
  await expect(switchAll).toHaveCount(1);
  {
    const total = (await switchAll.textContent()) ?? '';
    const n = Number(total.replace(/\D/g, ''));
    const shown = await table.locator('tbody tr').count();
    await expect(owner.getByTestId('invoice-lines-more')).toHaveText(n - shown === 1 ? 'ועוד שורה אחת בלי פער.' : `ועוד ${n - shown} שורות בלי פער.`);
    await expect(table.locator('tbody tr[data-hit]')).toHaveCount(shown);
    await switchAll.click();
    await expect(table.locator('tbody tr')).toHaveCount(n);
    await expect(owner.getByTestId('invoice-lines-more')).toHaveCount(0);
  }
  // Numbers sit right in their columns, never left.
  const lefts = await table.locator('td').evaluateAll((tds) => tds.filter((td) => getComputedStyle(td).textAlign === 'left').length);
  expect(lefts).toBe(0);
  await owner.context().close();

  const bookkeeper = await signedIn(browser, 'bookkeeper');
  await bookkeeper.goto(`/dashboard/invoices/${id}`);
  const bkTable = bookkeeper.getByTestId('cockpit-lines');
  await expect(bkTable.locator('thead th', { hasText: 'מחיר, ₪' })).toHaveCount(1);
  await expect(bookkeeper.getByTestId('invoice-lines-more')).toHaveCount(0);
  await bookkeeper.context().close();
});

test('what happened: newest first, a role beside every act, never a name', async ({ browser }) => {
  const page = await signedIn(browser, 'owner');
  await page.goto(`/dashboard/invoices/${await demoInvoiceWithGapOf('owner')}`);
  const history = page.getByTestId('invoice-history');
  await expect(history.getByRole('heading', { name: 'מה קרה עם החשבונית' })).toBeVisible();
  const items = history.getByTestId('invoice-history-item');
  expect(await items.count()).toBeGreaterThan(1);
  await expect(history).toContainText('הפער הגיע ל');
  // Newest first: each act's time (dd.MM.yyyy · HH:mm on the restaurant's clock) is not after the one above.
  const stamps = (await items.evaluateAll((lis) => lis.map((li) => li.querySelector('bdi.num')?.textContent ?? '')))
    .map((text) => /(\d{2})\.(\d{2})\.(\d{4})\D+(\d{2}):(\d{2})/.exec(text))
    .filter((m): m is RegExpExecArray => m != null)
    .map((m) => `${m[3]}${m[2]}${m[1]}${m[4]}${m[5]}`);
  expect(stamps.length).toBeGreaterThan(1);
  for (let i = 1; i < stamps.length; i += 1) expect(stamps[i]! <= stamps[i - 1]!).toBe(true);
  // A role beside the acts the product records one for (the system's say so), never a name.
  await expect(history).toContainText('· המערכת');
  await expect(history).not.toContainText('@');
  await expect(history).not.toContainText('משתמש אחר');
  await page.context().close();
});

test('a phone (390): one column, the window onto the document, the dock above the bottom bar, no sideways scroll, 44 px targets', async ({ browser }) => {
  const page = await signedIn(browser, 'owner', 'he', PHONE);
  const errors = collectPageErrors(page);
  await page.goto(`/dashboard/invoices/${own.owner.id}`);
  await expect(page.getByTestId('invoice-frame')).toHaveCount(0);
  await expect(page.getByTestId('invoice-divider')).toHaveCount(0);
  const win = page.getByTestId('doc-window-open');
  await expect(win).toBeVisible();
  expect((await win.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByTestId('look-for-caption')).toHaveText('תמונה · חפשו במסמך: עגבניות שרי, מק״ט 10129');
  // No "מסמך | שורות" switch: it was the shared SegmentedControl, whose options are radios.
  await expect(page.getByRole('radio', { name: 'שורות', exact: true })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'מסמך', exact: true })).toHaveCount(0);
  // The dock: the amount with its basis and the item, the button to the desk, above the bottom bar.
  const dock = page.getByTestId('gap-dock');
  await expect(dock).toBeVisible();
  await expect(page.getByTestId('gap-dock-caption')).toContainText('לפני מע״מ');
  await expect(page.getByTestId('gap-dock-caption')).toContainText('עגבניות שרי');
  // The dock's action (what it draws is the next test's: S6) is a 44 px target.
  const action = dock.locator('[data-testid=gap-actions][data-slot=dock]').locator('a, button').first();
  expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const barBox = (await page.getByTestId('bottom-bar').boundingBox())!;
  const dockBox = (await dock.boundingBox())!;
  expect(barBox.height).toBeGreaterThan(0);
  expect(dockBox.y + dockBox.height).toBeLessThanOrEqual(barBox.y + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width + 1);
  // The whole screen opens from the window, at a readable size; its controls are 44 px.
  await win.click();
  await expect(page.getByTestId('doc-dialog')).toHaveAttribute('open', '');
  expect((await page.getByTestId('doc-dialog-close').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The reading size is set once the picture has loaded (its natural width decides it): waited for.
  const dialogViewer = page.getByTestId('doc-dialog-viewer');
  await expect(dialogViewer.getByTestId('viewer-picture')).toBeVisible();
  await expect(dialogViewer.getByTestId('viewer-fit')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => Number(((await dialogViewer.getByTestId('viewer-size').textContent()) ?? '').replace(/\D/g, ''))).toBeGreaterThan(100);
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(win).toBeFocused();
  expect(await axe(page)).toEqual([]);
  expect(errors).toEqual([]);
  await page.context().close();
  // A role that may not decide has no dock.
  const manager = await signedIn(browser, 'manager', 'he', PHONE);
  await manager.goto(`/dashboard/invoices/${own.owner.id}`);
  await expect(manager.locator('[data-testid=gap-card][data-current=true]')).toBeVisible();
  await expect(manager.getByTestId('gap-dock')).toHaveCount(0);
  await manager.context().close();
});

test('stepping from the list only: [ and ] walk the place, silent while typing and with single keys off', async ({ browser }) => {
  const inv = own.owner;
  const page = await signedIn(browser, 'owner');
  // "review", an old view value, still resolves: the role places, "שנמצא בהן פער".
  await page.goto(`/dashboard/invoices/${inv.id}?from=register&view=review${inv.month}`);
  await expect(page.getByTestId('invoice-place')).toContainText('שנמצא בהן פער', { timeout: 20_000 });
  // The whole month (no view): a neighbour to step to.
  await page.goto(`/dashboard/invoices/${inv.id}?from=register${inv.month}`);
  const place = page.getByTestId('invoice-place');
  await expect(place).toBeVisible({ timeout: 20_000 });
  await expect(place).toContainText('מתוך');
  const next = page.getByTestId('invoice-next');
  const prev = page.getByTestId('invoice-prev');
  const forward = await next.isEnabled();
  expect(forward || (await prev.isEnabled()), 'the month holds a neighbour to step to').toBe(true);
  const key = forward ? 'BracketRight' : 'BracketLeft';
  // Typing in a field does not step. No field of the page is open by default (the reading correction and
  // the allocation field draw theirs on demand), so one is put in the data column for the press.
  await page.getByTestId('invoice-lines').evaluate((el) => {
    const input = document.createElement('input');
    input.setAttribute('data-testid', 'typing-probe');
    input.setAttribute('aria-label', 'probe');
    el.prepend(input);
  });
  const field = page.getByTestId('typing-probe');
  await field.focus();
  await page.keyboard.press(key);
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(new RegExp(`/dashboard/invoices/${inv.id}\\?`));
  await expect(field).toHaveValue(key === 'BracketRight' ? ']' : '[');
  await field.evaluate((el) => el.remove());
  // The document's width survives a step and is forgotten on a reload (SPEC §4.1, decision 15).
  const divider = page.getByTestId('invoice-divider');
  await divider.focus();
  await page.keyboard.press('Home');
  await expect(divider).toHaveAttribute('aria-valuenow', '34');
  const railOf = () => page.locator('#rm-app').getAttribute('data-rail');
  const railBefore = await railOf();
  const titleBefore = (await page.getByTestId('cockpit-title').textContent()) ?? '';
  await page.locator('h1').click();
  await page.keyboard.press(key);
  await expect(page).not.toHaveURL(new RegExp(`/dashboard/invoices/${inv.id}\\?`));
  await expect(page).toHaveURL(/from=register/);
  // The step focuses the new invoice's title (another invoice's: the old title held the focus before).
  await expect(page.getByTestId('cockpit-title')).not.toHaveText(titleBefore);
  await expect(page.getByTestId('cockpit-title')).toBeFocused();
  await expect(page.getByTestId('invoice-place')).toBeVisible();
  // Back to the first invoice. The side menu's own "[" yields on this page (pull request 349,
  // lib/hotkeys.ts `yieldsBracket`): one press of "[" steps to the previous invoice and does not move the
  // menu. The document's width came along through both steps (the neighbour may have no file to frame).
  await page.keyboard.press(key === 'BracketRight' ? 'BracketLeft' : 'BracketRight');
  await expect(page).toHaveURL(new RegExp(`/dashboard/invoices/${inv.id}\\?`));
  await expect(page.getByTestId('cockpit-title')).toHaveText(titleBefore);
  await expect(page.getByTestId('cockpit-title')).toBeFocused();
  await expect(page.getByTestId('invoice-divider')).toHaveAttribute('aria-valuenow', '34');
  expect(await railOf()).toBe(railBefore);
  expect((await page.context().cookies()).find((k) => k.name === 'rm_nav_rail')?.value ?? '0').not.toBe('1');
  await page.reload();
  await expect(page.getByTestId('invoice-divider')).toHaveAttribute('aria-valuenow', tenth(Math.min(58, stopOf(await frameWidth(page)))));
  await page.context().close();

  // Single keys switched off: the keys are silent (the buttons still work).
  const quiet = await signedIn(browser, 'owner');
  await quiet.addInitScript(() => window.localStorage.setItem('rm:keys:single', '0'));
  await quiet.goto(`/dashboard/invoices/${inv.id}?from=register${inv.month}`);
  await expect(quiet.getByTestId('invoice-place')).toBeVisible({ timeout: 20_000 });
  await quiet.locator('h1').click();
  await quiet.keyboard.press(key);
  await quiet.waitForTimeout(800);
  await expect(quiet).toHaveURL(new RegExp(`/dashboard/invoices/${inv.id}\\?`));
  await quiet.getByTestId(forward ? 'invoice-next' : 'invoice-prev').click();
  await expect(quiet).not.toHaveURL(new RegExp(`/dashboard/invoices/${inv.id}\\?`));
  await quiet.context().close();

  // From another origin there is no list to walk.
  const other = await signedIn(browser, 'owner');
  await other.goto(`/dashboard/invoices/${inv.id}?from=approvals`);
  await expect(other.getByTestId('cockpit-title')).toBeVisible();
  await expect(other.getByTestId('invoice-place')).toHaveCount(0);
  await expect(other.getByTestId('invoice-next')).toHaveCount(0);
  await other.locator('h1').click();
  await other.keyboard.press('BracketRight');
  await other.waitForTimeout(800);
  await expect(other).toHaveURL(new RegExp(`/dashboard/invoices/${inv.id}\\?`));
  await other.context().close();
});

test('the keys are silent while the whole-screen dialog is open', async ({ browser }) => {
  const inv = own.owner;
  const page = await signedIn(browser, 'owner');
  await page.goto(`/dashboard/invoices/${inv.id}?from=register${inv.month}`);
  await expect(page.getByTestId('invoice-place')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('viewer-full').click();
  await expect(page.getByTestId('doc-dialog')).toHaveAttribute('open', '');
  await page.keyboard.press('BracketRight');
  await page.keyboard.press('BracketLeft');
  await page.waitForTimeout(800);
  await expect(page).toHaveURL(new RegExp(`/dashboard/invoices/${inv.id}\\?`));
  await page.context().close();
});

test('reduced motion: no transition runs', async ({ browser }) => {
  const page = await signedIn(browser, 'owner', 'he', DESK, { reducedMotion: 'reduce' });
  await page.goto(`/dashboard/invoices/${own.owner.id}`);
  const tool = page.getByTestId('viewer-zoom-in');
  await expect(tool).toBeVisible();
  expect(await tool.evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThan(0.001);
  await page.context().close();
});

test('English (1440): the screen speaks English and axe is clean (bookkeeper, no file)', async ({ browser }) => {
  const page = await signedIn(browser, 'bookkeeper', 'en');
  await page.goto(`/dashboard/invoices/${await demoInvoiceWithGapOf('manager')}`);
  await expect(page.getByTestId('cockpit-no-doc')).toHaveText('No file is attached to this invoice.');
  await expect(page.getByRole('heading', { name: 'Payment' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Invoice lines' })).toBeVisible();
  await expect(page.locator('[data-current=true] [data-testid=gap-readonly]')).toHaveText('The decision is with management, and nothing is needed from you.');
  expect(await axe(page)).toEqual([]);
  await page.context().close();
});

test('the receiver and the chef stay out of the page', async ({ browser }) => {
  for (const role of ['receiver', 'chef']) {
    const page = await signedIn(browser, role);
    const res = await page.goto(`/dashboard/invoices/${own.owner.id}`);
    const out = res?.status() === 404 || res?.status() === 403 || !new URL(page.url()).pathname.startsWith(`/dashboard/invoices/${own.owner.id}`);
    expect(out, `${role} reached the invoice screen`).toBe(true);
    await expect(page.getByTestId('cockpit-title')).toHaveCount(0);
    await page.context().close();
  }
});
