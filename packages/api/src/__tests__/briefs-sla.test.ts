import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, auditLog, discrepancies, eq, memberships, sql, type Database, type UserRole } from '@restomatch/db';
import { awaitingDecision } from '../approvals/awaiting';
import { dueWaiting, recordTold, SLA_AUDIT_ACTION, waitingGaps, waitingSections } from '../briefs';
import { addGap, addInvoice, type Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';

/**
 * AU-12 criteria 1–4 · a gap nobody decided: after 24 h its holder is reminded, after 48 h the
 * owner is told who holds it; each once per gap per level; no gap's row changes.
 */
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;
const NOW = new Date('2026-11-10T17:00:00Z'); // Tue 19:00 IL
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const ctx = () => ({ restaurantId: A.restaurantId, baseUrl: 'https://app.example.test', locale: 'he' as const });

async function gapAt(n: string, hours: number, routing: UserRole | null, over: Partial<Parameters<typeof addGap>[3]> = {}) {
  const { matchRunId, invoiceId } = await addInvoice(ownerDb, A, n);
  const id = await addGap(ownerDb, A, matchRunId, { deltaAmount: '38.70', requiresRole: routing, ...over });
  await ownerDb.update(discrepancies).set({ createdAt: hoursAgo(hours) }).where(eq(discrepancies.id, id));
  return { id, invoiceId, matchRunId };
}
async function staff(roles: readonly UserRole[]) {
  await ownerDb.delete(memberships).where(eq(memberships.restaurantId, A.restaurantId));
  await ownerDb.insert(memberships).values(roles.map((role) => ({ userId: A.users[role], restaurantId: A.restaurantId, role })));
}
const rowsOf = (rid: string) =>
  ownerDb.select().from(discrepancies).where(eq(discrepancies.restaurantId, rid)).orderBy(asc(discrepancies.id));

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
}, 120_000);
beforeEach(async () => {
  ({ A, B } = await seedTwo(ownerDb, 'sla'));
}, 60_000);

describe('the set is the desk’s', () => {
  it('count and ₪ per basis equal awaitingDecision, with a review-only gap that carries no ₪', async () => {
    await gapAt('1', 50, 'manager');
    await gapAt('2', 30, 'bookkeeper', { type: 'VAT_MISMATCH', deltaAmount: '12.00' });
    await gapAt('3', 30, 'manager', { type: 'UNORDERED_ARRIVAL', severity: 'info', deltaAmount: '0' });
    await gapAt('4', 5, null);
    await gapAt('5', 5, 'owner', { type: 'DUPLICATE_INVOICE', severity: 'block', deltaAmount: '1170.00' });
    const gaps = await waitingGaps(ownerDb, A.restaurantId, NOW);
    const all = await awaitingDecision(ownerDb, { session: { restaurantId: A.restaurantId, role: 'owner' } }, { scope: 'all' });
    expect(gaps).toHaveLength(all.count);
    const sum = (k: 'excl' | 'incl' | 'vat') => gaps.reduce((s, g) => s + g.agorot[k], 0);
    expect({ excl: sum('excl'), incl: sum('incl'), vat: sum('vat') }).toEqual({
      excl: Math.round(all.ils!.excl * 100),
      incl: Math.round(all.ils!.incl * 100),
      vat: Math.round(all.ils!.vat * 100),
    });
    // The badge of each role = the gaps that role may decide.
    const desk = await callerOn(appDb, A, 'owner').approvals.queueSummary();
    expect(desk.count).toBe(gaps.length - 1); // the unrouted one is in "all" only
    const mine = new Set((await waitingGaps(ownerDb, B.restaurantId, NOW)).map((g) => g.discrepancyId));
    expect(gaps.some((g) => mine.has(g.discrepancyId))).toBe(false);
  });
});

describe('whose it is', () => {
  it('a role nobody holds is the owner’s: reminded at 24 h, and no "who holds it" notice at 48 h', async () => {
    await staff(['owner']);
    await gapAt('1', 60, 'manager');
    await gapAt('2', 60, 'bookkeeper');
    await gapAt('3', 60, null);
    const due = dueWaiting(await waitingGaps(ownerDb, A.restaurantId, NOW));
    expect(due.remind.map((g) => g.holder)).toEqual(['owner', 'owner', 'owner']);
    expect(due.notice).toEqual([]);
  });

  it('with the staff there, each gap is its own role’s and the owner is told after 48 h', async () => {
    await gapAt('1', 60, 'manager');
    await gapAt('2', 30, 'bookkeeper');
    await gapAt('3', 23.5, 'manager');
    const due = dueWaiting(await waitingGaps(ownerDb, A.restaurantId, NOW));
    expect(due.remind.map((g) => [g.invoiceNumber, g.holder])).toEqual([
      ['DESK-1', 'manager'],
      ['DESK-2', 'bookkeeper'],
    ]);
    expect(due.notice.map((g) => g.invoiceNumber)).toEqual(['DESK-1']);
  });

  it('a pass-on to the owner starts the owner’s own clock', async () => {
    const g = await gapAt('1', 60, 'manager');
    const first = await waitingGaps(ownerDb, A.restaurantId, NOW);
    await recordTold(ownerDb, A.restaurantId, first, 24);
    await ownerDb
      .update(discrepancies)
      .set({ requiresRole: 'owner', resolutionStatus: 'escalated' })
      .where(eq(discrepancies.id, g.id));
    await ownerDb.insert(auditLog).values({
      restaurantId: A.restaurantId,
      userId: A.users.manager!,
      action: 'discrepancy.escalated',
      entityType: 'discrepancy',
      entityId: g.id,
      before: { resolutionStatus: 'open', requiresRole: 'manager' },
      after: { resolutionStatus: 'escalated', requiresRole: 'owner' },
      at: hoursAgo(3),
    });
    const [now] = await waitingGaps(ownerDb, A.restaurantId, NOW);
    expect(now).toMatchObject({ holder: 'owner', since: hoursAgo(3) });
    expect(now!.told.size).toBe(0);
    expect(dueWaiting([now!])).toEqual({ remind: [], notice: [] });
    const later = await waitingGaps(ownerDb, A.restaurantId, new Date(NOW.getTime() + 24 * 3_600_000));
    expect(dueWaiting(later).remind).toHaveLength(1);
  });
});

describe('once per gap per level', () => {
  it('a told level never comes back, the next level still does, and a re-match does not reset it', async () => {
    const g = await gapAt('1', 30, 'manager');
    const before = await rowsOf(A.restaurantId);
    let due = dueWaiting(await waitingGaps(ownerDb, A.restaurantId, NOW));
    expect([due.remind.length, due.notice.length]).toEqual([1, 0]);
    await recordTold(ownerDb, A.restaurantId, due.remind, 24);
    due = dueWaiting(await waitingGaps(ownerDb, A.restaurantId, NOW));
    expect([due.remind.length, due.notice.length]).toEqual([0, 0]);
    expect(await rowsOf(A.restaurantId)).toEqual(before); // reading and recording change no gap

    // The engine writes the same gap again, with a new id and a new time.
    await ownerDb.delete(discrepancies).where(eq(discrepancies.id, g.id));
    const again = await addGap(ownerDb, A, g.matchRunId, { deltaAmount: '38.70', requiresRole: 'manager' });
    await ownerDb.update(discrepancies).set({ createdAt: hoursAgo(1) }).where(eq(discrepancies.id, again));
    const later = new Date(NOW.getTime() + 24 * 3_600_000);
    const [carried] = await waitingGaps(ownerDb, A.restaurantId, later);
    expect(carried).toMatchObject({ discrepancyId: again, since: hoursAgo(30) });
    due = dueWaiting([carried!]);
    expect([due.remind.length, due.notice.length]).toEqual([0, 1]);
    await recordTold(ownerDb, A.restaurantId, due.notice, 48);
    due = dueWaiting(await waitingGaps(ownerDb, A.restaurantId, later));
    expect([due.remind.length, due.notice.length]).toEqual([0, 0]);
    const audits = await ownerDb
      .select()
      .from(auditLog)
      .where(sql`${auditLog.restaurantId} = ${A.restaurantId} and ${auditLog.action} = ${SLA_AUDIT_ACTION}`);
    expect(audits.map((a) => [a.entityType, a.userId, (a.after as { level: number }).level]).sort()).toEqual([
      ['discrepancy', null, 24],
      ['discrepancy', null, 48],
    ]);
  });
});

describe('the words', () => {
  it('names supplier, invoice, ₪ with its basis and days, three at most, each with one link to its decision', async () => {
    const first = await gapAt('1', 74, 'manager');
    for (const n of ['2', '3', '4', '5']) await gapAt(n, 50, 'manager');
    await gapAt('6', 50, 'bookkeeper', { type: 'UNORDERED_ARRIVAL', severity: 'info', deltaAmount: '0' });
    const due = dueWaiting(await waitingGaps(ownerDb, A.restaurantId, NOW));
    const [mine] = waitingSections(ctx(), 'manager', due);
    expect(mine!.title).toMatch(/^עבר יום בלי החלטה שלכם: 5 פערים · .*194.* לפני מע״מ · הוותיק 3 ימים$/);
    expect(mine!.lines).toHaveLength(4);
    expect(mine!.lines[0]!.text).toMatch(/חשבונית DESK-1 · .*38\.70.* לפני מע״מ · מחכה 3 ימים$/);
    expect(decodeURIComponent(decodeURIComponent(mine!.lines[0]!.href!))).toContain(`/dashboard/approvals?invoice=${first.invoiceId}`);
    expect(mine!.lines[3]!.text).toBe('ועוד 2 פערים');

    const owner = waitingSections(ctx(), 'owner', due);
    expect(owner.map((s) => s.title.split(':')[0])).toEqual([
      'עברו יומיים בלי החלטה, אצל הניהול',
      'עברו יומיים בלי החלטה, אצל הנהלת החשבונות',
    ]);
    // No ₪ to name: the amount is left out, never "₪0".
    expect(owner[1]!.title).toBe('עברו יומיים בלי החלטה, אצל הנהלת החשבונות: פער אחד · הוותיק יומיים');
    const text = JSON.stringify(owner) + JSON.stringify(mine);
    expect(text).not.toMatch(/דריש|תביע|חריג|הפרש|ממצא|נחסם|חיסכון/);
  });
});
