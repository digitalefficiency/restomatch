import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { UserRole } from '@restomatch/db';
import { WHOSE_KEYS } from '../tasks/sources';
import { addDiscrepancy, as, fresh, seedStaffed, type Staffed } from './tasks-fixtures';

beforeEach(fresh);
afterAll(fresh);

/** With whom the decision row's gaps are, as the task says it: `{ whoseMine: 2, … }`; null without the row. */
async function whose(t: Staffed, role: UserRole) {
  const { tasks } = await as(t, role).tasks.mine();
  const d = tasks.find((x) => x.type === 'decision');
  if (!d) return null;
  const keys = Object.values(WHOSE_KEYS) as string[];
  return { count: d.count, ...Object.fromEntries(Object.entries(d.detail ?? {}).filter(([k]) => keys.includes(k))) };
}

/** The same from the approvals screen's own groups. */
async function groups(t: Staffed, role: UserRole) {
  const s = await as(t, role).approvals.queueSummary();
  const act = s.byRouting.filter((g) => g.actCount > 0);
  return { count: s.count, ...Object.fromEntries(act.map((g) => [WHOSE_KEYS[g.mine ? 'mine' : g.role], g.actCount])) };
}

describe('the decision row says with whom its gaps are (UI-13)', () => {
  it('as the approvals screen groups them, for each finance role; another restaurant’s gaps never count', async () => {
    const a = await seedStaffed('A');
    const b = await seedStaffed('B');
    // The seed has one open gap of its own, with the manager.
    expect(await whose(a, 'owner')).toEqual({ count: 1, whoseManager: 1 });
    expect(await whose(a, 'manager')).toEqual({ count: 1, whoseMine: 1 });
    await addDiscrepancy(a, { role: 'owner', severity: 'block', delta: '200.00' });
    await addDiscrepancy(a, { role: 'manager', delta: '40.00' });
    await addDiscrepancy(a, { role: 'manager', delta: '30.00' });
    await addDiscrepancy(a, { role: 'bookkeeper', type: 'DUPLICATE_INVOICE', delta: '117.00' });
    for (let i = 0; i < 4; i++) await addDiscrepancy(b, { role: 'owner', delta: '999.00' });
    await addDiscrepancy(b, { role: 'bookkeeper', type: 'DUPLICATE_INVOICE', delta: '500.00' });

    expect(await whose(a, 'owner'), 'the owner may decide them all').toEqual({ count: 5, whoseMine: 1, whoseManager: 3, whoseBookkeeper: 1 });
    expect(await whose(a, 'manager'), 'the manager only their own').toEqual({ count: 3, whoseMine: 3 });
    expect(await whose(a, 'bookkeeper')).toEqual({ count: 1, whoseMine: 1 });
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      const said = (await whose(a, role))!;
      expect(said, role).toEqual(await groups(a, role));
      const { count, ...split } = said;
      expect(Object.values(split).reduce<number>((n, v) => n + Number(v), 0), `${role}: the parts are the whole`).toBe(count);
    }
  });

  it('an old gap given to nobody: it is in a group and not in the count, so no split is said', async () => {
    const t = await seedStaffed('A');
    await addDiscrepancy(t, { role: 'owner', delta: '10.00' });
    await addDiscrepancy(t, { role: null, delta: '20.00' });
    const said = (await whose(t, 'owner'))!;
    expect(said).toEqual({ count: (await as(t, 'owner').approvals.queueSummary()).count });
  });

  it('the badges and every other field of the row stay as they were', async () => {
    const t = await seedStaffed('A');
    await addDiscrepancy(t, { role: 'manager', delta: '40.00' });
    const d = (await as(t, 'owner').tasks.mine()).tasks.find((x) => x.type === 'decision')!;
    const s = await as(t, 'owner').approvals.queueSummary();
    expect(d).toMatchObject({ entityId: 'decision:mine', count: s.count, blocking: s.blockers, ilsAgorot: Math.round(s.toDecide.amountIls * 100), deepLink: '/dashboard/approvals', scope: 'mine' });
    expect(d.detail).toMatchObject({ toDecide: s.toDecide.count, toReview: s.toReview.count });
    expect((await as(t, 'owner').nav.badges()).badges.approvals).toMatchObject({ count: s.count, ilsAgorot: d.ilsAgorot });
  });

  it('who decides nothing has no such row', async () => {
    const t = await seedStaffed('A');
    await addDiscrepancy(t, { role: 'owner', delta: '10.00' });
    expect(await whose(t, 'receiver')).toBeNull();
    expect(await whose(t, 'chef')).toBeNull();
  });
});
