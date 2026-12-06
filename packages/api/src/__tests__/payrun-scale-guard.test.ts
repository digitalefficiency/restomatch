import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { createDb, eq, invoices, restaurants, sql, suppliers, testDbUrl, type Database } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';

/**
 * G-09 (round 18 F5) · the pay-run desk (payRun.list), the month and the nav badge read a
 * tenant's whole unpaid history: no per-row subquery may scan every invoice of the tenant.
 * The G-09 group columns (open page question, carrier still payable) once compared jsonb
 * text against every row — 57 ms per unpaid invoice on a 21k tenant, past the statement
 * timeout. Captures the real statements on a 5k-invoice tenant and EXPLAIN ANALYZEs each: a
 * Seq Scan of `invoices` may run once (an outer scan, a hashed SubPlan), never once per row.
 */
const URL = testDbUrl();
const ownerDb = createDb(URL);
const client = postgres(URL, { prepare: false, max: 1 });
const captured: Array<{ query: string; params: unknown[] }> = [];
const probeDb = drizzle(client, {
  logger: { logQuery: (query: string, params: unknown[]) => void captured.push({ query, params }) },
}) as unknown as Database;

let rid = '';
const N = 5_000;

beforeAll(async () => {
  const [r] = await ownerDb
    .insert(restaurants)
    .values({ name: 'G-09 pay-run scale guard', settings: { features: { payRun: true, multiPage: false } } as never })
    .returning({ id: restaurants.id });
  rid = r!.id;
  const [s] = await ownerDb.insert(suppliers).values({ restaurantId: rid, name: 'ספק סקייל', businessId: '515555555' }).returning({ id: suppliers.id });
  await ownerDb.execute(sql`
    insert into invoices (restaurant_id, supplier_id, source, status, invoice_number, invoice_date, created_at, raw_image_url, total_excl_vat, vat_amount, total_incl_vat, ocr_payload)
    select ${rid}::uuid, ${s!.id}::uuid, 'whatsapp', (array['matched','approved','parsed'])[1 + (g % 3)]::invoice_status,
           'S-' || g, now() - (g % 200) * interval '1 day', now() - (g % 200) * interval '1 day', ${rid} || '/scale-' || g || '.jpg', 1000, 180, 1180,
           jsonb_build_object('provider', 'stub', 'raw', '{}'::jsonb)
      from generate_series(1, ${N}) g`);
  // 50 "checked together" groups (carrier + one included page, by id both ways)
  await ownerDb.execute(sql`
    with pairs as (
      select id as carrier, lead(id) over (order by created_at, id) as member, row_number() over (order by created_at, id) as n
        from invoices where restaurant_id = ${rid}::uuid and status = 'matched'
    ), picked as (select * from pairs where n % 20 = 1 and member is not null limit 50),
    m as (update invoices i set ocr_payload = jsonb_set(i.ocr_payload, '{raw,paidWith}', jsonb_build_object('invoiceId', p.carrier::text), true)
            from picked p where i.id = p.member returning p.carrier, i.id)
    update invoices c set ocr_payload = jsonb_set(c.ocr_payload, '{raw,carrierOf}', jsonb_build_array(m.id::text), true)
      from m where c.id = m.carrier`);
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
  'Node Type': string;
  'Relation Name'?: string;
  Alias?: string;
  'Actual Loops'?: number;
  Plans?: PlanNode[];
}

/**
 * Seq Scans of `invoices` run more than once (a per-row tenant scan). A hashed SubPlan scans
 * once (loops = 1) and probes a hash — fine; a correlated one re-scans per outer row.
 */
function repeatedScans(node: PlanNode, out: string[] = []): string[] {
  if (node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'invoices' && (node['Actual Loops'] ?? 1) > 1) {
    out.push(`${node.Alias ?? 'invoices'} ×${node['Actual Loops']}`);
  }
  for (const p of node.Plans ?? []) repeatedScans(p, out);
  return out;
}

describe('G-09 · the pay-run reads never scan the tenant per unpaid invoice', () => {
  it(`payRun.list, payRun.month and nav.badges on a ${N}-invoice tenant: no Seq Scan of invoices repeated per row`, async () => {
    const caller = appRouter.createCaller({ db: probeDb, session: { userId: null, restaurantId: rid, role: 'owner' } } as unknown as AppContext);
    captured.length = 0;
    const list = await caller.payRun.list();
    await caller.payRun.month();
    await caller.nav.badges();
    expect(list.rows.length).toBeGreaterThan(N / 2);
    const selects = captured.filter((c) => /^\s*(select|with)\b/i.test(c.query) && /\binvoices\b/i.test(c.query));
    expect(selects.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const c of selects) {
      const [row] = await client.unsafe(`explain (analyze, format json) ${c.query}`, c.params as never[]);
      const plan = ((row as Record<string, unknown>)['QUERY PLAN'] as Array<{ Plan: PlanNode }>)[0]!.Plan;
      const scans = repeatedScans(plan);
      if (scans.length > 0) bad.push(`${scans.join(',')}: ${c.query.slice(0, 120)}`);
    }
    expect(bad).toEqual([]);
  }, 120_000);
});
