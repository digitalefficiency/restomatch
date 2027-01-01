/** The presses on a supplier's credit-note document. Add-only. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, creditNotes, eq, invoiceLines, invoices, matchRuns, recoveryClaims, sql, testDbUrl, withRestaurant } from '@restomatch/db';
import { appRouter } from '../index';
import type { Session } from '../context';
import { recordCreditDocument } from '../recovery/creditDocument';
import { lockRecovery } from '../recovery/service';
import { addClaim, addSupplier, setSettings } from './au03-helpers';
import { resetDb, seedTenant, type Tenant } from './fixtures';

const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const as = (t: Tenant, role: Session['role'] = 'owner') =>
  appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as never).recovery;
const match = (t: Tenant) =>
  appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role: 'owner' } } as never).match;
const notesOf = (t: Tenant) => db.select().from(creditNotes).where(eq(creditNotes.restaurantId, t.restaurantId));
const SUM = 3_000_000;

async function document(t: Tenant, over: Partial<typeof invoices.$inferInsert> = {}): Promise<string> {
  const [row] = await db
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId,
      supplierId: t.supplierId,
      invoiceNumber: 'CN-1',
      invoiceDate: new Date(),
      totalExclVat: '30000.00',
      vatAmount: '5400.00',
      totalInclVat: '35400.00',
      status: 'parsed',
      source: 'photo',
      ocrPayload: { raw: { kind: 'credit_note', reviewReasons: ['doc_kind_credit_note'] } } as never,
      ...over,
    })
    .returning({ id: invoices.id });
  return row!.id;
}

beforeEach(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'XA');
  B = await seedTenant(db, 'XB');
  for (const t of [A, B]) await setSettings(db, t, { features: { all: true } });
});
afterAll(() => resetDb(db));

describe("another restaurant's document", () => {
  it('is not listed, not recorded and not turned into an invoice', async () => {
    const theirs = await document(B);
    expect(await as(A).creditDocuments()).toEqual([]);
    await expect(as(A).recordCreditDocument({ invoiceId: theirs, claimIds: [], expectedExclVatAgorot: SUM })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as(A).creditDocumentIsInvoice({ invoiceId: theirs })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await notesOf(B)).toEqual([]);
    expect(await as(B).creditDocuments()).toHaveLength(1);
  });

  it("their request on our document is not found, and nothing is recorded", async () => {
    const ours = await document(A);
    const theirs = await addClaim(db, B, { amountAgorot: SUM, status: 'letter_sent' });
    await expect(as(A).recordCreditDocument({ invoiceId: ours, claimIds: [theirs], expectedExclVatAgorot: SUM })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await notesOf(A)).toEqual([]);
    const [claim] = await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, theirs));
    expect(claim).toMatchObject({ status: 'letter_sent', creditedAgorot: 0 });
  });
});

it("a document of another supplier never closes this supplier's request", async () => {
  const claim = await addClaim(db, A, { amountAgorot: SUM, status: 'letter_sent' });
  const other = await document(A, { supplierId: await addSupplier(db, A, 'ספק אחר') });
  expect((await as(A).creditDocuments())[0]).toMatchObject({ proposal: [], openClaims: [] });
  await expect(as(A).recordCreditDocument({ invoiceId: other, claimIds: [claim], expectedExclVatAgorot: SUM })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(await notesOf(A)).toEqual([]);
});

describe('the same document approved again', () => {
  it('one after the other: refused, one credit, the request credited once', async () => {
    const claim = await addClaim(db, A, { amountAgorot: 2 * SUM, status: 'letter_sent' });
    const id = await document(A);
    const press = () => as(A).recordCreditDocument({ invoiceId: id, claimIds: [claim], expectedExclVatAgorot: SUM });
    await press();
    await expect(press()).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(as(A).creditDocumentIsInvoice({ invoiceId: id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await notesOf(A)).toHaveLength(1);
    const [row] = await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, claim));
    expect(row!.creditedAgorot).toBe(SUM);
  });

  it.each([['with a number', 'CN-1'], ['with no number', null]])('at the same moment, %s: one credit', async (_n, invoiceNumber) => {
    const claim = await addClaim(db, A, { amountAgorot: 4 * SUM, status: 'letter_sent' });
    const id = await document(A, { invoiceNumber });
    const press = () =>
      withRestaurant(db, A.restaurantId, (tx) =>
        recordCreditDocument(tx, A.restaurantId, { invoiceId: id, claimIds: [claim], expectedExclVatAgorot: SUM, actorId: A.ownerUserId }),
      );
    const out = await Promise.allSettled([press(), press(), press()]);
    expect(out.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await notesOf(A)).toHaveLength(1);
    const [row] = await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, claim));
    expect(row!.creditedAgorot).toBe(SUM);
  });

  it('recorded and ruled an invoice at the same moment: exactly one of them holds', async () => {
    const id = await document(A);
    const out = await Promise.allSettled([
      as(A).recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: SUM }),
      as(A).creditDocumentIsInvoice({ invoiceId: id }),
    ]);
    expect(out.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    const kind = (row!.ocrPayload as unknown as { raw: { kind: string } }).raw.kind;
    expect((await notesOf(A)).length).toBe(kind === 'credit_note' ? 1 : 0);
  });
});

describe('the side doors', () => {
  it('a line of the document is not offered and not recorded as a second credit', async () => {
    const claim = await addClaim(db, A, { amountAgorot: SUM, status: 'letter_sent', claimedAt: new Date(Date.now() - 86_400_000) });
    const id = await document(A);
    const [line] = await db
      .insert(invoiceLines)
      .values({ invoiceId: id, rawDescription: 'זיכוי', qtyBilled: '1', unit: 'unit', unitPriceBilled: '-30000', lineTotal: '-30000' } as never)
      .returning({ id: invoiceLines.id });
    expect(await as(A).creditSuggestions()).toEqual([]);
    await expect(as(A).confirmCreditSuggestion({ invoiceLineId: line!.id, claimIds: [claim] })).rejects.toMatchObject({ code: 'CONFLICT' });
    await as(A).recordCreditDocument({ invoiceId: id, claimIds: [claim], expectedExclVatAgorot: SUM });
    await expect(as(A).confirmCreditSuggestion({ invoiceLineId: line!.id, claimIds: [claim] })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await notesOf(A)).toHaveLength(1);
  });

  it("a note typed by hand cannot take an invoice's id as its key and hide that invoice", async () => {
    const claim = await addClaim(db, A, { amountAgorot: 1000, status: 'letter_sent' });
    const note = (idempotencyKey: string) =>
      as(A).recordCreditNote({ claimIds: [claim], supplierId: A.supplierId, amountAgorot: 1000, issuedOn: '2026-12-01', idempotencyKey });
    await expect(note(A.invoiceId)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await notesOf(A)).toEqual([]);
    await note(randomUUID());
    expect(await notesOf(A)).toHaveLength(1);
  });

  it('the same credit already typed by hand: never recorded twice; a person ties the two and nothing is added', async () => {
    const claim = await addClaim(db, A, { amountAgorot: SUM, status: 'letter_sent' });
    await as(A).recordCreditNote({ claimIds: [claim], supplierId: A.supplierId, number: 'CN-1', amountAgorot: SUM, issuedOn: '2026-12-01' });
    const id = await document(A);
    // It stays in sight: a real invoice misread as a credit must not vanish because of a number.
    expect(await as(A).creditDocuments()).toMatchObject([{ invoiceId: id, state: 'typed', proposal: [], openClaims: [] }]);
    await expect(as(A).recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: SUM })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(as(B).confirmCreditDocumentRecorded({ invoiceId: id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const before = await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, claim));
    await as(A).confirmCreditDocumentRecorded({ invoiceId: id });
    expect(await as(A).creditDocuments()).toEqual([]);
    expect(await notesOf(A)).toMatchObject([{ number: 'CN-1', amountAgorot: SUM, idempotencyKey: id }]);
    expect(await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, claim))).toEqual(before);
    await expect(as(A).confirmCreditDocumentRecorded({ invoiceId: id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a real invoice that shares a credit\'s number stays in sight and can go back to the invoices', async () => {
    const claim = await addClaim(db, A, { amountAgorot: 1000, status: 'letter_sent' });
    await as(A).recordCreditNote({ claimIds: [claim], supplierId: A.supplierId, number: '500', amountAgorot: 1000, issuedOn: '2026-12-01' });
    const id = await document(A, { invoiceNumber: '500' });
    expect(await as(A).creditDocuments()).toMatchObject([{ invoiceId: id, state: 'typed' }]);
    await as(A).creditDocumentIsInvoice({ invoiceId: id });
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    expect((row!.ocrPayload as unknown as { raw: { kind: string } }).raw.kind).toBe('tax_invoice');
  });

  it('nothing on file: there is nothing to confirm', async () => {
    const id = await document(A);
    await expect(as(A).confirmCreditDocumentRecorded({ invoiceId: id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await notesOf(A)).toEqual([]);
  });

  it('the same paper arriving twice is one credit, whichever copy is pressed first', async () => {
    const claim = await addClaim(db, A, { amountAgorot: 2 * SUM, status: 'letter_sent' });
    const first = await document(A);
    // As the read stores a second copy: no number of its own, and a pointer to the first.
    const copy = await document(A, {
      invoiceNumber: null,
      ocrPayload: { raw: { kind: 'credit_note', reviewReasons: ['doc_kind_credit_note'], duplicateOf: { invoiceId: first, invoiceNumber: 'CN-1' } } } as never,
    });
    const press = (invoiceId: string) => as(A).recordCreditDocument({ invoiceId, claimIds: [claim], expectedExclVatAgorot: SUM });
    await expect(press(copy)).rejects.toMatchObject({ code: 'CONFLICT' });
    await press(first);
    await expect(press(copy)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await as(A).creditDocuments()).toMatchObject([{ invoiceId: copy, state: 'copy', number: 'CN-1', proposal: [] }]);
    // Its number typed again in another form is the same credit too.
    const retyped = await document(A, { invoiceNumber: 'cn 01' });
    await expect(press(retyped)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      as(A).recordCreditNote({ claimIds: [claim], supplierId: A.supplierId, number: 'CN 1', amountAgorot: SUM, issuedOn: '2026-12-01' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await notesOf(A)).toHaveLength(1);
    const [row] = await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, claim));
    expect(row!.creditedAgorot).toBe(SUM);
  });

  it('a match never turns it into a purchase, before or after it is recorded', async () => {
    const claim = await addClaim(db, A, { amountAgorot: 2 * SUM, status: 'letter_sent' });
    const id = await document(A);
    const [line] = await db
      .insert(invoiceLines)
      .values({ invoiceId: id, rawDescription: 'זיכוי', qtyBilled: '1', unit: 'unit', unitPriceBilled: '-30000', lineTotal: '-30000' } as never)
      .returning({ id: invoiceLines.id });
    const held = async () => {
      expect(await match(A).runForInvoice({ invoiceId: id })).toMatchObject({ status: 'held', held: 'credit_document', matchRunId: null });
      const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
      expect(row!.status).toBe('parsed');
      expect(await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, id))).toEqual([]);
    };
    await held();
    await as(A).recordCreditDocument({ invoiceId: id, claimIds: [claim], expectedExclVatAgorot: SUM });
    await held();
    // Even if its row moved on by another way, its lines never become a second credit.
    await db.update(invoices).set({ status: 'matched' }).where(eq(invoices.id, id));
    await expect(as(A).recordCreditNote({ claimIds: [claim], invoiceLineId: line!.id, number: 'other' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(as(A).confirmCreditSuggestion({ invoiceLineId: line!.id, claimIds: [claim] })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await notesOf(A)).toHaveLength(1);
  });

  it('a press while another writer holds the invoice row and then asks for the recovery lock: no deadlock', async () => {
    const id = await document(A);
    let rowHeld!: () => void;
    const ready = new Promise<void>((r) => (rowHeld = r));
    // The order of a match or a line edit: the invoice row, then recovery.
    const writer = db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from invoices where id = ${id}::uuid for no key update`);
      rowHeld();
      await new Promise((r) => setTimeout(r, 400));
      await lockRecovery(tx as never, A.restaurantId);
    });
    await ready;
    const press = as(A).recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: SUM });
    expect((await Promise.allSettled([writer, press])).map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await notesOf(A)).toHaveLength(1);
  });

  it('a regular invoice, a changed sum, and a document with no supplier are refused', async () => {
    await expect(as(A).recordCreditDocument({ invoiceId: A.invoiceId, claimIds: [], expectedExclVatAgorot: SUM })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(as(A).creditDocumentIsInvoice({ invoiceId: A.invoiceId })).rejects.toMatchObject({ code: 'CONFLICT' });
    const id = await document(A);
    await expect(as(A).recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: SUM - 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
    const orphan = await document(A, { supplierId: null, invoiceNumber: 'CN-9' });
    await expect(as(A).recordCreditDocument({ invoiceId: orphan, claimIds: [], expectedExclVatAgorot: SUM })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(await notesOf(A)).toEqual([]);
  });

  it.each(['receiver', 'chef'] as const)('%s: neither the list nor a press', async (role) => {
    const id = await document(A);
    await expect(as(A, role).creditDocuments()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(as(A, role).recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: SUM })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(as(A, role).confirmCreditDocumentRecorded({ invoiceId: id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(as(A, role).creditDocumentIsInvoice({ invoiceId: id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(as(A, role).timings()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
