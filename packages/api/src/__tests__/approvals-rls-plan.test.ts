import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import {
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  createDb,
  ensureRlsAppRole,
  restaurants,
  eq,
  sql,
  testDbUrl,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { attachSubscription, resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * G-09 (round 21 I) · the page-question rule's group branch under RLS. As the app role
 * (restomatch_app) a join condition holding a non-leakproof expression (a regex, a cast, jsonb
 * text) can't become an index condition below the RLS barrier — a superuser EXPLAIN shows an
 * index probe and hides it. Here the reads run AS THE APP ROLE and every captured statement is
 * EXPLAIN ANALYZEd as that role with the tenant GUCs set: a scan of `invoices` inside a SubPlan
 * repeated per row (loops > 1) examining more than ~50 rows a loop fails — one per grouped row.
 */
const URL = testDbUrl();
const ownerDb = createDb(URL);
let client: ReturnType<typeof postgres>;
let appDb: Database;
const logged: Array<{ query: string; params: unknown[] }> = [];
let A: Tenant;
const N = 1_500;

beforeAll(async () => {
  await applyCoreTenantRls(URL);
  await applyAuditImmutableRls(URL);
  await applyAuthCredentialTables(URL);
  client = postgres(await ensureRlsAppRole(URL), { prepare: false, max: 1 });
  appDb = drizzle(client, { logger: { logQuery: (query: string, params: unknown[]) => void logged.push({ query, params }) } }) as unknown as Database;
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'RP');
  await attachSubscription(ownerDb, A.restaurantId, { planKey: 'chain', status: 'active' });
  await ownerDb.update(restaurants).set({ settings: { features: { payRun: true } } as never }).where(eq(restaurants.id, A.restaurantId));
  // N invoices; 60 "checked together" groups (carrier + one page, both ways), each carrier with an open owner finding
  await ownerDb.execute(sql`
    insert into invoices (restaurant_id, supplier_id, source, status, invoice_number, invoice_date, raw_image_url, total_excl_vat, vat_amount, total_incl_vat, ocr_payload)
    select ${A.restaurantId}::uuid, ${A.supplierId}::uuid, 'whatsapp', 'matched', 'RP-' || g, now() - (g % 90) * interval '1 day',
           ${A.restaurantId} || '/rp-' || g || '.jpg', 1000, 180, 1180, jsonb_build_object('provider', 'stub', 'raw', '{}'::jsonb)
      from generate_series(1, ${N}) g`);
  await ownerDb.execute(sql`
    with pairs as (
      select id as carrier, lead(id) over (order by invoice_number) as member, row_number() over (order by invoice_number) as n
        from invoices where restaurant_id = ${A.restaurantId}::uuid and invoice_number like 'RP-%'
    ), picked as (select * from pairs where n % 20 = 1 and member is not null limit 60),
    m as (update invoices i set ocr_payload = jsonb_set(i.ocr_payload, '{raw,paidWith}', jsonb_build_object('invoiceId', p.carrier::text), true)
            from picked p where i.id = p.member returning p.carrier, i.id)
    update invoices c set ocr_payload = jsonb_set(c.ocr_payload, '{raw,carrierOf}', jsonb_build_array(m.id::text), true) from m where c.id = m.carrier`);
  await ownerDb.execute(sql`
    with runs as (
      insert into match_runs (restaurant_id, invoice_id, overall_status, total_discrepancy_amount)
      select restaurant_id, id, 'minor', 7 from invoices where restaurant_id = ${A.restaurantId}::uuid and (ocr_payload -> 'raw') ? 'carrierOf'
      returning id, restaurant_id)
    insert into discrepancies (match_run_id, restaurant_id, type, severity, resolution_status, requires_role, delta_amount)
    select id, restaurant_id, 'QTY_SHORT', 'warn', 'open', 'owner', 7 from runs`);
  await ownerDb.execute(sql`analyze invoices`);
}, 120_000);

afterAll(async () => {
  await resetDb(ownerDb);
  await client.end();
});

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  Alias?: string;
  'Parent Relationship'?: string;
  'Actual Loops'?: number;
  'Actual Rows'?: number;
  'Rows Removed by Filter'?: number;
  Plans?: PlanNode[];
}
const SCANS = new Set(['Seq Scan', 'Index Scan', 'Index Only Scan', 'Bitmap Heap Scan']);

/** Scans of invoices inside a SubPlan, repeated per row, examining more than ~50 rows a loop. */
function perRowTenantScans(node: PlanNode, inSub = false, out: string[] = []): string[] {
  const sub = inSub || node['Parent Relationship'] === 'SubPlan';
  const perLoop = (node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0);
  if (sub && SCANS.has(node['Node Type']) && node['Relation Name'] === 'invoices' && (node['Actual Loops'] ?? 1) > 1 && perLoop > 50) {
    out.push(`${node['Node Type']} ${node.Alias} ×${node['Actual Loops']} (${Math.round(perLoop)} rows/loop)`);
  }
  for (const p of node.Plans ?? []) perRowTenantScans(p, sub, out);
  return out;
}

/** EXPLAIN ANALYZE `query` AS THE APP ROLE with the tenant GUCs set (rolled back). */
async function explainAsApp(query: string, params: unknown[]): Promise<PlanNode> {
  let plan: PlanNode | null = null;
  await client
    .begin(async (tx) => {
      await tx`select set_config('app.current_restaurant_id', ${A.restaurantId}, true), set_config('app.current_user_id', ${A.ownerUserId}, true)`;
      const [row] = await tx.unsafe(`explain (analyze, format json) ${query}`, params as never[]);
      plan = ((row as Record<string, unknown>)['QUERY PLAN'] as Array<{ Plan: PlanNode }>)[0]!.Plan;
      throw new Error('rollback');
    })
    .catch((e: Error) => {
      if (e.message !== 'rollback') throw e;
    });
  return plan!;
}

describe('G-09 · the page-question group branch probes by primary key under RLS (app role)', () => {
  const caller = () =>
    appRouter.createCaller({ db: appDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);

  it('approvals.myQueue({ limit: 50 }) over group rows, and decideMany over a batch of group rows: no per-row scan of invoices', async () => {
    logged.length = 0;
    const page = await caller().approvals.myQueue({ limit: 50, types: ['QTY_SHORT'] });
    expect(page.length).toBeGreaterThan(20);
    const myQueueStatements = logged.filter((l) => /\bingest_documents\b/.test(l.query));
    logged.length = 0;
    const ids = page.slice(0, 30).map((r) => r.id);
    await caller().approvals.decideMany({ items: ids.map((discrepancyId) => ({ discrepancyId, expectedStatus: 'open' as const })), decision: 'accepted', clientMutationId: 'rls-plan-many-1' });
    const decideStatements = logged.filter((l) => /\bingest_documents\b/.test(l.query));
    expect(myQueueStatements.length).toBeGreaterThan(0);
    expect(decideStatements.length).toBeGreaterThan(0);
    const bad: string[] = [];
    // the decided rows are committed: replay the batch's guard against still-open rows of the same groups
    for (const s of [...myQueueStatements, ...decideStatements]) {
      const scans = perRowTenantScans(await explainAsApp(s.query, s.params));
      if (scans.length > 0) bad.push(`${scans.join(', ')}: ${s.query.slice(0, 90)}`);
    }
    expect(bad).toEqual([]);
  }, 120_000);
});
