import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { discrepancies, eq, invoices, matchRuns, memberships, restaurants, type Database, type UserRole } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { earlierMonthOf } from '../invoices/earlier';
import { heldRolesOf } from '../invoices/holders';
import type { GapRole } from '../invoices/holding';
import { atLocalTimeInTz } from '../lib/time';
import { resetDb } from './fixtures';
import type { Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';
import { RESTAURANT_TZ } from './helpers/il-day';

/**
 * INV-02, second round · `invoices.list.earlier`: on the first days of a month the list opens on a
 * month with no gap, while last month's still wait for the viewer and the menu counts them. The
 * present month's answer names the NEWEST earlier month with such a gap and how many wait there:
 *
 *  1. The count is that month's own answer (`open.byRouting`, the viewer's group), for every role
 *     and every staff: the line and the page it leads to cannot disagree.
 *  2. Nothing else gives a line: a gap of others, a decided one, the present month's own, a ₪0 twin,
 *     a month the list cannot open, another restaurant's.
 *  3. Only the present month's answer has it.
 * The list is read on the RLS app role. Where a case needs a clock or a zone of its own it calls
 * `earlierMonthOf` itself, on the owner connection: no session has named a tenant to the policies.
 */

let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;
let n = 0;

/** Noon on the 15th (or another day and hour) of the month `back` months before this one, on the restaurant's calendar. */
function inMonth(back: number, { day = 15, hour = 12, now = new Date() }: { day?: number; hour?: number; now?: Date } = {}): Date {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: RESTAURANT_TZ, year: 'numeric', month: '2-digit' }).format(now).split('-').map(Number);
  // Noon UTC is the same day in Israel; the hour is then set on that day's own clock.
  return atLocalTimeInTz(new Date(Date.UTC(y!, m! - 1 - back, day, 12)), RESTAURANT_TZ, hour, 0);
}

interface Gap {
  routing: UserRole | null;
  status?: 'open' | 'escalated' | 'accepted' | 'rejected';
  type?: (typeof discrepancies.$inferInsert)['type'];
  delta?: string;
}

/** An invoice of `T` dated `date` (null: it came in on `createdAt` and was not read), with these gaps. */
async function invoice(T: Desk, date: Date | null, gaps: Gap[], createdAt?: Date): Promise<string[]> {
  const [row] = await ownerDb
    .insert(invoices)
    .values({
      restaurantId: T.restaurantId,
      supplierId: T.supplierId,
      invoiceNumber: `EARLIER-${(n += 1)}`,
      invoiceDate: date,
      ...(createdAt ? { createdAt } : {}),
      totalExclVat: '1000.00',
      vatAmount: '180.00',
      totalInclVat: '1180.00',
      status: 'matched',
      source: 'photo',
      createdBy: T.ownerUserId,
    })
    .returning();
  const [run] = await ownerDb
    .insert(matchRuns)
    .values({ restaurantId: T.restaurantId, invoiceId: row!.id, overallStatus: 'major', totalDiscrepancyAmount: '0' })
    .returning();
  const made = gaps.length
    ? await ownerDb
        .insert(discrepancies)
        .values(
          gaps.map((g) => ({
            restaurantId: T.restaurantId,
            matchRunId: run!.id,
            type: g.type ?? ('PRICE_HIGHER' as const),
            severity: 'warn' as const,
            deltaAmount: g.delta ?? '12.50',
            requiresRole: g.routing,
            resolutionStatus: g.status ?? ('open' as const),
          })),
        )
        .returning()
    : [];
  return made.map((d) => d.id);
}

/** Exactly these roles have a person in `T`. */
async function staff(T: Desk, roles: readonly UserRole[]): Promise<void> {
  await ownerDb.delete(memberships).where(eq(memberships.restaurantId, T.restaurantId));
  await ownerDb.insert(memberships).values(roles.map((role) => ({ userId: T.users[role], restaurantId: T.restaurantId, role })));
}
const EVERYBODY: readonly UserRole[] = ['owner', 'manager', 'receiver', 'bookkeeper', 'chef'];

const list = (role: GapRole, monthOffset = 0, T: Desk = A) => callerOn(appDb, T, role).invoices.list({ monthOffset });
const earlier = async (role: GapRole, T: Desk = A) => (await list(role, 0, T)).earlier;
/** What the month's own page says waits for the viewer. */
const mineIn = async (role: GapRole, monthOffset: number) => (await list(role, monthOffset)).open.byRouting.find((r) => r.mine)?.count ?? 0;

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
  ({ A, B } = await seedTwo(ownerDb, 'ERLR'));
  // The seeded invoices are not part of any case.
  await ownerDb.delete(invoices);
}, 120_000);

afterEach(async () => {
  await ownerDb.delete(invoices);
  await staff(A, EVERYBODY);
});

afterAll(async () => {
  await resetDb(ownerDb);
});

describe('the newest earlier month with a gap that waits for the viewer', () => {
  it('names it and counts that month alone, as its own page does, for each role', async () => {
    await invoice(A, inMonth(0), []);
    await invoice(A, inMonth(1), [{ routing: 'manager' }, { routing: 'manager', status: 'escalated' }]);
    await invoice(A, inMonth(2), [{ routing: 'owner' }, { routing: 'manager' }]);
    await invoice(A, inMonth(2, { day: 3 }), [{ routing: 'owner' }, { routing: 'owner' }]);
    await invoice(A, inMonth(5), [{ routing: 'bookkeeper' }, { routing: 'owner' }]);

    const want: Record<GapRole, { monthOffset: number; count: number }> = {
      owner: { monthOffset: -2, count: 3 },
      manager: { monthOffset: -1, count: 2 },
      bookkeeper: { monthOffset: -5, count: 1 },
    };
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      const got = await earlier(role);
      expect(got, role).toEqual(want[role]);
      expect(await mineIn(role, got!.monthOffset), `${role}: the page it leads to`).toBe(got!.count);
    }
  }, 60_000);

  it('counts by whose the gap is now: an owner alone has the gaps of every role, and a gap with no role is the manager’s', async () => {
    await invoice(A, inMonth(1), [{ routing: 'manager' }, { routing: 'bookkeeper' }, { routing: null }]);
    await invoice(A, inMonth(3), [{ routing: 'owner' }]);

    const STAFFS: Array<[readonly UserRole[], Partial<Record<GapRole, { monthOffset: number; count: number } | null>>]> = [
      [['owner'], { owner: { monthOffset: -1, count: 3 } }],
      [['owner', 'receiver'], { owner: { monthOffset: -1, count: 3 } }],
      [['owner', 'manager'], { owner: { monthOffset: -1, count: 1 }, manager: { monthOffset: -1, count: 2 } }],
      [EVERYBODY, { owner: { monthOffset: -3, count: 1 }, manager: { monthOffset: -1, count: 2 }, bookkeeper: { monthOffset: -1, count: 1 } }],
    ];
    for (const [roles, want] of STAFFS) {
      await staff(A, roles);
      for (const [role, answer] of Object.entries(want) as Array<[GapRole, { monthOffset: number; count: number }]>) {
        expect(await earlier(role), `${role}, in a staff of ${roles.join(', ')}`).toEqual(answer);
        expect(await mineIn(role, answer.monthOffset), `${role}, in a staff of ${roles.join(', ')}: the page it leads to`).toBe(answer.count);
      }
    }
  }, 60_000);

  it('a month is the restaurant’s own: the last hour of the month before, and the first hour of this one', async () => {
    const firstHour = inMonth(0, { day: 1, hour: 0 });
    const lastHour = new Date(firstHour.getTime() - 60_000);
    // In winter and in summer alike this is still, or already, the other month in UTC.
    expect(firstHour.toISOString().slice(0, 7)).not.toBe(inMonth(0).toISOString().slice(0, 7));
    await invoice(A, firstHour, [{ routing: 'owner' }]);
    expect(await earlier('owner')).toBeNull();
    await invoice(A, lastHour, [{ routing: 'owner' }]);
    expect(await earlier('owner')).toEqual({ monthOffset: -1, count: 1 });
    expect(await mineIn('owner', -1)).toBe(1);
  });

  it('an invoice with no date counts in the month it came in, as on the list', async () => {
    await invoice(A, null, [{ routing: 'owner' }], inMonth(4));
    expect(await earlier('owner')).toEqual({ monthOffset: -4, count: 1 });
    expect(await mineIn('owner', -4)).toBe(1);
  });

  it('counts months across the turn of a year, whatever the day: seen on 1 January, 31 March and 29 February', async () => {
    await invoice(A, new Date('2026-12-31T20:00:00Z'), [{ routing: 'owner' }, { routing: 'owner' }]);
    const held = await heldRolesOf(ownerDb, A.restaurantId);
    const seenOn = (now: string) => earlierMonthOf(ownerDb, { restaurantId: A.restaurantId, role: 'owner' }, { held, now: new Date(now), timeZone: RESTAURANT_TZ });
    // 22:30 UTC on 31 December is already January in Israel.
    expect(await seenOn('2026-12-31T22:30:00Z')).toEqual({ monthOffset: -1, count: 2 });
    expect(await seenOn('2026-12-31T21:30:00Z')).toBeNull();
    expect(await seenOn('2027-03-31T12:00:00Z')).toEqual({ monthOffset: -3, count: 2 });
    expect(await seenOn('2028-02-29T12:00:00Z')).toEqual({ monthOffset: -14, count: 2 });
  });
});

describe('no line', () => {
  it('when nothing waits, or what waits is of others, decided, or of this month', async () => {
    expect(await earlier('owner')).toBeNull();
    await invoice(A, inMonth(0), [{ routing: 'owner' }]);
    await invoice(A, inMonth(1), [{ routing: 'manager' }, { routing: 'owner', status: 'accepted' }, { routing: 'owner', status: 'rejected' }]);
    // The engine's ₪0 twin of a price gap is on no screen.
    await invoice(A, inMonth(2), [{ routing: 'owner', type: 'QTY_SHORT', delta: '0.00' }]);
    expect(await earlier('owner')).toBeNull();
    expect(await earlier('manager')).toEqual({ monthOffset: -1, count: 1 });
  });

  it('once the last of them is decided, and again when it is taken back', async () => {
    const [gap] = await invoice(A, inMonth(1), [{ routing: 'owner' }]);
    const desk = appRouter.createCaller({
      db: appDb,
      adminDb: ownerDb,
      session: { userId: A.users.owner, restaurantId: A.restaurantId, role: 'owner' },
    } satisfies AppContext);
    expect(await earlier('owner')).toEqual({ monthOffset: -1, count: 1 });
    await desk.approvals.approve({ discrepancyId: gap! });
    expect(await earlier('owner')).toBeNull();
    await desk.approvals.reopen({ discrepancyId: gap! });
    expect(await earlier('owner')).toEqual({ monthOffset: -1, count: 1 });
  });

  it('of a month the list cannot open: 24 months back is the last one', async () => {
    await invoice(A, inMonth(25), [{ routing: 'owner' }]);
    expect(await earlier('owner')).toBeNull();
    await invoice(A, inMonth(24), [{ routing: 'owner' }, { routing: 'owner' }]);
    expect(await earlier('owner')).toEqual({ monthOffset: -24, count: 2 });
    expect(await mineIn('owner', -24)).toBe(2);
  });

  it('on an earlier month, whatever waits before it', async () => {
    await invoice(A, inMonth(1), [{ routing: 'owner' }]);
    await invoice(A, inMonth(2), [{ routing: 'owner' }]);
    for (const monthOffset of [-1, -2, -7]) expect((await list('owner', monthOffset)).earlier, String(monthOffset)).toBeNull();
  });

  it('of another restaurant, with row security and without it', async () => {
    await invoice(B, inMonth(1), [{ routing: 'owner' }, { routing: 'manager' }]);
    expect(await earlier('owner')).toBeNull();
    expect(await earlier('owner', B)).toEqual({ monthOffset: -1, count: 1 });
    // On the owner connection no policy hides B's rows: the read itself asks for this restaurant.
    const held = await heldRolesOf(ownerDb, A.restaurantId);
    const unguarded = { held, now: new Date(), timeZone: RESTAURANT_TZ };
    expect(await earlierMonthOf(ownerDb, { restaurantId: A.restaurantId, role: 'owner' }, unguarded)).toBeNull();
    expect(await earlierMonthOf(ownerDb, { restaurantId: B.restaurantId, role: 'owner' }, unguarded)).toEqual({ monthOffset: -1, count: 1 });
  });
});

it('the restaurant’s own zone cuts the month, not Israel’s', async () => {
  // 1 January, 01:00 in Israel, is still 31 December in London.
  const now = new Date('2027-01-20T12:00:00Z');
  await invoice(A, new Date('2026-12-31T23:00:00Z'), [{ routing: 'owner' }]);
  const held = await heldRolesOf(ownerDb, A.restaurantId);
  const inZone = (timeZone: string) => earlierMonthOf(ownerDb, { restaurantId: A.restaurantId, role: 'owner' }, { held, now, timeZone });
  expect(await inZone('Asia/Jerusalem')).toBeNull();
  expect(await inZone('Europe/London')).toEqual({ monthOffset: -1, count: 1 });

  // The list asks with the restaurant's zone: a gap of the hours between the two calendars is in this month or before it, never in both.
  await ownerDb.delete(invoices);
  await invoice(A, new Date(inMonth(0, { day: 1, hour: 0 }).getTime() - 3_600_000), [{ routing: 'owner' }]);
  await ownerDb.update(restaurants).set({ timezone: 'Pacific/Auckland' }).where(eq(restaurants.id, A.restaurantId));
  try {
    const present = await list('owner');
    expect(present.timeZone).toBe('Pacific/Auckland');
    expect((present.open.byRouting.find((r) => r.mine)?.count ?? 0) + (present.earlier?.count ?? 0)).toBe(1);
  } finally {
    await ownerDb.update(restaurants).set({ timezone: RESTAURANT_TZ }).where(eq(restaurants.id, A.restaurantId));
  }
});
