import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, creditNotes, eq, invoices, paymentDeductions, restaurants, suppliers } from '../index';
import { migrationsDir } from '../migrations';
import { testDbUrl } from '../test-env';
import { NEEDS_TRANSACTION_BLOCK } from './sqlStatements';

/** 0074: a row of the ledger names an invoice, a credit, or both, of its own restaurant only. */
const url = testDbUrl();
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => undefined });
const db = createDb(url);
const file = () => readFileSync(join(migrationsDir(), '0074_credits_in_payment.sql'), 'utf8').split('--> statement-breakpoint');
type T = { restaurantId: string; invoiceId: string; creditNoteId: string };
let A: T;
let B: T;

async function seed(tag: string, businessId: string): Promise<T> {
  const [r] = await db.insert(restaurants).values({ name: `0074 ${tag}`, businessId }).returning();
  const restaurantId = r!.id;
  const [s] = await db.insert(suppliers).values({ restaurantId, name: `0074 ${tag}` }).returning();
  const [i] = await db.insert(invoices).values({ restaurantId, supplierId: s!.id, source: 'manual' }).returning();
  const [c] = await db.insert(creditNotes).values({ restaurantId, supplierId: s!.id, amountAgorot: 100, issuedOn: '2026-12-01' }).returning();
  return { restaurantId, invoiceId: i!.id, creditNoteId: c!.id };
}
const code = async (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code);

beforeAll(async () => {
  A = await seed('A', '000000741');
  B = await seed('B', '000000742');
});
afterAll(async () => {
  for (const t of [A, B]) await db.delete(restaurants).where(eq(restaurants.id, t.restaurantId));
  await sql.end();
});

describe('0074_credits_in_payment', () => {
  it('a row names an invoice or a credit, never neither', async () => {
    const own = { restaurantId: A.restaurantId, amountAgorot: 1 };
    await db.insert(paymentDeductions).values([{ ...own, invoiceId: A.invoiceId }, { ...own, creditNoteId: A.creditNoteId }, { ...own, invoiceId: A.invoiceId, creditNoteId: A.creditNoteId }]);
    expect(await code(db.insert(paymentDeductions).values(own))).toBe('23514');
  });
  it('refuses another restaurant’s credit, and keeps a credit that was used', async () => {
    expect(await code(db.insert(paymentDeductions).values({ restaurantId: A.restaurantId, amountAgorot: 1, creditNoteId: B.creditNoteId }))).toBe('23503');
    await db.insert(paymentDeductions).values({ restaurantId: A.restaurantId, amountAgorot: 1, creditNoteId: A.creditNoteId });
    expect(await code(db.delete(creditNotes).where(eq(creditNotes.id, A.creditNoteId)))).toBe('23503');
  });
  it('the value incl. VAT is positive, and empty on older rows', async () => {
    const [row] = await db.select().from(creditNotes).where(eq(creditNotes.id, B.creditNoteId));
    expect(row!.totalAgorot).toBeNull();
    expect(await code(db.update(creditNotes).set({ totalAgorot: 0 }).where(eq(creditNotes.id, B.creditNoteId)))).toBe('23514');
  });
  it('a used credit does not keep a whole restaurant from being deleted', async () => {
    const t = await seed('C', '000000743');
    await db.insert(paymentDeductions).values({ restaurantId: t.restaurantId, amountAgorot: 1, invoiceId: t.invoiceId, creditNoteId: t.creditNoteId });
    await db.delete(restaurants).where(eq(restaurants.id, t.restaurantId));
  });
  it('runs again as a no-op, and needs no transaction block', async () => {
    for (const s of file()) {
      expect(s.replace(/^\s*--.*$/gm, '').trim()).not.toMatch(NEEDS_TRANSACTION_BLOCK);
      await sql.unsafe(s);
    }
  });
});
