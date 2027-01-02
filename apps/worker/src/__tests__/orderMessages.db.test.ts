import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appRouter, type AppContext } from '@restomatch/api';
import { createDb, eq, inArray, memberships, notificationsOutbox, purchaseOrders, restaurants, suppliers, testDbUrl, users } from '@restomatch/db';
import { processOutboxDispatch } from '../jobs/outboxDispatch';
import { processSupplierDelays } from '../jobs/supplierDelays';
import type { WorkerJob } from '../queue';

/**
 * The message that carries an order to its supplier, from the order page to the mail service: orders are
 * made, sent and cancelled by the product's own procedures and the messages are handled by the real jobs.
 * Only the mail service's answer is a stub.
 *  - an order cancelled before its message was handed over is not sent, also in the middle of a run;
 *  - an order whose message never left is not chased as if the supplier knew of it.
 */
process.env.DATABASE_URL ??= testDbUrl();
process.env.APP_BASE_URL = 'https://app.example.test';
const db = createDb(testDbUrl());
const job = <D>(data: D): WorkerJob<D> => ({ id: 't', name: 't', data, attemptsMade: 0, opts: { attempts: 1 } });
const TAG = `order-messages-${process.pid}-${Date.now()}`;
const savedKey = process.env.RESEND_API_KEY;
const people: Record<string, string> = {};
let restaurantId = '';
let supplierId = '';
const owner = () => appRouter.createCaller({ db, session: { userId: people.owner!, restaurantId, role: 'owner' } } as unknown as AppContext);

beforeAll(async () => {
  const [r] = await db.insert(restaurants).values({ name: TAG, settings: { automations: { receiverLateNotice: true } } as never }).returning();
  restaurantId = r!.id;
  for (const role of ['owner', 'receiver'] as const) {
    const [u] = await db.insert(users).values({ email: `${role}-${TAG}@example.co.il`, name: role }).returning();
    people[role] = u!.id;
    await db.insert(memberships).values({ userId: u!.id, restaurantId, role });
  }
  const [s] = await db.insert(suppliers).values({ restaurantId, name: 'ספק', contactEmail: 'orders@example.co.il', contactWhatsapp: '052-1234567' }).returning();
  supplierId = s!.id;
});
beforeEach(async () => {
  await db.delete(notificationsOutbox).where(eq(notificationsOutbox.restaurantId, restaurantId));
  await db.delete(purchaseOrders).where(eq(purchaseOrders.restaurantId, restaurantId));
  process.env.RESEND_API_KEY = 'test-key-not-real';
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (savedKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = savedKey;
});
afterAll(async () => {
  await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
  await db.delete(users).where(inArray(users.id, Object.values(people)));
});

async function placed(): Promise<string> {
  const { poId } = await owner().orders.createDraft({ supplierId, lines: [{ rawDescription: 'עגבניות', qty: 10, unit: 'kg', unitPriceExpected: 8.5 }] });
  await owner().orders.placeOrder({ poId, channel: 'email' });
  return poId;
}
const message = async (poId: string) => (await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.dedupeKey, `po:${poId}:placed`)))[0]!;
/** One run of the sender, two seconds from now: a message written in this very second is due. */
const run = () => processOutboxDispatch(job({ now: new Date(Date.now() + 2_000).toISOString() }));
/** The mail service: takes every message, `first` while it is still busy with the first one. */
function mailService(first: () => Promise<unknown> = async () => undefined): string[] {
  const took: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: { body?: string }) => {
      took.push(String(init?.body ?? ''));
      if (took.length === 1) await first();
      return new Response('{"id":"re_1"}', { status: 200 });
    }),
  );
  return took;
}

describe('an order that is cancelled while the sender is at work', () => {
  it('a message that waits behind another one in the same run does not go out', async () => {
    const sent = await placed();
    const cancelled = await placed();
    const took = mailService(() => owner().orders.cancelOrder({ poId: cancelled }));
    expect(await run()).toMatchObject({ dispatched: 1, failed: 0, retried: 0 });
    expect(took).toHaveLength(1);
    expect([(await message(sent)).status, (await message(cancelled)).status]).toEqual(['sent', 'cancelled']);
  });

  it('a message the mail service already took stays sent: the supplier has it', async () => {
    const poId = await placed();
    mailService(() => owner().orders.cancelOrder({ poId }));
    await run();
    expect((await message(poId)).status).toBe('sent');
    expect(await owner().orders.sendStatus({ poId })).toMatchObject({ state: 'sent' });
  });
});

describe('a delivery that is late', () => {
  // Planned for a Monday morning; the job runs on Tuesday at 10:00 in Israel.
  const PLANNED = new Date('2026-11-02T06:00:00Z');
  const NEXT_DAY = '2026-11-03T08:00:00Z';

  it('of an order whose message never left: the mail says so and asks the supplier nothing, and nobody waits for a truck', async () => {
    const left = await placed();
    mailService();
    await run();
    const never = await placed();
    delete process.env.RESEND_API_KEY;
    await run();
    expect([(await message(left)).status, (await message(never)).status]).toEqual(['sent', 'failed']);
    await db.update(purchaseOrders).set({ expectedDeliveryAt: PLANNED }).where(eq(purchaseOrders.restaurantId, restaurantId));
    await processSupplierDelays(job({ restaurantId, forDate: NEXT_DAY }));
    // The mail opens the app through a page that first picks the restaurant.
    const link = (path: string) => `to=${encodeURIComponent(path)}`;
    const mails = async (poId: string) => {
      const rows = await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.relatedEntityId, poId));
      const to = (role: string) => rows.find((r) => r.target.startsWith(`${role}-`))?.body;
      return { owner: to('owner')!, receiver: to('receiver') };
    };
    const known = await mails(left);
    expect(known.owner).toContain('https://wa.me/972521234567');
    expect(known.owner).toContain(link(`/dashboard/receiving/${left}`));
    expect(known.receiver).toContain('ההנהלה מטפלת מול הספק.');
    const unknown = await mails(never);
    expect(unknown.owner).toContain('ההודעה עם ההזמנה לא יצאה מהמערכת לספק.');
    expect(unknown.owner).toContain(link(`/dashboard/orders/${never}`));
    expect(unknown.owner).not.toMatch(/wa\.me|mailto:|שלחו לספק/);
    expect(unknown.receiver).toBeUndefined();
  });
});
