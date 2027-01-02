import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  asc,
  createDb,
  eq,
  goodsReceipts,
  grLines,
  invoiceLines,
  invoices,
  memberships,
  notificationsOutbox,
  poLines,
  products,
  purchaseOrders,
  restaurants,
  suppliers,
  testDbUrl,
  users,
  type UserRole,
} from '@restomatch/db';
import { processMatchInvoice, type MatchInvoiceJob } from '../jobs/matchInvoice';
import type { WorkerJob } from '../queue';

/**
 * UI-14 · the mail that asks for a decision says WHICH item and WHY. Driven through `processMatchInvoice`, the job
 * that sends it, and read from the real outbox: one mail for each person who got one before (no more, no fewer), the
 * reader's own gaps first as in their queue, and nothing in it of another restaurant.
 *
 * The invoice: the steak is billed far above the order and more chicken was billed than came (the owner's to decide),
 * and the oil is a little dearer than ordered (the manager's).
 */
const db = createDb(testDbUrl());
const savedDatabaseUrl = process.env.DATABASE_URL;
let restaurantId = '';
let invoiceId = '';
const userIds: string[] = [];

beforeAll(async () => {
  process.env.DATABASE_URL = testDbUrl(); // processMatchInvoice opens its own pool on it
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const [r] = await db.insert(restaurants).values({ name: 'Approval mail test', vatRate: '0.18' }).returning();
  restaurantId = r!.id;
  for (const role of ['owner', 'manager', 'bookkeeper', 'receiver', 'chef'] as const satisfies readonly UserRole[]) {
    const [u] = await db.insert(users).values({ email: `${role}-${restaurantId.slice(0, 8)}@mail.test`, name: role, emailVerified: new Date() }).returning();
    userIds.push(u!.id);
    await db.insert(memberships).values({ userId: u!.id, restaurantId, role });
  }
  const [s] = await db.insert(suppliers).values({ restaurantId, name: 'קצביית הכרם', vatRate: '0.18' }).returning();
  const [po] = await db
    .insert(purchaseOrders)
    .values({ restaurantId, supplierId: s!.id, expectedDeliveryAt: new Date(), status: 'sent', source: 'manual' })
    .returning();
  const [gr] = await db.insert(goodsReceipts).values({ restaurantId, poId: po!.id, receivedBy: userIds[0]!, status: 'completed' }).returning();
  const items = [
    { name: 'אנטריקוט', unit: 'ק״ג', ordered: 8, price: 130, received: 8, billed: 8, billedPrice: 145 },
    { name: 'חזה עוף', unit: 'ק״ג', ordered: 20, price: 38.9, received: 17, billed: 19, billedPrice: 38.9 },
    { name: 'שמן זית', unit: 'ליטר', ordered: 10, price: 125, received: 10, billed: 10, billedPrice: 128.5 },
    { name: 'קמח', unit: 'ק״ג', ordered: 800, price: 5, received: 800, billed: 800, billedPrice: 5 }, // billed as ordered
  ];
  const excl = items.reduce((n, i) => n + Math.round(i.billed * i.billedPrice * 100), 0) / 100;
  const vat = Math.round(excl * 18) / 100;
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId, supplierId: s!.id, status: 'matched', source: 'photo', rawImageUrl: 'https://example.com/scans/mail.jpg', invoiceNumber: 'HK-24107',
      totalExclVat: excl.toFixed(2), vatAmount: vat.toFixed(2), totalInclVat: (excl + vat).toFixed(2),
      ocrPayload: { provider: 'claude_vision', raw: { scanGrId: gr!.id } },
    })
    .returning();
  invoiceId = inv!.id;
  for (const i of items) {
    const [p] = await db.insert(products).values({ restaurantId, canonicalName: i.name, category: 'מזון', defaultUnit: i.unit }).returning();
    const [pl] = await db
      .insert(poLines)
      .values({ poId: po!.id, productId: p!.id, rawDescription: i.name, qtyOrdered: String(i.ordered), unit: i.unit, unitPriceExpected: String(i.price) })
      .returning();
    await db.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: p!.id, qtyReceived: String(i.received) });
    await db.insert(invoiceLines).values({
      invoiceId, productId: p!.id, rawDescription: i.name, qtyBilled: String(i.billed), unit: i.unit,
      unitPriceBilled: String(i.billedPrice), lineTotal: (Math.round(i.billed * i.billedPrice * 100) / 100).toFixed(2),
    });
  }
  await processMatchInvoice({ data: { restaurantId, invoiceId } } as WorkerJob<MatchInvoiceJob>);
}, 60_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(restaurants).where(eq(restaurants.id, restaurantId)).catch(() => {}); // what hangs on it goes with it, or the next reset takes it
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

const outbox = () =>
  db.select().from(notificationsOutbox).where(eq(notificationsOutbox.restaurantId, restaurantId)).orderBy(asc(notificationsOutbox.target));
const plain = (s: string) => s.replace(/[\u2066-\u2069\u200e\u200f]/g, '');
const mailTo = async (role: UserRole) => (await outbox()).filter((m) => m.channel === 'email' && m.target.startsWith(`${role}-`));
const rowsOf = (body: string) => plain(body).split('\n').filter((l) => /^(• |ועוד)/.test(l));

describe('the mail that asks for a decision names the item and the reason', () => {
  it('goes to the same people as before: one mail to the owner, one to the management, nobody else', async () => {
    const all = await outbox();
    expect(all.filter((m) => m.channel === 'email').map((m) => m.target.split('-')[0])).toEqual(['manager', 'owner']);
    for (const channel of ['push', 'whatsapp'] as const)
      expect(all.filter((m) => m.channel === channel).map((m) => m.target).sort(), channel).toEqual(['role:manager', 'role:owner']);
    expect(all).toHaveLength(6);
  });

  it("says each gap in the queue's words, the reader's own first", async () => {
    const [owner] = await mailTo('owner');
    const [manager] = await mailTo('manager');
    const steak = '• אנטריקוט: מחיר גבוה מהמצופה';
    const chicken = '• חזה עוף: חיוב על יותר ממה שהתקבל';
    const oil = '• שמן זית: מחיר גבוה מהמצופה';
    expect(rowsOf(owner!.body).at(-1)).toBe(oil);
    expect(rowsOf(owner!.body).sort()).toEqual([steak, chicken, oil].sort());
    expect(rowsOf(manager!.body)[0]).toBe(oil);
    expect(rowsOf(manager!.body).sort()).toEqual([steak, chicken, oil].sort());
    for (const m of [owner!, manager!]) {
      expect(plain(m.subject ?? '')).toBe('דרושה החלטה: 3 פערים בחשבונית מ-קצביית הכרם');
      expect(plain(m.body)).toContain('נמצאו 3 פערים בחשבונית מ-קצביית הכרם.');
    }
  });
});
