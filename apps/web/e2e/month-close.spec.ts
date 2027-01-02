import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { DEMO_RESTAURANT_NAME, E2E_DATABASE_URL, OWNER_STATE } from './env';
import { collectPageErrors, e2eSql } from './helpers';
import { he } from '../lib/i18n/messages/reports/he';

/**
 * A closed month keeps its numbers. The month before last is closed by the job itself, then one change is
 * recorded beside it: the report shows the number of the closing, the change under it with its sign and never
 * in red, and the month-close page says the same about the month. An open month says when it will close.
 */
test.use({ storageState: OWNER_STATE });

const monthOf = (back: number) => {
  const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(new Date());
  const [y, m] = now.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 7);
};
const CLOSED = monthOf(2);
const LAST = monthOf(1);
const OPEN = monthOf(0);
const WAITED = 'E2E-WAITED';
const day = (iso: string) => iso.split('-').reverse().join('.');

const wipe = async () => {
  const sql = e2eSql();
  try {
    await sql`delete from leak_month_corrections where restaurant_id = (select id from restaurants where name = ${DEMO_RESTAURANT_NAME})`;
    await sql`delete from leak_month_snapshots where restaurant_id = (select id from restaurants where name = ${DEMO_RESTAURANT_NAME})`;
    await sql`delete from invoices where invoice_number = ${WAITED}`;
  } finally {
    await sql.end();
  }
};

/** The job itself, as if it ran at `at`. */
const closeMonths = (restaurantId: string, at: string) =>
  execFileSync(
    'pnpm',
    ['--filter', '@restomatch/worker', 'exec', 'tsx', '-e',
      `import { createDb } from '@restomatch/db';
       import { closeRestaurantMonths } from './src/jobs/leakMonthClose';
       closeRestaurantMonths(createDb(process.env.E2E_DATABASE_URL), '${restaurantId}', new Date('${at}')).then(
         (res) => process.exit(res.failed.length ? 1 : 0), (e) => { console.error(e); process.exit(1); });`],
    { env: { ...process.env, E2E_DATABASE_URL, DATABASE_URL: E2E_DATABASE_URL }, stdio: 'pipe' },
  );

test.beforeAll(async () => {
  await wipe();
  const sql = e2eSql();
  try {
    const [r] = await sql`select id from restaurants where name = ${DEMO_RESTAURANT_NAME}`;
    // One more invoice waits for its order when the last month closes, and is gone afterwards.
    await sql`insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, source, status, total_excl_vat, vat_amount, total_incl_vat, created_at)
      select ${r!.id}, s.id, ${WAITED}, ${`${LAST}-12T09:00:00Z`}::timestamptz, 'manual', 'parsed', 100, 18, 118, ${`${LAST}-12T09:00:00Z`}::timestamptz
      from suppliers s where s.restaurant_id = ${r!.id} limit 1`;
    await sql`update restaurants set settings = jsonb_set(
      case jsonb_typeof(settings) when 'object' then settings when 'string' then (settings #>> '{}')::jsonb else '{}'::jsonb end,
      '{features,monthlyReport}', 'true'::jsonb, true) where id = ${r!.id}`;
    // 12:00 UTC on each month's own closing day: nothing later is closed.
    closeMonths(r!.id, `${LAST}-10T12:00:00Z`);
    closeMonths(r!.id, `${OPEN}-10T12:00:00Z`);
    await sql`delete from invoices where invoice_number = ${WAITED}`;
    await sql`
      insert into leak_month_corrections (restaurant_id, snapshot_id, delta_agorot, reason, entity_type, entity_id, created_at)
      select s.restaurant_id, s.id, 2800, 'late_invoice', 'invoice', (jsonb_object_keys(s.payload->'invoices'))::uuid, now()
      from leak_month_snapshots s where s.restaurant_id = ${r!.id} and s.month = ${`${CLOSED}-01`}::date limit 1`;
  } finally {
    await sql.end();
  }
});
test.afterAll(wipe);

test.beforeEach(async ({ page }) => {
  const url = test.info().project.use.baseURL ?? 'http://localhost:3100';
  await page.context().addCookies([
    { name: 'rm_locale', value: 'he', url },
    { name: 'rm_cookie_consent', value: 'necessary', url },
  ]);
});

test('a closed month: the number, its day, and what changed since beside it', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.goto(`/dashboard/reports/monthly?month=${CLOSED}`);
  const words = he.status.closed.replace('{date}', day(`${LAST}-10`));
  await expect(page.getByTestId('report-status')).toContainText(words);
  const number = Number(await page.getByTestId('report-number').getAttribute('data-agorot'));
  const sql = e2eSql();
  const [snap] = await sql`select s.leak_agorot from leak_month_snapshots s join restaurants r on r.id = s.restaurant_id
    where r.name = ${DEMO_RESTAURANT_NAME} and s.month = ${`${CLOSED}-01`}::date`.finally(() => sql.end());
  expect(number).toBe(Number(snap!.leak_agorot));

  const row = page.getByTestId('report-correction');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(he.corrections.late_invoice);
  await expect(row).toContainText('+28.00');
  await expect(page.getByTestId('report-corrections-total')).toHaveAttribute('data-agorot', '2800');
  const [r, g, b] = (await row.locator('bdi').first().evaluate((el) => getComputedStyle(el).color)).match(/\d+/g)!.map(Number) as [number, number, number];
  expect(r - Math.max(g, b), 'a correction is never red').toBeLessThan(40);

  await page.goto(`/dashboard/close?month=${CLOSED}`);
  await expect(page.getByTestId('close-gaps-status')).toHaveText(words);
  expect(errors).toEqual([]);
});

test('a closed month does not say that invoices wait: its counts are the closing’s', async ({ page }) => {
  const sql = e2eSql();
  const [snap] = await sql`select (s.payload #>> '{report,hero,pendingLinkCount}')::int as waited from leak_month_snapshots s
    join restaurants r on r.id = s.restaurant_id where r.name = ${DEMO_RESTAURANT_NAME} and s.month = ${`${LAST}-01`}::date`.finally(() => sql.end());
  expect(snap!.waited).toBeGreaterThan(0);

  await page.goto('/dashboard/leaks/report?p=last_month');
  await expect(page.getByTestId('report-freshness')).toContainText(day(`${OPEN}-10`));
  await expect(page.getByTestId('report-pending-link')).toHaveCount(0);
  await page.goto('/dashboard/leaks/proof?p=last_month');
  await expect(page.getByTestId('closed-month-note')).toBeVisible();
  await expect(page.getByTestId('proof-pending')).toHaveCount(0);
});

test('an open month says when it closes, the same on both pages', async ({ page }) => {
  const words = he.status.open.replace('{date}', day(`${monthOf(-1)}-10`));
  await page.goto(`/dashboard/reports/monthly?month=${OPEN}`);
  await expect(page.getByTestId('report-status')).toContainText(words);
  await expect(page.getByTestId('report-corrections')).toHaveCount(0);
  await page.goto(`/dashboard/close?month=${OPEN}`);
  await expect(page.getByTestId('close-gaps-status')).toHaveText(words);
});
