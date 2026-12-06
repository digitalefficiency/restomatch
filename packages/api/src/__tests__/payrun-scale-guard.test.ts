import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { createDb, eq, ingestChannels, ingestDocuments, ingestMessages, inArray, invoices, restaurants, sql, suppliers, testDbUrl, type Database } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';

/**
 * G-09 (round 18 F5) · the pay-run desk (payRun.list), the month and the nav badge read a
 * tenant's whole unpaid history: no per-row subquery may scan every invoice of the tenant.
 * The G-09 group columns (open page question, carrier still payable) once compared jsonb
 * text against every row — 57 ms per unpaid invoice on a 21k tenant, past the statement
 * timeout. Captures the real statements on a 5k-invoice tenant and EXPLAIN ANALYZEs each.
 *
 * Round 19 (D) / round 20: realistic data — one ingest_documents row per invoice (every WhatsApp /
 * e-mail invoice has one), ~500 open page_not_merged questions and a 20k-invoice filler tenant — no
 * parallel workers (a parallel outer scan reports loops = workers), and ANY scan node of
 * `invoices` or `ingest_documents` (seq, index, index-only, bitmap) that repeats per row while
 * examining more than ~50 rows a loop fails (a repeated Seq Scan fails at any size): the
 * page-one question once re-scanned the tenant's document rows per invoice (O(N²): ~120 s on a
 * 20k tenant). This catches the PER-ROW scan (round 19 fix 1). The page-one heads set's own join
 * (round 20 F: each page's invoice by primary key) flips to a whole-table scan only inside the
 * planner's 1% cost fuzz — no data-driven bound catches it reliably — so it is pinned by a
 * deterministic plan-shape check below (nested loops off). The group LATERAL (round 19 fix 2)
 * costs ~1.3× on one statement when reverted and is not pinned here.
 */
const URL = testDbUrl();
const ownerDb = createDb(URL);
const client = postgres(URL, { prepare: false, max: 1 });
const captured: Array<{ query: string; params: unknown[] }> = [];
const probeDb = drizzle(client, {
  logger: { logQuery: (query: string, params: unknown[]) => void captured.push({ query, params }) },
}) as unknown as Database;

let rid = '';
let filler = '';
const N = 5_000;
const FILLER = 20_000;

/** One ingest_documents row per invoice of `restaurantId` (a channel + one message carry them). */
async function documentsFor(restaurantId: string) {
  const [ch] = await ownerDb
    .insert(ingestChannels)
    .values({ restaurantId, kind: 'whatsapp', tokenHash: `scale-${restaurantId}`, tokenHint: 'wa' })
    .returning({ id: ingestChannels.id });
  const [m] = await ownerDb
    .insert(ingestMessages)
    .values({ restaurantId, channelId: ch!.id, kind: 'whatsapp', provider: 'stub', providerMessageId: `scale-${restaurantId}`, sender: '9725', senderAllowed: true, status: 'accepted' })
    .returning({ id: ingestMessages.id });
  await ownerDb.execute(sql`
    insert into ingest_documents (restaurant_id, message_id, status, invoice_id, storage_path, mime_type)
    select restaurant_id, ${m!.id}::uuid, 'registered', id, restaurant_id || '/doc-' || id || '.jpg', 'image/jpeg'
      from invoices where restaurant_id = ${restaurantId}::uuid`);
}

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
  // a filler tenant: the per-row scans this guards against grow with the TABLE, not the tenant
  const [f] = await ownerDb.insert(restaurants).values({ name: 'G-09 pay-run scale filler' }).returning({ id: restaurants.id });
  filler = f!.id;
  await ownerDb.execute(sql`
    insert into invoices (restaurant_id, source, status, invoice_number, invoice_date, raw_image_url, total_excl_vat, vat_amount, total_incl_vat, ocr_payload)
    select ${filler}::uuid, 'whatsapp', 'matched', 'F-' || g, now() - (g % 300) * interval '1 day', ${filler} || '/fill-' || g || '.jpg', 100, 18, 118,
           jsonb_build_object('provider', 'stub', 'raw', '{}'::jsonb)
      from generate_series(1, ${FILLER}) g`);
  await documentsFor(rid);
  await documentsFor(filler);
  // ~500 open page_not_merged questions naming the invoice before them as page 1 (round 20:
  // the page-one heads set must stay O(open questions), never O(invoices × open questions))
  await ownerDb.execute(sql`
    with p as (select id, lag(id) over (order by created_at, id) as head, row_number() over (order by created_at, id) as n
                 from invoices where restaurant_id = ${rid}::uuid and status = 'parsed'),
    picked as (select * from p where n % 3 = 1 and head is not null limit 500),
    u as (update invoices i set ocr_payload = jsonb_set(i.ocr_payload, '{raw,pageOf}', jsonb_build_object('invoiceId', picked.head::text, 'invoiceIds', jsonb_build_array(picked.head::text)), true)
            from picked where i.id = picked.id returning i.id)
    update ingest_documents d set error = 'page_not_merged' from u where d.invoice_id = u.id`);
  await ownerDb.execute(sql`analyze invoices`);
  await ownerDb.execute(sql`analyze ingest_documents`);
}, 180_000);

afterAll(async () => {
  const ids = [rid, filler].filter(Boolean);
  if (ids.length > 0) {
    await ownerDb.delete(ingestDocuments).where(inArray(ingestDocuments.restaurantId, ids));
    await ownerDb.delete(ingestMessages).where(inArray(ingestMessages.restaurantId, ids));
    await ownerDb.delete(ingestChannels).where(inArray(ingestChannels.restaurantId, ids));
    await ownerDb.delete(invoices).where(inArray(invoices.restaurantId, ids));
    await ownerDb.delete(restaurants).where(inArray(restaurants.id, ids));
  }
  await client.end();
});

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  Alias?: string;
  'Actual Loops'?: number;
  'Actual Rows'?: number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  Plans?: PlanNode[];
}

const SCANS = new Set(['Seq Scan', 'Index Scan', 'Index Only Scan', 'Bitmap Heap Scan']);
const GUARDED = new Set(['invoices', 'ingest_documents']);

/**
 * Scans of `invoices` / `ingest_documents` repeated per row (loops > 1) that examine more than
 * ~50 rows a loop (EXPLAIN's per-loop averages: rows returned + rows removed). A primary-key
 * probe examines one; a hashed SubPlan scans once (loops = 1); a correlated scan does neither.
 */
function repeatedScans(node: PlanNode, out: string[] = []): string[] {
  const perLoop = (node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Index Recheck'] ?? 0);
  const repeated = (node['Actual Loops'] ?? 1) > 1;
  // round 20 (H3): a Seq Scan of a guarded table repeated at all is a per-row tenant scan; an
  // index / bitmap scan repeated is fine while it examines a handful of rows a loop
  const tooMuch = node['Node Type'] === 'Seq Scan' || perLoop > 50;
  if (SCANS.has(node['Node Type']) && GUARDED.has(node['Relation Name'] ?? '') && repeated && tooMuch) {
    out.push(`${node['Node Type']} ${node.Alias ?? node['Relation Name']} ×${node['Actual Loops']} (${Math.round(perLoop)} rows/loop)`);
  }
  for (const p of node.Plans ?? []) repeatedScans(p, out);
  return out;
}

describe('G-09 · the pay-run reads never scan the tenant per unpaid invoice', () => {
  it(`payRun.list, payRun.month and nav.badges on a ${N}-invoice tenant: no scan of invoices / ingest_documents repeated per row`, async () => {
    const caller = appRouter.createCaller({ db: probeDb, session: { userId: null, restaurantId: rid, role: 'owner' } } as unknown as AppContext);
    captured.length = 0;
    const list = await caller.payRun.list();
    await caller.payRun.month();
    await caller.nav.badges();
    expect(list.rows.length).toBeGreaterThan(N / 2);
    const selects = captured.filter((c) => /^\s*(select|with)\b/i.test(c.query) && /\binvoices\b/i.test(c.query));
    expect(selects.length).toBeGreaterThan(0);
    const bad: string[] = [];
    await client.unsafe('set max_parallel_workers_per_gather = 0');
    for (const c of selects) {
      const [row] = await client.unsafe(`explain (analyze, format json) ${c.query}`, c.params as never[]);
      const plan = ((row as Record<string, unknown>)['QUERY PLAN'] as Array<{ Plan: PlanNode }>)[0]!.Plan;
      const scans = repeatedScans(plan);
      if (scans.length > 0) bad.push(`${scans.join(',')}: ${c.query.slice(0, 120)}`);
    }
    expect(bad).toEqual([]);

    // round 21 (III.2): fix F's plan shape, deterministically — with nested loops off a JOIN to
    // invoices qi becomes a hash/merge join over the whole table; the LATERAL … OFFSET 0 keeps
    // it an index probe of the page's own invoice whatever the costs say
    const shapes: string[] = [];
    await client.unsafe('set enable_nestloop = off');
    try {
      for (const c of selects.filter((x) => /pageOf/.test(x.query))) {
        const [row] = await client.unsafe(`explain (format json) ${c.query}`, c.params as never[]);
        const walk = (node: PlanNode & { 'Index Cond'?: string }): void => {
          if (node['Relation Name'] === 'invoices' && /^qi/.test(node.Alias ?? '') && !(node['Node Type'] === 'Index Scan' && /\binvoice_id\b/.test(node['Index Cond'] ?? ''))) {
            shapes.push(`${node['Node Type']} ${node.Alias}: ${c.query.slice(0, 80)}`);
          }
          for (const p of node.Plans ?? []) walk(p);
        };
        walk(((row as Record<string, unknown>)['QUERY PLAN'] as Array<{ Plan: PlanNode }>)[0]!.Plan);
      }
    } finally {
      await client.unsafe('reset enable_nestloop');
    }
    expect(shapes).toEqual([]);
  }, 300_000);
});
