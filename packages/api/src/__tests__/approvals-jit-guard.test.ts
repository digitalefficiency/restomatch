import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import {
  billingAccounts,
  memberships,
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  createDb,
  discrepancies,
  ensureRlsAppRole,
  eq,
  restaurants,
  sql,
  testDbUrl,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { attachSubscription, resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * G-09 (round 20 E/H1) · every statement built from the page-question rule (openPageQuestionSql —
 * it reads ingest_documents) prices past jit_above_cost on a real tenant, so each read that runs
 * one does it under withJitOff (payRun/jit.ts): approvals.myQueue, queueSummary (its held count),
 * approve / decideMany (the decision guard), payRun.month and payRun.list. Across the module
 * boundary: withJitOff is wrapped to count how deep a read is inside it, and every statement is
 * logged with that depth — a page-question statement logged outside withJitOff fails its case
 * (removing any one wrapper fails exactly that case). The session's jit comes back after each read.
 */
const depth = vi.hoisted(() => ({ n: 0 }));
vi.mock('../payRun/jit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../payRun/jit')>();
  return {
    ...actual,
    withJitOff: async <T,>(db: Database, fn: (tx: Database) => Promise<T>): Promise<T> => {
      depth.n += 1;
      try {
        return await actual.withJitOff(db, fn);
      } finally {
        depth.n -= 1;
      }
    },
  };
});

const URL = testDbUrl();
const ownerDb = createDb(URL);
let client: ReturnType<typeof postgres>;
let appDb: Database;
const logged: Array<{ query: string; inside: boolean }> = [];
let A: Tenant;
let A2: Tenant;
let extra: string[] = [];

function caller() {
  const ctx: AppContext = { db: appDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } };
  return appRouter.createCaller(ctx);
}
/** The page-question statements of the last read (they read ingest_documents). */
const PAGE_QUESTION = /\bingest_documents\b/;
/** The hero's statements (round 21 II: the leak hero's `included` column). */
const HERO = /\bAS included\b/i;

beforeAll(async () => {
  await applyCoreTenantRls(URL);
  await applyAuditImmutableRls(URL);
  await applyAuthCredentialTables(URL);
  // the RLS app role, ONE connection, with every statement logged and the withJitOff depth noted
  client = postgres(await ensureRlsAppRole(URL), { prepare: false, max: 1 });
  appDb = drizzle(client, { logger: { logQuery: (query: string) => void logged.push({ query, inside: depth.n > 0 }) } }) as unknown as Database;
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'JG');
  A2 = await seedTenant(ownerDb, 'JG2');
  // a chain of two branches (chain.byBranch / chain.matrix), payRun on in both
  const acct = await attachSubscription(ownerDb, A.restaurantId, { planKey: 'chain', status: 'active' });
  await ownerDb.update(billingAccounts).set({ ownerUserId: A.ownerUserId }).where(eq(billingAccounts.id, acct));
  await ownerDb.update(restaurants).set({ billingAccountId: acct }).where(eq(restaurants.id, A2.restaurantId));
  await ownerDb.insert(memberships).values({ userId: A.ownerUserId, restaurantId: A2.restaurantId, role: 'owner' });
  for (const t of [A, A2]) {
    await ownerDb
      .update(restaurants)
      .set({ settings: { features: { payRun: true } } as (typeof restaurants.$inferInsert)['settings'] })
      .where(eq(restaurants.id, t.restaurantId));
  }
  // three more open findings on the tenant's run, for approve, reject and decideMany
  const rows = await ownerDb
    .insert(discrepancies)
    .values([0, 1, 2].map(() => ({ matchRunId: A.matchRunId, restaurantId: A.restaurantId, type: 'PRICE_HIGHER' as const, severity: 'warn' as const, requiresRole: 'owner' as const, deltaAmount: '5.00' })))
    .returning({ id: discrepancies.id });
  extra = rows.map((r) => r.id);
});
beforeEach(() => {
  logged.length = 0;
});
afterAll(async () => {
  await resetDb(ownerDb);
  await client.end();
});

async function sessionJit(): Promise<string> {
  const [r] = await client<Array<{ jit: string }>>`select current_setting('jit') as jit`;
  return r!.jit;
}

describe('G-09 · page-question and hero statements run with JIT off (withJitOff), the session jit restored', () => {
  const cases: Array<[string, () => Promise<unknown>, RegExp]> = [
    ['approvals.myQueue', () => caller().approvals.myQueue({}), PAGE_QUESTION],
    ['approvals.queueSummary', () => caller().approvals.queueSummary({}), PAGE_QUESTION],
    ['approvals.decideMany', () => caller().approvals.decideMany({ items: [{ discrepancyId: extra[1]!, expectedStatus: 'open' }], decision: 'accepted', clientMutationId: 'jit-guard-many-1' }), PAGE_QUESTION],
    ['approvals.approve', () => caller().approvals.approve({ discrepancyId: extra[0]!, expectedStatus: 'open' }), PAGE_QUESTION],
    ['approvals.reject', () => caller().approvals.reject({ discrepancyId: extra[2]!, reason: 'x', expectedStatus: 'open' }), PAGE_QUESTION],
    ['payRun.month', () => caller().payRun.month(), PAGE_QUESTION],
    ['payRun.list', () => caller().payRun.list(), PAGE_QUESTION],
    ['nav.badges', () => caller().nav.badges(), PAGE_QUESTION],
    ['chain.byBranch(approvals)', () => caller().chain.byBranch({ kind: 'approvals' }), PAGE_QUESTION],
    ['chain.byBranch(payRun)', () => caller().chain.byBranch({ kind: 'payRun' }), PAGE_QUESTION],
    ['chain.matrix', () => caller().chain.matrix(), HERO],
    ['owner.leakHero', () => caller().owner.leakHero(), HERO],
  ];
  for (const [label, read, marker] of cases) {
    it(`${label}: every page-question / hero statement inside withJitOff`, async () => {
      const before = await sessionJit();
      logged.length = 0;
      await read();
      const statements = logged.filter((l) => marker.test(l.query));
      expect(statements.length, `${label} ran a page-question statement`).toBeGreaterThan(0);
      expect(statements.filter((s) => !s.inside).map((s) => s.query.slice(0, 100)), label).toEqual([]);
      expect(await sessionJit()).toBe(before);
    });
  }
});
