import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDb,
  discrepancies,
  invoiceLines,
  invoices,
  matchRuns,
  memberships,
  products,
  restaurants,
  testDbUrl,
  users,
  type UserRole,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { openGapsByName } from '../approvals/gapNames';
import { resetDb } from './fixtures';

/**
 * UI-14 · the open gaps of one invoice BY NAME, for the mail that asks for a decision ("which item, and why").
 * Held here: the rows and the names are the approvals queue's own, each reader gets them in the order the desk shows
 * them to that role, a receiver and a chef read none, and nothing of another restaurant is ever named.
 */
const db = createDb(testDbUrl());
type Gap = Partial<typeof discrepancies.$inferInsert>;
interface Seeded {
  restaurantId: string;
  invoiceId: string;
  otherInvoiceId: string;
  /** Gap id → the name this test calls it by. */
  name: Map<string, string>;
}
const people = {} as Record<UserRole, string>;
let a: Seeded;
let b: Seeded;

async function seed(tag: string, foreignProductId?: string): Promise<Seeded & { productId: string }> {
  const [r] = await db.insert(restaurants).values({ name: `Names ${tag}` }).returning();
  const rid = r!.id;
  for (const role of ['owner', 'manager', 'bookkeeper', 'receiver', 'chef'] as const) {
    const [u] = await db.insert(users).values({ email: `${role}-${tag}@names.test` }).returning();
    if (tag === 'a') people[role] = u!.id;
    await db.insert(memberships).values({ userId: u!.id, restaurantId: rid, role });
  }
  const [steak] = await db
    .insert(products)
    .values({ restaurantId: rid, canonicalName: `אנטריקוט ${tag}`, nameEn: `Entrecote ${tag}`, category: 'בשר', defaultUnit: 'ק״ג' })
    .returning();
  const invoice = async (number: string) => {
    const [i] = await db
      .insert(invoices)
      .values({ restaurantId: rid, source: 'photo', status: 'matched', invoiceNumber: `${number}-${tag}`, totalInclVat: '9000.00' })
      .returning();
    const [run] = await db
      .insert(matchRuns)
      .values({ restaurantId: rid, invoiceId: i!.id, overallStatus: 'major', totalDiscrepancyAmount: '0' })
      .returning();
    const [line] = await db
      .insert(invoiceLines)
      .values({ invoiceId: i!.id, rawDescription: `חזה עוף ${tag}`, rawDescriptionEn: `Chicken breast ${tag}`, qtyBilled: '19', unit: 'ק״ג', unitPriceBilled: '38.90', lineTotal: '739.10' })
      .returning();
    return { id: i!.id, runId: run!.id, lineId: line!.id };
  };
  const one = await invoice('N1');
  const two = await invoice('N2');
  const name = new Map<string, string>();
  const gap = async (label: string, runId: string, v: Gap) => {
    const [d] = await db
      .insert(discrepancies)
      .values({ restaurantId: rid, matchRunId: runId, type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: '10.00', requiresRole: 'manager', resolutionStatus: 'open', createdAt: new Date('2026-12-20T08:00:00Z'), ...v })
      .returning();
    name.set(d!.id, label);
  };
  const later = new Date('2026-12-20T09:00:00Z');
  await gap('manager warn, later', one.runId, { productId: steak!.id, createdAt: later });
  await gap('manager warn', one.runId, { productId: steak!.id });
  await gap('owner block', one.runId, { type: 'QTY_OVER', severity: 'block', requiresRole: 'owner', invoiceLineId: one.lineId });
  await gap('owner warn', one.runId, { type: 'TOTAL_MISMATCH', requiresRole: 'owner' });
  await gap('bookkeeper block', one.runId, { type: 'DUPLICATE_INVOICE', severity: 'block', requiresRole: 'bookkeeper', deltaAmount: '9000.00' });
  await gap('manager block', one.runId, { type: 'UNIT_MISMATCH', severity: 'block', productId: steak!.id, invoiceLineId: one.lineId });
  await gap('nobody routed', one.runId, { type: 'VAT_MISMATCH', severity: 'block', requiresRole: null });
  // Not in the queue: a decided gap and the ₪0 twin of a price gap.
  await gap('decided', one.runId, { resolutionStatus: 'accepted' });
  await gap('twin', one.runId, { type: 'QTY_SHORT', deltaAmount: '0' });
  // Another invoice of the same restaurant, and a broken row that points at another restaurant's product.
  await gap('other invoice', two.runId, { productId: foreignProductId ?? steak!.id });
  return { restaurantId: rid, invoiceId: one.id, otherInvoiceId: two.id, name, productId: steak!.id };
}

beforeAll(async () => {
  await resetDb(db);
  const first = await seed('a');
  a = first;
  b = await seed('b', first.productId);
});
afterAll(() => resetDb(db));

const named = (role: UserRole, s: Seeded = a, invoiceId = s.invoiceId) =>
  openGapsByName(db, { session: { restaurantId: s.restaurantId, role } }, invoiceId);
const labels = async (role: UserRole) => (await named(role)).map((g) => a.name.get(g.id));
const queue = (role: UserRole) =>
  appRouter
    .createCaller({ db, session: { userId: people[role], restaurantId: a.restaurantId, role } } as unknown as AppContext)
    .approvals.myQueue({ scope: 'all', invoiceIds: [a.invoiceId], limit: 100 });

describe('the gaps of an invoice, by name', () => {
  it.each(['owner', 'manager', 'bookkeeper'] as const)('%s: exactly the rows of the queue, with their names', async (role) => {
    const key = (g: { id: string; type: string; item: string | null; itemEn: string | null }) => [g.id, g.type, g.item, g.itemEn].join('|');
    const rows = (await queue(role)).map((d) => ({
      id: d.id,
      type: d.type,
      item: d.productName ?? d.lineDescription,
      itemEn: d.productName ? d.productNameEn : d.lineDescriptionEn,
    }));
    expect(rows).toHaveLength(7);
    expect((await named(role)).map(key).sort()).toEqual(rows.map(key).sort());
  });

  it("the catalog's name before the line's own text; none where the gap is the invoice's own", async () => {
    const by = new Map((await named('owner')).map((g) => [a.name.get(g.id), g]));
    expect(by.get('manager block')).toMatchObject({ type: 'UNIT_MISMATCH', item: 'אנטריקוט a', itemEn: 'Entrecote a' });
    expect(by.get('owner block')).toMatchObject({ type: 'QTY_OVER', item: 'חזה עוף a', itemEn: 'Chicken breast a' });
    expect(by.get('owner warn')).toMatchObject({ type: 'TOTAL_MISMATCH', item: null, itemEn: null });
  });

  it('in the order of the reader\'s own queue: what is theirs first, blocking first, the longest wait first', async () => {
    const mine = { manager: ['manager block', 'manager warn', 'manager warn, later', 'nobody routed'], owner: ['owner block', 'owner warn'], bookkeeper: ['bookkeeper block'] };
    expect(await labels('owner')).toEqual([...mine.owner, ...mine.manager, ...mine.bookkeeper]);
    expect(await labels('manager')).toEqual([...mine.manager, ...mine.owner, ...mine.bookkeeper]);
    expect(await labels('bookkeeper')).toEqual([...mine.bookkeeper, ...mine.owner, ...mine.manager]);
  });

  it('a receiver and a chef read none', async () => {
    expect(await named('receiver')).toEqual([]);
    expect(await named('chef')).toEqual([]);
  });

  it("another restaurant's invoice has nothing to name, and its product's name never comes through a broken row", async () => {
    expect(await named('owner', b, a.invoiceId)).toEqual([]);
    expect(await named('owner', a, b.invoiceId)).toEqual([]);
    expect(await named('owner', b, b.otherInvoiceId)).toMatchObject([{ type: 'PRICE_HIGHER', item: null, itemEn: null }]);
  });
});
