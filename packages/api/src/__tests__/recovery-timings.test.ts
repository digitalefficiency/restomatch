import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, discrepancies, eq, recoveryClaims, testDbUrl } from '@restomatch/db';
import { appRouter } from '../index';
import { timingOf, type ClosedMoments } from '../recovery/timings';
import { addClaim, addSupplier, setSettings } from './au03-helpers';
import { resetDb, seedTenant, type Tenant } from './fixtures';

const DAY = 24 * 3600 * 1000;
const at = (d: number) => d * DAY;
const row = (over: Partial<ClosedMoments> = {}): ClosedMoments => ({ supplierId: 's', found: 0, decided: at(1), letter: at(3), answer: at(8), credited: at(20), ...over });

describe('timingOf (pure)', () => {
  it('the median of each step and of the whole way', () => {
    expect(timingOf([row(), row(), row({ credited: at(22) }), row({ decided: at(2) }), row()])).toEqual({
      closed: 5,
      totalDays: 20,
      steps: { decision: 1, letter: 2, answer: 5, credit: 12 },
    });
  });
  it('fewer than five closed requests: nothing is measured', () => {
    expect(timingOf([row(), row(), row(), row()])).toEqual({ closed: 4, totalDays: null, steps: { decision: null, letter: null, answer: null, credit: null } });
  });
  it('a step only four of them went through is not measured, the rest are', () => {
    const t = timingOf([row(), row(), row(), row(), row({ letter: null, answer: null })]);
    expect(t.totalDays).toBe(20);
    expect(t.steps).toEqual({ decision: 1, letter: null, answer: null, credit: null });
  });
});

describe('recovery.timings', () => {
  const db = createDb(testDbUrl());
  let A: Tenant;
  let B: Tenant;
  const as = (t: Tenant, role = 'owner') =>
    appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as never).recovery;
  const closed = async (t: Tenant, days: number, over: object = {}) => {
    const start = Date.UTC(2026, 10, 1);
    const id = await addClaim(db, t, {
      status: 'credited', amountAgorot: 1000, creditedAgorot: 1000,
      claimedAt: new Date(start + at(1)), letterSentAt: new Date(start + at(2)), acknowledgedAt: new Date(start + at(4)), creditedAt: new Date(start + at(days)),
      ...over,
    });
    const [c] = await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, id));
    await db.update(discrepancies).set({ createdAt: new Date(start) }).where(eq(discrepancies.id, c!.discrepancyId));
  };
  beforeAll(async () => {
    await resetDb(db);
    A = await seedTenant(db, 'TA');
    B = await seedTenant(db, 'TB');
    for (const t of [A, B]) await setSettings(db, t, { features: { all: true } });
  });
  afterAll(() => resetDb(db));

  it('counts this restaurant alone, whole credits only, and each supplier on its own', async () => {
    const other = await addSupplier(db, A, 'ספק אחר');
    for (let i = 0; i < 5; i++) await closed(A, 10);
    await closed(A, 100, { supplierId: other });
    await closed(A, 300, { creditedAgorot: 400 }); // a partial credit is still open
    for (let i = 0; i < 9; i++) await closed(B, 200);
    const out = await as(A).timings();
    expect(out.all).toEqual({ closed: 6, totalDays: 10, steps: { decision: 1, letter: 1, answer: 2, credit: 6 } });
    expect(out.bySupplier.find((s) => s.supplierId === A.supplierId)).toMatchObject({ closed: 5, totalDays: 10 });
    expect(out.bySupplier.find((s) => s.supplierId === other)).toMatchObject({ closed: 1, totalDays: null });
    expect(JSON.stringify(out)).not.toMatch(/agorot|amount/i);
    await expect(as(A, 'receiver').timings()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
