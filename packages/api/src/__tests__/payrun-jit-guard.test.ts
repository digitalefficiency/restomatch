import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  billingAccounts,
  createDb,
  ensureRlsAppRole,
  eq,
  memberships,
  restaurants,
  sql,
  testDbUrl,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { withJitOff } from '../payRun/jit';
import { attachSubscription, resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * Review 4 of #390: the pay-run reads behind nav.badges and the chain strip run with JIT off
 * (withJitOff), and the setting never outlives the read — not for the rest of the request's
 * transaction, not on the connection afterwards. Runs on the RLS app role (`restomatch_app`)
 * with a ONE-connection pool, so every read below is provably the same backend (pid checked).
 */
type Probe = { jit: string; pid: number };
const seen = vi.hoisted(() => ({ inRead: [] as Array<{ jit: string; pid: number }>, afterRead: [] as Array<{ jit: string; pid: number }> }));
async function probeOf(db: Database): Promise<Probe> {
  const { sql: q } = await import('@restomatch/db');
  const r = await db.execute(q`select current_setting('jit') as jit, pg_backend_pid() as pid`);
  const row = (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows)[0] as { jit: string; pid: number | string };
  return { jit: row.jit, pid: Number(row.pid) };
}
vi.mock('../routers/payRun', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routers/payRun')>();
  const wrap =
    <F extends (...a: never[]) => Promise<unknown>>(f: F) =>
    async (...a: Parameters<F>) => {
      seen.inRead.push(await probeOf(a[0] as never));
      return f(...a);
    };
  return { ...actual, computePayRunPayable: wrap(actual.computePayRunPayable), computePayRunMonth: wrap(actual.computePayRunMonth) };
});
// nav.badges reads the link queue AFTER the desk read, on the same outer transaction.
vi.mock('../catalog/linkQueueLoad', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../catalog/linkQueueLoad')>();
  return {
    ...actual,
    loadLinkQueueCandidates: async (...a: Parameters<typeof actual.loadLinkQueueCandidates>) => {
      seen.afterRead.push(await probeOf(a[0] as never));
      return actual.loadLinkQueueCandidates(...a);
    },
  };
});

const URL = testDbUrl();
const ownerDb = createDb(URL);
let appDb: Database;
let A: Tenant;
let A2: Tenant;

function caller(t: Tenant, role: Session['role'] = 'owner') {
  const ctx: AppContext = { db: appDb, session: { userId: A.ownerUserId, restaurantId: t.restaurantId, role } };
  return appRouter.createCaller(ctx);
}
async function setSessionJit(v: 'on' | 'off') {
  await appDb.execute(sql.raw(`SET jit = ${v}`)); // session level, on the pool's only connection
}

beforeAll(async () => {
  await applyCoreTenantRls(URL);
  await applyAuditImmutableRls(URL);
  await applyAuthCredentialTables(URL);
  const prevMax = process.env.DB_POOL_MAX;
  process.env.DB_POOL_MAX = '1';
  appDb = createDb(await ensureRlsAppRole(URL));
  if (prevMax === undefined) delete process.env.DB_POOL_MAX;
  else process.env.DB_POOL_MAX = prevMax;
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'JA');
  A2 = await seedTenant(ownerDb, 'JA2');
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
});
beforeEach(() => {
  seen.inRead.length = 0;
  seen.afterRead.length = 0;
});
afterAll(async () => {
  await resetDb(ownerDb);
});

describe('withJitOff: JIT off for the pay-run read only (app role, one connection)', () => {
  for (const session of ['on', 'off'] as const) {
    it(`helper · session jit=${session}: off inside; the same transaction and the connection see ${session} after`, async () => {
      await setSessionJit(session);
      const base = await probeOf(appDb);
      const { inside, after } = await appDb.transaction(async (raw) => {
        const tx = raw as unknown as Database;
        const inside = await withJitOff(tx, (t) => probeOf(t));
        return { inside, after: await probeOf(tx) };
      });
      expect(inside).toEqual({ jit: 'off', pid: base.pid });
      expect(after).toEqual({ jit: session, pid: base.pid });
      expect(await probeOf(appDb)).toEqual({ jit: session, pid: base.pid });
    });

    it(`nav.badges · session jit=${session}: the desk read runs with jit off; the next query in the request and the connection after it see ${session}`, async () => {
      await setSessionJit(session);
      const base = await probeOf(appDb);
      const res = await caller(A).nav.badges();
      expect(res.failed).toEqual([]);
      expect(seen.inRead).toEqual([{ jit: 'off', pid: base.pid }]);
      expect(seen.afterRead).toEqual([{ jit: session, pid: base.pid }]);
      expect(await probeOf(appDb)).toEqual({ jit: session, pid: base.pid });
    });

    for (const monthOffset of ['all', 0] as const) {
      it(`chain strip (${monthOffset}) · session jit=${session}: every branch read runs with jit off; the connection after it sees ${session}`, async () => {
        await setSessionJit(session);
        const base = await probeOf(appDb);
        const r = await caller(A).chain.byBranch({ kind: 'payRun', monthOffset });
        expect(r.rows.map((x) => x.status)).toEqual(['ok', 'ok']);
        expect(seen.inRead).toEqual([{ jit: 'off', pid: base.pid }, { jit: 'off', pid: base.pid }]);
        expect(await probeOf(appDb)).toEqual({ jit: session, pid: base.pid });
      });
    }
  }
});
