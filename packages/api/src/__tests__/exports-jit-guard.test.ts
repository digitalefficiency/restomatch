import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { createDb, eq, invoices, restaurants, sql, suppliers, testDbUrl, type Database } from '@restomatch/db';
import { fetchInvoices } from '../routers/exports';
import { computeExportPreview } from '../exports/preview';

/**
 * G-09 (round 17 #2) · every statement an accounting export runs stays under jit_above_cost on
 * a tenant of ≥15k invoices — a per-row SubPlan (a correlated subquery the planner can't turn
 * into a join) priced each one past the threshold, and JIT compile cost 11–63 ms (up to
 * ≈1.3 s) on every export. Captures the real statements (drizzle's logger) and EXPLAINs each.
 */
const URL = testDbUrl();
const ownerDb = createDb(URL);
const client = postgres(URL, { prepare: false, max: 1 });
const captured: Array<{ query: string; params: unknown[] }> = [];
const probeDb = drizzle(client, {
  logger: { logQuery: (query: string, params: unknown[]) => void captured.push({ query, params }) },
}) as unknown as Database;

let rid = '';
const N = 16_000;

beforeAll(async () => {
  const [r] = await ownerDb.insert(restaurants).values({ name: 'G-09 export JIT guard', settings: { features: { multiPage: false } } as never }).returning({ id: restaurants.id });
  rid = r!.id;
  const [s] = await ownerDb.insert(suppliers).values({ restaurantId: rid, name: 'ספק JIT', businessId: '515555555' }).returning({ id: suppliers.id });
  // N invoices over a year (1 in 20 undated), the export's statuses mixed in
  await ownerDb.execute(sql`
    insert into invoices (restaurant_id, supplier_id, source, status, invoice_number, invoice_date, created_at, raw_image_url, total_excl_vat, vat_amount, total_incl_vat, ocr_payload)
    select ${rid}::uuid, ${s!.id}::uuid, 'whatsapp',
           (array['matched','matched','matched','approved','paid','parsed'])[1 + (g % 6)]::invoice_status,
           'J-' || g, case when g % 20 = 0 then null else ts end, ts, ${rid} || '/jit-' || g || '.jpg', 1000, 180, 1180,
           jsonb_build_object('provider', 'stub', 'raw', '{}'::jsonb)
      from (select g, timestamptz '2025-12-01 08:00+00' + (g % 365) * interval '1 day' as ts from generate_series(1, ${N}) g) x`);
  // 100 "checked together" groups (carrier + one included page), a third of the carriers undated
  await ownerDb.execute(sql`
    with pairs as (
      select id as carrier, lead(id) over (order by created_at, id) as member, row_number() over (order by created_at, id) as n
        from invoices where restaurant_id = ${rid}::uuid and status = 'matched'
    ), picked as (select * from pairs where n % 50 = 1 and member is not null limit 100)
    update invoices i set ocr_payload = jsonb_set(i.ocr_payload, '{raw,paidWith}', jsonb_build_object('invoiceId', p.carrier::text), true)
      from picked p where i.id = p.member`);
  await ownerDb.execute(sql`
    with g as (
      select (ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId')::uuid as carrier, jsonb_agg(id::text) as ids
        from invoices where restaurant_id = ${rid}::uuid and (ocr_payload -> 'raw') ? 'paidWith'
       group by 1)
    update invoices c set ocr_payload = jsonb_set(c.ocr_payload, '{raw,carrierOf}', g.ids, true),
                          invoice_date = case when hashtext(c.id::text) % 3 = 0 then null else c.invoice_date end
      from g where c.id = g.carrier and c.restaurant_id = ${rid}::uuid`);
  await ownerDb.execute(sql`analyze invoices`);
}, 120_000);

afterAll(async () => {
  if (rid) {
    await ownerDb.delete(invoices).where(eq(invoices.restaurantId, rid));
    await ownerDb.delete(restaurants).where(eq(restaurants.id, rid));
  }
  await client.end();
});

interface PlanNode {
  'Total Cost': number;
}

describe('G-09 · the accounting export never crosses the JIT threshold', () => {
  it(`fetchInvoices and the export preview: every statement plans below jit_above_cost on a ${N}-invoice tenant`, async () => {
    const [setting] = await client<Array<{ jit_above_cost: string }>>`select current_setting('jit_above_cost') as jit_above_cost`;
    const threshold = setting!.jit_above_cost;
    captured.length = 0;
    const month = await fetchInvoices(probeDb, rid, '2026-06-01', '2026-06-30');
    const year = await fetchInvoices(probeDb, rid, '2025-12-01', '2026-11-30');
    await computeExportPreview(probeDb, rid, '2026-06-01', '2026-06-30');
    expect(month.rows.length).toBeGreaterThan(0);
    expect(year.rows.length).toBeGreaterThan(month.rows.length);
    const selects = captured.filter((c) => /^\s*(select|with)\b/i.test(c.query));
    expect(selects.length).toBeGreaterThan(5);
    const over: string[] = [];
    for (const c of selects) {
      const [row] = await client.unsafe(`explain (format json) ${c.query}`, c.params as never[]);
      const plan = ((row as Record<string, unknown>)['QUERY PLAN'] as Array<{ Plan: PlanNode; JIT?: unknown }>)[0]!;
      if (plan.Plan['Total Cost'] >= Number(threshold) || plan.JIT) over.push(`${Math.round(plan.Plan['Total Cost'])} ≥ ${threshold}: ${c.query.slice(0, 160)}`);
    }
    expect(over).toEqual([]);
  }, 120_000);
});
