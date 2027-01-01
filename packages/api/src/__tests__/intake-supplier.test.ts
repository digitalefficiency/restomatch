import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and,
  auditLog,
  eq,
  goodsReceipts,
  invoiceLines,
  invoices,
  matchRuns,
  productAliases,
  products,
  purchaseOrders,
  restaurants,
  suppliers,
  type Database,
} from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import type { Desk } from './approvals-desk.fixtures';
import { resetDb } from './fixtures';
import { TEST_DB_URL, areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';

/**
 * AU-02 (acceptance 3 and 8): `ingest.setInvoiceSupplier`, one press that links a read
 * invoice to its supplier, and `ingest.supplierSuggestionOf`, what the chip shows.
 * Everything runs on the RLS app role.
 */
const PRINTED = '514778125';
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;
let supplierA: string;
const qsql = queueSql(TEST_DB_URL);

const jobsOf = async (invoiceId: string) =>
  (await qsql`SELECT payload FROM job_queue WHERE queue = 'match-invoice' AND payload->>'invoiceId' = ${invoiceId}`).map((r) => r.payload as Record<string, unknown>);
const rowOf = async (id: string) => (await ownerDb.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const rawOf = async (id: string) => (await rowOf(id)).ocrPayload?.raw as Record<string, unknown>;
const auditsOf = (invoiceId: string) =>
  ownerDb.select().from(auditLog).where(and(eq(auditLog.action, 'intake.supplier_set'), eq(auditLog.entityId, invoiceId)));

async function addSupplier(t: Desk, name: string, businessId: string | null) {
  return (await ownerDb.insert(suppliers).values({ restaurantId: t.restaurantId, name, businessId }).returning())[0]!.id;
}
/** An invoice read with no supplier, as the OCR job leaves it. */
async function readInvoice(
  t: Desk,
  over: { number?: string | null; reasons?: string[]; printed?: string | null; status?: 'parsed' | 'matched' | 'ocr_pending' | 'paid'; raw?: object; line?: string } = {},
) {
  const [inv] = await ownerDb
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId,
      supplierId: null,
      invoiceNumber: over.number === undefined ? 'AU2-1' : over.number,
      invoiceDate: new Date(),
      totalExclVat: '20.00',
      vatAmount: '3.60',
      totalInclVat: '23.60',
      status: over.status ?? 'parsed',
      source: 'email',
      ocrPayload: {
        provider: 'reconciled',
        raw: {
          kind: 'tax_invoice',
          reconciled: { supplier: { name: 'ירקות', ...(over.printed === null ? {} : { businessId: over.printed ?? PRINTED }) } },
          reviewReasons: over.reasons ?? ['supplier_suggested'],
          ...over.raw,
        },
      } as never,
    })
    .returning();
  await ownerDb.insert(invoiceLines).values({
    invoiceId: inv!.id,
    rawDescription: over.line ?? 'עגבניות שרי',
    qtyBilled: '2',
    unit: 'kg',
    unitPriceBilled: '10',
    lineTotal: '20',
    productId: over.line ? null : t.productId,
  });
  return inv!.id;
}
const set = (t: Desk, invoiceId: string, supplierId: string, role: 'owner' | 'manager' | 'bookkeeper' | 'receiver' | 'chef' = 'manager', key = randomUUID()) =>
  callerOn(appDb, t, role).ingest.setInvoiceSupplier({ invoiceId, supplierId, expectedSupplierId: null, clientMutationId: key });

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
});
beforeEach(async () => {
  await qsql`DELETE FROM job_queue`;
  ({ A, B } = await seedTwo(ownerDb, 'AU2'));
  supplierA = await addSupplier(A, 'ירקות השדה', '51-477812-5');
});
afterAll(async () => {
  await qsql`DELETE FROM job_queue`;
  await resetDb(ownerDb);
});

describe('ingest.supplierSuggestionOf', () => {
  it('names the one supplier with the printed ח״פ; a second one with it → no suggestion', async () => {
    const id = await readInvoice(A);
    const s = await callerOn(appDb, A, 'bookkeeper').ingest.supplierSuggestionOf({ invoiceId: id });
    expect(s).toMatchObject({ suggestion: { supplierId: supplierA, name: 'ירקות השדה', printed: PRINTED, duplicateOf: null } });
    await addSupplier(A, 'עוד אחד', PRINTED);
    expect(await callerOn(appDb, A, 'owner').ingest.supplierSuggestionOf({ invoiceId: id })).toMatchObject({ suggestion: null });
  });
  it('a supplier added after the read is found; an invoice that has a supplier asks nothing', async () => {
    const id = await readInvoice(A, { printed: '511111114', reasons: ['supplier_unknown'] });
    expect((await callerOn(appDb, A, 'owner').ingest.supplierSuggestionOf({ invoiceId: id }))!.suggestion).toBeNull();
    const late = await addSupplier(A, 'חדש', '511111114');
    expect((await callerOn(appDb, A, 'owner').ingest.supplierSuggestionOf({ invoiceId: id }))!.suggestion!.supplierId).toBe(late);
    expect(await callerOn(appDb, A, 'owner').ingest.supplierSuggestionOf({ invoiceId: A.invoiceId })).toBeNull();
  });
  it("another restaurant's supplier is never suggested; a foreign invoice answers NOT_FOUND; receiver and chef are refused", async () => {
    await addSupplier(B, 'זר', '511111114');
    const id = await readInvoice(A, { printed: '511111114' });
    expect((await callerOn(appDb, A, 'owner').ingest.supplierSuggestionOf({ invoiceId: id }))!.suggestion).toBeNull();
    await expect(callerOn(appDb, B, 'owner').ingest.supplierSuggestionOf({ invoiceId: id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const role of ['receiver', 'chef'] as const)
      await expect(callerOn(appDb, A, role).ingest.supplierSuggestionOf({ invoiceId: id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('ingest.setInvoiceSupplier', () => {
  it('links, releases the hold, writes one audit row and enqueues the match after the commit', async () => {
    const id = await readInvoice(A);
    expect(await set(A, id, supplierA)).toMatchObject({ linked: true, matching: true });
    const row = await rowOf(id);
    expect([row.supplierId, row.status]).toEqual([supplierA, 'matched']);
    expect((await rawOf(id)).reviewReasons ?? []).toEqual([]);
    const audits = await auditsOf(id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ userId: A.users.manager, after: { supplierId: supplierA, basis: 'suggestion', automationId: 'A8' } });
    expect(await jobsOf(id)).toHaveLength(1);
  });

  it('a line the supplier’s own price list names is linked, so the match can run', async () => {
    const [p] = await ownerDb.insert(products).values({ restaurantId: A.restaurantId, canonicalName: 'מלפפון', supplierId: supplierA }).returning();
    await ownerDb.insert(productAliases).values({ productId: p!.id, supplierId: supplierA, supplierNameRaw: 'מלפפון בלאדי', confidence: '1.000' });
    const id = await readInvoice(A, { line: 'מלפפון בלאדי', reasons: ['unlinked', 'supplier_suggested'] });
    expect(await set(A, id, supplierA)).toMatchObject({ linked: true, matching: true });
    const [line] = await ownerDb.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id));
    expect(line!.productId).toBe(p!.id);
    expect((await rowOf(id)).status).toBe('matched');
  });

  it('a line nobody can name stays a question, and any other review reason still waits for a person', async () => {
    const q = await readInvoice(A, { line: 'משהו לא מוכר', reasons: ['unlinked', 'supplier_suggested'] });
    const c = await readInvoice(A, { number: 'AU2-2', reasons: ['confidence', 'supplier_suggested'] });
    for (const [id, left] of [[q, ['unlinked']], [c, ['confidence']]] as const) {
      expect(await set(A, id, supplierA)).toMatchObject({ linked: true, matching: false });
      expect((await rowOf(id)).status).toBe('parsed');
      expect((await rawOf(id)).reviewReasons).toEqual(left);
      expect(await jobsOf(id)).toHaveLength(0);
    }
  });

  it('a consolidated invoice is linked and never single-order matched', async () => {
    const id = await readInvoice(A, { reasons: ['consolidated', 'consolidated_unknown_supplier'], raw: { kind: 'consolidated' } });
    expect(await set(A, id, supplierA)).toMatchObject({ linked: true, matching: false });
    expect((await rawOf(id)).reviewReasons).toEqual(['consolidated']);
    expect(await jobsOf(id)).toHaveLength(0);
  });

  it('a supplier picked by hand whose ח״פ is not the printed one: linked, held as a mismatch, basis manual', async () => {
    const other = await addSupplier(A, 'אחר', '511111114');
    const id = await readInvoice(A);
    expect(await set(A, id, other)).toMatchObject({ linked: true, matching: false });
    expect((await rawOf(id)).reviewReasons).toEqual(['supplier_id_mismatch']);
    expect((await auditsOf(id))[0]).toMatchObject({ after: { basis: 'manual' } });
  });

  it('the number already exists at that supplier: not linked, no throw, the other invoice is named', async () => {
    const [first] = await ownerDb
      .insert(invoices)
      .values({ restaurantId: A.restaurantId, supplierId: supplierA, invoiceNumber: 'AU2-1', status: 'matched', source: 'email' })
      .returning();
    const id = await readInvoice(A);
    const shown = await callerOn(appDb, A, 'owner').ingest.supplierSuggestionOf({ invoiceId: id });
    expect(shown!.suggestion!.duplicateOf).toEqual({ invoiceId: first!.id, invoiceNumber: 'AU2-1' });
    expect(await set(A, id, supplierA)).toEqual({ linked: false, duplicateOf: { invoiceId: first!.id, invoiceNumber: 'AU2-1' } });
    expect((await rowOf(id)).supplierId).toBeNull();
    expect(await rawOf(id)).toMatchObject({
      duplicateOf: { invoiceId: first!.id, invoiceNumber: 'AU2-1' },
      reviewReasons: ['supplier_suggested', 'duplicate_number'],
    });
    expect(await auditsOf(id)).toHaveLength(0);
    expect(await jobsOf(id)).toHaveLength(0);
    // The number is corrected: the link goes through and the stamp is gone.
    await ownerDb.update(invoices).set({ invoiceNumber: 'AU2-9' }).where(eq(invoices.id, id));
    expect(await set(A, id, supplierA)).toMatchObject({ linked: true, matching: true });
    expect(await rawOf(id)).not.toHaveProperty('duplicateOf');
  });

  it('two presses on two invoices with one number, at once: one is linked, the other is the duplicate', async () => {
    const [x, y] = [await readInvoice(A), await readInvoice(A)];
    const out = await Promise.all([set(A, x, supplierA), set(A, y, supplierA)]);
    expect(out.map((o) => o.linked).sort()).toEqual([false, true]);
    const linked = [await rowOf(x), await rowOf(y)].filter((r) => r.supplierId === supplierA);
    expect(linked).toHaveLength(1);
  });

  it('a replay of the same press answers the same and writes nothing; a second person gets CONFLICT', async () => {
    const id = await readInvoice(A);
    const key = randomUUID();
    const first = await set(A, id, supplierA, 'manager', key);
    expect(await set(A, id, supplierA, 'manager', key)).toEqual(first);
    expect(await auditsOf(id)).toHaveLength(1);
    expect(await jobsOf(id)).toHaveLength(1);
    await expect(set(A, id, supplierA, 'owner')).rejects.toMatchObject({
      code: 'CONFLICT',
      cause: { appCode: 'intake.supplierAlreadySet', appParams: { supplier: 'ירקות השדה', role: 'manager' } },
    });
  });

  it('an invoice still being read is refused, and a paid one is linked without a match or a status change', async () => {
    const reading = await readInvoice(A, { status: 'ocr_pending' });
    await expect(set(A, reading, supplierA)).rejects.toMatchObject({ cause: { appCode: 'invoice.beingRead' } });
    const paid = await readInvoice(A, { number: 'AU2-3', status: 'paid', reasons: [] });
    expect(await set(A, paid, supplierA)).toMatchObject({ linked: true, matching: false });
    expect((await rowOf(paid)).status).toBe('paid');
    expect(await jobsOf(paid)).toHaveLength(0);
  });

  it('matched before it had a supplier (that run found no order): matched again; not while another reason waits', async () => {
    const before = async (number: string, reasons: string[]) => {
      const id = await readInvoice(A, { number, reasons });
      await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: id, overallStatus: 'blocked' });
      await ownerDb.update(invoices).set({ status: 'disputed' }).where(eq(invoices.id, id));
      return id;
    };
    const id = await before('AU2-R1', []);
    expect(await set(A, id, supplierA)).toMatchObject({ linked: true, matching: true });
    expect(await jobsOf(id)).toEqual([expect.objectContaining({ invoiceId: id, rematch: true })]);
    const held = await before('AU2-R2', ['confidence']);
    expect(await set(A, held, supplierA)).toMatchObject({ linked: true, matching: false });
    expect(await jobsOf(held)).toHaveLength(0);
  });
  it('a scan taken on a receipt still being counted is held for that count, not matched', async () => {
    const [po] = await ownerDb.insert(purchaseOrders).values({ restaurantId: A.restaurantId, supplierId: supplierA, status: 'sent', source: 'manual', expectedDeliveryAt: new Date() }).returning();
    const [gr] = await ownerDb.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: po!.id, status: 'pending' }).returning();
    const id = await readInvoice(A, { raw: { scanGrId: gr!.id } });
    await set(A, id, supplierA);
    expect(await jobsOf(id)).toHaveLength(0);
    expect(await rawOf(id)).toMatchObject({ heldForReceipts: [gr!.id] });
  });

  it('with multi-page on, the match goes through the page check', async () => {
    await ownerDb.update(restaurants).set({ settings: { features: { multiPage: true }, ingest: { multiPage: true } } as never }).where(eq(restaurants.id, A.restaurantId));
    const id = await readInvoice(A);
    await set(A, id, supplierA);
    expect(await jobsOf(id)).toMatchObject([{ g09Window: true }]);
  });

  it('attack: a foreign invoice or a foreign supplier → NOT_FOUND and nothing changes', async () => {
    const mine = await readInvoice(A);
    const theirs = await readInvoice(B);
    await expect(set(A, theirs, supplierA)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(set(A, mine, B.supplierId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(set(A, theirs, B.supplierId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const id of [mine, theirs]) {
      const r = await rowOf(id);
      expect([r.supplierId, r.status]).toEqual([null, 'parsed']);
      expect((await rawOf(id)).reviewReasons).toEqual(['supplier_suggested']);
      expect(await auditsOf(id)).toHaveLength(0);
      expect(await jobsOf(id)).toHaveLength(0);
    }
  });

  it('owner, manager and bookkeeper may link; the receiver and the chef may not', async () => {
    const id = await readInvoice(A);
    for (const role of ['receiver', 'chef'] as const) await expect(set(A, id, supplierA, role)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await rowOf(id)).supplierId).toBeNull();
    expect(await set(A, id, supplierA, 'bookkeeper')).toMatchObject({ linked: true });
  });
});
