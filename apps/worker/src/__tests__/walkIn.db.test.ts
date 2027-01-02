import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { appRouter, type AppContext } from '@restomatch/api';
import {
  createDb,
  discrepancies,
  eq,
  inArray,
  invoiceLines,
  invoices,
  matchRuns,
  memberships,
  poLines,
  products,
  recoveryClaims,
  restaurants,
  sql,
  supplierCatalogItems,
  suppliers,
  testDbUrl,
  users,
  type UserRole,
} from '@restomatch/db';
import { matchInvoiceForJob } from '../jobs/matchInvoice';

/**
 * Goods that arrived with no order, through the database: the door, the count, the answer of
 * management or the owner, and the match the worker runs (owner decision 21).
 */
const db = createDb(testDbUrl());
let rid = '';
let S = '';
const made: { restaurants: string[]; users: string[] } = { restaurants: [], users: [] };

async function cleanup() {
  if (made.restaurants.length) await db.delete(restaurants).where(inArray(restaurants.id, made.restaurants));
  if (made.users.length) await db.delete(users).where(inArray(users.id, made.users));
  made.restaurants = [];
  made.users = [];
}

async function as(role: UserRole) {
  const [u] = await db.insert(users).values({ email: `${randomUUID()}@walk-in.test`, name: role, emailVerified: new Date() }).returning({ id: users.id });
  made.users.push(u!.id);
  await db.insert(memberships).values({ userId: u!.id, restaurantId: rid, role });
  return appRouter.createCaller({ db, session: { userId: u!.id, restaurantId: rid, role } } as AppContext);
}
let owner: Awaited<ReturnType<typeof as>>;
let manager: Awaited<ReturnType<typeof as>>;
let receiver: Awaited<ReturnType<typeof as>>;

beforeEach(async () => {
  await cleanup();
  const [r] = await db.insert(restaurants).values({ name: 'סחורה בלי הזמנה' }).returning({ id: restaurants.id });
  rid = r!.id;
  made.restaurants.push(rid);
  const [s] = await db.insert(suppliers).values({ restaurantId: rid, name: 'ירקות הגליל' }).returning({ id: suppliers.id });
  S = s!.id;
  owner = await as('owner');
  manager = await as('manager');
  receiver = await as('receiver');
});
afterAll(cleanup);

const mut = () => randomUUID();
const product = async (name: string) =>
  (await db.insert(products).values({ restaurantId: rid, supplierId: S, canonicalName: name, defaultUnit: 'ק״ג' }).returning({ id: products.id }))[0]!.id;

interface Line {
  name: string;
  qty: number;
  price?: number;
  productId?: string | null;
  sku?: string | null;
}
async function invoice(lines: Line[], o: { scanGrId?: string; total?: number; held?: boolean } = {}) {
  const net = lines.reduce((a, l) => a + l.qty * (l.price ?? 10), 0);
  const total = o.total ?? net * 1.18;
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: rid,
      supplierId: S,
      invoiceNumber: `W-${randomUUID().slice(0, 8)}`,
      invoiceDate: new Date(),
      totalExclVat: net.toFixed(2),
      vatAmount: (net * 0.18).toFixed(2),
      totalInclVat: total.toFixed(2),
      source: o.scanGrId ? 'photo' : 'email',
      status: o.held ? 'parsed' : 'matched',
      ocrPayload: { provider: 'reconciled', raw: { ...(o.scanGrId ? { scanGrId: o.scanGrId } : {}), ...(o.held ? { reviewReasons: ['unlinked'] } : {}) } } as never,
    })
    .returning({ id: invoices.id });
  await db.insert(invoiceLines).values(
    lines.map((l) => ({
      invoiceId: inv!.id,
      productId: l.productId ?? null,
      supplierSku: l.sku ?? null,
      rawDescription: l.name,
      qtyBilled: String(l.qty),
      unit: 'ק״ג',
      unitPriceBilled: String(l.price ?? 10),
      lineTotal: (l.qty * (l.price ?? 10)).toFixed(2),
    })),
  );
  return inv!.id;
}

async function open() {
  const r = await receiver.walkIn.start({ supplierId: S, clientMutationId: mut() });
  if (r.status !== 'started') throw new Error('not started');
  return r;
}
async function count(d: { receiptId: string }, lines: Array<Omit<Line, 'price'>>, invoiceIds?: string[]) {
  for (const l of lines) {
    const { grLineId } = await receiver.walkIn.addLine({ receiptId: d.receiptId, name: l.name, unit: 'ק״ג', productId: l.productId, supplierSku: l.sku });
    await receiver.receiving.markGrLine({ grLineId, qtyReceived: l.qty, clientMutationId: mut() });
  }
  await receiver.receiving.submitReceipt({ grId: d.receiptId, invoiceIds, clientMutationId: mut() });
}
async function confirm(c: typeof owner, d: { poId: string; receiptId: string }) {
  const { version } = await c.walkIn.review({ poId: d.poId });
  await c.walkIn.confirm({ receiptId: d.receiptId, version, clientMutationId: mut() });
}
const run = async (invoiceId: string) => (await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, invoiceId)))[0] ?? null;
const gaps = async (invoiceId: string) => {
  const r = await run(invoiceId);
  return r ? db.select().from(discrepancies).where(eq(discrepancies.matchRunId, r.id)) : [];
};
const rematch = (invoiceId: string, poId?: string) => matchInvoiceForJob(db, { restaurantId: rid, invoiceId, rematch: true, ...(poId ? { poId } : {}) });

describe('the match of a delivery without an order', () => {
  it('counted 8, billed 10: an arrival with no order until it is confirmed, then exactly one gap, for 2', async () => {
    const P = await product('עגבניות שרי');
    const d = await open();
    const inv = await invoice([{ name: 'עגבניות שרי', qty: 10, productId: P }], { scanGrId: d.receiptId });
    await count(d, [{ name: 'עגבניות שרי', qty: 8, productId: P }], [inv]);

    // The job the close queued: pinned to the counted delivery, which waits.
    const first = await rematch(inv, d.poId);
    expect(first.skipped).toBeUndefined();
    expect((await run(inv))?.poId).toBeNull();
    expect((await gaps(inv)).map((g) => g.type)).toEqual(['UNORDERED_ARRIVAL']);

    await confirm(manager, d);
    await rematch(inv);
    expect(await run(inv)).toMatchObject({ poId: d.poId, grId: d.receiptId });
    const after = await gaps(inv);
    expect(after.map((g) => g.type)).toEqual(['QTY_OVER']);
    expect(Number(after[0]!.deltaAmount)).toBe(20);

    await manager.walkIn.undo({ receiptId: d.receiptId });
    await rematch(inv);
    expect((await gaps(inv)).map((g) => g.type)).toEqual(['UNORDERED_ARRIVAL']);
  });

  it('a delivery that waits is not replaced by another order of the supplier', async () => {
    const P = await product('עגבניות שרי');
    const d = await open();
    await db.execute(sql`insert into purchase_orders (restaurant_id, supplier_id, status, source, expected_delivery_at)
      values (${rid}::uuid, ${S}::uuid, 'sent', 'manual', now())`);
    const inv = await invoice([{ name: 'עגבניות שרי', qty: 8, productId: P }], { scanGrId: d.receiptId });
    await count(d, [{ name: 'עגבניות שרי', qty: 8, productId: P }], [inv]);
    await rematch(inv, d.poId);
    expect((await run(inv))?.poId).toBeNull();
  });

  it('a new restaurant: names counted from the invoice pair with its lines once its questions are answered', async () => {
    const d = await open();
    const inv = await invoice([{ name: 'גבינת עיזים', qty: 5 }, { name: 'חמאה', qty: 3, sku: '4417' }], { scanGrId: d.receiptId, held: true });
    const { items } = await receiver.walkIn.items({ receiptId: d.receiptId });
    expect(items.map((i) => i.name)).toEqual(['גבינת עיזים', 'חמאה']);
    await count(d, items.map((i) => ({ name: i.name, qty: i.name === 'חמאה' ? 3 : 2, sku: i.supplierSku })), [inv]);
    await confirm(owner, d);
    expect((await rematch(inv)).skipped).toBe('awaiting_review'); // the "which product is it?" questions are still open

    const [a, b] = [await product('גבינת עיזים'), await product('חמאה')];
    await db.update(invoiceLines).set({ productId: a }).where(eq(invoiceLines.rawDescription, 'גבינת עיזים'));
    await db.update(invoiceLines).set({ productId: b }).where(eq(invoiceLines.rawDescription, 'חמאה'));
    await rematch(inv);
    expect(await run(inv)).toMatchObject({ poId: d.poId, grId: d.receiptId });
    const found = await gaps(inv);
    expect(found.map((g) => [g.type, Number(g.deltaAmount)])).toEqual([['QTY_OVER', 30]]);
  });

  it('a name typed at the door and confirmed before the invoice came pairs with the line of that name', async () => {
    const d = await open();
    await count(d, [{ name: 'לחם  מחמצת', qty: 6 }]);
    await confirm(manager, d);
    const P = await product('לחם');
    const inv = await invoice([{ name: 'לחם מחמצת', qty: 6, productId: P }]);
    await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: inv });
    expect(await run(inv)).toMatchObject({ poId: d.poId });
    expect(await gaps(inv)).toEqual([]);
  });

  it('two lines of one name are not guessed: the order question holds the match', async () => {
    const d = await open();
    await count(d, [{ name: 'לחם', qty: 6 }]);
    await confirm(manager, d);
    const inv = await invoice([{ name: 'לחם', qty: 3, productId: await product('לחם לבן') }, { name: 'לחם', qty: 3, productId: await product('לחם שחור') }]);
    expect((await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: inv })).skipped).toBe('awaiting_review');
  });

  it('the price of the invoice never becomes the expected one: no price gap on an unknown price', async () => {
    const P = await product('שמן');
    const d = await open();
    const inv = await invoice([{ name: 'שמן', qty: 4, price: 99, productId: P }], { scanGrId: d.receiptId });
    await count(d, [{ name: 'שמן', qty: 4, productId: P }], [inv]);
    await confirm(manager, d);
    await rematch(inv);
    expect((await db.select().from(poLines).where(eq(poLines.poId, d.poId)))[0]!.unitPriceExpected).toBeNull();
    expect(await gaps(inv)).toEqual([]);
  });
});

describe('no screen and no letter names an order nobody recorded', () => {
  it('the desk, the invoice, its history and the letters', async () => {
    const P = await product('גבינה');
    await db.insert(supplierCatalogItems).values({ restaurantId: rid, supplierId: S, supplierNameRaw: 'גבינה', productId: P, unit: 'ק״ג', listPrice: '10' });
    const d = await open();
    const inv = await invoice([{ name: 'גבינה', qty: 10, price: 14, productId: P }], { scanGrId: d.receiptId });
    await count(d, [{ name: 'גבינה', qty: 7, productId: P }], [inv]);
    await confirm(manager, d);
    await rematch(inv);
    const found = await gaps(inv);
    const price = found.find((g) => /PRICE/.test(g.type))!;
    const qty = found.find((g) => g.type === 'QTY_OVER')!;
    expect([price, qty].every(Boolean)).toBe(true);

    const rows = await owner.approvals.myQueue({ scope: 'all', invoiceIds: [inv], limit: 50 });
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r).toMatchObject({ poId: null, poRef: null, poDate: null, qtyOrdered: null, unitPriceExpected: null });

    const detail = await owner.invoices.detail({ invoiceId: inv });
    expect(detail.match).toMatchObject({ walkIn: true, poRef: null });
    expect(detail.orderSentAt).toBeNull();
    expect(detail.lines[0]).toMatchObject({ qtyOrdered: null, qtyReceived: 7, expectedPrice: 10, expectedPriceSource: 'list', expectedPriceAt: null });
    const { events } = await owner.invoices.history({ invoiceId: inv });
    expect(events.find((e) => e.kind === 'checked')).toMatchObject({ noOrder: true });
    expect(events.some((e) => e.kind === 'order_sent')).toBe(false);
    expect(JSON.stringify([rows, detail, events])).not.toContain('walk_in:');

    // Both gaps are asked for, and the letter calls the price what it is: our own record, no order's price.
    await db.insert(recoveryClaims).values(
      [price, qty].map((g) => ({ restaurantId: rid, discrepancyId: g.id, supplierId: S, invoiceId: inv, amountAgorot: 1000, status: 'claimed' as const })),
    );
    const letters = await owner.recovery.letters({});
    const asked = await db.select({ id: recoveryClaims.id }).from(recoveryClaims).where(eq(recoveryClaims.restaurantId, rid));
    expect(letters.flatMap((l) => l.claimIds).sort()).toEqual(asked.map((c) => c.id).sort());
    expect(JSON.stringify(letters)).toContain('"priceBasis":"ours"');
    expect(JSON.stringify(letters)).not.toContain('walk_in:');
  });
});

describe("the owner's limit", () => {
  it('confirmed by management before the invoice came: a large invoice stays an arrival until the owner confirms', async () => {
    const P = await product('בשר');
    const d = await open();
    await count(d, [{ name: 'בשר', qty: 50, productId: P }]);
    await confirm(manager, d);
    const inv = await invoice([{ name: 'בשר', qty: 50, price: 100, productId: P }]);
    await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: inv });
    expect((await run(inv))?.poId).toBeNull();
    expect((await gaps(inv))[0]).toMatchObject({ type: 'UNORDERED_ARRIVAL', requiresRole: 'owner' });

    await confirm(owner, d);
    await rematch(inv);
    expect((await run(inv))?.poId).toBe(d.poId);
    expect(await gaps(inv)).toEqual([]);
  });

  it('the invoice came first: management is refused, the owner confirms', async () => {
    const P = await product('בשר');
    const d = await open();
    const inv = await invoice([{ name: 'בשר', qty: 50, price: 100, productId: P }], { scanGrId: d.receiptId });
    await count(d, [{ name: 'בשר', qty: 50, productId: P }], [inv]);
    await rematch(inv, d.poId);
    await expect(confirm(manager, d)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await confirm(owner, d);
    await rematch(inv);
    expect((await run(inv))?.poId).toBe(d.poId);
  });

  it('a total corrected upwards after management confirmed takes the invoice back to the owner', async () => {
    const P = await product('בשר');
    const d = await open();
    const inv = await invoice([{ name: 'בשר', qty: 50, price: 100, productId: P }], { scanGrId: d.receiptId, total: 590 });
    await count(d, [{ name: 'בשר', qty: 50, productId: P }], [inv]);
    await confirm(manager, d);
    await rematch(inv);
    expect((await run(inv))?.poId).toBe(d.poId);

    await db.update(invoices).set({ totalInclVat: '5900.00' }).where(eq(invoices.id, inv));
    await rematch(inv);
    expect((await run(inv))?.poId).toBeNull();
    expect((await owner.walkIn.review({ poId: d.poId })).state).toBe('owner');
    await confirm(owner, d);
    await rematch(inv);
    expect((await run(inv))?.poId).toBe(d.poId);
  });
});
