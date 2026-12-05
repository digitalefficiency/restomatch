import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, restaurants, sql, type Database } from '@restomatch/db';
import { addDiscrepancy, as, db, fresh, seedStaffed } from './tasks-fixtures';

/**
 * Review 4 of #384: the desk read in nav.badges runs on the member's tenant transaction. A
 * DB-level error there (statement timeout, cancel, SQL error) must roll back ONLY that read
 * (savepoint): the other badges survive and nav.badges reports failed = ['payRun'] — never a
 * 25P02 "current transaction is aborted" on the next query or a failed commit.
 */
const state = vi.hoisted(() => ({ mode: 'error' as 'error' | 'jit', seenJit: '' }));
vi.mock('../routers/payRun', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routers/payRun')>();
  return {
    ...actual,
    computePayRunPayable: async (handle: Database, ...rest: unknown[]) => {
      if (state.mode === 'error') {
        // A real DB-level error on the very handle the badge read gets.
        await handle.execute(sql`select 1/0`);
      }
      const r = await handle.execute(sql`select current_setting('jit') as jit`);
      const rows = (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows) as Array<{ jit: string }>;
      state.seenJit = rows[0]!.jit;
      return (actual.computePayRunPayable as (...a: unknown[]) => unknown)(handle, ...rest);
    },
  };
});

beforeEach(fresh);
afterAll(fresh);

async function features(rid: string, f: Record<string, boolean>) {
  await db
    .update(restaurants)
    .set({ settings: { features: f } as (typeof restaurants.$inferInsert)['settings'] })
    .where(eq(restaurants.id, rid));
}

describe('nav.badges · the pay-run desk read is a savepoint (review 4 of #384)', () => {
  for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
    it(`${role}: a DB error in the desk read drops only payRun; the other badges survive`, async () => {
      state.mode = 'error';
      const a = await seedStaffed('SP');
      // integrations ON: owner / manager run another query AFTER the desk read (25P02 before the fix).
      await features(a.restaurantId, { payRun: true, integrations: true });
      await addDiscrepancy(a, { severity: 'block', delta: '250.00', role: null });
      // Baseline: the same request with no error in the desk read.
      state.mode = 'jit';
      const base = await as(a, role).nav.badges();
      expect(base.failed).toEqual([]);
      state.mode = 'error';
      const res = await as(a, role).nav.badges();
      expect(res.failed).toEqual(['payRun']);
      expect(res.badges.payRun).toBeUndefined();
      const { payRun: _drop, ...rest } = base.badges;
      expect(res.badges).toEqual(rest);
      if (role !== 'bookkeeper') expect(res.badges.approvals?.count ?? 0).toBeGreaterThan(0);
    });
  }

  it('JIT is off inside the desk read; the connection setting is untouched afterwards', async () => {
    state.mode = 'jit';
    const a = await seedStaffed('JT');
    await features(a.restaurantId, { payRun: true });
    const before = await db.execute(sql`select current_setting('jit') as jit`);
    const prev = ((Array.isArray(before) ? before : (before as { rows: unknown[] }).rows) as Array<{ jit: string }>)[0]!.jit;
    const res = await as(a, 'owner').nav.badges();
    expect(res.failed).toEqual([]);
    expect(state.seenJit).toBe('off');
    // The outer session's setting is untouched (SET LOCAL scope, restored before release).
    const after = await db.execute(sql`select current_setting('jit') as jit`);
    expect(((Array.isArray(after) ? after : (after as { rows: unknown[] }).rows) as Array<{ jit: string }>)[0]!.jit).toBe(prev);
  });
});
